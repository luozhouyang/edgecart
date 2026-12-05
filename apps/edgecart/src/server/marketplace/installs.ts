import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { CommerceError, type CommerceDatabase } from "@edgecart/commerce";
import {
  isUniqueViolation,
  newId,
  ID_PREFIX,
  toMarketplaceUpdateDTO,
} from "@edgecart/commerce";
import {
  compareSemver,
  MARKETPLACE_CONTRACT_VERSION,
  type MarketplaceReleasePreflight,
  type MarketplaceUpdateResult,
} from "@edgecart/marketplace-contract";
import type {
  MarketplaceUpdateDTO,
  PluginInstallationDTO,
} from "@edgecart/contract";
import {
  pluginInstallation,
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  storeMarketplaceConnection,
} from "@edgecart/commerce/schema";
import { encodeBase64 } from "@edgecart/plugin-sdk";
import { marketplaceConnectionClient } from "./connection";
import { marketplaceConfig } from "./config";
import { marketplaceError } from "./errors";


type MarketplaceKernel = NonNullable<Env["PLUGIN_KERNEL"]>;

function kernel(env: Env): MarketplaceKernel {
  const binding = env.PLUGIN_KERNEL;
  if (!binding) {
    throw new CommerceError(
      "not_allowed",
      "Plugin kernel is not configured",
      "plugin_kernel_unavailable"
    );
  }
  return binding;
}

function requirePublisher(
  release: MarketplaceReleasePreflight["release"]
): {
  id: string;
  namespace: string;
  name: string;
  keyId: string;
  publicKey: string;
  keyFingerprint: string;
} {
  const publisher = release.publisher;
  if (
    !publisher.key_id ||
    !publisher.key_fingerprint ||
    !publisher.public_key
  ) {
    throw new CommerceError(
      "invalid_data",
      "Marketplace release is missing publisher key metadata",
      "marketplace_publisher_metadata_missing"
    );
  }
  return {
    id: publisher.id,
    namespace: publisher.namespace,
    name: publisher.name,
    keyId: publisher.key_id,
    publicKey: publisher.public_key,
    keyFingerprint: publisher.key_fingerprint,
  };
}

async function fetchPreflight(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  remoteReleaseId: string;
}): Promise<MarketplaceReleasePreflight> {
  try {
    const { client } = await marketplaceConnectionClient(input);
    const config = marketplaceConfig(input.env);
    return await client.getReleasePreflight(input.remoteReleaseId, {
      compat: config.edgecartVersion,
      edgecartVersion: config.edgecartVersion,
    });
  } catch (error) {
    throw marketplaceError(error);
  }
}

async function importRelease(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  remoteReleaseId: string;
  trustHash: string;
  preflight: MarketplaceReleasePreflight;
  actorId?: string;
}): Promise<{ releaseId: string }> {
  const release = input.preflight.release;
  if (!input.preflight.installable) {
    throw new CommerceError(
      "conflict",
      input.preflight.blocked_reason ?? "Marketplace release is not installable",
      input.preflight.blocked_reason ?? "marketplace_release_unavailable"
    );
  }
  if (release.trust_hash !== input.trustHash) {
    throw new CommerceError(
      "conflict",
      "Consent was given for a different trust contract",
      "marketplace_trust_changed"
    );
  }

  let bundle: Uint8Array;
  try {
    const { client } = await marketplaceConnectionClient(input);
    bundle = await client.downloadArtifact(
      release.remote_release_id,
      release.bundle_hash
    );
  } catch (error) {
    throw marketplaceError(error);
  }
  if (bundle.byteLength !== release.bundle_size) {
    throw new CommerceError(
      "conflict",
      "Downloaded bundle size does not match the release",
      "marketplace_bundle_mismatch"
    );
  }

  const imported = await kernel(input.env).importMarketplaceRelease({
    marketplaceOrigin: marketplaceConfig(input.env).origin,
    storeId: input.storeId,
    remoteReleaseId: release.remote_release_id,
    listingId: release.listing_id,
    manifestJson: JSON.stringify(release.manifest),
    bundleBase64: encodeBase64(bundle),
    expectedManifestHash: release.manifest_hash,
    expectedTrustHash: release.trust_hash,
    expectedBundleHash: release.bundle_hash,
    expectedBundleSize: release.bundle_size,
    publisher: requirePublisher(release),
    publisherSignature: release.publisher_signature,
    attestation: {
      kid: release.attestation.kid,
      payloadJson: JSON.stringify(release.attestation.payload),
      signature: release.attestation.signature,
    },
    actorId: input.actorId,
  });

  return { releaseId: imported.id };
}

