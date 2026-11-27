# edgecart 插件平台实施方案（P0–P5）

> 依据：[`docs/research/plugin-system-with-dynamic-workers.md`](../research/plugin-system-with-dynamic-workers.md)  
> 范围：完整平台 P0–P5，工程实施级  
> 资源假设：3 FTE 全职，22 周；2 FTE 约 28–30 周  
> 日期：2026-11-24  
> 版本：v1.0

---

> **⚠️ 栈变更说明（2026-11-24）**：本文档编写于架构迁移之前。现行实现已改为**单个 `apps/edgecart` Worker（TanStack Start + Hono `/api/*`）+ Cloudflare D1 + Better Auth CLI 生成 schema + shadcn/ui(Base UI) + Tailwind 4**。文中出现的 `edgecart-admin`、`edgecart-store`、Next.js/OpenNext 等历史技术栈已被替换；涉及这些内容的代码片段不要直接照抄。

> **2026-11-27 仓库对齐注记**：`packages/commerce` 已拆成 9 个工作区包，门面 `@edgecart/commerce` 保留。落地本文时按以下映射：
>
> - `packages/core` → 复用 `@edgecart/commerce-core` / `-sales` / `-catalog` / `-orders` / `-payments` / `-order-changes` 等，**不再新建 `packages/core`**。
> - `apps/edgecart-admin` / `apps/edgecart-store` → 合并为 `apps/edgecart`；Kernel 仍是独立的 `apps/edgecart-plugins`。
> - 插件控制面迁移只加到 `apps/edgecart/drizzle/migrations`，**只保留一套迁移历史**；Kernel 共享同一个 D1 `DB` binding，不建第二套迁移。
> - 直接复用现有 `store` / `store_member` / `requireStore` 权限、outbox / webhook / email 投递、`apps/edgecart/src/server/payment-providers` 支付适配器。
> - 当前仓库差异和新路线见 [`commerce-plugin-mechanism-plan.md`](commerce-plugin-mechanism-plan.md)。

> **2026-11-27 实施进度**：P0/P1 基础之外，P2–P5 的代码已落地：Admin 插件页/Block/订单面板/设置与调用日志，Storefront slot/表单/iframe/独立 assets Worker，私有 registry（Publisher、哈希 API key、Ed25519 签名、审核、yank、升级/回滚、CLI），商家规则 DSL + 版本/激活/模拟器 + 宿主校验，`plugin_usage` 月度计数。仍明确不在本次范围：公开插件市场、publisher 结算、平台管理员角色、百分比灰度、商家任意 JS/DO facet、硬配额/计费。运营与安全不变量见 [`plugin-platform-operations.md`](plugin-platform-operations.md)，接口与本地运行见 `apps/edgecart/README.md` 的 Plugins 一节。
>
> **2026-11-27 审查收尾**：已完成一轮严格的业务逻辑、安全边界、性能/并发与测试覆盖审查，修复项与保留风险见 [`docs/reviews/plugin-platform-review-2026-11.md`](../reviews/plugin-platform-review-2026-11.md)。


## 0. 一页纸总览

### 0.1 目标

在 edgecart 上落地一套可运营的插件平台，支持：

1. **平台内部插件**：可以独立开发、灰度、回滚，但使用统一的 manifest、hook、权限、审计和测试体系。
2. **第三方开发者插件**：从私有 registry 安装，运行时通过 Dynamic Worker 隔离，能力受限、可下架。
3. **商家 / 租户自定义逻辑**：规则 DSL 优先，复杂场景用受限 JS 函数，按 store 隔离。
4. **Admin UI 扩展**：设置页、订单详情面板、Dashboard 卡片；第三方用声明式 Block，内部插件可用 React。
5. **Storefront UI 扩展**：商品页表单、购物车提示、聊天对话框；声明式 Block 为主，沙箱 iframe 为补充。
6. **可运营性**：安装 / consent / 升级 / 回滚 / 下架 / 审计 / 计量 / 配额 / 告警闭环。

### 0.2 范围

| 在范围内 | 不在范围内（至少本周期） |
|---|---|
| `edgecart-plugins` kernel Worker | 公开插件市场、付费分账、publisher 结算 |
| `packages/core` 领域层抽取 | 重写现有 admin 全部业务 |
| `packages/plugin-sdk` / `plugin-host` / `plugin-blocks` / `plugin-test` / `plugin-cli` | 允许第三方部署完整应用 / 自定义域名 |
| Admin 插件管理 + Block Kit 渲染 | 第三方 React 直接加载进 admin 同源 |
| Storefront slot + 声明式 Block + iframe host | 第三方 JS 注入 storefront 宿主页 |
| 私有 registry + 签名 + 审核 + 灰度 | 公开社区市场（P4 后再评估） |
| 商家 DSL + 受限 JS 函数 + DO facet | 商家任意 SQL / 任意出网 |
| 观测、审计、配额、成本监控 | PCI 卡数据接触、支付通道自建 |

### 0.3 时间表（以 kickoff 为 Week 1）

| 阶段 | 周 | 目标 | 关键交付 |
|---|---|---|---|
| **P0 技术验证** | W1–W2 | 验证 LOADER / bridge / 金额 hook 可行 | spike、延迟/成本数据、go/no-go |
| **P1 内核 MVP** | W3–W7 | 安装、consent、capability bridge、同步 hook、审计 | 2 个内部插件可安装 / 可调用 |
| **P2 Admin UI** | W6–W10 | 后台安装、配置、订单面板、Block 渲染 | 运营可自助管理插件 |
| **P3 Storefront UI** | W8–W13 | Slot 协议、表单、iframe 聊天、CSP | 商品页表单 + 客服聊天跑通 |
| **P4 第三方 Registry** | W10–W17 | 发布、签名、审核、灰度、回滚、下架 | 第三方插件端到端演练 |
| **P5 商家自定义** | W13–W20 | DSL、JS 函数、DO facet、配额/计量 | 商家可配置折扣 / 运费 / 校验 |
| **GA 硬化** | W21–W22 | 负载、安全、runbook、灰度到 100% | GA checklist 签署 |

> 2 FTE 时：P0–P5 约 28–30 周；P2/P3 与 P4/P5 的并行度下降，关键路径不变。

### 0.4 团队与角色

| 代号 | 角色 | 主要职责 | 占比 |
|---|---|---|---|
| **A** | Platform Backend | kernel、loader、bridge、token、egress、DB、registry 后端、队列、DO、安全 | 100% |
| **B** | Frontend / Product UI | admin 页面、Block renderer、storefront slot、iframe host、可访问性 | 100% |
| **C** | SDK / DX / QA | SDK、CLI、test host、文档、CI、E2E、安全测试、发布 | 100% |
| **P** | Product / Design | consent 文案、插件管理 UX、审核流程、商家编辑器 | 20–30% |
| **S** | Security Reviewer | 威胁模型、P3/P4/GA 安全评审、渗透测试协调 | 10–15% |

### 0.5 关键决策（ADR 摘要）

| ADR | 决策 | 理由 |
|---|---|---|
| ADR-001 | 独立 `edgecart-plugins` kernel Worker，不嵌入 admin/store | 共享 LOADER/bridge/配额/审计；避免 OpenNext 入口改造；独立灰度 |
| ADR-002 | `globalOutbound: null`，出网统一走 `HOST.httpFetch` | load-time gateway 拿不到 per-invocation token；raw fetch 无法按 install 授权 |
| ADR-003 | 低风险第三方插件共享 `pluginId@version:codeHash`；高风险 / 商家代码 per-store ID | 成本与 isolate 隔离的平衡 |
| ADR-004 | Storefront UI 两档：声明式 Block + 沙箱 iframe | 第三方 JS 不进宿主页；表单可 SSR；聊天可富交互 |
| ADR-005 | 商家逻辑先 DSL，后受限 JS 函数 | 安全、可预览、可审计；JS 只给高级商家 |
| ADR-006 | 插件数据用 D1，热状态用 DO facet | 复用现有 D1 运维；按需演进 |
| ADR-007 | 支付能力只给 native / 最高审核级别 | PCI 范围与资损风险 |
| ADR-008 | 私有 registry + GitHub OAuth + Ed25519，不接 AT Protocol | 先满足内部与受邀 publisher；降低复杂度 |

### 0.6 成功指标

| 指标 | 目标 |
|---|---|
| Kernel 可用性 | ≥ 99.9% |
| `cart:calculate` p95 | ≤ 50 ms |
| `checkout:validate` p95 | ≤ 80 ms |
| Storefront slot 渲染 p95 | ≤ 80 ms |
| 插件错误率 | < 1%（5 分钟窗口） |
| 安装成功率 | > 99% |
| 插件启用 / 下架生效时间 | < 60 s |
| 跨租户安全事件 | 0 |
| 金额相关 P0/P1 缺陷 | 0 |
| 第三方插件发布→安装→回滚演练 | 1 次通过 |

---

## 1. 前提、约束与假设

### 1.1 当前仓库状态

| 模块 | 现状 | 对本方案的影响 |
|---|---|---|
| `apps/edgecart` | 单 Worker：TanStack Start（SSR）+ Hono `/api/*` + Better Auth + Drizzle + D1 + shadcn/ui(Base UI) + Tailwind 4 | 需要抽 `packages/core`；新增插件管理路由 / 页面；wrangler 增加 service binding |
| `apps/edgecart-store` | 已删除，页面与 API 合并到 `apps/edgecart` | Storefront slot/iframe 在同一 Worker 内实现 |
| `packages/*` | `packages/commerce` 已承载 commerce schema/DTO/service | 本方案的新代码放这里 |
| `docs/research/*` | 已有调研报告 | 本方案是其工程化落地 |
| `pnpm-workspace.yaml` | 已包含 `apps/edgecart`、`packages/**` | 新 package 直接纳入 workspace |
| DB | Cloudflare D1 + Better Auth CLI 生成 schema；迁移在 `drizzle/migrations/` | 需要新增插件控制面表 |

### 1.2 必须准备的 Cloudflare 资源

| 资源 | 用途 | 备注 |
|---|---|---|
| Workers Paid | Dynamic Workers 前提 | 上线前确认账户计划 |
| D1 `edgecart` | kernel / 页面 / API 的共享数据库 | 复用现有 `DB` binding |
| R2 `edgecart-plugin-bundles` | 插件 bundle / manifest / 签名 | 私有 bucket |
| R2 `edgecart-plugin-assets` | iframe / 静态资源 | 通过独立域名提供 |
| KV `edgecart-plugin-config` | 安装配置缓存 | 按 store + version 缓存 |
| Durable Object `StorePluginState` | 商家函数 / 配额 / 限流状态 | P5 使用；P1 可先不建 |
| Queues `edgecart-plugin-events` | 异步 action / webhook | P1 末尾接入 |
| Secrets Store | `TOKEN_SECRET`、`PLUGIN_ENCRYPTION_KEY`、`PUBLISHER_SIGNING_KEY` | 按环境隔离 |
| 自定义域名 | `plugin-assets.edgecart.dev` | iframe 独立 origin |

### 1.3 硬约束（设计不能违背）

1. Dynamic Workers 仅 **Workers Paid**。
2. 一个 Worker 请求最多 **4 个不同 Dynamic Worker 同时 in-flight**；DO 中 10 个。
3. 一个请求最多 **32 次 Worker invocation**（service binding 也计入）。
4. Dynamic Worker 默认 CPU 30s（Paid），但插件应按 20–50ms 级设置；内存上限 128MB/isolate。
5. `get(id, callback)` 同一 ID 必须返回完全相同的 code/env/globalOutbound/tails/limits；不同 store 不能把 install 级变量放进 load-time env。
6. 计费按 distinct DW/天 + 请求 + CPU；`load()` 热路径会显著推高成本。
7. admin / store 不持有 `LOADER`；只有 kernel 持有。
8. 第三方 JS 不进 admin / storefront 宿主 origin；复杂 UI 只能用 iframe。
9. 金额最终计算与落账必须在宿主；插件只能返回 adjustment / decision。
10. 支付、税费、核心定价默认 native；第三方插件不接触卡数据。

### 1.4 假设

- 3 FTE 全职，2 周一个 sprint，周五 demo，阶段末 gate review。
- Storefront 渲染栈在 W6 前决定（Hono JSX / React SSR / 纯模板）；本方案不绑定具体框架。
- 现有 D1 继续作为唯一主数据源；不引入第二套主库。
- 现有 Better Auth 继续使用；新增 `store_members` 做店铺级权限。
- 插件市场先私有 / 受邀 publisher；公开市场不在本周期。
- 支付插件只做 native 或平台代调用，不做第三方直连卡数据。

### 1.5 依赖

| 依赖 | 影响 | 负责人 | 截止 |
|---|---|---|---|
| `packages/core` 抽取 | 阻塞 kernel / admin / merchant | A | W3 |
| `store_members` 权限模型 | 阻塞安装 / consent / admin | A | W4 |
| Storefront 渲染栈决策 | 阻塞 P3 | B | W6 |
| Registry 发布身份方案 | 阻塞 P4 | A | W9 |
| 商家 DSL 规范 | 阻塞 P5 | A/C/P | W11 |
| Cloudflare Paid / R2 / Queues / DO 开通 | 阻塞 staging / prod | A | W1 |
| 安全评审资源 | 阻塞 P3/P4/GA gate | S | W8 / W15 / W21 |

---

## 2. 目标架构与代码布局

### 2.1 架构图

```mermaid
flowchart TB
  subgraph Clients
    SF[edgecart-store<br/>Hono Worker]
    AD[edgecart-admin<br/>Next.js / OpenNext]
  end

  subgraph Kernel[edgecart-plugins]
    API[PluginKernel RPC]
    REG[Registry / Install Resolver]
    HOOK[Hook Dispatcher]
    SLOT[Slot Renderer]
    HOST[PluginHost<br/>Capability Bridge]
    EGRESS[EgressGateway]
    TAIL[PluginTail]
    QUOTA[Quota / Circuit Breaker]
    AUDIT[Audit / Metering]
  end

  subgraph Runtime[Dynamic Workers]
    P1[Low-risk Plugin<br/>shared ID]
    P2[High-risk Plugin<br/>per-store ID]
    P3[Merchant Function<br/>per-store ID]
  end

  subgraph Data
    D1[(Cloudflare D1)]
    R2[(R2 bundles/assets)]
    KV[(KV config cache)]
    DO[(DO state / facets)]
    Q[Queues / Workflows]
  end

  SF -->|service binding| API
  AD -->|service binding| API
  API --> REG
  API --> HOOK
  API --> SLOT
  HOOK --> HOST
  SLOT --> HOST
  HOST --> P1
  HOST --> P2
  HOST --> P3
  P1 -->|RPC capability| HOST
  P2 -->|RPC capability| HOST
  P3 -->|RPC capability| HOST
  HOST --> PG
  HOST --> KV
  HOST --> DO
  HOST --> EGRESS
  EGRESS --> Internet
  REG --> PG
  REG --> R2
  HOOK --> Q
  API --> AUDIT
  AUDIT --> PG
  TAIL -.-> AUDIT
```

### 2.2 新增 / 修改的 app 与 package

| 路径 | 类型 | 职责 | 负责人 | 阶段 |
|---|---|---|---|---|
| `apps/edgecart-plugins` | 新 Worker | kernel 部署壳：RPC、LOADER、配置、dispatch | A | P0 |
| `apps/edgecart-plugin-assets` | 新 Worker | 独立 origin 提供 iframe / 静态资源；CSP / 缓存 | A | P3 |
| `apps/edgecart-admin` | 修改 | 插件管理 API / 页面 / Block renderer / 订单面板 | B | P2 |
| `apps/edgecart-store` | 修改 | 插件 client / slot renderer / action 路由 / iframe host | B | P3 |
| `packages/core` | 新 package | Drizzle schema、DB client、领域服务、权限 | A | P1 |
| `packages/plugin-sdk` | 新 package | manifest 类型、`definePlugin`、hook/context 类型 | C | P0 |
| `packages/plugin-host` | 新 package | loader、token、dispatch、bridge、egress、storage | A | P1 |
| `packages/plugin-blocks` | 新 package | Admin / Storefront Block schema + 校验 | B/C | P2 |
| `packages/plugin-test` | 新 package | mock host、fixtures、contract test | C | P1 |
| `packages/plugin-cli` | 新 package | init / dev / build / validate / publish | C | P1/P4 |
| `packages/merchant-dsl` | 新 package | 商家规则 DSL 的 schema / parser / evaluator | A/C | P5 |
| `docs/plugins/*` | 新文档 | authoring / capabilities / hooks / slots / ops | C | 持续 |

