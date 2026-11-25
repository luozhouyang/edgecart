# edgecart 核心 Commerce 模块与 Medusa v2 对齐审查报告

> 参考基线：Medusa **v2.23.0**（2026-11-20 发布，commit `6369161c5ee22c1ffc92859838d6e72b54de3fc4`）；字段核对自 `develop` HEAD `8a43169`（2026-11-23），如与 v2.23.0 tag 有细微差异，以 tag 为准 + docs.medusajs.com
> 审查对象：`apps/edgecart`（TanStack Start 单 Worker）、`apps/edgecart/src/db/schemas`、`apps/edgecart/src/server`、`apps/edgecart/src/routes`、`apps/edgecart/src/types/store.ts`
> 日期：2026-11-24
> 审查方式：静态代码审查 + Medusa 官方文档/源码对照；Phase 0 已实施并通过 TypeScript 类型检查与 D1 本地迁移验证；工时为量级估算
> 已确认决策：**L1 字段语义对齐；金额用最小货币单位 + 整数；多租户用应用层 `store_id`；auth schema 由 Better Auth CLI 生成；数据库使用 Cloudflare D1（SQLite）；单 Worker + TanStack Start + shadcn/ui(Base UI) + Tailwind 4**
> 结论：**当前仓库还没有 commerce 领域模型。本轮不是“补几个字段”，而是“从 0 建立核心 commerce 实体与 API 契约”**。建议对齐 Medusa 的**数据契约**，不要照搬它的运行时（MikroORM、module loader、workflow engine）。

---

## 0. 结论摘要

### 0.1 三句话结论

1. 审查起点：`Store` 只是前端 DTO，`/api/stores` 是空桩，数据库只有 Better Auth 的 5 张表。Phase 0 已补齐 Store/StoreCurrency/StoreLocale/StoreMember/Currency/Region/RegionCountry/SalesChannel/ApiKey；Phase 1 全部完成：Catalog、Pricing、Inventory、Customer、Cart、Order/checkout、Storefront catalog（含 `calculated_price`）。Phase 2 全部完成：Payment（manual provider）、Fulfillment/ShippingOption、Tax、Promotion、售后（OrderChange/Return/Claim/Exchange）、`fields`/过滤操作符/本地化，以及审计/outbox/监控。
2. 可以直接复用 Medusa 的三层契约：**命名编码**（`{prefix}_{ULID}`、snake_case、`created_at/updated_at/deleted_at`、`metadata`）、**实体核心字段**、**低成本 API 契约**（`limit/offset`、`{resource, count, offset, limit}`、`{id, object, deleted}`、`{type, message, code}`）；路径/鉴权/`fields` 不做 SDK 兼容。
3. 有四个地方**不能照抄**，必须为 edgecart 改造：多租户 `store_id`、Better Auth 用户与 Customer 分离、金额的 minor-unit 整数语义、订单从第一天保留 `version/display_id/order_summary`。

### 0.2 兼容级别（已确认）

| 级别 | 含义 | 需要对齐 | 建议 |
|---|---|---|---|
| L0 字段命名 | 只是名字相似 | 实体名、字段名 | 不够，容易产生“看起来像、语义不同”的假兼容 |
| L1 数据契约 | 字段语义、枚举、金额、ID 规则一致 | L0 + 枚举/金额/软删除/metadata | **本轮目标，已确认** |
| L2 API 契约 | Medusa JS SDK/客户端可基本替换 | L1 + 路径/鉴权/信封/fields/错误 | **本轮不做**（只保留字段/信封等低成本契约） |
| L3 运行时兼容 | 直接跑 Medusa 模块/插件 | 模块加载、ORM、workflow、event bus | **不建议**，与 edgecart 的 Cloudflare/多租户架构冲突 |

本轮决策：**只做 L1；L2 不做；L3 不做**。因此 `/admin`、`/store`、Medusa JS SDK、`fields` 选择器、Basic/Bearer 兼容都不作为硬要求；报告里这些内容保留为“未来可选”，实施时以字段名/语义/响应结构为主。

### 0.3 已确认决策（2026-11-24）

| # | 决策 | 对实施的影响 |
|---|---|---|
| 1 | **L1 字段语义对齐，不做 Medusa JS SDK 兼容** | 保留 snake_case、`{prefix}_{ULID}`、`created_at/updated_at/deleted_at`、`metadata`、核心实体字段；不实现 `/admin`/`/store` SDK 兼容层、`fields` 选择器、Basic/Bearer 兼容。API 路径按 edgecart 现状安排 |
| 2 | **金额用最小货币单位 + 整数存储** | USD `$20.50` 存 `2050`；JPY `¥2050` 存 `2050`；DB 用 `INTEGER`（SQLite 64-bit），API 返回整数；与 Medusa v2 的 major-unit decimal **值不兼容**，只对齐字段名。前端按 `currency.decimal_digits` 格式化 |
| 3 | **多租户用应用层 `store_id`** | 所有租户表加 `store_id` + 复合唯一键；repository 强制 `storeId`；不做数据库 RLS（D1 无 RLS） |
| 4 | **Auth schema 由 Better Auth CLI 生成** | `better-auth generate` 产出 `src/db/schemas/betterauth.ts`；auth ID 由 Better Auth 生成，不再手写 `prefix-uuidv7`；commerce 实体用 `prefix_ULID`；`store_member.user_id` 只存 `text`，不假设 ID 格式 |
| 5 | **数据库使用 Cloudflare D1（SQLite）** | schema 用 `drizzle-orm/sqlite-core`，迁移用 `wrangler d1 migrations apply`；JSON 用 TEXT、布尔用 INTEGER、时间用 epoch ms、金额用 INTEGER minor units；D1 不支持交互事务，写操作用 `batch()` |

> 为可读性，后文用 `/admin/*` 表示“管理端页面路由”；API 统一在 `/api/*`（例如 `/api/products`）。Storefront 页面为 `/`，与 admin 同属一个 Worker。

### 0.4 审查起点的三个直接功能缺陷（均已修复）

1. `GET /api/stores` 返回 `Store[]`，而 `useStores` 按对象解析 → **已修复**，统一 `{ stores, count, offset, limit }`。
2. 前端调用的 `POST/PUT/DELETE /api/stores` 后端未实现 → **已修复**，CRUD 全部落地（更新用 POST）。
3. `GET /api/stores/:id` 对任意 id 返回 `{}` 和 200 → **已修复**，非成员/不存在统一 404。

### 0.5 运行时栈（2026-11-24 起）

| 项 | 决策 |
|---|---|
| Worker | 合并为单个 `edgecart` Worker；删除 `edgecart-admin` / `edgecart-store` 双 Worker 结构 |
| 框架 | TanStack Start（SSR）+ TanStack Router 文件路由；不再使用 Next.js/OpenNext |
| UI | shadcn/ui **Base UI** 变体（`style: base-nova`）+ Tailwind CSS 4 |
| 数据 | Cloudflare D1 + Drizzle SQLite；commerce 与 Better Auth 共用 `DB` binding |
| Auth | Better Auth schema 必须由 `better-auth generate` 生成，不手写 |
| API | Hono 挂在 `/api/$` server route；页面与 API 同源，无 CORS 跨 Worker 问题 |

### 0.6 D1 类型与运行时映射

数据库改用 Cloudflare D1 后，报告中的字段名保持不变，但物理类型按 D1/SQLite 映射：

| 语义类型 | D1/SQLite 物理类型 | Drizzle |
|---|---|---|
| 字符串 | `TEXT` | `text()` |
| JSON | `TEXT`（JSON 字符串） | `text({ mode: "json" })` |
| 布尔 | `INTEGER`（0/1） | `integer({ mode: "boolean" })` |
| 时间 | `INTEGER`（epoch ms） | `integer({ mode: "timestamp_ms" })` |
| 金额/数量 | `INTEGER`（SQLite 64-bit） | `integer()` |
| 软删除 | `INTEGER`（epoch ms） | `integer({ mode: "timestamp_ms" })` |
| 事务 | 不支持交互事务 | `db.batch([...])` 原子批处理 |
| 模糊搜索 | `LIKE`（ASCII 大小写不敏感） | `like()` |

关键约束：

- **D1 没有交互式事务**。多语句写操作（建店 + 成员 + 默认币种、建 region + countries、替换 countries）必须用 `db.batch()`；需要“先读后写”的复杂流程用唯一约束/乐观锁，或放到 Durable Object 中串行化。
- 金额仍是整数 minor units，D1 的 `INTEGER` 是 64-bit，足够。
- 迁移用 `wrangler d1 migrations apply`，不再是 `drizzle-kit migrate`。
- Better Auth 同步迁移到 D1：`drizzleAdapter(db, { provider: "sqlite" })`，auth 表用 SQLite schema。

### 0.7 实施进度（2026-11-24）

Phase 0 已完成。Phase 1 已落地 1.1 与 1.2：

| 任务 | 状态 | 产出 |
|---|---|---|
| 1.1 Catalog | ✅ | `schema/catalog.ts`、`services/catalog.ts`、`services/categories.ts`、`services/collections.ts`；API `/api/products`（含 variants 子资源）、`/api/categories`、`/api/collections`；迁移 `0001_medical_sleeper.sql` |
| 1.2 Pricing | ✅（`calculated_price` 留到 1.7） | `schema/pricing.ts`、`dto/pricing.ts`、`services/pricing.ts`；API `/api/price-lists`、`/api/prices`、`POST /api/products/:id/variants/:variantId/prices`；迁移 `0002_condemned_sharon_carter.sql` |
| 1.3 Inventory | ✅ | `schema/inventory.ts`、`dto/inventory.ts`、`services/inventory.ts`；API `/api/stock-locations`、`/api/inventory-items`、`/api/reservations`、variant inventory links；迁移 `0003_true_angel.sql`（含 reservation 触发器） |
| 1.4 Customer | ✅（Admin；Store 端随 1.5 cart 接入） | `schema/customer.ts`、`dto/customer.ts`、`services/customer.ts`；API `/api/customers` 与地址子资源；迁移 `0004_last_centennial.sql` |
| 1.5 Cart | ✅（checkout 留到 1.6） | `schema/cart.ts`、`dto/cart.ts`、`services/cart.ts`、`services/api-keys.ts`、`services/sales-channels.ts`；Store API `/api/store/carts/*` + `/api/api-keys`、`/api/sales-channels`；迁移 `0005_fearless_sentinel.sql` |
| 1.6 Order | ✅ | `schema/order.ts`、`schema/idempotency.ts`、`dto/order.ts`、`services/order.ts`；`POST /api/store/carts/:id/complete`、`GET /api/store/orders/:id`、`/api/orders`；迁移 `0006_daily_famine.sql` |
| 1.7 Storefront catalog | ✅ | `services/storefront.ts`、`server/store-catalog.ts`；`GET /api/store/products[/:id]`、`/store/categories`、`/store/collections`、`/store/regions`；variant DTO 增加 `calculated_price` / `inventory_quantity` |

实现约定：

- 变体 DTO 固定返回 `prices[]` 与 `inventory_items[]`（不实现 `fields` 选择器）；价格 `amount` 为整数 minor units。
- 价格集在首次给变体挂价时懒创建；一个变体最多一个 `price_set`。
- 商品软删除会同时软删除 variants/options/images，partial unique index 允许重建同 handle/SKU。
- **库存预留在数据库层保证并发正确**：`reservation_item` 的 `BEFORE INSERT` 触发器在库存不足时 `RAISE(ABORT, 'insufficient_stock')`；`AFTER INSERT` / 软删除触发器自动增减 `inventory_level.reserved_quantity`。API 不直接写 `reserved_quantity`。
- 库存不足时 reservation 创建失败，不会产生预留；item/location 有活跃预留或库存层级时拒绝删除。
- Customer 与 Better Auth `user` 分离；邮箱统一小写后按 `(store_id, email)` partial unique 去重，软删除后可复用；默认收货/账单地址由 partial unique index 保证每个 customer 最多一个。
- Storefront 鉴权用 `x-publishable-api-key`：token 只存 SHA-256 哈希，明文只在创建响应返回一次；key → sales channel → store。没有 channel 时懒创建 "Default" 并写入 `store.default_sales_channel_id`。
- Cart 合计在读取时计算，不落库；line item 快照商品/变体字段，改价/改名不影响已加入购物车的行。加购价按 active price list 的 sale/override 选最低适用价；Phase 1 不评估 price rules / price list rules。
- Checkout 用单个 `db.batch()` 原子写入：条件更新 `cart.completed_at`、order 全套行、reservation；`(store_id, cart_id)` 唯一索引兜底并发重复下单。`Idempotency-Key` 记录成功响应并在失败时删除，允许同 key 重试。
- `display_id` 用 `store_sequence` 的 upsert + `RETURNING` 原子分配，每个 store 从 1 开始，允许失败产生空洞。`order_summary` 按版本保存 totals 快照，`order_item` 首版 version 1。
- 结账时按变体关联的 inventory item 选择可用量最高的 location 预留库存；`allow_backorder` 时允许超卖，否则由触发器兜底。
- Storefront 商品端点只返回 `status = published` 的商品；`calculated_price` 按 region/currency + quantity 解析 active sale/override price list，`inventory_quantity` 取各库存项可用量 / required_quantity 的最小值（不管理库存时为 null）。分类端点只返回 active 且非 internal 的分类。
- 迁移与验证：`tsc --noEmit`、`vite build`、`wrangler d1 migrations apply --local` 全部通过；端到端冒烟覆盖 登录 → 建店 → 商品/价格/库存 → storefront 列表/详情 → sale 价与 original 价 → 库存数量 → draft 404 → 跨店 404。

