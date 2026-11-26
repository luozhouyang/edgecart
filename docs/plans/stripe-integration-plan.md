# Stripe 接入方案与测试配置

> 日期：2026-11-26  
> 状态：Payments 后端 + Checkout UI 已接入；Connect / Invoicing / Tax 不适用  
> 范围：`edgecart` 可自部署的电商系统（Cloudflare Workers + D1）

## 0. 商业模式前提

**每个部署方自己部署本项目、自己配置 Stripe secret key，用自己（或自己
运营）的 Stripe 账户收款。** 也就是说：

- 一个 Worker 部署 = 一个收款主体（一个 Stripe 账户，一个 store 为主）。
- 平台方（本项目作者）不碰资金，不做分账，不承担收款主体责任。
- `.dev.vars`/Cloudflare Secrets 里的 `STRIPE_SECRET_KEY` 就是该部署的
  收款账户。

这个前提决定了 **Connect / Invoicing 的平台计费 / Connect 模式下的 Tax
都不适用**，见 §3–§5。如果未来改成“一个平台代很多商家收款”，必须先改
商业模型，再按 Connect direct charges 重做（附录保留了要点）。

## 1. 当前实现

- **Payments**：`stripe` provider 创建 manual-capture PaymentIntent，
  返回 `client_secret` 给店面；授权、捕获、退款、取消均通过
  `PaymentProvider` 边界调用，D1 状态机与金额计数器仍由 commerce 层负责。
- **Checkout UI**：`/store/*` 店面用 Payment Element（`@stripe/react-stripe-js`）
  确认支付；`redirect: "if_required"` 让卡支付留在页面，钱包/银行跳转
  返回后用 sessionStorage 中的 collection/session 状态续跑。
- **成单门槛**：订单完成前必须 `authorized_amount >= cart.total`
  （Medusa v2 对齐）；零元购物车除外。授权后由 admin 在履约前手动捕获。
- **Webhook**：`POST /api/payments/webhooks/stripe` 使用原始请求体验证
  `Stripe-Signature`，事件幂等键为 `(provider_id, event_id)`；重复事件返回
  成功，处理失败保持未处理以便 Stripe 重试。
- **金额安全**：捕获/退款有 D1 触发器与唯一幂等键；退款状态区分
  succeeded/failed/canceled，失败会回滚本地计数与售后记账。
- **店面引导**：`GET /api/storefront-config` 免鉴权返回 store 信息、默认
  region 和 **publishable API key**（`pk_...`，medusa 语义的店面 key），
  浏览器再凭它调 `/store/*`；Stripe 的 `pk_test/pk_live` 单独从
  `/api/store/payment-providers` 取，二者都不含 secret。
- **测试配置**：本地 `.dev.vars`（gitignored）写入测试模式
  `STRIPE_SECRET_KEY`、`STRIPE_PUBLISHABLE_KEY` 和 CLI 生成的
  `STRIPE_WEBHOOK_SECRET`。**两把 key 必须来自同一个测试 sandbox**，
  否则 Payment Element 会报 `client_secret does not match any associated
  PaymentIntent`（本地排障时先核对这一点）。

### 本地测试流程

```bash
# 终端 1
pnpm dev

# 终端 2：把测试事件转发到本地 Worker
pnpm stripe:listen

# 终端 3：触发一个真实测试事件
stripe trigger payment_intent.amount_capturable_updated
```

`pnpm stripe:listen` 固定转发：`payment_intent.amount_capturable_updated`、
`payment_intent.succeeded`、`payment_intent.payment_failed`、
`payment_intent.canceled`、`refund.created`、`refund.updated`、`refund.failed`。
测试卡：`4242 4242 4242 4242`，任意未来有效期/CVC。

手工跑通闭环：

1. admin 里建 store（会自动带默认 sales channel/currency）并发布商品；
2. 访问 `/store`，加购后走 `/store/checkout`，用测试卡支付（只授权）；
3. admin `/admin/orders` 打开订单 → Capture（可部分捕获）→ Refund；
4. `stripe listen` 控制台确认 webhook 200，重复事件返回 `duplicate: true`。

## 2. 与 Stripe 最佳实践的对照

| 项目 | 现状 | 结论 |
|---|---|---|
| 动态支付方式 | `automatic_payment_methods: { enabled: true }`，未传 `payment_method_types` | 符合 |
| Worker 运行时 | `Stripe.createFetchHttpClient()`、`constructEventAsync` + `createSubtleCryptoProvider()` | 符合 |
| 超时/重试 | 20s 超时、网络重试 2 次 | 符合 Worker 请求边界 |
| Webhook 优先 | 授权和退款以 webhook 为准，API 同步可重放 | 符合 |
| 幂等 | 会话/捕获/退款/成单均带 idempotency key | 符合 |
| API Key | 测试使用共享 test mode 的 `sk_test` | 生产用 restricted key (`rk_`)；本地/CI 用独立 sandbox |
| SDK 版本 | `stripe@23.2.0`，API 版本 `2026-11-18.endive`（SDK 默认，已固定） | 已升级；typecheck、单测、集成测试、build 均通过 |
| Checkout UI | Payment Element + 手动捕获 + 跳转续跑 | 符合（自定义支付表单 + Payment Element） |
| Connect / Invoicing / Tax | 不实现 | 自部署单账户模型下不适用，见 §3–§5 |

> 升级备注：SDK 20 起最低 Node 20（本仓库 Node 26 / Workers `nodejs_compat`）；
> 23 移除了 `payment_method_types`（本仓库未使用）、
> `constructEventWithoutVerification` 与 v2 列表的 V1 字段。`@better-auth/stripe`
> 用于订阅链路（1.7.28 的 peer 已覆盖 stripe 23）。