> `packages/plugin-host` 是可复用实现；`apps/edgecart-plugins` 是部署壳，只放 Cloudflare bindings、环境配置、RPC 路由和少量 glue，避免把业务逻辑写死在 app 里。`apps/edgecart-plugins/src/runtime/loader.ts` 等文件可以是对 `plugin-host` 的薄封装。

### 2.3 部署拓扑

```
Cloudflare Account
├── Worker: edgecart（TanStack Start + Hono，页面/API/storefront）
│   ├── d1 DB
│   └── service binding PLUGIN_KERNEL → edgecart-plugins
├── Worker: edgecart-plugins
│   ├── worker_loaders LOADER
│   ├── d1 DB
│   ├── r2 PLUGIN_BUNDLES
│   ├── kv PLUGIN_CONFIG
│   ├── durable_objects STORE_PLUGIN_STATE
│   └── queues PLUGIN_EVENTS
├── Worker: edgecart-plugin-assets
│   └── r2 PLUGIN_ASSETS + custom domain plugin-assets.edgecart.dev
└── Cloudflare D1 (shared by edgecart + kernel)
```

**部署顺序**：D1 migrations → `edgecart-plugins` → `edgecart-plugin-assets` → `edgecart`。回滚顺序相反；kernel 必须先兼容旧 `edgecart` 的 RPC。

### 2.4 数据流

**A. Storefront 同步 hook**

```
edgecart（storefront 页面）
  → PLUGIN_KERNEL.invokeHook({ storeId, hook, payload, context })
  → kernel 解析 installs（KV/D1）
  → LOADER.get(workerId)
  → dynamic worker 执行 hook
  → HOST.<capability>(token, ...) → kernel → D1/domain service
  → kernel 校验结果（金额 / schema）
  → 返回 storefront
```

**B. Admin 插件页**

```
admin 页面
  → admin Hono /api/stores/:id/plugins/...
  → 校验 session + store membership + plugins:manage
  → PLUGIN_KERNEL RPC（安装 / consent / 设置 / 日志）
  → 返回 Block JSON / 状态
  → admin <BlockRenderer> 渲染
```

**C. 安装**

```
admin install
  → kernel 校验 manifest / bundle hash / signature / engines
  → 返回 consent 需求
  → 用户确认
  → 写 plugin_installations + plugin_consents
  → 跑 plugin:install（幂等）
  → 清 config cache
  → 状态 active
```

### 2.5 环境矩阵

| 环境 | 用途 | Cloudflare | DB | 插件来源 | 数据 |
|---|---|---|---|---|---|
| **local** | 开发 / 单测 | `wrangler dev` / Miniflare | 本地 D1 | 本地 bundle / mock host | 种子数据 |
| **staging** | 集成 / E2E | 独立 staging Worker | staging D1 | 私有 registry（test publisher） | 脱敏 / 合成 |
| **prod-canary** | 灰度 | 生产 Worker + allowlist | 生产 DB | 私有 registry | 真实 |
| **prod** | 全量 | 生产 Worker | 生产 DB | 私有 registry | 真实 |

### 2.6 ADR（详见第 15 节）

- ADR-001 独立 kernel
- ADR-002 `globalOutbound: null` + `HOST.httpFetch`
- ADR-003 低风险共享 ID / 高风险 per-store
- ADR-004 声明式 Block + iframe
- ADR-005 DSL 优先
- ADR-006 D1 优先
- ADR-007 支付 native-only
- ADR-008 私有 registry + Ed25519

---

## 3. 工作分解与任务清单

### 3.1 工作流（Workstream）

| WS | 名称 | 负责人 | 主要产出 |
|---|---|---|---|
| **KER** | Kernel / Runtime | A | `edgecart-plugins`、loader、token、bridge、dispatch、egress |
| **CORE** | 领域与数据 | A | `packages/core`、stores/members、catalog/cart/orders/customers |
| **ADM** | Admin UI | B | 插件管理页、consent、设置、Block renderer、订单面板 |
| **SF** | Storefront UI | B | slot 协议、Block renderer、表单 action、iframe host、CSP |
| **SDK** | SDK / CLI / Test | C | `plugin-sdk`、`plugin-test`、`plugin-cli`、示例插件 |
| **REG** | Registry | A/B/C | publisher、release、签名、审核、灰度、下架、publisher portal |
| **MER** | 商家自定义 | A/B/C | DSL、JS 函数、DO facet、模拟器、配额/计量 |
| **QA** | 质量 / 安全 | C + S | 单测、契约、E2E、安全、负载、混沌 |
| **OPS** | CI / 观测 / 文档 | A/C | pipeline、环境、指标、告警、runbook、文档 |

### 3.2 估算口径

- 单位：**person-day（pd）**，包含编码、单测、code review、必要文档；不含产品/设计/会议。
- 估算总和：**282 pd**。
- 3 FTE × 22 周 = **330 pd gross**，预留 **48 pd**（约 14%）给会议、支持、返工、缓冲。
- 2 FTE 时按 28–30 周重排，关键路径不变；P4/P5 串行度提高。

### 3.3 任务 backlog

> Owner：A/B/C；Depends 只列强依赖；Acceptance 为最低验收标准。

#### P0 — 技术验证（12 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| P0-01 | OPS | ADR-001/002/003 + 方案评审 | A | 1 | — | ADR 合并；方案签字 |
| P0-02 | SDK | Manifest v0 schema + 类型 | C | 2 | — | 示例 manifest 通过校验；非法字段报错 |
| P0-03 | KER | Kernel 脚手架 + `wrangler.jsonc` + `LOADER` | A | 2 | — | `wrangler dev` 能加载 hello bundle |
| P0-04 | KER | R2 bundle 读取 + `LOADER.get` | A | 2 | P0-03 | hello plugin 执行；记录冷/热启动 |
| P0-05 | KER | 签名 token + `PluginHost` stub + 一个 capability | A | 2 | P0-03 | 无 token / 越权调用被拒绝 |
| P0-06 | KER | `cart:calculate` spike + 宿主金额校验 | A/B | 2 | P0-04/05 | 合法 adjustment 生效；非法被拒 |
| P0-07 | OPS | 延迟 / 成本 / go-no-go 备忘录 | A/C | 1 | P0-04/06 | 有 p50/p95、冷启动、distinct DW 估算 |

#### P1 — 内核 MVP（66 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| CORE-01 | CORE | 抽 `packages/core`：Drizzle schema + DB client | A | 5 | P0-01 | admin 从 core 导入；无重复 schema |
| CORE-02 | CORE | `stores` + `store_members` + 权限 | A | 5 | CORE-01 | 店铺列表/角色来自 DB；单测 |
| CORE-03 | CORE | 最小 catalog / cart / orders / customers 领域服务 | A | 8 | CORE-01 | DTO + repo；单测；admin 可用 |
| KER-01 | KER | Kernel 入口 + RPC 方法 | A | 3 | P0-03 | `invokeHook` / `invokeRoute` / `renderSlots` |
| KER-02 | KER | Manifest 校验 + trust hash | C | 3 | P0-02 | 非法 manifest 拒绝；hash 可复现 |
| KER-03 | KER | Bundle 存储 + hash / 签名校验 | A | 3 | P0-04 | 篡改 bundle 安装失败 |
| KER-04 | KER | Token 签发 / 校验 / 轮换 | A | 3 | P0-05 | 过期 / 错 scope / 重放测试 |
| KER-05 | KER | `PluginHost` capability bridge | A | 5 | KER-04 | 每个 capability 方法都走授权 |
| KER-06 | KER | EgressGateway + SSRF 防护 | A | 3 | KER-05 | allowlist / 私网 / 重定向测试 |
| KER-07 | KER | 安装 / consent / 启停 API | A | 5 | KER-02/03 | 状态机；权限 diff；审计 |
| KER-08 | KER | Hook dispatcher + 超时 + 熔断 | A | 5 | KER-05 | 顺序 / 预算 / 失败策略可测 |
| KER-09 | KER | 审计 + invocation 日志 | C | 3 | KER-07/08 | 每次调用可查；PII 脱敏 |
| KER-10 | KER | 配置缓存 + 失效 | A | 2 | KER-07 | 安装/升级后缓存立即失效 |
| SDK-01 | SDK | `definePlugin` runtime + 类型 | C | 3 | P0-02 | 示例插件编译通过 |
| SDK-02 | SDK | `plugin-test` mock host | C | 3 | SDK-01 | hook/route 可在本地测试 |
| SDK-03 | SDK | 内部示例插件 | C | 2 | SDK-02 | 可安装；hook 可执行 |
| SDK-04 | SDK | CLI init / validate / build | C | 4 | SDK-01 | 本地生成 bundle |
| QA-01 | QA | 单测 / 契约测试 | C | 3 | KER-05/08 | CI 绿灯；覆盖率基线 |
| QA-02 | QA | staging 部署 + smoke | A | 2 | KER-07 | staging 可安装并调用 |

#### P2 — Admin UI（44 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| UI-01 | ADM | `plugin-blocks` schema + 校验器 | B/C | 4 | SDK-01 | admin/storefront 共用；非法 block 拒绝 |
| ADM-01 | ADM | Admin 插件 API 路由 | B | 4 | KER-07 | 列表 / 安装 / consent / 更新 |
| ADM-02 | ADM | 插件列表 / 详情页 | B | 5 | ADM-01 | 安装、禁用、配置可用 |
| ADM-03 | ADM | Consent 对话框 + 权限 diff | B | 4 | ADM-01 | 权限扩大必须重新确认 |
| ADM-04 | ADM | 设置表单（`settingsSchema`） | B | 4 | ADM-02 | secret 加密；校验；审计 |
| ADM-05 | ADM | Block renderer | B | 6 | UI-01 | 支持约定 block；大小限制 |
| ADM-06 | ADM | 订单详情面板 + action | B | 4 | ADM-05 | 面板加载；确认后执行 |
| ADM-07 | ADM | Native React 注册表 | B | 3 | ADM-02 | 内部插件页面可加载 |
| ADM-08 | ADM | 插件日志 / 健康页 | B | 3 | KER-09 | 按插件过滤；错误展示 |
| ADM-09 | ADM | i18n / 可访问性 | B | 3 | ADM-05 | 键盘 / 读屏 / 文案 |
| QA-03 | QA | Admin E2E + XSS | C | 4 | ADM-05 | 安装→配置→面板；XSS 被拦截 |

#### P3 — Storefront UI（45 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| SF-01 | SF | Slot 协议 + 注册表 | B | 5 | UI-01 | 按 slot / manifest 过滤 |
| SF-02 | SF | Storefront Block renderer | B | 6 | SF-01 | SSR；无插件 JS |
| SF-03 | SF | 表单 action 路由 + CSRF / 校验 | B | 5 | SF-02 | 提交 / 错误 / 成功 |
| SF-04 | SF | Iframe host + postMessage bridge | B | 6 | SF-01 | init / rpc / resize；origin 校验 |
| SF-05 | SF | 聊天 launcher + modal 示例 | B | 4 | SF-04 | 点击加载；懒加载 |
| SF-06 | SF | `edgecart-plugin-assets` Worker | A | 4 | SF-04 | R2 资源；CSP；缓存 |
| SF-07 | SF | CSP / frame-ancestors / origin 策略 | A/B | 3 | SF-04/06 | 多域名 CSP 正确 |
| SF-08 | SF | Slot 缓存 + 性能预算 | A | 4 | SF-01 | p95 ≤ 80ms；缓存键正确 |
| SF-09 | SF | Storefront plugin client + fallback | B | 3 | SF-01 | 超时 / 失败省略 |
| QA-04 | QA | Storefront E2E + iframe 安全 | C | 5 | SF-03/04 | 表单 + 聊天；逃逸测试 |

#### P4 — 第三方 Registry（52 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| REG-01 | REG | Publisher 身份（GitHub OAuth）+ 公钥 / API key | A | 5 | CORE-02 | 创建/轮换；审计 |
| REG-02 | REG | Release / 签名 schema + 校验 | A | 4 | KER-03 | Ed25519；篡改拒绝 |
| REG-03 | REG | Registry 搜索 / 详情 API | C | 5 | REG-01/02 | 搜索、release 列表 |
| REG-04 | REG | Registry UI | B | 5 | REG-03 | 浏览 / 详情 / 安装 |
| REG-05 | REG | 发布 CLI + provenance | C | 6 | REG-02 | build / sign / publish |
| REG-06 | REG | 审核流 + 权限 diff | A/B | 6 | REG-03 | 通过/拒绝；diff 展示 |
| REG-07 | REG | 灰度 / 回滚 | A | 5 | KER-07 | 按 store 百分比；回滚 |
| REG-08 | REG | Kill switch / 下架 | A | 3 | REG-07 | < 60s 生效 |
| REG-09 | REG | Publisher portal / 日志 | B | 4 | REG-03 | 只看自己的插件 |
| REG-10 | REG | 文档 + 第三方示例插件 | C | 4 | REG-05 | 端到端 sample |
| QA-05 | REG | Registry E2E + 签名测试 | C | 5 | REG-05/06 | 发布→安装→回滚 |

#### P5 — 商家自定义（43 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| MER-01 | MER | DSL schema + parser | A/C | 6 | KER-08 | 规则校验；AST |
| MER-02 | MER | DSL evaluator + 宿主执行 | A | 5 | MER-01 | 模拟；确定性 |
| MER-03 | MER | 商家 JS bundle + per-store loader | A | 5 | KER-08 | per-store ID；无出网 |
| MER-04 | MER | DO facet supervisor | A | 5 | MER-03 | 独立 SQLite；abort/get |
| MER-05 | MER | 商家编辑器 + 模拟器 | B | 6 | MER-02 | 编辑 / 模拟 / 激活 |
| MER-06 | MER | 版本 / 回滚 | B/A | 4 | MER-05 | 草稿→激活→回滚 |
| MER-07 | MER | 配额 / 计量 / 计费事件 | A | 5 | MER-03 | 按 store 计量；限额 |
| MER-08 | MER | 安全测试 | C | 4 | MER-03/04 | 跨店 / 出网 / CPU |
| MER-09 | MER | 文档 + 模板 | C | 3 | MER-05 | 商家指南 + 示例 |

#### GA — 硬化（20 pd）

| ID | WS | 任务 | Owner | pd | Depends | 验收 |
|---|---|---|---|---|---|---|
| GA-01 | QA | 负载测试 + 容量计划 | C | 3 | P3/P4 | p95 / 错误率；容量文档 |
| GA-02 | QA | 安全评审 / 渗透修复 | A/C | 5 | P3/P4/P5 | 无 critical / high |
| GA-03 | OPS | Runbook + on-call | C | 3 | all | 10 个 runbook |
| GA-04 | OPS | 灰度 5%→25%→100% | A | 3 | GA-01 | SLO 达标 |
| GA-05 | OPS | 成本复盘 + 配额 | A | 2 | GA-01 | 预算批准 |
| GA-06 | OPS | 文档 / FAQ / 支持培训 | C | 2 | all | 支持签字 |
| GA-07 | OPS | GA checklist + sign-off | all | 2 | all | go/no-go |

### 3.4 估算汇总

| 阶段 | 估算 pd | 主要容量来源 |
|---|---:|---|
| P0 | 12 | A/C 为主，B 参与 spike |
| P1 | 66 | A 为主，C 承担 SDK/测试 |
| P2 | 44 | B 为主，C 测试 |
| P3 | 45 | B 为主，A 资产/性能 |
| P4 | 52 | A/B/C 并行 |
| P5 | 43 | A/B/C 并行 |
| GA | 20 | 全员 |
| **合计** | **282** | 330 pd gross，48 pd buffer |

### 3.5 关键路径

```
CORE-01 → CORE-02 → KER-04/05/07 → ADM-01/03 → SF-01/03/04 → REG-07 → MER-03/05 → GA-01/02/04
```

次级关键路径：

```
P0-02 → SDK-01 → UI-01 → ADM-05 → SF-02 → SF-03
KER-03 → REG-02 → REG-05 → REG-06 → QA-05
KER-08 → MER-01/02 → MER-05 → MER-06
```

### 3.6 依赖图