下一步：Phase 2（Payment / Fulfillment / Tax / Promotion / 售后）。

---

## 1. 审查现状基线

### 1.1 现有文件与职责

> 以下为 2026-11-24 审查时的基线。Phase 0 已落地：`server/stores.ts`、`types/store.ts`、`server/middlewares/session.ts`、`lib/auth.ts` 均已替换为 D1 版本，新增 `packages/commerce`、Store/Region/Currency API 和 D1 迁移。

| 文件 | 现状 | 与 commerce 的关系 |
|---|---|---|
| `apps/edgecart/src/db/schemas/betterauth.ts` | `user` / `session` / `account` / `verification` / `subscription` | 只有后台身份与平台订阅，没有 commerce 实体 |
| `apps/edgecart/src/db/schemas/utils.ts` | `generateId(prefix)` → `prefix-uuidv7` | 与 Medusa 的 `prefix_ULID` 不一致 |
| `apps/edgecart/src/types/store.ts` | `Store` 前端 DTO，camelCase，`settings` 大对象 | 与 Medusa `Store` 模型差异很大 |
| `apps/edgecart/src/server/stores.ts` | `GET /stores` 返回空数组，`GET /stores/:id` 返回空对象 | 桩实现，无落库、无租户、无分页 |
| `apps/edgecart/src/server/app.ts` | Hono `basePath("/api")`，CORS 只允许 `Content-Type/Authorization` | 不是 Medusa 的 `/admin` + `/store` 契约 |
| `apps/edgecart/src/server/middlewares/session.ts` | 仅校验 Better Auth session | 没有 store membership/role，没有 Customer 身份 |
| `apps/edgecart/src/hooks/use-stores.ts` | SWR hooks，期望 `stores/total/page/limit`；更新用 `PUT` | 与后端返回结构不一致，且 Medusa 更新用 `POST` |
| `apps/edgecart/src/routes/index.tsx` | TanStack Start storefront 首页（SSR） | storefront API 复用 `/api/*`，不再单独起 Worker |
| `apps/edgecart/drizzle/migrations/0000_blue_post.sql` | D1 SQLite migration（Auth CLI 生成 + commerce） | 已落地 |
| `apps/edgecart/drizzle/migrations/9999_seed_currencies.sql` | 38 个常用 ISO 4217 币种 | D1 本地迁移已执行成功 |

### 1.2 当前 API 与前端契约的错位

后端实际返回：

```http
GET /api/stores
200 []
```

```http
GET /api/stores/store-123
200 {}
```

前端实际期望：

```ts
interface StoreApiResponse {
  stores: Store[];
  total: number;
  page: number;
  limit: number;
}
```

`useStores()` 里 `data?.stores || []` 会静默变成空数组；`useStore()` 会把 `{}` 当成有效 `Store`。这属于**契约级缺陷**，不是 UI 细节。

### 1.3 现有 `Store` 与 Medusa `Store` 的核心差异

| 维度 | 现有 edgecart `Store` | Medusa v2.23 `Store` | 影响 |
|---|---|---|---|
| 货币 | `settings.currency: string`（单币种） | `supported_currencies[]`（多币种，`is_default`） | 无法支持多币种/多区域 |
| 语言 | `settings.language: string` | `supported_locales[]`（`locale_code`） | 无法做本地化 |
| 区域 | 无 | `default_region_id` + Region 实体 | 税费/价格/配送无法按区域计算 |
| 销售渠道 | 无 | `default_sales_channel_id` | 无法区分 storefront/channel |
| 库存地点 | 无 | `default_location_id` | 无法做多仓库存 |
| 元数据 | 无 | `metadata` (TEXT JSON) | 无法扩展自定义字段 |
| 状态 | `active/inactive/suspended` | Medusa `Store` 没有 `status` | 这是 edgecart 平台扩展，应保留但不要冒充 Medusa 核心字段 |
| 域名/Logo | `domain/logo` | Medusa `Store` 没有 | 平台扩展，建议保留为显式列 |
| 时间戳 | `createdAt/updatedAt`（camelCase API） | `created_at/updated_at`（snake_case） | SDK/客户端不兼容 |
| ID | `store-<uuidv7>` | `store_<ULID>` | 解析 prefix 的客户端会失败 |

---

## 2. 现有代码审查发现

### 2.1 问题清单

> 以下为实施前问题；P0 项已在 Phase 0 修复（Store API、错误契约、D1/auth、租户中间件）。P1/P2 仍待后续阶段。

| 严重度 | 文件 | 问题 | 影响 | 建议 |
|---|---|---|---|---|
| P0 | `server/stores.ts` + `hooks/use-stores.ts` | 列表返回数组，前端按对象解析 | 店铺列表永远为空 | **已修复**：统一为 `{ stores, count, offset, limit }` |
| P0 | `server/stores.ts` | 只有 GET，没有 POST/PUT/DELETE | 创建/更新/删除 404 | 补齐 CRUD，更新用 `POST /api/stores/:id`（对齐 Medusa） |
| P0 | `server/stores.ts` | `GET /stores/:id` 永远返回 `{}` 和 200 | 无效 id 也被当作成功 | 查库，找不到返回 `404 not_found` |
| P0 | 全局 | 没有 commerce 表/迁移 | 无法落任何商品、购物车、订单 | 按本报告第 4 节建立 schema |
| P0 | 全局 | 没有 `store_id` 租户列与复合唯一键 | 多店数据会串 | 所有租户表加 `store_id`，唯一键改复合键 |
| P1 | `types/store.ts` | `settings` 把 currency/language/theme/notifications 混在一起 | 核心字段不可查询、不可索引 | 拆成 `store_currency` / `store_locale` / `default_region_id` / `metadata` |
| P1 | `types/store.ts` | `status` 枚举与 Medusa 语义不同 | 容易和订单/商品状态混淆 | 保留为平台生命周期字段，命名 `status` 但在文档标注非 Medusa |
| P1 | `server/app.ts` | CORS 未允许 `x-publishable-api-key`、`x-medusa-locale`、`Idempotency-Key` | storefront/客户端请求被浏览器拦截 | 补 header；origin 改为按 store domain 动态校验 |
| P1 | `server/app.ts` | `allowMethods` 缺少 `PATCH`，但 route 导出了 PATCH | 预检可能失败 | 要么补 PATCH，要么统一用 POST 更新 |
| P1 | `middlewares/session.ts` | 只校验登录，没有 store membership/role | 任何登录用户可访问任意 store | 新增 `store_member` + `requireStore` |
| P1 | `middlewares/session.ts` | 错误返回 `{ error: 'Unauthorized' }` | 与 Medusa 错误契约不一致 | 改为 `{ type, message, code }` |
| P1 | `db/schemas/utils.ts` | 手写 `prefix-uuidv7` | 与 Medusa `prefix_ULID` 不一致 | **已移除**：auth schema 改由 Better Auth CLI 生成；commerce 表统一 `prefix_ULID` |
| P1 | `db/schemas/betterauth.ts` | `user` 被当作唯一身份 | 顾客与后台用户会混在一起 | `store_member` 已加；Customer 在 Phase 1 加，可选 `auth_user_id` |
| P1 | `db/schemas/betterauth.ts` | `email` 全局唯一 | 多租户下同一邮箱不能加入多个 store | auth 层可保留全局；commerce `customer` 用 `(store_id, email)` |
| P1 | `lib/auth.ts` | 早期实现每次 `authServer()` 都新建数据库客户端 | 连接 churn/资源浪费 | **已修复**：改为 D1 binding + `drizzle-orm/d1`，isolate 内复用 |
| P2 | storefront 路由 | Phase 0 只有首页 | 没有商品/购物车/结账页面 | 后续在 `/` 下补 storefront 路由 |
| P2 | 全局 | 没有共享的 commerce 类型/校验/字段白名单 | admin/store 两套实现必然漂移 | 新增 `packages/commerce` |
| P2 | 全局 | 没有契约测试、租户隔离测试、金额测试 | 回归不可见 | 按第 9 节补测试 |

### 2.2 对 `use-stores.ts` 的具体修正建议

当前：

```ts
const updateStore = async (url, { arg }) => {
  const response = await fetch(`${url}/${arg.id}`, {
    method: 'PUT',
    ...
  });
};
```

目标（对齐 Medusa v2 的 Admin API 习惯）：

```ts
// Medusa v2 的更新接口是 POST /admin/<resource>/:id，不是 PUT
await fetch(`/api/stores/${id}`, { method: 'POST', body: JSON.stringify(data) });
```

同时列表返回值改为：

```ts
interface StoreListResponse {
  stores: Store[];
  count: number;
  offset: number;
  limit: number;
}
```

---

## 3. Medusa v2.23 的契约基线

### 3.1 全局编码约定

| 约定 | Medusa v2.23 事实 | edgecart 建议 |
|---|---|---|
| ID | `generateEntityId` = `prefix_` + ULID（26 位，字典序可排） | commerce 表统一 `prefix_` + ULID；不要用 `prefix-uuidv7` |
| 数据库 | MikroORM | **决策：Cloudflare D1（SQLite）+ Drizzle** |
| 时间戳 | `created_at` / `updated_at` / `deleted_at`，ISO 8601 | D1 用 `INTEGER` epoch ms；API 返回 ISO UTC |
| 软删除 | 多数实体有 `deleted_at`，唯一索引带 `where deleted_at is null` | 同样做；D1 `INTEGER`，删除接口返回 `{ id, object, deleted: true }` |
| 扩展字段 | `metadata` JSON 字段，更新时浅合并；空字符串删除 key | 所有核心实体加 `metadata`；D1 存 `TEXT`（Drizzle JSON mode） |
| 外部 ID | Product/Category/Collection 等有 `external_id` | ERP/导入场景加；不要复用 `metadata` |
| 金额 | `bigNumber`/`numeric`，**major unit**，允许小数（`$20.50` → `20.5`） | **决策：minor unit + 整数**；USD `$20.50` → `2050`，JPY `¥2050` → `2050`；D1 `INTEGER`，API 返回整数；与 Medusa 金额值不兼容，只对齐字段名 |
| 货币 | 小写 ISO 4217（`usd`/`eur`/`cny`） | 全链路小写；展示层再大写 |
| 区域 | `region.currency_code` + `country.iso_2` | 多租户下 region 属于 store |
| 多租户 | Medusa 原生不支持；官方建议自建关联 | edgecart 必须在所有租户表加 `store_id` |
| 模块关系 | 跨模块用 link table，不建跨模块 FK | variant↔price_set、variant↔inventory_item、product↔sales_channel 用 link 表 |

### 3.2 API 全局约定

| 约定 | Medusa v2.23 事实 | edgecart 建议 |
|---|---|---|
| 路径前缀 | `/admin/*` 与 `/store/*` | **不做 SDK 兼容**；可保持现有 `/api`（admin）与 `/store`（storefront）；报告中的 `/admin` 只作逻辑分组 |
| 列表响应 | `{ [plural]: T[], count, offset, limit }` | 建议一致（低成本，便于前端统一）；`total/page` 改掉 |
| 单条响应 | `{ [singular]: T }` | 建议一致 |
| 删除响应 | `{ id, object, deleted: true }` | 建议一致 |
| 分页 | `limit` + `offset`；`order=field` / `-field` | 建议一致；默认 limit 按资源：商品 50、订单 20、区域 20、变体 50、行项目 100 |
| 字段选择 | `fields=a,b,*relation,relation.field`；`+` 追加、`-` 移除；不允许的字段静默移除；非法 `order` 返回 400 | **本轮不实现**；DTO 默认返回固定字段集；Phase 2 可选 |
| 过滤 | 字段名直接作为查询参数；数组、日期区间、`$eq/$ne/$in/$nin/$gt/$gte/$lt/$lte/$like/$ilike/$re/$fulltext`、`$and/$or`、`q` | Phase 1 先做 `q`、ID/状态/时间范围；Phase 2 补操作符 |
| 错误 | `{ type, message, code? }`；`type` 如 `invalid_data/not_found/conflict/duplicate_error/unauthorized` | 完全一致；状态码映射见 5.5 |
| 元数据 | 浅合并；空字符串删除；嵌套对象整体替换 | 完全一致 |
| 管理端鉴权 | `Authorization: Bearer <JWT>`、`Authorization: Basic <secret api key>`、cookie session | 保留 Better Auth JWT/cookie；secret API key 可选（L1 不要求 Basic 兼容） |
| Store 鉴权 | `x-publishable-api-key` 必填；Customer 可选 Bearer JWT | storefront worker 必须校验 publishable key |
| 本地化 | `locale` 查询参数 / `x-medusa-locale` header | Phase 3 再做 |
| 幂等 | 订单等写接口支持 `Idempotency-Key`；冲突返回 409 | checkout/订单必须做 |

