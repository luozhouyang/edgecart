import { and, desc, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  CommerceError,
  isUniqueViolation,
  newId,
  ID_PREFIX,
  type CommerceDatabase,
  type PluginReleaseRow,
} from "@edgecart/commerce-core";
import {
  decodeBase64,
  computePluginManifestHash,
  computePluginTrustHash,
  isEdgecartCompatible,
  parsePluginManifest,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  sha256Hex,
  verifyReleaseSignature,
} from "@edgecart/plugin-sdk";
import {
  verifyMarketplaceAttestationEnvelope,
  type MarketplaceAttestationEnvelope,
  type MarketplaceReleaseAttestation,
} from "@edgecart/marketplace-contract";
import { assertPluginReinstateCapacity } from "@edgecart/plugin-registry";
import {
  pluginMarketplaceRevocation,
  pluginRelease,
  pluginReview,
  storeMarketplaceConnection,
} from "@edgecart/commerce-core/schema";
import type {
  ApplyMarketplaceRevocationRpcInput,
  ImportMarketplaceReleaseRpcInput,
} from "@edgecart/plugin-runtime";

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const REVOKE_ACTIONS = new Set(["yank", "takedown", "publisher_suspend"]);
const KNOWN_REVOCATION_ACTIONS = new Set([
  "yank",
  "reinstate",
  "takedown",
  "publisher_suspend",
  "publisher_reinstate",
]);

export interface MarketplaceKernelEnv {
  DB: D1Database;
  PLUGIN_BUNDLES: R2Bucket;
  MARKETPLACE_TRUSTED_KEYS?: string;
  EDGECART_VERSION?: string;
}

function parseTrustedKeys(value: string | undefined): Record<string, string> {
  if (!value || value.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_TRUSTED_KEYS is not valid JSON",
      "marketplace_trust_not_configured"
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_TRUSTED_KEYS must be an object",
      "marketplace_trust_not_configured"
    );
  }
  const keys: Record<string, string> = {};
  for (const [kid, key] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof key !== "string" || key.trim().length === 0) {
      throw new CommerceError(
        "not_allowed",
        `MARKETPLACE_TRUSTED_KEYS.${kid} must be a base64 SPKI string`,
        "marketplace_trust_not_configured"
      );
    }
    keys[kid] = key.trim();
  }
  return keys;
}

