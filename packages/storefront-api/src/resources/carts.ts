import type {
  AddLineItemRequest,
  ApplyPromotionRequest,
  CartDTO,
  CartEntityResponse,
  CreateCartRequest,
  DeletedResponse,
  OrderEntityResponse,
  RedeemGiftCardRequest,
  ShippingMethodRequest,
  StorefrontCartsResource,
  StorefrontGiftCardSessionResetResponse,
  UpdateCartRequest,
  UpdateLineItemRequest,
} from "@edgecart/contract";
import type { StorefrontRequest, StorefrontRequestOptions } from "../client";
import { segment } from "./_query";

function cartPath(id: string): string {
  return `/store/carts/${segment(id)}`;
}

async function cartRequest(
  request: StorefrontRequest,
  path: string,
  options?: StorefrontRequestOptions
): Promise<CartDTO> {
  const body = await request<CartEntityResponse>(path, options);
  return body.cart;
}

export function createStorefrontCartsResource(
  request: StorefrontRequest
): StorefrontCartsResource {
  return {
    async create(input: CreateCartRequest) {
      return await cartRequest(request, "/store/carts", {
        method: "POST",
        body: input,
      });
    },

    async get(id: string) {
      return await cartRequest(request, cartPath(id));
    },

    async update(id: string, input: UpdateCartRequest) {
      return await cartRequest(request, cartPath(id), {
        method: "POST",
        body: input,
      });
    },

    async setCustomer(id: string) {
      return await cartRequest(request, `${cartPath(id)}/customer`, {
        method: "POST",
      });
    },

    async complete(id, options) {
      const body = await request<OrderEntityResponse>(
        `${cartPath(id)}/complete`,
        {
          method: "POST",
          idempotencyKey: options?.idempotencyKey,
        }
      );
      return body.order;
    },

    lineItems: {
      async add(cartId: string, input: AddLineItemRequest) {
        return await cartRequest(request, `${cartPath(cartId)}/line-items`, {
          method: "POST",
          body: input,
        });
      },

      async update(
        cartId: string,
        lineId: string,
        input: UpdateLineItemRequest
      ) {
        return await cartRequest(
          request,
          `${cartPath(cartId)}/line-items/${segment(lineId)}`,
          { method: "POST", body: input }
        );
      },

      async remove(cartId: string, lineId: string) {
        return await request<DeletedResponse>(
          `${cartPath(cartId)}/line-items/${segment(lineId)}`,
          { method: "DELETE" }
        );
      },
    },

    shippingMethods: {
      async add(cartId: string, input: ShippingMethodRequest) {
        return await cartRequest(
          request,
          `${cartPath(cartId)}/shipping-methods`,
          { method: "POST", body: input }
        );
      },

      async remove(cartId: string, methodId: string) {
        return await request<DeletedResponse>(
          `${cartPath(cartId)}/shipping-methods/${segment(methodId)}`,
          { method: "DELETE" }
        );
      },
    },

    promotions: {
      async apply(cartId: string, input: ApplyPromotionRequest) {
        return await cartRequest(request, `${cartPath(cartId)}/promotions`, {
          method: "POST",
          body: input,
        });
      },

      async remove(cartId: string, promotionId: string) {
        return await cartRequest(
          request,
          `${cartPath(cartId)}/promotions/${segment(promotionId)}`,
          { method: "DELETE" }
        );
      },
    },

    giftCards: {
      async apply(cartId: string, input: RedeemGiftCardRequest) {
        return await cartRequest(request, "/store/gift-cards/redeem", {
          method: "POST",
          body: { ...input, cartId },
          idempotencyKey: input.idempotencyKey,
        });
      },

      async remove(cartId: string, giftCardId: string) {
        return await cartRequest(
          request,
          `${cartPath(cartId)}/gift-cards/${segment(giftCardId)}`,
          { method: "DELETE" }
        );
      },

      async clearPaymentSessions(cartId: string) {
        return await request<StorefrontGiftCardSessionResetResponse>(
          `${cartPath(cartId)}/gift-cards/clear-payment-sessions`,
          { method: "POST" }
        );
      },
    },
  };
}
