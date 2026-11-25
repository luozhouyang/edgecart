import { test } from "node:test";
import assert from "node:assert/strict";

import { CommerceError } from "../packages/commerce/src/common/errors.ts";
import {
  computeBuyGetDiscounts,
  computeDiscounts,
  validateBuyGetApplicationMethod,
  type BuyGetLineInput,
} from "../packages/commerce/src/services/promotion.ts";

function line(
  id: string,
  unitPrice: number,
  quantity: number,
  overrides: Partial<BuyGetLineInput> = {}
): BuyGetLineInput {
  return {
    id,
    unitPrice,
    quantity,
    remaining: unitPrice * quantity,
    ...overrides,
  };
}

function total(discounts: { amount: number }[]): number {
  return discounts.reduce((sum, discount) => sum + discount.amount, 0);
}

function isInvalidData(error: unknown): boolean {
  return error instanceof CommerceError && error.type === "invalid_data";
}

test("buyget buy 2 get 1 discounts one unit per complete group", () => {
  const method = {
    type: "percentage",
    value: 100,
    buyRulesMinQuantity: 2,
    applyToQuantity: 1,
  };

  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 2)])),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 3)])),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 4)])),
    2000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 5)])),
    2000
  );
});

test("buyget selects units by target_selection_strategy across lines", () => {
  const lines = [
    line("item_expensive", 2000, 2),
    line("item_cheap", 500, 2),
  ];

  const cheapest = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
      targetSelectionStrategy: "cheapest_first",
    },
    lines
  );
  assert.deepEqual(cheapest, [{ id: "item_cheap", amount: 1000 }]);

  const mostExpensive = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
      targetSelectionStrategy: "most_expensive_first",
    },
    lines
  );
  assert.deepEqual(mostExpensive, [
    { id: "item_expensive", amount: 4000 },
  ]);

  // Unset strategy follows Medusa's most_expensive_first default.
  const defaulted = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    lines
  );
  assert.deepEqual(defaulted, [{ id: "item_expensive", amount: 4000 }]);
});

test("buyget tie-breaks by line id for deterministic selection", () => {
  const lines = [
    line("item_b", 500, 1),
    line("item_a", 500, 1),
    line("item_c", 900, 1),
  ];

  const cheapest = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
      targetSelectionStrategy: "cheapest_first",
    },
    lines
  );
  assert.deepEqual(cheapest, [{ id: "item_a", amount: 500 }]);

  const mostExpensive = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 3,
      applyToQuantity: 2,
      targetSelectionStrategy: "most_expensive_first",
    },
    lines
  );
  assert.deepEqual(mostExpensive, [
    { id: "item_c", amount: 900 },
    { id: "item_a", amount: 500 },
  ]);
});

test("buyget fixed and percentage discounts use per-unit prices", () => {
  const percentage = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 50,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    [line("item_1", 1000, 3)]
  );
  assert.deepEqual(percentage, [{ id: "item_1", amount: 500 }]);

  const fixed = computeBuyGetDiscounts(
    {
      type: "fixed",
      value: 300,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    [line("item_1", 1000, 3)]
  );
  assert.deepEqual(fixed, [{ id: "item_1", amount: 300 }]);

  // Fixed discounts never exceed the unit price.
  const capped = computeBuyGetDiscounts(
    {
      type: "fixed",
      value: 300,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    [line("item_1", 200, 3)]
  );
  assert.deepEqual(capped, [{ id: "item_1", amount: 200 }]);
});

test("buyget max_quantity caps the total discounted units", () => {
  const lines = [line("item_1", 1000, 6)];

  assert.equal(
    total(
      computeBuyGetDiscounts(
        {
          type: "percentage",
          value: 100,
          buyRulesMinQuantity: 2,
          applyToQuantity: 1,
        },
        lines
      )
    ),
    3000
  );
  assert.equal(
    total(
      computeBuyGetDiscounts(
        {
          type: "percentage",
          value: 100,
          buyRulesMinQuantity: 2,
          applyToQuantity: 1,
          maxQuantity: 2,
        },
        lines
      )
    ),
    2000
  );
  assert.equal(
    total(
      computeBuyGetDiscounts(
        {
          type: "percentage",
          value: 100,
          buyRulesMinQuantity: 2,
          applyToQuantity: 1,
          maxQuantity: 1,
        },
        lines
      )
    ),
    1000
  );
});

test("buyget with insufficient quantity produces no discount", () => {
  const method = {
    type: "percentage",
    value: 100,
    buyRulesMinQuantity: 2,
    applyToQuantity: 1,
  };

  assert.deepEqual(
    computeBuyGetDiscounts(method, [line("item_1", 1000, 1)]),
    []
  );
  assert.deepEqual(computeBuyGetDiscounts(method, []), []);
});

test("buyget ignores non-discountable, exhausted and non-positive lines", () => {
  const method = {
    type: "percentage",
    value: 100,
    buyRulesMinQuantity: 3,
    applyToQuantity: 1,
  };

  assert.deepEqual(
    computeBuyGetDiscounts(method, [
      line("item_1", 1000, 4, { isDiscountable: false }),
    ]),
    []
  );

  // Only the discountable line counts toward the buy threshold.
  assert.deepEqual(
    computeBuyGetDiscounts(method, [
      line("item_1", 1000, 3, { isDiscountable: false }),
      line("item_2", 1000, 3),
    ]),
    [{ id: "item_2", amount: 1000 }]
  );

  // A line with no remaining discountable amount cannot qualify.
  assert.deepEqual(
    computeBuyGetDiscounts(method, [
      line("item_1", 1000, 3, { remaining: 0 }),
      line("item_2", 500, 3),
    ]),
    [{ id: "item_2", amount: 500 }]
  );
});

test("buyget never exceeds a line's remaining discountable amount", () => {
  const discounts = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    [line("item_1", 1000, 2, { remaining: 600 })]
  );

  assert.deepEqual(discounts, [{ id: "item_1", amount: 600 }]);
});

