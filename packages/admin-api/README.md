# @edgecart/admin-api

Framework-agnostic client for the EdgeCart Admin API.

```ts
import { createAdminRequest, uploadAdminImage } from "@edgecart/admin-api";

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
maps non-2xx responses to `AdminApiError` (`status`, `type`, `code`). The
existing `apps/edgecart/src/lib/admin/api.ts` is a compatibility re-export, so
call sites can migrate incrementally.
