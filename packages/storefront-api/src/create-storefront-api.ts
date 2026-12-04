import type { StorefrontApi } from "@edgecart/contract";
import {
  createStorefrontRequest,
  type StorefrontApiClientOptions,
} from "./client";
import {
  createStorefrontCategoriesResource,
  createStorefrontCollectionsResource,
  createStorefrontProductsResource,
  createStorefrontRegionsResource,
  createStorefrontStoreResource,
} from "./resources/catalog";
import { createStorefrontCartsResource } from "./resources/carts";
import { createStorefrontCustomersResource } from "./resources/customers";
import { createStorefrontOrdersResource } from "./resources/orders";
import {
  createStorefrontPaymentCollectionsResource,
  createStorefrontPaymentProvidersResource,
} from "./resources/payments";
import { createStorefrontShippingOptionsResource } from "./resources/shipping";

/**
 * Resource-oriented Storefront API client. `createStorefrontRequest` remains
 * available as the low-level escape hatch for plugin endpoints and one-off
 * calls that do not have a resource module yet.
 */
export function createStorefrontApi(
  options: StorefrontApiClientOptions
): StorefrontApi {
  const request = createStorefrontRequest(options);
  return {
    products: createStorefrontProductsResource(request),
    categories: createStorefrontCategoriesResource(request),
    collections: createStorefrontCollectionsResource(request),
    regions: createStorefrontRegionsResource(request),
    storefront: createStorefrontStoreResource(request),

    carts: createStorefrontCartsResource(request),
    orders: createStorefrontOrdersResource(request),
    customers: createStorefrontCustomersResource(request),

    paymentCollections: createStorefrontPaymentCollectionsResource(request),
    paymentProviders: createStorefrontPaymentProvidersResource(request),
    shippingOptions: createStorefrontShippingOptionsResource(request),
  };
}
