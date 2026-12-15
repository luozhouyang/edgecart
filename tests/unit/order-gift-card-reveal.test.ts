import { describe, expect, test } from "vitest";

import type {
  GiftCardDTO,
  GiftCardRevealedDTO,
  OrderGiftCardsResponse,
  StorefrontOrderGetOptions,
} from "@edgecart/contract";

import {
  beginGiftCardReveal,
  giftCardRevealFor,
  hideGiftCardReveal,
  listOrderGiftCards,
  revealOrderGiftCardCode,
  storeGiftCardReveal,
  type OrderGiftCardApi,
  type OrderGiftCardRevealState,
} from "../../apps/edgecart/src/lib/storefront/order-gift-cards.ts";

function giftCard(overrides: Partial<GiftCardDTO> = {}): GiftCardDTO {
  return {
    id: "gfc_test",
    codeLast4: "9F3K",
    currencyCode: "usd",
    initialAmount: 2_500,
    balance: 2_500,
    status: "active",
    expiresAt: null,
    customerId: null,
    orderId: "ord_test",
    revealAvailable: true,
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

interface GiftCardCall {
  orderId: string;
  options?: StorefrontOrderGetOptions;
}

interface RevealCall {
  orderId: string;
  giftCardId: string;
  options?: StorefrontOrderGetOptions;
}

function createFakeApi(
  options: {
    cards?: GiftCardDTO[];
    revealed?: GiftCardRevealedDTO;
    revealError?: unknown;
  } = {}
) {
  const calls: { giftCards: GiftCardCall[]; revealGiftCard: RevealCall[] } = {
    giftCards: [],
    revealGiftCard: [],
  };
  const api: OrderGiftCardApi = {
    orders: {
      async giftCards(id, requestOptions): Promise<OrderGiftCardsResponse> {
        calls.giftCards.push({ orderId: id, options: requestOptions });
        return { giftCards: options.cards ?? [] };
      },
      async revealGiftCard(
        id,
        giftCardId,
        requestOptions
      ): Promise<GiftCardRevealedDTO> {
        calls.revealGiftCard.push({
          orderId: id,
          giftCardId,
          options: requestOptions,
        });
        if (options.revealError !== undefined) {
          throw options.revealError;
        }
        if (!options.revealed) {
          throw new Error("missing revealed fixture");
        }
        return options.revealed;
      },
    },
  };
  return { api, calls };
}

describe("order page purchased gift cards", () => {
  test("listing never calls reveal and forwards guest auth options", async () => {
    const cards = [
      giftCard({ id: "gfc_a" }),
      giftCard({
        id: "gfc_b",
        codeLast4: "7Q2M",
        revealAvailable: false,
      }),
    ];
    const { api, calls } = createFakeApi({ cards });

    const listed = await listOrderGiftCards(api, "ord_test", {
      guestToken: "guest-token",
    });

    expect(listed).toEqual(cards);
    expect(listed.every((card) => !("code" in card))).toBe(true);
    expect(calls.giftCards).toEqual([
      { orderId: "ord_test", options: { guestToken: "guest-token" } },
    ]);
    expect(calls.revealGiftCard).toEqual([]);
  });

  test("explicit reveal calls only the selected card and returns its code", async () => {
    const revealedCard = giftCard({ id: "gfc_b", codeLast4: "7Q2M" });
    const { api, calls } = createFakeApi({
      revealed: {
        giftCard: revealedCard,
        code: "AAAA-BBBB-CCCC-7Q2M",
      },
    });

    const result = await revealOrderGiftCardCode(
      api,
      "ord_test",
      "gfc_b",
      { guestToken: "guest-token" }
    );

    expect(result).toEqual({
      status: "revealed",
      code: "AAAA-BBBB-CCCC-7Q2M",
      error: null,
    });
    expect(calls.revealGiftCard).toEqual([
      {
        orderId: "ord_test",
        giftCardId: "gfc_b",
        options: { guestToken: "guest-token" },
      },
    ]);
    expect(calls.giftCards).toEqual([]);
  });

  test("owner reveals can omit the guest token", async () => {
    const { api, calls } = createFakeApi({
      revealed: {
        giftCard: giftCard({ id: "gfc_a" }),
        code: "AAAA-BBBB-CCCC-9F3K",
      },
    });

    await revealOrderGiftCardCode(api, "ord_test", "gfc_a");

    expect(calls.revealGiftCard).toEqual([
      { orderId: "ord_test", giftCardId: "gfc_a", options: undefined },
    ]);
  });

  test("reveal failures become buyer-facing per-card errors", async () => {
    const encryptedOnly = createFakeApi({
      revealError: { code: "gift_card_reveal_unavailable", status: 400 },
    });
    const unavailable = await revealOrderGiftCardCode(
      encryptedOnly.api,
      "ord_test",
      "gfc_a"
    );
    expect(unavailable).toMatchObject({ status: "error", code: null });
    expect(unavailable.status === "error" && unavailable.error).toMatch(
      /code encryption/
    );

    const missing = createFakeApi({
      revealError: { status: 404, message: "Gift card not found" },
    });
    const gone = await revealOrderGiftCardCode(missing.api, "ord_test", "gfc_a");
    expect(gone.status === "error" && gone.error).toMatch(
      /no longer available/i
    );
  });

  test("per-card reveal state updates stay independent", () => {
    const initial: OrderGiftCardRevealState = {};
    expect(giftCardRevealFor(initial, "gfc_a")).toEqual({
      status: "hidden",
      code: null,
      error: null,
    });

    const loadingBoth = beginGiftCardReveal(
      beginGiftCardReveal(initial, "gfc_a"),
      "gfc_b"
    );
    expect(giftCardRevealFor(loadingBoth, "gfc_a").status).toBe("loading");
    expect(giftCardRevealFor(loadingBoth, "gfc_b").status).toBe("loading");
    expect(initial).toEqual({});

    const revealedFirst = storeGiftCardReveal(loadingBoth, "gfc_a", {
      status: "revealed",
      code: "AAAA-BBBB-CCCC-1111",
      error: null,
    });
    expect(giftCardRevealFor(revealedFirst, "gfc_a")).toEqual({
      status: "revealed",
      code: "AAAA-BBBB-CCCC-1111",
      error: null,
    });
    expect(giftCardRevealFor(revealedFirst, "gfc_b").status).toBe("loading");

    const failedSecond = storeGiftCardReveal(revealedFirst, "gfc_b", {
      status: "error",
      code: null,
      error: "The full code is no longer available for this order.",
    });
    expect(giftCardRevealFor(failedSecond, "gfc_b")).toEqual({
      status: "error",
      code: null,
      error: "The full code is no longer available for this order.",
    });
    expect(giftCardRevealFor(failedSecond, "gfc_a").status).toBe("revealed");

    const hiddenFirst = hideGiftCardReveal(failedSecond, "gfc_a");
    expect(giftCardRevealFor(hiddenFirst, "gfc_a").status).toBe("hidden");
    expect(giftCardRevealFor(hiddenFirst, "gfc_b").status).toBe("error");
    expect(hideGiftCardReveal(hiddenFirst, "missing")).toBe(hiddenFirst);
  });
});
