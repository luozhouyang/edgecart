# EdgeCart 插件机制方案 v2（对齐 Dynamic Workers 调研）

> 日期：2026-11-27
> 状态：方案待审核，未实施
> 关系：本文替代上一版 `commerce-plugin-mechanism-plan.md` 草稿。完整架构与 P0–P5
> 以 [`docs/research/plugin-system-with-dynamic-workers.md`](../research/plugin-system-with-dynamic-workers.md)
> 和 [`docs/plans/plugin-implementation-plan.md`](plugin-implementation-plan.md) 为准；
> 本文只记录差异、当前仓库增量和近期落地路线。
> 结论：采用「独立 `edgecart-plugins` Kernel Worker + Dynamic Workers 沙箱 +
> capability bridge」作为目标架构；上一版的静态插件/事件订阅只是 L0 native +
> action hook 的子集，不是完整的第三方插件机制。

## 0. 直接回答：上一版没有考虑这份调研

没有。上一版是基于当前代码库和 outbox/webhook 模式直接推出来的，漏掉了 2026-11-24
的 Dynamic Workers 调研和 P0–P5 实施方案。主要错误有五个：

1. **把 Service Binding 当成第三方隔离方案**。Service Binding 是部署期固定的
   Worker，不能“安装即用”；调研结论是用 **Dynamic Workers `LOADER.get()`** 做
   第三方沙箱，Service Binding 只适合内部/受邀插件或 P0 fallback。
2. **没有 manifest / capability / consent / trustHash**。第三方插件不能只靠
   “静态 registry + 可信代码”，需要安装前的能力声明、逐项授权、权限变更重新
   consent，以及不可变 release + bundle hash + 签名。
3. **没有独立 Kernel Worker**。调研明确建议独立 `edgecart-plugins` Worker 持有
   `LOADER`、bridge、egress、配额、审计；admin/store 通过 service binding 调用。
4. **支付插件定位错误**。调研 ADR-007 明确支付能力只给 native / 最高审核级别；
   第三方沙箱插件不能直接接触卡数据，`payments:charge` 也只能由宿主代调用。
5. **工作量和数据模型严重低估**。上一版 3 周只够做 L0 + 一个异步子集；完整
   P0–P5 在 2 FTE 下约 28–30 周，数据面包含控制面、consent、插件存储、调用审计、
   计量等。

## 1. 两套方案的差异

| 维度 | 上一版草稿 | Dynamic Workers 调研 | 结论 |
|---|---|---|---|
| 第三方运行 | 静态 registry 打进 bundle | Dynamic Worker `LOADER.get()` | 采用 Dynamic Workers；静态只做 L0 |
| 安装方式 | 改代码 + 重新部署 | 不可变 release + R2 bundle + 运行时安装 | 采用调研方案 |
| 隔离 | 进程内可信 / Service Binding | isolate + capability + `globalOutbound: null` | 采用调研方案 |
| 信任契约 | 无 | manifest + capabilities + allowedHosts + storage + trustHash + consent | 必须补齐 |
| 执行协议 | 直接函数调用 | Kernel RPC → invocation token → `PluginHost` bridge | 采用调研方案 |
| 同步 hook | 后置、Service Binding | 固定 phase/顺序/预算；每请求最多 4 个 DW、32 次 invocation | 采用调研方案 |
| 金额安全 | 插件直接返回金额 | 插件只返回 adjustment，宿主校验/落账 | 采用调研方案 |
| 数据模型 | `plugin_installation` + `plugin_delivery` | 控制面 + release/consent + 插件存储 + invocation/audit | 采用调研方案，保留 delivery 表 |
| 支付 | 通用 provider 插件 | native / 最高审核；沙箱只做宿主代调用 | 支付先 native |
| UI | 不做 | Admin Block、Storefront slot、iframe | 后置，但纳入目标架构 |
| 时间 | 3 周 | P0 2 周 + P1 5 周；完整 28–30 周（2 FTE） | 按调研估算 |

## 2. 采纳的目标架构

不再重复调研报告的细节，只固定结论：

- **独立 Kernel Worker** `edgecart-plugins`，持有 `LOADER`、bundle 存储、bridge、
  egress、配额、审计；`apps/edgecart` 通过 service binding 调它。
- **两档插件**：
  - L0 native：仓库内 `packages/plugin-*`，与平台一起构建，可信，可进热路径；
    支付、税费、核心定价只允许这一档。
  - L1 sandboxed：第三方 bundle，Dynamic Worker 隔离，capability-gated bridge，
    安装即用，不能直接访问 D1/env/公网。
- **安装契约**：manifest v1 + capabilities + allowedHosts + storage + hooks +
  trustHash；release 不可变，安装/升级/降权/卸载都有 consent 和审计。
- **执行语义**：Kernel 签发短期 invocation token；插件通过 `PluginHost` 的窄接口
  访问宿主能力；`globalOutbound: null`，出网走 `HOST.httpFetch`。
- **同步 hook**：平台定义 phase/order/预算；每请求最多 4 个不同 DW 并发、32 次
  invocation；金额只由宿主最终计算和落账。