test("buyget validation rejects invalid configurations", () => {
  const valid = {
    type: "percentage",
    targetType: "items",
    value: 100,
    buyRulesMinQuantity: 2,
    applyToQuantity: 1,
  };

  assert.doesNotThrow(() => validateBuyGetApplicationMethod(valid));
  assert.doesNotThrow(() =>
    validateBuyGetApplicationMethod({
      ...valid,
      targetSelectionStrategy: "cheapest_first",
    })
  );
  assert.doesNotThrow(() =>
    validateBuyGetApplicationMethod({
      ...valid,
      targetSelectionStrategy: "most_expensive_first",
    })
  );

  const invalid: Record<string, unknown>[] = [
    { ...valid, targetType: "order" },
    { ...valid, targetType: "shipping_methods" },
    { ...valid, buyRulesMinQuantity: undefined },
    { ...valid, buyRulesMinQuantity: 0 },
    { ...valid, buyRulesMinQuantity: 1.5 },
    { ...valid, applyToQuantity: undefined },
    { ...valid, applyToQuantity: 0 },
    { ...valid, applyToQuantity: 2.5 },
    { ...valid, targetSelectionStrategy: "cheapest" },
    { ...valid, targetSelectionStrategy: "most_expensive" },
    { ...valid, type: "bogus" },
    { ...valid, value: 101 },
    { ...valid, value: -1 },
    { ...valid, type: "fixed", value: 0 },
    { ...valid, type: "fixed", value: 1.5 },
    { ...valid, maxQuantity: 0 },
    { ...valid, maxQuantity: 1.5 },
    { ...valid, maxQuantity: 0.5 },
  ];

  for (const config of invalid) {
    assert.throws(
      () =>
        validateBuyGetApplicationMethod(
          config as Parameters<typeof validateBuyGetApplicationMethod>[0]
        ),
      isInvalidData,
      JSON.stringify(config)
    );
  }

  assert.throws(
    () =>
      validateBuyGetApplicationMethod({
        ...valid,
        applyToQuantity: 2,
        maxQuantity: 1,
      }),
    isInvalidData
  );
});

test("standard promotion discount math is unchanged", () => {
  assert.deepEqual(
    computeDiscounts(
      { type: "percentage", value: 10, allocation: "each" },
      [
        { id: "item_a", base: 1000 },
        { id: "item_b", base: 500 },
      ]
    ),
    [
      { id: "item_a", amount: 100 },
      { id: "item_b", amount: 50 },
    ]
  );

  assert.deepEqual(
    computeDiscounts(
      { type: "fixed", value: 300, allocation: "each" },
      [
        { id: "item_a", base: 1000 },
        { id: "item_b", base: 200 },
      ]
    ),
    [
      { id: "item_a", amount: 300 },
      { id: "item_b", amount: 200 },
    ]
  );

  assert.deepEqual(
    computeDiscounts(
      { type: "fixed", value: 500, allocation: "across" },
      [
        { id: "item_a", base: 1000 },
        { id: "item_b", base: 1000 },
      ]
    ),
    [
      { id: "item_a", amount: 250 },
      { id: "item_b", amount: 250 },
    ]
  );

  assert.deepEqual(
    computeDiscounts(
      { type: "fixed", value: 500, allocation: "once" },
      [
        { id: "item_a", base: 1000 },
        { id: "item_b", base: 1000 },
      ]
    ),
    [{ id: "item_a", amount: 500 }]
  );
});