function parseJsonObject(value: string, field: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CommerceError("invalid_data", `${field} must be valid JSON`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
  return parsed as Record<string, unknown>;
}

function bundleKey(
  marketplaceOrigin: string,
  pluginId: string,
  version: string,
  bundleHash: string
): string {
  const host = new URL(marketplaceOrigin).host;
  return `marketplace/${host}/${pluginId}/${version}/${bundleHash}.js`;
}

async function latestRevocationReceipt(input: {
  db: CommerceDatabase;
  storeId: string;
  marketplaceOrigin: string;
  epoch: number;
  pluginId: string;
  version: string;
}): Promise<{
  action: string;
  epoch: number;
  seq: number;
  effectiveAt: Date | null;
  reasonCode: string | null;
  reason: string | null;
} | null> {
  const rows = await input.db
    .select({
      action: pluginMarketplaceRevocation.action,
      epoch: pluginMarketplaceRevocation.epoch,
      seq: pluginMarketplaceRevocation.seq,
      effectiveAt: pluginMarketplaceRevocation.effectiveAt,
      reasonCode: pluginMarketplaceRevocation.reasonCode,
      reason: pluginMarketplaceRevocation.reason,
    })
    .from(pluginMarketplaceRevocation)
    .where(
      and(
        eq(pluginMarketplaceRevocation.storeId, input.storeId),
        eq(
          pluginMarketplaceRevocation.marketplaceOrigin,
          input.marketplaceOrigin
        ),
        eq(pluginMarketplaceRevocation.epoch, input.epoch),
        eq(pluginMarketplaceRevocation.pluginId, input.pluginId),
        eq(pluginMarketplaceRevocation.version, input.version)
      )
    )
    .orderBy(desc(pluginMarketplaceRevocation.seq))
    .limit(1);
  return rows[0] ?? null;
}

async function getById(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseRow | null> {
  const rows = await db
    .select()
    .from(pluginRelease)
    .where(eq(pluginRelease.id, releaseId))
    .limit(1);
  return rows[0] ?? null;
}

async function getByRemote(
  db: CommerceDatabase,
  marketplaceOrigin: string,
  remoteReleaseId: string
): Promise<PluginReleaseRow | null> {
  const rows = await db
    .select()
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.marketplaceOrigin, marketplaceOrigin),
        eq(pluginRelease.marketplaceReleaseId, remoteReleaseId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function getMarketplaceImport(input: {
  db: CommerceDatabase;
  marketplaceOrigin: string;
  remoteReleaseId: string;
}): Promise<PluginReleaseRow | null> {
  return await getByRemote(
    input.db,
    input.marketplaceOrigin,
    input.remoteReleaseId
  );
}

async function applyConsumedReceipt(input: {
  db: CommerceDatabase;
  storeId: string | undefined;
  marketplaceOrigin: string;
  remoteReleaseId: string;
  pluginId: string;
  version: string;
  release: PluginReleaseRow;
}): Promise<PluginReleaseRow> {
  if (!input.storeId) return input.release;
  // Receipts belong to the epoch the connection is currently replaying. An
  // older epoch's receipts are stale and must not be applied to a new import.
  const connectionRows = await input.db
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
  const epoch = connectionRows[0]?.revocationEpoch ?? 0;
  const receipt = await latestRevocationReceipt({
    db: input.db,
    storeId: input.storeId,
    marketplaceOrigin: input.marketplaceOrigin,
    epoch,
    pluginId: input.pluginId,
    version: input.version,
  });
  if (!receipt || !REVOKE_ACTIONS.has(receipt.action)) return input.release;
  const updated = await applyMarketplaceRevocation({
    db: input.db,
    data: {
      marketplaceOrigin: input.marketplaceOrigin,
      epoch: receipt.epoch,
      seq: receipt.seq,
      remoteReleaseId: input.remoteReleaseId,
      pluginId: input.pluginId,
      version: input.version,
      action: receipt.action as
        | "yank"
        | "takedown"
        | "publisher_suspend",
      reasonCode: receipt.reasonCode ?? undefined,
      reason: receipt.reason ?? undefined,
      effectiveAt: receipt.effectiveAt?.toISOString(),
    },
  });
  return updated ?? input.release;
}

export async function importMarketplaceRelease(input: {
  db: CommerceDatabase;
  env: MarketplaceKernelEnv;
  data: ImportMarketplaceReleaseRpcInput;
}): Promise<PluginReleaseRow> {
  const data = input.data;
  const trustedKeys = parseTrustedKeys(input.env.MARKETPLACE_TRUSTED_KEYS);
  if (Object.keys(trustedKeys).length === 0) {
    throw new CommerceError(
      "not_allowed",
      "Marketplace trusted keys are not configured",
      "marketplace_trust_not_configured"
    );
  }
  const trustedKey = trustedKeys[data.attestation.kid];
  if (!trustedKey) {
    throw new CommerceError(
      "not_allowed",
      `No trusted marketplace key for kid ${data.attestation.kid}`,
      "marketplace_trust_not_configured"
    );
  }

  const attestation: MarketplaceAttestationEnvelope = {
    kid: data.attestation.kid,
    payload: parseJsonObject(
      data.attestation.payloadJson,
      "attestation.payloadJson"
    ) as unknown as MarketplaceReleaseAttestation,
    signature: data.attestation.signature,
  };
  const payload = await verifyMarketplaceAttestationEnvelope(
    trustedKey,
    attestation
  );
  if (!payload) {
    throw new CommerceError(
      "invalid_data",
      "Marketplace attestation signature is invalid",
      "marketplace_attestation_invalid"
    );
  }
  if (payload.marketplace !== data.marketplaceOrigin) {
    throw new CommerceError(
      "invalid_data",
      "Attestation was issued by a different marketplace",
      "marketplace_attestation_mismatch"
    );
  }
  if (payload.listing_id !== data.listingId) {
    throw new CommerceError(
      "conflict",
      "Attestation listing id does not match the preflight release",
      "marketplace_listing_mismatch"
    );
  }

  if (
    new TextEncoder().encode(data.manifestJson).byteLength > MAX_MANIFEST_BYTES
  ) {
    throw new CommerceError(
      "invalid_data",
      "Plugin manifest is too large",
      "marketplace_manifest_too_large"
    );
  }
  const manifest = parsePluginManifest(
    parseJsonObject(data.manifestJson, "manifestJson")
  );
  if (payload.channel !== "stable") {
    throw new CommerceError(
      "invalid_data",
      "Only stable marketplace releases are supported in v1",
      "marketplace_channel_unsupported"
    );
  }
  if (manifest.runtime !== "sandboxed") {
    throw new CommerceError(
      "invalid_data",
      "Only sandboxed marketplace releases can be imported",
      "marketplace_runtime_unsupported"
    );
  }
  if (manifest.id !== payload.plugin_id || manifest.version !== payload.version) {
    throw new CommerceError(
      "conflict",
      "Manifest id/version does not match the attestation",
      "marketplace_manifest_mismatch"
    );
  }
  if (!manifest.id.startsWith(`${data.publisher.namespace}.`)) {
    throw new CommerceError(
      "conflict",
      "Plugin id is outside the publisher namespace",
      "marketplace_namespace_mismatch"
    );
  }
  if (
    manifest.publisher?.id !== undefined &&
    manifest.publisher.id !== data.publisher.namespace
  ) {
    throw new CommerceError(
      "conflict",
      "Manifest publisher id does not match the marketplace publisher",
      "marketplace_publisher_mismatch"
    );
  }
  if (
    manifest.publisher?.name !== undefined &&
    manifest.publisher.name !== data.publisher.name
  ) {
    throw new CommerceError(
      "conflict",
      "Manifest publisher name does not match the marketplace publisher",
      "marketplace_publisher_mismatch"
    );
  }

  const manifestHash = await computePluginManifestHash(manifest);
  const trustHash = await computePluginTrustHash(manifest);
  if (
    manifestHash !== payload.manifest_hash ||
    trustHash !== payload.trust_hash ||
    manifestHash !== data.expectedManifestHash ||
    trustHash !== data.expectedTrustHash
  ) {
    throw new CommerceError(
      "conflict",
      "Manifest or trust hash does not match the submitted release",
      "marketplace_manifest_mismatch"
    );
  }

  const maxBundleBase64 = Math.ceil(MAX_BUNDLE_BYTES / 3) * 4 + 4;
  if (data.bundleBase64.length > maxBundleBase64) {
    throw new CommerceError(
      "invalid_data",
      "Plugin bundle is too large",
      "marketplace_bundle_too_large"
    );
  }
  const bundle = decodeBase64(data.bundleBase64);
  if (bundle.byteLength > MAX_BUNDLE_BYTES) {
    throw new CommerceError(
      "invalid_data",
      "Plugin bundle is too large",
      "marketplace_bundle_too_large"
    );
  }
  const bundleHash = await sha256Hex(bundle);
  if (
    bundleHash !== payload.bundle_hash ||
    bundleHash !== data.expectedBundleHash ||
    bundle.byteLength !== payload.bundle_size ||
    bundle.byteLength !== data.expectedBundleSize
  ) {
    throw new CommerceError(
      "conflict",
      "Bundle hash or size does not match the submitted release",
      "marketplace_bundle_mismatch"
    );
  }

  if (
    data.publisher.id !== payload.publisher.id ||
    data.publisher.keyId !== payload.publisher.key_id ||
    data.publisher.namespace !== payload.publisher.namespace
  ) {
    throw new CommerceError(
      "conflict",
      "Publisher identity does not match the attestation",
      "marketplace_publisher_mismatch"
    );
  }
  const fingerprint = await publisherKeyFingerprint(data.publisher.publicKey);
  if (
    fingerprint !== payload.publisher.key_fingerprint ||
    fingerprint !== data.publisher.keyFingerprint
  ) {
    throw new CommerceError(
      "conflict",
      "Publisher key fingerprint does not match the attestation",
      "marketplace_publisher_key_mismatch"
    );
  }
  const signatureValid = await verifyReleaseSignature(
    data.publisher.publicKey,
    releaseSignaturePayload(
      payload.plugin_id,
      payload.version,
      payload.trust_hash,
      payload.bundle_hash
    ),
    data.publisherSignature
  );
  if (!signatureValid) {
    throw new CommerceError(
      "invalid_data",
      "Publisher release signature is invalid",
      "marketplace_publisher_signature_invalid"
    );
  }
  if (!isEdgecartCompatible(manifest, input.env.EDGECART_VERSION ?? "0.1.0")) {
    throw new CommerceError(
      "conflict",
      `Release does not accept EdgeCart ${input.env.EDGECART_VERSION ?? "0.1.0"}`,
      "marketplace_incompatible"
    );
  }

  const existingRemote = await getByRemote(
    input.db,
    data.marketplaceOrigin,
    data.remoteReleaseId
  );
  if (existingRemote) {
    if (
      existingRemote.trustHash === trustHash &&
      existingRemote.bundleHash === bundleHash &&
      existingRemote.manifestHash === manifestHash
    ) {
      return await applyConsumedReceipt({
        db: input.db,
        storeId: data.storeId,
        marketplaceOrigin: data.marketplaceOrigin,
        remoteReleaseId: data.remoteReleaseId,
        pluginId: manifest.id,
        version: manifest.version,
        release: existingRemote,
      });
    }
    throw new CommerceError(
      "conflict",
      "Marketplace release was already imported with different content",
      "marketplace_release_conflict"
    );
  }

  const existingVersion = await input.db
    .select()
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.pluginId, manifest.id),
        eq(pluginRelease.version, manifest.version)
      )
    )
    .limit(1);
  if (existingVersion[0]) {
    throw new CommerceError(
      "conflict",
      `Plugin ${manifest.id}@${manifest.version} already exists from ${existingVersion[0].source}`,
      "marketplace_source_conflict"
    );
  }

  const priorLocal = await input.db
    .select({ id: pluginRelease.id })
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.pluginId, manifest.id),
        eq(pluginRelease.source, "local")
      )
    )
    .limit(1);
  if (priorLocal[0]) {
    throw new CommerceError(
      "conflict",
      "Plugin id is already owned by a local registry release",
      "marketplace_source_conflict"
    );
  }

  const priorMarketplace = await input.db
    .select()
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.pluginId, manifest.id),
        eq(pluginRelease.source, "marketplace"),
        ne(pluginRelease.marketplaceOrigin, data.marketplaceOrigin)
      )
    )
    .limit(1);
  if (priorMarketplace[0]) {
    throw new CommerceError(
      "conflict",
      "Plugin is already owned by a different marketplace",
      "marketplace_source_conflict"
    );
  }
  const priorPublisher = await input.db
    .select()
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.pluginId, manifest.id),
        eq(pluginRelease.source, "marketplace")
      )
    )
    .limit(1);
  if (
    priorPublisher[0] &&
    (priorPublisher[0].marketplacePublisherId !== data.publisher.id ||
      priorPublisher[0].marketplacePublisherNamespace !==
        data.publisher.namespace)
  ) {
    throw new CommerceError(
      "conflict",
      "Plugin publisher changed across marketplace releases",
      "marketplace_publisher_mismatch"
    );
  }

  const objectKey = bundleKey(
    data.marketplaceOrigin,
    manifest.id,
    manifest.version,
    bundleHash
  );
  const head = await input.env.PLUGIN_BUNDLES.head(objectKey);
  if (!head) {
    await input.env.PLUGIN_BUNDLES.put(objectKey, bundle, {
      httpMetadata: { contentType: "application/javascript; charset=utf-8" },
      customMetadata: {
        sha256: bundleHash,
        plugin_id: manifest.id,
        version: manifest.version,
        marketplace_origin: data.marketplaceOrigin,
      },
    });
  }

  const releaseId = newId(ID_PREFIX.pluginRelease);
  const publishedAt = new Date(payload.published_at);
  const now = new Date();
  let release: PluginReleaseRow | undefined;
  try {
    const [releaseRows] = await input.db.batch([
      input.db
        .insert(pluginRelease)
        .values({
          id: releaseId,
          pluginId: manifest.id,
          version: manifest.version,
          manifest,
          trustHash,
          manifestHash,
          source: "marketplace",
          bundleKey: objectKey,
          bundleHash,
          signature: data.publisherSignature,
          publisherId: null,
          reviewStatus: "approved",
          publishedAt,
          yankedAt: null,
          marketplaceOrigin: data.marketplaceOrigin,
          marketplaceReleaseId: data.remoteReleaseId,
          marketplaceListingId: data.listingId,
          marketplacePublisherId: data.publisher.id,
          marketplacePublisherNamespace: data.publisher.namespace,
          marketplaceAttestation: attestation,
          marketplaceAttestationKid: data.attestation.kid,
          marketplaceAttestationSignature: data.attestation.signature,
          marketplacePublishedAt: publishedAt,
          marketplaceRevokedAt: null,
          marketplaceRevocationSeq: null,
          yankSource: null,
          yankReason: null,
        })
        .returning(),
      input.db.insert(pluginReview).values({
        id: newId(ID_PREFIX.pluginReview),
        releaseId,
        status: "approved",
        reviewerId: `marketplace:${data.attestation.kid}`,
        note: `Imported from ${data.marketplaceOrigin} (${data.remoteReleaseId}) at ${now.toISOString()}`,
      }),
    ]);
    release = releaseRows[0] as PluginReleaseRow | undefined;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await getByRemote(
        input.db,
        data.marketplaceOrigin,
        data.remoteReleaseId
      );
      if (
        raced &&
        raced.trustHash === trustHash &&
        raced.bundleHash === bundleHash &&
        raced.manifestHash === manifestHash
      ) {
        return raced;
      }
      throw new CommerceError(
        "conflict",
        "Marketplace release was imported concurrently with different content",
        "marketplace_release_conflict"
      );
    }
    throw error;
  }
  if (!release) {
    throw new CommerceError(
      "unexpected_state",
      "Marketplace release could not be saved",
      "marketplace_import_failed"
    );
  }
  return await applyConsumedReceipt({
    db: input.db,
    storeId: data.storeId,
    marketplaceOrigin: data.marketplaceOrigin,
    remoteReleaseId: data.remoteReleaseId,
    pluginId: manifest.id,
    version: manifest.version,
    release,
  });
}

