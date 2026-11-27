# packages/commerce 物理拆包实施方案（v2）

> 日期：2026-11-27
> 状态：已实施（2026-11-27），实施结果见 §13
> 决策：直接做方案 B；9 个包划分通过；保留 `@edgecart/commerce` 兼容门面；大文件拆分纳入本次范围，`pricing.ts` 与 `inventory.ts` 一并拆分
> 范围：包划分、导出契约、包内文件拆分；业务行为、D1 schema、事务边界零变化

## 0. 结论

按“先物理拆包、再拆文件”的两段式实施：

1. **第一段（机械迁移）**：把 `packages/commerce` 的 27 个 service 文件和
   common/schema/dto 按依赖分层迁到 9 个 workspace 包，保留 `@edgecart/commerce`
   作为兼容门面。纯 `git mv` + import 改写，不改任何逻辑。
2. **第二段（文件细分）**：在已拆好的包内，把 6 个超过 2k 行的文件按用例拆成
   多个文件，仍然只移动代码和导出，不改行为。

每个提交都必须全绿；拆包顺序按依赖从下到上，任何中间状态都不出现包级循环。
预计 6–7 个工作日。

## 1. 现状与硬约束

### 1.1 现状量化

- `services/` 27 个文件、27,236 行；6 个文件超过 2k 行：

  | 文件 | 行数 |
  |---|---:|
  | `order-change.ts` | 3,231 |
  | `payment.ts` | 2,645 |
  | `fulfillment.ts` | 2,299 |
  | `promotion.ts` | 2,260 |
  | `order.ts` | 2,250 |
  | `catalog.ts` | 2,107 |

- 实测 service 间 import 边（无环）：

  ```text
  api-keys            -> sales-channels
  catalog             -> inventory, pricing
  cart                -> catalog, currency, customer, customer-group, pricing,
                         promotion, sales-channels, tax
  fulfillment         -> cart, observability
  order               -> cart, observability, payment-provider, payment-reconcile
  order-change        -> customer-group, observability, payment, payment-provider,
                         pricing, tax
  payment             -> cart, observability, order, payment-provider,
                         payment-reconcile
  payment-reconcile   -> payment-provider
  pricing             -> currency
  region              -> currency
  storefront          -> catalog, currency, customer-group, region, translation
  storefront-config   -> api-keys, storefront
  ```

- 测试：24 个文件共 45 处引用 `packages/commerce/src/*`，其中 **16 处**
  已经是 `src/index.ts`（门面），**29 处**是深路径（common/db/dto/schema/services）。
- 应用与 worker：49 个 app 文件、1 个 outbox worker 文件只 import
  `@edgecart/commerce` 门面；2 个文件使用 `@edgecart/commerce/currency` 子路径。

### 1.2 不可动摇的约束

1. **schema 只能有一份**：所有表定义留在 core；外键互引（`payment` ↔ `order`）
   和迁移历史不允许按业务拆开。app 的 `src/db/schemas/index.ts` 继续经由
   `@edgecart/commerce/schema` 导出同一批表对象。
2. **事务边界不移动**：结账、捕获、退款、取消依赖同一个 D1 batch 的原子性；
   拆包只移动代码，不把 batch 改成跨服务调用。
3. **DTO 初期不拆**：`dto/` 全部留在 core，避免 `order` DTO 依赖 `cart` totals
   时出现跨包循环。
4. **行为零变化**：所有提交只做移动、重命名、导出和 import 改写；不改 SQL、
   不改状态机、不改错误码。
5. **循环破解点固定**：`payment-provider`、`payment-reconcile` 放 core；
   `order-changes` 单独成包，位于 `payments` 之上。

## 2. 目标包结构

### 2.1 9 个包 + 1 个门面