### 3.3 v2.23 中值得注意的新字段

这些字段在最近版本才出现，说明 Medusa 仍在演进；建议 pin 住 v2.23.0 作为基线，不要追 `develop`。

- `Order.custom_display_id`、`Order.locale`
- `OrderChange.no_notification`（2.19）、`carry_over_promotions`（2.12）
- `ProductOption.is_exclusive`、`Product.product_options`（2.16）
- Order item API 的 `line_item_metadata`（2.16）
- Cart 的 `original_*` 计算字段（2.13.7 起）与 `credit_lines`
- Store 的 `supported_locales`（2.12.3）
- Cart/Order 的 `locale`（2.12.3）

---

## 4. 实体对齐明细

### 4.1 目标模块与实体清单

| 模块 | 实体 | 优先级 |
|---|---|---|
| Store | `store`, `store_currency`, `store_locale`, `store_member` | P0 |
| Currency/Region | `currency`, `region`, `region_country` | P0 |
| Customer | `customer`, `customer_address`, `customer_group` | P1 |
| Catalog | `product`, `product_variant`, `product_option`, `product_option_value`, `product_image`, `product_category`, `product_collection`, `product_tag`, `product_type` | P1 |
| Pricing | `price_set`, `price`, `price_rule`, `price_list`, `price_list_rule` | P1 |
| Inventory | `stock_location`, `stock_location_address`, `inventory_item`, `inventory_level`, `reservation_item` | P1 |
| Sales Channel/API Key | `sales_channel`, `api_key`, link tables | P0/P1 |
| Cart | `cart`, `cart_line_item`, `cart_address`, `cart_shipping_method`, adjustments/tax lines | P1 |
| Order | `order`, `order_line_item`, `order_item`, `order_summary`, `order_address`, `order_shipping_method`, `order_shipping`, `order_transaction`, `order_change` | P1 |
| Payment | `payment_collection`, `payment_session`, `payment`, `capture`, `refund` | P2 |
| Fulfillment | `fulfillment`, `fulfillment_item`, `fulfillment_label`, `fulfillment_address`, `shipping_option`, `service_zone`, `shipping_profile` | P2 |
| Tax/Promotion | `tax_region`, `tax_rate`, `tax_rate_rule`, `promotion`, `application_method`, `promotion_rule`, `campaign` | P2 |
| 支撑 | `idempotency_key`, `outbox_event` | P1 |

> 金额约定：以下所有金额字段（`amount`、`unit_price`、`compare_at_unit_price`、`total`、`subtotal`、`tax_total`、`discount_total`、`shipping_total` 等）默认都是 **整数 minor units**；D1 中物理类型为 `INTEGER`（64-bit），除非特别说明。
>
> 类型约定：以下字段表中的类型是语义类型；D1 物理类型统一按 0.5 映射（JSON→`TEXT`、boolean→`INTEGER`、timestamp→`INTEGER` epoch ms、money→`INTEGER`）。

### 4.2 Store（P0）

Medusa 核心字段（v2.23.0 源码）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `store_<ULID>` |
| `name` | text not null | 默认 `Medusa Store`；edgecart 无默认 |
| `default_sales_channel_id` | text null | 默认销售渠道 |
| `default_region_id` | text null | 默认区域 |
| `default_location_id` | text null | 默认库存地点 |
| `metadata` | TEXT (JSON) null | 自定义键值 |
| `supported_currencies` | hasMany | `store_currency` |
| `supported_locales` | hasMany | `store_locale`（仅 `locale_code`，没有 `is_default`） |

edgecart 推荐表：

```sql
-- D1 / SQLite 版本
create table store (
  id                       text primary key,             -- store_<ulid>
  name                     text not null,
  handle                   text not null,                -- 平台扩展，URL/后台识别
  domain                   text,                         -- 平台扩展，storefront 域名
  description              text,                         -- 平台扩展
  logo_url                 text,                         -- 平台扩展
  status                   text not null default 'active', -- active|inactive|suspended（平台扩展）
  timezone                 text not null default 'UTC',  -- 平台扩展
  default_region_id        text,
  default_sales_channel_id text,
  default_location_id      text,
  metadata                 text,                         -- JSON string
  created_at               integer not null default (unixepoch() * 1000),
  updated_at               integer not null default (unixepoch() * 1000),
  deleted_at               integer
);

create unique index uq_store_handle  on store (handle) where deleted_at is null;
create unique index uq_store_domain  on store (domain) where deleted_at is null and domain is not null;

create table store_currency (
  id            text primary key,        -- stocur_<ulid>
  store_id      text not null references store(id) on delete cascade,
  currency_code text not null,           -- usd/eur/cny
  is_default    integer not null default 0,
  created_at    integer not null default (unixepoch() * 1000),
  updated_at    integer not null default (unixepoch() * 1000)
);
create unique index uq_store_currency on store_currency (store_id, currency_code);
create unique index uq_store_default_currency on store_currency (store_id) where is_default = 1;

create table store_locale (
  id          text primary key,          -- stloc_<ulid>
  store_id    text not null references store(id) on delete cascade,
  locale_code text not null,             -- en-US / zh-CN
  created_at  integer not null default (unixepoch() * 1000),
  updated_at  integer not null default (unixepoch() * 1000)
);
create unique index uq_store_locale on store_locale (store_id, locale_code);

-- edgecart 扩展：后台用户与 store 的成员关系（Medusa RBAC 是企业版能力）
create table store_member (
  id         text primary key,             -- stmem_<ulid>
  store_id   text not null references store(id) on delete cascade,
  user_id    text not null,                -- Better Auth user.id
  role       text not null default 'member', -- owner|admin|member|viewer
  created_at integer not null default (unixepoch() * 1000),
  updated_at integer not null default (unixepoch() * 1000)
);
create unique index uq_store_member on store_member (store_id, user_id);
```

`store_member` 是 edgecart 自建的多租户授权表，不属于 Medusa 核心 Store 模型；管理端路由的 `requireStore` 必须校验它。角色建议先固定四个：`owner`（全部权限）、`admin`（业务管理）、`member`（读写业务数据）、`viewer`（只读）。

旧 `StoreSettings` 的迁移映射：

| 现有字段 | 去向 | 说明 |
|---|---|---|
| `settings.currency` | `store_currency` + `region.currency_code` | 单币种升级为多币种；至少创建一条 `is_default` |
| `settings.timezone` | `store.timezone` | 平台扩展列 |
| `settings.language` | `store_locale.locale_code` | 若需要默认语言，建议显式加 `store.default_locale`，不要假设 Medusa `StoreLocale` 有 `is_default` |
| `settings.theme` | `store.metadata.theme` 或独立 `store_theme` 表 | 非 commerce 核心，不要放进核心字段 |
| `settings.notifications` | `store.metadata.notifications` 或平台设置表 | 非 commerce 核心 |
| `status` | `store.status` | 平台生命周期，不属于 Medusa Store |
| `domain` / `logo` | `store.domain` / `store.logo_url` | 平台扩展，保留为显式列 |

API 目标：

```http
GET /api/stores?limit=20&offset=0&order=created_at
```

```json
{
  "stores": [
    {
      "id": "store_01K...",
      "name": "Acme",
      "handle": "acme",
      "domain": "shop.acme.com",
      "status": "active",
      "default_region_id": "reg_01K...",
      "default_sales_channel_id": "sc_01K...",
      "default_location_id": "sloc_01K...",
      "supported_currencies": [
        { "currency_code": "usd", "is_default": true }
      ],
      "supported_locales": [
        { "locale_code": "en-US" }
      ],
      "metadata": {},
      "created_at": "2026-11-24T03:00:00.000Z",
      "updated_at": "2026-11-24T03:00:00.000Z"
    }
  ],
  "count": 1,
  "offset": 0,
  "limit": 20
}
```

单条：

```json
{ "store": { "id": "store_01K...", "name": "Acme", "...": "..." } }
```

### 4.3 Currency 与 Region（P0）

#### Currency

| 字段 | 类型 | 说明 |
|---|---|---|
| `code` | text PK | 小写 ISO 4217，如 `usd` |
| `symbol` | text | `$` |
| `symbol_native` | text | 本地符号 |
| `name` | text | `US Dollar` |
| `decimal_digits` | number default 0 | USD=2、JPY=0、KWD=3 |
| `rounding` | integer default 0 | 最小价格增量（minor units，如 5 = 5 分） |

建议启动时 seed ISO 4217；金额计算必须读 `decimal_digits`，禁止写死 2 位。

#### Region

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `reg_<ULID>` |
| `store_id` | text not null | **edgecart 增加** |
| `name` | text | 区域名 |
| `currency_code` | text | 该区域结算币种 |
| `automatic_taxes` | boolean default true | 自动计税 |
| `metadata` | TEXT (JSON) | 自定义 |
| `created_at/updated_at/deleted_at` | INTEGER (epoch ms) | 软删除 |

`region_country`（Medusa 原表名 `region_country`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | **edgecart 增加**；Medusa 用 `iso_2` 作全局 PK，多租户下不可行 |
| `store_id` | text not null | 租户 |
| `region_id` | text not null | 所属区域 |
| `iso_2` / `iso_3` / `num_code` | text | 国家编码 |
| `name` / `display_name` | text | 国家名 |
| `metadata` | TEXT (JSON) | 自定义 |

唯一约束：`(store_id, iso_2)`，保证同一 store 内一个国家只属于一个 region。

Region 的支付/履约 provider 关系用 link 表：

```sql
create table region_payment_provider (
  region_id text not null,
  provider_id text not null,
  primary key (region_id, provider_id)
);
create table region_fulfillment_provider (
  region_id text not null,
  provider_id text not null,
  primary key (region_id, provider_id)
);
```

API：

```http
GET /admin/regions
GET /admin/regions/:id
POST /admin/regions
POST /admin/regions/:id
DELETE /admin/regions/:id
GET /store/regions
```

`GET /store/regions` 是 storefront 启动时拿币种/国家的核心接口，必须要求 `x-publishable-api-key`。

### 4.4 Customer（P1，但 schema 建议 P0 一起建）

Medusa Customer 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `cus_<ULID>` |
| `company_name` | text null | B2B |
| `first_name` / `last_name` | text null | |
| `email` | text null | 可为空（guest customer） |
| `phone` | text null | |
| `has_account` | boolean default false | 是否注册账号 |
| `created_by` | text null | 后台创建人 |
| `metadata` | TEXT (JSON) | |
| `groups` | many-to-many | 客户分组 |
| `addresses` | hasMany | `customer_address` |

`customer_address` 字段：

`id`、`address_name`、`is_default_shipping`、`is_default_billing`、`company`、`first_name`、`last_name`、`address_1`、`address_2`、`city`、`country_code`、`province`、`postal_code`、`phone`、`metadata`、`customer_id`。

edgecart 关键决策：

- **不要复用 Better Auth `user` 作为 Customer**。`user` 是后台用户/平台账号；Customer 是买家身份。
- 增加 `store_id`，唯一约束建议 `(store_id, lower(email)) where deleted_at is null and email is not null`。Medusa 原约束是 `(email, has_account)` 部分唯一；多租户下必须把 `store_id` 加进去。若需要允许“guest + 注册账号同邮箱”，改为 `(store_id, lower(email), has_account)`，但要明确业务语义。
- 若要让 Customer 登录，增加 `auth_user_id text`（指向 Better Auth user），唯一约束 `(store_id, auth_user_id) where auth_user_id is not null`；不要让 Customer 直接存密码。
- API：
  - Admin：`GET/POST /admin/customers`、`GET/POST/DELETE /admin/customers/:id`
  - Store：`POST /store/customers`、`GET /store/customers/me`、`POST /store/customers/me`、地址 CRUD

