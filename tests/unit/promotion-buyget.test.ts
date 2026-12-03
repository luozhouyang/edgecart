import { test } from "vitest";
import assert from "node:assert/strict";

import { CommerceError } from "../../packages/commerce-core/src/index.ts";
import {
  compareCartPromotions,
  computeBuyGetDiscounts,
  computeDiscounts,
  validateBuyGetApplicationMethod,
  type BuyGetApplicationMethodInput,
  type BuyGetLineInput,
} from "../../packages/commerce-sales/src/index.ts";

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

function isInvalidDataError(error: Error): boolean {
  return error instanceof CommerceError && error.type === "invalid_data";
}

test("buyget buy 2 get 1 discounts one unit per complete application", () => {
  const method = {
    type: "percentage",
    value: 100,
    buyRulesMinQuantity: 2,
    applyToQuantity: 1,
  };

  // 2 buy + 1 target units are consumed per application.
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 2)])),
    0
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 3)])),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 4)])),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 5)])),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 6)])),
    2000
  );
});

test("buyget buy 1 get 1 discounts every second unit", () => {
  const method = {
    type: "percentage",
    value: 100,
    buyRulesMinQuantity: 1,
    applyToQuantity: 1,
  };

  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 5)])),
    2000
  );
  assert.equal(
    total(computeBuyGetDiscounts(method, [line("item_1", 1000, 10)])),
    5000
  );
});

test("buyget reserves the most expensive units for the buy side", () => {
  // The two 2000 units are the paid buy units, so the target unit is a 500
  // unit rather than a 2000 unit.
  const discounts = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 2,
      applyToQuantity: 1,
    },
    [line("item_expensive", 2000, 2), line("item_cheap", 500, 2)]
  );

  assert.deepEqual(discounts, [{ id: "item_cheap", amount: 500 }]);
});

test("buyget applies target_selection_strategy after the buy reservation", () => {
  const lines = [
    line("item_expensive", 2000, 2),
    line("item_cheap", 500, 2),
  ];

  const mostExpensive = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
      targetSelectionStrategy: "most_expensive_first",
    },
    lines
  );
  // One expensive unit is the buy unit; the second expensive unit and a cheap
  // unit are the targets, so the expensive unit is still discounted.
  assert.deepEqual(mostExpensive, [
    { id: "item_expensive", amount: 2000 },
    { id: "item_cheap", amount: 500 },
  ]);

  const cheapest = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
      targetSelectionStrategy: "cheapest_first",
    },
    lines
  );
  // The two expensive units are paid buy units and both cheap units are
  // discounted.
  assert.deepEqual(cheapest, [{ id: "item_cheap", amount: 1000 }]);

  // Unset strategy follows Medusa's most_expensive_first default.
  const defaulted = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
    },
    lines
  );
  assert.deepEqual(defaulted, mostExpensive);
});

test("buyget tie-breaks by input line order for deterministic selection", () => {
  // Equal unit prices keep input order, so item_b is the buy unit and item_a
  // is the target.
  const expensiveTies = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
    },
    [
      line("item_b", 1000, 1),
      line("item_a", 1000, 1),
      line("item_c", 500, 2),
    ]
  );
  assert.deepEqual(expensiveTies, [
    { id: "item_a", amount: 1000 },
    { id: "item_c", amount: 500 },
  ]);

  const cheapTies = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
      targetSelectionStrategy: "cheapest_first",
    },
    [
      line("item_y", 500, 1),
      line("item_x", 500, 1),
      line("item_z", 900, 2),
    ]
  );
  assert.deepEqual(cheapTies, [
    { id: "item_y", amount: 500 },
    { id: "item_x", amount: 500 },
  ]);
});

