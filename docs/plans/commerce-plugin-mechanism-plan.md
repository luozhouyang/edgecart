# EdgeCart 插件机制方案（v1，待审核）

> 日期：2026-11-27
> 状态：方案待审核，未实施
> 目标：在 Cloudflare Workers + D1 的约束下，为支付、物流、税费、折扣和事件通知提供受控的扩展机制
> 前置：`packages/commerce` 已完成 9 包拆分，`@edgecart/commerce` 门面保持兼容

## 0. 结论

推荐分两阶段落地：

1. **v1（先做）**：静态注册、按 store 启用、异步事件订阅、支付 provider 插件。
   - 插件代码在部署时打进 Worker bundle，由部署者（而不是商店管理员）安装；
   - 商店管理员只在后台启用/配置已安装插件；
   - 异步副作用走现有 outbox，不进入 HTTP 请求事务；
   - 支付 provider 复用现有 `PaymentProvider` 契约，风险最低、价值最高。
2. **v2（稳定后）**：通过 Cloudflare Service Binding 运行隔离插件，再开放运费、税费、
   折扣等同步计算 hook。

三条硬规则：

- **不动态加载任意代码**。Workers 是静态 bundle，运行时从网络/数据库加载插件代码
  既不可移植也不安全；动态隔离只能走 Service Binding / Workers for Platforms。
- **不在 D1 batch / 事务内调用插件**。支付、订单、库存的原子性不能被外部调用打断；
  同步 provider 调用沿用现有“先外部、后本地 batch”的边界，异步事件走 outbox。
- **第三方同步 hook 不跑在进程内**。同 isolate 的 JS 无法可靠超时，一个死循环会拖垮
  请求；第三方计算型扩展必须走 Service Binding。

MVP 预计 3 周左右；完整路线（含运费/税费 hook 与隔离插件）约 5–6 周。

## 1. 目标与非目标

### 1.1 目标

1. 部署者可以安装插件，扩展支付、物流、税费、折扣和通知能力。
2. 每个 store 可以独立启用/禁用插件并保存非敏感配置。
3. 插件失败不破坏核心交易；异步投递可重试、可观测、幂等。
4. 插件不能绕过 store 隔离、权限和 D1 事务边界。
5. 插件作者有稳定的类型契约、示例和测试夹具。

### 1.2 非目标（本次不做）

- 插件市场、计费、签名分发、运行时上传；
- 任意代码在 D1 事务内执行；
- 插件直接访问数据库或任意 Worker 绑定；
- 管理后台/Storefront 的 UI 插槽（先做后端能力）；
- 跨 store 的全局插件配置；
- 远程 HTTP 同步插件（异步通知已由 webhook + 事件订阅覆盖）。

## 2. 运行时约束

| 约束 | 影响 |
|---|---|
| Worker 代码静态打包 | 插件必须在部署时进入 bundle，或作为独立 Worker 通过 Service Binding 调用 |
| D1 单库、batch 原子 | 插件不能参与核心 batch；事件在事务提交后通过 outbox 投递 |
| Workers 无可靠同步超时 | 第三方同步扩展必须隔离到独立 Worker；进程内插件视为可信代码 |
| 请求有 CPU/子请求限制 | 同步 hook 必须轻量；外部网络只允许在 provider/service 层 |
| 多 store 共享一个部署 | 插件配置、启用状态、投递记录都按 `store_id` 隔离 |
| 自托管、部署者自配密钥 | 密钥只放 env/binding，不写入 D1 配置 |

## 3. 插件形态与信任模型

| 形态 | 代码位置 | 隔离 | 适用 |
|---|---|---|---|
| **静态插件（v1）** | 打进 app/outbox Worker | 无（可信代码） | 部署者自己编写/审核的插件、第一方插件 |
| **Service 插件（v2）** | 独立 Worker + Service Binding | 进程/权限隔离 | 第三方插件、需要同步计算的扩展 |
| **Webhook 订阅** | 外部 HTTP 服务 | 网络隔离 | 纯异步通知；已有能力，不算插件 |

v1 的信任边界：

