import { describe, expect, test } from "vitest";

import {
  addLineItemSchema,
  createCartSchema,
  createFulfillmentSchema,
  createProductSchema,
  createPromotionSchema,
  refundReturnSchema,
  shipFulfillmentSchema,
  translationSchema,
} from "../../packages/api-schemas/src/index.ts";

describe("api-schemas", () => {
  test("validates cart bodies and strips unknown keys", () => {
    expect(
      createCartSchema.parse({ region_id: " reg_1 ", unknown: true })
    ).toEqual({ regionId: "reg_1" });
    const result = addLineItemSchema.safeParse({
      variant_id: "var_1",
      quantity: 0,
    });
    expect(result.success).toBe(false);
  });

  test("requires product titles and nested variant titles", () => {
    const result = createProductSchema.safeParse({
      title: "Cap",
      variants: [{ sku: "cap-1" }],
    });
    expect(result.success).toBe(false);
    expect(
      createProductSchema.safeParse({
        title: "Cap",
        variants: [{ title: "Default", sku: "cap-1" }],
      }).success
    ).toBe(true);
  });

  test("validates fulfillment items and shipping labels", () => {
    expect(createFulfillmentSchema.safeParse({ items: [] }).success).toBe(false);
    expect(
      createFulfillmentSchema.safeParse({
        items: [{ id: "item_1", quantity: 1 }],
      }).success
    ).toBe(true);
    expect(shipFulfillmentSchema.safeParse({ labels: [] }).success).toBe(false);
    expect(
      shipFulfillmentSchema.safeParse({ tracking_numbers: ["TRACK"] }).success
    ).toBe(true);
  });

  test("requires the promotion application method", () => {
    expect(createPromotionSchema.safeParse({ code: "SAVE" }).success).toBe(
      false
    );
    expect(
      createPromotionSchema.safeParse({
        code: "SAVE",
        application_method: {
          type: "percentage",
          target_type: "order",
          value: 10,
        },
      }).success
    ).toBe(true);
  });

  test("requires positive refund amounts", () => {
    expect(refundReturnSchema.safeParse({ amount: 0 }).success).toBe(false);
    expect(refundReturnSchema.safeParse({ amount: 100 }).success).toBe(true);
  });

  test("does not trim translation values", () => {
    const parsed = translationSchema.parse({
      entity_type: "product",
      entity_id: "prod_1",
      locale: "en-US",
      translations: { title: "  padded  " },
    });
    expect(parsed.translations.title).toBe("  padded  ");
    expect(
      translationSchema.safeParse({
        entity_type: "unknown",
        entity_id: "prod_1",
        locale: "en-US",
        translations: {},
      }).success
    ).toBe(false);
  });
});