export async function installMarketplaceRelease(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  remoteReleaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
  actorId?: string;
}): Promise<{
  pluginReleaseId: string;
  pluginInstallation: PluginInstallationDTO;
}> {
  const preflight = await fetchPreflight(input);
  await assertReleaseNotRevoked({
    db: input.db,
    storeId: input.storeId,
    marketplaceOrigin: marketplaceConfig(input.env).origin,
    pluginId: preflight.release.plugin_id,
    version: preflight.release.version,
  });
  const result = await importRelease({
    ...input,
    preflight,
  });
  const installation = await kernel(input.env).install({
    storeId: input.storeId,
    releaseId: result.releaseId,
    trustHash: preflight.release.trust_hash,
    grantedCapabilities: input.grantedCapabilities,
    actorId: input.actorId,
  });
  await deleteMarketplaceUpdate(input.db, input.storeId, preflight.release.plugin_id);
  return {
    pluginReleaseId: result.releaseId,
    pluginInstallation: installation,
  };
}

const REVOKE_ACTIONS = new Set([
  "yank",
  "takedown",
  "publisher_suspend",
]);

/**
 * A revocation can be consumed before the release is imported (the sync loop
 * marks it ignored). Re-check the latest receipt before importing/upgrading so
 * a tombstoned release cannot be installed later.
 */
async function assertReleaseNotRevoked(input: {
  db: CommerceDatabase;
  storeId: string;
  marketplaceOrigin: string;
  pluginId: string;
  version: string;
}): Promise<void> {
  const connections = await input.db
    .select({ revocationEpoch: storeMarketplaceConnection.revocationEpoch })
    .from(storeMarketplaceConnection)
    .where(
      and(
        eq(storeMarketplaceConnection.storeId, input.storeId),
        eq(
          storeMarketplaceConnection.marketplaceOrigin,
          input.marketplaceOrigin
        )
      )
    )
    .limit(1);
  const epoch = connections[0]?.revocationEpoch ?? 0;
  const rows = await input.db
    .select({ action: pluginMarketplaceRevocation.action })
    .from(pluginMarketplaceRevocation)
    .where(
      and(
        eq(pluginMarketplaceRevocation.storeId, input.storeId),
        eq(
          pluginMarketplaceRevocation.marketplaceOrigin,
          input.marketplaceOrigin
        ),
        eq(pluginMarketplaceRevocation.epoch, epoch),
        eq(pluginMarketplaceRevocation.pluginId, input.pluginId),
        eq(pluginMarketplaceRevocation.version, input.version)
      )
    )
    .orderBy(desc(pluginMarketplaceRevocation.seq))
    .limit(1);
  if (rows[0] && REVOKE_ACTIONS.has(rows[0].action)) {
    throw new CommerceError(
      "conflict",
      "This release was revoked by the marketplace",
      "marketplace_release_revoked"
    );
  }
}

function changedCapabilities(
  current: string[],
  next: string[]
): string[] {
  const currentSet = new Set(current);
  return next.filter((capability) => !currentSet.has(capability)).sort();
}