- 只有部署者能改 `apps/edgecart/src/plugins/registry.ts` 并重新部署；
- store 管理员只能启用/配置已安装插件，不能上传代码；
- 静态插件与核心代码同等可信，但仍不允许直接写核心表；契约只暴露 DTO、provider
  接口和受限上下文；
- 进程内插件不做“伪沙箱”；需要隔离的第三方代码放到 v2 的 Service 插件。

## 4. 能力路线图

| 能力 | 接入点 | 阶段 | 风险 |
|---|---|---|---|
| 异步事件订阅 | outbox worker + `plugin_delivery` | MVP | 低（复用 webhook/email 模式） |
| 支付 provider | `PaymentProvider` + 支付路由 | MVP | 中（钱、webhook 验签） |
| 通知渠道（Slack/SMS 等） | 事件订阅即可实现 | MVP 之后 | 低 |
| 运费 provider | `listStoreShippingOptionsForStore` | v2 | 中（结账同步） |
| 税费 provider | `calculateCartTaxLinesForStore` | v2 | 高（合规、同步） |
| 折扣/价格 hook | `calculateCartPromotionsForStore` / 定价 | v2 | 高（金额一致性） |
| 管理 UI 插件页 | 后台路由 | 最后 | 低 |

顺序理由：事件订阅先验证注册、配置、投递、重试；支付 provider 复用已有契约；
计算型 hook 涉及金额和同步失败策略，最后做，且只允许隔离插件。

## 5. 核心契约

### 5.1 Plugin 定义（SDK）

```ts
// @edgecart/plugin-sdk
export interface PluginManifest {
  /** 全局唯一，建议 npm 风格：@acme/edgecart-slack */
  id: string;
  name: string;
  version: string;
  /** 宿主 API 大版本；不兼容时拒绝加载 */
  apiVersion: 1;
  description?: string;
  /** 需要在部署 env 中存在的密钥名，只检查存在性，不读取值 */
  requiresEnv?: readonly string[];
  /** 订阅的事件类型；显式列出，不允许隐式 "*" */
  events?: readonly CommerceEventType[];
}

export interface PluginContext<Config = Record<string, unknown>> {
  storeId: string;
  pluginId: string;
  config: Config;
  /** 只暴露 manifest.requiresEnv 声明的键 */
  env: Readonly<Record<string, string | undefined>>;
  logger: PluginLogger;
  now(): Date;
}

export interface CommercePlugin<Config = Record<string, unknown>> {
  manifest: PluginManifest;
  /** 启用/加载时校验并规范化存储的 JSON；抛错则拒绝启用 */
  parseConfig?(input: unknown): Config;
  /** 支付 provider 工厂，按 store 构造 */
  paymentProviders?(
    context: PluginContext<Config>
  ): readonly PaymentProviderRegistration[];
  /** 异步事件处理器；outbox 至少一次投递 */
  onEvent?(
    event: CommerceEventEnvelope,
    context: PluginContext<Config>
  ): Promise<void>;
}

export function definePlugin<Config>(
  plugin: CommercePlugin<Config>
): CommercePlugin<Config>;
```

### 5.2 支付 provider 注册

```ts
export interface PaymentProviderRegistration {
  /** 插件内唯一，最终对外 id 为 `${pluginId}:${providerId}` */
  id: string;
  create(context: PluginContext): PaymentProvider;
}
```

- 复用 `@edgecart/commerce-core` 的 `PaymentProvider`，不新增第二套支付契约；
- provider 的 `id` 在数据库中存为 `pluginId:providerId`（如
  `@acme/adyen:card`），避免与内置 `stripe`/`manual` 冲突；
- provider 必须遵守 `PaymentProvider` 的幂等键语义；
- 内置 Stripe 保持现状，不强制迁移；后续可用同一个契约抽成参考插件。

### 5.3 事件信封

```ts
export interface CommerceEventEnvelope {
  /** outbox_event.id，投递幂等键 */
  id: string;
  type: CommerceEventType;
  /** 事件 schema 版本，从 1 开始 */
  version: 1;
  storeId: string;
  aggregateType: string;
  aggregateId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}
```