```text
packages/
  commerce-core/              # @edgecart/commerce-core
  commerce-sales/             # @edgecart/commerce-sales
  commerce-catalog/           # @edgecart/commerce-catalog
  commerce-observability/     # @edgecart/commerce-observability
  commerce-cart/              # @edgecart/commerce-cart
  commerce-storefront/        # @edgecart/commerce-storefront
  commerce-orders/            # @edgecart/commerce-orders
  commerce-payments/          # @edgecart/commerce-payments
  commerce-order-changes/     # @edgecart/commerce-order-changes
  commerce/                   # @edgecart/commerce（兼容门面，保留）
```

| 包 | 迁入内容 | workspace 依赖 | 第三方依赖 |
|---|---|---|---|
| `commerce-core` | `common/*`、`db.ts`、`schema/*`、`dto/*`、`services/currency.ts`、`services/payment-provider.ts`、`services/payment-reconcile.ts` | — | `decimal.js`、`drizzle-orm`、`ulid` |
| `commerce-sales` | `store`、`sales-channels`、`api-keys`、`customer`、`customer-group`、`region`、`tax`、`promotion` | core | `drizzle-orm` |
| `commerce-catalog` | `catalog`、`categories`、`collections`、`pricing`、`translation`、`inventory` | core | `drizzle-orm` |
| `commerce-observability` | `observability`、`webhook`、`email` | core | `drizzle-orm` |
| `commerce-cart` | `cart` | core、catalog、sales | `drizzle-orm` |
| `commerce-storefront` | `storefront`、`storefront-config` | core、catalog、sales | `drizzle-orm` |
| `commerce-orders` | `order`、`fulfillment` | core、cart、observability | `drizzle-orm` |
| `commerce-payments` | `payment` | core、cart、orders、observability | `drizzle-orm` |
| `commerce-order-changes` | `order-change` | core、catalog、sales、observability、payments | `drizzle-orm` |
| `commerce`（门面） | 仅 `src/index.ts`、`src/schema.ts`、`src/currency.ts` shim | 以上全部 9 个包 | — |

### 2.2 与 v1 表格的三处修正

1. **`services/currency.ts` 放 core，而不是 sales。** 它只做 `listCurrencies` /
   `assertCurrencyExists`（查 `currency` 表 + DTO），被 `cart`、`pricing`、`region`、
   `storefront` 四个包使用。如果放 sales，`pricing` 所在的 catalog 就必须依赖
   sales；放 core 可以保持审核通过的“catalog 只依赖 core”的边界，且它本身就是
   共享参考数据。
2. **`payments → observability` 必须保留。** `payment.ts` 直接 import
   `buildOutboxEventStatement` 写 outbox；v1 表格漏了这条边。
3. **`catalog` 只依赖 core**（经修正 1 后成立）；`order-changes` 的边确认为
   core、catalog（pricing）、sales（customer-group/tax）、observability、payments。

### 2.3 分层 DAG

```text
L0  core
L1  sales            catalog            observability
L2  cart → catalog, sales              storefront → catalog, sales
L3  orders → cart, observability
L4  payments → orders, cart, observability
L5  order-changes → payments, catalog, sales, observability
```

每层只能 import 更低的层；门面 import 全部 9 个包，任何业务包不得 import 门面。

## 3. 包契约与导出

### 3.1 导出面

- 每个业务包只暴露一个入口：

  ```jsonc
  {
    "exports": {
      ".": {
        "types": "./src/index.ts",
        "default": "./src/index.ts"
      }
    }
  }
  ```

- `commerce-core` 额外暴露 `./schema`（门面 shim 需要）：

  ```jsonc
  "./schema": { "types": "./src/schema/index.ts", "default": "./src/schema/index.ts" }
  ```

- 门面保留三个子路径，签名与现在完全一致：

  ```jsonc
  ".":        "./src/index.ts"       // export * 9 个包
  "./schema": "./src/schema.ts"      // export * from "@edgecart/commerce-core/schema"
  "./currency":"./src/currency.ts"   // export { currencyDecimalDigits } from core
  ```

