# EdgeCart

[![CI](https://github.com/luozhouyang/edgecart/actions/workflows/ci.yml/badge.svg)](https://github.com/luozhouyang/edgecart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

**A Cloudflare-native, open-source commerce platform in one Worker.** EdgeCart brings together a server-rendered storefront, admin console, Commerce API, sandboxed plugins, declarative themes, and deterministic discount/checkout rules.

- **Documentation:** https://luozhouyang.com/edgecart
- **Source:** https://github.com/luozhouyang/edgecart
- **License:** [MIT](./LICENSE)

## What is included

- SSR storefront with catalog, search, cart, Stripe checkout, customer accounts, and guest orders
- Admin console for catalog, inventory, customers, promotions, rules, orders, fulfillment, gift cards, themes, plugins, and settings
- Typed Commerce API and clients built on TanStack Start, Hono, Better Auth, Drizzle, D1, and R2
- Multi-store-ready data model with single-store-by-default admin onboarding
- Plugin sandbox workers, declarative themes, transaction outbox worker, and Cloudflare Email/SMTP delivery
- Deterministic discount rules and checkout block rules with versioning and simulation

## Quick start

Requires Node.js 22.12+ and pnpm 12.31.0.

```bash
pnpm bootstrap
cp apps/edgecart/.dev.vars.example apps/edgecart/.dev.vars
# Set BETTER_AUTH_SECRET in apps/edgecart/.dev.vars

pnpm dev
```

Open <http://localhost:3000/> for the storefront, <http://localhost:3000/admin> for the admin console, and <http://localhost:3000/api/health> for the health check. Local development runs D1, R2, Queue, and email bindings in Cloudflare's local runtime; use `SKIP_D1_CREATE=1 pnpm bootstrap` if you do not want to create a remote D1 database.

## Documentation

Detailed guides, architecture, deployment, environment variables, API groups, and limitations live at **[luozhouyang.com/edgecart](https://luozhouyang.com/edgecart)**:

- [Installation](https://luozhouyang.com/edgecart/getting-started/installation/)
- [Core concepts](https://luozhouyang.com/edgecart/concepts/)
- [Guides](https://luozhouyang.com/edgecart/guides/)
- [Development](https://luozhouyang.com/edgecart/development/)
- [Reference](https://luozhouyang.com/edgecart/reference/)

For the internal API and implementation reference, see [apps/edgecart/README.md](./apps/edgecart/README.md). Common checks: `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, and `pnpm test:browser`.

## License

[MIT](./LICENSE) © luozhouyang
