import type { OrderDTO } from "../dto/order";
import type { OrderListResponse } from "../responses";
import type { StorefrontListQuery } from "./storefront-common";

export interface StorefrontOrderGetOptions {
  /** Guest order token, sent as `x-guest-token`. */
  guestToken?: string;
}

export interface StorefrontOrdersResource {
  /** Orders belonging to the signed-in customer. */
  list(query?: StorefrontListQuery): Promise<OrderListResponse>;
  get(id: string, options?: StorefrontOrderGetOptions): Promise<OrderDTO>;
  /** Claims a guest order for the signed-in customer. */
  claim(id: string): Promise<OrderDTO>;
}
