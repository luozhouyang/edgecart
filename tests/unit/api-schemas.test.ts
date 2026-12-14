import { describe, expect, test } from "vitest";

import {
  addLineItemSchema,
  createCartSchema,
  createFulfillmentSchema,
  createProductSchema,
  createPromotionSchema,
  createStoreLocaleSchema,
  createStoreSchema,
  refundReturnSchema,
  shipFulfillmentSchema,
  translationSchema,
  updatePromotionSchema,
} from "../../packages/api-schemas/src/index.ts";

describe("api-schemas", () => {
  test("validates cart bodies and strips unknown keys", () => {
    expect(
      createCartSchema.parse({ regionId: " reg_1 ", unknown: true })
    ).toEqual({ regionId: "reg_1" });
    const result = addLineItemSchema.safeParse({
      variantId: "var_1",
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
      shipFulfillmentSchema.safeParse({ trackingNumbers: ["TRACK"] }).success
    ).toBe(true);
  });

  test("requires the promotion application method", () => {
    expect(createPromotionSchema.safeParse({ code: "SAVE" }).success).toBe(
      false
    );
    expect(
      createPromotionSchema.safeParse({
        code: "SAVE",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      }).success
    ).toBe(true);
  });

  test("normalizes BCP-47 store locales and rejects invalid tags", () => {
    expect(
      createStoreLocaleSchema.parse({ localeCode: "fr-fr" })
    ).toEqual({ localeCode: "fr-FR" });
    expect(
      createStoreLocaleSchema.parse({ localeCode: "en-US" })
    ).toEqual({ localeCode: "en-US" });
    expect(
      createStoreLocaleSchema.parse({ localeCode: "de-de-1996" })
    ).toEqual({ localeCode: "de-DE-1996" });
    expect(
      createStoreLocaleSchema.parse({ localeCode: "zh-hant-tw" })
    ).toEqual({ localeCode: "zh-Hant-TW" });
    expect(
      createStoreLocaleSchema.parse({ localeCode: "sr-latn-rs" })
    ).toEqual({ localeCode: "sr-Latn-RS" });

    for (const localeCode of ["en_US", "not a locale", "x", "en-US-u-ca"]) {
      expect(
        createStoreLocaleSchema.safeParse({ localeCode }).success,
        localeCode
      ).toBe(false);
    }

    expect(createStoreSchema.parse({ name: "Store" }).localeCode).toBe(
      "en-US"
    );
    expect(
      createStoreSchema.parse({ name: "Store", localeCode: "fr-fr" })
        .localeCode
    ).toBe("fr-FR");
  });

  test("clears promotion codes with null or an empty string", () => {
    expect(updatePromotionSchema.parse({ code: null }).code).toBeNull();
    expect(updatePromotionSchema.parse({ code: "  " }).code).toBeNull();
    expect(updatePromotionSchema.parse({ code: "save10" }).code).toBe(
      "SAVE10"
    );
  });

  test("requires positive refund amounts", () => {
    expect(refundReturnSchema.safeParse({ amount: 0 }).success).toBe(false);
    expect(refundReturnSchema.safeParse({ amount: 100 }).success).toBe(true);
  });

  test("does not trim translation values", () => {
    const parsed = translationSchema.parse({
      entityType: "product",
      entityId: "prod_1",
      locale: "en-US",
      translations: { title: "  padded  " },
    });
    expect(parsed.translations.title).toBe("  padded  ");
    expect(
      translationSchema.safeParse({
        entityType: "unknown",
        entityId: "prod_1",
        locale: "en-US",
        translations: {},
      }).success
    ).toBe(false);
  });
});
