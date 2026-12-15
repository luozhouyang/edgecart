import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import {
  ensureDefaultSalesChannel,
  getCategoryById,
  getCollectionById,
  getProductById,
  getStorefrontCategoryByHandle,
  getStorefrontCollectionByHandle,
  getStorefrontProduct,
  listCategoriesForStore,
  listCollectionsForStore,
  listProductsForStore,
  listStorefrontCategories,
  listStorefrontCollections,
  listStorefrontProducts,
  loadPublicMetafields,
  metafield,
  metafieldDefinition,
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productSalesChannel,
  resolveStorefrontContext,
  store,
  storeCurrency,
  storeMember,
  type CommerceDatabase,
  type MetafieldOwnerType,
  type MetafieldValue,
} from "../../packages/commerce/src/index.ts";
import {
  loadIndexPageData,
  loadProductPageData,
  loadTaxonomyPageData,
} from "../../apps/edgecart/src/server/storefront-page-data.server.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let metafieldSequence = 0;

beforeEach(async () => {
  await resetDatabase();
  metafieldSequence = 0;
});

interface SeededStorefront {
  db: CommerceDatabase;
  storeId: string;
  regionId: string;
  productId: string;
  variantId: string;
  channelId: string;
  collectionId: string;
  categoryId: string;
}