- **不新增** `./sales`、`./orders` 等业务子路径。需要直接依赖具体包的调用方，
  应把对应 workspace 包加入自己的 `dependencies`；门面只做兼容层。

### 3.2 import 规则

1. 跨包只能 import 对方包入口（`@edgecart/commerce-xxx`），禁止
   `@edgecart/commerce-xxx/src/...` 深路径。
2. 业务包不得 import `@edgecart/commerce`（防止门面参与形成循环）。
3. `commerce-core` 不得 import 任何 `@edgecart/commerce-*`。
4. 包内允许相对 import；Phase 4 文件细分后，内部共享代码放 `_shared.ts` /
   `_internal.ts`，保持单向依赖。
5. `packages/commerce*/src` 下的相对 import 不得越出本包 `src`。

### 3.3 package.json 模板（以 sales 为例）

```jsonc
{
  "name": "@edgecart/commerce-sales",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "sideEffects": false,
  "exports": {
    ".": { "types": "./src/index.ts", "default": "./src/index.ts" }
  },
  "dependencies": {
    "@edgecart/commerce-core": "workspace:*",
    "drizzle-orm": "^0.45.4"
  },
  "devDependencies": {
    "@cloudflare/workers-types": "^4.20241127.0",
    "typescript": "^5"
  }
}
```

- `decimal.js`、`ulid` 只放在 core（实测只有 `common/money.ts`、`common/id.ts`
  使用）；其余包只需 `drizzle-orm`。
- 每个包新增 `tsconfig.json`，继承根 `tsconfig.base.json`：

  ```json
  {
    "extends": "../../tsconfig.base.json",
    "include": ["src/**/*.ts"]
  }
  ```

- 门面 `packages/commerce/src/index.ts` 最终为：

  ```ts
  export * from "@edgecart/commerce-core";
  export * from "@edgecart/commerce-sales";
  export * from "@edgecart/commerce-catalog";
  export * from "@edgecart/commerce-observability";
  export * from "@edgecart/commerce-cart";
  export * from "@edgecart/commerce-storefront";
  export * from "@edgecart/commerce-orders";
  export * from "@edgecart/commerce-payments";
  export * from "@edgecart/commerce-order-changes";
  ```

## 4. 大文件拆分（Phase 4）

原则：只移动函数与私有 helper；公共导出名保持不变；每个包内新增 `index.ts`
重新导出公共 API；不允许借机改逻辑。

### 4.1 `commerce-orders`：`order.ts`（2,250）

```text
src/order/
  checkout.ts             completeCartForStore、performCheckout、CompleteCartOptions
  checkout-internals.ts   newGuestToken、assertPaymentReadyForCheckout、
                          resolveInitialPaymentStatus、readOrderAllocations、
                          planReservations、nextDisplayId、getOrderByCartId、
                          findIdempotency、order{Address,LineItem,ShippingMethod}Values
  reads.ts                OrderListResult/Filters、getOrderById、listOrdersForStore、
                          loadOrderDTOs
  buyer.ts                OrderBuyerAccess、getOrderGuestTokenForStore、
                          getOrderForBuyer、claimGuestOrderForStore
  cancel.ts               cancelOrderForStore、getOrderRowForMutation
  archive.ts              archiveOrderForStore、deleteOrderForStore
  index.ts
```

### 4.2 `commerce-orders`：`fulfillment.ts`（2,299）

```text
src/fulfillment/
  sets.ts                 fulfillment set / service zone / shipping profile /
                          shipping option type 的创建、查询与 parse*
  shipping-options.ts     shipping option CRUD、listStoreShippingOptions、
                          loadShippingOptionDTOs、chooseShippingOptionPrice、
                          zoneMatchesCountry、assertShippingOptionReferences
  fulfillments.ts         create/get/listOrder/ship/deliver/cancelFulfillment、
                          loadFulfillmentDTOs、parseCreateFulfillmentInput、parseShipInput
  status.ts               refreshOrderFulfillmentStatus、computeOrderFulfillmentStatus、
                          assertStockForConsumption、latestItemsByLine、readAllocations
  _shared.ts              各类 row getter、loadOrderItemRows、loadVariantInventoryLinks、
                          throwTranslateUnique、公共 parse*
  index.ts
```

