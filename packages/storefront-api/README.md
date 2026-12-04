# @edgecart/storefront-api

Framework-agnostic client for the EdgeCart Storefront API.

```ts
import {
  createStorefrontApi,
  fetchStorefrontConfig,
} from "@edgecart/storefront-api";

const config = await fetchStorefrontConfig("demo");
const api = createStorefrontApi({
  publishableKey: config.publishable_key!,
  // defaults to "/api"
  apiBaseUrl: "https://shop.example/api",
});

const { products } = await api.products.list({ limit: 20, region_id });
const cart = await api.carts.create({ region_id });
const updated = await api.carts.lineItems.add(cart.id, {
  variant_id,
  quantity: 1,
});
```

Every authenticated request sends `x-publishable-api-key`; the key is public
by design. The config bootstrap is key-free. Errors are `StorefrontApiError`
with `status`, `type` and `code`.

Resources cover products, categories, collections, regions, carts, orders,
customers, payment collections/providers and shipping options.
`createStorefrontRequest` remains available as the low-level escape hatch for
plugin endpoints and one-off calls. The existing
`apps/edgecart/src/lib/storefront/api.ts` is a compatibility re-export.
