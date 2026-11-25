import { test } from "node:test";
import assert from "node:assert/strict";

import { inChunks } from "../packages/commerce/src/common/chunks.ts";
import {
  choosePrice,
  evaluatePriceListRule,
  evaluatePriceListRules,
  evaluatePriceRule,
  evaluatePriceRules,
  parsePriceListRuleValues,
  type PriceCandidate,
  type PriceRuleEvaluationContext,
  type PriceRuleInput,
} from "../packages/commerce/src/services/pricing.ts";

function candidate(overrides: Partial<PriceCandidate> = {}): PriceCandidate {
  return {
    id: "price_base",
    amount: 1000,
    currencyCode: "usd",
    priceListId: null,
    minQuantity: null,
    maxQuantity: null,
    rulesCount: 0,
    ...overrides,
  };
}

function priceRule(
  attribute: string,
  value: string,
  operator: PriceRuleInput["operator"] = "eq"
): PriceRuleInput {
  return { attribute, value, operator };
}

test("price rules compare region, currency and customer attributes", () => {
  const context: PriceRuleEvaluationContext = {
    regionId: "reg_1",
    customerId: "cus_1",
    currencyCode: "usd",
  };

  assert.equal(
    evaluatePriceRule(priceRule("region.id", "reg_1"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "reg_2"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("customer.id", "cus_1"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("customer.id", "cus_2"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("currency_code", "USD"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("currency_code", "eur"), context),
    false
  );
});

test("operators compare numerically when both values are numeric", () => {
  const context: PriceRuleEvaluationContext = { regionId: "10" };

  assert.equal(
    evaluatePriceRule(priceRule("region.id", "9", "gt"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "9", "gte"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "10", "gte"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "10", "lte"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "10", "gt"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "10", "lt"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "11", "lt"), context),
    true
  );
  // Numerically equal even though the strings differ.
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "1.0", "eq"), {
      regionId: "01",
    }),
    true
  );
});

test("operators fall back to string comparison for non-numeric values", () => {
  const context: PriceRuleEvaluationContext = { regionId: "alpha" };

  assert.equal(
    evaluatePriceRule(priceRule("region.id", "beta", "lt"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "beta", "gt"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "alpha", "eq"), context),
    true
  );
});

test("unknown rule attributes fail closed", () => {
  const context: PriceRuleEvaluationContext = {
    regionId: "reg_1",
    customerId: "cus_1",
    customerGroupIds: ["grp_1"],
    currencyCode: "usd",
  };

  assert.equal(
    evaluatePriceRule(priceRule("customer.tier", "vip"), context),
    false
  );
  assert.equal(
    evaluatePriceRule(
      { attribute: "region.id", value: "reg_1", operator: "in" as never },
      context
    ),
    false
  );
  assert.equal(
    evaluatePriceRules(
      [
        priceRule("region.id", "reg_1"),
        priceRule("customer.tier", "vip"),
      ],
      context
    ),
    false
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "customer.tier", value: '["vip"]' },
      context
    ),
    false
  );
  assert.equal(
    evaluatePriceListRules(
      [
        { attribute: "region.id", value: '["reg_1"]' },
        { attribute: "customer.tier", value: '["vip"]' },
      ],
      context
    ),
    false
  );
});

test("missing context fails closed", () => {
  assert.equal(
    evaluatePriceRule(priceRule("region.id", "reg_1"), {
      currencyCode: "usd",
    }),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("customer.id", "cus_1"), {
      regionId: "reg_1",
    }),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("customer.groups.id", "grp_1"), {
      customerGroupIds: [],
    }),
    false
  );
  assert.equal(
    evaluatePriceRule(priceRule("currency_code", "usd"), {}),
    false
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "customer.groups.id", value: '["grp_1"]' },
      {}
    ),
    false
  );
});

test("customer group rules match any of the buyer's groups", () => {
  const context: PriceRuleEvaluationContext = {
    customerGroupIds: ["grp_1", "grp_2"],
  };

  assert.equal(
    evaluatePriceRule(priceRule("customer.groups.id", "grp_2"), context),
    true
  );
  assert.equal(
    evaluatePriceRule(priceRule("customer.groups.id", "grp_3"), context),
    false
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "customer.groups.id", value: '["grp_3","grp_2"]' },
      context
    ),
    true
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "customer.groups.id", value: '["grp_3"]' },
      context
    ),
    false
  );
});

test("price list rule values parse JSON arrays with a string fallback", () => {
  assert.deepEqual(parsePriceListRuleValues('["a","b"]'), ["a", "b"]);
  assert.deepEqual(parsePriceListRuleValues('"a"'), ["a"]);
  assert.deepEqual(parsePriceListRuleValues("a"), ["a"]);
  assert.deepEqual(parsePriceListRuleValues("3"), ["3"]);
  assert.deepEqual(parsePriceListRuleValues("[]"), []);

  const context: PriceRuleEvaluationContext = {
    regionId: "reg_1",
    currencyCode: "usd",
  };

  assert.equal(
    evaluatePriceListRule(
      { attribute: "region.id", value: '["reg_2","reg_1"]' },
      context
    ),
    true
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "region.id", value: "reg_1" },
      context
    ),
    true
  );
  assert.equal(
    evaluatePriceListRule({ attribute: "region.id", value: "[]" }, context),
    false
  );
  assert.equal(
    evaluatePriceListRule(
      { attribute: "currency_code", value: '["USD"]' },
      context
    ),
    true
  );
});