```mermaid
flowchart LR
  P0[P0 Spike] --> CORE[CORE-01/02]
  CORE --> KER[KER-01..10]
  P0 --> KER
  KER --> ADM[ADM-01..09]
  KER --> SF[SF-01..09]
  ADM --> REG[REG-01..10]
  SF --> REG
  KER --> MER[MER-01..09]
  ADM --> MER
  REG --> GA[GA-01..07]
  MER --> GA
  SF --> GA
```

---

## 4. 阶段计划

### 4.1 P0 — 技术验证（W1–W2，12 pd）

**目标**：在 2 周内证明三件事：Dynamic Worker 能在 edgecart 的账户 / 网络环境下加载第三方 bundle；capability bridge 能按 token 做租户 / 权限隔离；电商金额 hook 能在预算内完成并保证宿主最终校验。

**分工**：

- A：kernel 脚手架、`LOADER`、token、`PluginHost` stub、hook spike。
- B：admin / storefront 交互草图和 spike 集成点；确认 Block / slot 的 UX 可行性。
- C：manifest v0、CLI 骨架、测量脚本、go/no-go 材料。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `apps/edgecart-plugins/package.json` | 新 Worker 依赖 / scripts |
| `apps/edgecart-plugins/wrangler.jsonc` | `worker_loaders` / D1 / R2 / KV / observability |
| `apps/edgecart-plugins/src/index.ts` | `PluginKernel` 默认导出 + `PluginHost` / `PluginTail` 导出 |
| `apps/edgecart-plugins/src/runtime/loader.ts` | `loadPlugin()`：R2 bundle → `LOADER.get()` |
| `apps/edgecart-plugins/src/runtime/token.ts` | HMAC sign/verify，30s TTL |
| `apps/edgecart-plugins/src/bridge/host.ts` | 最小 `PluginHost`（一个 catalog 方法 + 一个 storage 方法） |
| `packages/plugin-sdk/src/manifest.ts` | manifest v0 zod schema |
| `packages/plugin-sdk/src/define-plugin.ts` | `definePlugin()` 类型壳 |
| `packages/plugin-cli/src/commands/init.ts` | `edgecart-plugin init` 最小版 |
| `docs/plans/p0-spike-report.md` | 延迟 / 冷启动 / 成本 / 风险 / go-no-go |

**验收 / Gate G0**：

1. 本地 `wrangler dev` 能从 R2（或 Miniflare 本地 bucket）读取 bundle，并执行一个 hello plugin。
2. `cart:calculate` spike 返回合法 adjustment；宿主拒绝负金额、错币种、超额折扣。
3. 无 token / 错 capability / 错 store 的 bridge 调用被拒绝。
4. 记录冷启动、warm p50/p95、单次 invocation CPU、distinct DW 数量。
5. go/no-go 备忘录签字；如果 4 并发 / 32 invocation 在 spike 中已经不可接受，必须在 P1 前调整架构。

**Demo**：CLI 生成 sample plugin → 上传本地 bundle → kernel 加载 → mock cart 调用 → 返回折扣 → 日志可见。

**风险**：

- `worker_loaders` 在本地 / staging 行为与生产不一致 → 尽早在 staging 验证，不只依赖本地。
- OpenNext 与 kernel 的 service binding 部署顺序 → P0 就记录部署顺序和回滚步骤。
- 金额 hook 的 bridge 往返过多 → P0 测量；P1 设计 payload 快照。

**P0 不通过时的 fallback**：保持 manifest / SDK / bridge 契约不变，只换 runner：

1. **Service-binding 插件 Worker**：每个插件部署一个 Worker，kernel 通过 service binding 调用；适合内部 / 受邀插件，冷启动更可控，但安装不再是「即时」。
2. **Workers for Platforms**：按租户 / 插件部署到 dispatch namespace；适合未来商家需要完整应用 / 自定义域名。
3. **单 store DO 批量执行**：把多个插件放在一个受控 runner 内，减少 distinct DW 数量；隔离性下降，适合低风险插件。

不要在这三条路里重写 UI / 数据模型；它们只影响 `PluginRunner` 的实现。

### 4.2 P1 — 内核 MVP（W3–W7，66 pd）

**目标**：做出可安装、可授权、可调用、可审计的最小闭环；只支持内部插件和少量同步 hook，不追求完整 UI。

**分工**：

- A：`packages/core` 抽取、`stores`/`store_members`、kernel RPC、bridge、install/consent、dispatcher、cache。
- B：admin 插件 API / 页面骨架；storefront 调用 stub；确认 Block / slot 数据结构。
- C：manifest 校验、SDK、test host、CLI、审计、单测 / 契约测试、staging smoke。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `packages/core/src/db/schema/index.ts` | 统一导出 Better Auth + 业务 + 插件表 |
| `packages/core/src/db/client.ts` | Drizzle + D1 连接 |
| `packages/core/src/domain/stores.ts` | `stores` / `store_members` 仓储 |
| `packages/core/src/domain/catalog.ts` | 商品 / 变体最小查询 |
| `packages/core/src/domain/cart.ts` | 购物车读取 / 行操作 |
| `packages/core/src/domain/orders.ts` | 订单最小查询 |
| `packages/core/src/domain/customers.ts` | 客户脱敏查询 |
| `packages/core/src/auth/permissions.ts` | `plugins:manage` 等权限 |
| `packages/core/drizzle/0001_stores_members.sql` | stores / members |
| `packages/core/drizzle/0002_plugin_registry.sql` | packages / releases / installations / consents |
| `packages/core/drizzle/0003_plugin_storage.sql` | kv / documents / index |
| `packages/core/drizzle/0004_plugin_observability.sql` | invocations / audit |
| `apps/edgecart-plugins/src/registry/manifest.ts` | 解析 / 校验 / trustHash |
| `apps/edgecart-plugins/src/registry/install.ts` | 安装 / consent / 启停状态机 |
| `apps/edgecart-plugins/src/runtime/token.ts` | 按 hook 分档 TTL |
| `apps/edgecart-plugins/src/runtime/dispatch.ts` | hook 排序 / 超时 / 熔断 |
| `apps/edgecart-plugins/src/bridge/host.ts` | 完整 capability bridge |
| `apps/edgecart-plugins/src/bridge/egress.ts` | allowlist / SSRF / 凭据注入 |
| `apps/edgecart-plugins/src/storage/kv.ts` | 插件 KV + 条件写 |
| `apps/edgecart-plugins/src/storage/documents.ts` | collection + 索引 |
| `apps/edgecart-plugins/src/observability/audit.ts` | invocation / audit 写入 |
| `packages/plugin-sdk/src/types/hooks.ts` | hook 事件 / 返回类型 |
| `packages/plugin-sdk/src/types/context.ts` | `PluginContext` |
| `packages/plugin-sdk/src/runtime/fetch.ts` | 插件入口解析 token / dispatch |
| `packages/plugin-test/src/host.ts` | mock host / invokeHook |
| `packages/plugin-cli/src/commands/validate.ts` | manifest + bundle 校验 |
| `packages/plugin-cli/src/commands/build.ts` | `@cloudflare/worker-bundler` 打包 |
| `apps/edgecart-admin/src/server/plugins.ts` | 最小管理 API（列表 / 安装 / consent） |
| `apps/edgecart-store/src/plugins/client.ts` | kernel RPC client |

**验收 / Gate G1**：

1. 2 个内部插件（建议 `edgecart.loyalty`、`edgecart.gift-wrap`）可以安装、启用、禁用、卸载。
2. 安装时展示 capabilities / allowedHosts / storage / public routes；权限扩大要重新 consent。
3. `cart:calculate` 与 `checkout:validate` 可在 staging 执行；金额校验、失败策略、超时都覆盖。
4. capability 拒绝、跨 store、token 过期、未声明 collection、非 allowlist 出网都有自动化测试。
5. 每次 invocation 有 invocationId、storeId、pluginId、hook、耗时、CPU、subrequests、结果；审计可查。
6. 插件配置 / 安装变更后缓存失效，storefront 下一次请求生效。
7. p95 在预算内；错误率 < 1%；熔断可手动触发 / 恢复。

**Demo**：admin 安装 loyalty 插件 → storefront cart 调用 → 返回折扣 → 订单落账记录 adjustment → 后台看到 invocation 日志。

**风险**：

- `packages/core` 抽取影响现有 admin → 用 re-export 保持旧 import 路径，分 PR 迁移。
- D1 无交互事务，kernel 的多语句写用 `batch()`；并发/串行化在 staging 压测。
- 安装状态机并发 → 用 DB 行锁 / 条件更新；测试并发 install/update。

### 4.3 P2 — Admin UI（W6–W10，44 pd）

**目标**：让运营 / 商家在后台完成插件的安装、授权、配置、排障；第三方插件 UI 只走声明式 Block，内部插件才允许 React。

**分工**：

- B：管理 API 页面、consent、设置表单、Block renderer、订单面板、i18n / a11y。
- A：提供稳定的管理 RPC / 安装状态 / 日志查询；处理权限与审计。
- C：`plugin-blocks` 校验器、E2E、XSS 测试、文档。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `packages/plugin-blocks/src/admin.ts` | Admin block schema / 校验 |
| `packages/plugin-blocks/src/validate.ts` | 大小 / 嵌套 / URL / 字符串限制 |
| `apps/edgecart-admin/src/server/plugins.ts` | 完整管理 API（列表 / 安装 / consent / 设置 / 日志 / 启停） |
| `apps/edgecart-admin/src/server/app.ts` | 挂载 `pluginsRouter` |
| `apps/edgecart-admin/src/app/dashboard/plugins/page.tsx` | 已安装列表 |
| `apps/edgecart-admin/src/app/dashboard/plugins/[installId]/page.tsx` | 详情 / 设置 / 日志 |
| `apps/edgecart-admin/src/app/dashboard/plugins/registry/page.tsx` | registry 浏览（P4 前可先用 mock） |
| `apps/edgecart-admin/src/components/plugins/BlockRenderer.tsx` | 声明式 Block 渲染 |
| `apps/edgecart-admin/src/components/plugins/ConsentDialog.tsx` | 权限 diff / 确认 |
| `apps/edgecart-admin/src/components/plugins/SettingsForm.tsx` | `settingsSchema` 自动表单 |
| `apps/edgecart-admin/src/components/plugins/OrderPanel.tsx` | 订单详情面板 |
| `apps/edgecart-admin/src/components/plugins/PluginCard.tsx` | 列表卡片 / 状态 |
| `apps/edgecart-admin/src/plugins/registry.ts` | 内部插件 React 组件注册 |
| `apps/edgecart-admin/wrangler.jsonc` | 增加 `services: PLUGIN_KERNEL` |

**验收 / Gate G2**：

1. 运营可以在后台完成：搜索 / 查看 / 安装 / consent / 配置 / 禁用 / 卸载。
2. 权限扩大时弹出 diff，未确认不能升级；public route / MCP tool 变更也触发确认。
3. 设置页支持 string / number / boolean / select / secret / url / email；secret 不回显。
4. Block renderer 支持约定 block；非法 block、超限、外链 / 图片 host 不合规被拒绝。
5. 订单详情面板能加载插件数据 / 执行 action；有确认 / 错误 / loading 状态。
6. 内部插件 React 注册表可加载；第三方不能远程 import React。
7. XSS 测试通过；所有文本按文本节点渲染；URL 白名单生效。
8. 键盘 / 读屏可用；关键文案有 i18n key。

**Demo**：运营在后台安装 loyalty → 配置 API key → 打开订单面板看到积分 → 禁用插件 → storefront 不再调用。

**风险**：

- Block Kit 表达力不足 → 先做最小集合；复杂 UI 用 iframe 或 native。
- 设置表单 secret 处理 → 加密存储、永不回显、审计。
- 管理 API 与 kernel RPC 重复 → admin 只做鉴权 / 参数校验，业务在 kernel。

### 4.4 P3 — Storefront UI（W8–W13，45 pd）

**目标**：让插件能在商品页 / 购物车 / 全站渲染表单、提示和聊天；第三方 JS 不进宿主页，表单可无 JS 工作，聊天用沙箱 iframe。

**分工**：

- B：slot 协议、Block renderer、表单 action、iframe host、聊天示例、a11y。
- A：`edgecart-plugin-assets`、CSP、缓存、性能预算、slot 后端。
- C：E2E、iframe 安全、CSP 测试、文档。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `packages/plugin-blocks/src/storefront.ts` | Storefront block schema |
| `apps/edgecart-plugins/src/slots/render.ts` | `renderSlots()`：解析 / 调用 / 校验 / 缓存 |
| `apps/edgecart-store/src/plugins/client.ts` | kernel RPC client（超时 / 重试 / 降级） |
| `apps/edgecart-store/src/plugins/slots.ts` | slot 注册 / manifest 过滤 |
| `apps/edgecart-store/src/routes/plugins.ts` | 表单 action / webhook 路由 |
| `apps/edgecart-store/src/views/blocks.tsx` | 声明式 Block SSR |
| `apps/edgecart-store/src/views/slots.tsx` | slot 容器 / 排序 / 空态 |
| `apps/edgecart-store/src/components/plugin-iframe.tsx` | iframe host + postMessage bridge |
| `apps/edgecart-store/src/middleware/csp.ts` | `frame-src` / `script-src` / `style-src` |
| `apps/edgecart-plugin-assets/src/index.ts` | R2 资源 / CSP / cache |
| `apps/edgecart-plugin-assets/wrangler.jsonc` | 自定义域名 / R2 binding |
| `apps/edgecart-admin/src/app/dashboard/plugins/[installId]/preview/page.tsx` | slot 预览（可选） |

**验收 / Gate G3**：

1. 商品页 `product.detail.after_price` 能渲染一个「到货通知」表单；无 JS 也能提交，成功 / 失败有反馈。
2. `site.floating` 能渲染聊天按钮；点击后加载独立 origin iframe；握手 / RPC / resize / close 正常。
3. 第三方 iframe 不能读宿主 cookie / localStorage；`allow-same-origin` 未开启；错误 origin 的 `postMessage` 被忽略。
4. CSP `frame-src` 只允许 `plugin-assets` origin；插件页面 `frame-ancestors` 按 store 域名动态返回。
5. Slot 渲染 p95 ≤ 80ms；只调用声明该 slot 的插件；静态贡献缓存 30–60s。
6. 插件超时 / 失败时省略该 contribution，页面不报错；有日志 / 告警。
7. 没有第三方 `<script>` 进入宿主页；没有 `javascript:` / inline event handler。

**Demo**：商品页显示「到货通知」表单并提交成功；右下角聊天按钮打开客服 iframe；后台能看到 slot 调用日志。

**风险**：

- 多 store 自定义域名导致 CSP `frame-ancestors` 难写 → 动态 CSP 或统一 `<store>.edgecart.app` 父页面。
- iframe 性能 / CLS → 懒加载 + 固定占位 + 按钮先渲染。
- 表单 CSRF / 垃圾提交 → token + 限流 + 校验。

### 4.5 P4 — 第三方 Registry（W10–W17，52 pd）

**目标**：让受邀第三方可以发布、签名、被审核、被安装、被灰度、被回滚、被下架；平台可以审计和 kill switch。

**分工**：

- A：publisher / release / 签名 / 审核 / 灰度 / kill switch 后端。
- B：registry UI、publisher portal、审核界面。
- C：publish CLI、provenance、文档、E2E、签名篡改测试。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `packages/core/src/domain/registry.ts` | publisher / release / review / rollout 仓储 |
| `packages/core/drizzle/0005_registry.sql` | publisher / review / rollout 表 |
| `apps/edgecart-plugins/src/registry/publisher.ts` | publisher / key 管理 |
| `apps/edgecart-plugins/src/registry/release.ts` | 不可变 release / 签名校验 |
| `apps/edgecart-plugins/src/registry/review.ts` | 审核状态机 / 权限 diff |
| `apps/edgecart-plugins/src/registry/rollout.ts` | 灰度 / 回滚 / kill switch |
| `apps/edgecart-admin/src/server/registry.ts` | registry 管理 API |
| `apps/edgecart-admin/src/app/dashboard/plugins/registry/page.tsx` | 浏览 / 详情 / 安装 |
| `apps/edgecart-admin/src/app/dashboard/plugins/review/page.tsx` | 审核队列 |
| `apps/edgecart-admin/src/app/dashboard/publisher/page.tsx` | publisher portal |
| `packages/plugin-cli/src/commands/publish.ts` | build / sign / publish |
| `packages/plugin-cli/src/commands/info.ts` | release / review 查询 |
| `docs/plugins/publishing.md` | 发布 / 签名 / 审核 / 版本规则 |
| `docs/plugins/registry.md` | 安装 / 升级 / 回滚 / 下架 |

