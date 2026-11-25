# Stripe 接入方案与测试配置

> 日期：2026-11-25  
> 状态：Payments 后端已接入；Connect / Invoicing / Tax 为规划项  
> 范围：`edgecart` 多租户电商平台（Cloudflare Workers + D1）

## 1. 当前实现

- **Payments**：`stripe` provider 创建 manual-capture PaymentIntent，
  返回 `client_secret` 给店面；授权、捕获、退款、取消均通过
  `PaymentProvider` 边界调用，D1 状态机与金额计数器仍由 commerce 层负责。
- **Webhook**：`POST /api/payments/webhooks/stripe` 使用原始请求体验证
  `Stripe-Signature`，事件幂等键为 `(provider_id, event_id)`；重复事件返回
  成功，处理失败保持未处理以便 Stripe 重试。
- **金额安全**：捕获/退款有 D1 触发器与唯一幂等键；退款状态区分
  succeeded/failed/canceled，失败会回滚本地计数与售后记账。
- **测试配置**：本地 `.dev.vars`（gitignored）写入测试模式
  `STRIPE_SECRET_KEY`、`STRIPE_PUBLISHABLE_KEY` 和 CLI 生成的
  `STRIPE_WEBHOOK_SECRET`。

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

## 2. 与 Stripe 最佳实践的对照

| 项目 | 现状 | 结论 |
|---|---|---|
| 动态支付方式 | `automatic_payment_methods: { enabled: true }`，未传 `payment_method_types` | 符合 |
| Worker 运行时 | `Stripe.createFetchHttpClient()`、`constructEventAsync` + `createSubtleCryptoProvider()` | 符合 |
| 超时/重试 | 20s 超时、网络重试 2 次 | 符合 Worker 请求边界 |
| Webhook 优先 | 授权和退款以 webhook 为准，API 同步可重放 | 符合 |
| 幂等 | 会话/捕获/退款均带 provider idempotency key | 符合 |
| API Key | 当前测试使用共享 test mode 的 `sk_test` | 生产应使用 restricted key (`rk_`)；本地/CI 建议独立 sandbox |
| SDK 版本 | `stripe@23.2.0`，API 版本 `2026-11-18.endive`（SDK 默认，已固定） | 已升级；typecheck、单测、集成测试、build 均通过 |
| Checkout UI | 无（当前约定后端 only） | 后续用 Payment Element 或 Checkout Sessions |
| Connect / Invoicing / Tax | 未实现 | 见下文；Connect 取决于商业模式 |

> 升级备注：SDK 20 起最低 Node 20（本仓库 Node 26 / Workers `nodejs_compat`）；
> 23 移除了 `payment_method_types`（本仓库未使用）、
> `constructEventWithoutVerification` 与 v2 列表的 V1 字段。`@better-auth/stripe`
> 仅用于 CLI 生成 schema，其 1.3.x 声明的 peer 范围未覆盖 23，升级
> better-auth 1.7.x 是独立任务；运行时不受影响。

## 3. Connect（平台/ marketplace）

是否现在做，取决于商业模式：

- **如果商家自己就是收款方**（EdgeCart 是“电商建站工具/SaaS 使能者”，
  商家用自己的 Stripe 账户收自己的货款）→ 用 Connect 的 **direct charges**：
  每个 store 创建一个 connected account，商家是 merchant of record，
  平台收 `application_fee_amount`。这是 Shopify 式建站平台的标准做法。
- **如果平台代收再分账**（平台是 merchant of record，或一个订单跨多个
  商家）→ destination charges（平台 MoR）；一单多商家再升级为 separate
  charges and transfers。
- 当前实现是**全平台共用一把 Stripe key、平台直接收款**，只适合平台自营
  或早期阶段；一旦多商家真实收款，必须有 Connect，否则平台承担全部资金
  与合规责任。

最佳实践（Stripe 现行文档）：

1. 用 **Accounts v2 API**（`POST /v2/core/accounts`）创建账户，不要再用
   v1 的 `type: 'express' | 'custom' | 'standard'`。三种维度独立配置：
   `dashboard`（看板）、`defaults.responsibilities.fees_collector`、
   `defaults.responsibilities.losses_collector`。
2. 建站平台推荐：`dashboard: 'full'` + `fees_collector: 'stripe'` +
   `losses_collector: 'stripe'` + direct charges（商家自主经营）。
3. 上账前检查 **v2 capability 状态**：direct charge 看
   `configuration.merchant.capabilities.card_payments.status === 'active'`；
   不要再用 `charges_enabled` / `payouts_enabled`。
4. Onboarding 用 embedded components（`account_onboarding` +
   `notification_banner` + `account_management`），或 Dashboard Account
   Links；不要自建 API onboarding。生成 link 时 `use_case.type` 为
   `account_dashboard` 并配 `refresh_url`。
5. direct charge 时在 PaymentIntent 上带 `stripeAccount` 请求头；平台佣金
   用 `application_fee_amount`（取 fee 时不要与 separate charges and
   transfers 混用）。