### 4.3 `commerce-payments`：`payment.ts`（2,645）

```text
src/payment/
  sessions.ts   create/getPaymentCollection、createPaymentSession、
                finalizePaymentAuthorization、authorizePaymentSession、
                parseCreateCollectionInput、parseCreateSessionInput
  capture.ts    capturePaymentForStore
  refunds.ts    refundPaymentForStore、processStripeRefundEvent、
                buildRefundBookkeepingStatements、refundedForEntitySql、
                refundStatusFromProvider、refreshRefundedAmountStatement、
                refund 相关 parse*
  webhooks.ts   processStripeAuthorizationEvent、handlePaymentWebhookEvent、
                recordPaymentWebhookEvent
  reads.ts      listPaymentCollections、listPayments、getPayment、
                loadCollectionDTO(s)、loadPaymentDTOs、groupByPayment、resolveOrderId
  _shared.ts    SUPPORTED_PAYMENT_PROVIDERS、getCollectionRow、getPaymentRow、
                refreshCollection、orderPaymentStatusSql、resolveOrderPaymentStatus、
                assertProvider、resolvePaymentProvider、金额/元数据读取
  index.ts
```

### 4.4 `commerce-order-changes`：`order-change.ts`（3,231）

```text
src/order-change/
  returns.ts    return 的 create/list/get/receive/refund/cancel
  claims.ts     claim 的 create/list/get/receive/refund
  exchanges.ts  exchange 的 create/list/get/receive/refund、getExchangeRowByChange
  changes.ts    order change 的 list/get/confirm/decline/cancel、
                buildRequested{,Revert}Statements、buildAddedLineStatements、
                buildEntityCancelStatements
  _receive.ts   loadReceiveContext、enqueueReceivedUnitStatements、
                loadComponentRequirements、enqueueRestock、loadReceivedByLine
  _shared.ts    refreshReturnStatus、loadChangeDTOs、各类 row getter、
                validateReturnableItems、loadPendingReturnQuantities、
                assertPaymentBelongsToOrder、parse*、metadataOf
  index.ts
```

### 4.5 `commerce-sales`：`promotion.ts`（2,260）

```text
src/promotion/
  campaigns.ts    campaign CRUD、parseCampaignInput、parseBudget
  promotions.ts   promotion CRUD、promotion rule、add/removePromotion{,From}Cart、
                  parsePromotionInput/UpdateInput、parseApplicationMethod、parseRule
  calculation.ts  calculateCartPromotions、compareCartPromotions、
                  PromotionUsage/CartPromotionCalculation、loadApplicablePromotions、
                  loadPromotionChildren、computeDiscounts、evaluate*、compareRule
  buy-get.ts      TARGET_SELECTION_STRATEGIES、BuyGet* 类型、
                  validateBuyGetApplicationMethod、computeBuyGetDiscounts、
                  assign*/count* 辅助函数
  _shared.ts      getCartRow、parseOptionalPositiveInt、parseDate
  index.ts
```

### 4.6 `commerce-catalog`：`catalog.ts`（2,107）

```text
src/catalog/
  products.ts    ProductListResult/Filters、productOrderColumn、
                 listProducts、getProductById、产品可见性、product CRUD、
                 assertTypeAndCollection、assertCategories、assertSalesChannels、
                 resolveTagRecords、resolveProductHandle
  variants.ts    variant CRUD
  hydration.ts   ProductPricingContext、loadProductRelations、
                 toCalculatedPriceDTO、分块加载、loadProductOptionRecords、
                 loadVariantDTO、getVariantRow
  _inputs.ts     parseCreate/UpdateProductInput、parseVariantInput、parseOptions、
                 parseVariants、parseImages、normalizeHandle 等纯解析/规范化
  index.ts
```

