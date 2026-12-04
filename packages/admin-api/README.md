# @edgecart/admin-api

Framework-agnostic client for the EdgeCart Admin API.

```ts
import {
  createAdminApi,
  createAdminRequest,
  uploadAdminImage,
} from "@edgecart/admin-api";

const api = createAdminApi({ storeId: "store_123" });

const { products, count } = await api.products.list({ limit: 20, q: "cap" });
const product = await api.products.create({ title: "Cap" });
await api.products.update(product.id, { status: "published" });
await api.products.variants.create(product.id, { title: "Default" });
await api.products.delete(product.id);

const { orders } = await api.orders.list({ status: "pending", limit: 20 });
const order = await api.orders.get(orders[0].id);
const fulfillment = await api.orders.fulfillments.create(order.id, {
  items: [{ id: order.items[0].id, quantity: 1 }],
});
await api.fulfillments.ship(fulfillment.id, { tracking_numbers: ["TRACK"] });

const collections = await api.paymentCollections.list({ order_id: order.id });
await api.payments.capture(
  collections.payment_collections[0].payments[0].id,
  { amount: 1000 },
  { idempotencyKey: crypto.randomUUID() }
);
```

Resource methods unwrap the API envelopes, so callers work with DTOs directly.
`createAdminRequest` remains available as a low-level escape hatch for
endpoints that do not have a resource module yet:

```ts
const admin = createAdminRequest({
  storeId: "store_123",
  // defaults to "/api"; absolute bases are useful for SSR, tests and CLIs
  apiBaseUrl: "https://shop.example/api",
  // optional: fetch: myFetch, timeoutMs: 15_000, headers: () => ({ ... })
});

const { products } = await admin<{ products: Product[] }>("/products");
await admin("/products", {
  method: "POST",
  body: { title: "Cap" },
  idempotencyKey: crypto.randomUUID(),
});

const upload = await uploadAdminImage({ storeId: "store_123" }, file);
```

The client sends `x-store-id`, relies on the Better Auth session cookie, and
maps non-2xx responses to `AdminApiError` (`status`, `type`, `code`). Request
and response types are re-exported from `@edgecart/contract`, so the client and
the server share one contract. The existing `apps/edgecart/src/lib/admin/api.ts`
is a compatibility re-export, so call sites can migrate incrementally.