- 事件类型沿用现有 outbox：`order.created`、`order.canceled`、`payment.captured`、
  `fulfillment.created`、`return.received` 等；
- 至少一次投递，不保证跨事件顺序；需要顺序的插件用 `aggregateId` + 版本号自行处理；
- 插件必须按 `event.id` 幂等，外部副作用使用幂等键或去重表。

### 5.4 同步计算 hook（v2，仅 Service 插件）

```ts
interface ShippingRateProvider {
  id: string;
  calculate(
    input: ShippingRateInput,
    signal: AbortSignal
  ): Promise<ShippingRate[]>;
}

interface TaxProvider {
  id: string;
  calculate(
    input: TaxCalculationInput,
    signal: AbortSignal
  ): Promise<TaxLine[]>;
}
```

- 仅通过 Service Binding 调用，宿主设置超时（建议 2–3s，可配置）；
- 失败策略按能力固定：
  - 运费：fail open（回退内置运费选项），插件可声明 `required` 改为 fail closed；
  - 税费：fail closed（结账失败），避免少收税；
  - 折扣：fail open（跳过该插件），并记录日志；
- 结果由核心做最终校验、取整和落库；插件不直接写表。

## 6. 数据模型

新增 `packages/commerce-core/src/schema/plugin.ts`（schema 仍只有一份）：

```sql
create table plugin_installation (
  id text primary key,
  store_id text not null references store(id) on delete cascade,
  plugin_id text not null,
  enabled integer not null default 0,
  config text not null default '{}',       -- JSON，非敏感
  plugin_version text not null,
  api_version integer not null,
  installed_by text,
  last_error text,
  created_at integer not null,
  updated_at integer not null
);
create unique index uq_plugin_installation_store_plugin
  on plugin_installation(store_id, plugin_id);

create table plugin_delivery (
  id text primary key,
  store_id text not null references store(id) on delete cascade,
  installation_id text not null references plugin_installation(id) on delete cascade,
  event_id text not null,
  event_type text not null,
  event text not null,                    -- JSON 信封快照
  status text not null default 'pending', -- pending/delivered/failed/skipped
  attempts integer not null default 0,
  next_attempt_at integer not null,
  last_attempt_at integer,
  delivered_at integer,
  error text,
  created_at integer not null,
  updated_at integer not null
);
create unique index uq_plugin_delivery_installation_event
  on plugin_delivery(installation_id, event_id);
create index ix_plugin_delivery_status_next
  on plugin_delivery(status, next_attempt_at);
create index ix_plugin_delivery_store_status_created
  on plugin_delivery(store_id, status, created_at);
```

规则：

- `config` 只存非敏感配置；密钥来自 env/binding，配置里可以存“env 键名”，由宿主
  校验后解析；
- `plugin_delivery.event` 保存事件快照，outbox 保留期清理后仍可排查；
- 禁用插件时把 pending 投递标记 `skipped`，避免重新启用后执行历史副作用；
- 卸载插件删除 installation（cascade 删除 delivery），审计日志保留；
- 单个 store 默认最多 20 个插件、配置 32KB、投递保留 30 天。

## 7. 运行时设计

### 7.1 静态注册

```ts
// apps/edgecart/src/plugins/registry.ts
import { slackPlugin } from "@acme/edgecart-plugin-slack";
import { adyenPlugin } from "@acme/edgecart-plugin-adyen";

export const pluginRegistry = [slackPlugin, adyenPlugin];
```

- app 与 outbox worker 都 import 同一份 registry；
- `definePlugin` 在模块加载时校验 id 唯一、apiVersion、manifest 合法性；冲突直接
  在构建/启动时失败；
- 空 registry 时零行为变化；插件不安装就没有任何请求路径变化。

### 7.2 PluginHost