6. 退款走 connected account：`refunds.create` 带 `stripeAccount`；
   direct charge 的退款默认不动平台 fee，需要时用
   `refund_application_fee: true`（destination charge 用
   `reverse_transfer` + `refund_application_fee`）。
7. 监听 `v2.core.account.updated` 等账户事件更新状态；商家未 active 时
   禁止其店面创建 Stripe 会话，回退 manual。

落地步骤（按当前代码改）：

1. 新建 `stripe_account` 表（store 维度，唯一）：`stripe_account_id`、
   `dashboard` 配置、capability 状态、onboarding 完成时间。
2. `POST /api/stores/:id/stripe/account` 创建 Accounts v2 账户；
   `POST /api/stores/:id/stripe/account-link` 生成 onboarding link。
3. `createStripePaymentProvider` 改为可接收 `stripeAccount`，
   PaymentIntent 创建/捕获/退款都带该账户上下文；provider 解析按
   store 的 connected account 决定（未配置则回退平台账户或 manual）。
4. 佣金规则与 `application_fee_amount` 作为订单快照写入
   `payment`/`order` metadata，避免费率变更后历史订单重算。
5. Webhook 的 connected account 事件（`account.updated`、
   `capability.updated`）单独校验签名并更新本地状态。

## 4. Invoicing

需要先明确对象：

- **平台向商家收订阅/佣金账单**：Stripe Billing + Invoicing，商家是
  Customer，平台是 merchant of record。
- **商家向买家开票**：Connect 账户作为 merchant of record，使用
  `stripe.invoices.create({ customer, collection_method: "send_invoice" })`
  并在 connected account 上调用。

建议先做平台向商家计费：`stripe_customer_id` 存在 store 上，新增
`platform_invoice` 表保存 invoice id/status/hosted_invoice_url；webhook
处理 `invoice.finalized`、`invoice.paid`、`invoice.payment_failed`。
Invoicing 与现有购物车支付是两条独立链路，不要复用 payment_collection。

## 5. Tax

当前仓库使用自建 `tax_region`/`tax_rate`。是否接 Stripe Tax：

- **只有平台自己承担税务申报**时才值得接；如果是 Connect 建站平台且由
  商家自行申报，税务责任在商家，应让商家在自己的 connected account 上
  配置 Stripe Tax，平台侧最多只做税额展示。
- Stripe Tax 只做**计算 + 登记/申报辅助**，不会自动替你登记每个辖区。
  没有 active registration 时 `automatic_tax` 静默收 0 税——这是最常见
  的上线错误。上线前必须用 Tax Registrations API 或 Dashboard 确认
  “Collecting”状态。

推荐路径（若平台自营收款）：

1. 在 Stripe Dashboard 配置 head office 地址与每个辖区的 registration；
   缺 head office 时 tax settings 为 `pending`，`automatic_tax` 不计算。
2. 如果继续用 PaymentIntent（当前架构）：custom PaymentIntent 没有
   `automatic_tax` 字段，必须走 Tax Calculation API —— 创建 PaymentIntent
   前算税，把 `tax_calculation_id` 与税额快照写进订单，支付成功后创建
   Tax Transaction，退款用 transaction reversal。
   （若未来改用 Checkout Sessions，则直接用 `automatic_tax: {
   enabled: true }`，不要让 `automatic_tax` 与手写 `tax_rates` 混用。）
3. 商品设置 `tax_code`（运费用 `txcd_99999999` 之类的配送费代码）；
   免税商品显式标注。
4. 保留自建税率作为未配置 Stripe Tax 的 fallback，按 store 开关切换；
   两边不能对同一笔订单同时生效。
5. 用测试 sandbox 验证 calculation → payment → transaction → reversal
   全链路；live 模式不要做无谓的计算请求（会计费）。

## 6. 安全与运维

- 生产使用 restricted API key，仅授予 PaymentIntents/Refunds/Webhooks
  所需权限；密钥放 Cloudflare Secrets Store，不写 `.dev.vars`。
- Webhook secret 每环境独立；比较签名使用 SDK 恒定时间验证。
- 为每 store 记录 connected account 与 onboarding 状态，禁止跨店复用。
- 对退款、转账、发票操作记录审计日志与 outbox 事件。
- 上线前跑 Stripe 官方 test cards：成功、拒付、3DS、异步、退款失败。

## 7. 待办优先级

1. **商业模式决策**：商家是否用自己的 Stripe 收款（→ Connect direct
   charges）还是平台代收（→ destination / separate transfers）。这个决定
   影响所有后续支付代码，先定再写。
2. Checkout UI（Payment Element）与支付结果轮询——没有 UI 前，前端拿
   `client_secret` 无法真正付款。
3. Connect Accounts v2 + onboarding（若决策为多商家收款）。
4. Stripe Tax（若平台承担税务；Connect 模式下先在商家账户配置）。
5. Invoicing（平台向商家计费，独立链路）。
6. ~~Stripe SDK 23.x 升级~~：已完成（23.2.0，API `2026-11-18.endive`）。