### 4.5 Product 与 Catalog（P1）

#### Product

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `prod_<ULID>` |
| `store_id` | text not null | edgecart 增加 |
| `title` | text | 必填 |
| `handle` | text | URL handle；`(store_id, handle)` 唯一 |
| `subtitle` | text null | |
| `description` | text null | |
| `is_giftcard` | boolean default false | |
| `status` | enum | `draft` / `proposed` / `published` / `rejected`，默认 `draft` |
| `thumbnail` | text null | |
| `weight` / `length` / `height` / `width` | float null | |
| `origin_country` / `hs_code` / `mid_code` / `material` | text null | 跨境/履约 |
| `discountable` | boolean default true | |
| `external_id` | text null | ERP/CMS 外部 ID |
| `metadata` | TEXT (JSON) null | |
| `type_id` | text null | 商品类型 |
| `collection_id` | text null | 商品集合 |
| `created_at/updated_at/deleted_at` | INTEGER (epoch ms) | |

#### ProductVariant

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `variant_<ULID>` |
| `store_id` | text not null | |
| `product_id` | text not null | |
| `title` | text | |
| `sku` / `barcode` / `ean` / `upc` | text null | 各做 `(store_id, value)` 部分唯一 |
| `allow_backorder` | boolean default false | |
| `manage_inventory` | boolean default true | |
| `hs_code` / `origin_country` / `mid_code` / `material` | text null | |
| `weight` / `length` / `height` / `width` | float null | |
| `metadata` | TEXT (JSON) | |
| `variant_rank` | number default 0 | |
| `thumbnail` | text null | 2.11.2 起 |
| `created_at/updated_at/deleted_at` | INTEGER (epoch ms) | |

#### 其他 catalog 实体

| 实体 | 核心字段 | 备注 |
|---|---|---|
| `product_option` | `id`, `title`, `is_exclusive`, `metadata` | `is_exclusive` 2.16 起；全局 option 与产品专属 option 两种模式 |
| `product_option_value` | `id`, `option_id`, `value`, `rank`, `metadata` | `(option_id, value)` 唯一 |
| `product_image` | `id`, `product_id`, `url`, `rank`, `metadata` | |
| `product_category` | `id`, `name`, `description`, `handle`, `mpath`, `is_active`, `is_internal`, `rank`, `external_id`, `parent_category_id`, `metadata` | 树用 `mpath`；`(store_id, handle)` 唯一 |
| `product_collection` | `id`, `title`, `handle`, `external_id`, `metadata` | `(store_id, handle)` 唯一 |
| `product_tag` | `id`, `value`, `external_id`, `metadata` | `(store_id, value)` 唯一 |
| `product_type` | `id`, `value`, `external_id`, `metadata` | `(store_id, value)` 唯一 |

#### 跨模块 link 表

| Link 表 | 字段 | 用途 |
|---|---|---|
| `product_sales_channel` | `product_id`, `sales_channel_id` | 商品可见渠道 |
| `product_variant_price_set` | `variant_id`（唯一）, `price_set_id` | 变体价格集 |
| `product_variant_inventory_item` | `variant_id`, `inventory_item_id`, `required_quantity` default 1 | 变体库存项 |
| `product_variant_option` | `variant_id`, `option_value_id` | 变体选项值 |
| `product_category_product` | `product_id`, `category_id` | 商品分类 |
| `product_tags` | `product_id`, `tag_id` | 商品标签 |

**重要**：Medusa 的 ProductVariant 不直接存 `price`，价格在 Pricing 模块；Medusa Store API 默认字段**不包含**价格，必须显式传 `fields=+variants.calculated_price`（或 `*variants.calculated_price`）才返回计算价；`variants.prices` 也是显式允许字段。Admin API 默认返回 `variants[].prices`。**edgecart 决策：本轮不实现 `fields` 选择器，Store 商品列表直接返回 `variants[].calculated_price`；字段名对齐，选择机制不对齐。**

#### API 默认字段

Admin 商品列表默认字段（v2.23.0 `query-config.ts`）：

```text
id, title, subtitle, status, external_id, description, handle, is_giftcard,
discountable, thumbnail, collection_id, type_id, weight, length, height, width,
hs_code, origin_country, mid_code, material, created_at, updated_at, deleted_at,
metadata, *type, *collection, *options, *options.values, *tags, *images,
*variants, *variants.prices, variants.prices.price_rules.value,
variants.prices.price_rules.attribute, *variants.options, *variants.images,
*sales_channels
```

Store 商品列表默认字段：

```text
id, title, subtitle, description, handle, is_giftcard, discountable, thumbnail,
collection_id, type_id, weight, length, height, width, hs_code, origin_country,
mid_code, material, created_at, updated_at, *type, *collection, *options,
*options.values, *tags, *images, *variants, *variants.options
```

Store API 额外允许（Medusa 需要显式 `fields=+...` 才返回）：

```text
metadata, categories, status, external_id, deleted_at,
variants.calculated_price, variants.inventory_quantity, variants.manage_inventory,
variants.allow_backorder, variants.images, variants.thumbnail, variants.prices,
variants.inventory_items, ...
```

edgecart L1 不实现 `fields`，实施时把 `calculated_price`、`metadata`、`inventory_quantity` 等按固定 DTO 返回；不要为了“像 Medusa”而强制客户端传 `fields`。

### 4.6 Pricing（P1）

#### PriceSet / Price / PriceRule

| 实体 | 字段 | 说明 |
|---|---|---|
| `price_set` | `id`, `store_id`, `created_at/updated_at/deleted_at` | `pset_<ULID>`；变体通过 link 表关联 |
| `price` | `id`, `store_id`, `price_set_id`, `price_list_id`, `title`, `currency_code`, `amount`, `min_quantity`, `max_quantity`, `rules_count`, timestamps | `price_<ULID>` |
| `price_rule` | `id`, `store_id`, `price_id`, `attribute`, `value`, `operator`, `priority`, timestamps | `prule_<ULID>`；operator: `gte/lte/gt/lt/eq` |

金额语义（已确认决策：**最小货币单位 + 整数**）：

- `amount` 是整数最小单位。USD `$20.50` 存 `2050`；JPY `¥2050` 存 `2050`（0 位小数）。这是与 Medusa v2 major-unit decimal 的**有意偏差**，只对齐字段名，不对齐金额值。
- DB 用 `INTEGER`（SQLite 64-bit，Drizzle `integer()`）；不要用 `REAL`/`TEXT` 存金额。
- API 返回整数（`amount`、`unit_price`、`total`、`tax_total` 等全是 minor units）；在 API 文档里明确写 `"amount": 2050` = `$20.50`，客户端用 `10 ** currency.decimal_digits` 展示。
- 所有合计用整数相加；税费/折扣的百分比计算可以临时用 `Decimal`，最后 `roundMinor()` 到整数。
- `currency.decimal_digits` 只用于展示/换算，不用于存储精度；`rounding` 可定义最小价格增量（如 0.05 元）。
- 过滤价格区间（`$gte/$lte`）也使用 minor units。

#### PriceList

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `plist_<ULID>` |
| `store_id` | text not null | |
| `title` | text | |
| `description` | text | |
| `status` | enum | `active` / `draft`，默认 `draft` |
| `type` | enum | `sale` / `override`，默认 `sale` |
| `starts_at` / `ends_at` | INTEGER (epoch ms) null | |
| `rules_count` | number null | |
| `metadata` | TEXT (JSON) | |

`price_list_rule`：`id`, `store_id`, `price_list_id`, `attribute`, `value`（TEXT JSON）, timestamps。

API：`/admin/price-lists`、`/admin/price-lists/:id`、`/admin/prices`；Store 端通过 `GET /store/products?...&region_id=...` 直接返回计算价（L1 不实现 `fields`），不直接暴露 price set。

### 4.7 Inventory（P1）

| 实体 | 核心字段 | 说明 |
|---|---|---|
| `stock_location` | `id`, `store_id`, `name`, `address_id`, `metadata` | `sloc_<ULID>`；多仓 |
| `stock_location_address` | `id`, `company`, `address_1`, `address_2`, `city`, `country_code`, `province`, `postal_code`, `phone`, `metadata` | |
| `inventory_item` | `id`, `store_id`, `sku`, `origin_country`, `hs_code`, `mid_code`, `material`, `unit_of_measure`, `weight`, `length`, `height`, `width`, `requires_shipping`, `description`, `title`, `thumbnail`, `metadata`, timestamps | `iitem_<ULID>`；`(store_id, sku)` 唯一 |
| `inventory_level` | `id`, `store_id`, `inventory_item_id`, `location_id`, `stocked_quantity`, `reserved_quantity`, `incoming_quantity`, `metadata` | `ilev_<ULID>`；`(inventory_item_id, location_id)` 唯一 |
| `reservation_item` | `id`, `store_id`, `inventory_item_id`, `line_item_id`, `location_id`, `quantity`, `allow_backorder`, `raw_quantity`, `external_id`, `description`, `created_by`, `metadata` | `resitem_<ULID>` |

库存语义：

- `available_quantity = stocked_quantity - reserved_quantity`（Medusa 为计算字段）。
- 下单时创建 reservation；支付失败/取消时释放；发货时扣减 `stocked_quantity` 并释放 reservation。
- `variant.manage_inventory=false` 时不强校验库存；`allow_backorder=true` 时允许负卖。
- 所有库存写操作必须在事务内，且对 `inventory_level` 行加锁（`SELECT ... FOR UPDATE`）。

**edgecart 落地方式（D1 无行锁）**：`reserved_quantity` 由 `reservation_item` 上的 SQLite 触发器维护。`BEFORE INSERT` 在 `allow_backorder = 0` 且可用量不足时 `RAISE(ABORT, 'insufficient_stock')`，因此并发下超卖由数据库兜底；`AFTER INSERT` 增加预留，软删除/硬删除触发器释放预留。API 只允许设置 `stocked_quantity` / `incoming_quantity`，直接写 `reserved_quantity` 返回 400。

API：`/admin/inventory-items`、`/admin/inventory-items/:id/location-levels`、`/admin/stock-locations`、`/admin/reservations`。

### 4.8 Sales Channel 与 API Key（P0/P1）

#### SalesChannel

| 字段 | 类型 |
|---|---|
| `id` | text PK（`sc_<ULID>`） |
| `store_id` | text not null |
| `name` | text |
| `description` | text null |
| `is_disabled` | boolean default false |
| `metadata` | TEXT (JSON) |

#### ApiKey

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK（`apk_<ULID>`） | |
| `store_id` | text not null | |
| `token` | text | 建议只存哈希（配 `salt`），不存明文 |
| `salt` | text | |
| `redacted` | text | 列表展示用，如 `pk_...abcd` |
| `title` | text | |
| `type` | enum | `publishable` / `secret` |
| `last_used_at` | INTEGER (epoch ms) null | |
| `created_by` | text | |
| `revoked_by` / `revoked_at` | text / INTEGER (epoch ms) null | |

`publishable_api_key_sales_channel`：`api_key_id`, `sales_channel_id`。

Store 端鉴权流程：

1. 读 `x-publishable-api-key`。
2. 哈希 + salt 比对 `api_key`，要求 `type='publishable'` 且 `revoked_at is null`。
3. 通过 link 表确定允许的 sales channels。
4. 用 channel → store 解析租户；所有查询加 `store_id` 与 `sales_channel_id` 约束。
5. 更新 `last_used_at`（异步/采样，避免每请求写库）。

Admin 端：Better Auth JWT/cookie；secret API key 可选（L1 不做 Basic 兼容）。Medusa v2 已废弃 `x-medusa-access-token`，不要实现。

**edgecart 已实现（1.5）**：`services/api-keys.ts` 生成 `pk_` / `sk_` token，只存 SHA-256 哈希，明文仅在创建响应返回一次；`x-publishable-api-key` 中间件解析 key → active sales channels → store，不信任后台 session。没有 sales channel 的 store 在首次创建 key 时自动创建 "Default"。

### 4.9 Cart（P1）

#### Cart

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `cart_<ULID>` |
| `store_id` | text not null | |
| `region_id` | text null | |
| `customer_id` | text null | |
| `sales_channel_id` | text null | |
| `email` | text null | |
| `currency_code` | text | 小写 |
| `locale` | text null | BCP 47 |
| `metadata` | TEXT (JSON) null | |
| `completed_at` | INTEGER (epoch ms) null | 转订单时间 |
| `shipping_address_id` / `billing_address_id` | text null | |
| `created_at/updated_at/deleted_at` | INTEGER (epoch ms) | |

Cart 没有 `status` 字段；是否完成看 `completed_at`。