async function seedStorefront(): Promise<SeededStorefront> {
  const seeded = await seedPricedVariant();
  const { db, storeId, regionId, productId, variantId } = seeded;

  await db
    .update(store)
    .set({ defaultRegionId: regionId, description: "A test storefront" })
    .where(eq(store.id, storeId));
  await db.insert(storeCurrency).values({
    id: "scur_mf",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
  await db.insert(storeMember).values({
    id: "stmem_mf",
    storeId,
    userId: "user_owner_mf",
    role: "owner",
  });

  const channel = await ensureDefaultSalesChannel(db, storeId);
  await db.insert(productSalesChannel).values({
    productId,
    salesChannelId: channel.id,
  });

  await db.insert(productCollection).values({
    id: "col_specs",
    storeId,
    title: "Specs",
    handle: "specs",
  });
  await db.insert(productCategory).values({
    id: "cat_specs",
    storeId,
    name: "Specs",
    handle: "specs-cat",
  });
  await db
    .update(product)
    .set({ collectionId: "col_specs" })
    .where(eq(product.id, productId));
  await db.insert(productCategoryProduct).values({
    productId,
    categoryId: "cat_specs",
  });

  return {
    ...seeded,
    channelId: channel.id,
    collectionId: "col_specs",
    categoryId: "cat_specs",
  };
}

async function addMetafield(
  db: CommerceDatabase,
  input: {
    storeId: string;
    ownerType: MetafieldOwnerType;
    ownerId: string;
    namespace: string;
    key: string;
    value: MetafieldValue;
    visibility?: "none" | "public";
    definitionDeletedAt?: Date | null;
    valueDeletedAt?: Date | null;
  }
): Promise<{ definitionId: string; metafieldId: string }> {
  metafieldSequence += 1;
  const definitionId = `mfdef_storefront_${metafieldSequence}`;
  const metafieldId = `mf_storefront_${metafieldSequence}`;

  await db.insert(metafieldDefinition).values({
    id: definitionId,
    storeId: input.storeId,
    ownerType: input.ownerType,
    namespace: input.namespace,
    key: input.key,
    name: `${input.namespace}.${input.key}`,
    type: "single_line_text",
    storefrontVisibility: input.visibility ?? "public",
    deletedAt: input.definitionDeletedAt ?? null,
  });
  await db.insert(metafield).values({
    id: metafieldId,
    storeId: input.storeId,
    definitionId,
    ownerType: input.ownerType,
    ownerId: input.ownerId,
    value: input.value,
    deletedAt: input.valueDeletedAt ?? null,
  });

  return { definitionId, metafieldId };
}

describe("storefront metafields", () => {
  test("exposes only public product metafields on catalog and storefront reads", async () => {
    const seeded = await seedStorefront();
    const { db, storeId, productId, regionId, channelId } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "material",
      value: "cotton",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "internal",
      key: "note",
      value: "do not expose",
      visibility: "none",
    });

    const product = await getProductById(db, storeId, productId);
    expect(product.metafields["specs.material"]).toBe("cotton");
    expect(product.metafields["internal.note"]).toBeUndefined();
    expect(Object.keys(product.metafields)).toEqual(["specs.material"]);

    const listed = await listProductsForStore(db, storeId, {
      limit: 20,
      offset: 0,
    });
    expect(listed.products[0]?.metafields["specs.material"]).toBe("cotton");
    expect(listed.products[0]?.metafields["internal.note"]).toBeUndefined();

    const context = await resolveStorefrontContext(db, storeId, {
      regionId,
      salesChannelIds: [channelId],
    });
    const storefrontList = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0 },
      {},
      context
    );
    expect(storefrontList.products[0]?.metafields["specs.material"]).toBe(
      "cotton"
    );
    expect(
      storefrontList.products[0]?.metafields["internal.note"]
    ).toBeUndefined();

    const storefrontProduct = await getStorefrontProduct(
      db,
      storeId,
      productId,
      context
    );
    expect(storefrontProduct.metafields["specs.material"]).toBe("cotton");
    expect(storefrontProduct.metafields["internal.note"]).toBeUndefined();

    const loaded = await loadPublicMetafields(db, storeId, "product", [
      productId,
    ]);
    expect(loaded.get(productId)).toEqual({ "specs.material": "cotton" });
    expect(await loadPublicMetafields(db, storeId, "product", [])).toEqual(
      new Map()
    );
  });

  test("exposes public variant metafields without private values", async () => {
    const seeded = await seedStorefront();
    const { db, storeId, productId, variantId, regionId, channelId } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "product_variant",
      ownerId: variantId,
      namespace: "specs",
      key: "size",
      value: "M",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "product_variant",
      ownerId: variantId,
      namespace: "internal",
      key: "cost",
      value: "9.99",
      visibility: "none",
    });

    const product = await getProductById(db, storeId, productId);
    const variant = product.variants.find((entry) => entry.id === variantId);
    expect(variant?.metafields["specs.size"]).toBe("M");
    expect(variant?.metafields["internal.cost"]).toBeUndefined();

    const context = await resolveStorefrontContext(db, storeId, {
      regionId,
      salesChannelIds: [channelId],
    });
    const storefrontProduct = await getStorefrontProduct(
      db,
      storeId,
      productId,
      context
    );
    const storefrontVariant = storefrontProduct.variants.find(
      (entry) => entry.id === variantId
    );
    expect(storefrontVariant?.metafields["specs.size"]).toBe("M");
    expect(storefrontVariant?.metafields["internal.cost"]).toBeUndefined();

    const listed = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0 },
      {},
      context
    );
    expect(
      listed.products[0]?.variants.find((entry) => entry.id === variantId)
        ?.metafields["specs.size"]
    ).toBe("M");
  });

  test("exposes public collection and category metafields on get and list paths", async () => {
    const seeded = await seedStorefront();
    const {
      db,
      storeId,
      productId,
      collectionId,
      categoryId,
      channelId,
    } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "collection",
      ownerId: collectionId,
      namespace: "merch",
      key: "badge",
      value: "featured",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "collection",
      ownerId: collectionId,
      namespace: "internal",
      key: "note",
      value: "private collection note",
      visibility: "none",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "category",
      ownerId: categoryId,
      namespace: "theme",
      key: "layout",
      value: "grid",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "category",
      ownerId: categoryId,
      namespace: "internal",
      key: "note",
      value: "private category note",
      visibility: "none",
    });

    const collection = await getCollectionById(db, storeId, collectionId);
    expect(collection.metafields["merch.badge"]).toBe("featured");
    expect(collection.metafields["internal.note"]).toBeUndefined();

    const collections = await listCollectionsForStore(db, storeId, {
      limit: 20,
      offset: 0,
    });
    expect(collections.collections[0]?.metafields["merch.badge"]).toBe(
      "featured"
    );
    expect(collections.collections[0]?.metafields["internal.note"]).toBeUndefined();

    const category = await getCategoryById(db, storeId, categoryId);
    expect(category.metafields["theme.layout"]).toBe("grid");
    expect(category.metafields["internal.note"]).toBeUndefined();

    const categories = await listCategoriesForStore(db, storeId, {
      limit: 20,
      offset: 0,
    });
    expect(categories.categories[0]?.metafields["theme.layout"]).toBe("grid");
    expect(categories.categories[0]?.metafields["internal.note"]).toBeUndefined();

    const productWithRelations = await getProductById(db, storeId, productId);
    expect(productWithRelations.collection?.metafields["merch.badge"]).toBe(
      "featured"
    );
    expect(
      productWithRelations.categories[0]?.metafields["theme.layout"]
    ).toBe("grid");

    const storefrontCollection = await getStorefrontCollectionByHandle(
      db,
      storeId,
      "specs"
    );
    expect(storefrontCollection?.metafields["merch.badge"]).toBe("featured");
    expect(storefrontCollection?.metafields["internal.note"]).toBeUndefined();

    const storefrontCollections = await listStorefrontCollections(
      db,
      storeId,
      { limit: 20, offset: 0 },
      [channelId]
    );
    expect(
      storefrontCollections.collections[0]?.metafields["merch.badge"]
    ).toBe("featured");
    expect(
      storefrontCollections.collections[0]?.metafields["internal.note"]
    ).toBeUndefined();

    const storefrontCategory = await getStorefrontCategoryByHandle(
      db,
      storeId,
      "specs-cat"
    );
    expect(storefrontCategory?.metafields["theme.layout"]).toBe("grid");
    expect(storefrontCategory?.metafields["internal.note"]).toBeUndefined();

    const storefrontCategories = await listStorefrontCategories(
      db,
      storeId,
      { limit: 20, offset: 0 },
      [channelId]
    );
    expect(
      storefrontCategories.categories[0]?.metafields["theme.layout"]
    ).toBe("grid");
    expect(
      storefrontCategories.categories[0]?.metafields["internal.note"]
    ).toBeUndefined();
  });

  test("hides soft-deleted definitions and values", async () => {
    const seeded = await seedStorefront();
    const { db, storeId, productId } = seeded;

    const deletedValue = await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "material",
      value: "cotton",
    });
    const deletedDefinition = await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "origin",
      value: "Portugal",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "care",
      value: "wash cold",
    });

    await db
      .update(metafield)
      .set({ deletedAt: new Date() })
      .where(eq(metafield.id, deletedValue.metafieldId));
    await db
      .update(metafieldDefinition)
      .set({ deletedAt: new Date() })
      .where(eq(metafieldDefinition.id, deletedDefinition.definitionId));

    const product = await getProductById(db, storeId, productId);
    expect(product.metafields["specs.material"]).toBeUndefined();
    expect(product.metafields["specs.origin"]).toBeUndefined();
    expect(product.metafields["specs.care"]).toBe("wash cold");
  });

  test("scopes public values to the current store and definition store", async () => {
    const seeded = await seedStorefront();
    const { db, storeId, productId } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "material",
      value: "cotton",
    });

    const otherStoreId = "str_other_mf";
    await db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-store-mf",
    });
    await addMetafield(db, {
      storeId: otherStoreId,
      ownerType: "product",
      ownerId: productId,
      namespace: "other",
      key: "secret",
      value: "from other store",
    });
    const crossStoreDefinition = await addMetafield(db, {
      storeId: otherStoreId,
      ownerType: "product",
      ownerId: "prod_other_store",
      namespace: "other",
      key: "cross",
      value: "unused",
    });
    // A value in this store that points at another store's definition must
    // never be exposed either.
    await db.insert(metafield).values({
      id: "mf_cross_store_definition",
      storeId,
      definitionId: crossStoreDefinition.definitionId,
      ownerType: "product",
      ownerId: productId,
      value: "cross-store definition",
    });

    const product = await getProductById(db, storeId, productId);
    expect(product.metafields).toEqual({ "specs.material": "cotton" });

    const storeValues = await loadPublicMetafields(db, storeId, "product", [
      productId,
    ]);
    expect(storeValues.get(productId)).toEqual({ "specs.material": "cotton" });

    const otherStoreValues = await loadPublicMetafields(
      db,
      otherStoreId,
      "product",
      [productId]
    );
    expect(otherStoreValues.get(productId)).toEqual({
      "other.secret": "from other store",
    });
  });

  test("never leaks customer, order or store metafields into storefront DTOs", async () => {
    const seeded = await seedStorefront();
    const { db, storeId, productId, regionId, channelId } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "material",
      value: "cotton",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "customer",
      ownerId: productId,
      namespace: "customer",
      key: "secret",
      value: "customer-private",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "order",
      ownerId: productId,
      namespace: "order",
      key: "secret",
      value: "order-private",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "store",
      ownerId: storeId,
      namespace: "store",
      key: "secret",
      value: "store-private",
    });

    const product = await getProductById(db, storeId, productId);
    expect(product.metafields).toEqual({ "specs.material": "cotton" });

    const context = await resolveStorefrontContext(db, storeId, {
      regionId,
      salesChannelIds: [channelId],
    });
    const storefrontProduct = await getStorefrontProduct(
      db,
      storeId,
      productId,
      context
    );
    expect(storefrontProduct.metafields).toEqual({
      "specs.material": "cotton",
    });
    const loadValues = await loadPublicMetafields(db, storeId, "product", [
      productId,
    ]);
    expect(loadValues.get(productId)).toEqual({ "specs.material": "cotton" });
    // Even a directly-forged public definition row must never expose these
    // owner types through the storefront loader.
    expect(
      await loadPublicMetafields(db, storeId, "customer", [productId])
    ).toEqual(new Map());
    expect(
      await loadPublicMetafields(db, storeId, "order", [productId])
    ).toEqual(new Map());
    expect(
      await loadPublicMetafields(db, storeId, "store", [storeId])
    ).toEqual(new Map());
  });

  test("passes public metafields through theme product, collection and category loaders", async () => {
    const seeded = await seedStorefront();
    const {
      db,
      storeId,
      productId,
      variantId,
      collectionId,
      categoryId,
    } = seeded;

    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "specs",
      key: "material",
      value: "cotton",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "product",
      ownerId: productId,
      namespace: "internal",
      key: "note",
      value: "hidden",
      visibility: "none",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "product_variant",
      ownerId: variantId,
      namespace: "specs",
      key: "size",
      value: "M",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "collection",
      ownerId: collectionId,
      namespace: "merch",
      key: "badge",
      value: "featured",
    });
    await addMetafield(db, {
      storeId,
      ownerType: "category",
      ownerId: categoryId,
      namespace: "theme",
      key: "layout",
      value: "grid",
    });

    const productPage = await loadProductPageData(db, {
      locale: null,
      handle: "test-product",
    });
    expect(productPage?.product.metafields["specs.material"]).toBe("cotton");
    expect(productPage?.product.metafields["internal.note"]).toBeUndefined();
    expect(
      productPage?.product.variants.find((entry) => entry.id === variantId)
        ?.metafields["specs.size"]
    ).toBe("M");

    const collectionPage = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "collection",
      handle: "specs",
    });
    expect(collectionPage?.metafields["merch.badge"]).toBe("featured");
    expect(collectionPage?.products[0]?.metafields["specs.material"]).toBe(
      "cotton"
    );

    const categoryPage = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "category",
      handle: "specs-cat",
    });
    expect(categoryPage?.metafields["theme.layout"]).toBe("grid");
    expect(categoryPage?.products[0]?.metafields["specs.material"]).toBe(
      "cotton"
    );

    const indexPage = await loadIndexPageData(db, {
      locale: null,
      limit: 24,
    });
    expect(indexPage.products[0]?.metafields["specs.material"]).toBe("cotton");
    expect(indexPage.products[0]?.metafields["internal.note"]).toBeUndefined();
    expect(indexPage.categories[0]?.metafields["theme.layout"]).toBe("grid");
    expect(indexPage.collections[0]?.metafields["merch.badge"]).toBe(
      "featured"
    );
  });
});
