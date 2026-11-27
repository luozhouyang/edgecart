# Plugin platform operations

Status: P0–P5 implementation (self-hosted, single-operator deployment model).
This document is the operator runbook; the design rationale lives in
[`commerce-plugin-mechanism-plan.md`](commerce-plugin-mechanism-plan.md) and
[`plugin-implementation-plan.md`](plugin-implementation-plan.md).

## Components

| Component | Responsibility | Trust boundary |
| --- | --- | --- |
| `apps/edgecart` | Admin API/UI, storefront API/UI, host-side cart/checkout validation | Trusted host |
| `apps/edgecart-plugins` | Control plane RPC, capability bridge, Dynamic Workers loader | Trusted kernel; plugin code is untrusted |
| `apps/edgecart-plugin-assets` | R2 iframe/static assets on an isolated origin | Untrusted content with sandbox/CSP |
| `apps/edgecart` outbox worker | Action-hook fan-out/delivery | Trusted host |
| D1 | Releases, installations, consent, KV, invocations, deliveries, rules, audit | Shared database |
| R2 | Immutable plugin bundles and assets | Content-addressed objects |

The app never executes plugin code. Plugins run only inside the kernel's
Dynamic Worker loader with `globalOutbound: null` and a loopback `HOST`
capability binding. Every host call carries a short-lived HMAC token scoped to
store, install, plugin and granted capabilities.

## Deployment checklist

1. Workers Paid plan (Dynamic Workers) is required.
2. Apply the D1 migrations (`0027`–`0029`) to the target database.
3. Create R2 buckets `edgecart-plugin-bundles` and `edgecart-plugin-assets`.
4. Set `TOKEN_SECRET` on `edgecart-plugins` (32+ random bytes). Keep it stable;
   rotating it invalidates in-flight tokens for at most 15 minutes.
5. Deploy `edgecart-plugins` first, then `edgecart-plugin-assets`, then the
   app and the outbox worker. The app/outbox service binding must resolve.
6. Set `PLUGIN_ASSETS_ORIGIN` on the app to the assets Worker origin and
   `STOREFRONT_ORIGINS` on the assets Worker to the storefront origins allowed
   in `frame-ancestors`.
7. Remote queues and cron triggers are unchanged from the base product
   (`edgecart-outbox`, `edgecart-outbox-dlq`).

Nothing in this repository creates remote resources automatically.

## Security invariants

- A release is immutable and content-addressed. Publish verifies the R2 object
  size and SHA-256; the Dynamic Worker run re-verifies the hash before loading.
  A retried publish only deletes the bundle object when that request created
  it, and install/upgrade re-check that the object still exists.
- Installation requires the exact trust hash shown at consent time and a full
  grant of every declared capability. UI sections additionally require
  `storefront:ui` / `admin:ui`, and a settings schema requires `settings`, so
  the consent screen lists everything the plugin can render or configure.
  Consent and capability changes are audited.
- Registry releases require an active publisher, an Ed25519 signature over
  `pluginId@version + trustHash + bundleHash`, and review approval before they
  can be installed. A plugin id is bound to its first publisher, and a
  manifest publisher name must match the authenticated publisher.
- Yanking a release is the kill switch: new installs/upgrades are rejected,
  active installations stop receiving hooks on the next read, and host calls
  with tokens signed before the yank are rejected.
- Cart amounts are computed only by the host. Plugins return adjustments, and
  the host validates currency, targets, discountable lines, amount bounds and
  cumulative discounts, then recomputes tax/totals from line values.
- Checkout policy (`checkout:validate`, merchant block rules) runs before
  payment readiness, reservations and writes; failures leave no order behind.
- Admin/storefront blocks are data, never HTML. Text is rendered as React text
  nodes; URLs are restricted to relative paths or HTTPS; iframes always use a
  sandbox without `allow-same-origin`.
- Egress is disabled by default. With `network:request`, only manifest
  `allowedHosts` (or the explicitly reviewed unrestricted capability) are
  reachable. Private, loopback, link-local, metadata, carrier-grade NAT,
  unique-local, multicast and IPv4-mapped IPv6 literals are rejected,
  including trailing-dot and single-label names; redirects and oversized
  request/response bodies are rejected. DNS rebinding cannot be detected in
  Workers, so `allowedHosts` must name hosts the merchant trusts.
- Plugin `secret` settings are write-only: the admin API returns a redaction
  sentinel, updates merge omitted/sentinel values with the stored secret, and
  secret values are never serialized into a plugin invocation. At-rest
  encryption and host-side egress injection are not implemented yet.
- Cookie-authenticated unsafe requests from an untrusted `Origin` are rejected.
  Admin JSON bodies and storefront plugin forms are read with streaming byte
  caps; the per-store storefront UI response is `private`, not shared-cacheable.
- A plugin worker id includes the installation, so a warm isolate never serves
  two stores that run the same release. Uninstall is a hard delete that frees
  the store/plugin slot for a consented reinstall.

## Retention and limits

| Data | Retention / limit |
| --- | --- |
| Invocations | Kept for audit; query limit 100 |
| Action deliveries | 5 attempts, exponential backoff, 30-day purge |
| Plugin KV | 64 KiB per value |
| Settings | 32 KiB per installation |
| Blocks | 50 blocks, 64 KiB per slot/block list |
| Bundle | 10 MiB |
| Offline egress response | 256 KiB |
| Offline egress request body | 64 KiB |
| Sync plugin count per hook | 3 |
| Adjustments per plugin | 100 |

## Runbooks

### Disable a misbehaving plugin

1. Admin → Plugins → Disable. Hooks stop immediately; the installation and
   consent remain for re-enable.
2. For a registry release, also Yank it so it cannot be re-installed or
   upgraded while the incident is investigated.

### Kernel outage

Cart reads and checkout fail closed when the kernel is bound but unreachable
(the hook contracts require it). To restore service without uninstalling
plugins, remove the `PLUGIN_KERNEL` service binding from the app deployment;
cart and checkout then treat the store as having no plugins. Action deliveries
remain pending and resume when the kernel returns.

### Stuck action deliveries

Inspect `plugin_delivery` by store/status. Rows retry automatically with
backoff; after five attempts they become `failed` and are purged after 30 days.
Re-enable the plugin or kernel, then insert/replay the event through the
outbox if a fresh delivery is required (delivery is at-least-once).

### Revoke a publisher

1. Revoke the publisher API key (effective immediately for publishing).
2. Suspend the publisher (blocks new releases).
3. Yank affected releases; installed stores stop executing them.
4. Review audit rows and notify affected stores.

### Over-discounting / wrong totals

Checkout recomputes totals and rejects cumulative over-discounts. Disable the
merchant rule set or plugin, then re-run the cart. No order is written until
the host validation succeeds.

## Known operational limits

- Dynamic Workers: 4 concurrent distinct workers per request, 32 invocations
  per request; paid-plan pricing applies per distinct Worker/day.
- The public multi-publisher marketplace, publisher billing, and platform
  administrator roles are outside this self-hosted implementation. Store
  admins act as registry operators in the single-operator deployment model;
  in a multi-store deployment a store admin can review/yank releases used by
  all stores.
- The kernel `/v1` publisher API has no rate-limit binding; put it behind a
  WAF/rate-limit rule in public deployments. Secret-setting encryption and
  host-side egress injection remain future work.
- Merchant JavaScript and Durable Object facets are not part of this pass;
  merchant customization is the validated DSL.
- Remote staging/load/pen tests still need to run before a public launch.
