import { and, eq, ne } from "drizzle-orm";
import {
  ID_PREFIX,
  newId,
  storeTheme,
  themeConsent,
  themeInstallation,
  type CommerceDatabase,
  type ThemeInstallationRow,
} from "@edgecart/commerce-core";
import { satisfiesRange } from "@edgecart/infra";
import {
  EDGECART_VERSION,
  parseThemeManifest,
} from "@edgecart/theme-sdk";
import { ThemeError } from "./errors";
import { requireInstallation } from "./install";
import { requireRelease } from "./release";
import type { ThemeCache } from "./types";

const ACTIVE_CACHE_KEY = (storeId: string) => `theme:active:${storeId}`;

export interface ActivateThemeInput {
  storeId: string;
  installationId: string;
  actorId: string;
}

export async function activateTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: ActivateThemeInput
): Promise<void> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  if (installation.status === "pending_consent") {
    throw new ThemeError(
      "theme_consent_required",
      "Theme consent is required before activation"
    );
  }
  if (installation.status === "error") {
    throw new ThemeError(
      "theme_activation_failed",
      "Theme installation is in an error state"
    );
  }
  const release = await requireRelease(
    db,
    input.storeId,
    installation.releaseId
  );
  if (release.yankedAt) {
    throw new ThemeError("release_yanked", "Theme release is yanked");
  }

  const [current] = await db
    .select()
    .from(storeTheme)
    .where(eq(storeTheme.storeId, input.storeId))
    .limit(1);
  const now = new Date();
  const previousInstallationId = current?.installationId ?? null;

  await db.batch([
    // Deactivate every other active row for this store, not just the pointer
    // target. A partial unique index on (store_id) where status='active'
    // makes a racing activation fail instead of leaving two active themes.
    db
      .update(themeInstallation)
      .set({ status: "inactive", updatedAt: now })
      .where(
        and(
          eq(themeInstallation.storeId, input.storeId),
          eq(themeInstallation.status, "active"),
          ne(themeInstallation.id, installation.id)
        )
      ),
    db
      .update(themeInstallation)
      .set({ status: "active", updatedAt: now })
      .where(
        and(
          eq(themeInstallation.id, installation.id),
          eq(themeInstallation.storeId, input.storeId)
        )
      ),
    db
      .insert(storeTheme)
      .values({
        storeId: input.storeId,
        installationId: installation.id,
        previousInstallationId,
      })
      .onConflictDoUpdate({
        target: storeTheme.storeId,
        set: {
          installationId: installation.id,
          previousInstallationId,
          updatedAt: now,
        },
      }),
  ]);

  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
}

export interface DeactivateThemeInput {
  storeId: string;
  installationId: string;
  actorId: string;
}

export async function deactivateTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: DeactivateThemeInput
): Promise<void> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const now = new Date();
  await db.batch([
    db
      .delete(storeTheme)
      .where(
        and(
          eq(storeTheme.storeId, input.storeId),
          eq(storeTheme.installationId, installation.id)
        )
      ),
    db
      .update(themeInstallation)
      .set({ status: "inactive", updatedAt: now })
      .where(
        and(
          eq(themeInstallation.id, installation.id),
          eq(themeInstallation.storeId, input.storeId)
        )
      ),
  ]);
  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
}

export interface UninstallThemeInput {
  storeId: string;
  installationId: string;
  actorId: string;
}

export async function uninstallTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: UninstallThemeInput
): Promise<void> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const now = new Date();
  await db.batch([
    db
      .delete(storeTheme)
      .where(
        and(
          eq(storeTheme.storeId, input.storeId),
          eq(storeTheme.installationId, installation.id)
        )
      ),
    db
      .update(themeInstallation)
      .set({
        status: "inactive",
        deletedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(themeInstallation.id, installation.id),
          eq(themeInstallation.storeId, input.storeId)
        )
      ),
  ]);
  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
}

export interface UpgradeThemeInput {
  storeId: string;
  installationId: string;
  releaseId: string;
  actorId: string;
}

function assertCompatible(releaseManifest: unknown): void {
  const manifest = parseThemeManifest(releaseManifest);
  if (!satisfiesRange(EDGECART_VERSION, manifest.engines.edgecart)) {
    throw new ThemeError(
      "theme_incompatible",
      "Theme requires a different EdgeCart version"
    );
  }
}

export async function upgradeTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: UpgradeThemeInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const release = await requireRelease(db, input.storeId, input.releaseId);
  if (release.yankedAt) {
    throw new ThemeError("release_yanked", "Theme release is yanked");
  }
  if (release.themeId !== installation.themeId) {
    throw new ThemeError(
      "theme_release_conflict",
      "Cannot upgrade to a release of a different theme"
    );
  }
  assertCompatible(release.manifest);
  const manifest = parseThemeManifest(release.manifest);
  if (manifest.runtime !== "declarative") {
    throw new ThemeError(
      "theme_runtime_unsupported",
      "Only declarative themes are supported in this release"
    );
  }

  const expandedCapabilities = manifest.capabilities.filter(
    (capability) =>
      !installation.grantedCapabilities.includes(capability)
  );
  if (expandedCapabilities.length > 0) {
    throw new ThemeError(
      "theme_consent_required",
      `Theme now requests additional capabilities: ${expandedCapabilities.join(", ")}`
    );
  }

  const previous = await requireRelease(
    db,
    input.storeId,
    installation.releaseId
  );

  // A changed trust contract (for example new slots or settings defaults)
  // needs its own consent record for the release being installed, even when
  // the capability set did not expand.
  if (release.trustHash !== installation.trustHash) {
    const [existingConsent] = await db
      .select({ id: themeConsent.id })
      .from(themeConsent)
      .where(
        and(
          eq(themeConsent.installationId, installation.id),
          eq(themeConsent.releaseId, release.id),
          eq(themeConsent.trustHash, release.trustHash)
        )
      )
      .limit(1);
    if (!existingConsent) {
      await db.insert(themeConsent).values({
        id: newId(ID_PREFIX.themeConsent),
        installationId: installation.id,
        releaseId: release.id,
        capabilities: manifest.capabilities,
        trustHash: release.trustHash,
        acceptedBy: input.actorId,
      });
    }
  }

  const [updated] = await db
    .update(themeInstallation)
    .set({
      releaseId: release.id,
      version: release.version,
      previousReleaseId: previous.id,
      previousVersion: previous.version,
      trustHash: release.trustHash,
      grantedCapabilities: manifest.capabilities,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeInstallation.id, installation.id),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
  return updated;
}

export interface RollbackThemeInput {
  storeId: string;
  installationId: string;
  actorId: string;
}

export async function rollbackTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: RollbackThemeInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  if (!installation.previousReleaseId) {
    throw new ThemeError(
      "theme_not_installed",
      "No previous release to roll back to"
    );
  }
  const previous = await requireRelease(
    db,
    input.storeId,
    installation.previousReleaseId
  );
  if (previous.yankedAt) {
    throw new ThemeError("release_yanked", "Previous release is yanked");
  }
  const current = await requireRelease(
    db,
    input.storeId,
    installation.releaseId
  );
  assertCompatible(previous.manifest);
  const manifest = parseThemeManifest(previous.manifest);

  const [updated] = await db
    .update(themeInstallation)
    .set({
      releaseId: previous.id,
      version: previous.version,
      previousReleaseId: current.id,
      previousVersion: current.version,
      trustHash: previous.trustHash,
      grantedCapabilities: manifest.capabilities,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeInstallation.id, installation.id),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
  return updated;
}