**验收 / Gate G4**：

1. 第三方 publisher 可以创建身份、上传公钥、发布 release；release 不可变。
2. 平台校验 bundle hash + Ed25519 签名；篡改 / 错 publisher / 错版本被拒绝。
3. 安装 / 升级展示 capability diff；public route / MCP tool / storefront slot 变更触发 re-consent。
4. 审核流支持通过 / 拒绝 / 要求修改；高风险能力单独审核。
5. 灰度支持按 store 百分比 / allowlist；回滚到上一 release；kill switch < 60s 生效。
6. Publisher portal 只能看自己的插件 / 日志 / 安装量。
7. 完成一次第三方 sample plugin 的发布→审核→安装→升级→回滚→下架演练。
8. 签名篡改、伪造 publisher、重放 release 的自动化测试通过。

**Demo**：第三方示例插件从 CLI 发布 → 平台审核 → 运营安装 → 灰度 5% → 回滚 → 下架。

**风险**：

- 签名 / key 管理复杂 → 先 Ed25519 + keyId + 轮换；不做完整 PKI。
- 审核人力不足 → 先 verified partner / 邀请制；社区插件后续。
- 灰度状态与 config cache 不一致 → 版本化 config key + 失效事件。

### 4.6 P5 — 商家自定义（W13–W20，43 pd）

**目标**：让商家用 DSL 或受限 JS 函数实现折扣、运费、订单校验、打标；按 store 隔离，可模拟、可版本化、可回滚、可配额。

**分工**：

- A：DSL parser / evaluator、商家 JS loader、DO facet、配额 / 计量。
- B：商家编辑器、模拟器、版本 / 回滚 UI。
- C：DSL 规范、测试、文档、安全测试。

**交付物（文件级）**：

| 文件 | 内容 |
|---|---|
| `packages/merchant-dsl/src/schema.ts` | DSL zod schema |
| `packages/merchant-dsl/src/parser.ts` | 解析 / 规范化 |
| `packages/merchant-dsl/src/evaluate.ts` | 纯函数求值 |
| `packages/merchant-dsl/src/index.ts` | 导出 |
| `apps/edgecart-plugins/src/merchant/loader.ts` | per-store JS bundle / `LOADER.get` |
| `apps/edgecart-plugins/src/merchant/state.ts` | `StorePluginState` DO / facets |
| `apps/edgecart-plugins/src/merchant/quota.ts` | 配额 / 计量 |
| `apps/edgecart-admin/src/server/merchant.ts` | 商家函数 API |
| `apps/edgecart-admin/src/app/dashboard/merchant-functions/page.tsx` | 列表 |
| `apps/edgecart-admin/src/app/dashboard/merchant-functions/[id]/page.tsx` | 编辑器 / 模拟器 |
| `docs/plugins/merchant-functions.md` | DSL / JS 指南 |
| `docs/plugins/merchant-security.md` | 隔离 / 限制 / 审核 |

**验收 / Gate G5**：

1. 商家可以用 DSL 配置「满 300 减 30」「满额免运费」「限制某些邮编下单」，并能模拟。
2. 复杂场景可以上传 JS 函数；每个 store 独立 worker ID / DO facet，不跨店共享 isolate。
3. 商家函数默认无出网、无 PII、无订单写；只能 propose adjustment / decision。
4. 激活前必须模拟；版本化、可回滚；激活 / 回滚 < 60s 生效。
5. 配额 / 计量按 store / function 记录；超限拒绝并告警。
6. 跨店、无出网、CPU 限制、死循环、超大 payload 的自动化测试通过。
7. 商家后台有模板 / 错误提示 / 预览，不要求写代码也能完成常见规则。

**Demo**：商家后台创建「满 300 减 30」→ 模拟测试 cart → 激活 → storefront 下单看到折扣 → 回滚。

**风险**：

- DSL 表达力不足 → 先覆盖 5–6 个高频模板；复杂需求走 JS 函数。
- 商家 JS 质量 → 限制能力 + 模拟 + 审核 + 熔断。
- DO facet 成本 / 复杂度 → 只对需要状态的函数开启；纯计算函数用无状态 worker。
- 如果 W18 时 DO facet 仍未稳定：P5 只交付无状态 DSL + JS 函数，状态型函数 / facet 延后到 GA 后，不阻塞主流程。

### 4.7 GA 硬化（W21–W22，20 pd）

**目标**：把系统从「能用」推到「可运营」：负载、安全、runbook、灰度、成本、支持。

**交付物**：

- `docs/plugins/operations.md`：10 个 runbook。
- `docs/plugins/security.md`：威胁模型 / 控制 / 审计。
- `docs/plugins/faq.md`：安装 / 升级 / 权限 / 排障。
- 负载报告、容量计划、成本预算。
- 灰度记录 5% → 25% → 100%。
- GA checklist 签署。

**Gate GA 标准**：

1. 负载测试：目标 QPS 下 p95 / 错误率达标；4 并发 / 32 invocation 不触发。
2. 安全：无 critical / high；跨租户、SSRF、XSS、iframe、签名、金额测试全部通过。
3. 运维：kernel / admin / store 回滚演练通过；kill switch < 60s；DB 迁移回滚演练通过。
4. 观测：dashboard / alert / on-call / 日志检索可用。
5. 成本：distinct DW / 请求 / CPU 在预算内；配额生效。
6. 支持：FAQ / runbook / 培训完成；升级 / 回滚 / 下架流程可执行。

---

## 5. 关键接口与数据契约

### 5.1 Manifest v1

文件：`edgecart-plugin.json`（JSON，便于签名）。Schema 在 `packages/plugin-sdk/src/manifest.ts`，校验在 `packages/plugin-host/src/manifest/validate.ts`。

| 字段 | 类型 | 必填 | 规则 |
|---|---|---|---|
| `schemaVersion` | number | 是 | 固定 `1` |
| `id` | string | 是 | `^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$`，≤ 128 字符；建议 `publisher.slug` |
| `name` | string | 是 | ≤ 100 字符 |
| `version` | string | 是 | SemVer 2.0，无 build metadata |
| `description` | string | 否 | ≤ 280 字符 |
| `license` | string | 是 | SPDX 表达式 |
| `publisher.id` | string | 是 | publisher 稳定 ID |
| `publisher.name` | string | 是 | 展示名 |
| `publisher.url` | string | 否 | HTTPS |
| `publisher.security` | string | 是 | 安全联系邮箱 |
| `engines.edgecart` | string | 是 | SemVer range，例如 `>=1.0.0 <2.0.0` |
| `runtime` | enum | 是 | `sandboxed` / `native` / `merchant` |
| `capabilities` | string[] | 是 | 去重；必须在白名单；隐含关系自动展开 |
| `allowedHosts` | string[] | 否 | `network:request` 时非空；裸 hostname / `*.` 子域 |
| `storage` | object | 否 | collection → `{ indexes, uniqueIndexes }` |
| `admin.pages` | array | 否 | `path/label/icon/group`；路径 `/` 开头 |
| `admin.widgets` | array | 否 | `id/title/size` |
| `admin.orderPanels` | array | 否 | `id/title/route` |
| `admin.settingsSchema` | object | 否 | 字段类型白名单 |
| `storefront.slots` | array | 否 | `slot/mode/route/entry` |
| `hooks` | string[] | 是 | 必须在 hook 白名单 |
| `routes` | object | 否 | `permission` / `public` |
| `limits` | object | 否 | `cpuMs` / `subRequests` / `wallMs` |
| `assets` | object | 否 | `entry/basePath` |
| `release.requires` | object | 否 | `env:edgecart` / `env:node` 等 |

**校验规则**：

- 未知字段拒绝（strict）。
- `network:request` 必须至少一个 `allowedHosts`；`network:request:unrestricted` 必须空数组。
- `storage` collection 名 `^[a-z][a-z0-9_]*$`；index 字段名 `^[a-zA-Z][a-zA-Z0-9_]*$`。
- `storefront.slots[].slot` 必须在平台 slot 目录；`mode: iframe` 必须有 `entry`。
- `routes` 的 public route 必须显式声明；public route 是信任契约的一部分。
- `id` / `version` 在 release 内唯一；release 不可变。
- `limits.cpuMs` 不超过平台上限；`wallMs` 不超过 hook 预算。

**trustHash**：

```ts
trustHash = sha256(stableStringify({
  capabilities: sorted(capabilities),
  allowedHosts: sorted(allowedHosts),
  storage: canonicalStorage(storage),
  publicRoutes: sorted(publicRouteKeys(routes)),
  storefront: canonicalSlots(storefront.slots),
  admin: canonicalAdminSurfaces(admin),
}));
```

- 用稳定 key 排序 + 无空格 JSON；任何影响信任契约的字段变化 → 新 hash → 重新 consent。
- 仅描述 / 图标 / README 变化不影响 hash。

#### 5.1.1 Bundle 格式

源码：

```text
my-plugin/
├── edgecart-plugin.json      # 源 manifest
├── package.json
├── src/plugin.ts             # definePlugin()
├── assets/                   # 可选：iframe / 静态资源
└── tests/
```

构建产物：

```text
dist/
├── manifest.json             # 从 edgecart-plugin.json 生成，含 hooks/routes 发现结果
├── backend.js                # 单文件 ESM，已 bundle
├── assets/                   # 可选
├── README.md
└── icon.png
```

打包 / 限制：

- 发布包 `plugin.tar.gz`，解压后总大小 ≤ 512KB，单文件 ≤ 256KB，≤ 50 个文件。
- `backend.js` 不能 import Node 内置模块；不能依赖未 bundle 的 npm 包。
- 构建期用 `@cloudflare/worker-bundler` 的 `createWorker()` 处理 TS / npm 依赖；运行时不 bundle。
- 发布时计算 `sha256(tar.gz)`，写入 `plugin_releases.bundle_hash`；签名覆盖 `manifest` + `bundle_hash`。
- 资源文件（iframe / 图片）发布到 R2 `PLUGIN_ASSETS`，路径 `/{pluginId}/{version}/...`，不可变缓存。

### 5.2 Hook 协议

**Invocation envelope**（kernel → plugin）：

```ts
type HookInvocation = {
  v: 1;
  invocationId: string;      // ULID
  hook: string;              // e.g. "cart:calculate"
  storeId: string;
  installId: string;
  pluginId: string;
  payload: unknown;          // 按 hook schema
  context: {
    requestId: string;
    locale?: string;
    currency?: string;
    now: string;             // ISO；同步 hook 唯一时间源
    actor?: { type: "admin" | "customer" | "system"; id?: string };
  };
  token: string;             // 短期 HMAC token
};
```

**Response**：

```ts
type HookResponse =
  | { ok: true; value?: unknown }
  | { ok: false; error: { code: string; message?: string } }
  | { ok: false; rejected: { reason: string } }; // policy hook
```

**Hook catalog（P1/P3 首批）**：

| Hook | 类型 | 预算 | 失败策略 | 返回 |
|---|---|---|---|---|
| `cart:beforeAddLine` | filter | 20ms | fail-open（记录） | 修改后的 line / void |
| `cart:calculate` | filter | 50ms | fail-closed | `{ adjustments: Adjustment[] }` |
| `checkout:validate` | policy | 50ms | fail-closed | `{ allow, reason? }` |
| `order:beforeCreate` | filter | 50ms | fail-closed | 修改后的 order draft |
| `order:created` | action | 5s async | at-least-once | void |
| `product:beforeRender` | filter | 20ms | fail-open | 修改后的 product view |
| `storefront:slot` | ui | 40ms | 省略 | `{ blocks?, iframe? }` |
| `admin:page` | ui | 100ms | 显示错误 | Block response |
| `plugin:install/activate/deactivate/uninstall` | lifecycle | 30s | 安装失败 / 回滚 | void |
| `cron:daily` | cron | 15min | 重试 / 死信 | void |

**金额调整**：

```ts
type Adjustment = {
  kind: "line_discount" | "order_discount" | "shipping_discount" | "surcharge";
  targetId?: string;
  code?: string;
  amount: { currency: string; minorUnits: number }; // 非负整数
  message?: string;
  metadata?: Record<string, string>;
};
```

宿主校验：

- 币种一致；金额非负整数；折扣不超过行 / 订单小计；不能改税费；不能改支付总额。
- 多个插件按固定阶段顺序叠加；宿主重新计算总额；非法调整整条丢弃。
- 订单保存 `appliedAdjustments`（pluginId / version / amount / code）用于审计 / 退款 / 对账。

### 5.3 Capability 矩阵

| 能力 | 作用域 | Bridge 方法（示例） | 风险 |
|---|---|---|---|
| `catalog:read` | store | `catalogGetProduct` / `catalogListProducts` | 低 |
| `catalog:write` | store | `catalogUpsertProduct` | 中 |
| `cart:read` | current cart | `cartGet` | 低 |
| `cart:write` | current cart | `cartAddLine` / `cartUpdateLine` | 中 |
| `checkout:read` | current checkout | `checkoutGet` | 低 |
| `checkout:validate` | current checkout | policy only | 高（可拒绝下单） |
| `orders:read` | store / current order | `ordersGet` / `ordersList` | 中 |
| `orders:write` | store | `ordersUpdateTags` / `ordersFulfill` | 高 |
| `customers:read` | current customer | `customersGetMasked` | 中 |
| `customers:pii` | store | `customersGet` | 高 |
| `discounts:propose` | current cart | `discountPropose` | 中 |
| `shipping:rates:propose` | current cart | `shippingProposeRates` | 中 |
| `payments:read` | current order | `paymentsGetStatus` | 中 |
| `payments:charge` | store | `paymentsCharge`（宿主代调用） | 极高 |
| `inventory:read` | store | `inventoryGet` | 低 |
| `inventory:write` | store | `inventoryReserve` / `release` | 高 |
| `email:send` | store | `emailSend` | 中 |
| `network:request` | store | `httpFetch` | 高 |
| `network:request:unrestricted` | store | `httpFetch` | 极高 |
| `storage` | install | `storageGet` / `storageQuery` | 中 |
| `settings` | install | `settingsGet` / `settingsSet` | 低 |
| `secrets:read` | install | `secretsGet` | 极高 |
| `admin:ui` | store | `adminBlock` | 中 |
| `storefront:ui` | store | `storefrontSlot` | 中 |
| `hooks.policy:register` | store | policy hook | 高 |
| `webhooks:receive` | store | public route | 高 |
| `jobs:schedule` | store | cron | 中 |

规则：

1. storeId 只从 token / 宿主上下文取，插件参数里的 storeId 忽略。
2. 当前上下文能力绑定 token 的 `subject`（cartId / customerId / orderId）。
3. `secrets:read` 默认不授予；优先 egress gateway 注入。
4. 未声明 capability 的 hook 在安装 / 校验期拒绝。
5. 能力扩大必须重新 consent。

### 5.4 Kernel RPC

`PluginKernel` 默认导出（`WorkerEntrypoint`）：

```ts
interface PluginKernel {
  invokeHook(input: {
    storeId: string;
    hook: string;
    payload: unknown;
    context: InvocationContext;
    actor?: Actor;
  }): Promise<HookResult>;

  invokeRoute(input: {
    storeId: string;
    installId: string;
    route: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
    context: InvocationContext;
    actor?: Actor;
  }): Promise<RouteResult>;

  renderSlots(input: {
    storeId: string;
    slots: string[];
    context: StorefrontContext;
    budgetMs?: number;
  }): Promise<SlotContribution[]>;

  // admin 管理
  listInstalls(storeId: string): Promise<InstallSummary[]>;
  getInstall(storeId: string, installId: string): Promise<InstallDetail>;
  resolveInstall(storeId: string, releaseId: string): Promise<ConsentRequirement>;
  install(storeId: string, releaseId: string, actor: Actor): Promise<InstallResult>;
  consent(storeId: string, installId: string, trustHash: string, actor: Actor): Promise<void>;
  setEnabled(storeId: string, installId: string, enabled: boolean, actor: Actor): Promise<void>;
  uninstall(storeId: string, installId: string, deleteData: boolean, actor: Actor): Promise<void>;
  updateSettings(storeId: string, installId: string, values: Record<string, unknown>, actor: Actor): Promise<void>;
  getLogs(storeId: string, installId: string, cursor?: string): Promise<LogPage>;
  simulate(storeId: string, installId: string, hook: string, payload: unknown): Promise<HookResult>;
}
```

