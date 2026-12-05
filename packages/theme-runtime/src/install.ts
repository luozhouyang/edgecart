import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import {
  ID_PREFIX,
  isUniqueViolation,
  newId,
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
import { requireRelease } from "./release";

export async function requireInstallation(
  db: CommerceDatabase,
  storeId: string,
  installationId: string
): Promise<ThemeInstallationRow> {
  const [installation] = await db
    .select()
    .from(themeInstallation)
    .where(
      and(
        eq(themeInstallation.id, installationId),
        eq(themeInstallation.storeId, storeId),
        isNull(themeInstallation.deletedAt)
      )
    )
    .limit(1);
  if (!installation) {
    throw new ThemeError(
      "theme_not_found",
      "Theme installation not found"
    );
  }
  return installation;
}

export interface InstallThemeInput {
  storeId: string;
  releaseId: string;
  actorId?: string;
}

export async function installTheme(
  db: CommerceDatabase,
  input: InstallThemeInput
): Promise<ThemeInstallationRow> {
  const release = await requireRelease(db, input.storeId, input.releaseId);
  if (release.yankedAt) {
    throw new ThemeError("release_yanked", "Theme release is yanked");
  }

  const manifest = parseThemeManifest(release.manifest);
  if (manifest.runtime !== "declarative") {
    throw new ThemeError(
      "theme_runtime_unsupported",
      "Only declarative themes are supported in this release"
    );
  }
  if (!satisfiesRange(EDGECART_VERSION, manifest.engines.edgecart)) {
    throw new ThemeError(
      "theme_incompatible",
      "Theme requires a different EdgeCart version"
    );
  }

  const [existing] = await db
    .select()
    .from(themeInstallation)
    .where(
      and(
        eq(themeInstallation.storeId, input.storeId),
        eq(themeInstallation.themeId, release.themeId),
        isNull(themeInstallation.deletedAt)
      )
    )
    .limit(1);
  if (existing) {
    if (existing.releaseId !== release.id) {
      throw new ThemeError(
        "theme_release_conflict",
        "Theme is already installed at a different release; use upgrade"
      );
    }
    return existing;
  }

  try {
    const [installation] = await db
      .insert(themeInstallation)
      .values({
        id: newId(ID_PREFIX.themeInstallation),
        storeId: input.storeId,
        releaseId: release.id,
        themeId: release.themeId,
        version: release.version,
        status: "pending_consent",
        grantedCapabilities: manifest.capabilities,
        trustHash: release.trustHash,
        settings: {},
        installedBy: input.actorId ?? null,
      })
      .returning();
    if (!installation) {
      throw new ThemeError(
        "theme_not_installed",
        "Failed to create theme installation"
      );
    }
    return installation;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // A concurrent install won the partial unique index. Return its row when
    // it matches this release; otherwise the caller must upgrade instead.
    const [winner] = await db
      .select()
      .from(themeInstallation)
      .where(
        and(
          eq(themeInstallation.storeId, input.storeId),
          eq(themeInstallation.themeId, release.themeId),
          isNull(themeInstallation.deletedAt)
        )
      )
      .limit(1);
    if (winner?.releaseId === release.id) return winner;
    throw new ThemeError(
      "theme_release_conflict",
      "Theme is already installed at a different release; use upgrade"
    );
  }
}

export interface ThemeConsentValues {
  id: string;
  installationId: string;
  releaseId: string;
  capabilities: string[];
  trustHash: string;
  acceptedBy: string;
}

/**
 * Conditional insert for consent rows. There is no unique index on the
 * (installation, release, trust hash) tuple in this schema, so a concurrent
 * second acceptance must not create a duplicate row. The `WHERE NOT EXISTS`
 * form is also batch-compatible, letting callers couple consent with the
 * guarded installation update in one D1 transaction.
 */
export function insertThemeConsentIfMissing(
  db: CommerceDatabase,
  values: ThemeConsentValues
) {
  const query = db
    .select({
      id: sql<string>`${values.id}`.as("id"),
      installationId: sql<string>`${values.installationId}`.as(
        "installation_id"
      ),
      releaseId: sql<string>`${values.releaseId}`.as("release_id"),
      capabilities: sql<string>`${JSON.stringify(values.capabilities)}`.as(
        "capabilities"
      ),
      trustHash: sql<string>`${values.trustHash}`.as("trust_hash"),
      acceptedBy: sql<string>`${values.acceptedBy}`.as("accepted_by"),
      acceptedAt: sql<Date>`(unixepoch() * 1000)`.as("accepted_at"),
    })
    .from(sql`(select 1)`)
    .where(
      notExists(
        db
          .select({ id: themeConsent.id })
          .from(themeConsent)
          .where(
            and(
              eq(themeConsent.installationId, values.installationId),
              eq(themeConsent.releaseId, values.releaseId),
              eq(themeConsent.trustHash, values.trustHash)
            )
          )
      )
    );
  return db.insert(themeConsent).select(query);
}

export interface AcceptThemeConsentInput {
  storeId: string;
  installationId: string;
  actorId: string;
}

export async function acceptThemeConsent(
  db: CommerceDatabase,
  input: AcceptThemeConsentInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );

  // Consent transitions only happen while waiting for consent. Repeated calls
  // reuse the recorded consent, and an already active install is never
  // demoted back to "installed".
  if (installation.status !== "pending_consent") {
    return installation;
  }

  const results = await db.batch([
    insertThemeConsentIfMissing(db, {
      id: newId(ID_PREFIX.themeConsent),
      installationId: installation.id,
      releaseId: installation.releaseId,
      capabilities: installation.grantedCapabilities,
      trustHash: installation.trustHash,
      acceptedBy: input.actorId,
    }),
    db
      .update(themeInstallation)
      .set({ status: "installed", updatedAt: new Date() })
      .where(
        and(
          eq(themeInstallation.id, installation.id),
          eq(themeInstallation.storeId, input.storeId),
          eq(themeInstallation.status, "pending_consent")
        )
      )
      .returning(),
  ]);
  const [updated] = (results[1] as ThemeInstallationRow[] | undefined) ?? [];
  return updated ?? installation;
}
