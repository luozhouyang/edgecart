import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { CommerceError } from "../../packages/commerce-core/src/index.ts";
import type {
  CartDTO,
  CartLineItemDTO,
  CheckoutRule,
  DiscountRule,
  MetadataValue,
} from "@edgecart/contract";
import { applyCartAdjustments } from "../../packages/commerce-cart/src/plugin-adjustments.ts";
import {
  DISCOUNT_RULES_MAX_ADJUSTMENTS,
  evaluateCheckoutRules,
  evaluateDiscountRules,
} from "../../packages/commerce-rules/src/index.ts";
import {
  COMMERCE_RULES_MAX_BYTES,
  createCheckoutRuleSetSchema,
  createDiscountRuleSetSchema,
} from "../../packages/api-schemas/src/index.ts";

const CURRENCY = "usd";
const NOW = "2026-01-01T00:00:00.000Z";

function line(
  overrides: Partial<CartLineItemDTO> & {
    id: string;
    unitPrice: number;
    quantity: number;
  }
): CartLineItemDTO {
  const { id, unitPrice, quantity, ...rest } = overrides;
  const subtotal = unitPrice * quantity;
  return {
    id,
    cartId: "cart_test",
    title: "Test item",
    subtitle: null,
    thumbnail: null,
    quantity,
    variantId: "variant_a",
    productId: "product_a",
    productTitle: "Test product",
    productDescription: null,
    productSubtitle: null,
    productType: null,
    productTypeId: null,
    productCollection: null,
    productHandle: null,
    variantSku: null,
    variantBarcode: null,
    variantTitle: null,
    variantOptionValues: [],
    requiresShipping: false,
    isDiscountable: true,
    isGiftcard: false,
    isTaxInclusive: false,
    isCustomPrice: false,
    compareAtUnitPrice: null,
    unitPrice,
    subtotal,
    discountTotal: 0,
    taxTotal: 0,
    total: subtotal,
    originalSubtotal: subtotal,
    originalTotal: subtotal,
    originalTaxTotal: 0,
    adjustments: [],
    taxLines: [],
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
  };
}

