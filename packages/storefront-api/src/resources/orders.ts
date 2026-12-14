import type {
  GiftCardRevealedDTO,
  OrderEntityResponse,
  OrderGiftCardsResponse,
  OrderListResponse,
  StorefrontOrderGetOptions,
  StorefrontOrdersResource,
} from "@edgecart/contract";
import type { StorefrontRequest } from "../client";
import { segment, withQuery } from "./_query";

function orderPath(id: string): string {
  return `/store/orders/${segment(id)}`;
}

export function createStorefrontOrdersResource(
  request: StorefrontRequest
): StorefrontOrdersResource {
  return {
    async list(query) {
      return await request<OrderListResponse>(
        withQuery("/store/customer/orders", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
        })
      );
    },

    async get(id: string, options?: StorefrontOrderGetOptions) {
      const body = await request<OrderEntityResponse>(orderPath(id), {
        headers: options?.guestToken
          ? { "x-guest-token": options.guestToken }
          : undefined,
      });
      return body.order;
    },

    async claim(id: string) {
      const body = await request<OrderEntityResponse>(
        `${orderPath(id)}/claim`,
        { method: "POST" }
      );
      return body.order;
    },

    async giftCards(id, options) {
      return await request<OrderGiftCardsResponse>(
        `${orderPath(id)}/gift-cards`,
        { headers: guestHeaders(options) }
      );
    },

    async revealGiftCard(id, giftCardId, options) {
      return await request<GiftCardRevealedDTO>(
        `${orderPath(id)}/gift-cards/${segment(giftCardId)}/reveal`,
        { method: "POST", headers: guestHeaders(options) }
      );
    },
  };
}

function guestHeaders(
  options: StorefrontOrderGetOptions | undefined
): Record<string, string> | undefined {
  return options?.guestToken
    ? { "x-guest-token": options.guestToken }
    : undefined;
}