test("all rules on a price or price list are ANDed", () => {
  const context: PriceRuleEvaluationContext = {
    regionId: "reg_1",
    customerId: "cus_1",
    currencyCode: "usd",
  };

  assert.equal(
    evaluatePriceRules(
      [priceRule("region.id", "reg_1"), priceRule("currency_code", "usd")],
      context
    ),
    true
  );
  assert.equal(
    evaluatePriceRules(
      [priceRule("region.id", "reg_1"), priceRule("customer.id", "cus_2")],
      context
    ),
    false
  );
  assert.equal(
    evaluatePriceListRules(
      [
        { attribute: "region.id", value: '["reg_1"]' },
        { attribute: "currency_code", value: '["usd"]' },
      ],
      context
    ),
    true
  );
  assert.equal(
    evaluatePriceListRules(
      [
        { attribute: "region.id", value: '["reg_1"]' },
        { attribute: "customer.id", value: '["cus_2"]' },
      ],
      context
    ),
    false
  );
});

test("choosePrice prefers an active override even when it is not cheapest", () => {
  const candidates = [
    candidate({ id: "base", amount: 500 }),
    candidate({ id: "sale", amount: 400, priceListId: "pl_sale" }),
    candidate({ id: "override", amount: 700, priceListId: "pl_override" }),
  ];
  const activeLists = new Map([
    ["pl_sale", "sale"],
    ["pl_override", "override"],
  ]);

  const chosen = choosePrice(candidates, activeLists, 1);

  assert.equal(chosen?.amount, 700);
  assert.equal(chosen?.priceListId, "pl_override");
  assert.equal(chosen?.priceListType, "override");
  assert.equal(chosen?.originalAmount, 500);
});

test("rule-based sale prices participate only when their rules match", () => {
  const candidates = [
    candidate({ id: "base", amount: 1000 }),
    candidate({
      id: "sale",
      amount: 800,
      priceListId: "pl_sale",
      rulesCount: 1,
    }),
  ];
  const rulesByPrice = new Map<string, readonly PriceRuleInput[]>([
    ["sale", [priceRule("region.id", "reg_1")]],
  ]);
  const activeLists = new Map([["pl_sale", "sale"]]);

  const matching = choosePrice(candidates, activeLists, 1, rulesByPrice, {
    regionId: "reg_1",
  });
  assert.equal(matching?.amount, 800);
  assert.equal(matching?.priceListId, "pl_sale");
  assert.equal(matching?.priceListType, "sale");
  assert.equal(matching?.originalAmount, 1000);

  const nonMatching = choosePrice(candidates, activeLists, 1, rulesByPrice, {
    regionId: "reg_2",
  });
  assert.equal(nonMatching?.amount, 1000);
  assert.equal(nonMatching?.priceListId, null);
});

test("a rule-based price with no loadable rules is ineligible", () => {
  const candidates = [
    candidate({ id: "base", amount: 1000 }),
    candidate({ id: "ruled", amount: 100, rulesCount: 1 }),
  ];

  const chosen = choosePrice(
    candidates,
    new Map(),
    1,
    new Map(),
    { regionId: "reg_1" }
  );

  assert.equal(chosen?.amount, 1000);
});

test("quantity bounds still apply to rule-based prices", () => {
  const candidates = [
    candidate({ id: "base", amount: 1000 }),
    candidate({
      id: "bulk",
      amount: 600,
      rulesCount: 1,
      minQuantity: 5,
      maxQuantity: 10,
    }),
  ];
  const rulesByPrice = new Map<string, readonly PriceRuleInput[]>([
    ["bulk", [priceRule("region.id", "reg_1")]],
  ]);

  assert.equal(
    choosePrice(candidates, new Map(), 4, rulesByPrice, {
      regionId: "reg_1",
    })?.amount,
    1000
  );
  assert.equal(
    choosePrice(candidates, new Map(), 5, rulesByPrice, {
      regionId: "reg_1",
    })?.amount,
    600
  );
  assert.equal(
    choosePrice(candidates, new Map(), 11, rulesByPrice, {
      regionId: "reg_1",
    })?.amount,
    1000
  );
});

test("rule-based base prices compete with plain base prices", () => {
  const candidates = [
    candidate({ id: "base", amount: 1000 }),
    candidate({ id: "b2b", amount: 700, rulesCount: 1 }),
  ];
  const rulesByPrice = new Map<string, readonly PriceRuleInput[]>([
    ["b2b", [priceRule("customer.id", "cus_1")]],
  ]);

  const matching = choosePrice(candidates, new Map(), 1, rulesByPrice, {
    customerId: "cus_1",
  });
  assert.equal(matching?.amount, 700);
  assert.equal(matching?.priceListId, null);
  assert.equal(matching?.originalAmount, 700);

  const nonMatching = choosePrice(candidates, new Map(), 1, rulesByPrice, {});
  assert.equal(nonMatching?.amount, 1000);
  assert.equal(nonMatching?.originalAmount, 1000);
});

test("inChunks splits rule/price id lists at 80 for D1", async () => {
  const ids = Array.from({ length: 205 }, (_, index) => `id_${index}`);
  const sizes: number[] = [];

  const loaded = await inChunks(ids, async (part) => {
    sizes.push(part.length);
    return part;
  });

  assert.deepEqual(sizes, [80, 80, 45]);
  assert.equal(loaded.length, ids.length);
});