- **异步 action**：at-least-once + 幂等键；可以复用现有 outbox，也可以后续拆独立
  queue；不进入 HTTP 事务。
- **UI**：Admin 声明式 Block、Storefront slot + 沙箱 iframe；第三方 JS 不进入
  宿主 origin。UI 放在 P2/P3，不阻塞 P0/P1。

## 3. 当前仓库对齐（旧计划 → 新仓库）

调研与 P0–P5 计划写在架构迁移前，部分路径已过时。落地时按下表映射：

| 旧计划 | 当前仓库 | 处理 |
|---|---|---|
| `packages/core` | `@edgecart/commerce-core` + `-sales/-catalog/-orders/-payments/-order-changes` 等 | 不再新建 `packages/core`；Kernel 复用这些包 |
| `apps/edgecart-admin` / `apps/edgecart-store` | 单个 `apps/edgecart`（TanStack Start + Hono `/api/*`） | admin/store 调用方合并；Kernel 仍独立 |
| `packages/core/drizzle` 迁移 | `apps/edgecart/drizzle/migrations` | **只保留一套迁移历史**；插件控制面表加到 app 的迁移里，Kernel 共享同一个 D1 |
| 新建 `stores` / `store_members` | 已有 `store`、`store_member`、`requireStore` | 直接复用，不重复建表 |
| 新建 `packages/plugin-host` | 可以新建 `packages/plugin-runtime`；Kernel app 只放 bindings/glue | 保持可测试、可复用 |
| 新 `edgecart-plugin-events` queue | 已有 `edgecart-outbox` + `plugin_delivery` 模式 | MVP 复用 outbox；需要隔离/背压时再拆独立 queue |
| `packages/plugin-sdk` / `plugin-test` / `plugin-cli` | 同名新包 | 按调研计划建设 |
| Storefront/Admin UI | 同一 `apps/edgecart` 的 React 路由 | Block/slot/iframe 在 P2/P3 实现 |

其他仓库事实：

- commerce 已拆成 9 个包，`@edgecart/commerce` 是兼容门面；Kernel 应依赖具体包
  （如 `@edgecart/commerce-orders`、`@edgecart/commerce-core`），不要反向依赖 app。
- 现有 outbox 事件（`order.created`、`payment.captured`、`return.received` 等）
  可以作为 action hook 的来源；插件投递新增 `plugin_delivery` 表，沿用 webhook/
  email 的 CAS + 退避 + 清理模式。
- 现有支付适配器 `apps/edgecart/src/server/payment-providers/` 是 L0 native；
  Stripe 保持内置。沙箱插件以后只能通过 `payments:charge` 由宿主代调用。
- `scripts/check-commerce-boundaries.mjs` 需要扩展 `plugin-*` 包依赖图
  （plugin-sdk → core；plugin-runtime → sdk/core；插件包 → sdk；app/kernel → runtime）。
- Cloudflare Paid、R2、KV、Queues、DO 等资源尚未创建；P0 只做本地/测试验证，
  不创建生产资源。

## 4. 建议的近期路线

### 4.1 P0：技术验证（约 2 周，go/no-go）

目标：在**当前单 app 架构**上验证 Dynamic Workers 的可行性，再决定是否进入 P1。

范围：

- 新增 `apps/edgecart-plugins` 骨架（`worker_loaders` binding，先本地 Miniflare）；
- `apps/edgecart` 增加 `PLUGIN_KERNEL` service binding 的本地配置；
- 一个 sample bundle 从 R2/Miniflare 读取，`LOADER.get(id, cb)` 加载；
- manifest v0（id/version/capabilities/hooks/limits）；
- Kernel 签发短期 HMAC token；`PluginHost` 只实现 2–3 个能力
  （`catalogGetProduct`、`cartGet`、`storageGet`）；
- 一个 `cart:calculate` adjustment hook：返回折扣建议，宿主校验币种/非负整数/
  不超小计；
- 安全用例：无 token、错 capability、错 store、token 过期、跨店读取全部拒绝；
- 记录冷启动、warm p50/p95、CPU、distinct DW 数、4 并发 DW / 32 invocation 行为。

Gate G0（与旧计划一致）：

1. 本地能加载并执行 sample plugin；
2. `cart:calculate` 返回合法 adjustment，非法结果被宿主拒绝；
3. capability/store/token 隔离用例全部通过；
4. 延迟/成本数据可接受；
5. go/no-go 备忘录签字。不通过则保持契约不变，切换 runner（Service Binding
   Worker / Workers for Platforms），不要重写数据模型和 UI 计划。

### 4.2 P1：Kernel MVP（约 5 周）

- 控制面表：publishers/packages/releases/installations/consents；
- 安装状态机、trustHash、权限 diff/consent、启用/禁用/卸载；
- manifest v1 校验、token、bridge、hook dispatcher、审计/计量；
- 2 个内部插件（建议 loyalty、gift-wrap）走通“安装 → 启用 → hook → 审计”；
- 管理员 API 最小集；暂不做 Storefront UI；
- action hook 复用现有 outbox + `plugin_delivery`（这是相对旧计划的简化，
  需要确认）；