#### CartLineItem

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `cali_<ULID>` |
| `store_id` | text not null | |
| `cart_id` | text not null | |
| `title` | text | |
| `subtitle` / `thumbnail` | text null | |
| `quantity` | numeric | |
| `variant_id` / `product_id` | text null | |
| `product_title` / `product_description` / `product_subtitle` | text null | **快照** |
| `product_type` / `product_type_id` / `product_collection` / `product_handle` | text null | **快照** |
| `variant_sku` / `variant_barcode` / `variant_title` | text null | **快照** |
| `variant_option_values` | TEXT (JSON) null | **快照** |
| `requires_shipping` | boolean default true | |
| `is_discountable` / `is_giftcard` / `is_tax_inclusive` / `is_custom_price` | boolean | |
| `compare_at_unit_price` | integer null | minor units |
| `unit_price` | integer | minor units |
| `metadata` | TEXT (JSON) | |

**必须做快照**：商品改价/改名后，购物车里的行项目不能跟着变。Medusa 的做法就是把商品/变体字段复制到 line item。

#### CartAddress / CartShippingMethod

`cart_address`：`id`、`customer_id`、`company`、`first_name`、`last_name`、`address_1`、`address_2`、`city`、`country_code`、`province`、`postal_code`、`phone`、`metadata`。

`cart_shipping_method`：`id`、`store_id`、`cart_id`、`name`、`description`（TEXT JSON）、`amount`、`is_tax_inclusive`、`shipping_option_id`、`data`、`metadata`。

#### 调整行/税行

- `cart_line_item_adjustment`：`id`, `store_id`, `cart_id`, `item_id`, `code`, `promotion_id`, `amount`, `is_tax_inclusive`, `description`, `provider_id`, `metadata`
- `cart_line_item_tax_line`：`id`, `store_id`, `cart_id`, `item_id`, `description`, `code`, `rate`, `provider_id`, `tax_rate_id`, `data`, `metadata`
- `cart_shipping_method_adjustment` / `cart_shipping_method_tax_line`：同构，外键换 `shipping_method_id`

这些表即使 Phase 1 不做促销/税，也建议先建，否则后续加折扣/税要改购物车和订单的所有合计逻辑。

#### 合计字段

Medusa 的 Cart 合计是计算属性，不是数据库列：

`item_total`、`item_subtotal`、`item_tax_total`、`original_item_total`、`original_item_subtotal`、`original_item_tax_total`、`shipping_total`、`shipping_subtotal`、`shipping_tax_total`、`original_shipping_total`、`original_shipping_subtotal`、`original_shipping_tax_total`、`discount_total`、`discount_tax_total`、`gift_card_total`、`gift_card_tax_total`、`total`、`subtotal`、`tax_total`。

建议：**Phase 1 不落库，服务层用 SQL + 整数/显式舍入计算后拼进 DTO**，与 Medusa 的计算属性语义一致。若后续购物车列表性能不够，再加 1:1 `cart_totals` 投影表；不要一开始就散落 20 多个合计列。

**edgecart 已实现（1.5）**：`services/cart.ts` 在 `GET /api/store/carts/:id` 时计算全部合计；line item 快照商品/变体字段；加购按 active price list 的 `sale`/`override` 选择最低适用价（`override` 优先），Phase 1 不评估 price rules / price list rules。运费先支持手动 `name + amount`，shipping option 留到 Phase 2。`POST /api/store/carts/:id/complete` 尚未实现，留给 1.6。

#### API

```http
POST   /store/carts
GET    /store/carts/:id
POST   /store/carts/:id
POST   /store/carts/:id/line-items
POST   /store/carts/:id/line-items/:line_id
DELETE /store/carts/:id/line-items/:line_id
POST   /store/carts/:id/shipping-methods
POST   /store/carts/:id/promotions
POST   /store/carts/:id/taxes
POST   /store/carts/:id/customer
POST   /store/carts/:id/complete
POST   /store/payment-collections
```

`POST /store/carts/:id/complete` 是 checkout 的核心入口，必须实现幂等与事务。

### 4.10 Order（P1）

#### Order

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | `order_<ULID>` |
| `store_id` | text not null | |
| `display_id` | integer | **每个 store 自增**；用于人读订单号（SQLite 64-bit） |
| `custom_display_id` | text null | 自定义订单号，`(store_id, custom_display_id)` 唯一 |
| `region_id` / `customer_id` / `sales_channel_id` | text null | |
| `version` | number default 1 | 订单编辑/退货/换货的版本 |
| `status` | enum | `pending` / `completed` / `draft` / `archived` / `canceled` / `requires_action` |
| `is_draft_order` | boolean default false | |
| `email` | text null | |
| `currency_code` | text | |
| `locale` | text null | |
| `no_notification` | boolean null | |
| `metadata` | TEXT (JSON) | |
| `canceled_at` | INTEGER (epoch ms) null | |
| `shipping_address_id` / `billing_address_id` | text null | |
| `created_at/updated_at/deleted_at` | INTEGER (epoch ms) | |

`display_id` 不要用数据库全局 sequence；多租户下用 `store_sequence` 表在事务内 `UPDATE ... RETURNING`，保证每个 store 从 1 开始且不串号。

#### OrderAddress / OrderLineItem / OrderItem

`order_address`：`id`, `store_id`, `customer_id`, `company`, `first_name`, `last_name`, `address_1`, `address_2`, `city`, `country_code`, `province`, `postal_code`, `phone`, `metadata`。

`order_line_item`：与 `cart_line_item` 同构（商品/变体快照、`unit_price`、`compare_at_unit_price`、`is_tax_inclusive`、`is_discountable`、`is_giftcard`、`requires_shipping`、`metadata`），另有 `tax_lines`、`adjustments`。

`order_item`（版本化包装）：

| 字段 | 说明 |
|---|---|
| `id` | `orditem_<ULID>` |
| `order_id` | |
| `item_id` | 指向 `order_line_item` |
| `version` | default 1 |
| `unit_price` / `compare_at_unit_price` | 版本内价格快照 |
| `quantity` | |
| `fulfilled_quantity` / `delivered_quantity` / `shipped_quantity` | 履约进度 |
| `return_requested_quantity` / `return_received_quantity` / `return_dismissed_quantity` / `written_off_quantity` | 售后数量 |
| `metadata` | 版本级 metadata |

#### OrderSummary / OrderShippingMethod / OrderTransaction

- `order_summary`：`id`（`ordsum_`）、`store_id`、`order_id`、`version`、`totals` (TEXT JSON)。**必须按版本存**，退货/编辑时新增版本，不覆盖历史。
- `order_shipping_method`：`id`（`ordsm_`）、`name`、`description`、`amount`、`is_tax_inclusive`、`is_custom_amount`、`shipping_option_id`、`data`、`metadata`、税行/调整行。
- `order_shipping`：`id`（`ordspmv_`）、`order_id`、`version`、`shipping_method_id`。
- `order_transaction`：`id`（`ordtrx_`）、`order_id`、`version`、`amount`、`currency_code`、`reference`、`reference_id`。

#### OrderChange（P2，但表结构建议预留）

`order_change`：`id`（`ordch_`）、`order_id`、`return_id`、`claim_id`、`exchange_id`、`version`、`change_type`、`description`、`status`、`internal_note`、`created_by`、`requested_by/at`、`confirmed_by/at`、`declined_by/reason/at`、`canceled_by/at`、`carry_over_promotions`、`no_notification`、`metadata`；`order_change_action` 存具体动作。

如果没有 `version` + `order_change`，后续做退货/换货/编辑会非常痛苦；建议 P1 至少把 `version`、`order_summary`、`order_item` 的版本字段建好。

#### API 默认字段

Admin 订单列表默认：

```text
id, display_id, custom_display_id, status, version, summary, total, metadata,
locale, created_at, updated_at
```

Admin 订单详情额外：

```text
region_id, total, subtotal, tax_total, discount_total, discount_tax_total,
original_total, original_subtotal, original_tax_total, item_total, item_subtotal,
item_tax_total, original_item_total, original_item_subtotal, original_item_tax_total,
shipping_total, shipping_subtotal, shipping_tax_total, original_shipping_tax_total,
original_shipping_subtotal, original_shipping_total, credit_line_total,
credit_line_subtotal, credit_line_tax_total, *items, *credit_lines, *items.tax_lines,
*items.adjustments, *items.variant, *items.variant.product, *items.detail,
*shipping_address, *billing_address, *shipping_methods,
*shipping_methods.tax_lines, *shipping_methods.adjustments, *payment_collections,
*payment_collections.payments, *payment_collections.payments.refunds,
*payment_collections.payments.captures
```

API：`/admin/orders`、`/admin/orders/:id`、`/admin/orders/:id/fulfillments`、`/store/orders/:id`。

**edgecart 已实现（1.6）**：`POST /api/store/carts/:id/complete` 在一个 `db.batch()` 内条件完成 cart、写 order/order_line_item/order_item/order_summary/order_address/order_shipping_method/order_shipping、并按 variant 的 inventory item 创建 reservation。`order` 有 `(store_id, cart_id)` partial unique 防止重复下单；`Idempotency-Key` 命中后直接重放已保存的 order DTO。`display_id` 由 `store_sequence` upsert + RETURNING 分配，每个 store 独立。订单初始 `status = pending`，payment/fulfillment 留到 Phase 2。

### 4.11 Payment（P2）

| 实体 | 核心字段 | 说明 |
|---|---|---|
| `payment_collection` | `id`, `store_id`, `currency_code`, `amount`, `authorized_amount`, `captured_amount`, `refunded_amount`, `completed_at`, `status`, `metadata` | `pay_col_<ULID>`；status: `not_paid/awaiting/authorized/partially_authorized/canceled/failed/partially_captured/completed` |
| `payment_session` | `id`, `store_id`, `payment_collection_id`, `currency_code`, `amount`, `provider_id`, `data`, `context`, `status`, `authorized_at`, `metadata` | `payses_<ULID>`；status: `authorized/captured/pending/requires_more/error/canceled/pending_authorization` |
| `payment` | `id`, `store_id`, `payment_collection_id`, `payment_session_id`, `amount`, `currency_code`, `provider_id`, `data`, `metadata`, `captured_at`, `canceled_at` | `pay_<ULID>` |
| `capture` / `refund` | `id`, `payment_id`, `amount`, `reference`, `metadata` | 金额用 integer（minor units） |

关键设计：

- 支付 provider（Stripe 等）的网络调用**不要放在数据库事务里**。推荐顺序：事务内创建 `payment_collection` + `payment_session`（pending）→ 调 provider → webhook 确认 → 事务内更新状态、创建 `payment`/`capture`、推进订单。
- `payment_collection.status` 与 `order.status` 分开；订单的 `requires_action` 用于支付未完成。
- Webhook 必须幂等：用 provider event id 去重。

API：`/store/payment-collections`、`/store/payment-collections/:id/sessions`、`/admin/payments`、`/admin/payment-collections`、webhook 路由。

**edgecart 已实现（2.1）**：`payment_collection`/`payment_session`/`payment`/`capture`/`refund`/`payment_webhook_event` 已建表；provider 先实现 `manual`，`SUPPORTED_PAYMENT_PROVIDERS` 作为后续 Stripe 等适配器的白名单。Store 端路径为 `/api/store/payment-collections`、`/api/store/payment-sessions/:id/authorize`；管理端为 `/api/payment-collections`、`/api/payments`、`/api/payments/:id/capture|refund`。授权时写 `payment` 并累计 `authorized_amount`；capture/refund 用 `db.batch()` 同事务更新 `capture`/`refund` 与 collection 金额，并把订单的 `payment_status` 映射为 `authorized/partially_captured/captured/partially_refunded/refunded`，全额 capture 时订单 `status = completed`。Webhook 用 `(provider_id, event_id)` 唯一索引做幂等，返回 `duplicate: true`，`x-webhook-secret` 校验通过后才落库。金额均为整数 minor units；provider 网络调用仍未接入，Stripe 适配器留在后续迭代。

### 4.12 Fulfillment（P2）

| 实体 | 核心字段 |
|---|---|
| `fulfillment` | `id`, `store_id`, `location_id`, `packed_at`, `shipped_at`, `marked_shipped_by`, `created_by`, `delivered_at`, `canceled_at`, `data`, `requires_shipping`, `provider_id`, `shipping_option_id`, `delivery_address_id`, `metadata` |
| `fulfillment_item` | `id`, `fulfillment_id`, `item_id`, `quantity`, `metadata` |
| `fulfillment_label` | `id`, `fulfillment_id`, `tracking_number`, `tracking_url`, `label_url`, `metadata` |
| `fulfillment_address` | 与 order_address 同构 |
| `shipping_option` | `id`, `store_id`, `name`, `price_type`（`flat`/`calculated`）, `data`, `metadata`, `service_zone_id`, `shipping_profile_id`, `provider_id`, `shipping_option_type_id` |
| `service_zone` | `id`, `store_id`, `name`, `fulfillment_set_id`, `geo_zones`, `metadata` |
| `shipping_profile` | `id`, `store_id`, `name`, `type`, `metadata` |
| `shipping_option_type` | `id`, `store_id`, `label`, `description`, `code` |

