import { test } from "vitest";
import assert from "node:assert/strict";

import {
  computeAggregateTotals,
  computeAmountTotals,
  type LineTotals,
} from "../../packages/commerce/src/common/totals.ts";
import {
  mergeMetadata,
  normalizeMetadata,
} from "../../packages/commerce/src/common/metadata.ts";
import {
  fromMinor,
  toMinor,
} from "../../packages/commerce/src/common/money.ts";
import { slugify } from "../../packages/commerce/src/common/slug.ts";
import { newId, ID_PREFIX } from "../../packages/commerce/src/common/id.ts";
import {
  ERROR_STATUS,
  errorBody,
  isUniqueViolation,
} from "../../packages/commerce/src/common/errors.ts";
import { parseListParams } from "../../packages/commerce/src/common/pagination.ts";

test("money converts minor units without float drift", () => {
  assert.equal(toMinor("20.50", 2), 2050);
  assert.equal(toMinor(20.5, 2), 2050);
  assert.equal(toMinor("2050", 0), 2050);
  assert.equal(toMinor("1.2345", 3), 1235);
  assert.equal(toMinor(0.1 + 0.2, 2), 30);
  assert.equal(fromMinor(2050, 2), "20.50");

  let sum = 0;
  for (let i = 0; i < 100; i += 1) {
    sum += toMinor("0.10", 2);
  }
  assert.equal(sum, 1000);
});

test("line totals apply discounts before tax and round once", () => {
  const result = computeAmountTotals({
    unitAmount: 2050,
    quantity: 2,
    isTaxInclusive: false,
    adjustments: [{ amount: 410 }],
    taxLines: [{ rate: 8.25 }],
  });

  assert.equal(result.subtotal, 4100);
  assert.equal(result.discount_total, 410);
  assert.equal(result.tax_total, 304);
  assert.equal(result.total, 3994);

  const inclusive = computeAmountTotals({
    unitAmount: 1000,
    quantity: 1,
    isTaxInclusive: true,
    adjustments: [],
    taxLines: [{ rate: 10 }],
  });
  assert.equal(inclusive.tax_total, 91);
  assert.equal(inclusive.total, 1000);
});

test("unique violation detection ignores trigger aborts", () => {
  assert.equal(
    isUniqueViolation({
      code: "SQLITE_CONSTRAINT_TRIGGER",
      message: "D1_ERROR: payment_amount_exceeded: SQLITE_CONSTRAINT",
    }),
    false
  );
  assert.equal(
    isUniqueViolation({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      message: "UNIQUE constraint failed: refund.payment_id",
    }),
    true
  );
  assert.equal(
    isUniqueViolation({
      message: "D1_ERROR: UNIQUE constraint failed: capture.id",
    }),
    true
  );
});

test("aggregate totals sum lines without drift", () => {
  const items: LineTotals[] = Array.from({ length: 100 }, () => ({
    subtotal: 333,
    discount_total: 0,
    tax_total: 27,
    total: 360,
    original_subtotal: 333,
    original_total: 360,
    original_tax_total: 27,
  }));
  const totals = computeAggregateTotals(items, []);
  assert.equal(totals.item_total, 36_000);
  assert.equal(totals.tax_total, 2_700);
  assert.equal(totals.total, 36_000);
});

test("metadata shallow merge deletes empty strings and replaces nested", () => {
  const merged = mergeMetadata(
    { keep: 1, drop: 2, nested: { a: 1, b: 2 } },
    { drop: "", nested: { c: 3 } }
  );
  assert.deepEqual(merged, { keep: 1, nested: { c: 3 } });
  assert.equal(normalizeMetadata(undefined), null);
  assert.throws(() => normalizeMetadata(""), TypeError);
});

test("slugify keeps handles stable and ascii", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  assert.equal(slugify("Café Crème"), "cafe-creme");
  assert.equal(slugify("!!!"), "");
});

test("ids are prefix_ULID and unique", () => {
  const id = newId(ID_PREFIX.order);
  assert.match(id, /^order_[0-9A-HJKMNP-TV-Z]{26}$/);
  const ids = new Set(Array.from({ length: 200 }, () => newId("pay")));
  assert.equal(ids.size, 200);
});

test("error contract maps types to status codes", () => {
  assert.equal(ERROR_STATUS.invalid_data, 400);
  assert.equal(ERROR_STATUS.not_found, 404);
  assert.equal(ERROR_STATUS.unauthorized, 401);
  assert.equal(ERROR_STATUS.conflict, 409);
  assert.deepEqual(errorBody("conflict", "x"), {
    type: "conflict",
    message: "x",
    code: "invalid_state_error",
  });
});

test("unique violations are detected through D1 cause chains", () => {
  assert.equal(
    isUniqueViolation({
      message: "D1_ERROR",
      cause: { message: "UNIQUE constraint failed: x.y" },
    }),
    true
  );
  assert.equal(isUniqueViolation({ code: "SQLITE_CONSTRAINT_UNIQUE" }), true);
  assert.equal(isUniqueViolation(new Error("boom")), false);
});

test("list params validate limit, offset, and order", () => {
  assert.deepEqual(
    parseListParams({}, { defaultLimit: 20 }),
    { limit: 20, offset: 0 }
  );
  assert.equal(
    parseListParams({ limit: "50", offset: "10" }).limit,
    50
  );
  assert.throws(
    () =>
      parseListParams(
        { order: "bogus" },
        { allowedOrder: ["created_at"] }
      ),
    /Order field bogus is not valid/
  );
});