```ts
interface PluginHost {
  /** 已启用并按 store 解析好的插件 */
  enabled(): EnabledPlugin[];
  /** 支付 provider：先查内置，再查插件 */
  paymentProvider(providerId: string): PaymentProvider | undefined;
  /** outbox 扇出 */
  fanOut(event: OutboxEventDTO): Promise<number>;
  /** 投递一批事件 */
  deliver(limit: number): Promise<PluginDeliveryResult>;
}

createPluginHost({ db, registry, env, storeId? })
```

- registry 通过参数注入，测试可传 fixture registry，不依赖生产模块；
- Host 只向插件暴露 `PluginContext`，不传 `db`、`D1Database`、原始 env；
- 加载失败（配置非法、缺少 env、apiVersion 不兼容）记录 `last_error`，跳过该插件，
  不影响其他插件和核心交易。

### 7.3 启用与配置

```
POST   /api/plugins/:pluginId/enable   { config }
POST   /api/plugins/:pluginId/disable
PATCH  /api/plugins/:pluginId          { config }
GET    /api/plugins                    # registry + installations
GET    /api/plugins/:pluginId/deliveries
DELETE /api/plugins/:pluginId          # uninstall
```

- 路由使用 `requireSession` + `requireStore("header", "admin")`；
- 涉及资金能力的插件（payment）建议要求 `owner`；
- enable/config 时执行 `parseConfig`、检查 `requiresEnv`、记录版本；
- 所有写操作被现有 `auditMutations` 记录到 `audit_log`（resource = plugin）；
- 配置校验失败返回 `invalid_data`，不落库。

### 7.4 支付 provider 解析

现有调用点在 `apps/edgecart/src/server/payment-providers/index.ts`：

```ts
resolvePaymentProvider(providerId, env)
```

改为：

```ts
resolvePaymentProvider(providerId, { env, storeId, db })
```

解析顺序：

1. 内置 `manual`（服务内）；
2. 内置 `stripe`（保持现状）；
3. `PluginHost.paymentProvider(providerId)`（插件 id 形如 `pluginId:providerId`）。

Webhook 路由 `/api/payments/webhooks/:provider` 已存在，改为通用：

- 按 providerId 找到插件 provider；
- provider 自己实现 `verifyWebhook`；
- 事件里的 store 归属由 provider 的签名载荷确定；
- 插件 provider 的 webhook 密钥放 env，不依赖 store 配置，避免“验签前读配置”的鸡生蛋问题；
- 如果确实需要 per-store 密钥，则 webhook URL 显式带 store 段
  （`/api/payments/webhooks/:provider/:storeId`），storeId 只用于选密钥，仍必须验签。

### 7.5 事件扇出与投递

复用现有 outbox worker 的 drain 流程
（`apps/edgecart/workers/outbox/src/index.ts`）：

```text
cron
 └─ drainAllPendingOutbox
     └─ deliver(event)
         ├─ fanOutWebhookDeliveriesForEvent
         ├─ fanOutEmailDeliveriesForEvent
         ├─ fanOutPluginDeliveriesForEvent   ← 新增
         │    ├─ 查该 store 已启用且订阅该事件的 installation
         │    └─ 插入 plugin_delivery（唯一索引幂等）
         └─ OUTBOX_QUEUE.send(event)
 └─ deliverPendingPluginDeliveries
     ├─ CAS 认领 pending 行
     ├─ 进程内 handler 或 Service Binding 调用
     ├─ 成功 delivered / 失败退避重试
     └─ 超过次数 failed
```

- 扇出发生在 outbox 标记 processed 之前：D1 失败会让事件保持 pending，下次重试；
- 唯一索引 `(installation_id, event_id)` 保证重复 drain 不重复入队；
- 投递是至少一次；宿主传 `event.id`，插件负责外部副作用幂等；
- 重试：最多 5 次、30s 起步指数退避、每次 batch 20 条、保留 30 天；
- 空 registry 或 store 无启用插件时，跳过扇出查询（按 store 缓存解析结果）。

### 7.6 Service 插件（v2）

```ts
// 独立的 plugin Worker
export default {
  async fetch(request, env) {
    // 宿主调用，路由到 payment/event/shipping/tax 方法
  }
};
```