API：`/admin/fulfillments`、`/admin/shipping-options`、`/admin/stock-locations`、`/store/shipping-options`。

**edgecart 已实现（2.2）**：新增 `fulfillment_set/service_zone/shipping_profile/shipping_option_type/shipping_option/shipping_option_price/fulfillment/fulfillment_item/fulfillment_label/fulfillment_address`，订单增加 `payment_status`/`fulfillment_status`，order line item DTO 暴露 `fulfilled/shipped/delivered/return_*` 数量。`shipping_option_price` 按 `(shipping_option_id, currency_code)`（region 为空）或 `(shipping_option_id, region_id)` 唯一，storefront 用 `/api/store/shipping-options?cart_id=` 按购物车币种/区域与 service zone 国家过滤并返回 `calculated_price`；购物车 `POST /shipping-methods` 可直接传 `shipping_option_id`，服务端解析价格与名称，订单快照保留 `shipping_option_id`。履约创建在一个 `db.batch()` 内写 fulfillment/items/labels/address，同时消费 reservation、把 `inventory_level.stocked_quantity` 扣减并写 `order_item.fulfilled_quantity`；ship/deliver 只推进 `shipped_quantity`/`delivered_quantity`，cancel 在未发货时恢复库存并重建 reservation。所有状态按订单行数量聚合为 `not_fulfilled/partially_* /fulfilled/shipped/delivered`。

### 4.13 Tax 与 Promotion（P2）

Tax：

| 实体 | 核心字段 |
|---|---|
| `tax_region` | `id`, `store_id`, `country_code`, `province_code`, `parent_id`, `provider_id`, `created_by`, `metadata` |
| `tax_rate` | `id`, `store_id`, `tax_region_id`, `rate`, `code`, `name`, `is_default`, `is_combinable`, `created_by`, `metadata` |
| `tax_rate_rule` | `id`, `tax_rate_id`, `reference`, `reference_id`, `created_by`, `metadata` |

Promotion：

| 实体 | 核心字段 |
|---|---|
| `promotion` | `id`, `store_id`, `code`, `is_automatic`, `is_tax_inclusive`, `limit`, `used`, `type`, `status`, `campaign_id`, `metadata` |
| `application_method` | `id`, `promotion_id`, `type`, `target_type`, `value`, `currency_code`, `max_quantity`, `buy_rules_min_quantity`, `apply_to_quantity`, `allocation`, `target_selection_strategy` |
| `promotion_rule` | `id`, `attribute`, `operator`, `values` |
| `campaign` | `id`, `store_id`, `name`, `description`, `campaign_identifier`, `starts_at`, `ends_at`, `budget` |

Phase 1 可以不做计算，但 **cart/order 的 `adjustments`/`tax_lines` 表要先建**，否则后续接入促销/税要重构合计链路。

**edgecart 已实现（2.4）**：新增 `campaign`/`promotion`/`application_method`/`promotion_rule`/`cart_promotion`。支持 code 与 automatic promotion、`percentage`/`fixed`、target `order`/`items`/`shipping_methods`、allocation `each`/`across`/`once`；rule 支持 `cart.subtotal`/`cart.total`/`cart.item_count`/`customer.id`/`currency_code` 及 `item.product_id`/`item.product_type_id`/`item.variant_id`/`shipping_option.id`，operator 为 `eq/ne/in/nin/gt/gte/lt/lte`。购物车读取时按手动 code 顺序、再按 automatic promotion 创建顺序叠加，折扣写入 line/shipping `adjustments`，税基先扣折扣再计税；`cart.promotions` 返回每个 promotion 的折扣金额。checkout 在同一 batch 内递增 `promotion.used` 与 campaign `budget_used`（`spend` 按金额、`usage` 按次数）。`buyget` 字段已保留但暂未实现购买条件计算。

**edgecart 已实现（2.7）**：新增 `audit_log` 与 `outbox_event`。全局中间件为每个请求生成/透传 `x-request-id` 并输出结构化 JSON 日志（method/path/status/duration/store/user），成功 mutation（排除 `/api/auth/*`）写审计行，actor 区分 `user`/`api_key`/`webhook`；订单创建/cancel/archive、payment authorized/captured/refunded、fulfillment created/shipped/delivered/canceled、order_change confirmed、return received/canceled 在各自事务 batch 内写 outbox 事件。`GET /api/health` 用一次 D1 查询检查数据库；`GET /api/audit-logs`、`GET /api/outbox-events`、`POST /api/outbox-events/drain` 提供查询与消费标记（真实投递可替换为 Cloudflare Queue）。

**edgecart 已实现（2.6）**：所有 GET 响应经 `fieldSelection` 中间件支持 `fields`：`a,b`、`*relation`、`relation.field`、`-field`；未知字段静默丢弃，`count/offset/limit` 始终保留。products/orders 列表新增 `buildFilterConditions`：`field[]` 数组、`field[$eq|$ne|$in|$nin|$gt|$gte|$lt|$lte|$like|$ilike]`，字符串/数字/日期（ISO 或 epoch ms）按列配置转换。本地化新增 `translation` 表与 `/api/translations`，storefront 在 `x-medusa-locale` 或 `locale` 参数存在时覆盖 product 的 `title/subtitle/description/handle` 和 variant `title`；未命中翻译时保持原值。

**edgecart 已实现（2.5）**：新增 `order_change`/`order_change_action`/`order_return`/`order_return_item`/`order_claim`/`order_claim_item`/`order_exchange`/`order_exchange_item`。退货/索赔/换货先创建 `requested` 状态的 order change；`POST /order-changes/:id/confirm` 在同一 batch 内把 `order.version` +1，并为受影响 `order_item` 写新版本行（增加 `return_requested_quantity`），旧版本行不改。return receive 逐项记录 `received_quantity`/`damaged_quantity`，按 fulfillment 的 `inventory_allocations` 恢复 `stocked_quantity`，超过 requested 数量直接 400。exchange 的 `additional_items` 在 confirm 时解析当前币种价格、创建新 `order_line_item` + `order_item` 版本行，并把金额累加到新的 `order_summary` 版本；退货/索赔不改历史 totals。decline/cancel 只允许未确认或未收货状态，取消已确认 return 时会再 +1 版本并回退 `return_requested_quantity`。

**edgecart 已实现（2.3）**：新增 `tax_region`/`tax_rate`/`tax_rate_rule`。税率按百分比存储（`8.25` = 8.25%）；tax region 用 `country_code + province_code` 解析，精确 province 优先于国家级 region。`tax_rate` 的 `is_default` 税率适用于全部 line item/运费；非默认税率只有在 `tax_rate_rule` 命中 `product/product_type/variant/shipping_option` 时才适用。可叠加（`is_combinable`）税率全部计入，不可叠加税率取最高一条。购物车读取时按 shipping address 实时计算税并返回 `tax_lines` 与 `tax_total`，checkout 把同一批 tax line 快照进订单表，金额仍为整数 minor units（按行四舍五入后求和）。API 为 `/api/tax-regions`、`/api/tax-rates`、`/api/tax-rate-rules`。

### 4.14 支撑表：Idempotency 与 Outbox（P1）

```sql
create table idempotency_key (
  id              text primary key,          -- idem_<ulid>
  store_id        text not null,
  key             text not null,             -- 客户端 Idempotency-Key
  request_path    text not null,
  request_method  text not null,
  request_hash    text,                      -- 可选：body hash，防止同 key 不同 body
  response_code   integer,
  response_body   text,                      -- JSON string
  recovery_point  text,
  locked_at       integer,
  created_at      integer not null default (unixepoch() * 1000),
  updated_at      integer not null default (unixepoch() * 1000)
);
create unique index uq_idempotency_store_key on idempotency_key (store_id, key, request_path);
```

Outbox（或 Cloudflare Queues）用于支付/履约/通知等跨系统副作用；不要在请求事务里直接调外部服务。

---

## 5. API 对齐明细

### 5.1 路径归属

| 目标 | 现在 | 建议（L1，不做 SDK 兼容） |
|---|---|---|
| Admin API | `apps/edgecart` 的 Hono，`basePath("/api")` | 保持 `/api`；内部按 `/api/admin/*` 分组即可，不需要改成 Medusa 的 `/admin` |
| Store API | storefront 页面 | 同一 Worker 的 `/api/*` 提供数据；`/store` 前缀留给公开 API 时再启用 |
| Auth | Better Auth 在 `/api/auth/*` | 保持 `/api/auth/*`；不做 `/auth/user/emailpass` 兼容别名 |
| 健康检查 | 无 | `/health` |

推荐 Hono 结构：

```ts
// packages/commerce/src/http/app.ts
export function createCommerceApp(opts: { basePath: "/api" | "/store" }) {
  const app = new Hono().basePath(opts.basePath);
  // ...
  return app;
}
```

`apps/edgecart` 用 TanStack Start 文件路由提供页面，`/api/$` server route 挂 Hono；业务逻辑在 `packages/commerce`。报告后文出现的 `/admin/*` 是管理端页面路由，`/api/*` 是数据接口。

### 5.2 列表/单条/删除响应

**列表**：

```json
{
  "stores": [],
  "count": 0,
  "offset": 0,
  "limit": 20
}
```

**单条**：

```json
{
  "store": { "id": "store_01K...", "name": "Acme" }
}
```

**删除**：

```json
{
  "id": "store_01K...",
  "object": "store",
  "deleted": true
}
```

### 5.3 分页、排序、字段选择

| 参数 | 行为 |
|---|---|
| `limit` | 最大返回数；按资源设默认值（商品 50、订单 20、区域 20、变体 50、行项目 100） |
| `offset` | 跳过条数；`page` 参数不再使用 |
| `order` | 字段名，前缀 `-` 表示降序；非法字段返回 400 |
| `fields` | **本轮不实现**；Phase 2 可选。DTO 直接返回固定字段集 |
| `q` | 对声明的 searchable 字段做搜索 |
| 其他过滤 | 字段名直接作为参数；数组用 `[]`；日期区间用 `$gte/$lte` |

Phase 1 实现建议：

- 只实现 `limit`、`offset`、`order`、`q` 和常用过滤；`fields` 选择器推迟到 Phase 2。
- 每个列表路由声明固定 DTO；不要直接把 Drizzle row 返回给客户端。
- 非法 `order` 返回 400；分页返回 `count/offset/limit`。
- 金额过滤参数使用 minor units；文档标注。

### 5.4 Metadata 合并语义

与 Medusa 一致：

- 顶层浅合并：只传要更新的 key，不会清掉其他 key。
- 空字符串删除该 key。
- 嵌套对象不做深合并：传 `{ theme: { primaryColor: "red" } }` 会整体替换 `theme`。
- 值支持 string/number/boolean/date/object/array。

### 5.5 错误契约

Medusa 错误响应：

```json
{
  "type": "invalid_data",
  "message": "title must be a string",
  "code": "invalid_request_error"
}
```

状态码映射：

| type | HTTP | 场景 |
|---|---|---|
| `invalid_data` | 400 | 参数校验失败 |
| `not_found` | 404 | 资源不存在 |
| `unauthorized` | 401 | 未登录/令牌无效 |
| `not_allowed` | 400 | 业务不允许 |
| `conflict` | 409 | 并发/幂等冲突 |
| `duplicate_error` | 422 | 唯一键冲突 |
| `payment_authorization_error` | 422 | 支付授权失败 |
| `database_error` | 500 | DB 错误 |
| `unknown_error` | 500 | 未分类错误 |

当前 `{ error: 'Unauthorized' }` 需要替换。建议在 `packages/commerce/src/http/errors.ts` 提供：

```ts
export class CommerceError extends Error {
  constructor(
    public type: ErrorType,
    message: string,
    public code?: string
  ) {
    super(message);
  }
}

export function errorBody(type: ErrorType, message: string, code?: string) {
  return { type, message, ...(code ? { code } : {}) };
}
```

Hono `onError` 统一捕获，避免每个路由重复写。

### 5.6 鉴权与租户解析

| 入口 | 鉴权 | 租户解析 |
|---|---|---|
| `/api/*`（管理端） | Better Auth JWT / cookie + `store_member` + role | JWT 用户 → `store_member` 校验 `x-store-id` 或 session 当前 store |
| `/store/*` | `x-publishable-api-key` + 可选 Customer Bearer JWT | publishable key → sales channel → store |
| `/api/auth/*` | Better Auth | 不涉及 commerce |
| webhook | provider 签名 | event → payment/order 的 `store_id` |

