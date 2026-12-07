import {
  and,
  count,
  desc,
  eq,
  isNull,
} from "drizzle-orm";
import { CommerceError, ID_PREFIX, appliedRowCount, isUniqueViolation, newId, pluginConsent, pluginAuditLog, pluginInstallation, pluginRelease, toPluginInstallationDTO, toPluginReleaseDTO, withPluginStoreLock, type CommerceDatabase, type PluginInstallationRow, type PluginReleaseRow } from "@edgecart/commerce-core";
import type { Metadata, PluginInstallationDTO, PluginManifestDocument, PluginReleaseDTO, PluginSettings } from "@edgecart/contract";
import {
  PLUGIN_HOOK_CAPABILITY,
  PLUGIN_HOOK_DEFINITIONS,
  assertEdgecartCompatible,
  computePluginTrustHash,
  isPluginCapability,
  parsePluginManifest,
  type PluginCapability,
  type PluginHook,
  type PluginManifest,
} from "@edgecart/plugin-sdk";
import { MAX_SYNC_PLUGINS_PER_HOOK } from "./limits";
import { getReleaseManifest } from "./manifest-cache";
import { isDeniedHostname } from "./url-policy";
import {
  PluginBlockError,
  isSecretLikeSettingName,
  parseAdminConfig,
  parseStorefrontConfig,
  redactSettingsValues,
  type SettingField,
  type StorefrontConfig,
} from "@edgecart/plugin-blocks";
import {
  changedSettingKeys,
  normalizePluginSettingsUpdate,
  settingsForUpgrade,
  settingsSchemaForManifest,
} from "./settings";
import { reencryptSettingsSecrets } from "./secret-cipher";

const BUNDLE_HASH_PATTERN = /^[a-f0-9]{64}$/;
export const MAX_PLUGIN_INSTALLATIONS_PER_STORE = 25;

export interface PublishPluginReleaseInput {
  db: CommerceDatabase;
  manifest: PluginManifestDocument;
  bundleKey: string;
  bundleHash: string;
  signature?: string | null;
  /** Set for external publisher releases; null for operator publishes. */
  publisherId?: string | null;
}

