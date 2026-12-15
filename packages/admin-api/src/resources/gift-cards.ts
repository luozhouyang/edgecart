import type {
  AdminGiftCardsResource,
  AdminMutationOptions,
  CreateGiftCardRequest,
  ExtendGiftCardExpiryRequest,
  GiftCardDetailEntityResponse,
  GiftCardEntityResponse,
  GiftCardIssuedDTO,
  GiftCardListResponse,
  GiftCardRevealedDTO,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

function giftCardPath(id: string): string {
  return `/gift-cards/${segment(id)}`;
}

export function createGiftCardsResource(
  request: AdminRequest
): AdminGiftCardsResource {
  return {
    async list(query) {
      return await request<GiftCardListResponse>(
        withQuery("/gift-cards", {
          status: query?.status,
          customerId: query?.customerId,
          orderId: query?.orderId,
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
        })
      );
    },

    async get(id: string) {
      const body = await request<GiftCardDetailEntityResponse>(
        giftCardPath(id)
      );
      return body.giftCard;
    },

    async issue(input: CreateGiftCardRequest, options?: AdminMutationOptions) {
      return await request<GiftCardIssuedDTO>("/gift-cards", {
        method: "POST",
        body: input,
        idempotencyKey: options?.idempotencyKey,
      });
    },

    async disable(id: string) {
      const body = await request<GiftCardEntityResponse>(
        `${giftCardPath(id)}/disable`,
        { method: "POST" }
      );
      return body.giftCard;
    },

    async enable(id: string) {
      const body = await request<GiftCardEntityResponse>(
        `${giftCardPath(id)}/enable`,
        { method: "POST" }
      );
      return body.giftCard;
    },

    async extendExpiry(id: string, input: ExtendGiftCardExpiryRequest) {
      const body = await request<GiftCardEntityResponse>(
        `${giftCardPath(id)}/extend-expiry`,
        { method: "POST", body: input }
      );
      return body.giftCard;
    },

    async regenerateCode(id: string) {
      return await request<GiftCardIssuedDTO>(
        `${giftCardPath(id)}/regenerate-code`,
        { method: "POST" }
      );
    },

    async revealCode(id: string) {
      return await request<GiftCardRevealedDTO>(
        `${giftCardPath(id)}/reveal`,
        { method: "POST" }
      );
    },
  };
}