**不要**直接信任 `x-store-id`；必须查 `store_member`。Store API 不要使用后台 session。

### 5.7 CORS

当前：

```ts
allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
allowHeaders: ['Content-Type', 'Authorization'],
```

建议：

```ts
allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'], // 对齐 Medusa：更新用 POST
allowHeaders: [
  'Content-Type',
  'Authorization',
  'x-publishable-api-key',
  'x-medusa-locale',
  'Idempotency-Key',
  'x-store-id',
],
credentials: true,
```

多租户 storefront 的 origin 不能写死；用 `store.domain` 或 `store.metadata.allowedOrigins` 动态校验。

### 5.8 最小端点清单（Phase 1）

Admin（保持现有 `/api` 前缀）：

```text
GET/POST            /api/stores
GET/POST/DELETE     /api/stores/:id
GET/POST            /api/regions
GET/POST/DELETE     /api/regions/:id
GET                 /api/currencies
GET/POST            /api/products
GET/POST/DELETE     /api/products/:id
GET/POST            /api/products/:id/variants
GET/POST            /api/categories
GET/POST            /api/collections
GET/POST            /api/customers
GET/POST            /api/price-lists
GET/POST            /api/inventory-items
GET/POST            /api/stock-locations
GET/POST            /api/sales-channels
GET/POST            /api/api-keys
GET                 /api/orders
GET                 /api/orders/:id
```

Store：

```text
GET                 /store/products
GET                 /store/products/:id
GET                 /store/categories
GET                 /store/collections
GET                 /store/regions
POST                /store/carts
GET/POST            /store/carts/:id
POST/DELETE         /store/carts/:id/line-items
POST                /store/carts/:id/shipping-methods
POST                /store/carts/:id/payment-collections
POST                /store/carts/:id/complete
GET                 /store/orders/:id
POST/GET            /store/customers
GET/POST            /store/customers/me
```

---

## 6. 多租户与数据层设计

### 6.1 `store_id` 规则

- 所有**租户拥有的业务数据**加 `store_id text not null references store(id)`：product、variant、category、collection、price、price_list、inventory_item、stock_location、customer、cart、order、payment_collection、fulfillment、promotion、tax_region、api_key 等。
- **全局参考数据**不加：`currency`、ISO country 字典。
- `region` 属于 store；`region_country` 通过 `region_id` + `store_id` 双约束。
- 所有查询必须带 `store_id`；建议 repository 层强制要求 `storeId` 参数，避免漏写。

### 6.2 唯一索引矩阵

| 实体 | Medusa 全局唯一 | edgecart 多租户唯一 |
|---|---|---|
| Product | `handle` | `(store_id, handle)` where `deleted_at is null` |
| Variant | `sku` / `barcode` / `ean` / `upc` | `(store_id, sku)` 等，均 partial |
| Category | `handle` | `(store_id, handle)` |
| Collection | `handle` | `(store_id, handle)` |
| Customer | `(email, has_account)` | `(store_id, lower(email))` 或 `(store_id, lower(email), has_account)` |
| Order | `custom_display_id` | `(store_id, custom_display_id)` |
| Promotion | `code` | `(store_id, code)` |
| PriceList | 无 | `(store_id, title)` 可选 |
| ApiKey | `token` | `(store_id, token)` 或全局 token（推荐全局，token 本身足够随机） |

Drizzle 示例：

```ts
import { sql } from "drizzle-orm";
import { uniqueIndex } from "drizzle-orm/sqlite-core";

export const productStoreHandleUnique = uniqueIndex("uq_product_store_handle")
  .on(product.storeId, product.handle)
  .where(sql`deleted_at is null`);
```

### 6.3 ID 生成

统一：

```ts
import { ulid } from "ulid";

export const newId = (prefix: string) => `${prefix}_${ulid()}`;
```

建议的 prefix 表：

```text
store, stocur, stloc, stmem, reg, cus, cuaddr, prod, variant, opt, optval, img,
pcat, pcol, ptag, ptyp, pset, price, prule, plist, plrule, iitem, ilev,
resitem, sloc, sc, apk, cart, cali, caaddr, casm, order, orditem, ordli,
ordsum, ordaddr, ordsm, ordspmv, ordtrx, ordch, pay_col, payses, pay,
ful, so, sp, serzo, txr, txrule, promo, camp, idem
```

已确认：现有 auth ID（`usr-<uuidv7>`、`sess-...` 等）**保持不变，不迁移**；新 commerce 表用 `prefix_ULID`。`store_member.user_id` 只存 `text` 外键值，不假设 ID 格式，也不做跨格式解析。

### 6.4 金额与 minor units

```ts
import Decimal from "decimal.js";

/**
 * 最小货币单位：USD 分、JPY 元。
 * DB: INTEGER（SQLite 64-bit）；API: number。
 * 金额安全范围远小于 Number.MAX_SAFE_INTEGER（9e15），
 * 如未来出现超大金额，改用 string 传输。
 */
export type Minor = number;

export function toMinor(amount: string | number, decimalDigits: number): Minor {
  return new Decimal(amount)
    .times(new Decimal(10).pow(decimalDigits))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

export function fromMinor(minor: Minor, decimalDigits: number): string {
  return new Decimal(minor)
    .div(new Decimal(10).pow(decimalDigits))
    .toFixed(decimalDigits);
}

/** 税费/折扣百分比计算后，统一取整到最小单位 */
export function roundMinor(value: Decimal): Minor {
  return value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}
```

规则：

- 数据库 `INTEGER`，存整数 minor units；不要存 `20.5`。
- API 返回整数；API 文档必须标注“minor units”，避免客户端当成美元。
- 税费/折扣：`amountMinor * rate` 用 `Decimal` 算，`roundMinor()` 后参与整数合计。
- 不要用 `Number()` 做小数金额累加；整数加法和显式舍入是唯一路径。
- 汇率/多币种转换单独做 `exchange_rate` 表，Phase 2 再引入；换算结果同样落到 minor units。

### 6.5 事务与 checkout

D1 不支持交互式事务，`POST /store/carts/:id/complete` 推荐流程：

```text
1. 校验 Idempotency-Key（唯一致命，冲突则返回已有订单）
2. 读取 cart、line items、地址、shipping method、payment collection
3. 校验 cart.completed_at is null
4. 读取 inventory_level，校验 available_quantity
5. 生成 order.display_id（store_sequence）与所有 ID
6. 用 db.batch([...]) 原子写入：
   - 条件更新 cart.completed_at（WHERE completed_at IS NULL）
   - 创建 reservation_item
   - 创建 order + order_line_item + order_item + order_summary
   - 创建 payment_collection（如需）
   - 写 outbox_event（order.created）
7. batch 失败/唯一冲突：回滚，返回冲突或已有订单
8. 事务外触发支付/通知
```

并发控制：

- 给 `order` 加 `(store_id, cart_id)` 唯一约束；重复 checkout 由唯一约束兜底。
- 库存扣减用条件更新/唯一 reservation，不能依赖“读后写”的行锁。
- 高并发 checkout 建议按 cart 或 store 用 Durable Object 串行化；D1 `batch()` 只保证一批语句原子，不提供 `SELECT ... FOR UPDATE`。
- 支付 provider 调用放在 batch 之外；订单可先进入 `requires_action`，webhook 后再转 `completed`。

### 6.6 `display_id` 每个 store 独立

```sql
create table store_sequence (
  store_id text not null,
  name     text not null,
  value    integer not null default 0,
  primary key (store_id, name)
);

-- 事务内
update store_sequence
set value = value + 1
where store_id = $1 and name = 'order_display_id'
returning value;
```

创建 store 时插入 `order_display_id` 行；不要用全局 `bigserial`。

### 6.7 软删除

- 所有可删除实体加 `deleted_at`。
- 唯一索引一律 `where deleted_at is null`。
- 删除接口做软删除；`GET` 默认过滤 `deleted_at is null`；后台可通过 `with_deleted=true` 查询（Medusa 部分路由支持）。
- 恢复接口可选：`POST /admin/<resource>/:id/restore`。

### 6.8 Drizzle 目录建议

```text
apps/edgecart/                      # 单 Worker：页面 + /api/* + Better Auth
  src/
    routes/                         # TanStack Router 文件路由
      __root.tsx
      index.tsx                     # storefront
      admin.tsx                     # admin layout + auth guard
      admin/index.tsx
      admin/stores.tsx
      api/$.ts                      # Hono 挂载点
    components/ui/                  # shadcn（Base UI）
    server/                         # Hono routers + middlewares + D1 client
    db/schemas/betterauth.ts        # Better Auth CLI 生成
    styles.css
  drizzle/migrations/

packages/commerce/
  src/
    common/
      id.ts
      money.ts
      errors.ts
      pagination.ts
      metadata.ts
    schema/
      store.ts
      currency.ts
      region.ts
      customer.ts
      catalog.ts
      pricing.ts
      inventory.ts
      sales-channel.ts
      api-key.ts
      cart.ts
      order.ts
      payment.ts
      fulfillment.ts
      tax.ts
      promotion.ts
      idempotency.ts
      index.ts
    dto/
      store.ts
      product.ts
      cart.ts
      order.ts
      ...
    services/
      store.ts
      cart.ts
      checkout.ts
      order.ts
      pricing.ts
      inventory.ts
    http/
      app.ts
      errors.ts
      middlewares/
        require-store.ts
        publishable-key.ts
      routes/
```

`apps/edgecart` 只做适配层（TanStack Start 路由 + Hono + Cloudflare binding），业务逻辑在 `packages/commerce`。

### 6.9 Cloudflare D1 注意事项

- D1 没有连接池；`drizzle(env.DB)` 在 isolate 内缓存即可，每个请求直接复用 binding。
- D1 **不支持交互式事务**：多语句写操作用 `db.batch()`；需要“读-判断-写”的流程用唯一约束、乐观锁或 Durable Object 串行化。
- D1 单库写入有吞吐上限；把 checkout/库存扣减集中到少量写路径，避免每请求多次写。
- 不要跨外部 API 调用持有写批次；支付/通知用 outbox + Queues/Cron。
- 购物车过期/库存预留过期可以用 Cron Trigger 或 Durable Object alarm；不要依赖请求触发。
- 多租户 + 多 region 的 tax/price 计算是 CPU 热点，必要时缓存 currency/region 配置到 KV，但金额计算仍在服务端。

---

## 7. 分阶段修复计划

### Phase 0：契约与租户基础（P0，约 3-4 天，含 D1/auth 迁移）

| # | 任务 | 产出 | 验收 |
|---|---|---|---|
| 0.1 | 新增 `packages/commerce`，放 ID/金额（minor units）/错误/分页工具 | `common/*` | 单元测试通过 |
| 0.2 | 新增 `store` / `store_currency` / `store_locale` / `store_member` schema 与 D1 迁移 | Drizzle SQLite schema + SQL | `wrangler d1 migrations apply` 成功；唯一索引生效 |
| 0.3 | 新增 `currency` / `region` / `region_country` + 币种种子 | 同上 + seed SQL | 种子币种可查；region 归属 store |
| 0.4 | 重写 Store API（保持 `/api/stores`） | CRUD + `count/offset/limit` + 错误 | 契约测试：list/single/create/update/delete/404 |
| 0.5 | 加 `requireStore` 中间件与租户隔离 | 每个查询带 `store_id` | 跨 store 读取返回 404 |
| 0.6 | 修正前端 hooks 契约 | `use-stores.ts` | 列表、创建、更新、删除全部工作 |
| 0.7 | CORS/错误/ID 规范落地 | `server/app.ts`、`packages/commerce/common/errors.ts` | 浏览器预检通过；错误 shape 正确 |
| 0.8 | API key / sales channel schema（可先不接 UI） | `api_key`、`sales_channel` | storefront 鉴权可用 |
| 0.9 | Better Auth schema 由 CLI 生成 | `better-auth generate` + `drizzleAdapter(..., "sqlite")` | 登录/注册/验证邮件跑通 |

### Phase 1：Catalog + Pricing + Inventory + Customer + Cart + Order（P1，约 7-10 天）