- 宿主通过 Service Binding 调用，超时 + 请求体大小限制；
- 绑定在部署者的 `wrangler.jsonc` 中声明，store 配置只决定“是否启用”；
- 插件 Worker 不持有 D1 绑定；返回值由宿主校验后写库；
- 同步计算 hook 只允许这种形态；
- 未来如需“商店管理员上传插件”，才评估 Workers for Platforms；本期不做。

## 8. 与现有代码的接入点

| 文件 | 改动 |
|---|---|
| `packages/commerce-core/src/services/payment-provider.ts` | 契约不变；SDK 重新导出类型 |
| `apps/edgecart/src/server/payment-providers/index.ts` | 解析顺序加入 PluginHost |
| `apps/edgecart/src/server/payments.ts` | webhook 路由从 Stripe 特判改为通用 provider |
| `apps/edgecart/workers/outbox/src/index.ts` | drain callback 增加插件扇出；drain 后投递 |
| `packages/commerce-observability/src/webhook.ts` | 复用其 CAS/退避/清理模式，不改行为 |
| `packages/commerce-orders/src/order/checkout.ts` | 无改动；`order.created` 已写 outbox |
| `packages/commerce-sales/src/tax.ts` | v2 税费 hook 的接入点 |
| `packages/commerce-sales/src/promotion/calculation.ts` | v2 折扣 hook 的接入点 |
| `packages/commerce-orders/src/fulfillment/shipping-options.ts` | v2 运费 hook 的接入点 |
| `apps/edgecart/src/server/app.ts` | 挂载 `/api/plugins` 路由 |
| `scripts/check-commerce-boundaries.mjs` | 扩展检查 `plugin-*` 包依赖图 |

## 9. 包与目录规划

```text
packages/plugin-sdk/          # @edgecart/plugin-sdk
  src/index.ts                # definePlugin、manifest、事件信封、PaymentProvider re-export
packages/plugin-runtime/      # @edgecart/plugin-runtime
  src/host.ts                 # PluginHost、provider 解析、事件调度
  src/installations.ts        # 安装/启用/配置 CRUD
  src/deliveries.ts           # 扇出、投递、重试、清理
  src/registry.ts             # 校验注册表、id 冲突
apps/edgecart/src/plugins/
  registry.ts                 # 部署者的插件清单
apps/edgecart/src/server/
  plugins.ts                  # 管理 API
  payment-providers/index.ts  # 接入 PluginHost
tests/fixtures/
  plugin.ts                   # 测试用 fixture 插件
```

依赖方向：

```text
plugin-sdk    -> commerce-core（仅类型/DTO）
plugin-runtime-> plugin-sdk, commerce-core, drizzle-orm
plugin 包     -> plugin-sdk
app/outbox    -> plugin-runtime, plugin-sdk, registry
```

- 插件包只依赖 SDK，不直接依赖 commerce 内部包；
- schema 仍在 core，迁移仍由 app 生成；
- `plugin-runtime` 不 import app；registry 由调用方注入，便于测试和 outbox worker 复用。

## 10. 安全、限额与可观测性

### 10.1 安全

- 静态插件是可信代码；仅部署者可安装，store 管理员不能上传代码；
- 插件上下文不包含 `db`/`D1Database`/完整 env；密钥只暴露声明过的键；
- 管理 API 全部走 session + store 成员校验；配置写操作进审计日志；
- 插件错误日志包含 `plugin_id`/`event_id`，不打印配置值和密钥；
- 第三方同步扩展只允许 Service Binding，避免同 isolate 无法超时的问题；
- 供应链：插件包走 lockfile、代码审查；未来市场需要独立签名/沙箱，本期不做。

### 10.2 限额

| 项 | 默认值 |
|---|---|
| 每 store 插件数 | 20 |
| 单插件配置大小 | 32KB |
| 单插件订阅事件数 | 50 |
| 投递 batch | 20 |
| 最大投递次数 | 5 |
| 退避起点 | 30s |
| 投递保留 | 30 天 |
| Service 插件超时 | 2–3s（按能力配置） |
| 同步 hook 返回体 | 256KB |

### 10.3 日志/指标