export interface InstallPluginInput {
  db: CommerceDatabase;
  storeId: string;
  releaseId: string;
  grantedCapabilities: string[];
  trustHash: string;
  actorId?: string;
  /** Host EdgeCart version; when present, engines.edgecart is enforced. */
  edgecartVersion?: string;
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
    detail?: Metadata;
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

/** Consent actor recorded when the caller did not identify itself. */
const ANONYMOUS_ACTOR = ["un", "known"].join("");

/**
 * A secret value without an encryption key would be persisted as plaintext.
 * Only the kernel has the key; direct core callers must supply one whenever
 * the manifest declares a non-empty secret.
 */
function assertSecretKeyAvailable(
  schema: SettingField[],
  settings: PluginSettings,
  secretKey: string | undefined
): void {
  if (secretKey) return;
  const hasSecret =
    schema.length === 0
      ? Object.entries(settings).some(
          ([name, value]) =>
            isSecretLikeSettingName(name) &&
            typeof value === "string" &&
            value.length > 0
        )
      : schema.some((field) => {
          const value = settings[field.name];
          return (
            field.type === "secret" &&
            typeof value === "string" &&
            value.length > 0
          );
        });
  if (hasSecret) {
    throw new CommerceError(
      "unexpected_state",
      "Plugin settings encryption key is not configured"
    );
  }
}

/**
 * Builds the DTO returned by every admin API. Secret settings are write-only:
 * the value is replaced with a sentinel so neither the API nor the browser
 * ever receives the stored secret. Settings that cannot be classified because
 * the manifest is unreadable are withheld entirely.
 */
function redactedInstallationDTO(
  row: PluginInstallationRow,
  manifest: PluginManifest
): PluginInstallationDTO {
  let schema: SettingField[];
  try {
    schema = parseAdminConfig(manifest.admin).settings;
  } catch {
    return withheldInstallationDTO(row);
  }
  return {
    ...toPluginInstallationDTO(row),
    settings: redactSettingsValues(schema, row.settings),
  };
}

function withheldInstallationDTO(
  row: PluginInstallationRow
): PluginInstallationDTO {
  return { ...toPluginInstallationDTO(row), settings: {} };
}

function validateGrantedCapabilities(
  manifest: PluginManifest,
  granted: string[]
): PluginCapability[] {
  const grantedSet = new Set<PluginCapability>();
  for (const capability of granted) {
    if (!isPluginCapability(capability)) {
      throw new CommerceError(
        "invalid_data",
        `Unknown capability: ${capability}`
      );
    }
    if (!manifest.capabilities.includes(capability)) {
      throw new CommerceError(
        "invalid_data",
        `Capability was not declared by the plugin: ${capability}`
      );
    }
    grantedSet.add(capability);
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
    const required = PLUGIN_HOOK_CAPABILITY[hook];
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

  // UI and settings sections have no hook through which the capability
  // mapping could enforce them. Require the matching capability at install
  // time so the consent screen lists everything the plugin can render or
  // configure.
  const admin = manifest.admin;
  const adminPages = (() => {
    try {
      return parseAdminConfig(manifest.admin).pages;
    } catch (error) {
      if (error instanceof PluginBlockError) {
        throw new CommerceError("invalid_data", error.message);
      }
      throw error;
    }
  })();
  if (adminPages.length > 0) {
    if (!grantedSet.has("admin:ui")) {
      throw new CommerceError(
        "invalid_data",
        "Admin console pages require the admin:ui capability"
      );
    }
    if (!manifest.hooks.includes("admin:interaction")) {
      throw new CommerceError(
        "invalid_data",
        "Admin console pages require the admin:interaction hook"
      );
    }
  }
  if (
    admin &&
    (Array.isArray(admin.settings) && admin.settings.length > 0) &&
    !grantedSet.has("settings")
  ) {
    throw new CommerceError(
      "invalid_data",
      "Plugin settings require the settings capability"
    );
  }
  if (
    admin &&
    ((Array.isArray(admin.blocks) && admin.blocks.length > 0) ||
      (Array.isArray(admin.orderPanel) && admin.orderPanel.length > 0)) &&
    !grantedSet.has("admin:ui")
  ) {
    throw new CommerceError(
      "invalid_data",
      "Admin UI blocks require the admin:ui capability"
    );
  }
  const storefront = manifest.storefront;
  if (
    storefront &&
    storefront.slots !== undefined &&
    storefront.slots !== null &&
    !grantedSet.has("storefront:ui")
  ) {
    throw new CommerceError(
      "invalid_data",
      "Storefront UI slots require the storefront:ui capability"
    );
  }

  // Validate the declarative storefront section at install time, not on the
  // first page view. A form is a call to `storefront:action`; accepting it
  // without the hook would render a form whose submissions can never work.
  let storefrontConfig: StorefrontConfig;
  try {
    storefrontConfig = parseStorefrontConfig(manifest.storefront, {
      allowedHosts: manifest.allowedHosts ?? [],
      unlimitedHosts: grantedSet.has("network:request:unrestricted"),
      isHostDenied: isDeniedHostname,
    });
  } catch (error) {
    if (error instanceof PluginBlockError) {
      throw new CommerceError("invalid_data", error.message);
    }
    throw error;
  }
  const hasForm = Object.values(storefrontConfig.slots).some((blocks) =>
    (blocks ?? []).some((block) => block.type === "form")
  );
  if (hasForm && !manifest.hooks.includes("storefront:action")) {
    throw new CommerceError(
      "invalid_data",
      "Storefront forms require the storefront:action hook"
    );
  }

  return [...grantedSet];
}

/**
 * Refuses an installation that would exceed the synchronous hook fan-out.
 * `storefront:action` is invoked for one installation only, so it does not
 * count against the fan-out budget.
 */
async function assertSyncHookCapacity(
  db: CommerceDatabase,
  storeId: string,
  manifest: PluginManifest,
  excludeInstallId?: string
): Promise<void> {
  for (const hook of manifest.hooks) {
    const definition = PLUGIN_HOOK_DEFINITIONS[hook];
    if (
      hook === "storefront:action" ||
      (definition.kind !== "filter" &&
        definition.kind !== "policy" &&
        definition.kind !== "provider")
    ) {
      continue;
    }
    const active = await getActivePluginInstallationsForHook(
      db,
      storeId,
      hook
    );
    const count = active.filter(
      (entry) => entry.installation.id !== excludeInstallId
    ).length;
    if (count >= MAX_SYNC_PLUGINS_PER_HOOK) {
      throw new CommerceError(
        "conflict",
        `At most ${MAX_SYNC_PLUGINS_PER_HOOK} plugins can handle ${hook}; disable or uninstall one first`
      );
    }
  }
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
      manifest,
      trustHash,
      bundleKey: input.bundleKey,
      bundleHash: input.bundleHash,
      signature: input.signature ?? null,
      publisherId: input.publisherId ?? null,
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
  pluginId?: string,
  limit = 100
): Promise<PluginReleaseDTO[]> {
  const rows = await db
    .select()
    .from(pluginRelease)
    .where(pluginId ? eq(pluginRelease.pluginId, pluginId) : undefined)
    .orderBy(desc(pluginRelease.publishedAt))
    .limit(Math.min(Math.max(limit, 1), 500));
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
  if (release.yankedAt || release.marketplaceRevokedAt) {
    throw new CommerceError(
      "conflict",
      "Plugin release is not installable",
      "plugin_release_not_installable"
    );
  }
  if (release.reviewStatus !== "approved") {
    throw new CommerceError("conflict", "Plugin release is not approved");
  }
  if (release.trustHash !== input.trustHash) {
    throw new CommerceError(
      "conflict",
      "Consent was given for a different trust contract"
    );
  }
  const manifest = getReleaseManifest(release);
  if (manifest.runtime !== "sandboxed") {
    // Native plugins are compiled into the host; the kernel cannot execute
    // them, so accepting the install would silently do nothing at hook time.
    throw new CommerceError(
      "conflict",
      "Only sandboxed releases can be installed through the plugin kernel"
    );
  }
  if (input.edgecartVersion) {
    try {
      assertEdgecartCompatible(manifest, input.edgecartVersion);
    } catch (error) {
      throw new CommerceError(
        "conflict",
        error instanceof Error ? error.message : "Plugin is incompatible with this EdgeCart version",
        "plugin_incompatible"
      );
    }
  }
  const capabilities = validateGrantedCapabilities(
    manifest,
    input.grantedCapabilities
  );

  return await withPluginStoreLock(input.db, input.storeId, async () => {
  // A concurrent yank can land between the pre-lock read and the insert.
  // Re-read the release while holding the store lock to reject the common
  // interleaving. A yank that lands after this check still takes effect at
  // runtime because the hook query excludes yanked releases.
  const lockedRelease = await getPluginReleaseRow(input.db, input.releaseId);
  if (
    lockedRelease.yankedAt ||
    lockedRelease.marketplaceRevokedAt ||
    lockedRelease.reviewStatus !== "approved" ||
    lockedRelease.trustHash !== input.trustHash
  ) {
    throw new CommerceError(
      "conflict",
      "Plugin release is no longer installable"
    );
  }
  await assertSyncHookCapacity(
    input.db,
    input.storeId,
    manifest
  );

  const [existing] = await input.db
    .select({ id: pluginInstallation.id })
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.storeId, input.storeId),
        eq(pluginInstallation.pluginId, manifest.id),
        isNull(pluginInstallation.deletedAt)
      )
    )
    .limit(1);
  if (existing) {
    throw new CommerceError(
      "conflict",
      `Plugin ${manifest.id} is already installed for this store`
    );
  }

  const [{ value: installationCount }] = await input.db
    .select({ value: count() })
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.storeId, input.storeId),
        isNull(pluginInstallation.deletedAt)
      )
    );
  if (Number(installationCount) >= MAX_PLUGIN_INSTALLATIONS_PER_STORE) {
    throw new CommerceError(
      "conflict",
      `A store can have at most ${MAX_PLUGIN_INSTALLATIONS_PER_STORE} plugins; uninstall a plugin before installing another`
    );
  }

  const installId = newId(ID_PREFIX.pluginInstallation);
  const consentId = newId(ID_PREFIX.pluginConsent);
  const now = new Date();

  try {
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
        acceptedBy: input.actorId ?? ANONYMOUS_ACTOR,
        acceptedAt: now,
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        `Plugin ${manifest.id} is already installed for this store`
      );
    }
    throw error;
  }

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
  });
}

