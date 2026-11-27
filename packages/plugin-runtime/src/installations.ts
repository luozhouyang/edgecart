import {
  and,
  desc,
  eq,
  isNull,
} from "drizzle-orm";
import {
  CommerceError,
  ID_PREFIX,
  isUniqueViolation,
  newId,
  pluginConsent,
  pluginAuditLog,
  pluginInstallation,
  pluginRelease,
  toPluginInstallationDTO,
  toPluginReleaseDTO,
  type CommerceDatabase,
  type PluginInstallationDTO,
  type PluginInstallationRow,
  type PluginReleaseDTO,
  type PluginReleaseRow,
} from "@edgecart/commerce-core";
import {
  PLUGIN_HOOK_CAPABILITY,
  computePluginTrustHash,
  parsePluginManifest,
  type PluginCapability,
  type PluginHook,
  type PluginManifest,
} from "@edgecart/plugin-sdk";

const MAX_SETTINGS_BYTES = 32 * 1024;
const BUNDLE_HASH_PATTERN = /^[a-f0-9]{64}$/;

export interface PublishPluginReleaseInput {
  db: CommerceDatabase;
  manifest: unknown;
  bundleKey: string;
  bundleHash: string;
  signature?: string | null;
}

export interface InstallPluginInput {
  db: CommerceDatabase;
  storeId: string;
  releaseId: string;
  grantedCapabilities: string[];
  trustHash: string;
  actorId?: string;
}

export interface ActivePluginInstallation {
  installation: PluginInstallationRow;
  release: PluginReleaseRow;
  manifest: PluginManifest;
}

/**
 * Best-effort control-plane audit. The mutation has already committed, so an
 * audit failure is logged instead of turning a successful operation into an
 * error response; the row remains visible in the Worker logs.
 */
export async function recordPluginAudit(
  db: CommerceDatabase,
  input: {
    storeId: string;
    installId?: string;
    actorId?: string;
    action: string;
    capability?: string;
    detail?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    await db.insert(pluginAuditLog).values({
      id: newId(ID_PREFIX.pluginAudit),
      storeId: input.storeId,
      installId: input.installId ?? null,
      actorId: input.actorId ?? null,
      action: input.action,
      capability: input.capability ?? null,
      detail: input.detail ?? {},
    });
  } catch (error) {
    console.error("Failed to record plugin audit", error);
  }
}

function assertReleaseHash(bundleHash: string): void {
  if (!BUNDLE_HASH_PATTERN.test(bundleHash)) {
    throw new CommerceError(
      "invalid_data",
      "bundle_hash must be a SHA-256 hex digest"
    );
  }
}

function validateGrantedCapabilities(
  manifest: PluginManifest,
  granted: string[]
): PluginCapability[] {
  const grantedSet = new Set(granted);
  for (const capability of grantedSet) {
    if (!manifest.capabilities.includes(capability as PluginCapability)) {
      throw new CommerceError(
        "invalid_data",
        `Capability was not declared by the plugin: ${capability}`
      );
    }
  }

  const missing = manifest.capabilities.filter(
    (capability) => !grantedSet.has(capability)
  );
  if (missing.length > 0) {
    throw new CommerceError(
      "invalid_data",
      `All declared capabilities must be granted: ${missing.join(", ")}`
    );
  }

  for (const hook of manifest.hooks) {
    const required = PLUGIN_HOOK_CAPABILITY[hook as PluginHook];
    if (required && !grantedSet.has(required)) {
      throw new CommerceError(
        "invalid_data",
        `Hook ${hook} requires capability ${required}`
      );
    }
  }

  if (manifest.storage && !grantedSet.has("storage")) {
    throw new CommerceError(
      "invalid_data",
      "Plugin storage requires the storage capability"
    );
  }

  return [...grantedSet] as PluginCapability[];
}

function validateSettings(settings: unknown): Record<string, unknown> {
  if (
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings)
  ) {
    throw new CommerceError("invalid_data", "settings must be an object");
  }
  const serialized = JSON.stringify(settings);
  if (serialized.length > MAX_SETTINGS_BYTES) {
    throw new CommerceError(
      "invalid_data",
      `settings must be at most ${MAX_SETTINGS_BYTES} bytes`
    );
  }
  return settings as Record<string, unknown>;
}

export async function publishPluginRelease(
  input: PublishPluginReleaseInput
): Promise<PluginReleaseDTO> {
  const manifest = parsePluginManifest(input.manifest);
  assertReleaseHash(input.bundleHash);
  const trustHash = await computePluginTrustHash(manifest);
  const id = newId(ID_PREFIX.pluginRelease);

  try {
    await input.db.insert(pluginRelease).values({
      id,
      pluginId: manifest.id,
      version: manifest.version,
      manifest: manifest as unknown as Record<string, unknown>,
      trustHash,
      bundleKey: input.bundleKey,
      bundleHash: input.bundleHash,
      signature: input.signature ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        `Release already exists: ${manifest.id}@${manifest.version}`
      );
    }
    throw error;
  }

  const [row] = await input.db
    .select()
    .from(pluginRelease)
    .where(eq(pluginRelease.id, id))
    .limit(1);
  return toPluginReleaseDTO(row);
}

