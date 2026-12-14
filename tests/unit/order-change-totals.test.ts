import { test } from "vitest";
import assert from "node:assert/strict";

import { totalsForChangeSnapshot } from "../../packages/commerce-core/src/index.ts";
import type { TotalsSnapshot } from "../../packages/contract/src/index.ts";

/**
 * `differenceDue` is edit-only. Return/claim/exchange confirmations clone the
 * latest summary, so the helper must strip a stale edit value while keeping
 * every other total untouched.
 */

const base: TotalsSnapshot = {
  itemTotal: 5_000,
  itemSubtotal: 5_000,
  itemTaxTotal: 0,
  originalItemTotal: 5_000,
  originalItemSubtotal: 5_000,
  originalItemTaxTotal: 0,
  shippingTotal: 500,
  shippingSubtotal: 500,
  shippingTaxTotal: 0,
  originalShippingTotal: 500,
  originalShippingSubtotal: 500,
  originalShippingTaxTotal: 0,
  discountTotal: 0,
  discountTaxTotal: 0,
  giftCardTotal: 0,
  giftCardTaxTotal: 0,
  total: 5_500,
  subtotal: 5_500,
  taxTotal: 0,
};

test("non-edit change snapshots drop differenceDue", () => {
  const input: TotalsSnapshot = { ...base, differenceDue: 250 };
  const snapshot = totalsForChangeSnapshot(input);

  assert.equal("differenceDue" in snapshot, false);
  assert.deepEqual(snapshot, base);
  // The source summary row is shared; the helper must not mutate it.
  assert.equal(input.differenceDue, 250);
});

test("non-edit change snapshots keep every other total", () => {
  assert.deepEqual(totalsForChangeSnapshot(base), base);
});