**调用方信任**：kernel 不盲信 `storeId`；admin 调用前校验 session + membership + `plugins:manage`，store 调用前校验 storefront context；kernel 对 admin 请求再做一次 membership 校验或要求内部 token。

**安装状态机**：

| 状态 | 允许转移 | 说明 |
|---|---|---|
| `pending_consent` | `installing` / `removed` | 已解析 manifest，等待权限确认 |
| `installing` | `active` / `failed` | 写 installation，跑 `plugin:install` |
| `active` | `disabled` / `upgrading` / `uninstalling` | 正常可用 |
| `disabled` | `active` / `uninstalling` | 保留数据，不调用 |
| `upgrading` | `active` / `failed` | 切 release，跑 `plugin:upgrade` |
| `uninstalling` | `removed` / `failed` | 跑 `plugin:uninstall`；默认保留数据 |
| `failed` | `installing` / `removed` | 可重试 / 放弃 |
| `removed` | — | 逻辑删除；数据按保留策略清理 |

- 所有转移写 `plugin_audit_log`；并发转移用 DB 条件更新 / 行锁。
- `consent` 必须匹配当前 `trustHash`；不匹配返回 `CONSENT_REQUIRED`。
- `active` 才允许 hook / route / slot 调用；`disabled` / `failed` 直接跳过。

### 5.5 Bridge RPC

`PluginHost` 是 `WorkerEntrypoint`，通过 `ctx.exports.PluginHost({ props: { pluginId } })` 注入动态 Worker。方法统一第一个参数是 token：

```ts
interface PluginHost {
  // catalog
  catalogGetProduct(token: string, id: string): Promise<ProductDTO>;
  catalogListProducts(token: string, query: ProductQuery): Promise<ProductPage>;
  // cart
  cartGet(token: string): Promise<CartDTO>;
  cartAddLine(token: string, input: AddLineInput): Promise<CartDTO>;
  cartUpdateLine(token: string, input: UpdateLineInput): Promise<CartDTO>;
  // orders
  ordersGet(token: string, id: string): Promise<OrderDTO>;
  // customers
  customersGetMasked(token: string, id: string): Promise<CustomerMaskedDTO>;
  // discount / shipping
  discountPropose(token: string, input: DiscountInput): Promise<Adjustment[]>;
  shippingProposeRates(token: string, input: ShippingInput): Promise<ShippingRate[]>;
  // storage
  storageGet(token: string, collection: string, id: string): Promise<unknown>;
  storageQuery(token: string, collection: string, query: StorageQuery): Promise<StoragePage>;
  storagePut(token: string, collection: string, id: string, value: unknown): Promise<void>;
  // settings
  settingsGet(token: string, key: string): Promise<unknown>;
  settingsSet(token: string, key: string, value: unknown): Promise<void>;
  // egress
  httpFetch(token: string, request: HttpRequest): Promise<HttpResponse>;
  // email
  emailSend(token: string, message: EmailMessage): Promise<void>;
}
```

**实现约束**：

- `#authorize(token, capability)` 必须是真正私有（`#`），不能是 TypeScript `private`。
- `storage*` 还要校验 collection 在 manifest `storage` 声明内。
- `httpFetch` 委托 `EgressGateway`，按 install 的有效 allowlist 校验。
- 返回 DTO，不返回 DB 行 / 内部字段。
- 每个方法写 audit（actor / plugin / store / capability / latency / result）。

### 5.6 错误码

| 错误码 | HTTP / RPC | 含义 | 处理 |
|---|---|---|---|
| `PLUGIN_NOT_FOUND` | 404 | install / plugin 不存在 | 提示刷新 |
| `RELEASE_NOT_FOUND` | 404 | release 不存在 / 已下架 | 提示选择其他版本 |
| `INSTALL_INACTIVE` | 409 | 安装未激活 / 已禁用 | 提示启用 |
| `CONSENT_REQUIRED` | 409 | 需要重新 consent | 弹出 diff |
| `CAPABILITY_DENIED` | 403 | token 无该能力 | 记录审计；插件 bug |
| `PLUGIN_MISMATCH` | 403 | token pluginId 不匹配 | 拒绝 |
| `TOKEN_EXPIRED` | 401 | token 过期 | 重新签发 |
| `BUNDLE_NOT_FOUND` | 500 | R2 缺少 bundle | 告警；下架 |
| `BUNDLE_HASH_MISMATCH` | 400 | bundle 与 release 不一致 | 拒绝安装 / 加载 |
| `SIGNATURE_INVALID` | 400 | 签名校验失败 | 拒绝 |
| `MANIFEST_INVALID` | 400 | manifest 校验失败 | 返回字段错误 |
| `HOOK_TIMEOUT` | 504 | 插件超时 | 按 hook 策略降级 |
| `HOOK_REJECTED` | 200 | policy 拒绝 | 返回 reason |
| `RATE_LIMITED` | 429 | 超配额 / 限流 | 退避 / 告警 |
| `QUOTA_EXCEEDED` | 429 | 存储 / 调用 / 出网超限 | 商家后台提示 |
| `INTERNAL` | 500 | 未分类错误 | 记录 traceId |

### 5.7 Admin Block 协议

**响应结构**：

```ts
type BlockResponse = {
  blocks: AdminBlock[];
  toast?: { message: string; type: "success" | "error" | "info" };
  patch?: EditorPatch; // 可选：编辑器字段补丁
};
```

**P2 支持的 block 子集**：

| Block | 字段 | 用途 |
|---|---|---|
| `page` | `title` / `description` / `back?` | 页面头 |
| `header` | `text` | 分区标题 |
| `section` | `text` / `fields?` | 说明 / 键值 |
| `divider` | — | 分隔 |
| `form` | `fields` / `submit` | 设置 / 操作 |
| `text_input` | `name` / `label` / `placeholder?` / `required?` | 单行文本 |
| `textarea` | 同上 | 多行文本 |
| `number_input` | `min?` / `max?` / `step?` | 数字 |
| `select` | `options` | 下拉 |
| `toggle` | `default?` | 开关 |
| `secret_input` | `label` / `configured?` | 密钥（只写） |
| `table` | `columns` / `rows` / `page_action_id?` | 列表 |
| `actions` | `elements` | 按钮 / 链接 / 菜单 |
| `callout` | `tone` / `text` | 提示 |
| `image` | `src` / `alt` / `href?` | 图片 |
| `empty_state` | `title` / `description` / `action?` | 空态 |
| `tabs` | `tabs` | 可选 |
| `toast` | 响应级 | 成功 / 失败 |

**交互**：

```ts
type AdminInteraction =
  | { type: "page_load"; page: string }
  | { type: "form_submit"; action_id: string; block_id?: string; values: Record<string, unknown> }
  | { type: "block_action"; action_id: string; block_id?: string; value?: unknown };
```

**限制**（与 EmDash 对齐）：

- 响应 ≤ 256 KiB；嵌套 ≤ 20 层；节点 ≤ 2,000；数组 ≤ 1,000 项；字符串 ≤ 64 KiB。
- 文本只按文本节点渲染；不接受 HTML / inline style / script。
- 外部图片 HTTPS + `allowedHosts`（或 `network:request:unrestricted`）；站内图片只允许相对路径。
- 链接只允许站内 target / HTTPS / mailto；`noopener noreferrer`。
- 表单字段类型白名单；`secret_input` 只写，不回显。
- 所有 private admin route 默认需要 session + `plugins:manage`（或声明的更窄权限）+ `X-EmDash-Request: 1` 等价 CSRF header（edgecart 用 `X-EdgeCart-Request: 1`）。

**渲染器实现**：`apps/edgecart-admin/src/components/plugins/BlockRenderer.tsx`，使用现有 shadcn/ui 组件；每个 block 一个 renderer；未知 block 直接报错并上报（不要静默忽略）。

### 5.8 Storefront Slot 协议

**Slot 目录（P3）**：

| Slot | Context | 允许模式 | 典型用途 |
|---|---|---|---|
| `header.after` | store / locale / cart summary | block | 公告条 |
| `product.detail.before_title` | product | block | 标签 / 预售 |
| `product.detail.after_price` | product / variant | block / iframe | 到货通知 / 分期 |
| `product.detail.after_description` | product | block | 评价 / FAQ |
| `cart.line.after` | cart / line | block | 赠品 / 刻字 |
| `cart.summary.before_total` | cart | block | 积分 / 折扣 |
| `checkout.after_contact` | checkout | block | 地址提示 |
| `order.confirmation.after` | order | block / iframe | 忠诚度 / 客服 |
| `site.floating` | store / locale | block / iframe | 聊天 / Cookie |
| `footer.before` | store | block | 信任徽章 |

**请求**：

```ts
type SlotRequest = {
  storeId: string;
  slots: string[];
  context: {
    requestId: string;
    locale: string;
    currency: string;
    page: { type: "product" | "cart" | "checkout" | "order" | "other"; id?: string };
    customer?: { id?: string; segment?: string };
    cart?: { id?: string; subtotalMinorUnits?: number; currency?: string };
  };
};
```

**贡献**：

```ts
type SlotContribution = {
  slot: string;
  installId: string;
  pluginId: string;
  priority: number;
  mode: "block" | "iframe";
  blocks?: StorefrontBlock[];
  iframe?: {
    src: string;            // 独立 origin
    title: string;
    minHeight?: number;
    maxHeight?: number;
    sandbox?: string;       // 平台固定，不允许插件覆盖
    tokenEndpoint?: string; // 由 kernel 签发 iframe token
  };
};
```

**Storefront Block 子集**：

| Block | 字段 |
|---|---|
| `text` | `text` / `tone?` |
| `image` | `src` / `alt` / `href?` |
| `form` | `action` / `fields` / `submit` |
| `text_input` / `email_input` / `tel_input` / `textarea` / `select` / `checkbox` | 标准字段 |
| `button` | `label` / `href?` / `action?` / `style?` |
| `callout` | `tone` / `text` |
| `product_list` | `productIds` |
| `countdown` | `endsAt` / `label?` |
| `chat_launcher` | `label` / `iframe` |

**渲染规则**：

- 服务端 SSR；无插件 JS。
- Block 文本按文本节点转义；不接受 HTML。
- 图片：HTTPS + `allowedHosts` 或站内相对路径。
- 表单 action：宿主生成 `/api/plugins/{installId}/actions/{action}`，带 CSRF / store token / slot context；插件不能传任意 URL。
- 排序：slot + priority + installId；同一 slot 最多 3 个 contribution。
- 缓存：静态贡献按 `storeId + slot + pluginVersion + locale` 缓存 30–60s；价格 / 库存 / cart 相关不缓存或用更细 key。
- 超时 / 失败：省略该 contribution；记录 `plugin_invocations`；不阻塞页面。
- 空态：没有贡献时不渲染容器。

### 5.9 Iframe / postMessage 协议

**Origin**：`https://plugin-assets.edgecart.dev`（生产）；staging 用独立域名。**不要**用 storefront 域名反代。

**sandbox**：`allow-scripts allow-forms`（按需 `allow-popups` / `allow-clipboard-write`）；**不加 `allow-same-origin`**，除非 iframe 是独立 origin 且确实需要自己的 cookie / storage。不要同时给 `allow-scripts` + `allow-same-origin` 且与宿主同源。

**握手**：

1. iframe 加载后向宿主 `postMessage({ type: "edgecart:ready" }, hostOrigin)`。
2. 宿主校验 `event.origin === pluginOrigin`，再发 `edgecart:init`（token / locale / currency / theme tokens / context）。
3. iframe 校验 `event.origin === hostOrigin`，保存 token，进入 ready。
4. 双向 RPC：
   - iframe → host: `{ type: "edgecart:rpc", id, method, params }`
   - host → iframe: `{ type: "edgecart:rpc_result", id, result }` / `{ type: "edgecart:rpc_error", id, error }`
5. iframe → host: `{ type: "edgecart:resize", height }`；宿主 clamp 到 min/max。
6. iframe → host: `{ type: "edgecart:close" }`；宿主关闭 modal。
7. 错误：`{ type: "edgecart:error", code, message }`。

**RPC 白名单（P3）**：

| 方法 | 能力 | 说明 |
|---|---|---|
| `cart.getSummary` | `cart:read` | 当前 cart 金额 / 行数 |
| `customer.getProfile` | `customers:read` | 脱敏资料 |
| `discount.apply` | `discounts:propose` | 应用折扣建议 |
| `chat.log` | `storefront:ui` | 记录聊天事件（可选） |

**安全规则**：

- 双方严格校验 `event.origin`；不接受 `*`。
- token 通过 `postMessage` 传，不放 URL；5 分钟 TTL；绑定 install / store / customer / capability 子集。
- iframe 不能读宿主 cookie / localStorage；需要自己的会话就用 token。
- CSP：storefront `frame-src https://plugin-assets.edgecart.dev`；插件页 `default-src 'self'; connect-src ...; frame-ancestors <store domains>`。
- 多 store 自定义域名：`frame-ancestors` 由边缘按 store 动态返回，或统一 `<store>.edgecart.app` 父页面。
- 高度自适应：`ResizeObserver` + `postMessage`；宿主设 min/max，避免 CLS。
- 懒加载：`loading="lazy"` + IntersectionObserver；聊天按钮先渲染，点击再加载 iframe。
- 可访问性：`title`、焦点管理、Esc 关闭、`aria-modal`。

### 5.10 Invocation Token

```ts
type InvocationToken = {
  v: 1;
  installId: string;
  storeId: string;
  pluginId: string;
  capabilities: string[];
  requestId: string;
  subject?: {
    customerId?: string;
    cartId?: string;
    orderId?: string;
  };
  exp: number; // epoch ms
};
```

- 签名：HMAC-SHA256，密钥 `TOKEN_SECRET`（Secrets Store）；`v1.<base64url(payload)>.<base64url(sig)>`。
- TTL：同步 hook 30s；异步 action 5min；cron / 长任务 15min。
- 轮换：`TOKEN_SECRET` 支持 `current` + `previous`，验证时依次尝试；旧 token 到期后移除。
- 校验：签名、`exp`、`pluginId`、install 有效、store 一致、capability 包含。
- 撤销：`plugin_invocations` 记录 `requestId`；kill switch 后新 token 不再签发；已签发 token 短期失效可接受。
- 不要放 PII / secret；token 可能被插件外传，按短期 bearer 处理。

### 5.11 数据库与迁移

**迁移清单**：

| 文件 | 表 | 目的 | 回滚 |
|---|---|---|---|
| `0001_stores_members.sql` | `stores`, `store_members` | 多租户基础 / 权限 | drop tables（先备份） |
| `0002_plugin_registry.sql` | `plugin_publishers`, `plugin_packages`, `plugin_releases`, `plugin_installations`, `plugin_consents` | 控制面 / publisher | 保留数据，停用；不 drop |
| `0003_plugin_storage.sql` | `plugin_kv`, `plugin_documents`, `plugin_document_index` | 插件私有数据 | 保留；按 install 清理 |
| `0004_plugin_observability.sql` | `plugin_invocations`, `plugin_audit_log`, `plugin_usage_daily` | 审计 / 计量 | 按分区 drop |
| `0005_registry.sql` | `plugin_reviews`, `plugin_rollouts` | 审核 / 灰度 | 保留 |
| `0006_indexes.sql` | 索引 / 分区 | 性能 | drop index |
| `0007_merchant.sql` | `merchant_functions`, `merchant_function_versions`, `merchant_function_runs` | 商家函数定义 / 版本 / 运行记录 | 保留；按 store 清理 |

**关键列**：