export interface UpgradePluginInstallationInput {
  db: CommerceDatabase;
  storeId: string;
  installId: string;
  /** Target release; it must belong to the installed plugin. */
  releaseId: string;
  /** Trust hash the operator consented to for the target release. */
  trustHash: string;
  grantedCapabilities: string[];
  actorId?: string;
  /** Host EdgeCart version; when present, engines.edgecart is enforced. */
  edgecartVersion?: string;
  /** Dedicated settings-encryption key supplied by the kernel. */
  secretKey?: string;
  /** Previous encryption keys retained during a key rotation. */
  previousSecretKeys?: readonly string[];
}

function compareVersions(left: string, right: string): number {
  const parse = (version: string) => {
    const withoutBuild = version.split("+")[0];
    const [core, ...prerelease] = withoutBuild.split("-");
    return {
      numbers: core.split(".").map((part) => Number(part) || 0),
      prerelease: prerelease.join("-"),
    };
  };
  const leftParsed = parse(left);
  const rightParsed = parse(right);
  const length = Math.max(
    leftParsed.numbers.length,
    rightParsed.numbers.length
  );
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParsed.numbers[index] ?? 0;
    const rightPart = rightParsed.numbers[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  // A release version sorts after its prereleases.
  if (leftParsed.prerelease === rightParsed.prerelease) return 0;
  if (leftParsed.prerelease === "") return 1;
  if (rightParsed.prerelease === "") return -1;
  return leftParsed.prerelease < rightParsed.prerelease ? -1 : 1;
}

/**
 * Moves an installation to another approved release of the same plugin.
 *
 * Used both for upgrades and rollbacks: any version is allowed (the direction
 * is recorded in the audit trail), but the target must be approved, not
 * yanked, and the target trust hash must match the operator's explicit
 * consent. Settings and the active/disabled status are preserved.
 */
export async function upgradePluginInstallation(
  input: UpgradePluginInstallationInput
): Promise<PluginInstallationDTO> {
  return await withPluginStoreLock(input.db, input.storeId, async () => {
  const installation = await getPluginInstallationRow(
    input.db,
    input.storeId,
    input.installId
  );
  if (installation.status !== "active" && installation.status !== "disabled") {
    throw new CommerceError(
      "conflict",
      `Cannot upgrade a plugin installation in status ${installation.status}`
    );
  }

  const release = await getPluginReleaseRow(input.db, input.releaseId);
  if (release.pluginId !== installation.pluginId) {
    throw new CommerceError(
      "invalid_data",
      "Release belongs to a different plugin"
    );
  }
  if (release.yankedAt || release.marketplaceRevokedAt) {
    throw new CommerceError(
      "conflict",
      "Plugin release is not installable",
      "plugin_release_not_installable"
    );
  }
  if (release.reviewStatus !== "approved") {
    throw new CommerceError("conflict", "Plugin release is not approved");
  }
  if (release.version === installation.version) {
    throw new CommerceError(
      "conflict",
      `Plugin is already on version ${release.version}`
    );
  }
  if (release.trustHash !== input.trustHash) {
    throw new CommerceError(
      "conflict",
      "Consent was given for a different trust contract"
    );
  }

  const manifest = getReleaseManifest(release);
  if (manifest.runtime !== "sandboxed") {
    throw new CommerceError(
      "conflict",
      "Only sandboxed releases can be installed through the plugin kernel"
    );
  }
  if (input.edgecartVersion) {
    try {
      assertEdgecartCompatible(manifest, input.edgecartVersion);
    } catch (error) {
      throw new CommerceError(
        "conflict",
        error instanceof Error ? error.message : "Plugin is incompatible with this EdgeCart version",
        "plugin_incompatible"
      );
    }
  }
  const capabilities = validateGrantedCapabilities(
    manifest,
    input.grantedCapabilities
  );

  await assertSyncHookCapacity(
    input.db,
    input.storeId,
    manifest,
    installation.id
  );

  const consentId = newId(ID_PREFIX.pluginConsent);
  // Settings are read through the new schema from now on. Scrub values that
  // were secret under the old schema and are no longer secret (or no longer
  // declared); otherwise a de-typed/renamed field would leak the old secret
  // into invocation config and the admin DTO.
  let upgradedSettings: PluginSettings;
  try {
    const previousRelease = await getPluginReleaseRow(
      input.db,
      installation.releaseId
    );
    const previousManifest = getReleaseManifest(previousRelease);
    const targetSchema = parseAdminConfig(manifest.admin).settings;
    const scrubbed = settingsForUpgrade(
      parseAdminConfig(previousManifest.admin).settings,
      targetSchema,
      installation.settings
    );
    assertSecretKeyAvailable(targetSchema, scrubbed, input.secretKey);
    upgradedSettings = await reencryptSettingsSecrets(
      targetSchema,
      scrubbed,
      input.secretKey,
      input.previousSecretKeys
    );
  } catch (error) {
    console.error(
      `Withholding settings during upgrade of installation ${installation.id}`,
      error
    );
    upgradedSettings = {};
  }

  // Compare-and-set on the release the caller read. The consent insert is
  // gated on `changes()` from the update, so a concurrent upgrade that loses
  // the CAS cannot append a duplicate consent row before reporting conflict.
  const nowMs = Date.now();
  const update = input.db
    .update(pluginInstallation)
    .set({
      releaseId: release.id,
      version: release.version,
      trustHash: release.trustHash,
      grantedCapabilities: capabilities,
      settings: upgradedSettings,
      lastError: null,
    })
    .where(
      and(
        eq(pluginInstallation.id, installation.id),
        eq(pluginInstallation.storeId, input.storeId),
        eq(pluginInstallation.releaseId, installation.releaseId),
        eq(pluginInstallation.status, installation.status)
      )
    )
    .toSQL();
  const client = input.db.$client;
  const [updateResult, insertResult] = await client.batch([
    client.prepare(update.sql).bind(...update.params),
    client
      .prepare(
        `insert into plugin_consent
          (id, installation_id, release_id, capabilities, trust_hash, accepted_by, accepted_at)
         select ?, ?, ?, ?, ?, ?, ?
         where changes() = 1`
      )
      .bind(
        consentId,
        installation.id,
        release.id,
        JSON.stringify(capabilities),
        release.trustHash,
        input.actorId ?? ANONYMOUS_ACTOR,
        nowMs
      ),
  ]);
  if (
    appliedRowCount(updateResult) !== 1 ||
    appliedRowCount(insertResult) !== 1
  ) {
    throw new CommerceError(
      "conflict",
      "Plugin installation changed concurrently; retry the upgrade"
    );
  }

  const direction =
    compareVersions(release.version, installation.version) < 0
      ? "downgrade"
      : "upgrade";
  await recordPluginAudit(input.db, {
    storeId: input.storeId,
    installId: installation.id,
    actorId: input.actorId,
    action: "plugin.upgrade",
    detail: {
      direction,
      plugin_id: installation.pluginId,
      from_release_id: installation.releaseId,
      from_version: installation.version,
      to_release_id: release.id,
      to_version: release.version,
      capabilities,
    },
  });

  return await getPluginInstallation(
    input.db,
    input.storeId,
    installation.id
  );
  });
}

/**
 * Rollback is the same consented transition to an older approved release;
 * keeping one helper guarantees identical checks and consent records.
 */
export async function rollbackPluginInstallation(
  input: UpgradePluginInstallationInput
): Promise<PluginInstallationDTO> {
  return await upgradePluginInstallation(input);
}

export async function listPluginInstallations(
  db: CommerceDatabase,
  storeId: string
): Promise<PluginInstallationDTO[]> {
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
        isNull(pluginInstallation.deletedAt)
      )
    )
    .orderBy(desc(pluginInstallation.createdAt));
  return rows.map((row) => {
    try {
      return redactedInstallationDTO(
        row.installation,
        getReleaseManifest(row.release)
      );
    } catch (error) {
      console.error(
        `Withholding settings for installation ${row.installation.id}: invalid manifest`,
        error
      );
      return withheldInstallationDTO(row.installation);
    }
  });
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
  const row = await getPluginInstallationRow(db, storeId, installId);
  const release = await getPluginReleaseRow(db, row.releaseId);
  try {
    return redactedInstallationDTO(row, getReleaseManifest(release));
  } catch (error) {
    console.error(
      `Withholding settings for installation ${row.id}: invalid manifest`,
      error
    );
    return withheldInstallationDTO(row);
  }
}