### 4.7 `commerce-catalog`：`pricing.ts`（1,810，按审核决定纳入）

```text
src/pricing/
  prices.ts       价格 CRUD、价格查询、按 variant 批量读取
  price-lists.ts  价格表 CRUD 与查询
  rules.ts        价格规则评估与解析
  resolution.ts   价格选择与按 variant 解析
  _shared.ts      价格/价格表规则加载
  index.ts
```

### 4.8 `commerce-catalog`：`inventory.ts`（1,720，按审核决定纳入）

```text
src/inventory/
  stock-locations.ts  库存地点 CRUD
  items.ts            库存项、库存级别与连接 variant 的库存项
  reservations.ts     库存预留 CRUD
  variant-links.ts    variant 与库存项的关联/解除/批量读取
  _shared.ts          共享行读取、断言与数量解析
  index.ts
```

## 5. 提交序列

每个提交都必须 `pnpm typecheck` + 相关测试通过；带 manifest 变更的提交同时
提交 `pnpm-lock.yaml`。Phase 之间跑全量测试。

### Phase 0：工具链准备（1 commit）

1. `chore(commerce): add package tsconfig and export snapshot tooling`
   - 新增根 `tsconfig.base.json`；
   - 新增 `packages/commerce/scripts/check-exports.mjs` 与 baseline
     （从当前门面生成全部导出名快照）；
   - 不改任何源码。

### Phase 1：core（1 commit）

2. `refactor(commerce): extract @edgecart/commerce-core`
   - `git mv` common、db.ts、schema、dto 以及 3 个 core service；
   - 27 个 service 文件的 `../common|../dto|../schema|../db` 全部改为
     `@edgecart/commerce-core`；
   - 门面 `index.ts` / `schema.ts` / `currency.ts` 改为 shim；
   - 29 处测试深路径中属于 core 的引用改为
     `../../packages/commerce-core/src/index.ts`；
   - `pnpm install`，导出快照必须无 diff。

### Phase 2：低层业务包（3 commits）

3. `refactor(commerce): extract @edgecart/commerce-sales`
4. `refactor(commerce): extract @edgecart/commerce-catalog`
5. `refactor(commerce): extract @edgecart/commerce-observability`

sales 与 catalog 之间没有包级依赖（`pricing` 使用的 currency 辅助已在 core），
两者都只依赖 core；仍按 sales → catalog 的顺序提交，便于按包 review；
inventory/pricing 与 catalog 同包。

### Phase 3：上层包（5 commits）

6. `refactor(commerce): extract @edgecart/commerce-cart`
7. `refactor(commerce): extract @edgecart/commerce-storefront`
8. `refactor(commerce): extract @edgecart/commerce-orders`
9. `refactor(commerce): extract @edgecart/commerce-payments`
10. `refactor(commerce): extract @edgecart/commerce-order-changes`

第 10 步后 `packages/commerce/src` 只剩三个 shim 文件，门面导出 9 个包。

### Phase 4：文件细分（5–6 commits）

11. `refactor(sales): split promotion service by use case`
12. `refactor(catalog): split catalog service into products and variants`
13. `refactor(orders): split order service by use case`
14. `refactor(orders): split fulfillment service by lifecycle`
15. `refactor(payments): split payment service by lifecycle`
16. `refactor(order-changes): split order-change service by change type`

每个提交只动一个包，包入口导出保持不变。

### Phase 5：边界与文档（2 commits）

17. `chore(ci): enforce commerce package boundaries`
18. `docs(commerce): document the package graph and import rules`

## 6. 测试与消费者迁移

