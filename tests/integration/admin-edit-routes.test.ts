import { beforeEach, describe, expect, test } from "vitest";
import {
  createCategoryForStore,
  createCollectionForStore,
  createCustomerForStore,
  createPromotionForStore,
  updateCategoryForStore,
  updateCollectionForStore,
  updateCustomerForStore,
  updatePromotionForStore,
} from "../../packages/commerce/src/index.ts";
import {
  createCategorySchema,
  createCollectionSchema,
  createCustomerSchema,
  createPromotionSchema,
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
