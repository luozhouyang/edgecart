# @edgecart/contract

Zero-dependency, types-only API contract shared by the EdgeCart server and its
clients.

- Owns every API-facing type: DTOs, request bodies, status unions, common value
  types and response envelopes.
- Has no runtime imports and no dependencies. Keep it that way: use
  `export type` / `import type` only, and keep runtime values (enum arrays,
  validators, error classes) in the domain packages.
- Domain packages do not re-export these types. Import them from
  `@edgecart/contract` directly.
- Implementations live elsewhere: `commerce-core` keeps Drizzle row types and
  DTO mappers; `admin-api` implements `AdminApi` against these types.

```ts
import type { ListResponse, ProductDTO } from "@edgecart/contract";

type ProductsPage = ListResponse<"products", ProductDTO>;
```
