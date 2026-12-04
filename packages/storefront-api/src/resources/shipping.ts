import type {
  StorefrontShippingOptionsQuery,
  StorefrontShippingOptionsResource,
  StorefrontShippingOptionsResponse,
} from "@edgecart/contract";
import type { StorefrontRequest } from "../client";
import { withQuery } from "./_query";

export function createStorefrontShippingOptionsResource(
  request: StorefrontRequest
): StorefrontShippingOptionsResource {
  return {
    async list(query?: StorefrontShippingOptionsQuery) {
      const body = await request<StorefrontShippingOptionsResponse>(
        withQuery("/store/shipping-options", {
          cart_id: query?.cart_id,
          country_code: query?.country_code,
          currency_code: query?.currency_code,
          region_id: query?.region_id,
        })
      );
      return body.shipping_options;
    },
  };
}