- 金额最终校验、失败策略、超时、熔断、跨店拒绝全部有自动化测试。

### 4.3 P2 以后

按旧计划执行：Admin Block（P2）、Storefront slot/iframe（P3）、私有 registry/
签名/审核（P4）、商家 DSL/受限 JS/DO facet（P5）、GA 硬化。不要把这些能力塞进
P0/P1。

## 5. 数据与契约映射

- **控制面**：采用调研的 `plugin_packages` / `plugin_releases` /
  `plugin_installations` / `plugin_consents`；`plugin_installations` 存 status、
  granted_capabilities、trust_hash、settings_encrypted、installed_by。
- **插件存储**：`plugin_kv` / `plugin_documents` / `plugin_document_index`；
  MVP 全部在现有 D1，事务/条件写由宿主 API 封装；DO facet 只在 P5 评估。
- **异步投递**：新增 `plugin_delivery`（installation_id, event_id 唯一），
  由 outbox drain 扇出，CAS 认领、退避、5 次上限、30 天保留。对应旧计划的
  action hook；如果后续事件量/隔离要求上升，再拆 `edgecart-plugin-events` queue。
- **审计/计量**：`plugin_invocations` + 复用 `audit_log`；记录 invocationId、
  pluginId、hook、cost、status，不记录 payload 中的 PII/密钥。
- **迁移**：全部加到 `apps/edgecart/drizzle/migrations`；Kernel 共享 `DB` binding；
  不建第二套迁移历史。
- **密钥**：平台密钥（token/加密/支付）只放 Kernel/Secrets Store；插件 secret
  加密存 installation，默认不返回给沙箱；出网优先由 egress gateway 注入。

Hook 接入点（当前代码）：

| Hook | 当前实现位置 | 备注 |
|---|---|---|
| `cart:calculate` | `packages/commerce-cart/src/cart.ts` 的 `getCartForStore` 计算后 | 插件只返回 adjustment，宿主重新计算 |
| `checkout:validate` | `packages/commerce-orders/src/order/checkout.ts` 的 `performCheckout` 前 | policy，fail-closed |
| `order:created` | `checkout.ts` 已写 `outbox_event` | action，复用 outbox |
| `payment.*` | `packages/commerce-payments/src/payment/*` | 支付只 native/最高审核 |
| `shipping:rates` | `packages/commerce-orders/src/fulfillment/shipping-options.ts` | P2+ |
| `tax` / `discount` | `packages/commerce-sales/src/tax.ts` / `promotion/calculation.ts` | P2+，宿主最终校验 |

## 6. 风险

| 风险 | 缓解 |
|---|---|
| Dynamic Workers 仅 Paid 计划，4 并发 DW/32 invocation 限制 | P0 先在目标账户验证；G0 不通过切 fallback runner |
| 计费按 distinct DW/天 + 请求 + CPU | 低风险插件共享 `pluginId@version:codeHash`；高风险/商家代码 per-store；热路径用 `get()` |
| Kernel 与 app 的 D1/迁移/领域逻辑重复 | 复用 `@edgecart/commerce-*`；只保留一套迁移历史；Kernel 不复制业务逻辑 |
| 同步 hook 拖慢结账 | phase/优先级/预算/同步插件数上限；金额只由宿主落账；失败策略明确 |
| 第三方插件供应链/跨店残留 | 不可变 release + hash + 签名 + consent；高风险插件不共享 ID；默认断网 |
| 范围过大（28–30 周） | 先 P0（2 周）go/no-go，再 P1；UI/registry/merchant 分阶段 |
| 旧计划路径过时 | 按 §3 映射；落地前以当前仓库为准 |

## 7. 请审核的决策点

1. 是否接受“先 P0 技术验证，再决定是否投 P1/P2–P5”的路线？
2. 是否确认目标架构采用 Dynamic Workers Kernel，而不是静态插件/Service Binding？
3. 支付类能力是否只做 L0 native（Stripe 保持内置），沙箱支付后置？
4. P1 的 action hook 是否复用现有 outbox + `plugin_delivery`，暂不新建独立
   plugin queue？
5. Kernel 的领域数据是否直接复用 `@edgecart/commerce-*` + 共享 D1（MVP），
   还是先抽内部 `CommerceService` RPC？
6. P0 是否允许在本地/测试环境验证（不创建生产 R2/KV/Queues/DO）？
7. Storefront/Admin UI 是否按旧计划放到 P2/P3，不进入 P0/P1？

## 8. 文档状态

- 上一版 `commerce-plugin-mechanism-plan.md` 草稿已被本文替代；
- 详细 P0–P5 仍以 `docs/plans/plugin-implementation-plan.md` 为准；
- 该旧计划顶部的“栈变更说明”已补充本次 commerce 拆包与单 app 对齐注记；
- 本文不包含代码改动；审核通过后从 P0 spike 开始。