test("buyget interleaves same-price buy and target units by application", () => {
  // Every unit has the same price, so applications alternate in input order:
  // app 1 reserves item_a and discounts item_b, app 2 reserves item_c and
  // discounts item_d.
  const lines = [
    line("item_a", 1000, 1),
    line("item_b", 1000, 1),
    line("item_c", 1000, 1),
    line("item_d", 1000, 1),
  ];

  assert.deepEqual(
    computeBuyGetDiscounts(
      {
        type: "percentage",
        value: 100,
        buyRulesMinQuantity: 1,
        applyToQuantity: 1,
        targetSelectionStrategy: "cheapest_first",
      },
      lines
    ),
    [
      { id: "item_b", amount: 1000 },
      { id: "item_d", amount: 1000 },
    ]
  );

  assert.deepEqual(
    computeBuyGetDiscounts(
      {
        type: "percentage",
        value: 100,
        buyRulesMinQuantity: 1,
        applyToQuantity: 1,
      },
      lines
    ),
    [
      { id: "item_b", amount: 1000 },
      { id: "item_d", amount: 1000 },
    ]
  );

  // The first unit is reserved as a buy unit even though its line has very
  // little discountable amount left, so both target units land on item_b.
  assert.deepEqual(
    computeBuyGetDiscounts(
      {
        type: "percentage",
        value: 100,
        buyRulesMinQuantity: 1,
        applyToQuantity: 1,
        targetSelectionStrategy: "cheapest_first",
      },
      [
        line("item_a", 1000, 1, { remaining: 500 }),
        line("item_b", 1000, 3),
      ]
    ),
    [{ id: "item_b", amount: 2000 }]
  );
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

  // Multiple target units are each discounted by the per-unit amount.
  const multipleTargets = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 50,
      buyRulesMinQuantity: 1,
      applyToQuantity: 2,
    },
    [line("item_1", 1000, 3)]
  );
  assert.deepEqual(multipleTargets, [{ id: "item_1", amount: 1000 }]);
});

test("buyget max_quantity caps discounted target units across applications", () => {
  const method = {
    type: "percentage" as const,
    value: 100,
    buyRulesMinQuantity: 2,
    applyToQuantity: 1,
  };
  const lines = [line("item_1", 1000, 6)];

  // 6 units form two complete applications: 2 target units.
  assert.equal(total(computeBuyGetDiscounts(method, lines)), 2000);
  assert.equal(
    total(computeBuyGetDiscounts({ ...method, maxQuantity: 2 }, lines)),
    2000
  );
  assert.equal(
    total(computeBuyGetDiscounts({ ...method, maxQuantity: 1 }, lines)),
    1000
  );
  assert.equal(
    total(computeBuyGetDiscounts({ ...method, maxQuantity: null }, lines)),
    2000
  );

  // The cap applies to complete applications: 3 target units only fund one
  // buy-1-get-2 application, not one and a half.
  const twoTargets = {
    type: "percentage" as const,
    value: 100,
    buyRulesMinQuantity: 1,
    applyToQuantity: 2,
  };
  const tenUnits = [line("item_1", 1000, 10)];
  assert.equal(total(computeBuyGetDiscounts(twoTargets, tenUnits)), 6000);
  assert.equal(
    total(
      computeBuyGetDiscounts({ ...twoTargets, maxQuantity: 3 }, tenUnits)
    ),
    2000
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
  assert.deepEqual(
    computeBuyGetDiscounts(method, [line("item_1", 1000, 2)]),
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

  // Only the discountable line counts toward the buy and target quantities.
  assert.deepEqual(
    computeBuyGetDiscounts(method, [
      line("item_1", 1000, 3, { isDiscountable: false }),
      line("item_2", 1000, 4),
    ]),
    [{ id: "item_2", amount: 1000 }]
  );

  // A line with no remaining discountable amount cannot qualify at all.
  assert.deepEqual(
    computeBuyGetDiscounts(method, [
      line("item_1", 1000, 4, { remaining: 0 }),
      line("item_2", 500, 4),
    ]),
    [{ id: "item_2", amount: 500 }]
  );

  assert.deepEqual(
    computeBuyGetDiscounts(method, [line("item_1", 0, 4)]),
    []
  );
  assert.deepEqual(
    computeBuyGetDiscounts(method, [line("item_1", 1000, 0)]),
    []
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
    [line("item_1", 1000, 3, { remaining: 600 })]
  );

  assert.deepEqual(discounts, [{ id: "item_1", amount: 600 }]);
});

test("buyget reallocates target slots from exhausted lines", () => {
  // item_exhausted can only cover one and a half of its three target slots.
  // The remaining slot moves to item_next instead of being dropped.
  const discounts = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 3,
    },
    [
      line("item_exhausted", 1000, 4, { remaining: 1500 }),
      line("item_next", 500, 2),
    ]
  );

  assert.deepEqual(discounts, [
    { id: "item_exhausted", amount: 1500 },
    { id: "item_next", amount: 500 },
  ]);
});