function cartWith(
  items: CartLineItemDTO[],
  overrides: Partial<CartDTO> = {}
): CartDTO {
  const itemSubtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
  return {
    id: "cart_test",
    regionId: null,
    customerId: null,
    salesChannelId: null,
    email: null,
    currencyCode: CURRENCY,
    locale: null,
    completedAt: null,
    shippingAddressId: null,
    billingAddressId: null,
    shippingAddress: null,
    billingAddress: null,
    items,
    shippingMethods: [],
    promotions: [],
    giftCards: [],
    metadata: {},
    itemTotal: itemSubtotal,
    itemSubtotal: itemSubtotal,
    itemTaxTotal: 0,
    originalItemTotal: itemSubtotal,
    originalItemSubtotal: itemSubtotal,
    originalItemTaxTotal: 0,
    shippingTotal: 0,
    shippingSubtotal: 0,
    shippingTaxTotal: 0,
    originalShippingTotal: 0,
    originalShippingSubtotal: 0,
    originalShippingTaxTotal: 0,
    discountTotal: 0,
    discountTaxTotal: 0,
    giftCardTotal: 0,
    giftCardTaxTotal: 0,
    total: itemSubtotal,
    subtotal: itemSubtotal,
    taxTotal: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function rule(overrides: Partial<DiscountRule> = {}): DiscountRule {
  return {
    id: "base_rule",
    enabled: true,
    when: {},
    then: { type: "order_discount_percent", percent: 10 },
    ...overrides,
  };
}

function checkoutRule(
  overrides: Partial<CheckoutRule> = {}
): CheckoutRule {
  return {
    id: "base_checkout_rule",
    enabled: true,
    when: {},
    then: { type: "block_checkout", reason: "Blocked by test" },
    ...overrides,
  };
}

/**
 * Rule documents are untrusted JSON at the HTTP boundary, so tests feed the
 * schema arbitrary `MetadataValue` shapes. The schemas are the same ones the
 * routes use, which is why these parsing tests now live here rather than in
 * the commerce-rules service.
 */
function parse(rules: MetadataValue): DiscountRule[] {
  return createDiscountRuleSetSchema.parse(rules).rules;
}

function parseCheckout(rules: MetadataValue): CheckoutRule[] {
  return createCheckoutRuleSetSchema.parse(rules).rules;
}

function isInvalidDataError(error: Error): boolean {
  return error instanceof CommerceError && error.type === "invalid_data";
}

function assertInvalid(
  input: MetadataValue,
  expectation: { message?: string; path?: (string | number)[] } = {}
): void {
  const result = createDiscountRuleSetSchema.safeParse(input);
  if (result.success) {
    assert.fail("expected the rule document to be rejected");
  }
  if (expectation.message !== undefined) {
    assert.ok(
      result.error.issues.some((issue) =>
        issue.message.includes(expectation.message!)
      ),
      `expected "${expectation.message}" in ${JSON.stringify(result.error.issues)}`
    );
  }
  if (expectation.path !== undefined) {
    const wanted = expectation.path.join(".");
    assert.ok(
      result.error.issues.some((issue) => issue.path.join(".") === wanted),
      `expected an issue at "${wanted}" in ${JSON.stringify(result.error.issues)}`
    );
  }
}

describe("commerce rule parsing", () => {
  test("accepts an empty discount document and the bare rule array form", () => {
    assert.deepEqual(
      createDiscountRuleSetSchema.parse({ rules: [] }).rules,
      []
    );
    const parsed = createDiscountRuleSetSchema.parse([
      {
        id: "ten_off",
        name: "Ten percent off",
        when: { currencyCode: "usd" },
        then: { type: "order_discount_percent", percent: 10, code: "TEN" },
      },
    ]).rules;
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].enabled, true);
    assert.equal(parsed[0].name, "Ten percent off");
  });

  test("accepts every discount action type and targeting shape", () => {
    const parsed = parse([
      {
        id: "percent",
        enabled: false,
        when: {},
        then: { type: "order_discount_percent", percent: 12.5 },
      },
      {
        id: "amount",
        when: {},
        then: { type: "order_discount_amount", amountMinor: 500 },
      },
      {
        id: "line",
        when: {},
        then: {
          type: "line_discount_percent",
          percent: 5,
          productIds: ["prod_1"],
          variantIds: ["var_1"],
        },
      },
    ]);
    assert.equal(parsed[0].enabled, false);
    assert.deepEqual(parsed[2].then, {
      type: "line_discount_percent",
      percent: 5,
      productIds: ["prod_1"],
      variantIds: ["var_1"],
    });
    assertInvalid([
      {
        id: "block",
        when: {},
        then: { type: "block_checkout", reason: "Wrong schema" },
      },
    ]);
  });

  test("accepts checkout documents and rejects discount actions in them", () => {
    assert.deepEqual(
      createCheckoutRuleSetSchema.parse({ rules: [] }).rules,
      []
    );
    const parsed = parseCheckout([
      {
        id: "block_bulk",
        name: "Wholesale only",
        when: { itemCountMin: 10, currencyCode: "usd" },
        then: { type: "block_checkout", reason: "Wholesale only" },
      },
    ]);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].enabled, true);
    assert.equal(parsed[0].then.type, "block_checkout");

    const invalid = createCheckoutRuleSetSchema.safeParse([
      {
        id: "discount",
        when: {},
        then: { type: "order_discount_percent", percent: 10 },
      },
    ]);
    assert.equal(invalid.success, false);
  });

  test("rejects unknown and malformed fields at every level", () => {
    assertInvalid({ rules: [], extra: true }, { message: "Unrecognized key" });
    assertInvalid({});
    assertInvalid({ rules: {} });
    assertInvalid(
      [{ id: "r1", when: {}, then: { type: "order_discount_percent", percent: 5 }, nope: 1 }],
      { message: "Unrecognized key" }
    );
    assertInvalid(
      [{ id: "r1", when: { bogus: 1 }, then: { type: "order_discount_percent", percent: 5 } }],
      { message: "Unrecognized key" }
    );
    assertInvalid(
      [
        {
          id: "r1",
          when: {},
          then: { type: "order_discount_percent", percent: 5, extra: true },
        },
      ],
      { message: "Unrecognized key" }
    );
    assertInvalid([{ id: "r1", when: {}, then: { type: "unknown_action" } }]);
    assertInvalid([{ id: "r1", when: {}, then: { type: "toString" } }]);
    assertInvalid([{ id: "r1", when: {} }]);
    assertInvalid([{ id: "r1", then: { type: "order_discount_percent", percent: 5 } }]);

    const checkoutUnknown = createCheckoutRuleSetSchema.safeParse({
      rules: [],
      extra: true,
    });
    assert.equal(checkoutUnknown.success, false);
  });

  test("rejects invalid and duplicate ids", () => {
    for (const id of ["", "Upper", "1leading", "with space", "a".repeat(65)]) {
      assertInvalid(
        [{ id, when: {}, then: { type: "order_discount_percent", percent: 5 } }],
        { path: [0, "id"] }
      );
    }
    assertInvalid(
      [
        { id: "same", when: {}, then: { type: "order_discount_percent", percent: 5 } },
        { id: "same", when: {}, then: { type: "order_discount_percent", percent: 5 } },
      ],
      { message: 'duplicates rule id "same"' }
    );
    assertInvalid([{ when: {}, then: { type: "order_discount_percent", percent: 5 } }]);
    for (const id of ["", "Upper", "1leading", "with space", "a".repeat(65)]) {
      const result = createCheckoutRuleSetSchema.safeParse([
        { id, when: {}, then: { type: "block_checkout", reason: "x" } },
      ]);
      assert.equal(result.success, false);
    }
  });

  test("rejects invalid percents, amounts and bounds", () => {
    const percentAction = (percent: MetadataValue) => [
      { id: "r", when: {}, then: { type: "order_discount_percent", percent } },
    ];
    for (const percent of [0, -1, 100.01, Number.NaN, Infinity, "10"]) {
      assertInvalid(percentAction(percent));
    }
    for (const amountMinor of [0, -5, 1.5, "100"]) {
      assertInvalid([
        { id: "r", when: {}, then: { type: "order_discount_amount", amountMinor } },
      ]);
    }
    assertInvalid(
      [
        {
          id: "r",
          when: { subtotalMin: 10, subtotalMax: 5 },
          then: { type: "order_discount_percent", percent: 5 },
        },
      ],
      { path: [0, "when", "subtotalMin"], message: "must not be greater" }
    );
    assertInvalid(
      [
        {
          id: "r",
          when: { itemCountMin: 10, itemCountMax: 5 },
          then: { type: "order_discount_percent", percent: 5 },
        },
      ],
      { path: [0, "when", "itemCountMin"], message: "must not be greater" }
    );
    assertInvalid(
      [{ id: "r", when: { subtotalMin: -1 }, then: { type: "order_discount_percent", percent: 5 } }],
      { path: [0, "when", "subtotalMin"] }
    );
    assertInvalid([
      { id: "r", when: { subtotalMin: 1.5 }, then: { type: "order_discount_percent", percent: 5 } },
    ]);
    assertInvalid(
      [{ id: "r", when: { currencyCode: "USD" }, then: { type: "order_discount_percent", percent: 5 } }],
      { path: [0, "when", "currencyCode"] }
    );
    assertInvalid(
      [{ id: "r", when: { currencyCode: "us" }, then: { type: "order_discount_percent", percent: 5 } }],
      { path: [0, "when", "currencyCode"] }
    );
    assertInvalid([
      { id: "r", when: { subtotalMin: -1 }, then: { type: "block_checkout", reason: "x" } },
    ]);
  });

  test("rejects invalid names, codes and checkout reasons", () => {
    assertInvalid(
      [{ id: "r", name: "n".repeat(101), when: {}, then: { type: "order_discount_percent", percent: 5 } }],
      { path: [0, "name"] }
    );
    assertInvalid(
      [{ id: "r", when: {}, then: { type: "order_discount_percent", percent: 5, code: "c".repeat(101) } }],
      { path: [0, "then", "code"] }
    );
    for (const reason of ["", "r".repeat(501)]) {
      const result = createCheckoutRuleSetSchema.safeParse([
        { id: "r", when: {}, then: { type: "block_checkout", reason } },
      ]);
      assert.equal(result.success, false);
    }
    const missingReason = createCheckoutRuleSetSchema.safeParse([
      { id: "r", when: {}, then: { type: "block_checkout" } },
    ]);
    assert.equal(missingReason.success, false);
  });

  test("rejects oversized targeting arrays and rule sets", () => {
    const manyIds = Array.from({ length: 51 }, (_, index) => `prod_${index}`);
    assertInvalid([
      {
        id: "r",
        when: { productIds: manyIds },
        then: { type: "order_discount_percent", percent: 5 },
      },
    ]);
    assertInvalid([
      {
        id: "r",
        when: {},
        then: { type: "line_discount_percent", percent: 5, productIds: [42] },
      },
    ]);
    assertInvalid(
      [
        {
          id: "r",
          when: {},
          then: { type: "line_discount_percent", percent: 5, variantIds: [""] },
        },
      ],
      { path: [0, "then", "variantIds", 0] }
    );

    const tooManyRules = Array.from({ length: 51 }, (_, index) => ({
      id: `rule_${index}`,
      when: {},
      then: { type: "order_discount_percent", percent: 5 },
    }));
    assertInvalid(tooManyRules);

    const wide = Array.from({ length: 50 }, (_, ruleIndex) => ({
      id: `rule_${ruleIndex}`,
      name: "x".repeat(100),
      when: {},
      then: {
        type: "line_discount_percent",
        percent: 1,
        code: "c".repeat(100),
        productIds: Array.from(
          { length: 50 },
          (_, productIndex) => `product_identifier_${ruleIndex}_${productIndex}`
        ),
      },
    }));
    assert.ok(
      new TextEncoder().encode(JSON.stringify({ rules: wide })).length >
        COMMERCE_RULES_MAX_BYTES
    );
    assertInvalid(wide, { message: "32768" });

    const tooManyCheckoutRules = Array.from({ length: 51 }, (_, index) => ({
      id: `rule_${index}`,
      when: {},
      then: { type: "block_checkout", reason: "x" },
    }));
    assert.equal(
      createCheckoutRuleSetSchema.safeParse(tooManyCheckoutRules).success,
      false
    );
  });

  test("parses fifty small rules for each kind", () => {
    const discountRules = Array.from({ length: 50 }, (_, index) => ({
      id: `discount_${index}`,
      when: {},
      then: { type: "order_discount_percent", percent: 5 },
    }));
    assert.equal(parse(discountRules).length, 50);

    const checkoutRules = Array.from({ length: 50 }, (_, index) => ({
      id: `checkout_${index}`,
      when: {},
      then: { type: "block_checkout", reason: "x" },
    }));
    assert.equal(parseCheckout(checkoutRules).length, 50);
  });
});

