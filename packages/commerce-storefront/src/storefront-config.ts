import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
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
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { StorefrontConfig } from "@edgecart/contract";

import {
  ensureStorefrontPublishableKey,
  storefrontApiKeyId,
} from "@edgecart/commerce-sales";
import { listStorefrontRegions } from "./storefront";

export type { StorefrontConfig };

export type DeploymentStoreRow = typeof store.$inferSelect;

/**
 * Resolves the deployment's store. A single-store deployment has no tenant
 * configuration: the oldest non-deleted store is the deployment store, and
 * the storefront only serves it while it is active.
 *
 * `handle` remains supported for API clients that address a store directly.
 */
export function normalizeStoreDomain(
  host: string | null | undefined
): string | null {
  const value = host?.trim().toLowerCase();
  if (!value) return null;
  return (
    value
      .replace(/^[a-z][a-z\d+.-]*:\/\//, "")
      .split("/")[0]
      ?.replace(/:\d+$/, "")
      .replace(/\.$/, "") || null
  );
}

export async function findDeploymentStore(
  db: CommerceDatabase,
  options: {
    activeOnly?: boolean;
    handle?: string;
    domains?: readonly string[];
  } = {}
): Promise<DeploymentStoreRow | null> {
  const conditions: SQL[] = [isNull(store.deletedAt)];
  if (options.activeOnly) {
    conditions.push(eq(store.status, "active"));
  }

  const handle = options.handle?.trim().toLowerCase();
  if (handle) {
    conditions.push(eq(store.handle, handle));
  }
  if (options.domains && options.domains.length > 0) {
    conditions.push(inArray(store.domain, [...options.domains]));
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
 * Resolves the store for a storefront host. Custom domains win; a host that
 * matches no domain falls back to the oldest active store only when the
 * deployment has exactly one active store. Multi-store deployments must map
 * each storefront host to `store.domain` instead of leaking an arbitrary
 * store.
 */
export async function findStoreByHost(
  db: CommerceDatabase,
  host: string | null | undefined
): Promise<DeploymentStoreRow | null> {
  const domain = normalizeStoreDomain(host);
  if (domain) {
    // `www.example.com` and `example.com` address the same storefront. Try the
    // exact domain first, then the other variant, so two stores that claim
    // both literals cannot shadow each other by creation order.
    const candidates = domain.startsWith("www.")
      ? [domain, domain.slice(4)]
      : [domain, `www.${domain}`];
    for (const candidate of candidates) {
      const byDomain = await findDeploymentStore(db, {
        activeOnly: true,
        domains: [candidate],
      });
      if (byDomain) return byDomain;
    }
  }

  const [active] = await db
    .select({ value: count() })
    .from(store)
    .where(and(isNull(store.deletedAt), eq(store.status, "active")));
  if (Number(active?.value ?? 0) !== 1) return null;
  return await findDeploymentStore(db, { activeOnly: true });
}

/**
 * Bootstrap data for a storefront deployment. Resolves the store by handle or
 * host when given; otherwise it uses the deployment's oldest active store,
 * which makes single-store installs work with no configuration.
 *
 * A store without a storefront-scoped publishable key yields
 * `publishableKey: null`; the storefront surfaces a setup hint instead of
 * failing every read. Keys created before raw public tokens were stored have
 * no readable token, and those are deliberately skipped rather than replaced:
 * minting a new key would silently widen the storefront to the store's
 * default sales channel and ignore the scope the admin chose.
 */
export async function resolveStorefrontConfig(
  db: CommerceDatabase,
  handle?: string,
  host?: string
): Promise<StorefrontConfig> {
  const row = handle
    ? await findDeploymentStore(db, { activeOnly: true, handle })
    : host
      ? await findStoreByHost(db, host)
      : await findDeploymentStore(db, { activeOnly: true });

  if (!row) {
    throw new CommerceError("not_found", "Store not found");
  }

  let publicToken =
    (await findDesignatedPublicToken(db, row.id)) ??
    (await findPublicToken(db, row.id));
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
      publicToken = await ensureStorefrontPublishableKey(
        db,
        row.id,
        owner.userId
      );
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

  // The storefront treats the first supported locale as its default, so the
  // store's explicit default must lead. Creation order and code keep the list
  // stable when no row is marked default (legacy data).
  const locales = await db
    .select({ localeCode: storeLocale.localeCode })
    .from(storeLocale)
    .where(eq(storeLocale.storeId, row.id))
    .orderBy(
      desc(storeLocale.isDefault),
      asc(storeLocale.createdAt),
      asc(storeLocale.localeCode)
    );

  return {
    store: {
      id: row.id,
      name: row.name,
      handle: row.handle,
      description: row.description ?? null,
      logoUrl: row.logoUrl ?? null,
    },
    defaultRegion: defaultRegion,
    defaultCurrencyCode: await findDefaultCurrencyCode(db, row.id),
    supportedLocales: locales.map((entry) => entry.localeCode),
    publishableKey: publicToken,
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

/** The stable auto-provisioned storefront key, when it is still live. */
async function findDesignatedPublicToken(
  db: CommerceDatabase,
  storeId: string
): Promise<string | null> {
  const [key] = await db
    .select({ publicToken: apiKey.publicToken })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.id, storefrontApiKeyId(storeId)),
        eq(apiKey.storeId, storeId),
        eq(apiKey.type, "publishable"),
        isNull(apiKey.deletedAt),
        isNull(apiKey.revokedAt),
        isNotNull(apiKey.publicToken)
      )
    )
    .limit(1);
  return key?.publicToken ?? null;
}

/**
 * Newest live publishable key that has a readable token. `created_at` is
 * second-resolution, so the id breaks ties. Used as a compatibility fallback
 * for stores provisioned before the designated key existed.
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

/**
 * Whether the store has ever had a publishable key (including revoked or
 * deleted rows). Auto-provisioning is only for a never-configured store: a
 * store whose keys were revoked or removed must not silently receive a fresh
 * key with the default sales-channel scope on the next request.
 */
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
        eq(apiKey.type, "publishable")
      )
    )
    .limit(1);
  return Boolean(key);
}
