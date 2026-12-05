/// <reference types="@cloudflare/vitest-plugin/types" />

import { SELF } from "cloudflare:test";

import {
  ensureDefaultSalesChannel,
  productSalesChannel,
  store,
  storeCurrency,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import { seedPricedVariant, testDb } from "../integration/helpers";

/** Seeds a single published product with a storefront-visible channel. */
export async function seedStorefront() {
  const seeded = await seedPricedVariant();
  const { db, storeId, regionId } = seeded;
  await db.update(store).set({
    defaultRegionId: regionId,
    description: "A test storefront",
    domain: "shop.example.com",
  });
  await db.insert(storeCurrency).values({
    id: "scur_ssr",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
  const channel = await ensureDefaultSalesChannel(db, storeId);
  await db.insert(productSalesChannel).values({
    productId: seeded.productId,
    salesChannelId: channel.id,
  });
  await db.insert(storeMember).values({
    id: "stmem_ssr",
    storeId,
    userId: "user_owner",
    role: "owner",
  });
  return seeded;
}

export function ssrDb() {
  return testDb();
}

export interface SsrPage {
  status: number;
  headers: Headers;
  html: string;
}

/** Fetches the built Worker with a stable storefront host. */
export async function getPage(
  path: string,
  init?: RequestInit,
  host = "shop.example.com"
): Promise<SsrPage> {
  const response = await SELF.fetch(`http://${host}${path}`, init);
  return {
    status: response.status,
    headers: response.headers,
    html: await response.text(),
  };
}
