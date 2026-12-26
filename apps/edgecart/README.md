# edgecart App

The EdgeCart application is a single Cloudflare Worker built with **TanStack Start**, **TanStack Router**, **TanStack Query**, **Hono**, **Drizzle**, **Better Auth**, **Base UI / shadcn**, and **Tailwind CSS 4**.

It serves:

- `/` — server-rendered storefront: catalog, search, cart, Stripe checkout, customer account, and guest order pages.
- `/admin` — authenticated admin console listed below.
- `/api/*` — Hono Commerce API, Better Auth routes, and extension endpoints.

## Admin surface

The admin is single-store by default. The first signed-in user to open `/admin` becomes the owner of the deployment store; the store is created with USD, `en-US`, and UTC defaults. The data model remains multi-store: commerce rows are scoped by `store_id`, `store_member` carries roles, and Admin API requests send `x-store-id`. A non-member gets a membership-required response instead of creating another store.

The console covers:

- Dashboard, orders, draft orders, order edits, fulfillments, returns/claims/exchanges, and gift cards
- Products/variants, categories, collections, pricing, inventory, translations, and metafields
- Customers, customer groups, customer segments, promotions, and discount/checkout rules
- Themes, plugins, plugin registry, marketplace, and settings (store, storage, custom data)

## Quick start

Requirements: Node.js 22.12+ and pnpm 12.31.0.

```bash
pnpm bootstrap
cp apps/edgecart/.dev.vars.example apps/edgecart/.dev.vars
# Set BETTER_AUTH_SECRET (for example: openssl rand -base64 32)

pnpm dev
```

Open <http://localhost:3000/> for the storefront, <http://localhost:3000/admin> for the admin, and <http://localhost:3000/api/health> for the health check. `pnpm bootstrap` installs dependencies, creates the D1 database when needed, and applies local migrations. Use `SKIP_D1_CREATE=1 pnpm bootstrap` to stay fully local.

## Stack and data

- **UI/SSR:** TanStack Start + TanStack Router + TanStack Query; React 19; Base UI components; Tailwind CSS 4.
- **API:** Hono mounted at `/api/*`; typed contracts and Zod request schemas in `packages/contract` and `packages/api-schemas`.
- **Auth:** Better Auth; sessions, sign-up/sign-in, email verification, and Stripe integration.
- **Data:** D1 via Drizzle ORM; migrations in `apps/edgecart/drizzle/migrations`.
- **Storage and delivery:** R2 for uploads/themes/plugin bundles, Queue + cron outbox Worker, Cloudflare Email Sending or SMTP.
- **Extensions:** sandboxed plugins run through the plugin kernel Worker; declarative themes are rendered by the host theme renderer.

## Key paths

```text
src/routes/_storefront/     Storefront pages
src/routes/admin/           Admin pages
src/routes/api/$.ts         Hono API entry
src/server/                 Route modules, middleware, payment providers, marketplace
src/hooks/                  TanStack Query hooks for admin/storefront data
src/components/             Storefront, admin, and UI primitives
src/lib/                    Auth, API wrappers, email, theme runtime helpers
workers/outbox/             Transactional outbox Worker
drizzle/migrations/         D1 migrations
cloudflare.config.ts        Main Worker bindings and service bindings
```

Workspace packages are documented in the [repository README](../../README.md) and the [website package reference](https://luozhouyang.com/edgecart/reference/packages/).

## Development commands

```bash
pnpm dev                  # cf dev on http://localhost:3000
pnpm build                # build Worker + storefront bundle check
pnpm preview              # preview the built Worker
pnpm deploy               # build + cf deploy --prebuilt
pnpm typecheck            # typecheck workspace + tests
pnpm test                 # unit tests
pnpm test:integration     # D1 + Hono + queue integration tests
pnpm test:browser         # storefront + admin Chrome E2E
pnpm test:all             # all validation suites

pnpm db:generate          # generate Drizzle migrations
pnpm db:migrate:local     # apply local migrations
pnpm db:migrate:remote    # apply remote migrations
pnpm plugin:dev           # standalone plugin kernel
pnpm plugin-assets:dev    # standalone plugin assets Worker
pnpm --filter edgecart outbox:dev
```

## Documentation

Detailed guides and reference live at **https://luozhouyang.com/edgecart**:

- [Installation](https://luozhouyang.com/edgecart/getting-started/installation/)
- [Project structure](https://luozhouyang.com/edgecart/getting-started/project-structure/)
- [Architecture](https://luozhouyang.com/edgecart/concepts/architecture/)
- [Commerce modules](https://luozhouyang.com/edgecart/concepts/commerce-modules/)
- [Carts and orders](https://luozhouyang.com/edgecart/concepts/carts-and-orders/)
- [Payments](https://luozhouyang.com/edgecart/concepts/payments/)
- [Plugins](https://luozhouyang.com/edgecart/concepts/plugins/)
- [Themes](https://luozhouyang.com/edgecart/concepts/themes/)
- [API groups](https://luozhouyang.com/edgecart/reference/api-overview/)
- [Environment variables](https://luozhouyang.com/edgecart/reference/environment-variables/)
- [Known limitations](https://luozhouyang.com/edgecart/reference/known-limitations/)
- [Deployment to Cloudflare](https://luozhouyang.com/edgecart/guides/deploy-to-cloudflare/)

For contribution and CI checks, see [Development](https://luozhouyang.com/edgecart/development/).

## License

[MIT](../../LICENSE)