## 3. Connect —— 不适用

当前模型是“每个部署方用自己的 Stripe 账户收款”，收款主体就是部署方
本人，不存在平台代收、分账或代商家 onboarding 的需求，因此**不需要
Connect**。

只有当本项目要变成“一个平台托管很多互相独立的商家，并由平台统一
收款/分账”时，才需要 Connect。届时的正确做法（留档，不要按旧版 v1
API 实现）：

1. 用 **Accounts v2 API**（`POST /v2/core/accounts`），不要用 v1 的
   `type: 'express' | 'custom' | 'standard'`；`dashboard`、
   `defaults.responsibilities.fees_collector`、
   `defaults.responsibilities.losses_collector` 三维独立配置。
2. 建站平台推荐 `dashboard: 'full'` + `fees_collector: 'stripe'` +
   `losses_collector: 'stripe'` + **direct charges**（商家是 merchant of
   record）；平台佣金用 `application_fee_amount`。
3. 上账前检查 v2 capability：
   `configuration.merchant.capabilities.card_payments.status === 'active'`，
   不要再用 `charges_enabled` / `payouts_enabled`。
4. Onboarding 用 embedded components（`account_onboarding`、
   `notification_banner`、`account_management`）或 Dashboard Account
   Links，`use_case.type` 为 `account_dashboard` 并配 `refresh_url`。
5. PaymentIntent/退款请求带 `stripeAccount` 头；退款默认不动平台 fee，
   需要时加 `refund_application_fee`。
6. 监听 `v2.core.account.updated` 等事件维护本地状态；账户未 active 时
   禁止其店面创建 Stripe 会话。

## 4. Invoicing —— 不适用

自部署模型下，部署方就是收款方，“平台向商家开发票/收平台费”这条链路
不存在。买家要发票的话，属于部署方在**他自己的 Stripe 账户**里用
Billing/Invoicing 开票，与本仓库的购物车支付是两条独立链路，不应复用
`payment_collection`。本仓库不内置开票 UI。

## 5. Tax —— 不适用（保持自建税率）

税务申报责任在部署方自己，接不接 Stripe Tax 是部署方的选择，不是本
仓库的必需能力。当前仓库使用自建 `tax_region`/`tax_rate`，保持现状：

- 若部署方决定用 Stripe Tax，必须注意：custom PaymentIntent **没有**
  `automatic_tax` 字段，需要走 Tax Calculation API（先算税写进订单，
  支付成功后创建 Tax Transaction，退款用 reversal）。
- 没有 active registration 时 Stripe 会静默收 0 税——这是最常见的上线
  错误；启用前必须用 Tax Registrations API 或 Dashboard 确认
  “Collecting”。
- 不要在同一个订单上同时叠加 Stripe Tax 和自建税率。

## 6. 安全与运维

- 生产使用 restricted API key，仅授予 PaymentIntents/Refunds/Webhooks
  所需权限；密钥放 Cloudflare Secrets，不写 `.dev.vars`。
- Webhook secret 每环境独立；签名比较走 SDK 恒定时间验证。
- Stripe publishable key 可以公开（店面需要）；secret key 只出现在
  Worker 侧，任何 `/store/*` 响应都不得回显。
- 对退款/捕获记录审计日志与 outbox 事件；capture/refund 的
  `Idempotency-Key` 一次操作一个，失败重试复用同一个 key。
- 上线前跑 Stripe 官方 test cards：成功、拒付、3DS、异步、退款失败。

### 自动化测试（Cloudflare 官方 Workers Vitest）

两个套件都跑在 `@cloudflare/vitest-plugin` 提供的真实 `workerd` 运行时里，
用真实绑定而不是 Node 模拟：

| 套件 | 配置 | 覆盖 |
|---|---|---|
| `pnpm test` | `vitest.unit.config.mts` → `tests/unit` | 金额/税计算、定价规则、促销、metadata、ID、分页、ISO 3166 |
| `pnpm test:integration` | `vitest.workers.config.mts` → `tests/integration` | 真实 D1（`readD1Migrations`/`applyD1Migrations` + `tests/integration/setup.ts`）、真实 Hono 路由、队列（`createMessageBatch`/`getQueueResult`）、cron（`createScheduledController`）、真实 Stripe SDK 验签 |

要点：

- **存储按测试文件隔离**（Vitest 4 语义），所以迁移只在 setup 文件里跑一次；
  `resetDatabase()` 用 `PRAGMA defer_foreign_keys` + 批量 DELETE 清空全表，
  不再维护手写删除顺序。
- 支付/履约的关键路径都有测试：授权门禁、部分捕获按 `amount_received` 记账、
  捕获上限、退款幂等、卡死会话替换、履约 create→ship→deliver 与越界拒绝。
- 管理员接口用真实 Better Auth 会话走 HTTP：未登录 401、非成员 404、
  viewer 不能捕获、`Idempotency-Key` 重放返回原结果。
- Stripe webhook 验签用 SDK 自带的 `generateTestHeaderString`，不调用网络；
  需要真实事件时仍走 `stripe listen`（见 §1 本地测试流程）。

## 7. 待办优先级

1. ~~Checkout UI（Payment Element）~~：已完成（`/store/checkout`）。
2. **生产化配置**：restricted key、Secrets Store、每环境独立 webhook
   secret（需要真实部署时再做）。
3. Stripe Tax：仅当部署方确认要接时，按 §5 的 Tax Calculation 路径实现。
4. Invoicing / Connect：当前模型不需要，留档于 §3/§4。
5. ~~Stripe SDK 23.x 升级~~：已完成（23.2.0，API `2026-11-18.endive`）。
