import { beforeEach, describe, expect, test } from "vitest";
import {
  createCategoryForStore,
  createCollectionForStore,
  createCustomerForStore,
  createPromotionForStore,
  getCustomerById,
  store,
  updateCategoryForStore,
  updateCollectionForStore,
  updateCustomerAddress,
  updateCustomerForStore,
  updatePromotionForStore,
} from "../../packages/commerce/src/index.ts";
import {
  createCategorySchema,
  createCollectionSchema,
  createCustomerSchema,
  createPromotionSchema,
  customerAddressSchema,
  updateCategorySchema,
  updateCollectionSchema,
  updateCustomerSchema,
  updatePromotionSchema,
} from "../../packages/api-schemas/src/index.ts";
import {
  formatRule,
  parseRules,
} from "../../apps/edgecart/src/routes/admin/promotions/-rule-editor.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: any;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

describe("admin edit services", () => {
  test("edits a customer email", async () => {
    const customer = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({ email: "buyer@example.com" })
    );
    const updated = await updateCustomerForStore(
      db,
      storeId,
      customer.id,
      updateCustomerSchema.parse({ email: "renamed@example.com" })
    );
    expect(updated.email).toBe("renamed@example.com");
  });

  test("edits a category and rejects an ancestor cycle", async () => {
    const parent = await createCategoryForStore(
      db,
      storeId,
      createCategorySchema.parse({ name: "Root", handle: "root" })
    );
    const child = await createCategoryForStore(
      db,
      storeId,
      createCategorySchema.parse({
        name: "Child",
        handle: "child",
        parentCategoryId: parent.id,
      })
    );

    const updated = await updateCategoryForStore(
      db,
      storeId,
      child.id,
      updateCategorySchema.parse({ name: "Child 2" })
    );
    expect(updated.name).toBe("Child 2");

    await expect(
      updateCategoryForStore(
        db,
        storeId,
        parent.id,
        updateCategorySchema.parse({ parentCategoryId: child.id })
      )
    ).rejects.toMatchObject({ type: "invalid_data", status: 400 });
  });

  test("edits a collection title", async () => {
    const collection = await createCollectionForStore(
      db,
      storeId,
      createCollectionSchema.parse({ title: "Summer" })
    );
    const updated = await updateCollectionForStore(
      db,
      storeId,
      collection.id,
      updateCollectionSchema.parse({ title: "Winter" })
    );
    expect(updated.title).toBe("Winter");
  });

  test("round-trips customer metadata and keeps it on later edits", async () => {
    const customer = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: "metadata@example.com",
        metadata: { tier: "gold" },
      })
    );

    const updated = await updateCustomerForStore(
      db,
      storeId,
      customer.id,
      updateCustomerSchema.parse({
        firstName: "Ada",
        metadata: { tier: "silver", vip: true },
      })
    );
    expect(updated.metadata).toEqual({ tier: "silver", vip: true });

    const renamed = await updateCustomerForStore(
      db,
      storeId,
      customer.id,
      updateCustomerSchema.parse({ lastName: "Lovelace" })
    );
    expect(renamed.metadata).toEqual({ tier: "silver", vip: true });
  });

  test("clears metadata keys with an empty string and keeps untouched keys", async () => {
    const customer = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: "metadata-clear@example.com",
        metadata: { keep: "yes", remove: "now", blank: "" },
      })
    );

    const cleared = await updateCustomerForStore(
      db,
      storeId,
      customer.id,
      updateCustomerSchema.parse({ metadata: { remove: "" } })
    );
    expect(cleared.metadata).toEqual({ keep: "yes", blank: "" });

    const renamed = await updateCustomerForStore(
      db,
      storeId,
      customer.id,
      updateCustomerSchema.parse({ firstName: "Grace" })
    );
    expect(renamed.metadata).toEqual({ keep: "yes", blank: "" });
  });

  test("sets and clears customer default addresses", async () => {
    const customer = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: "addresses@example.com",
        addresses: [
          {
            addressName: "Home",
            address1: "1 Main St",
            isDefaultShipping: true,
            isDefaultBilling: true,
          },
          { addressName: "Work", address1: "2 Main St" },
        ],
      })
    );
    const [home, work] = customer.addresses;
    expect(home).toMatchObject({
      isDefaultShipping: true,
      isDefaultBilling: true,
    });

    await updateCustomerAddress(
      db,
      storeId,
      customer.id,
      work.id,
      customerAddressSchema.parse({ isDefaultShipping: true })
    );

    let refreshed = await getCustomerById(db, storeId, customer.id);
    expect(
      refreshed.addresses.find((address) => address.id === work.id)
    ).toMatchObject({ isDefaultShipping: true });
    expect(
      refreshed.addresses.find((address) => address.id === home.id)
    ).toMatchObject({ isDefaultShipping: false });

    await updateCustomerAddress(
      db,
      storeId,
      customer.id,
      home.id,
      customerAddressSchema.parse({ isDefaultBilling: false })
    );

    refreshed = await getCustomerById(db, storeId, customer.id);
    expect(
      refreshed.addresses.find((address) => address.id === home.id)
        ?.isDefaultBilling
    ).toBe(false);
  });

  test("round-trips category description and metadata", async () => {
    const category = await createCategoryForStore(
      db,
      storeId,
      createCategorySchema.parse({
        name: "Featured",
        handle: "featured",
        metadata: { source: "import" },
      })
    );

    const updated = await updateCategoryForStore(
      db,
      storeId,
      category.id,
      updateCategorySchema.parse({
        description: "Curated products",
        metadata: { source: "manual", highlighted: true },
      })
    );

    expect(updated.description).toBe("Curated products");
    expect(updated.metadata).toEqual({ source: "manual", highlighted: true });
  });

  test("round-trips collection metadata", async () => {
    const collection = await createCollectionForStore(
      db,
      storeId,
      createCollectionSchema.parse({
        title: "Seasonal",
        metadata: { season: "summer" },
      })
    );

    const updated = await updateCollectionForStore(
      db,
      storeId,
      collection.id,
      updateCollectionSchema.parse({
        metadata: { season: "winter", featured: true },
      })
    );

    expect(updated.metadata).toEqual({ season: "winter", featured: true });
  });

  test("keeps metadata and default-address edits scoped to the store", async () => {
    const otherStoreId = "str_other";
    await db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-store",
    });

    const customer = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: "scoped@example.com",
        addresses: [{ address1: "1 Scoped St" }],
      })
    );
    const category = await createCategoryForStore(
      db,
      storeId,
      createCategorySchema.parse({ name: "Scoped", handle: "scoped" })
    );
    const collection = await createCollectionForStore(
      db,
      storeId,
      createCollectionSchema.parse({ title: "Scoped", handle: "scoped" })
    );

    await expect(
      updateCustomerForStore(
        db,
        otherStoreId,
        customer.id,
        updateCustomerSchema.parse({ metadata: { leaked: true } })
      )
    ).rejects.toMatchObject({ type: "not_found", status: 404 });
    await expect(
      updateCustomerAddress(
        db,
        otherStoreId,
        customer.id,
        customer.addresses[0].id,
        customerAddressSchema.parse({ isDefaultShipping: true })
      )
    ).rejects.toMatchObject({ type: "not_found", status: 404 });
    await expect(
      updateCategoryForStore(
        db,
        otherStoreId,
        category.id,
        updateCategorySchema.parse({ metadata: { leaked: true } })
      )
    ).rejects.toMatchObject({ type: "not_found", status: 404 });
    await expect(
      updateCollectionForStore(
        db,
        otherStoreId,
        collection.id,
        updateCollectionSchema.parse({ metadata: { leaked: true } })
      )
    ).rejects.toMatchObject({ type: "not_found", status: 404 });
  });

  test("edits a promotion status and limit", async () => {
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "SAVE10",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );
    const updated = await updatePromotionForStore(
      db,
      storeId,
      promotion.id,
      updatePromotionSchema.parse({ status: "active", limit: 5 })
    );
    expect(updated.status).toBe("active");
    expect(updated.limit).toBe(5);
    // Status/limit-only edits leave the existing code untouched.
    expect(updated.code).toBe("SAVE10");
  });

  test("clears a promotion code with an explicit null", async () => {
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "SAVE20",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const cleared = await updatePromotionForStore(
      db,
      storeId,
      promotion.id,
      updatePromotionSchema.parse({ code: null })
    );
    expect(cleared.code).toBeNull();

    const restored = await updatePromotionForStore(
      db,
      storeId,
      promotion.id,
      updatePromotionSchema.parse({ code: "save20" })
    );
    expect(restored.code).toBe("SAVE20");
  });

  test("validates rule JSON before the admin sends it", () => {
    expect(() =>
      parseRules(
        JSON.stringify([
          {
            attribute: "x".repeat(121),
            operator: "eq",
            values: ["sku"],
          },
        ])
      )
    ).toThrow(/at most 120 characters/);

    expect(() =>
      parseRules(
        JSON.stringify([{ attribute: "sku", operator: "eq", values: [] }])
      )
    ).toThrow(/values array/);
  });

  test("preserves rule id and metadata through the editor round trip", () => {
    const [parsed] = parseRules(
      JSON.stringify([
        formatRule({
          id: "promrule_1",
          promotionId: "promo_1",
          attribute: "sku",
          operator: "eq",
          values: ["A"],
          metadata: { source: "manual" },
        }),
      ])
    );

    expect(parsed).toMatchObject({
      id: "promrule_1",
      metadata: { source: "manual" },
    });
  });
});