```
stores(id, name, domain, status, settings, created_at, updated_at)
store_members(store_id, user_id, role, created_at, primary key(store_id, user_id))

plugin_packages(id, publisher_id, slug, name, description, created_at)
plugin_releases(id, package_id, version, manifest jsonb, trust_hash, bundle_key,
                bundle_hash, signature, signature_key_id, provenance jsonb,
                published_at, yanked_at)

plugin_installations(id, store_id, release_id, status, granted_capabilities jsonb,
                     trust_hash, settings_encrypted jsonb, installed_by,
                     installed_at, updated_at, disabled_at, deleted_at)

plugin_consents(id, installation_id, release_id, capabilities jsonb,
                accepted_by, accepted_at)

plugin_kv(install_id, store_id, key, value jsonb, revision bigint, updated_at,
          primary key(install_id, key))

plugin_documents(install_id, store_id, collection, doc_id, data jsonb,
                 revision bigint, created_at, updated_at,
                 primary key(install_id, collection, doc_id))

plugin_document_index(install_id, collection, field, value_text, value_num, doc_id)

plugin_invocations(id, request_id, trace_id, store_id, install_id, plugin_id,
                   plugin_version, hook, status, cpu_ms, subrequests,
                   duration_ms, error_code, created_at)

plugin_audit_log(id bigserial, store_id, install_id, actor_id, action,
                 capability, detail jsonb, created_at)

plugin_usage_daily(store_id, install_id, day, invocations, cpu_ms, subrequests,
                   egress_bytes, storage_bytes, primary key(store_id, install_id, day))

plugin_publishers(id, name, github_login, public_key, key_id, api_key_hash, status, created_at)

plugin_reviews(id, release_id, status, reviewer_id, notes, created_at, decided_at)

plugin_rollouts(id, release_id, store_id, percentage, status, created_at, updated_at)

merchant_functions(id, store_id, name, kind, current_version, status,
                   created_by, created_at, updated_at)
merchant_function_versions(id, function_id, version, source jsonb, status,
                           created_at, activated_at)
merchant_function_runs(id, store_id, function_id, version, hook, status,
                       duration_ms, error_code, created_at)
```

**索引 / 分区**：

- `plugin_installations(store_id, status)`；`plugin_installations(store_id, release_id)` unique。
- `plugin_invocations(store_id, created_at)`、`(install_id, created_at)`；按月分区；保留 90 天。
- `plugin_audit_log(store_id, created_at)`、`(install_id, created_at)`；保留 180 天。
- `plugin_documents` 的查询走 `plugin_document_index`；MVP 不做任意 JSON 查询。
- `plugin_releases(package_id, version)` unique。

**迁移策略**：

- 所有迁移先 staging，再 prod-canary，再 prod。
- 插件表采用 **expand / contract**：先加表 / 列，双写或回填，再切换读，最后删除旧列。
- 禁止在业务高峰执行大表 DDL；使用 `CREATE INDEX CONCURRENTLY`（如可用）。
- 迁移脚本可重入；失败可重试。
- 备份 / 恢复演练：至少一次从备份恢复 `plugin_installations` + `plugin_kv`。

**数据保留**：

- `plugin_invocations` 90 天；聚合指标写 Analytics Engine / 长期存储。
- `plugin_audit_log` 180 天；金额 / 支付相关 1 年。
- 卸载后插件数据默认保留 30 天；商家可选择立即删除。
- GDPR：`plugin:export` / `plugin:delete` hook；平台按 store / customer 触发。

### 5.12 配置草案

**`apps/edgecart-plugins/wrangler.jsonc`**：

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "edgecart-plugins",
  "main": "src/index.ts",
  "compatibility_date": "2026-01-01",
  "compatibility_flags": ["nodejs_compat"],
  "worker_loaders": [{ "binding": "LOADER" }],
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "edgecart",
      "database_id": "<D1_DATABASE_ID>",
      "migrations_dir": "drizzle/migrations"
    }
  ],
  "r2_buckets": [
    { "binding": "PLUGIN_BUNDLES", "bucket_name": "edgecart-plugin-bundles" }
  ],
  "kv_namespaces": [
    { "binding": "PLUGIN_CONFIG", "id": "<KV_ID>" }
  ],
  "durable_objects": {
    "bindings": [
      { "name": "STORE_PLUGIN_STATE", "class_name": "StorePluginState" }
    ]
  },
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["StorePluginState"] }
  ],
  "queues": {
    "producers": [{ "binding": "PLUGIN_EVENTS", "queue": "edgecart-plugin-events" }],
    "consumers": [{ "queue": "edgecart-plugin-events", "max_batch_size": 10 }]
  },
  "observability": { "enabled": true, "head_sampling_rate": 1 }
}
```

**`apps/edgecart-admin/wrangler.jsonc` 追加**：

```jsonc
{
  "services": [
    { "binding": "PLUGIN_KERNEL", "service": "edgecart-plugins" }
  ]
}
```

- admin 不添加 `worker_loaders`；不导出 `PluginBridge`。
- `compatibility_date` 保持现状即可；如果后续要 `ctx.exports` 再调整。

**`apps/edgecart-store/wrangler.jsonc` 追加**：

```jsonc
{
  "services": [
    { "binding": "PLUGIN_KERNEL", "service": "edgecart-plugins" }
  ]
}
```

- store 不添加 `worker_loaders`。
- 表单 action / CSP middleware 需要读取 store 配置；P3 前确认数据来源。

**`apps/edgecart-plugin-assets/wrangler.jsonc`**：

```jsonc
{
  "name": "edgecart-plugin-assets",
  "main": "src/index.ts",
  "compatibility_date": "2026-01-01",
  "r2_buckets": [
    { "binding": "PLUGIN_ASSETS", "bucket_name": "edgecart-plugin-assets" }
  ],
  "routes": [
    { "pattern": "plugin-assets.edgecart.dev/*", "zone_name": "edgecart.dev" }
  ],
  "observability": { "enabled": true }
}
```

**`packages/plugin-sdk/package.json`**：

```jsonc
{
  "name": "@edgecart/plugin-sdk",
  "version": "0.1.0",
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./manifest": "./src/manifest.ts",
    "./types": "./src/types/index.ts"
  },
  "peerDependencies": {
    "zod": "^3.24.0"
  }
}
```

**`packages/core/package.json`**：

```jsonc
{
  "name": "@edgecart/core",
  "version": "0.1.0",
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./db": "./src/db/index.ts",
    "./domain": "./src/domain/index.ts"
  },
  "dependencies": {
    "drizzle-orm": "^0.44.6",
    "zod": "^3.24.0"
  }
}
```

**Feature flags / 环境变量**：

| 变量 | 默认 | 作用 |
|---|---|---|
| `PLUGIN_RUNTIME_ENABLED` | `false` | kernel 总开关 |
| `PLUGIN_STORE_ALLOWLIST` | empty | 允许使用插件的 store id 列表 |
| `PLUGIN_UI_MODE` | `off` | `off` / `block` / `iframe` / `all` |
| `PLUGIN_MERCHANT_FUNCTIONS` | `false` | 商家函数开关 |
| `PLUGIN_REGISTRY_ENABLED` | `false` | 第三方 registry 开关 |
| `PLUGIN_MAX_SYNC_PLUGINS` | `3` | 每个同步 hook 最大插件数 |
| `PLUGIN_KILL_SWITCH` | `false` | 全局停用 |

### 5.13 商家函数执行

**存储**：`merchant_functions` / `merchant_function_versions`（`0007_merchant.sql`）。

| 字段 | 说明 |
|---|---|
| `kind` | `dsl` / `js` |
| `source` | DSL JSON / JS 源码（bundle 后存 R2） |
| `current_version` | 当前激活版本 |
| `status` | `draft` / `active` / `disabled` |
| `store_id` | 所属 store |

**DSL**：

- 在宿主进程内求值，不创建 Dynamic Worker。
- 输入：`RuleContext`（cart / customer / store / now / currency）。
- 输出：`Adjustment[]` / `{ allow, reason }` / `{ tags }`。
- 只支持白名单字段 / 操作符 / 调整类型；无循环、无网络、无随机。
- 求值失败 → 按 hook 策略处理；记录 `merchant_function_runs`。

**JS 函数**：

- Worker ID：`merchant:${storeId}:${functionId}:${version}`，per-store，不共享 isolate。
- 入口：`export default { "cart:calculate": ... }`，由 SDK 包装。
- 环境：`HOST` stub + token；`globalOutbound: null`；无 `nodejs_compat`。
- 限制：CPU 10ms、subrequests 5、wall 1s；默认无 storage（需要状态时用 DO facet）。
- 发布：bundle 存 R2；激活时切换 `current_version`；旧版本保留用于回滚。

**执行顺序（`cart:calculate` 示例）**：

1. 平台原生定价 / 税费。
2. 商家 DSL（同 store 多条规则按 priority / id）。
3. 商家 JS 函数（同 store，按 priority / id）。
4. 第三方插件的 `cart:calculate`（按 manifest priority / install id）。
5. 宿主最终校验 / 叠加 / 落账。

> 顺序固定、可配置；不要让第三方插件在商家规则之前改总额。Policy hook（`checkout:validate`）任一拒绝即失败，顺序不影响 allow/deny。

**模拟**：

- `simulate` 用 draft 版本 + 测试 cart，不写订单 / 不发邮件 / 不出网。
- 返回 adjustments / decisions / 执行耗时 / 错误。
- 激活前必须至少一次成功模拟；管理员可跳过（需审计）。

**配额**：

- 每 store 函数数、每函数调用 / 天、CPU / 出网 / 存储；超限返回 `QUOTA_EXCEEDED`。
- 计量写 `plugin_usage_daily` 或 `merchant_function_usage_daily`（P5 可复用）。

---

## 6. 数据与迁移实施

### 6.1 迁移顺序与依赖

```
0000_init_betterauth (existing)
  → 0001_stores_members
  → 0002_plugin_registry
  → 0003_plugin_storage
  → 0004_plugin_observability
  → 0005_registry
  → 0006_indexes
  → 0007_merchant