test("buyget handles large line quantities without per-unit work", () => {
  const quantity = 5_000_000;
  const discounts = computeBuyGetDiscounts(
    {
      type: "percentage",
      value: 100,
      buyRulesMinQuantity: 1,
      applyToQuantity: 1,
    },
    [
      {
        id: "item_bulk",
        unitPrice: 1000,
        quantity,
        remaining: 1000 * quantity,
      },
    ]
  );

  assert.deepEqual(discounts, [
    { id: "item_bulk", amount: 500 * quantity },
  ]);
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

  const invalid: BuyGetApplicationMethodInput[] = [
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
      () => validateBuyGetApplicationMethod(config),
      (error) => error instanceof Error && isInvalidDataError(error),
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
    (error) => error instanceof Error && isInvalidDataError(error)
  );
});

test("cart promotions apply buyget before standard promotions", () => {
  const buygetManual = {
    id: "promo_buyget_manual",
    type: "buyget" as const,
    createdAt: new Date(300),
  };
  const buygetAutoOld = {
    id: "promo_buyget_auto_old",
    type: "buyget" as const,
    createdAt: new Date(100),
  };
  const buygetAutoNew = {
    id: "promo_buyget_auto_new",
    type: "buyget" as const,
    createdAt: new Date(200),
  };
  const standardManual = {
    id: "promo_standard_manual",
    type: "standard" as const,
    createdAt: new Date(0),
  };
  const standardAuto = {
    id: "promo_standard_auto",
    type: "standard" as const,
    createdAt: new Date(50),
  };

  // The standard promotion was linked first, but buyget is the primary sort
  // key. Inside each type group manual links precede automatic promotions.
  const linkOrder = new Map([
    ["promo_standard_manual", 0],
    ["promo_buyget_manual", 1],
  ]);

  const ordered = [
    standardAuto,
    standardManual,
    buygetAutoNew,
    buygetManual,
    buygetAutoOld,
  ].sort((a, b) => compareCartPromotions(a, b, linkOrder));

  assert.deepEqual(
    ordered.map((promotion) => promotion.id),
    [
      "promo_buyget_manual",
      "promo_buyget_auto_old",
      "promo_buyget_auto_new",
      "promo_standard_manual",
      "promo_standard_auto",
    ]
  );

  // Manual promotions of the same type keep link order.
  const manualLinkOrder = new Map([
    ["promo_b", 0],
    ["promo_a", 1],
  ]);
  const manualStandardA = {
    id: "promo_a",
    type: "standard" as const,
    createdAt: new Date(0),
  };
  const manualStandardB = {
    id: "promo_b",
    type: "standard" as const,
    createdAt: new Date(100),
  };
  const reordered = [manualStandardA, manualStandardB].sort((a, b) =>
    compareCartPromotions(a, b, manualLinkOrder)
  );
  assert.deepEqual(
    reordered.map((promotion) => promotion.id),
    ["promo_b", "promo_a"]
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