| 被移动的源路径 | 测试新 import（相对仓库根） | 迁移时机 |
|---|---|---|
| `src/common/**`、`src/db.ts`、`src/dto/**`、`src/schema/**` | `../../packages/commerce-core/src/index.ts` | Phase 1 |
| `src/services/region.ts`、`tax.ts`、`promotion.ts` | `../../packages/commerce-sales/src/index.ts` | Phase 2 |
| `src/services/pricing.ts` | `../../packages/commerce-catalog/src/index.ts` | Phase 2 |
| `src/services/observability.ts` | `../../packages/commerce-observability/src/index.ts` | Phase 2 |
| `src/index.ts`（16 个文件） | 不变 | — |

- 应用 49 个文件、outbox worker 1 个文件**零改动**；`@edgecart/commerce/currency`
  的 2 个使用点通过门面 shim 保持不变。
- 测试继续用相对路径引用包源码，不把 9 个新包加进根依赖；Workers Vitest 从
  仓库根解析裸模块名的问题因此不存在。
- Phase 4 只改包内文件，测试 import 不再变化。

## 7. 工具链、边界检查与 CI

### 7.1 typecheck

根 `package.json` 改为：

```jsonc
"typecheck": "pnpm -r --filter \"./packages/commerce*\" exec tsc --noEmit && pnpm --filter edgecart typecheck && pnpm --filter edgecart exec tsc --noEmit -p workers/outbox/tsconfig.json"
```

10 个包各跑一次 `tsc --noEmit`（每个包的 `node_modules` 由 pnpm 通过
`workspace:*` 链接），app 与 outbox worker 的检查保持不变。

### 7.2 包边界检查 `scripts/check-commerce-boundaries.mjs`

零依赖 Node 脚本，规则：

1. 每个包的 workspace 依赖必须与 §2.1 的允许表**完全一致**（不多不少）；
2. 业务包不得 import `@edgecart/commerce`；core 不得有 workspace 依赖；
3. 禁止 `@edgecart/commerce-*/src/` 深路径；
4. 包内相对 import 解析后必须仍在 `packages/<pkg>/src` 内；
5. 检测包内相对 import 环（DFS），防止 Phase 4 拆文件时引入循环；
6. 门面的 `exports` 只允许 `.`、`./schema`、`./currency`。

违规输出 `file:line` 并以非零码退出。

### 7.3 导出快照 `packages/commerce/scripts/check-exports.mjs`

用 TypeScript Compiler API 枚举门面 `src/index.ts` 的全部导出名（值 + 类型），
与 Phase 0 提交的 baseline 对比；任何缺失/新增都失败。用于兜住 `export *`
在同名导出上的静默丢名，以及迁移中漏掉的 re-export。

### 7.4 CI

在现有步骤中插入（其余不变）：

```text
pnpm install --frozen-lockfile
node packages/commerce/scripts/check-exports.mjs --check
node scripts/check-commerce-boundaries.mjs
pnpm typecheck
pnpm --filter edgecart exec wrangler deploy --dry-run -c workers/outbox/wrangler.jsonc
pnpm test
pnpm test:integration
pnpm db:generate && git diff --exit-code -- apps/edgecart/drizzle
pnpm build
```

### 7.5 打包与迁移

- Vite / Wrangler / drizzle-kit 都通过 package exports 读取 TS 源码；与现在读取
  门面源码的机制相同。最终用 `pnpm build`、outbox dry-run、`pnpm db:generate`
  三项验证。
- 迁移目录、drizzle config、D1 binding 均不变；`@edgecart/commerce/schema`
  经过 shim 仍指向唯一一份 core schema。

## 8. 验收标准

基线（当前 main）：typecheck 通过；unit 57/57；integration 135/135；build 通过；
`db:generate` 无 schema 变更；outbox dry-run 成功。

每个提交：

- `pnpm typecheck`；
- 受影响包的 unit + 对应 domain integration；
- 导出快照与边界检查通过。

Phase 结束（core 后、9 包后、每次文件细分后、最终）：

- 全量 `pnpm test` 与 `pnpm test:integration`（数量与基线一致）；
- `pnpm build`；
- `pnpm db:generate` 后 `apps/edgecart/drizzle` 无 diff；
- outbox worker dry-run；
- `apps/` 与 `tests/` 中除 §6 列出的 import 外无其他改动。

