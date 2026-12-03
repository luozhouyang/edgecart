# @edgecart/store-api

Framework-agnostic client for the EdgeCart Storefront API.

```ts
import {
  createStorefrontRequest,
  fetchStorefrontConfig,
} from "@edgecart/store-api";

const config = await fetchStorefrontConfig("demo");
const store = createStorefrontRequest(config.publishable_key!, {
  // defaults to "/api"
  apiBaseUrl: "https://shop.example/api",
});

const { products } = await store<{ products: Product[] }>("/products");
```

Every authenticated request sends `x-publishable-api-key`; the key is public
by design. The config bootstrap is key-free. Errors are `StorefrontApiError`
with `status`, `type` and `code`. The existing
`apps/edgecart/src/lib/storefront/api.ts` is a compatibility re-export.
