import { and, desc, eq, isNull } from "drizzle-orm";
import { CommerceError } from "../common/errors";
import type { CommerceDatabase } from "../db";
import type { RegionDTO } from "../dto/region";
import { apiKey } from "../schema/api-key";
import { store, storeCurrency } from "../schema/store";
import { storeMember } from "../schema/store-member";
import { createApiKeyForStore } from "./api-keys";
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
   * The store's publishable API key. Publishable keys are public by design
   * (they identify the sales channels a storefront may read), so returning
   * them from an unauthenticated bootstrap route is safe. Secret keys are
   * never stored in a readable form and never appear here.
   */
  publishable_key: string | null;
}

/**
 * Bootstrap data for a storefront deployment. Resolves the store by handle
 * when one is given; otherwise it uses the deployment's oldest active store,
 * which makes single-store installs work with no configuration.
 *
 * A store without any publishable key yields `publishable_key: null`; the
 * storefront surfaces a setup hint instead of failing every read. Keys
 * created before raw public tokens were stored have no readable token — the
 * admin must create a new publishable key.
 */
export async function resolveStorefrontConfig(
  db: CommerceDatabase,
  handle?: string
): Promise<StorefrontConfig> {
  const conditions = [isNull(store.deletedAt), eq(store.status, "active")];
  if (handle) {
    conditions.push(eq(store.handle, handle.trim().toLowerCase()));
  }

  const [row] = await db
    .select()
    .from(store)
    .where(and(...conditions))
    .orderBy(store.createdAt)
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Store not found");
  }

  let publicToken = await findPublicToken(db, row.id);
  if (!publicToken) {
    // A store created before publishable tokens were stored, or one whose
    // keys were all revoked, gets a key on first storefront load. Keys are
    // public data, so provisioning here is safe; a concurrent duplicate is
    // harmless (both keys are valid and the newest wins).
    const [owner] = await db
      .select({ userId: storeMember.userId })
      .from(storeMember)
      .where(
        and(
          eq(storeMember.storeId, row.id),
          eq(storeMember.role, "owner")
        )
      )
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
        isNull(apiKey.revokedAt)
      )
    )
    .orderBy(desc(apiKey.createdAt))
    .limit(1);
  return key?.publicToken ?? null;
}
