import {
  CommerceError,
  authenticatePublishableKey,
  getStorefrontCategoryByHandle,
  getStorefrontCollectionByHandle,
  listStorefrontCategories,
  listStorefrontCollections,
  listStorefrontProducts,
  resolveStorefrontConfig,
  resolveStorefrontContext,
  type CommerceDatabase,
  type StorefrontContext,
} from "@edgecart/commerce";
import { resolveStorefrontLocale } from "@/lib/storefront/locale";
import { logStorefrontTiming } from "@/lib/storefront/timing";
import type {
  ThemeIndexPageData,
  ThemeProductPageData,
  ThemeTaxonomyPageData,
} from "@/lib/storefront/page-data";
import type { Metadata } from "@edgecart/contract";
import { themePreviewSecret } from "@/server/bindings";
import { verifyStorefrontReadToken } from "@/server/storefront-read-token";
import { loadStorefrontPageDataCoherently } from "@/server/storefront-snapshot.server";

interface StorefrontReadContext {
  db: CommerceDatabase;
  storeId: string;
  storeName: string;
  storeDescription: string | null;
  salesChannelIds: string[];
  context: StorefrontContext;
  locale: string | null;
}

async function readContextFromToken(
  db: CommerceDatabase,
  token: string
): Promise<StorefrontReadContext | null> {
  try {
    const secret = themePreviewSecret(undefined);
    const claims = await verifyStorefrontReadToken(secret, token);
    return {
      db,
      storeId: claims.storeId,
      storeName: claims.storeName,
      storeDescription: claims.storeDescription,
      salesChannelIds: claims.salesChannelIds,
      context: {
        regionId: claims.regionId,
        currencyCode: claims.currencyCode,
        quantity: 1,
        customerId: null,
        customerGroupIds: [],
        salesChannelIds: claims.salesChannelIds,
      },
      locale: claims.locale,
    };
  } catch {
    return null;
  }
}

export async function resolveStorefrontReadContext(
  db: CommerceDatabase,
  requestedLocale: string | null,
  readContext?: string | null,
  host?: string | null
): Promise<StorefrontReadContext> {
  if (readContext) {
    const fromToken = await readContextFromToken(db, readContext);
    if (fromToken) return fromToken;
  }

  // Multi-store deployments resolve content for the same host as bootstrap.
  const config = await resolveStorefrontConfig(
    db,
    undefined,
    host ?? undefined
  );
  if (!config.publishableKey) {
    throw new CommerceError(
      "not_found",
      "Storefront is not configured",
      "store_not_configured"
    );
  }
  const auth = await authenticatePublishableKey(db, config.publishableKey);
  const currencyCode =
    config.defaultRegion?.currencyCode ??
    config.defaultCurrencyCode ??
    "usd";
  const context = await resolveStorefrontContext(db, auth.storeId, {
    regionId: config.defaultRegion?.id,
    currencyCode,
    quantity: 1,
    salesChannelIds: auth.salesChannelIds,
  });
  return {
    db,
    storeId: auth.storeId,
    storeName: config.store.name,
    storeDescription: config.store.description,
    salesChannelIds: auth.salesChannelIds,
    context,
    locale: resolveStorefrontLocale(config.supportedLocales, requestedLocale),
  };
}

export async function loadIndexPageData(
  db: CommerceDatabase,
  input: {
    locale: string | null;
    limit: number;
    readContext?: string;
    host?: string | null;
  }
): Promise<ThemeIndexPageData> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(
    db,
    input.locale,
    input.readContext,
    input.host
  );
  const data = await loadStorefrontPageDataCoherently(
    read.db,
    read.storeId,
    async () => {
      const [products, categories, collections] = await Promise.all([
        listStorefrontProducts(
          read.db,
          read.storeId,
          { limit: input.limit, offset: 0 },
          {},
          read.context,
          read.locale ?? undefined
        ),
        listStorefrontCategories(
          read.db,
          read.storeId,
          { limit: 100, offset: 0 },
          read.salesChannelIds,
          read.locale ?? undefined
        ),
        listStorefrontCollections(
          read.db,
          read.storeId,
          { limit: 100, offset: 0 },
          read.salesChannelIds,
          read.locale ?? undefined
        ),
      ]);
      return {
        pageType: "index" as const,
        title: read.storeName,
        description: read.storeDescription,
        products: products.products,
        productCount: products.count,
        categories: categories.categories,
        collections: collections.collections,
        pageSize: input.limit,
      };
    }
  );
  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: "index",
  });
  return data;
}

export async function loadProductPageData(
  db: CommerceDatabase,
  input: {
    locale: string | null;
    handle: string;
    readContext?: string;
    host?: string | null;
  }
): Promise<ThemeProductPageData | null> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(
    db,
    input.locale,
    input.readContext,
    input.host
  );
  const data = await loadStorefrontPageDataCoherently(
    read.db,
    read.storeId,
    async () => {
      const result = await listStorefrontProducts(
        read.db,
        read.storeId,
        { limit: 1, offset: 0 },
        { handle: input.handle },
        read.context,
        read.locale ?? undefined
      );
      const product = result.products[0];
      return product
        ? { pageType: "product" as const, title: product.title, product }
        : null;
    }
  );
  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: "product",
    handle: input.handle,
  });
  return data;
}

export async function loadTaxonomyPageData(
  db: CommerceDatabase,
  input: {
    locale: string | null;
    kind: "collection" | "category";
    handle: string;
    readContext?: string;
    host?: string | null;
  }
): Promise<ThemeTaxonomyPageData | null> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(
    db,
    input.locale,
    input.readContext,
    input.host
  );
  const data = await loadStorefrontPageDataCoherently(
    read.db,
    read.storeId,
    async () => {
      let taxonomy:
        | {
            id: string;
            handle: string;
            title: string;
            description: string | null;
            metafields: Metadata;
          }
        | null = null;

      if (input.kind === "collection") {
        const found = await getStorefrontCollectionByHandle(
          read.db,
          read.storeId,
          input.handle,
          read.locale ?? undefined
        );
        if (found) {
          taxonomy = {
            id: found.id,
            handle: found.handle,
            title: found.title,
            description: null,
            metafields: found.metafields,
          };
        }
      } else {
        const found = await getStorefrontCategoryByHandle(
          read.db,
          read.storeId,
          input.handle,
          read.locale ?? undefined
        );
        if (found) {
          taxonomy = {
            id: found.id,
            handle: found.handle,
            title: found.name,
            description: found.description,
            metafields: found.metafields,
          };
        }
      }

      if (!taxonomy) return null;

      const products = await listStorefrontProducts(
        read.db,
        read.storeId,
        { limit: 24, offset: 0 },
        input.kind === "collection"
          ? { collectionId: taxonomy.id }
          : { categoryId: taxonomy.id },
        read.context,
        read.locale ?? undefined
      );

      return {
        pageType: input.kind,
        title: taxonomy.title,
        description: taxonomy.description,
        handle: taxonomy.handle,
        taxonomyId: taxonomy.id,
        metafields: taxonomy.metafields,
        products: products.products,
        productCount: products.count,
        pageSize: 24,
      };
    }
  );

  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: input.kind,
    handle: input.handle,
  });

  return data;
}