export async function listPluginReleases(
  db: CommerceDatabase,
  pluginId?: string
): Promise<PluginReleaseDTO[]> {
  const rows = await db
    .select()
    .from(pluginRelease)
    .where(pluginId ? eq(pluginRelease.pluginId, pluginId) : undefined)
    .orderBy(desc(pluginRelease.publishedAt));
  return rows.map(toPluginReleaseDTO);
}

export async function getPluginReleaseRow(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseRow> {
  const [row] = await db
    .select()
    .from(pluginRelease)
    .where(eq(pluginRelease.id, releaseId))
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Plugin release not found");
  }
  return row;
}

export async function getPluginRelease(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseDTO> {
  return toPluginReleaseDTO(await getPluginReleaseRow(db, releaseId));
}

export async function installPluginRelease(
  input: InstallPluginInput
): Promise<PluginInstallationDTO> {
  const release = await getPluginReleaseRow(input.db, input.releaseId);
  if (release.yankedAt) {
    throw new CommerceError("conflict", "Plugin release was yanked");
  }
  if (release.trustHash !== input.trustHash) {
    throw new CommerceError(
      "conflict",
      "Consent was given for a different trust contract"
    );
  }
  const manifest = parsePluginManifest(release.manifest);
  if (manifest.runtime !== "sandboxed") {
    // Native plugins are compiled into the host; the kernel cannot execute
    // them, so accepting the install would silently do nothing at hook time.
    throw new CommerceError(
      "conflict",
      "Only sandboxed releases can be installed through the plugin kernel"
    );
  }
  const capabilities = validateGrantedCapabilities(
    manifest,
    input.grantedCapabilities
  );

  const [existing] = await input.db
    .select({ id: pluginInstallation.id })
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.storeId, input.storeId),
        eq(pluginInstallation.pluginId, manifest.id)
      )
    )
    .limit(1);
  if (existing) {
    throw new CommerceError(
      "conflict",
      `Plugin ${manifest.id} is already installed for this store`
    );
  }

  const installId = newId(ID_PREFIX.pluginInstallation);
  const consentId = newId(ID_PREFIX.pluginConsent);
  const now = new Date();

  await input.db.batch([
    input.db.insert(pluginInstallation).values({
      id: installId,
      storeId: input.storeId,
      releaseId: release.id,
      pluginId: manifest.id,
      version: manifest.version,
      status: "active",
      grantedCapabilities: capabilities,
      trustHash: release.trustHash,
      settings: {},
      installedBy: input.actorId ?? null,
    }),
    input.db.insert(pluginConsent).values({
      id: consentId,
      installationId: installId,
      releaseId: release.id,
      capabilities,
      trustHash: release.trustHash,
      acceptedBy: input.actorId ?? "unknown",
      acceptedAt: now,
    }),
  ] as never);

  await recordPluginAudit(input.db, {
    storeId: input.storeId,
    installId,
    actorId: input.actorId,
    action: "plugin.install",
    detail: {
      release_id: release.id,
      plugin_id: manifest.id,
      version: manifest.version,
      capabilities,
    },
  });

  return await getPluginInstallation(
    input.db,
    input.storeId,
    installId
  );
}

export async function listPluginInstallations(
  db: CommerceDatabase,
  storeId: string
): Promise<PluginInstallationDTO[]> {
  const rows = await db
    .select()
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.storeId, storeId),
        isNull(pluginInstallation.deletedAt)
      )
    )
    .orderBy(desc(pluginInstallation.createdAt));
  return rows.map(toPluginInstallationDTO);
}

export async function getPluginInstallationRow(
  db: CommerceDatabase,
  storeId: string,
  installId: string
): Promise<PluginInstallationRow> {
  const [row] = await db
    .select()
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.id, installId),
        eq(pluginInstallation.storeId, storeId)
      )
    )
    .limit(1);
  if (!row || row.deletedAt) {
    throw new CommerceError("not_found", "Plugin installation not found");
  }
  return row;
}

export async function getPluginInstallation(
  db: CommerceDatabase,
  storeId: string,
  installId: string
): Promise<PluginInstallationDTO> {
  return toPluginInstallationDTO(
    await getPluginInstallationRow(db, storeId, installId)
  );
}