最终验收：

- 10 个 workspace 包（9 + 门面）依赖图与 §2.1 完全一致；
- 门面导出名与 baseline 逐项一致；
- 27 个 service 文件全部有明确归属，`packages/commerce/src` 无业务文件残留；
- 6 个大文件均拆分完成且公共导出不变；
- 应用、worker、迁移、数据库行为零变化。

## 9. 风险与回滚

| 风险 | 缓解 |
|---|---|
| drizzle-kit 解析门面 schema shim 失败 | 保留 `./schema` 导出；用 `db:generate` 无 diff + migration 测试验证 |
| `export *` 同名导致静默丢导出 | Phase 0 导出快照；每个 Phase 检查 |
| Workers Vitest 解析 workspace 包失败 | 测试用相对路径指向包入口；`pnpm install` 生成链接；Phase 2/3 跑 integration |
| Wrangler/Vite 打包 TS 源码包失败 | 每 Phase 跑 `build` 与 outbox dry-run |
| 跨包循环 | §2.1 依赖表白名单 + 边界脚本 + 分层顺序 |
| Phase 4 内部 helper 循环 | `_shared` 作为叶子模块；脚本检测包内 import 环 |
| Review 噪音大 | 一包一提交、纯 `git mv`、`git diff -M`；行为变更单独禁止 |
| 10 次 tsc 变慢 | 先接受；后续可换 project references，不在本次范围 |

回滚：每个提交自包含，`git revert` 即可恢复一个包；不涉及数据库迁移和远程资源。

## 10. 明确不做

- 不拆 schema / 表定义、不拆迁移、不改 drizzle config；
- 不把 D1 batch 改成跨服务调用，不移动事务边界；
- 不把 DTO 拆进业务包（依赖稳定后再评估）；
- 不重写任何业务逻辑、SQL、状态机或错误码；
- 不发布 npm 包、不做版本管理、不引入新构建系统；
- 不把 app/worker 的 49 个门面 import 改成具体包（可选后续，单独计划）；
- 不引入 dependency-cruiser；边界脚本足够。

## 11. 工作量

| Phase | 内容 | 预计 |
|---|---|---|
| 0 | tsconfig base、导出快照工具 | 0.5 天 |
| 1 | core 抽取与全量 import 改写 | 1 天 |
| 2 | sales / catalog / observability | 1 天 |
| 3 | cart / storefront / orders / payments / order-changes | 1–1.5 天 |
| 4 | 6 个大文件拆分 | 2–2.5 天 |
| 5 | 边界脚本、CI、文档、最终验证 | 0.5 天 |
| 合计 | | **6–7 天** |

## 12. 审核结论

1. `services/currency.ts` 放 core。
2. `payments → observability` 这条边保留。
3. 大文件拆分包含 `pricing.ts`、`inventory.ts`。
4. 测试深路径统一改为“具体包入口的相对路径”。
5. 按 §5 的提交序列实施；未创建远程资源、未推送远程。

## 13. 实施结果（2026-11-27）

- 9 个包 + `@edgecart/commerce` 门面已落地；门面导出快照 834 个名称与拆分前
  逐项一致。
- 6 个大文件全部拆分；按审核决定，`pricing.ts`、`inventory.ts` 也已完成拆分。
- 新增 `scripts/check-commerce-boundaries.mjs`（依赖表、深路径、包内循环）与
  `packages/commerce/scripts/check-exports.mjs`（门面导出快照），CI 强制执行。
- 验证结果：`pnpm typecheck`、unit 57/57、integration 141/141（新增 6 个
  order-change 集成测试）、`pnpm build`、
  `pnpm db:generate` 无 schema diff、outbox worker dry-run 均通过。
- 应用、worker、迁移与业务行为零改动；所有提交保留在本地
  `refactor/commerce-package-split` 分支。