```

**依赖**：

- `0001` 必须先于所有插件表（安装需要 `store_id` / 权限）。
- `0002` 必须先于 `0003` / `0004` / `0005`。
- `0003` 与 `0004` 可并行；`0005` 依赖 `0002`。
- `0006` 最后；大表索引使用 `CONCURRENTLY`。

### 6.2 回填 / 兼容

- 现有 `Store` 是 mock / stub；上线前创建至少一个默认 store，并把现有用户绑定为 owner（如果已有真实数据）。
- `store_members` 回填：现有 admin 用户 → 默认 store owner；后续支持邀请 / 角色。
- 插件表初始为空；不需要回填。
- 旧 admin API `/stores` 改为从 `packages/core` 读；保留一个兼容层，避免前端一次性改动。
- 旧 `Store` 类型从 `apps/edgecart-admin/src/types/store.ts` 移到 `packages/core/src/domain/store.ts`，admin re-export。

### 6.3 迁移测试

| 测试 | 内容 | 通过标准 |
|---|---|---|
| fresh DB | 从 0000 跑到最新 | 无错误；schema 与 Drizzle 一致 |
| existing DB | 在 staging 克隆上跑 | 数据不丢；旧 API 可用 |
| rollback | 每个迁移的 down / restore | 可回到上一版本 |
| backfill | 现有用户 → store_members | 数量 / 角色正确 |
| concurrent install | 同一 store 并发 install | 只有一个成功；另一个 409 |
| large table | `plugin_invocations` 100 万行 | 查询 / 分区 / 清理达标 |

### 6.4 备份与恢复

- 依赖 D1 现有备份；插件表与主库同库。
- 每周一次恢复演练（staging）；记录 RTO / RPO。
- `plugin_kv` / `plugin_documents` 导出：按 install 导出 JSON；用于卸载 / GDPR。
- DO facet 数据（P5）单独备份 / 导出；不能只依赖 D1 备份。

---

## 7. 安全实施

### 7.1 威胁模型 → 任务映射

| 威胁 | 控制 | 任务 | 验证 |
|---|---|---|---|
| 跨租户读数据 | token 绑定 storeId / subject；bridge 校验 | KER-04/05 | 跨店测试 |
| 越权能力 | capability 白名单；未声明拒绝 | KER-05 | capability 矩阵测试 |
| 出网外传 | `globalOutbound: null`；`HOST.httpFetch` + allowlist | KER-06 | SSRF / 非 allowlist 测试 |
| SSRF | 禁私网 / metadata / 非 HTTP(S) / 重定向 | KER-06 | 安全用例 |
| XSS（admin） | Block schema / 文本节点 / URL 白名单 | ADM-05 / QA-03 | XSS payload |
| XSS / 点击劫持（storefront） | 声明式 block / iframe 独立 origin / CSP | SF-02/04/07 | iframe 测试 |
| 供应链 | 签名 / hash / publisher 审核 | KER-03 / REG-02/06 | 篡改测试 |
| 令牌重放 | 短 TTL / requestId / 撤销 | KER-04 | 过期 / 重放 |
| 金额篡改 | 宿主校验 / 上限 / 审计 | KER-08 / P0-06 | 负金额 / 错币种 |
| 资源耗尽 | CPU / subrequest / wall / 熔断 | KER-08 / GA-01 | 死循环 / 大 payload |
| 商家代码滥用 | per-store ID / 无出网 / 配额 | MER-03/07/08 | 隔离测试 |
| 审计缺失 | invocation + audit 全量 | KER-09 | 抽样核对 |

### 7.2 密钥管理

| 密钥 | 存放 | 使用 | 轮换 |
|---|---|---|---|
| `TOKEN_SECRET` | Secrets Store | 签 invocation token | 双 key，季度 |
| `PLUGIN_ENCRYPTION_KEY` | Secrets Store | 加密插件 settings secret | 年 / 事件驱动 |
| `PUBLISHER_SIGNING_KEY` | 平台 / publisher 持有 | 签 release bundle | 年 / 事件驱动 |
| 支付 / 邮件 / 外部 API key | Secrets Store | 宿主代调用 / egress 注入 | 按供应商 |
| 插件自己的 secret | `settings_encrypted` | egress 注入（默认） | 商家 / 插件 |

规则：

- 插件永远不拿平台密钥；`secrets:read` 只给插件自己的 secret，且默认不授予。
- 日志 / 错误 / trace 不记录 token、Authorization、cookie、完整 PII。
- 密钥访问写审计；异常访问告警。

### 7.3 签名与发布

- Publisher 注册 Ed25519 公钥；`keyId` 随 release 存储。
- Release 签名内容：`sha256(canonical(manifest)) + sha256(bundle)`。
- 安装 / 加载时校验：
  - bundle hash 与 release 记录一致；
  - 签名有效；
  - publisher / package / version 一致；
  - engines 兼容。
- 签名失败 → 拒绝安装 / 加载；告警；记录 release / publisher。
- 版本不可变；覆盖视为 takedown / replacement，走审核。

### 7.4 安全测试用例（最低集）

| 用例 | 预期 |
|---|---|
| store A token 调 store B 资源 | 403 / 404 |
| 无 `cart:write` 调 `cartAddLine` | 403 |
| 未声明 collection 的 `storageGet` | 403 |
| `httpFetch` 到非 allowlist host | 403 |
| `fetch("http://127.0.0.1")` | 阻断 |
| `fetch("http://169.254.169.254")` | 阻断 |
| 重定向到私网 | 阻断 |
| Block 含 `<script>` / `onerror` / `javascript:` | 拒绝 / 转义 |
| iframe 用错 origin postMessage | 忽略 |
| iframe 读 `document.cookie` | 空 / 异常 |
| 篡改 bundle | 安装失败 |
| 伪造 publisher 签名 | 安装失败 |
| 过期 token | 401 |
| 负金额 / 错币种 / 超额折扣 | 拒绝 |
| 死循环 / 大量 subrequest | CPU / subrequest 限制 |
| 并发 install | 一个成功，一个 409 |
| 权限扩大未 consent | 409 / 阻止升级 |

### 7.5 安全评审 Gate

| Gate | 时点 | 内容 | 通过标准 |
|---|---|---|---|
| S1 | W2（P0） | 威胁模型 / 架构评审 | 无阻塞设计缺陷 |
| S2 | W13（P3） | XSS / iframe / CSP | 无 high |
| S3 | W17（P4） | 签名 / 供应链 / 审核 | 无 high |
| S4 | W21（GA） | 渗透测试 / 隔离 / 金额 | 无 critical / high |

---

## 8. 测试与质量

### 8.1 测试金字塔

| 层级 | 范围 | 工具 | 频率 | 负责 |
|---|---|---|---|---|
| 单元 | manifest / token / hash / 金额校验 / block schema | Vitest | 每次 PR | 作者 |
| 契约 | SDK ↔ kernel ↔ bridge 的请求 / 响应 | Vitest + JSON fixtures | 每次 PR | C |
| 集成 | kernel + loader + mock host + D1 | Vitest + Miniflare / wrangler | 每次 PR / nightly | C |
| E2E | admin 安装 → storefront 渲染 → 表单 / 聊天 | Playwright | nightly / 阶段 gate | C |
| 安全 | 跨租户 / SSRF / XSS / iframe / 签名 | Vitest + Playwright + 手工 | 阶段 gate | C + S |
| 负载 | hook / slot / install / queue | k6 / Artillery | 阶段 gate / GA | C |
| 混沌 | 超时 / 崩溃 / DB 延迟 / 队列积压 | 脚本 + 故障注入 | 阶段 gate | C |

### 8.2 测试矩阵（按阶段）

| 阶段 | 必测 |
|---|---|
| P0 | loader、token、capability 拒绝、金额校验、冷/热启动 |
| P1 | install/consent、hook 顺序 / 超时 / 熔断、storage 条件写、审计、跨店 |
| P2 | Block schema、XSS、consent diff、设置 secret、订单面板 |
| P3 | slot 渲染、表单无 JS、iframe 握手 / origin / CSP、缓存、p95 |
| P4 | 签名 / 篡改、发布 / 审核 / 安装 / 升级 / 回滚 / 下架、publisher 隔离 |
| P5 | DSL 求值、模拟、per-store 隔离、无出网、CPU / 配额、回滚 |
| GA | 全链路负载、故障注入、回滚演练、渗透测试、成本 |

### 8.3 Fixtures 与 mock

- `packages/plugin-test/src/fixtures.ts`：store、product、cart、customer、order、adjustment、block、slot。
- `packages/plugin-test/src/host.ts`：`createPluginTestHost()`，支持 hook / route / storage / settings / capability 拒绝 / 超时。
- 内部插件测试不依赖 staging；用 mock host + 本地 D1（Docker）。
- 契约 fixture 放在 `packages/plugin-test/fixtures/*.json`，版本化；schema 变更必须更新 fixture + changelog。

### 8.4 覆盖率与质量门槛

| 指标 | 目标 |
|---|---|
| `packages/plugin-sdk` / `plugin-host` 单元覆盖 | ≥ 80% lines / branches |
| `packages/core` 领域服务 | ≥ 70% |
| kernel 关键路径（token / bridge / dispatch / 金额） | 100% 分支覆盖 |
| E2E 主流程 | 安装、配置、hook、slot、表单、iframe、回滚 |
| 安全用例 | 第 7.4 节全部通过 |
| Bundle size | 插件 ≤ 512KB decompressed；单文件 ≤ 256KB |
| Lint / typecheck | 零错误 |

### 8.5 负载 / 混沌

**负载场景**：

1. 100 stores × 2 sync plugins × 50 RPS，持续 10 分钟；p95 / 错误率 / distinct DW。
2. 1,000 storefront 请求 × 1 slot plugin；缓存命中 / p95。
3. 100 并发 install / update；状态机 / 锁 / 错误率。
4. 10k async events/min；队列延迟 / 重试 / 死信。
5. 冷启动测量：首次加载 / 版本升级 / isolate 驱逐。

**混沌场景**：

- 插件超时 / 抛异常 / 死循环。
- bridge RPC 失败 / 延迟 500ms。
- D1 延迟 / 写入限流。
- R2 读取失败 / bundle 缺失。
- KV 不一致 / 缓存穿透。
- 队列积压 / consumer 崩溃。
- iframe 不返回 ready / postMessage 错误 origin。

**通过标准**：页面不崩、错误可观测、熔断生效、恢复后自动恢复；无数据泄漏。

### 8.6 Definition of Done（任务级）

每个任务 PR 必须满足：

1. 代码 + 单测 / 契约测试。
2. 类型检查 / lint 通过。
3. 关键路径有 telemetry（日志 / 指标）。
4. 有 feature flag 或 kill switch（如适用）。
5. 有 rollback 方案（如涉及迁移 / 配置）。
6. 文档更新（至少 API / runbook 之一）。
7. 至少 1 名 reviewer；安全敏感改动 2 名。
8. staging 验证（如适用）。

---

## 9. CI/CD 与环境

### 9.1 Pipeline

```yaml
# .github/workflows/plugin-ci.yml（示意）
jobs:
  lint-typecheck:
    - pnpm install --frozen-lockfile
    - pnpm lint
    - pnpm typecheck

  unit-contract:
    - pnpm test
    - pnpm test:contract

  integration:
    - pnpm test:integration   # Miniflare + D1 service

  build:
    - pnpm --filter edgecart-plugins build
    - pnpm --filter edgecart-admin build
    - pnpm --filter edgecart-store build
    - pnpm --filter @edgecart/plugin-cli build
    - node scripts/check-plugin-bundle-size.mjs

  security:
    - pnpm audit --prod
    - semgrep --config .semgrep/plugin.yml
    - gitleaks detect

  deploy-staging:
    - pnpm dlx drizzle-kit migrate
    - wrangler deploy --env staging (kernel → assets → admin → store)
    - pnpm test:e2e:staging

  deploy-prod:
    - manual approval
    - canary / rollout
```

### 9.2 环境与密钥

| 环境 | Worker 后缀 | DB | Secrets | 插件 registry |
|---|---|---|---|---|
| local | `-local` | 本地 D1 | `.dev.vars` | local mock |
| staging | `-staging` | staging D1 | staging Secrets Store | staging registry |
| prod | — | prod D1 | prod Secrets Store | prod registry |

- 不在 repo 提交 secret；使用 `wrangler secret put` / Secrets Store。
- CI 使用 OIDC / scoped token；不给长期 Cloudflare API key。
- 生产部署需要人工 approval + 变更记录。

### 9.3 部署顺序与回滚

**部署**：

1. DB migrations（向后兼容）。
2. `edgecart-plugins`（kernel）。
3. `edgecart-plugin-assets`（如 P3）。
4. `edgecart-admin`。
5. `edgecart-store`。

**回滚**：

1. 关闭 feature flag / kill switch（最快）。
2. 回滚 admin / store（如 UI 问题）。
3. 回滚 kernel（保留 DB 兼容）。
4. DB 迁移只做向后兼容；必要时 restore。

**兼容规则**：

- kernel RPC 只加字段 / 方法，不删不改语义；大改走 v2。
- admin / store 必须能在旧 kernel 上降级运行一个版本。
- 插件 manifest 只加字段；废弃走 deprecation 周期。

### 9.4 Feature flags

| Flag | 作用 | 默认 | 存放 |
|---|---|---|---|
| `PLUGIN_RUNTIME_ENABLED` | kernel 总开关 | off | Worker var |
| `PLUGIN_STORE_ALLOWLIST` | 允许的 store | empty | KV / config |
| `PLUGIN_UI_MODE` | storefront UI 模式 | off | Worker var |
| `PLUGIN_REGISTRY_ENABLED` | registry | off | Worker var |
| `PLUGIN_MERCHANT_FUNCTIONS` | 商家函数 | off | Worker var |
| `PLUGIN_MAX_SYNC_PLUGINS` | 同步插件上限 | 3 | Worker var |
| per-install `status` | 单插件启停 | active | DB |

### 9.5 分支 / PR 策略

- Trunk-based；短分支（< 3 天）；feature flag 隐藏未完成功能。
- 迁移 PR 独立；不在业务 PR 中混入 DDL。
- 安全敏感 PR（token / bridge / egress / 金额 / iframe）需要 A + S 或 A + C 双审。
- 每个 PR 附带测试计划 / 回滚说明（模板）。

---

## 10. 观测、SLO 与运营

### 10.1 日志

- 每条 invocation：`invocationId`、`traceId`、`storeId`、`installId`、`pluginId`、`pluginVersion`、`hook`、`status`、`durationMs`、`cpuMs`、`subrequests`、`errorCode`、`cacheHit`。
- 审计：安装 / consent / 设置 / 启停 / 升级 / 回滚 / 下架 / kill switch；actor、IP（脱敏）、时间。
- Tail Worker → Workers Logs / Logpush / R2；按 store / plugin 分索引。
- PII 脱敏；token / cookie / Authorization / secret 永不记录。
- 采样：错误 100%；成功 1–10%（可配置）。

### 10.2 指标

| 类别 | 指标 |
|---|---|
| Kernel | RPS、错误率、p50/p95/p99、CPU、subrequests、distinct DW、熔断数 |
| Plugin | 调用量、错误率、超时、CPU、storage 操作、egress 拒绝 |
| Store | 安装数、启停、hook 延迟、配额使用 |
| Registry | 发布、审核、安装、升级、回滚、下架 |
| Cost | distinct DW / 天、请求、CPU、R2 / KV 操作 |
| Queue | 积压、延迟、重试、死信 |

### 10.3 SLO

| SLO | 目标 | 测量 |
|---|---|---|
| Kernel 可用性 | 99.9% | 5xx / 总请求 |
| `cart:calculate` p95 | ≤ 50ms | invocation duration |
| `checkout:validate` p95 | ≤ 80ms | invocation duration |
| Storefront slot p95 | ≤ 80ms | renderSlots |
| 插件错误率 | < 1% | 5 分钟窗口 |
| 安装成功率 | > 99% | install attempts |
| Kill switch 生效 | < 60s | 时间戳 |
| 审计写入成功 | > 99.99% | audit writes |
| Queue lag | < 60s p95 | queue metrics |

### 10.4 Dashboard

1. **Kernel Overview**：RPS / errors / p95 / CPU / subrequests / distinct DW / circuit breakers。
2. **Plugin Detail**：invocations / errors / timeout / egress denied / storage / versions。
3. **Store Detail**：installs / hook latency / quota / last errors。
4. **Registry**：publishes / installs / rollbacks / reviews / takedowns。
5. **Cost**：distinct DW / requests / CPU / R2 / KV。

### 10.5 告警

| 告警 | 条件 | 级别 |
|---|---|---|
| Kernel 错误率高 | > 1% 5m | SEV2 |
| Hook p95 超预算 | > 预算 5m | SEV2 |
| 插件熔断打开 | 任一 install | SEV3 |
| 签名 / bundle 校验失败 | 任一 | SEV2 |
| Egress 拒绝激增 | > 阈值 | SEV2 |
| 跨租户访问尝试 | 任一 | SEV1 |
| DB p95 慢 | > 100ms 5m | SEV2 |
| Queue lag | > 5m | SEV3 |
| distinct DW 预算 | > 80% | SEV3 |
| Kill switch / 全局停用 | 任一 | SEV1 |

### 10.6 配额与计量

| 配额 | 默认 | 作用 |
|---|---|---|
| 每 store 安装数 | 20 | 防滥用 |
| 每 store 同步插件数 | 3 | 性能 / 并发 |
| 每 install 调用 / 天 | 100k（可调） | 计量 |
| 每 install 存储 | 10MB（可调） | 成本 |
| 每 install 出网 / 天 | 10MB（可调） | 成本 / 安全 |
| 每 store 商家函数 | 10 | 隔离 |
| 每函数 CPU | 10ms | 确定性 |

- 计量按 store / install / day 聚合；写 `plugin_usage_daily`（P5）或 Analytics Engine。
- 超限：拒绝 + `QUOTA_EXCEEDED` + 商家后台提示 + 告警。
- 成本预算：distinct DW / 请求 / CPU 月度预算；超 80% 告警。
- 预算基线：Workers Paid + R2 / KV / DO / Queues / D1 的实际账单；上线前用 1 周 staging 流量估算 distinct DW / 请求 / CPU；高风险 per-store 只对确实需要的商家开启。

### 10.7 Runbook（10 个）

1. Kernel 部署 / 回滚
2. 插件安装失败
3. 插件超时 / 熔断
4. Kill switch / 单插件停用
5. Bundle / 签名校验失败
6. Egress 拒绝 / SSRF 事件
7. DB 迁移失败
8. Queue 积压
9. distinct DW / 成本异常
10. 跨租户安全事件
11. Storefront slot 故障
12. Admin 插件页故障

每个 runbook 包含：现象、影响、立即动作、诊断、恢复、回滚、后续。

---

## 11. 发布与灰度

### 11.1 发布节奏

| 里程碑 | 周 | 内容 |
|---|---|---|
| Dogfood | W7 | 内部 store 安装 2 个内部插件 |
| Admin beta | W10 | 运营团队使用后台管理 |
| Storefront beta | W13 | 1–2 个店铺启用表单 + 聊天 |
| Registry beta | W17 | 受邀 publisher 发布 / 安装 |
| Merchant beta | W20 | 5–10 个商家使用 DSL |
| GA | W22 | 全量 / 公开可用（仍邀请制 publisher） |

### 11.2 灰度

1. 内部 store 100%（W7）。
2. 5% 外部 store（W21）。
3. 25%（W21）。
4. 100%（W22）。
5. 每个阶段观察 48h：错误率 / p95 / 熔断 / 成本 / 支持工单。
6. 任一 SEV1 / 金额 P0 → 立即回滚 + 复盘。

### 11.3 插件审核分级

| 级别 | 来源 | 审核 | 能力上限 |
|---|---|---|---|
| Internal | 平台 | 自动 | 全部 |
| Verified Partner | 受邀 | 自动 + 人工 | 除 payments:charge 外 |
| Community | 公开（后续） | 自动 + 抽审 | 无出网 / 无 PII / 无支付 |
| Merchant Private | 商家 | 自动 + 模拟 | 仅 L2 |

### 11.4 升级 / 回滚

- 升级：权限 diff → consent（如需）→ `plugin:upgrade` → active release 切换 → 旧 bundle 保留。
- 回滚：切回旧 release；数据迁移必须向后兼容；否则 restore。
- 自动更新：默认关闭；商家 / 运营可开启「跟随 latest」。
- 撤回：publisher 可 yank release；已安装实例提示；可回滚。

### 11.5 事故分级

| 级别 | 示例 | 响应 |
|---|---|---|
| SEV1 | 跨租户 / 金额错误 / 数据泄漏 | 立即 kill switch；全员；1h 内更新 |
| SEV2 | kernel 大面积 5xx / 签名失败 / DB 慢 | 15min 响应；回滚 / 限流 |
| SEV3 | 单插件超时 / 单 store 故障 | 1h 响应；禁用 / 降级 |
| SEV4 | UI 小问题 / 文档 | 正常排期 |

---

## 12. 风险登记

| 风险 | 概率 | 影响 | 缓解 | Owner |
|---|---|---|---|---|
| Dynamic Workers API / 限制 / 计费变化 | 中 | 高 | `PluginRunner` 抽象；workerd / Workers for Platforms 备选 | A |
| 4 并发 / 32 invocation 限制导致 fan-out 不可行 | 中 | 高 | 同步插件 ≤ 3；串行；异步队列；P0 实测 | A |
| isolate 复用导致跨租户残留 | 中 | 极高 | 低风险共享 / 高风险 per-store；禁止模块级状态；隔离测试 | A/S |
| 金额链路 bug / 资损 | 中 | 极高 | 插件只返回 adjustment；宿主校验；上限；审计；回放 | A/P |
| Storefront iframe XSS / 点击劫持 | 中 | 高 | 独立 origin；sandbox；CSP；postMessage 校验；评审 | B/S |
| 供应链 / 签名 / publisher 被盗 | 低 | 极高 | Ed25519；不可变 release；2FA；审核；kill switch | A/S |
| D1 / D1 延迟 / 写入限流 | 中 | 高 | 批量 API；缓存；读副本；限流；降级 | A |
| `packages/core` 抽取影响现有 admin | 高 | 中 | re-export；分 PR；staging 回归 | A |
| Storefront 渲染栈未定 | 中 | 中 | W6 前决策；Block 输出与框架解耦 | B |
| 团队容量 / 招聘 | 中 | 高 | 2 FTE 28–30 周；砍 P5 范围；外部支持 | P |
| 商家 JS 滥用 / 死循环 | 中 | 中 | per-store ID；CPU / 时间限制；无出网；熔断 | A/C |
| 审核人力不足 | 高 | 中 | 邀请制；自动扫描；先 verified partner | P |
| 成本超预算 | 中 | 中 | 共享 ID；监控 distinct DW；配额；预算告警 | A |
| 范围蔓延 | 高 | 中 | 阶段 gate；MVP 清单；非目标写死 | P |

---

## 13. 团队与周计划

### 13.1 周计划（3 FTE）

| 周 | A（Platform） | B（Frontend） | C（SDK/QA） | Gate |
|---|---|---|---|---|
| W1–W2 | P0 kernel / loader / token / hook | P0 UX 草图 / spike 集成 | P0 manifest / CLI / 测量 | G0 |
| W3–W4 | CORE-01/02；KER-01/04 | Admin 信息架构 / 组件草稿 | SDK-01/02；QA-01 | — |
| W5–W6 | CORE-03；KER-05/06/07 | ADM-01/02 骨架 | SDK-03/04；CI | — |
| W7 | KER-08/09/10；staging | ADM-03/04 | QA-02；P1 demo | G1 |
| W6–W8 | 支持 P2 / 安装 API | ADM-05/06 | UI-01；QA-03 | — |
| W9–W10 | P2 后端支持 / 日志 | ADM-07/08/09；P2 demo | E2E；文档 | G2 |
| W8–W10 | SF-01/06/08 后端 | SF-02/03 | SF 契约测试 | — |
| W11–W12 | SF-07；CSP / 缓存 | SF-04/05；iframe | QA-04；安全测试 | — |
| W13 | P3 收尾 | P3 demo | P3 安全评审 | G3 |
| W10–W12 | REG-01/02 | Registry UI 草图 | REG-03/05 | — |
| W13–W15 | REG-06/07/08 | REG-04/09 | REG-05/10；QA-05 | — |
| W16–W17 | Registry 硬化 | Publisher portal | P4 demo / 文档 | G4 |
| W13–W15 | MER-01/02 | 商家 UI 草图 | DSL 规范 / fixtures | — |
| W16–W18 | MER-03/04/07 | MER-05/06 | MER-08 | — |
| W19–W20 | Merchant 硬化 | MER 编辑器收尾 | MER-09；P5 demo | G5 |
| W21–W22 | GA-01/02/04/05 | UI / 文档支持 | GA-03/06/07 | GA |

> 表中 W6–W10 等重叠表示并行工作流，不是同一人同时做两件事；具体以任务 owner 为准。

### 13.2 节奏

- 2 周一个 sprint；周一 planning，周五 demo。
- 每日 15 分钟 standup；阻塞项当天升级。
- 阶段 gate：G0/G1/G2/G3/G4/G5/GA；每次 1 小时 review + 书面结论。
- 每两周一次架构 / 安全 sync（A/S）。
- 每月一次成本 / 容量 review（A/P）。

### 13.3 缓冲

- 估算 282 pd，容量 330 pd，缓冲 48 pd。
- 缓冲优先给：安全修复、迁移返工、storefront 渲染栈变更、Cloudflare 行为差异。
- 如果 W10 时 P2 落后 > 1 周：砍 P2 的非核心 block / 订单面板，保 P3 主流程。
- 如果 W17 时 P4 落后 > 2 周：registry 保持邀请制，P5 只做 DSL，不做 JS 函数。
- **A 是瓶颈**：P1 kernel、P4 registry 后端、P5 商家函数都依赖 A。C 在 P1 后支援 bridge / registry，B 在 P4 支援审核 UI；若 A 容量不足，优先保 P1/P3，P4/P5 后移，不要牺牲金额 / 安全。

### 13.4 2 FTE 调整

- 总周期 28–30 周。
- P2/P3 串行度提高；P4/P5 由 A + C 承担，B 支援 UI。
- 优先保 P0–P3 + P4 发布 / 安装 / 回滚；P5 可延后。

---

## 14. 首批 10 个工作日

| Day | 目标 | 产出 |
|---|---|---|
| D1 | Kickoff、资源、ADR | Cloudflare 资源清单；ADR-001/002/003 草稿 |
| D2 | 仓库骨架 | `packages/core`、`plugin-sdk`、`edgecart-plugins` 目录；CI 骨架 |
| D3 | Manifest v0 | `manifest.ts` + 示例 manifest + 校验测试 |
| D4 | Kernel LOADER | `wrangler.jsonc` + `LOADER` + hello bundle |
| D5 | Bundle 加载 | R2 / 本地 bundle → `LOADER.get()`；冷/热启动数据 |
| D6 | Token + bridge | HMAC token + `PluginHost` stub + 一个 capability |
| D7 | Hook spike | `cart:calculate` + 宿主金额校验 + 拒绝用例 |
| D8 | Staging | 部署 kernel + R2 + D1；smoke |
| D9 | 测量 / 风险 | p50/p95、CPU、distinct DW、成本、风险清单 |
| D10 | G0 demo | go/no-go 备忘录；P1 任务确认 |

---

## 15. ADR

| ADR | 决策 | 状态 | 后果 |
|---|---|---|---|
| ADR-001 | 独立 `edgecart-plugins` kernel Worker | Accepted | 多一跳 service binding；部署顺序；独立灰度 |
| ADR-002 | `globalOutbound: null` + `HOST.httpFetch` | Accepted | 所有出网走 bridge；计入 subrequest；raw fetch 被阻断 |
| ADR-003 | 低风险共享 ID；高风险 / 商家 per-store | Accepted | 共享 ID 成本低但需审核；高风险成本高 |
| ADR-004 | Storefront 声明式 Block + iframe | Accepted | Block 表达力有限；iframe 需要独立 origin / CSP |
| ADR-005 | 商家 DSL 优先，JS 函数后置 | Accepted | DSL 需要维护；JS 需要更强隔离 |
| ADR-006 | 插件数据先 D1，热状态用 DO | Accepted | 初期 DB 压力；后续迁移成本 |
| ADR-007 | 支付只给 native / 最高审核 | Accepted | 第三方不能做支付；减少 PCI 风险 |
| ADR-008 | 私有 registry + Ed25519 | Accepted | 无公开市场；publisher 管理成本 |

---

## 16. 开放问题

| 问题 | 影响 | Owner | 截止 |
|---|---|---|---|
| Storefront 用 Hono JSX / React SSR / 纯模板？ | P3 渲染器 / 主题集成 | B | W6 |
| `packages/core` 抽取范围（只 schema / 含服务 / 含权限） | P1 进度 | A | W1 |
| Registry 身份：GitHub OAuth + Ed25519 是否足够？ | P4 | A | W9 |
| 商家 DSL 首批模板（折扣 / 运费 / 校验 / 打标） | P5 | A/C/P | W11 |
| 支付边界：第三方是否允许 `payments:read`？ | P4/P5 | P/A | W5 |
| 数据驻留 / 合规要求 | 架构 / DB | P | W12 |
| 插件市场是否收费 / 分账 | P4/P5 | P | W18 |
| 审核人力 / 社区插件策略 | P4 | P | W10 |
| `store_members` 角色模型（owner/admin/developer/viewer） | P1/P2 | A/P | W4 |
| iframe 资产域名 / 证书 / CSP | P3 | A | W8 |

---

## 17. 完成定义与上线清单

### 17.1 阶段 Gate

| Gate | 时点 | 通过条件 | 决策 |
|---|---|---|---|
| G0 | W2 | P0 验收 + go/no-go | 进入 P1 / 调整架构 |
| G1 | W7 | P1 验收 + 安全 S1 | 进入 P2/P3 |
| G2 | W10 | P2 验收 + XSS 测试 | 进入 P3/P4 |
| G3 | W13 | P3 验收 + 安全 S2 | 进入 P4 |
| G4 | W17 | P4 验收 + 安全 S3 | 进入 P5/GA |
| G5 | W20 | P5 验收 + 隔离测试 | 进入 GA |
| GA | W22 | 负载 / 安全 / 回滚 / 成本 / 支持 | 全量 |

### 17.2 上线清单

- [ ] Cloudflare Paid / R2 / KV / DO / Queues / D1 就绪。
- [ ] DB migrations 在 staging / prod-canary 通过；回滚演练通过。
- [ ] kernel / assets / admin / store 按顺序部署；service binding 连通。
- [ ] Secrets Store 配置完成；无 secret 进 repo。
- [ ] 插件 registry / 签名 / 审核 / kill switch 可用。
- [ ] Dashboard / alert / on-call / runbook 就绪。
- [ ] 安全评审：无 critical / high；渗透测试修复完成。
- [ ] 金额 / 跨租户 / SSRF / XSS / iframe 测试通过。
- [ ] 灰度 5% → 25% → 100%；SLO 达标。
- [ ] 成本预算批准；distinct DW / 请求 / CPU 监控。
- [ ] 支持团队培训；FAQ / 文档发布。
- [ ] 回滚 / kill switch 演练通过。
- [ ] GA sign-off（A/B/C/P/S）。

---

## 附录 A：目标文件树

```text
apps/
  edgecart-admin/
    src/server/plugins.ts                 # 管理 API
    src/server/registry.ts                # registry API（P4）
    src/server/merchant.ts                # 商家函数 API（P5）
    src/server/app.ts                     # 挂载路由（修改）
    src/app/dashboard/plugins/...         # 插件管理页面
    src/app/dashboard/plugins/registry/.. # registry 页面（P4）
    src/app/dashboard/merchant-functions/ # 商家编辑器（P5）
    src/components/plugins/BlockRenderer.tsx
    src/components/plugins/ConsentDialog.tsx
    src/components/plugins/SettingsForm.tsx
    src/components/plugins/OrderPanel.tsx
    src/components/plugins/PluginCard.tsx
    src/plugins/registry.ts               # native React 注册
    wrangler.jsonc                        # + PLUGIN_KERNEL
  edgecart-store/
    src/plugins/client.ts
    src/plugins/slots.ts
    src/routes/plugins.ts
    src/views/blocks.tsx
    src/views/slots.tsx
    src/components/plugin-iframe.tsx
    src/middleware/csp.ts
    src/index.ts                          # 挂载路由（修改）
    wrangler.jsonc                        # + PLUGIN_KERNEL
  edgecart-plugins/
    src/index.ts                          # PluginKernel
    src/env.ts
    src/config.ts
    src/kernel/rpc.ts
    src/runtime/loader.ts
    src/runtime/token.ts
    src/runtime/dispatch.ts
    src/bridge/host.ts
    src/bridge/egress.ts
    src/bridge/tail.ts
    src/registry/manifest.ts
    src/registry/install.ts
    src/registry/publisher.ts             # P4
    src/registry/release.ts               # P4
    src/registry/review.ts                # P4
    src/registry/rollout.ts               # P4
    src/storage/kv.ts
    src/storage/documents.ts
    src/hooks/catalog.ts
    src/hooks/cart.ts
    src/hooks/checkout.ts
    src/hooks/orders.ts
    src/slots/render.ts
    src/admin/blocks.ts
    src/merchant/loader.ts                # P5
    src/merchant/state.ts                 # P5
    src/merchant/quota.ts                 # P5
    src/observability/audit.ts
    src/observability/metrics.ts
    wrangler.jsonc
    package.json
  edgecart-plugin-assets/
    src/index.ts
    wrangler.jsonc
packages/
  core/
    src/db/schema/index.ts
    src/db/schema/betterauth.ts
    src/db/schema/stores.ts
    src/db/schema/plugins.ts
    src/db/client.ts
    src/domain/stores.ts
    src/domain/catalog.ts
    src/domain/cart.ts
    src/domain/orders.ts
    src/domain/customers.ts
    src/domain/registry.ts
    src/auth/permissions.ts
    drizzle/0001_stores_members.sql
    drizzle/0002_plugin_registry.sql
    drizzle/0003_plugin_storage.sql
    drizzle/0004_plugin_observability.sql
    drizzle/0005_registry.sql
    drizzle/0006_indexes.sql
    drizzle/0007_merchant.sql
    package.json
  plugin-sdk/
    src/manifest.ts
    src/define-plugin.ts
    src/types/hooks.ts
    src/types/context.ts
    src/types/index.ts
    src/runtime/fetch.ts
    src/index.ts
    package.json
  plugin-host/
    src/manifest/validate.ts
    src/manifest/trust-hash.ts
    src/runtime/loader.ts
    src/runtime/token.ts
    src/runtime/dispatch.ts
    src/bridge/host.ts
    src/bridge/egress.ts
    src/bridge/tail.ts
    src/storage/kv.ts
    src/storage/documents.ts
    src/hooks/registry.ts
    src/slots/render.ts
    src/admin/blocks.ts
    src/index.ts
    package.json
  plugin-blocks/
    src/schema.ts
    src/admin.ts
    src/storefront.ts
    src/validate.ts
    src/index.ts
    package.json
  plugin-test/
    src/host.ts
    src/mock-bridge.ts
    src/fixtures.ts
    src/index.ts
    package.json
  plugin-cli/
    src/cli.ts
    src/commands/init.ts
    src/commands/dev.ts
    src/commands/build.ts
    src/commands/validate.ts
    src/commands/test.ts
    src/commands/publish.ts
    src/commands/info.ts
    src/index.ts
    package.json
  merchant-dsl/
    src/schema.ts
    src/parser.ts
    src/evaluate.ts
    src/index.ts
    package.json
docs/
  plans/plugin-implementation-plan.md
  plugins/authoring.md
  plugins/manifest.md
  plugins/capabilities.md
  plugins/hooks.md
  plugins/admin-blocks.md
  plugins/storefront-slots.md
  plugins/publishing.md
  plugins/registry.md
  plugins/merchant-functions.md
  plugins/operations.md
  plugins/security.md
  plugins/faq.md
```

## 附录 B：阶段交付清单（ checklist ）

### P0

- [ ] `edgecart-plugins` 可本地启动。
- [ ] `LOADER.get` 可加载 R2 bundle。
- [ ] token / capability 拒绝可用。
- [ ] `cart:calculate` 金额校验可用。
- [ ] 延迟 / 成本 / go-no-go 报告。

### P1

- [ ] `packages/core` 抽取完成。
- [ ] `stores` / `store_members` / 权限可用。
- [ ] 安装 / consent / 启停 / 卸载可用。
- [ ] 2 个内部插件可运行。
- [ ] hook 顺序 / 超时 / 熔断 / 审计可用。
- [ ] staging smoke / 契约测试通过。

### P2

- [ ] 管理 API / 列表 / 详情 / consent / 设置可用。
- [ ] Block renderer 可用。
- [ ] 订单面板 / 日志页可用。
- [ ] XSS / a11y / i18n 通过。

### P3

- [ ] Slot 协议 / Block SSR / 表单 action 可用。
- [ ] iframe host / postMessage / CSP 可用。
- [ ] 商品页表单 + 聊天 demo 通过。
- [ ] p95 / 安全测试通过。

### P4

- [ ] publisher / release / 签名 / 审核 / 灰度 / 回滚 / 下架可用。
- [ ] 第三方 sample 端到端通过。
- [ ] 签名篡改 / publisher 隔离测试通过。

### P5

- [ ] DSL / 模拟器 / 版本 / 回滚可用。
- [ ] 商家 JS 函数 / DO facet / 配额可用。
- [ ] 跨店 / 无出网 / CPU 限制测试通过。

### GA

- [ ] 负载 / 安全 / 回滚 / 成本 / 支持全部通过。
- [ ] 灰度 100%；SLO 达标。
- [ ] GA sign-off。

## 附录 C：最小可行版本（如果时间不够）

如果必须在 12–14 周内交付一个可用版本，建议砍到：

1. P0 + P1 + P2 的核心：kernel、安装 / consent、`cart:calculate` / `checkout:validate`、2 个内部插件、admin 安装 / 配置 / 日志。
2. P3 只做声明式 Block + 表单，不做 iframe 聊天。
3. P4/P5 延后；第三方插件只支持受邀 publisher 手工安装。
4. 保留审计 / 熔断 / kill switch / 金额校验，不砍安全。

这样能在 14 周左右交付「内部插件可用 + 后台可管理 + 商品页表单」的闭环，再逐步加 registry / 商家函数 / 聊天。

---

## 附录 D：术语

| 术语 | 含义 |
|---|---|
| Plugin / 插件 | 由平台、第三方或商家提供的扩展包 |
| Manifest | 插件信任契约 + 元数据 |
| Capability | 插件被授予的窄能力 |
| Hook | 同步 / 异步扩展点 |
| Bridge / PluginHost | 插件回调宿主能力的 RPC 接口 |
| Kernel | 持有 LOADER / bridge / 配额 / 审计的 Worker |
| Dynamic Worker | Cloudflare 运行时创建的隔离 Worker |
| Slot | Storefront 主题预留的 UI 插入点 |
| Block | 声明式 UI JSON |
| L0/L1/L2/L3 | Native / Sandboxed / Merchant / UI 分层 |
| Trust hash | 信任契约的规范化哈希 |
| Consent | 安装 / 升级时用户确认权限 |
| Kill switch | 平台 / 商家紧急停用插件 |
