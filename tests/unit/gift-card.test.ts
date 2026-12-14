import { expect, test } from "vitest";

import { normalizeGiftCardCode } from "../../packages/commerce/src/index.ts";
import {
  giftCardAmountDue,
  giftCardErrorMessage,
  giftCardLast4Label,
  giftCardRevealErrorMessage,
  isGiftCardRecoverableError,
} from "../../apps/edgecart/src/lib/storefront/gift-card.ts";

test("normalizes codes for lookup", () => {
  expect(normalizeGiftCardCode(" abcd-efgh ")).toBe("ABCDEFGH");
  expect(normalizeGiftCardCode("abcd efgh")).toBe("ABCDEFGH");
  expect(normalizeGiftCardCode("ABCD-EFGH-")).toBe("ABCDEFGH");
});

test("computes the amount still due after gift cards", () => {
  expect(giftCardAmountDue(10_000, 0)).toBe(10_000);
  expect(giftCardAmountDue(10_000, 3_000)).toBe(7_000);
  expect(giftCardAmountDue(10_000, 10_000)).toBe(0);
  // A stale total below the tenders must never render a negative amount.
  expect(giftCardAmountDue(10_000, 12_000)).toBe(0);
});

test("labels a card without exposing the full code", () => {
  expect(giftCardLast4Label("9F3K")).toBe("Gift card ending in 9F3K");
});

test("maps stable API error codes to buyer-facing copy", () => {
  expect(
    giftCardErrorMessage({ code: "rate_limit_exceeded", status: 429 })
  ).toMatch(/Too many gift card attempts/);
  expect(
    giftCardErrorMessage({ code: "active_payment_session", status: 409 })
  ).toMatch(/card payment is already in progress/);
  expect(
    giftCardErrorMessage({ code: "payment_already_authorized", status: 409 })
  ).toMatch(/already has an authorized payment/);
  expect(
    giftCardErrorMessage({ code: "gift_card_conflict", status: 409 })
  ).toMatch(/conflicts with the current cart/);
  expect(
    giftCardErrorMessage({
      status: 400,
      message: "Gift card currency mismatch",
    })
  ).toMatch(/different currency/);
  expect(
    giftCardErrorMessage({
      status: 400,
      message: "Nothing left to apply",
    })
  ).toMatch(/fully covered/);
  expect(giftCardErrorMessage({ status: 404 })).toMatch(
    /wasn't found/
  );
  expect(
    giftCardErrorMessage({ code: "gift_card_reveal_unavailable" })
  ).toMatch(/code encryption/);
  expect(giftCardErrorMessage({ status: 500 })).toBeNull();
  expect(giftCardErrorMessage("not an error")).toBeNull();
});

test("identifies recoverable session conflicts", () => {
  expect(
    isGiftCardRecoverableError({ code: "active_payment_session" })
  ).toBe(true);
  expect(
    isGiftCardRecoverableError({ code: "payment_already_authorized" })
  ).toBe(true);
  expect(isGiftCardRecoverableError({ code: "gift_card_conflict" })).toBe(
    false
  );
  expect(isGiftCardRecoverableError("nope")).toBe(false);
});

test("reveal copy never asks the buyer to re-enter a redemption code", () => {
  const missing = giftCardRevealErrorMessage({
    status: 404,
    message: "Order not found",
  });
  expect(missing).not.toMatch(/check the code/i);
  expect(missing).toMatch(/no longer available/i);
  expect(
    giftCardRevealErrorMessage({ code: "gift_card_reveal_unavailable" })
  ).toMatch(/code encryption/);
});