export async function setPluginInstallationEnabled(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  enabled: boolean,
  actorId?: string
): Promise<PluginInstallationDTO> {
  const row = await getPluginInstallationRow(db, storeId, installId);
  if (row.status === "removed") {
    throw new CommerceError("conflict", "Plugin installation was removed");
  }
  if (enabled && row.status === "active") {
    return toPluginInstallationDTO(row);
  }
  if (!enabled && row.status === "disabled") {
    return toPluginInstallationDTO(row);
  }
  if (!["active", "disabled"].includes(row.status)) {
    throw new CommerceError(
      "conflict",
      `Cannot change plugin status from ${row.status}`
    );
  }

  await db
    .update(pluginInstallation)
    .set({
      status: enabled ? "active" : "disabled",
      disabledAt: enabled ? null : new Date(),
    })
    .where(
      and(
        eq(pluginInstallation.id, installId),
        eq(pluginInstallation.storeId, storeId)
      )
    );

  await recordPluginAudit(db, {
    storeId,
    installId,
    actorId,
    action: enabled ? "plugin.enable" : "plugin.disable",
  });

  return await getPluginInstallation(db, storeId, installId);
}

export async function updatePluginInstallationSettings(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  settings: unknown,
  actorId?: string
): Promise<PluginInstallationDTO> {
  await getPluginInstallationRow(db, storeId, installId);
  const normalized = validateSettings(settings);
  await db
    .update(pluginInstallation)
    .set({ settings: normalized })
    .where(
      and(
        eq(pluginInstallation.id, installId),
        eq(pluginInstallation.storeId, storeId)
      )
    );
  await recordPluginAudit(db, {
    storeId,
    installId,
    actorId,
    action: "plugin.settings.update",
    // Values may hold secrets; only the changed keys are recorded.
    detail: { keys: Object.keys(normalized).sort() },
  });
  return await getPluginInstallation(db, storeId, installId);
}

export async function uninstallPlugin(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  actorId?: string
): Promise<PluginInstallationDTO> {
  const row = await getPluginInstallationRow(db, storeId, installId);
  await db
    .update(pluginInstallation)
    .set({
      status: "removed",
      deletedAt: new Date(),
      disabledAt: new Date(),
    })
    .where(
      and(
        eq(pluginInstallation.id, row.id),
        eq(pluginInstallation.storeId, storeId)
      )
    );
  await recordPluginAudit(db, {
    storeId,
    installId: row.id,
    actorId,
    action: "plugin.uninstall",
    detail: { plugin_id: row.pluginId, version: row.version },
  });
  return toPluginInstallationDTO({
    ...row,
    status: "removed",
    deletedAt: new Date(),
    disabledAt: new Date(),
  });
}

export async function markPluginInstallationError(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  message: string
): Promise<void> {
  await db
    .update(pluginInstallation)
    .set({ status: "failed", lastError: message.slice(0, 1_000) })
    .where(
      and(
        eq(pluginInstallation.id, installId),
        eq(pluginInstallation.storeId, storeId)
      )
    );
}

export async function getActivePluginInstallationsForHook(
  db: CommerceDatabase,
  storeId: string,
  hook: PluginHook
): Promise<ActivePluginInstallation[]> {
  const rows = await db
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
        eq(pluginInstallation.storeId, storeId),
        eq(pluginInstallation.status, "active"),
        isNull(pluginInstallation.deletedAt)
      )
    );

  const active: ActivePluginInstallation[] = [];
  for (const row of rows) {
    let manifest: PluginManifest;
    try {
      manifest = parsePluginManifest(row.release.manifest);
    } catch (error) {
      await markPluginInstallationError(
        db,
        storeId,
        row.installation.id,
        error instanceof Error ? error.message : String(error)
      );
      continue;
    }
    if (manifest.hooks.includes(hook)) {
      active.push({
        installation: row.installation,
        release: row.release,
        manifest,
      });
    }
  }

  return active.sort((left, right) =>
    left.installation.pluginId.localeCompare(right.installation.pluginId)
  );
}

/**
 * Active installations whose release has not been yanked. Used by the
 * storefront UI endpoint, which renders manifest-declared blocks for any
 * plugin, regardless of which hooks it subscribes to.
 *
 * A release with an unparseable manifest is skipped instead of failing the
 * caller: one broken installation must not take the whole storefront down.
 * This is deliberately read-only, unlike the hook lookup, which records the
 * error on the installation.
 */
export async function getActivePluginInstallationsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<ActivePluginInstallation[]> {
  const rows = await db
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
        eq(pluginInstallation.storeId, storeId),
        eq(pluginInstallation.status, "active"),
        isNull(pluginInstallation.deletedAt),
        isNull(pluginRelease.yankedAt)
      )
    );

  const active: ActivePluginInstallation[] = [];
  for (const row of rows) {
    let manifest: PluginManifest;
    try {
      manifest = parsePluginManifest(row.release.manifest);
    } catch (error) {
      console.error(
        `Skipping plugin installation ${row.installation.id} with an invalid manifest`,
        error
      );
      continue;
    }
    active.push({
      installation: row.installation,
      release: row.release,
      manifest,
    });
  }

  return active.sort(
    (left, right) =>
      left.installation.pluginId.localeCompare(
        right.installation.pluginId
      ) || left.installation.id.localeCompare(right.installation.id)
  );
}