describe("commerce rule evaluation", () => {
  test("an empty when matches and a percent discount rounds down", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 12_345, quantity: 1 })]);
    const evaluation = evaluateDiscountRules([rule()], cart);

    assert.deepEqual(evaluation.matched, ["base_rule"]);
    assert.deepEqual(evaluation.dropped, []);
    assert.deepEqual(evaluation.adjustments, [
      {
        kind: "order_discount",
        amount: { currency: "usd", minorUnits: 1_234 },
      },
    ]);

    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.total, 11_111);
    assert.equal(adjusted.discountTotal, 1_234);
  });

  test("conditions are ANDed and an empty result is neither matched nor dropped", () => {
    const cart = cartWith(
      [
        line({ id: "line_1", unitPrice: 4_000, quantity: 2, productId: "prod_a", variantId: "var_a" }),
        line({ id: "line_2", unitPrice: 2_000, quantity: 1, productId: "prod_b", variantId: "var_b" }),
      ]
    );

    const matched = evaluateDiscountRules(
      [
        rule({
          id: "all_match",
          when: {
            currencyCode: "usd",
            subtotalMin: 10_000,
            subtotalMax: 10_000,
            itemCountMin: 3,
            itemCountMax: 3,
            productIds: ["prod_b"],
            variantIds: ["var_a"],
          },
        }),
      ],
      cart
    );
    assert.deepEqual(matched.matched, ["all_match"]);
    assert.equal(matched.adjustments[0].amount.minorUnits, 1_000);

    const noMatch = evaluateDiscountRules(
      [
        rule({ id: "wrong_currency", when: { currencyCode: "eur" } }),
        rule({ id: "too_high", when: { subtotalMin: 10_001 } }),
        rule({ id: "too_many_items", when: { itemCountMin: 4 } }),
        rule({ id: "missing_product", when: { productIds: ["prod_missing"] } }),
        rule({ id: "missing_variant", when: { variantIds: ["var_missing"] } }),
      ],
      cart
    );
    assert.deepEqual(noMatch.matched, []);
    assert.deepEqual(noMatch.dropped, []);
    assert.deepEqual(noMatch.adjustments, []);
  });

  test("non-discountable lines are skipped and line discounts target matches", () => {
    const cart = cartWith([
      line({ id: "discountable", unitPrice: 5_000, quantity: 1, productId: "prod_a", variantId: "var_a" }),
      line({
        id: "excluded",
        unitPrice: 5_000,
        quantity: 1,
        productId: "prod_b",
        variantId: "var_b",
        isDiscountable: false,
      }),
    ]);

    const order = evaluateDiscountRules([rule()], cart);
    assert.equal(order.adjustments[0].amount.minorUnits, 500);

    const byProduct = evaluateDiscountRules(
      [
        rule({
          id: "line_rule",
          then: {
            type: "line_discount_percent",
            percent: 10,
            productIds: ["prod_a"],
          },
        }),
      ],
      cart
    );
    assert.deepEqual(byProduct.adjustments, [
      {
        kind: "line_discount",
        targetId: "discountable",
        amount: { currency: "usd", minorUnits: 500 },
      },
    ]);
    assert.deepEqual(byProduct.matched, ["line_rule"]);

    const byVariant = evaluateDiscountRules(
      [
        rule({
          id: "variant_rule",
          then: {
            type: "line_discount_percent",
            percent: 10,
            variantIds: ["var_b"],
          },
        }),
      ],
      cart
    );
    assert.deepEqual(byVariant.dropped, [{ ruleId: "variant_rule", reason: "no_matching_lines" }]);
    assert.deepEqual(byVariant.adjustments, []);

    const missingProduct = evaluateDiscountRules(
      [
        rule({
          id: "missing",
          then: {
            type: "line_discount_percent",
            percent: 10,
            productIds: ["prod_missing"],
          },
        }),
      ],
      cart
    );
    assert.deepEqual(missingProduct.dropped, [{ ruleId: "missing", reason: "no_matching_lines" }]);
  });

  test("a floor of one minor unit applies to tiny percentage bases", () => {
    const cart = cartWith([line({ id: "cent", unitPrice: 1, quantity: 1 })]);
    const evaluation = evaluateDiscountRules(
      [rule({ then: { type: "order_discount_percent", percent: 1 } })],
      cart
    );
    assert.equal(evaluation.adjustments[0].amount.minorUnits, 1);

    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.total, 0);
  });

  test("percent uses the base remaining after existing adjustments", () => {
    const cart = cartWith([
      line({
        id: "line_1",
        unitPrice: 5_000,
        quantity: 2,
        adjustments: [
          {
            id: "promo_1",
            code: "PROMO",
            promotionId: null,
            amount: 2_000,
            isTaxInclusive: false,
            description: null,
            providerId: "promotion",
          },
        ],
      }),
    ]);
    const evaluation = evaluateDiscountRules([rule()], cart);
    assert.equal(evaluation.adjustments[0].amount.minorUnits, 800);
    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.discountTotal, 2_800);
    assert.equal(adjusted.total, 7_200);
  });

  test("order amount applies exactly and is dropped when the base is too small", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 5_000, quantity: 2 })]);

    const exact = evaluateDiscountRules(
      [rule({ id: "exact", then: { type: "order_discount_amount", amountMinor: 10_000 } })],
      cart
    );
    assert.deepEqual(exact.matched, ["exact"]);
    assert.equal(exact.adjustments[0].amount.minorUnits, 10_000);
    assert.equal(applyCartAdjustments(cart, exact.adjustments).total, 0);

    const tooLarge = evaluateDiscountRules(
      [rule({ id: "too_large", then: { type: "order_discount_amount", amountMinor: 10_001 } })],
      cart
    );
    assert.deepEqual(tooLarge.adjustments, []);
    assert.deepEqual(tooLarge.dropped, [
      { ruleId: "too_large", reason: "amount_exceeds_remaining_base" },
    ]);
  });

  test("checkout rules block on matching rules and the first block wins", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 5_000, quantity: 2 })]);
    const evaluation = evaluateCheckoutRules(
      [
        checkoutRule({
          id: "block_1",
          then: { type: "block_checkout", reason: "First reason" },
        }),
        checkoutRule({
          id: "block_2",
          then: { type: "block_checkout", reason: "Second reason" },
        }),
        checkoutRule({
          id: "too_small",
          when: { subtotalMin: 999_999 },
          then: { type: "block_checkout", reason: "Never matches" },
        }),
      ],
      cart
    );

    assert.deepEqual(evaluation.matched, ["block_1", "block_2"]);
    assert.deepEqual(evaluation.dropped, []);
    assert.deepEqual(evaluation.block, {
      ruleId: "block_1",
      reason: "First reason",
    });
  });

  test("checkout rules skip disabled and non-matching rules", () => {
    const cart = cartWith([
      line({
        id: "line_1",
        unitPrice: 1_000,
        quantity: 1,
        productId: "prod_a",
        variantId: "var_a",
      }),
    ]);
    const evaluation = evaluateCheckoutRules(
      [
        checkoutRule({ id: "off", enabled: false }),
        checkoutRule({ id: "wrong_currency", when: { currencyCode: "eur" } }),
        checkoutRule({ id: "matching", when: { productIds: ["prod_a"] } }),
      ],
      cart
    );
    assert.deepEqual(evaluation.matched, ["matching"]);
    assert.equal(evaluation.block?.ruleId, "matching");
  });

  test("multiple discounts stack against the remaining base", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 10_000, quantity: 1 })]);
    const evaluation = evaluateDiscountRules(
      [
        rule({ id: "first", name: "First", then: { type: "order_discount_percent", percent: 10, code: "FIRST" } }),
        rule({ id: "second", then: { type: "order_discount_percent", percent: 10 } }),
        rule({ id: "fixed", then: { type: "order_discount_amount", amountMinor: 500 } }),
      ],
      cart
    );

    assert.deepEqual(evaluation.matched, ["first", "second", "fixed"]);
    assert.deepEqual(
      evaluation.adjustments.map((entry) => entry.amount.minorUnits),
      [1_000, 900, 500]
    );
    assert.equal(evaluation.adjustments[0].code, "FIRST");
    assert.equal(evaluation.adjustments[0].message, "First");

    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.discountTotal, 2_400);
    assert.equal(adjusted.total, 7_600);
    assert.ok(adjusted.items[0].total >= 0);
  });

  test("stacking two one-hundred-percent rules drops the second and stays valid", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 2_500, quantity: 1 })]);
    const evaluation = evaluateDiscountRules(
      [
        rule({ id: "all", then: { type: "order_discount_percent", percent: 100 } }),
        rule({ id: "again", then: { type: "order_discount_percent", percent: 100 } }),
      ],
      cart
    );

    assert.deepEqual(evaluation.matched, ["all"]);
    assert.deepEqual(evaluation.dropped, [
      { ruleId: "again", reason: "no_discountable_base" },
    ]);
    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.total, 0);
    assert.ok(adjusted.items.every((item) => item.total >= 0));
  });

  test("the host validator still rejects direct cumulative over-discounts", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 1_000, quantity: 1 })]);
    assert.throws(
      () =>
        applyCartAdjustments(cart, [
          {
            kind: "line_discount",
            targetId: "line_1",
            amount: { currency: "usd", minorUnits: 1_000 },
          },
          {
            kind: "line_discount",
            targetId: "line_1",
            amount: { currency: "usd", minorUnits: 1 },
          },
        ]),
      (error) =>
        error instanceof Error &&
        isInvalidDataError(error) &&
        error.message.includes("exceeds")
    );
  });

  test("disabled rules are skipped without appearing in matched or dropped", () => {
    const cart = cartWith([line({ id: "line_1", unitPrice: 1_000, quantity: 1 })]);
    const evaluation = evaluateDiscountRules(
      [rule({ id: "off", enabled: false })],
      cart
    );
    assert.deepEqual(evaluation.matched, []);
    assert.deepEqual(evaluation.dropped, []);
    assert.deepEqual(evaluation.adjustments, []);
  });

  test("adjustments are capped at one hundred", () => {
    const cart = cartWith([
      line({ id: "one", unitPrice: 1_000, quantity: 1, productId: "prod_1" }),
      line({ id: "two", unitPrice: 1_000, quantity: 1, productId: "prod_2" }),
      line({ id: "three", unitPrice: 1_000, quantity: 1, productId: "prod_3" }),
    ]);
    const rules = Array.from({ length: 40 }, (_, index) =>
      rule({
        id: `line_${index}`,
        then: { type: "line_discount_percent", percent: 1 },
      })
    );

    const evaluation = evaluateDiscountRules(rules, cart);
    assert.equal(
      evaluation.adjustments.length,
      DISCOUNT_RULES_MAX_ADJUSTMENTS - 1
    );
    assert.ok(
      evaluation.dropped.some((entry) => entry.reason === "adjustment_limit")
    );
    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.ok(adjusted.items.every((item) => item.total >= 0));
  });

  test("line discounts distribute across several matching lines", () => {
    const cart = cartWith([
      line({ id: "a", unitPrice: 1_000, quantity: 1, productId: "prod_1" }),
      line({ id: "b", unitPrice: 2_001, quantity: 1, productId: "prod_1" }),
      line({ id: "c", unitPrice: 999, quantity: 1, productId: "prod_2" }),
    ]);
    const evaluation = evaluateDiscountRules(
      [
        rule({
          id: "targeted",
          then: {
            type: "line_discount_percent",
            percent: 10,
            productIds: ["prod_1"],
          },
        }),
      ],
      cart
    );

    assert.deepEqual(
      evaluation.adjustments.map((entry) => ({
        targetId: entry.targetId,
        amount: entry.amount.minorUnits,
      })),
      [
        { targetId: "a", amount: 100 },
        { targetId: "b", amount: 200 },
      ]
    );
    const adjusted = applyCartAdjustments(cart, evaluation.adjustments);
    assert.equal(adjusted.discountTotal, 300);
    assert.equal(adjusted.total, 3_700);
  });
});
