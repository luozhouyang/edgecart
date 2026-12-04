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
          cartId: query?.cartId,
          countryCode: query?.countryCode,
          currencyCode: query?.currencyCode,
          regionId: query?.regionId,
        })
      );
      return body.shippingOptions;
    },
  };
}
