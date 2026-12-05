import { sql } from "drizzle-orm";
import type { CommerceDatabase } from "@edgecart/commerce";
import { readStableSnapshot } from "@/lib/storefront/snapshot";

/**
 * Tables whose rows feed storefront page data. Each fingerprint includes the
 * row count (inserts and hard deletes) and the newest `updated_at` (updates and
 * soft deletes). Link tables have no store id or timestamp, so they are counted
 * through their store-owned parent.
 */
const STORE_TABLES = [
  "product",
  "product_variant",
  "product_image",
  "product_tag",
  "product_option",
  "product_option_value",
  "product_type",
  "product_category",
  "product_collection",
  "price_set",
  "price_list",
  "price_rule",
  "price",
  "translation",
  "inventory_item",
  "inventory_level",
  "reservation_item",
] as const;

const LINK_TABLES = [
  {
    name: "product_sales_channel",
    parent: "product",
    parentKey: "id",
    childKey: "product_id",
  },
  {
    name: "product_category_product",
    parent: "product_category",
    parentKey: "id",
    childKey: "category_id",
  },
  {
    name: "product_tags",
    parent: "product",
    parentKey: "id",
    childKey: "product_id",
  },
  {
    name: "product_variant_option",
    parent: "product_variant",
    parentKey: "id",
    childKey: "variant_id",
  },
  {
    name: "product_variant_price_set",
    parent: "product_variant",
    parentKey: "id",
    childKey: "variant_id",
  },
  {
    name: "product_variant_inventory_item",
    parent: "product_variant",
    parentKey: "id",
    childKey: "variant_id",
  },
] as const;

/**
 * Cheap fingerprint of every row a storefront page could read. Comparing it
 * before and after a page-data load detects writes that interleaved with the
 * independent D1 queries, so the loader can retry for a consistent snapshot.
 *
 * D1 limits compound SELECT terms, so each table contributes one scalar
 * subquery instead of a UNION branch. `COUNT` and `MAX` share a scan.
 */
export async function storefrontRevision(
  db: CommerceDatabase,
  storeId: string
): Promise<string> {
  const fingerprints = [
    ...STORE_TABLES.map(
      (table) =>
        sql`(SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM ${sql.identifier(table)} WHERE store_id = ${storeId}) AS ${sql.identifier(table)}`
    ),
    ...LINK_TABLES.map(
      (link) =>
        sql`(SELECT COUNT(*) || ':0' FROM ${sql.identifier(link.name)} link INNER JOIN ${sql.identifier(link.parent)} parent ON parent.${sql.identifier(link.parentKey)} = link.${sql.identifier(link.childKey)} WHERE parent.store_id = ${storeId}) AS ${sql.identifier(link.name)}`
    ),
  ];

  const row = await db.get<Record<string, string>>(
    sql`SELECT ${sql.join(fingerprints, sql`, `)}`
  );
  if (!row) return "";
  return Object.entries(row)
    .map(([table, fingerprint]) => `${table}:${fingerprint}`)
    .join("|");
}

/**
 * Runs page-data reads under a stable revision, retrying once when an admin
 * write lands mid-read. A still-changing catalog returns its latest read and
 * logs the instability instead of failing the storefront.
 */
export async function loadStorefrontPageDataCoherently<T>(
  db: CommerceDatabase,
  storeId: string,
  load: () => Promise<T>
): Promise<T> {
  return await readStableSnapshot({
    readRevision: () => storefrontRevision(db, storeId),
    load,
    onRetry: (event) => {
      console.warn("[storefront] page data changed during read; retrying", {
        storeId,
        ...event,
      });
    },
    onUnstable: (event) => {
      console.warn("[storefront] page data kept changing; using latest read", {
        storeId,
        ...event,
      });
    },
  });
}
