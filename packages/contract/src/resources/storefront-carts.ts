import type { DeletedResponse } from "../common/pagination";
import type { CartDTO } from "../dto/cart";
import type {
  AddLineItemRequest,
  ApplyPromotionRequest,
  CreateCartRequest,
  RedeemGiftCardRequest,
  ShippingMethodRequest,
  UpdateCartRequest,
  UpdateLineItemRequest,
} from "../dto/cart-inputs";
import type { OrderDTO } from "../dto/order";
import type { StorefrontMutationOptions } from "./storefront-common";

export interface StorefrontCartLineItemsResource {
  add(cartId: string, input: AddLineItemRequest): Promise<CartDTO>;
  update(
    cartId: string,
    lineId: string,
    input: UpdateLineItemRequest
  ): Promise<CartDTO>;
  remove(cartId: string, lineId: string): Promise<DeletedResponse>;
}

export interface StorefrontCartShippingMethodsResource {
  add(cartId: string, input: ShippingMethodRequest): Promise<CartDTO>;
  remove(cartId: string, methodId: string): Promise<DeletedResponse>;
}

export interface StorefrontCartPromotionsResource {
  apply(cartId: string, input: ApplyPromotionRequest): Promise<CartDTO>;
  remove(cartId: string, promotionId: string): Promise<CartDTO>;
}

export interface StorefrontGiftCardSessionResetResponse {
  /** Provider intents voided for the cart's collection. */
  canceledSessions: number;
}

export interface StorefrontCartGiftCardsResource {
  /** Applies a gift card to the cart and returns the updated cart. */
  apply(cartId: string, input: RedeemGiftCardRequest): Promise<CartDTO>;
  /** Removes every tender of the card from the cart. */
  remove(cartId: string, giftCardId: string): Promise<CartDTO>;
  /**
   * Voids active provider sessions so a gift card can be applied/re-priced.
   * Checkout rebuilds a session for the new remaining amount afterwards.
   */
  clearPaymentSessions(
    cartId: string
  ): Promise<StorefrontGiftCardSessionResetResponse>;
}

export interface StorefrontCartsResource {
  create(input: CreateCartRequest): Promise<CartDTO>;
  get(id: string): Promise<CartDTO>;
  update(id: string, input: UpdateCartRequest): Promise<CartDTO>;
  /** Associates the signed-in customer; identity comes from the session. */
  setCustomer(id: string): Promise<CartDTO>;
  complete(
    id: string,
    options?: StorefrontMutationOptions
  ): Promise<OrderDTO>;
  lineItems: StorefrontCartLineItemsResource;
  shippingMethods: StorefrontCartShippingMethodsResource;
  promotions: StorefrontCartPromotionsResource;
  giftCards: StorefrontCartGiftCardsResource;
}
