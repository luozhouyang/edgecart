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
| SDK 版本 | `stripe@19.1.0` | 落后于当前 23.x；升级需单独回归 |
| Checkout UI | 无（当前约定后端 only） | 后续用 Payment Element 或 Checkout Sessions |
| Connect / Invoicing / Tax | 未实现 | 见下文 |

## 3. Connect（平台/ marketplace）

目标：平台收款后把货款结算给各商家。推荐 **Accounts v2 + destination
charges**，平台承担争议与合规责任；若商家需独立品牌与结算主体，再评估
separate charges and transfers。

落地步骤：

1. 新建 `stripe_account` 表（store 维度）：`stripe_account_id`、状态、
   `controller` 配置、onboarding 完成时间、capabilities。
2. `POST /api/stores/:id/stripe/account` 创建 Accounts v2 账户，使用
   `controller.fees.payer = application`、`controller.losses.payments =
   application`、`controller.stripe_dashboard.type = express`。
3. `POST /api/stores/:id/stripe/account-link` 生成 Account Link，引导商家
   完成 onboarding；监听 `account.updated` 更新 `charges_enabled` /
   `payouts_enabled`。
4. 创建 PaymentIntent 时加 `transfer_data.destination` 与
   `application_fee_amount`；金额来自平台佣金规则，必须与订单快照一起写入。
5. 退款同时处理 `reverse_transfer` 与 `refund_application_fee`。
6. 商家未完成 onboarding 时禁止其店面创建 Stripe 会话，回退 manual。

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

当前仓库使用自建 `tax_region`/`tax_rate`。接入 Stripe Tax 的推荐路径：

1. 在 Stripe Dashboard 配置 registrations（每个征收辖区一条）；没有
   registration 时 `automatic_tax` 不会收税，这是最常见的上线错误。
2. 商品/运费设置 `tax_code`；购物车行传入 `tax_behavior`。
3. 用 Tax Calculation API 在创建 PaymentIntent 前计算税额，把
   `tax_calculation_id` 与税额快照写入订单，避免支付后税率漂移。
4. PaymentIntent 成功后调用 Tax Transaction create，失败/退款走
   reversal；webhook 处理 `tax.transaction.*`（如启用）。
5. 保留自建税率作为未配置 Stripe Tax 的 fallback，按 store 开关切换。

## 6. 安全与运维

- 生产使用 restricted API key，仅授予 PaymentIntents/Refunds/Webhooks
  所需权限；密钥放 Cloudflare Secrets Store，不写 `.dev.vars`。
- Webhook secret 每环境独立；比较签名使用 SDK 恒定时间验证。
- 为每 store 记录 connected account 与 onboarding 状态，禁止跨店复用。
- 对退款、转账、发票操作记录审计日志与 outbox 事件。
- 上线前跑 Stripe 官方 test cards：成功、拒付、3DS、异步、退款失败。

## 7. 待办优先级

1. Connect Accounts v2 + onboarding（商家收款的前置条件）。
2. Checkout UI（Payment Element）与支付结果轮询。
3. Stripe Tax（registrations + calculation/transaction）。
4. Invoicing（平台向商家计费）。
5. Stripe SDK 23.x 升级与 API 版本固定。