| # | 任务 | 验收 |
|---|---|---|
| 1.1 ✅ | Product/Variant/Option/Image/Category/Collection/Tag/Type schema + Admin CRUD | 商品可创建、查询、软删除 |
| 1.2 ✅ | PriceSet/Price/PriceList schema + Admin CRUD | 变体可挂价格（币种范围按决策 5 待定）；`calculated_price` 留到 1.7 |
| 1.3 ✅ | InventoryItem/Level/Reservation + StockLocation | 库存可调、可预留、可释放 |
| 1.4 ✅ | Customer/Address schema + Admin/Store API | 顾客可创建、地址可管理 |
| 1.5 ✅ | Cart/LineItem/Address/ShippingMethod + Store API | 加购、改数量、算合计 |
| 1.6 ✅ | Order/OrderItem/OrderSummary/OrderTransaction + checkout | 购物车可转订单；合计正确；幂等 |
| 1.7 ✅ | Store 商品列表（`calculated_price`） | storefront 可拿区域价 |
| 1.8 ✅ | 契约测试 + 并发测试 + 金额测试 | 见第 9 节 |

### Phase 2：Payment + Fulfillment + Tax + Promotion + 售后（P2，约 2-3 周）

| # | 任务 | 验收 |
|---|---|---|
| 2.1 ✅ | PaymentCollection/Session/Payment + manual provider | 支付、webhook、退款闭环 |
| 2.2 ✅ | Fulfillment/ShippingOption/ServiceZone/ShippingProfile | 发货、物流单号、履约状态 |
| 2.3 ✅ | TaxRegion/TaxRate + 自动计税 | 区域税可算 |
| 2.4 ✅ | Promotion/ApplicationMethod/Rule/Campaign | 折扣可叠加/上限 |
| 2.5 ✅ | OrderChange/Return/Claim/Exchange + 版本 | 退货/换货不破坏历史 |
| 2.6 ✅ | `fields` 嵌套、过滤操作符、本地化 | SDK/客户端可用 |
| 2.7 ✅ | 审计、outbox、监控 | 可观测 |

---

## 8. 风险与待决策

### 8.1 风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| 只对齐字段名、不对齐语义 | 客户端以为兼容，实际金额/状态/合计不一致 | 以 Medusa 的 field allowlist + 契约测试为准；金额/状态写 ADR |
| 多租户唯一索引漏加 `store_id` | 跨店数据串/唯一冲突 | schema review + 自动化 lint（检查所有 unique index 是否含 `store_id`） |
| 软删除 + 唯一索引冲突 | 删除后无法重建同 handle/SKU | 所有唯一索引带 `where deleted_at is null` |
| `display_id` 用全局 sequence | 订单号跨店泄露业务量/不连续 | `store_sequence` 按 store 自增 |
| 金额用 JS number/浮点 | 0.1+0.2 类误差；税费/折扣错 | minor unit 整数 + D1 `INTEGER` + 显式舍入 + 属性测试 |
| checkout 并发重复提交 | 重复订单/重复扣库存 | `SELECT FOR UPDATE` + `Idempotency-Key` + 唯一约束 |
| 支付调用放在数据库事务内 | 长事务、连接耗尽、状态不一致 | 事务外调用 + webhook + outbox |
| Better Auth user 当 Customer | 买家与后台权限混淆 | 独立 `customer` + `store_member` |
| CORS/header 不匹配 | storefront 请求被浏览器拦截 | 统一 header 白名单 + e2e |
| D1 无交互事务/写入吞吐 | checkout 并发、复杂写入受限 | `batch()` + 唯一约束 + Durable Object 串行化；集中写路径 |
| Auth schema 变更 | 升级 Better Auth 后生成内容会变 | 重新运行 `pnpm ba:generate` + `pnpm db:generate`，review 迁移后再 apply |
| 直接追 `develop` | 字段随版本变化 | pin v2.23.0，升级走 ADR + 迁移 |

### 8.2 已确认决策与剩余问题

已确认（2026-11-24）：

1. **兼容目标**：L1 字段语义对齐，不做 Medusa JS SDK 兼容；不实施 `/admin`/`/store` SDK 兼容层、Bearer/Basic、`fields` 选择器。
2. **ID 迁移**：现有 auth ID 保持不变（`usr-<uuidv7>` 等）；commerce 新表用 `prefix_ULID`。
3. **多租户隔离**：应用层 `store_id` 强制；不使用数据库 RLS。
4. **金额语义**：最小货币单位 + 整数（USD `$20.50` → `2050`；JPY `¥2050` → `2050`）；API 返回整数；与 Medusa 金额值不兼容，只对齐字段名。
5. **数据库**：Cloudflare D1（SQLite）；commerce 与 Better Auth 共用；写操作用 `batch()`，不依赖交互事务。

仍需确认：

6. **多币种**：Phase 1 是否只支持单币种/单 region，还是直接多币种？建议 schema 支持多币种，UI 先单币种。
7. **Sales Channel**：是否真的需要多渠道（web/pos/marketplace），还是只作为 publishable key 的 scope？如果只需要单 storefront，可以简化 UI 但保留表。
8. **订单版本/售后**：Phase 1 是否要支持订单编辑/退货？建议至少保留 `version`/`order_summary`，功能可以 P2。
9. **Payment provider**：首个 provider 是 Stripe 吗？是否要支持手动付款/银行转账？
10. **本地化**：商品/区域是否需要翻译？如果要，`supported_locales` + translation 表尽早建。
11. **Storefront 数据访问**：单 Worker 内页面 loader 直连 D1 读，写继续走 `/api/*` 的 service 层；不建议页面直接写库。

---

## 9. 验收清单

### 9.1 契约测试

- [x] `GET /api/stores` 返回 `{ stores, count, offset, limit }`，字段 snake_case。
- [x] `GET /api/stores/:id` 返回 `{ store }`；不存在返回 404 `not_found`。
- [x] `POST /api/stores` 创建成功；重复 handle 返回 422 `duplicate_error`。
- [x] `POST /api/stores/:id` 更新成功（不是 PUT）。
- [x] `DELETE /api/stores/:id` 返回 `{ id, object: "store", deleted: true }`。
- [x] 错误响应包含 `type/message`，状态码符合 5.5。
- [x] 非法 `order` 返回 400。
- [x] 列表默认返回固定 DTO；Phase 2 后 `fields` 可按需裁剪。
- [x] `metadata` 浅合并、空字符串删除、嵌套整体替换。

自动化：`pnpm test`（Node 内置 test runner，13 个用例）覆盖金额/税费舍入、metadata 语义、ID、错误映射、分页校验、SQLite 部分唯一索引、`display_id` 序列和 reservation 触发器；HTTP 层契约已通过本地 D1 上的 e2e 脚本验证。

### 9.2 租户隔离

- [x] Store A 的用户无法通过 `GET /api/stores/:id` 读取 Store B。
- [x] 所有列表默认只返回当前 store 数据。
- [x] 跨 store 的 `variant_id` 不能加入当前 store 的 cart。
- [x] publishable key 只能访问绑定的 sales channel。

（e2e 已用两个 store 交叉请求验证 payments/fulfillments/returns/order-changes/shipping-options 均返回 404。）

### 9.3 金额、D1 与库存

- [x] `wrangler d1 migrations apply` 成功；`currency` 种子可查（至少 38 条）。
- [x] `store` / `store_currency` / `region` / `region_country` 的 partial unique index 生效。
- [x] `$20.50` 存储为 `2050`，API 返回 `2050`；JPY `¥2050` 返回 `2050`。
- [x] USD（2 位）、JPY（0 位）、KWD（3 位）的展示/换算正确。
- [x] 税费/折扣百分比计算后按最小单位显式舍入，100 次计算无浮点漂移。
- [x] API 文档明确标注金额字段为 minor units。
- [x] 并发 checkout 只生成一个订单。
- [x] 库存不足时 checkout 失败且不产生订单/预留。
- [x] 取消/支付失败释放 reservation。

（`partial unique index`、`display_id` 序列和 reservation 触发器已用 Node `node:sqlite` 在 `tests/totals-d1.test.ts` 复现；并发 checkout/库存不足通过本地 D1 e2e 验证。）

### 9.4 订单

- [x] 同一 store 的 `display_id` 从 1 单调递增（允许因事务回滚出现空洞）；不同 store 互不影响。
- [x] `order_summary.totals` 与 cart 合计一致。
- [x] `Idempotency-Key` 重放返回同一订单，不重复扣库存。
- [x] 订单软删除后不出现在列表，但 `with_deleted=true` 可查。

（`POST /api/orders/:id/cancel` 释放 reservation 并置为 `canceled`；`POST /api/orders/:id/archive` 归档 completed/canceled；`DELETE /api/orders/:id` 为 admin 软删除，仅允许 `canceled`/`archived` 且无 active reservation 的订单；`with_deleted=true` 也仅 admin 可用，历史行不物理删除。）

---

## 10. 参考

### 10.1 Medusa 版本与文档

- Medusa v2.23.0 release（2026-11-20）：`https://github.com/medusajs/medusa/releases/tag/v2.23.0`
- 源码 commit：`6369161c5ee22c1ffc92859838d6e72b54de3fc4`
- Commerce Modules 索引：`https://docs.medusajs.com/resources/commerce-modules`
- Store API 总览（鉴权、fields、分页、metadata）：`https://docs.medusajs.com/api/store`
- Admin API 总览：`https://docs.medusajs.com/api/admin`
- 错误处理：`https://docs.medusajs.com/learn/fundamentals/api-routes/errors`
- Product 数据模型：`https://docs.medusajs.com/resources/references/product/models/Product`
- Pricing 概念：`https://docs.medusajs.com/resources/commerce-modules/pricing/concepts`
- Order 概念：`https://docs.medusajs.com/resources/commerce-modules/order/concepts`

### 10.2 本报告直接引用的源码文件

| 模块 | 路径（medusajs/medusa@develop） |
|---|---|
| ID | `packages/core/utils/src/common/generate-entity-id.ts` |
| Store | `packages/modules/store/src/models/store.ts`、`currency.ts`、`locale.ts` |
| Currency/Region | `packages/modules/currency/src/models/currency.ts`、`packages/modules/region/src/models/region.ts`、`country.ts` |
| Customer | `packages/modules/customer/src/models/customer.ts`、`address.ts` |
| Product | `packages/modules/product/src/models/product.ts`、`product-variant.ts`、`product-option.ts`、`product-option-value.ts`、`product-category.ts`、`product-collection.ts` |
| Pricing | `packages/modules/pricing/src/models/price.ts`、`price-set.ts`、`price-rule.ts`、`price-list.ts` |
| Inventory | `packages/modules/inventory/src/models/inventory-item.ts`、`inventory-level.ts`、`reservation-item.ts`、`packages/modules/stock-location/src/models/stock-location.ts` |
| Cart | `packages/modules/cart/src/models/cart.ts`、`line-item.ts`、`address.ts`、`shipping-method.ts` |
| Order | `packages/modules/order/src/models/order.ts`、`order-item.ts`、`line-item.ts`、`order-summary.ts`、`address.ts`、`shipping-method.ts`、`order-shipping-method.ts`、`transaction.ts`、`order-change.ts` |
| Payment | `packages/modules/payment/src/models/payment.ts`、`payment-collection.ts`、`payment-session.ts` |
| Fulfillment | `packages/modules/fulfillment/src/models/fulfillment.ts`、`shipping-option.ts` |
| Sales Channel / API Key | `packages/modules/sales-channel/src/models/sales-channel.ts`、`packages/modules/api-key/src/models/api-key.ts` |
| Promotion / Tax | `packages/modules/promotion/src/models/promotion.ts`、`packages/modules/tax/src/models/tax-rate.ts` |
| 状态枚举 | `packages/core/utils/src/order/status.ts`、`payment/payment-collection.ts`、`payment/payment-session.ts`、`product/enums.ts`、`pricing/price-list.ts`、`pricing/enums.ts` |
| API 字段 | `packages/medusa/src/api/admin/products/query-config.ts`、`admin/orders/query-config.ts`、`admin/customers/query-config.ts`、`admin/stores/query-config.ts`、`admin/regions/query-config.ts`、`store/products/query-config.ts`、`store/carts/query-config.ts` |

### 10.3 本仓库相关文件

- `apps/edgecart/src/db/schemas/betterauth.ts`
- `apps/edgecart/src/db/schemas/utils.ts`
- `apps/edgecart/src/types/store.ts`
- `apps/edgecart/src/server/stores.ts`
- `apps/edgecart/src/server/app.ts`
- `apps/edgecart/src/server/middlewares/session.ts`
- `apps/edgecart/src/hooks/use-stores.ts`
- `apps/edgecart/drizzle/migrations/0000_blue_post.sql`（D1 SQLite，auth + commerce）
- `apps/edgecart/drizzle/migrations/9999_seed_currencies.sql`


---

> 说明：Medusa 的字段与 API 行为以 v2.23.0 源码/文档为准；`develop` 分支仍可能变化。落地时建议把本报告第 4/5 节转成契约测试，升级 Medusa 基线时只更新测试与字段白名单，不直接追分支。
