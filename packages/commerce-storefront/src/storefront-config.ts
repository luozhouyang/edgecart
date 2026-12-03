import {
  and,
  asc,
  desc,
  eq,
  isNull,
  isNotNull,
  type SQL,
} from "drizzle-orm";
import {
  CommerceError,
  apiKey,
  store,
  storeCurrency,
  storeLocale,
  storeMember,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, RegionDTO } from "@edgecart/commerce-core";

import { createApiKeyForStore } from "@edgecart/commerce-sales";
import { listStorefrontRegions } from "./storefront";

export interface StorefrontConfig {
  store: {
    id: string;
    name: string;
    handle: string;
    description: string | null;
    logo_url: string | null;
  };
  default_region: RegionDTO | null;
  /**
   * The store's default currency. Used for display before a region exists,
   * so a fresh store priced in EUR is not formatted as USD.
   */
  default_currency_code: string | null;
  /**
   * Locale codes configured for the store. Empty means the storefront has no
   * locale switcher and reads translations only when a locale header is sent.
   */
  supported_locales: string[];
  /**
   * The store's publishable API key. Publishable keys are public by design
   * (they identify the sales channels a storefront may read), so returning
   * them from an unauthenticated bootstrap route is safe. Secret keys are
   * never stored in a readable form and never appear here.
   */
  publishable_key: string | null;
}

export type DeploymentStoreRow = typeof store.$inferSelect;

/**
 * Resolves the deployment's store. A single-store deployment has no tenant
 * configuration: the oldest non-deleted store is the deployment store, and
 * the storefront only serves it while it is active.
 *
 * `handle` remains supported for API clients that address a store directly.
 */
export async function findDeploymentStore(
  db: CommerceDatabase,
  options: { activeOnly?: boolean; handle?: string } = {}
): Promise<DeploymentStoreRow | null> {
  const conditions: SQL[] = [isNull(store.deletedAt)];
  if (options.activeOnly) {
    conditions.push(eq(store.status, "active"));
  }

  const handle = options.handle?.trim().toLowerCase();
  if (handle) {
    conditions.push(eq(store.handle, handle));
  }

  const [row] = await db
    .select()
    .from(store)
    .where(and(...conditions))
    // `created_at` has second resolution, so ties are broken by id to keep
    // "the deployment's store" stable across concurrent requests.
    .orderBy(store.createdAt, store.id)
    .limit(1);

  return row ?? null;
}

/**
 * Bootstrap data for a storefront deployment. Resolves the store by handle
 * when one is given; otherwise it uses the deployment's oldest active store,
 * which makes single-store installs work with no configuration.
 *
 * A store without a storefront-scoped publishable key yields
 * `publishable_key: null`; the storefront surfaces a setup hint instead of
 * failing every read. Keys created before raw public tokens were stored have
 * no readable token, and those are deliberately skipped rather than replaced:
 * minting a new key would silently widen the storefront to the store's
 * default sales channel and ignore the scope the admin chose.
 */
export async function resolveStorefrontConfig(
  db: CommerceDatabase,
  handle?: string
): Promise<StorefrontConfig> {
  const row = await findDeploymentStore(db, { activeOnly: true, handle });

  if (!row) {
    throw new CommerceError("not_found", "Store not found");
  }

  let publicToken = await findPublicToken(db, row.id);
  if (!publicToken && !(await hasAnyPublishableKey(db, row.id))) {
    // A brand-new store has no storefront scope to respect, so a first
    // publishable key is provisioned to make a single-store deployment work
    // with no setup. A store that already has keys (legacy, unscoped, or all
    // revoked) is left alone: minting one would silently widen the
    // storefront to the default sales channel.
    const [owner] = await db
      .select({ userId: storeMember.userId })
      .from(storeMember)
      .where(
        and(
          eq(storeMember.storeId, row.id),
          eq(storeMember.role, "owner")
        )
      )
      .orderBy(asc(storeMember.createdAt), asc(storeMember.id))
      .limit(1);
    if (owner) {
      const created = await createApiKeyForStore(
        db,
        row.id,
        owner.userId,
        { title: "Storefront", type: "publishable" }
      );
      publicToken = created.token;
    }
  }

  const regions = await listStorefrontRegions(db, row.id, {
    limit: 100,
    offset: 0,
  });
  const defaultRegion =
    regions.regions.find((region) => region.id === row.defaultRegionId) ??
    regions.regions[0] ??
    null;

  const locales = await db
    .select({ localeCode: storeLocale.localeCode })
    .from(storeLocale)
    .where(eq(storeLocale.storeId, row.id))
    .orderBy(asc(storeLocale.createdAt), asc(storeLocale.localeCode));

  return {
    store: {
      id: row.id,
      name: row.name,
      handle: row.handle,
      description: row.description ?? null,
      logo_url: row.logoUrl ?? null,
    },
    default_region: defaultRegion,
    default_currency_code: await findDefaultCurrencyCode(db, row.id),
    supported_locales: locales.map((entry) => entry.localeCode),
    publishable_key: publicToken,
  };
}

async function findDefaultCurrencyCode(
  db: CommerceDatabase,
  storeId: string
): Promise<string | null> {
  const [row] = await db
    .select({ currencyCode: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(
      and(
        eq(storeCurrency.storeId, storeId),
        eq(storeCurrency.isDefault, true)
      )
    )
    .limit(1);
  if (row) {
    return row.currencyCode;
  }
  const [fallback] = await db
    .select({ currencyCode: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(eq(storeCurrency.storeId, storeId))
    .limit(1);
  return fallback?.currencyCode ?? null;
}

/**
 * Newest live publishable key that has a readable token. `created_at` is
 * second-resolution, so the id breaks ties.
 */
async function findPublicToken(
  db: CommerceDatabase,
  storeId: string
): Promise<string | null> {
  const [key] = await db
    .select({ publicToken: apiKey.publicToken })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.storeId, storeId),
        eq(apiKey.type, "publishable"),
        isNull(apiKey.deletedAt),
        isNull(apiKey.revokedAt),
        isNotNull(apiKey.publicToken)
      )
    )
    .orderBy(desc(apiKey.createdAt), desc(apiKey.id))
    .limit(1);
  return key?.publicToken ?? null;
}

/** Any live publishable key, readable or not. */
async function hasAnyPublishableKey(
  db: CommerceDatabase,
  storeId: string
): Promise<boolean> {
  const [key] = await db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.storeId, storeId),
        eq(apiKey.type, "publishable"),
        isNull(apiKey.deletedAt),
        isNull(apiKey.revokedAt)
      )
    )
    .limit(1);
  return Boolean(key);
}
