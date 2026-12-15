/**
 * Pure state and request helpers for the order page's purchased gift cards.
 *
 * Listing an order's cards returns metadata only. Codes are fetched solely by
 * {@link revealOrderGiftCardCode}, which the page calls from an explicit
 * per-card button so page loads and hydration never reveal codes or write
 * reveal audit rows.
 */

import type {
  GiftCardDTO,
  GiftCardRevealedDTO,
  OrderGiftCardsResponse,
  StorefrontOrderGetOptions,
} from "@edgecart/contract";

import { giftCardRevealErrorMessage } from "./gift-card";

/** The subset of the storefront API needed by the order page gift cards. */
export interface OrderGiftCardApi {
  orders: {
    giftCards(
      id: string,
      options?: StorefrontOrderGetOptions
    ): Promise<OrderGiftCardsResponse>;
    revealGiftCard(
      id: string,
      giftCardId: string,
      options?: StorefrontOrderGetOptions
    ): Promise<GiftCardRevealedDTO>;
  };
}

export type OrderGiftCardReveal =
  | { status: "hidden"; code: null; error: null }
  | { status: "loading"; code: null; error: null }
  | { status: "revealed"; code: string; error: null }
  | { status: "error"; code: null; error: string };

/** Per-card reveal state keyed by gift-card id. */
export type OrderGiftCardRevealState = Readonly<
  Record<string, OrderGiftCardReveal>
>;

const HIDDEN_REVEAL: OrderGiftCardReveal = Object.freeze({
  status: "hidden",
  code: null,
  error: null,
});

export function giftCardRevealFor(
  states: OrderGiftCardRevealState,
  cardId: string
): OrderGiftCardReveal {
  return states[cardId] ?? HIDDEN_REVEAL;
}

export function beginGiftCardReveal(
  states: OrderGiftCardRevealState,
  cardId: string
): OrderGiftCardRevealState {
  return {
    ...states,
    [cardId]: { status: "loading", code: null, error: null },
  };
}

export function storeGiftCardReveal(
  states: OrderGiftCardRevealState,
  cardId: string,
  reveal: OrderGiftCardReveal
): OrderGiftCardRevealState {
  return { ...states, [cardId]: reveal };
}

export function hideGiftCardReveal(
  states: OrderGiftCardRevealState,
  cardId: string
): OrderGiftCardRevealState {
  if (!(cardId in states)) {
    return states;
  }
  const next = { ...states };
  delete next[cardId];
  return next;
}

/**
 * Fetches only the purchased cards' metadata. It deliberately has no access
 * to the reveal endpoint, so calling it can never reveal a code or record an
 * audit row.
 */
export async function listOrderGiftCards(
  api: OrderGiftCardApi,
  orderId: string,
  options?: StorefrontOrderGetOptions
): Promise<GiftCardDTO[]> {
  const listed = await api.orders.giftCards(orderId, options);
  return listed.giftCards;
}

/**
 * Reveals one card's code for an explicit buyer action. Failures resolve to a
 * per-card error state instead of throwing so callers can update that card
 * without affecting other cards on the order.
 */
export async function revealOrderGiftCardCode(
  api: OrderGiftCardApi,
  orderId: string,
  cardId: string,
  options?: StorefrontOrderGetOptions
): Promise<OrderGiftCardReveal> {
  try {
    const revealed = await api.orders.revealGiftCard(orderId, cardId, options);
    return { status: "revealed", code: revealed.code, error: null };
  } catch (error) {
    return {
      status: "error",
      code: null,
      error: giftCardRevealErrorMessage(error),
    };
  }
}