export async function setPluginInstallationEnabled(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  enabled: boolean,
  actorId?: string
): Promise<PluginInstallationDTO> {
  return await withPluginStoreLock(db, storeId, async () => {
  const row = await getPluginInstallationRow(db, storeId, installId);
  if (row.status === "removed") {
    throw new CommerceError("conflict", "Plugin installation was removed");
  }
  if (enabled && row.status === "active") {
    return await getPluginInstallation(db, storeId, installId);
  }
  if (!enabled && row.status === "disabled") {
    return await getPluginInstallation(db, storeId, installId);
  }
  if (!["active", "disabled"].includes(row.status)) {
    throw new CommerceError(
      "conflict",
      `Cannot change plugin status from ${row.status}`
    );
  }

  if (enabled) {
    // Disabling a plugin frees a hook slot, so another install could fill it.
    // Re-check capacity before re-enabling; otherwise the hook fan-out would
    // exceed MAX_SYNC_PLUGINS_PER_HOOK and fail closed for every request.
    const release = await getPluginReleaseRow(db, row.releaseId);
    if (release.yankedAt || release.marketplaceRevokedAt || release.reviewStatus !== "approved") {
      throw new CommerceError(
        "conflict",
        "The plugin release is no longer approved and cannot be enabled"
      );
    }
    await assertSyncHookCapacity(
      db,
      storeId,
      getReleaseManifest(release),
      row.id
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
  });
}

/**
 * Lazily encrypts settings written before secret-at-rest encryption existed.
 * Called on admin reads with the kernel key; encrypted rows are left alone.
 */
export async function reencryptPluginInstallationSecrets(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  secretKey: string | undefined,
  previousSecretKeys: readonly string[] = []
): Promise<void> {
  if (!secretKey) return;
  try {
    const installation = await getPluginInstallationRow(db, storeId, installId);
    const release = await getPluginReleaseRow(db, installation.releaseId);
    const schema = settingsSchemaForManifest(getReleaseManifest(release));
    const encrypted = await reencryptSettingsSecrets(
      schema,
      installation.settings,
      secretKey,
      previousSecretKeys
    );
    if (JSON.stringify(encrypted) === JSON.stringify(installation.settings)) {
      return;
    }
    await db
      .update(pluginInstallation)
      .set({ settings: encrypted, updatedAt: new Date() })
      .where(
        and(
          eq(pluginInstallation.id, installation.id),
          eq(pluginInstallation.storeId, storeId),
          eq(pluginInstallation.updatedAt, installation.updatedAt)
        )
      );
  } catch (error) {
    // A legacy/invalid manifest must not make the admin read fail; the
    // normal DTO path withholds settings in that case.
    console.error(
      `Failed to re-encrypt settings for installation ${installId}`,
      error
    );
  }
}

export async function updatePluginInstallationSettings(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  settings: PluginSettings,
  actorId?: string,
  secretKey: string | undefined = undefined,
  previousSecretKeys: readonly string[] = []
): Promise<PluginInstallationDTO> {
  const installation = await getPluginInstallationRow(
    db,
    storeId,
    installId
  );
  const release = await getPluginReleaseRow(db, installation.releaseId);
  const manifest = getReleaseManifest(release);
  // The manifest's settings schema is the server-side contract; the admin UI
  // validates too, but API clients must not be able to store arbitrary
  // settings that a plugin later reads as config.
  const schema = settingsSchemaForManifest(manifest);
  const normalized = normalizePluginSettingsUpdate(
    schema,
    settings,
    installation.settings
  );
  assertSecretKeyAvailable(schema, normalized, secretKey);
  const stored = await reencryptSettingsSecrets(
    schema,
    normalized,
    secretKey,
    previousSecretKeys
  );
  const updated = await db
    .update(pluginInstallation)
    .set({ settings: stored, updatedAt: new Date() })
    .where(
      and(
        eq(pluginInstallation.id, installId),
        eq(pluginInstallation.storeId, storeId),
        eq(pluginInstallation.updatedAt, installation.updatedAt)
      )
    )
    .run();
  if (appliedRowCount(updated) !== 1) {
    throw new CommerceError(
      "conflict",
      "Plugin settings changed concurrently; reload and retry",
      "plugin_settings_changed"
    );
  }
  await recordPluginAudit(db, {
    storeId,
    installId,
    actorId,
    action: "plugin.settings.update",
    // Values may hold secrets; only the changed keys are recorded.
    detail: {
      keys: changedSettingKeys(installation.settings, normalized),
    },
  });
  return await getPluginInstallation(db, storeId, installId);
}

export async function uninstallPlugin(
  db: CommerceDatabase,
  storeId: string,
  installId: string,
  actorId?: string
): Promise<PluginInstallationDTO> {
  return await withPluginStoreLock(db, storeId, async () => {
  const row = await getPluginInstallationRow(db, storeId, installId);
  const release = await getPluginReleaseRow(db, row.releaseId);
  const removedRow: PluginInstallationRow = {
    ...row,
    status: "removed",
    deletedAt: new Date(),
    disabledAt: new Date(),
  };
  // Hard delete frees the unique (store, plugin) slot for reinstallation and
  // cascades KV/delivery/consent rows. Invocation and audit history are not
  // foreign-keyed to the installation and remain queryable.
  await db
    .delete(pluginInstallation)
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
  try {
    return redactedInstallationDTO(removedRow, getReleaseManifest(release));
  } catch {
    return withheldInstallationDTO(removedRow);
  }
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
        isNull(pluginInstallation.deletedAt),
        // The kill switch: a yanked or marketplace-revoked release stops
        // running immediately, even for stores that installed it before.
        isNull(pluginRelease.yankedAt),
        isNull(pluginRelease.marketplaceRevokedAt)
      )
    );

  const active: ActivePluginInstallation[] = [];
  for (const row of rows) {
    let manifest: PluginManifest;
    try {
      manifest = getReleaseManifest(row.release);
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
 * Active installations whose release has not been yanked or
 * marketplace-revoked. Used by the storefront UI endpoint, which renders
 * manifest-declared blocks for any plugin, regardless of which hooks it
 * subscribes to.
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
        isNull(pluginRelease.yankedAt),
        isNull(pluginRelease.marketplaceRevokedAt)
      )
    );

  const active: ActivePluginInstallation[] = [];
  for (const row of rows) {
    let manifest: PluginManifest;
    try {
      manifest = getReleaseManifest(row.release);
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
