import { test } from "vitest";
import assert from "node:assert/strict";

import { computeAmountTotals } from "../../packages/commerce-core/src/index.ts";
import type { CommerceDatabase } from "../../packages/commerce-core/src/index.ts";
import { calculateCartTaxLinesForStore } from "../../packages/commerce-sales/src/index.ts";

test("original totals are computed before discounts", () => {
  const result = computeAmountTotals({
    unitAmount: 1000,
    quantity: 1,
    isTaxInclusive: false,
    adjustments: [{ amount: 100, isTaxInclusive: false }],
    taxLines: [{ rate: 10 }],
  });

  assert.equal(result.subtotal, 1000);
  assert.equal(result.discountTotal, 100);
  assert.equal(result.taxTotal, 90);
  assert.equal(result.total, 990);
  assert.equal(result.originalSubtotal, 1000);
  assert.equal(result.originalTaxTotal, 100);
  assert.equal(result.originalTotal, 1100);
});

test("tax-inclusive adjustments are normalized to the line tax basis", () => {
  // A gross 110 discount at 10% is 100 net + 10 tax, on a net-priced line.
  const exclusiveLine = computeAmountTotals({
    unitAmount: 1000,
    quantity: 1,
    isTaxInclusive: false,
    adjustments: [{ amount: 110, isTaxInclusive: true }],
    taxLines: [{ rate: 10 }],
  });
  assert.equal(exclusiveLine.discountTotal, 110);
  assert.equal(exclusiveLine.taxTotal, 90);
  assert.equal(exclusiveLine.total, 990);
  assert.equal(exclusiveLine.originalTaxTotal, 100);
  assert.equal(exclusiveLine.originalTotal, 1100);

  // A gross subtotal and gross adjustment stay on a gross basis.
  const inclusiveLine = computeAmountTotals({
    unitAmount: 1100,
    quantity: 1,
    isTaxInclusive: true,
    adjustments: [{ amount: 110, isTaxInclusive: true }],
    taxLines: [{ rate: 10 }],
  });
  assert.equal(inclusiveLine.subtotal, 1100);
  assert.equal(inclusiveLine.discountTotal, 110);
  assert.equal(inclusiveLine.taxTotal, 90);
  assert.equal(inclusiveLine.total, 990);
  assert.equal(inclusiveLine.originalTaxTotal, 100);
  assert.equal(inclusiveLine.originalTotal, 1100);

  // A net adjustment on a gross line also removes the tax on the discount.
  const mixedBasis = computeAmountTotals({
    unitAmount: 1100,
    quantity: 1,
    isTaxInclusive: true,
    adjustments: [{ amount: 100, isTaxInclusive: false }],
    taxLines: [{ rate: 10 }],
  });
  assert.equal(mixedBasis.taxTotal, 90);
  assert.equal(mixedBasis.total, 990);
});

test("automatic_taxes=false does not apply region rates", async () => {
  const db = {} as CommerceDatabase;

  const lines = await calculateCartTaxLinesForStore(
    db,
    "store_1",
    { countryCode: "US", provinceCode: "CA" },
    [
      {
        id: "item_1",
        productId: "prod_1",
        productTypeId: null,
        variantId: "var_1",
      },
    ],
    [],
    { automaticTaxes: false }
  );

  assert.equal(lines.items.size, 0);
  assert.equal(lines.shippingMethods.size, 0);
});