export async function applyMarketplaceRevocation(input: {
  db: CommerceDatabase;
  data: ApplyMarketplaceRevocationRpcInput;
}): Promise<PluginReleaseRow | null> {
  const data = input.data;
  if (!KNOWN_REVOCATION_ACTIONS.has(data.action)) {
    throw new CommerceError(
      "invalid_data",
      `Unknown marketplace revocation action: ${String(data.action)}`,
      "marketplace_revocation_unknown_action"
    );
  }
  let release = await getByRemote(
    input.db,
    data.marketplaceOrigin,
    data.remoteReleaseId
  );
  if (!release) {
    const rows = await input.db
      .select()
      .from(pluginRelease)
      .where(
        and(
          eq(pluginRelease.pluginId, data.pluginId),
          eq(pluginRelease.version, data.version),
          eq(pluginRelease.source, "marketplace"),
          eq(pluginRelease.marketplaceOrigin, data.marketplaceOrigin)
        )
      )
      .limit(1);
    release = rows[0] ?? null;
  }
  if (!release) return null;
  if (
    release.pluginId !== data.pluginId ||
    release.version !== data.version ||
    (release.marketplaceReleaseId !== null &&
      release.marketplaceReleaseId !== data.remoteReleaseId)
  ) {
    throw new CommerceError(
      "conflict",
      "Revocation event does not match the imported release",
      "marketplace_revocation_mismatch"
    );
  }
  // Ordering is lexicographic on (epoch, seq): a higher epoch always wins, a
  // lower epoch is ignored, and within one epoch only a greater sequence
  // applies. A delayed event from a reset epoch must not undo newer state.
  if (
    data.epoch < release.marketplaceRevocationEpoch ||
    (data.epoch === release.marketplaceRevocationEpoch &&
      release.marketplaceRevocationSeq !== null &&
      data.seq <= release.marketplaceRevocationSeq)
  ) {
    return release;
  }

  const now = new Date();
  const effectiveAt = data.effectiveAt ? new Date(data.effectiveAt) : now;
  const revoke = data.action === "yank" ||
    data.action === "takedown" ||
    data.action === "publisher_suspend";
  const inOrder = or(
    lt(pluginRelease.marketplaceRevocationEpoch, data.epoch),
    and(
      eq(pluginRelease.marketplaceRevocationEpoch, data.epoch),
      or(
        isNull(pluginRelease.marketplaceRevocationSeq),
        lt(pluginRelease.marketplaceRevocationSeq, data.seq)
      )
    )
  );
  const reason = data.reasonCode ?? data.reason ?? data.action;
  if (revoke) {
    // An operator yank is an independent local kill switch. Evaluate the
    // predicate inside the UPDATE so a concurrent operator yank that lands
    // between the read and the write still wins.
    const rows = await input.db
      .update(pluginRelease)
      .set({
        marketplaceRevokedAt: effectiveAt,
        marketplaceRevocationEpoch: data.epoch,
        marketplaceRevocationSeq: data.seq,
        yankedAt: sql`case when ${pluginRelease.yankSource} = 'operator' then ${pluginRelease.yankedAt} else ${now.getTime()} end`,
        yankSource: sql`case when ${pluginRelease.yankSource} = 'operator' then 'operator' else 'marketplace' end`,
        yankReason: sql`case when ${pluginRelease.yankSource} = 'operator' then ${pluginRelease.yankReason} else ${reason} end`,
      })
      .where(and(eq(pluginRelease.id, release.id), inOrder))
      .returning();
    return rows[0] ?? (await getById(input.db, release.id)) ?? release;
  }

  const reinstate = async (): Promise<PluginReleaseRow> => {
    const rows = await input.db
      .update(pluginRelease)
      .set({
        marketplaceRevokedAt: null,
        marketplaceRevocationEpoch: data.epoch,
        marketplaceRevocationSeq: data.seq,
        yankedAt: sql`case when ${pluginRelease.yankSource} = 'operator' then ${pluginRelease.yankedAt} else null end`,
        yankSource: sql`case when ${pluginRelease.yankSource} = 'operator' then 'operator' else null end`,
        yankReason: sql`case when ${pluginRelease.yankSource} = 'operator' then ${pluginRelease.yankReason} else null end`,
      })
      .where(and(eq(pluginRelease.id, release.id), inOrder))
      .returning();
    return rows[0] ?? (await getById(input.db, release.id)) ?? release;
  };

  if (release.marketplaceRevokedAt || release.yankSource === "marketplace") {
    // Clearing the marketplace revocation makes every active installation of
    // this release effective again; enforce the same per-hook capacity check
    // as the operator reinstate path while holding each store's control lock.
    return (
      (await assertPluginReinstateCapacity(
        input.db,
        release.id,
        reinstate
      )) ?? release
    );
  }
  return await reinstate();
}
