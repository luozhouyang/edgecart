# @edgecart/contract

Zero-dependency API contract shared by the EdgeCart server and its clients.

- Owns every API-facing type: DTOs, request bodies, status unions, common value
  types and response envelopes.
- Owns the runtime enum arrays for those unions (`PRODUCT_STATUSES`,
  `ORDER_STATUSES`, ...) so the HTTP schemas and domain packages share one
  source of truth. Type and array are kept in sync with `satisfies`.
- Has no dependencies. Only type-only imports are allowed inside the package;
  runtime values are limited to the enum arrays in `src/enums.ts`.
- Domain packages do not re-export these types. Import them from
  `@edgecart/contract` directly.
- Implementations live elsewhere: `commerce-core` keeps Drizzle row types and
  DTO mappers; `admin-api` implements `AdminApi` against these types.

```ts
import type { ListResponse, ProductDTO } from "@edgecart/contract";
import { PRODUCT_STATUSES } from "@edgecart/contract";

type ProductsPage = ListResponse<"products", ProductDTO>;
```
