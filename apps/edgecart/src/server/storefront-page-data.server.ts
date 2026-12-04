import {
  CommerceError,
  authenticatePublishableKey,
  listStorefrontCategories,
  listStorefrontCollections,
  listStorefrontProducts,
  resolveStorefrontConfig,
  resolveStorefrontContext,
  type CommerceDatabase,
  type StorefrontConfig,
  type StorefrontContext,
} from "@edgecart/commerce";
import { resolveStorefrontLocale } from "@/lib/storefront/locale";
import { logStorefrontTiming } from "@/lib/storefront/timing";
import type {
  ThemeIndexPageData,
  ThemeProductPageData,
  ThemeTaxonomyPageData,
} from "@/lib/storefront/page-data";

interface StorefrontReadContext {
  db: CommerceDatabase;
  config: StorefrontConfig;
  storeId: string;
  salesChannelIds: string[];
  context: StorefrontContext;
  locale: string | null;
}

export async function resolveStorefrontReadContext(
  db: CommerceDatabase,
  requestedLocale: string | null
): Promise<StorefrontReadContext> {
  const config = await resolveStorefrontConfig(db);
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
    config,
    storeId: auth.storeId,
    salesChannelIds: auth.salesChannelIds,
    context,
    locale: resolveStorefrontLocale(config.supportedLocales, requestedLocale),
  };
}

export async function loadIndexPageData(
  db: CommerceDatabase,
  input: { locale: string | null; limit: number }
): Promise<ThemeIndexPageData> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(db, input.locale);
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
  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: "index",
  });
  return {
    pageType: "index",
    title: read.config.store.name,
    products: products.products,
    productCount: products.count,
    categories: categories.categories,
    collections: collections.collections,
    pageSize: input.limit,
  };
}

export async function loadProductPageData(
  db: CommerceDatabase,
  input: { locale: string | null; handle: string }
): Promise<ThemeProductPageData | null> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(db, input.locale);
  const result = await listStorefrontProducts(
    read.db,
    read.storeId,
    { limit: 1, offset: 0 },
    { handle: input.handle },
    read.context,
    read.locale ?? undefined
  );
  const product = result.products[0];
  if (!product) {
    logStorefrontTiming("storefront.page_data", startedAt, {
      storeId: read.storeId,
      pageType: "product",
      handle: input.handle,
    });
    return null;
  }
  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: "product",
    handle: input.handle,
  });
  return { pageType: "product", title: product.title, product };
}

export async function loadTaxonomyPageData(
  db: CommerceDatabase,
  input: {
    locale: string | null;
    kind: "collection" | "category";
    handle: string;
  }
): Promise<ThemeTaxonomyPageData | null> {
  const startedAt = performance.now();
  const read = await resolveStorefrontReadContext(db, input.locale);
  let taxonomy:
    | { id: string; handle: string; title: string; description: string | null }
    | null = null;

  if (input.kind === "collection") {
    const result = await listStorefrontCollections(
      read.db,
      read.storeId,
      { limit: 100, offset: 0, q: input.handle },
      read.salesChannelIds,
      read.locale ?? undefined
    );
    const found = result.collections.find(
      (collection) => collection.handle === input.handle
    );
    if (found) {
      taxonomy = {
        id: found.id,
        handle: found.handle,
        title: found.title,
        description: null,
      };
    }
  } else {
    const result = await listStorefrontCategories(
      read.db,
      read.storeId,
      { limit: 100, offset: 0, q: input.handle },
      read.salesChannelIds,
      read.locale ?? undefined
    );
    const found = result.categories.find(
      (category) => category.handle === input.handle
    );
    if (found) {
      taxonomy = {
        id: found.id,
        handle: found.handle,
        title: found.name,
        description: found.description,
      };
    }
  }

  if (!taxonomy) {
    logStorefrontTiming("storefront.page_data", startedAt, {
      storeId: read.storeId,
      pageType: input.kind,
      handle: input.handle,
    });
    return null;
  }

  const products = await listStorefrontProducts(
    read.db,
    read.storeId,
    { limit: 48, offset: 0 },
    input.kind === "collection"
      ? { collectionId: taxonomy.id }
      : { categoryId: taxonomy.id },
    read.context,
    read.locale ?? undefined
  );

  logStorefrontTiming("storefront.page_data", startedAt, {
    storeId: read.storeId,
    pageType: input.kind,
    handle: input.handle,
  });

  return {
    pageType: input.kind,
    title: taxonomy.title,
    description: taxonomy.description,
    handle: taxonomy.handle,
    taxonomyId: taxonomy.id,
    products: products.products,
    productCount: products.count,
    pageSize: 48,
  };
}