async function upsertUpdate(input: {
  db: CommerceDatabase;
  storeId: string;
  installationId: string | null;
  currentReleaseId: string | null;
  currentVersion: string;
  result: MarketplaceUpdateResult;
  installedCapabilities: string[];
  currentTrustHash?: string;
}): Promise<void> {
  const now = new Date();
  const release = input.result.release;
  const newCapabilities = release
    ? changedCapabilities(
        input.installedCapabilities,
        release.manifest.capabilities
      )
    : [];
  const values = {
    storeId: input.storeId,
    pluginId: input.result.plugin_id,
    installationId: input.installationId,
    currentReleaseId: input.currentReleaseId,
    currentVersion: input.currentVersion,
    availableReleaseId: release?.remote_release_id ?? null,
    availableVersion: release?.version ?? null,
    channel: release?.channel ?? "stable",
    updateKind:
      input.result.status === "revoked"
        ? ("revoked" as const)
        : input.result.status === "incompatible"
          ? ("incompatible" as const)
          : ("upgrade" as const),
    trustChanged:
      input.result.status === "update_available" &&
      release !== null &&
      release.trust_hash !== input.currentTrustHash,
    newCapabilities,
    blockedReason:
      input.result.status === "update_available"
        ? null
        : input.result.reason,
    status: "available" as const,
    checkedAt: now,
  };
  const existing = await input.db
    .select({
      id: pluginMarketplaceUpdate.id,
      availableReleaseId: pluginMarketplaceUpdate.availableReleaseId,
      dismissedAt: pluginMarketplaceUpdate.dismissedAt,
      status: pluginMarketplaceUpdate.status,
    })
    .from(pluginMarketplaceUpdate)
    .where(
      and(
        eq(pluginMarketplaceUpdate.storeId, input.storeId),
        eq(pluginMarketplaceUpdate.pluginId, input.result.plugin_id)
      )
    )
    .limit(1);
  if (existing[0]) {
    const superseded =
      existing[0].availableReleaseId !== values.availableReleaseId;
    await input.db
      .update(pluginMarketplaceUpdate)
      .set({
        ...values,
        // Re-checking the same target keeps a dismissal; a new target is a
        // fresh decision even if the previous one was dismissed.
        status:
          superseded || existing[0].status !== "dismissed"
            ? "available"
            : "dismissed",
        ...(superseded ? { dismissedAt: null, discoveredAt: now } : {}),
      })
      .where(eq(pluginMarketplaceUpdate.id, existing[0].id));
    return;
  }
  try {
    await input.db.insert(pluginMarketplaceUpdate).values({
      id: newId(ID_PREFIX.marketplaceUpdate),
      ...values,
      discoveredAt: now,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // A concurrent update check inserted the row first; merge into it.
    const raced = await input.db
      .select({ id: pluginMarketplaceUpdate.id })
      .from(pluginMarketplaceUpdate)
      .where(
        and(
          eq(pluginMarketplaceUpdate.storeId, input.storeId),
          eq(pluginMarketplaceUpdate.pluginId, input.result.plugin_id)
        )
      )
      .limit(1);
    if (!raced[0]) throw error;
    await input.db
      .update(pluginMarketplaceUpdate)
      .set(values)
      .where(eq(pluginMarketplaceUpdate.id, raced[0].id));
  }
}

export async function checkMarketplaceUpdates(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
}): Promise<MarketplaceUpdateDTO[]> {
  const { client, connection } = await marketplaceConnectionClient(input);
  const config = marketplaceConfig(input.env);
  const installed = await input.db
    .select({
      installation: pluginInstallation,
      release: pluginRelease,
    })
    .from(pluginInstallation)
    .innerJoin(
      pluginRelease,
      eq(pluginInstallation.releaseId, pluginRelease.id)
    )
    .where(
      and(
        eq(pluginInstallation.storeId, input.storeId),
        isNull(pluginInstallation.deletedAt),
        eq(pluginRelease.source, "marketplace"),
        eq(pluginRelease.marketplaceOrigin, connection.marketplaceOrigin)
      )
    );

  let response;
  try {
    response = await client.checkUpdates({
      contract_version: MARKETPLACE_CONTRACT_VERSION,
      edgecart_version: config.edgecartVersion,
      store: { id: input.storeId },
      plugins: installed.map(({ installation, release }) => ({
        plugin_id: installation.pluginId,
        version: installation.version,
        channel: installation.channel,
        publisher_id: release.marketplacePublisherId ?? undefined,
        trust_hash: release.trustHash,
        bundle_hash: release.bundleHash,
      })),
    });
  } catch (error) {
    throw marketplaceError(error);
  }

  if (connection.telemetryEnabled) {
    try {
      await client.sendHeartbeat({
        platform: { edgecart: config.edgecartVersion },
        installs: installed
          .filter(({ release }) => release.source === "marketplace")
          .map(({ installation }) => ({
            plugin_id: installation.pluginId,
            version: installation.version,
            status: installation.status === "disabled" ? "disabled" : "active",
          })),
      });
    } catch {
      // Telemetry is best effort and must never fail an update check.
    }
  }

  const installedByPlugin = new Map(
    installed.map(({ installation, release }) => [
      installation.pluginId,
      { installation, release },
    ])
  );

  for (const result of response.results) {
    const current = installedByPlugin.get(result.plugin_id);
    if (!current) continue;
    if (result.release) {
      // Never derive trust/permission changes from transport data: verify the
      // signed attestation and recompute the manifest hashes first. A bad
      // candidate is dropped along with any stale row for that plugin.
      try {
        await client.verifyReleaseMetadata(result.release, {
          edgecartVersion: config.edgecartVersion,
        });
      } catch {
        await deleteMarketplaceUpdate(
          input.db,
          input.storeId,
          result.plugin_id
        );
        continue;
      }
    }
    if (result.status === "update_available" && result.release) {
      if (
        compareSemver(
          result.release.version,
          current.installation.version
        ) <= 0
      ) {
        // Equal or older versions are never an update. Discard any row left
        // from an earlier check so the UI cannot apply a downgrade.
        await deleteMarketplaceUpdate(
          input.db,
          input.storeId,
          result.plugin_id
        );
        continue;
      }
      await upsertUpdate({
        db: input.db,
        storeId: input.storeId,
        installationId: current.installation.id,
        currentReleaseId: current.release.id,
        currentVersion: current.installation.version,
        result,
        installedCapabilities: current.release.manifest.capabilities ?? [],
        currentTrustHash: current.release.trustHash,
      });
    } else if (result.status === "revoked" || result.status === "incompatible") {
      await upsertUpdate({
        db: input.db,
        storeId: input.storeId,
        installationId: current.installation.id,
        currentReleaseId: current.release.id,
        currentVersion: current.installation.version,
        result,
        installedCapabilities: current.release.manifest.capabilities ?? [],
      });
    } else {
      await deleteMarketplaceUpdate(
        input.db,
        input.storeId,
        result.plugin_id
      );
    }
  }

  const now = new Date();
  await input.db
    .update(pluginMarketplaceUpdate)
    .set({ checkedAt: now })
    .where(eq(pluginMarketplaceUpdate.storeId, input.storeId));
  await input.db
    .update(storeMarketplaceConnection)
    .set({
      lastSyncAt: now,
      nextSyncAt: new Date(
        now.getTime() + connection.syncIntervalMinutes * 60_000
      ),
    })
    .where(eq(storeMarketplaceConnection.id, connection.id));
  return await listMarketplaceUpdates(input.db, input.storeId);
}

export async function listMarketplaceUpdates(
  db: CommerceDatabase,
  storeId: string
): Promise<MarketplaceUpdateDTO[]> {
  const rows = await db
    .select()
    .from(pluginMarketplaceUpdate)
    .where(
      and(
        eq(pluginMarketplaceUpdate.storeId, storeId),
        ne(pluginMarketplaceUpdate.status, "dismissed")
      )
    );
  return rows.map(toMarketplaceUpdateDTO);
}

export async function dismissMarketplaceUpdate(input: {
  db: CommerceDatabase;
  storeId: string;
  pluginId: string;
}): Promise<void> {
  await input.db
    .update(pluginMarketplaceUpdate)
    .set({ status: "dismissed", dismissedAt: new Date() })
    .where(
      and(
        eq(pluginMarketplaceUpdate.storeId, input.storeId),
        eq(pluginMarketplaceUpdate.pluginId, input.pluginId)
      )
    );
}

export async function deleteMarketplaceUpdate(
  db: CommerceDatabase,
  storeId: string,
  pluginId: string
): Promise<void> {
  await db
    .delete(pluginMarketplaceUpdate)
    .where(
      and(
        eq(pluginMarketplaceUpdate.storeId, storeId),
        eq(pluginMarketplaceUpdate.pluginId, pluginId)
      )
    );
}

export async function applyMarketplaceUpdate(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  pluginId: string;
  trustHash: string;
  grantedCapabilities: string[];
  actorId?: string;
}): Promise<PluginInstallationDTO> {
  const rows = await input.db
    .select()
    .from(pluginMarketplaceUpdate)
    .where(
      and(
        eq(pluginMarketplaceUpdate.storeId, input.storeId),
        eq(pluginMarketplaceUpdate.pluginId, input.pluginId)
      )
    )
    .limit(1);
  const update = rows[0];
  if (!update || !update.availableReleaseId) {
    throw new CommerceError(
      "not_found",
      "No marketplace update is available for this plugin",
      "marketplace_update_not_found"
    );
  }
  if (update.updateKind === "revoked") {
    throw new CommerceError(
      "conflict",
      "This release was revoked; uninstall it instead of upgrading",
      "marketplace_release_revoked"
    );
  }
  if (update.updateKind === "incompatible") {
    throw new CommerceError(
      "conflict",
      "This update is not compatible with this EdgeCart instance",
      "marketplace_update_incompatible"
    );
  }
  if (update.status !== "available") {
    throw new CommerceError(
      "conflict",
      "This update is no longer available; check for updates again",
      "marketplace_update_stale"
    );
  }
  const preflight = await fetchPreflight({
    db: input.db,
    env: input.env,
    storeId: input.storeId,
    remoteReleaseId: update.availableReleaseId,
  });
  // fetchPreflight verifies the attestation, hashes and publisher signature
  // before returning; repeat the compatibility direction check here because
  // the marketplace response is untrusted and the update row could be stale.
  if (preflight.release.trust_hash !== input.trustHash) {
    throw new CommerceError(
      "conflict",
      "Consent was given for a different trust contract",
      "marketplace_trust_changed"
    );
  }
  await assertReleaseNotRevoked({
    db: input.db,
    storeId: input.storeId,
    marketplaceOrigin: marketplaceConfig(input.env).origin,
    pluginId: preflight.release.plugin_id,
    version: preflight.release.version,
  });
  let installationId = update.installationId;
  if (!installationId) {
    const installRows = await input.db
      .select({ id: pluginInstallation.id })
      .from(pluginInstallation)
      .where(
        and(
          eq(pluginInstallation.storeId, input.storeId),
          eq(pluginInstallation.pluginId, input.pluginId),
          isNull(pluginInstallation.deletedAt)
        )
      )
      .limit(1);
    installationId = installRows[0]?.id ?? null;
  }
  if (!installationId) {
    throw new CommerceError(
      "not_found",
      "Plugin is not installed for this store",
      "plugin_not_installed"
    );
  }
  const currentRows = await input.db
    .select({ installation: pluginInstallation, release: pluginRelease })
    .from(pluginInstallation)
    .innerJoin(
      pluginRelease,
      eq(pluginInstallation.releaseId, pluginRelease.id)
    )
    .where(
      and(
        eq(pluginInstallation.id, installationId),
        eq(pluginInstallation.storeId, input.storeId),
        isNull(pluginInstallation.deletedAt)
      )
    )
    .limit(1);
  const current = currentRows[0];
  if (
    !current ||
    current.installation.pluginId !== input.pluginId ||
    current.installation.version !== update.currentVersion ||
    (update.currentReleaseId !== null &&
      current.release.id !== update.currentReleaseId) ||
    preflight.release.plugin_id !== input.pluginId ||
    compareSemver(
      preflight.release.version,
      current.installation.version
    ) <= 0
  ) {
    throw new CommerceError(
      "conflict",
      "The installed plugin changed since the update check; check for updates again",
      "marketplace_update_stale"
    );
  }

  const imported = await importRelease({
    db: input.db,
    env: input.env,
    storeId: input.storeId,
    remoteReleaseId: update.availableReleaseId,
    trustHash: input.trustHash,
    preflight,
    actorId: input.actorId,
  });
  const installation = await kernel(input.env).upgradeInstall({
    storeId: input.storeId,
    installId: installationId,
    releaseId: imported.releaseId,
    trustHash: preflight.release.trust_hash,
    grantedCapabilities: input.grantedCapabilities,
    actorId: input.actorId,
  });
  await deleteMarketplaceUpdate(input.db, input.storeId, input.pluginId);
  return installation;
}