- `plugin.load`（成功/失败、版本、耗时）
- `plugin.fanout`（事件类型、订阅数）
- `plugin.deliver`（plugin_id、event_type、attempts、耗时、结果）
- `plugin.deliver.error`（错误摘要，不含密钥）
- 管理端可查看每个插件的最近投递与错误（`GET /deliveries`）

## 11. 测试策略

- **契约测试**：manifest 校验、id 冲突、apiVersion、config parse、env 声明；
- **fixture 插件**：测试注入 registry，覆盖事件成功/失败/重试/重复投递；
- **集成测试**：启用插件 → 产生 outbox 事件 → drain → 断言 `plugin_delivery` 与
  handler 调用；禁用插件不产生投递；重复 drain 不重复执行；
- **支付 provider**：fixture provider 走 session/authorize/capture/refund/webhook，
  复用现有 payment-flow 测试结构；
- **配置/权限**：非法配置、缺失 env、viewer 不能启用、跨 store 不可见；
- **失败隔离**：一个插件抛错不影响其他插件和核心订单；
- **边界检查**：插件包只能 import SDK；runtime 不能 import app；
- **性能**：空 registry 不增加结账查询；插件扇出按 store 批量化；记录 bundle 大小。

## 12. 兼容与迁移

- 新表通过 `@edgecart/commerce-core` 的 schema + app 的 drizzle 迁移新增，不改现有表；
- 空 registry、无安装记录时行为与现在完全一致；
- Stripe 保持内置；后续可在不改 provider id `stripe` 的前提下迁移成第一方插件；
- 新增管理 API 与后台页面，不动现有 storefront/admin 契约；
- 插件版本升级：installation 记录 `plugin_version`；配置不兼容时宿主跳过并写
  `last_error`，管理员重新配置后恢复；
- API 大版本不兼容时拒绝加载，不影响其他插件。

## 13. 里程碑与工作量

| 阶段 | 内容 | 预计 |
|---|---|---|
| 0 | SDK 契约、definePlugin、registry 校验、fixture 插件、包骨架 | 2–3 天 |
| 1 | `plugin_installation`、CRUD/管理 API、配置校验、审计、测试 | 4–6 天 |
| 2 | 异步事件订阅：`plugin_delivery`、outbox 扇出/投递/重试/清理 | 5–7 天 |
| 3 | 支付 provider 插件：host 解析、通用 webhook、per-store 配置 | 4–6 天 |
| 4 | Service Binding 插件适配器（支付 + 事件） | 5–7 天 |
| 5 | 运费 provider（隔离插件）；税费/折扣 hook 评估 | 5–7 天 |
| 6 | 管理 UI、示例插件、文档、性能/包体检查 | 3–5 天 |

MVP（0–3）约 3 周；完整路线约 5–6 周。

## 14. 请审核的决策点

1. MVP 是否按“事件订阅 + 支付 provider”推进（推荐），运费/税费/折扣后置？
2. 是否接受“v1 静态插件 = 可信代码，第三方同步扩展必须等 v2 的 Service Binding”？
3. Stripe 是否继续保持内置（推荐），而不是本期就迁成插件？
4. 插件/ provider id 是否采用命名空间
   （`@acme/plugin`、`@acme/adyen:card`，推荐），避免与内置 id 冲突？
5. 启用支付类插件是否要求 store `owner`（推荐），普通插件的配置允许 `admin`？
6. 配置界面先做 JSON 编辑器 + 校验（推荐），schema 驱动表单后置？
7. 事件信封是否从 v1 就带 `version: 1`（推荐），为后续事件 schema 演进留余地？

## 15. 明确不做

- 不做运行时上传/动态加载插件代码；
- 不做插件市场、计费、签名分发；
- 不让插件直接访问 D1 或任意 binding；
- 不在 D1 batch/事务内调用插件；
- 不做管理后台/Storefront UI 插槽（后续单独计划）；
- 不支持远程 HTTP 同步插件；异步需求用事件订阅或 webhook；
- 不做 Workers for Platforms 多租户插件托管（需要单独的安全/配额设计）。
