# 插件平台严格审查报告（2026-11）

范围：P0–P5 插件平台（kernel/runtime、registry、blocks、merchant rules、admin/storefront UI、outbox 投递）。
基线：分支 `main`，审查时 HEAD 为 `e26b650`（审查期间的修复尚未提交）。
方法：并行进行业务逻辑/安全边界、API/前端、性能与并发三组审查；逐条在当前代码上复现，再修复或用测试锁定。

## 结论

- 发现的 **4 个 High** 中，2 个完全修复；1 个（secret 设置）已完成 API/插件边界修复，但 D1 静态加密保留为风险；1 个（registry 全局权限）作为自托管单运营者模型的明确限制保留（见“保留风险”）。
- 所有 Medium 问题均已修复，或有明确的残留说明。
- Low 问题除 `/v1` 限流与 DNS rebinding 检测外均已修复；两者受 Workers 运行环境限制，已在 README/运维文档中标注。
- 最终门禁：typecheck、单元测试、集成测试、构建、导出基线、包边界、迁移漂移、三个 Worker dry-run 全部通过。

## 已修复

### High

1. **外部发布失败会删除正在被安装使用的 bundle**
   - 原因：`/v1/releases` 先 `PUT` 内容寻址对象，发布失败（含重复发布）时无条件 `delete`；重复发布天然发生在超时重试时。
   - 修复：对象只创建不删除；内容寻址 key 相同即复用。安装/升级前 kernel 再 `head` 校验对象存在，Dynamic Worker 加载时仍校验 SHA-256。
   - 文件：`apps/edgecart-plugins/src/index.ts`。

2. **插件 `secret` 设置会回显到管理端并下发给插件**
   - 原因：DTO 直接映射 `settings`，无 schema 时的 JSON 编辑器会显示历史 secret；invocation `config` 包含全部 settings。
   - 修复：服务端 DTO 统一脱敏（`••••••••` 哨兵）；secret 字段只写，省略/哨兵保留旧值，显式值才更新；`settingsForPlugin` 从 invocation 中移除 secret。管理端不再渲染无 schema 的任意 JSON 设置。
   - 残留：secret 在 D1 中仍为明文；宿主侧 egress 注入尚未实现，因此插件目前读不到 secret。已在文档标注。
   - 文件：`packages/plugin-blocks/src/settings.ts`、`packages/plugin-runtime/src/installations.ts`、`dispatch.ts`、admin UI。

3. **UI/设置能力未在安装时约束**
   - 原因：manifest 的 `admin`/`storefront` 段与 `admin.settings` 不需要对应 capability，仅 hook 映射会检查。
   - 修复：安装/升级时，存在 slot 需 `storefront:ui`，存在 admin blocks/orderPanel 需 `admin:ui`，存在 settings schema 需 `settings`；storefront 路由、admin block/order panel、设置面板再按 `granted_capabilities` 过滤。示例插件同步补充 capability。
   - 文件：`installations.ts`、`storefront-plugins.ts`、admin routes。

4. **发布者可以接管其他发布者的 plugin id / 冒充 publisher**
   - 修复：plugin id 绑定首个发布者（owner 校验）；manifest `publisher.name` 必须与认证发布者一致；新增集成测试。
   - 文件：`packages/plugin-registry/src/releases.ts`。

### Medium

5. **SSRF 黑名单可被 IPv6 / IPv4-mapped / 尾点 / 单标签绕过**
   - 修复：新增确定性 URL 策略：全局单播之外的 IPv6（loopback/ULA/link-local/multicast/IPv4-mapped/Teredo/6to4/文档段）全部拒绝；IPv4 拒绝私网、CGNAT、link-local、文档/基准段、组播/保留段；尾点与单标签也拒绝。新增 40+ 用例。
   - 残留：DNS rebinding 无法在 Workers 内解析后校验，`allowedHosts` 仍需信任目标主机。
   - 文件：`packages/plugin-runtime/src/url-policy.ts`、`bridge.ts`。

6. **`httpFetch` 响应在缓冲后才检查大小**
   - 修复：按流累计字节并在超限时 `cancel()`；响应头数量/总字节也设上限。
   - 文件：`bridge.ts`。

7. **卸载后无法重新安装**
   - 修复：卸载改为硬删除并级联安装相关数据，释放 `(store, plugin)` 唯一槽；测试覆盖重新安装。
   - 文件：`installations.ts`。

8. **Dynamic Worker id 不含租户维度**
   - 修复：worker id 加入 `installId`，同一 release 的不同店铺不再共享热 isolate。
   - 文件：`dynamic-runner.ts`。

9. **发布审核并发竞态**
   - 修复：先做条件更新（`reviewStatus='pending'`）并检查影响行数，只有赢得状态迁移的请求才写审核记录。
   - 文件：`packages/plugin-registry/src/releases.ts`。

10. **Yank 后已签发的 token 仍可继续调用宿主**
    - 修复：`PluginHost.#authorize` 同时校验 release 已审核、未 yank。
    - 文件：`bridge.ts`。

11. **零金额调整通过 kernel 校验但被宿主拒绝**
    - 修复：kernel 只接受正整数 minor units；新增测试。
    - 文件：`dispatch.ts`。

12. **公开表单请求体大小只信任 `Content-Length`**
    - 修复：新增流式 `readJsonLimited`，逐块计数并取消；用于 storefront 表单、插件管理设置、商家规则路由。
    - 文件：`apps/edgecart/src/server/http.ts` 等。

13. **`checkout.beforeSubmit` 插件表单嵌套在结算 `<form>` 内**
    - 修复：slot 移到结算表单外；插件表单 `submit` 阻止冒泡。
    - 文件：`checkout.tsx`、`plugin-form.tsx`。

14. **按店铺的插件 UI 使用 `public` 缓存 + 仅 Vary 自定义头**
    - 修复：改为 `private, max-age=30`，共享缓存不再可复用。
    - 文件：`storefront-plugins.ts`。

15. **Cookie 会话的管理端变更缺少来源校验**
    - 修复：对携带 Cookie 的非安全方法，若 `Origin` 不属于可信来源且与请求 host 不一致则拒绝；新增 HTTP 集成测试。
    - 文件：`apps/edgecart/src/server/app.ts`。

16. **幂等中间件可能持久化一次性 publisher key / 敏感响应**
    - 修复：响应带 `Cache-Control: no-store` 时跳过幂等持久化；创建 key 的响应设置 `no-store`。
    - 文件：`middlewares/idempotency.ts`、`plugin-registry.ts`。

17. **购物车 hook 向无相应能力的插件下发 customer id / line metadata**
    - 修复：按安装的 `granted_capabilities` 过滤（`customers:read` / `catalog:read`），并加测试。
    - 文件：`dispatch.ts`。

18. **背包/并发类修复（上一轮已完成并保留）**
    - RPC 错误跨 service binding 归一化（`commerceErrorLike`）。
    - 同步 hook 并发执行 + 每 hook 最多 3 个插件，超限拒绝安装。
    - 安装/审核/升级 CAS，设置/调用写入合并为 D1 batch。
    - 投递批量 20、并发 4、transport 错误不计插件重试次数；失败/重试语义测试。
    - manifest 缓存、manifest/块/设置大小与数量上限、响应 512 KiB 上限。
    - `plugin_delivery(status, created_at)` 索引（迁移 `0029`）。
    - 手动 drain 不再崩溃；cart 变更后插件 overlay 失败返回已提交 cart 并加警告头。

## 保留风险 / 明确未实现

1. **Registry 是部署级全局资源**：自托管单运营者模型下 store admin 即 registry operator；多店铺部署中任一 store admin 可审核/yank 所有店铺使用的 release。公开市场需要独立平台管理员角色，未实现。
2. **Secret 静态加密与 egress 注入**：secret 写入 D1 明文（部署者自有数据库），API/插件均不可读；`PLUGIN_ENCRYPTION_KEY` 与宿主侧 header 注入未实现。
3. **DNS rebinding**：`httpFetch` 只校验 URL 字面量；Workers 内无法解析后二次校验。
4. **`/v1` 限流**：kernel 自身无限流 binding；公网部署应加 WAF/Rate Limiting 规则。
5. **其他管理端 JSON 路由**：本次为插件/商家规则/公开表单加了流式上限；其余管理端路由仍依赖平台请求体上限。
6. **设计上未实现**：公开插件市场、publisher 结算、百分比灰度、商家任意 JS/DO facet、硬配额/计费、远程压测/渗透测试。
7. **plugin id 归属校验存在理论竞态**：两个发布者同时首次发布同一 id 的不同版本时，缺少独立 owner 表；当前唯一 `(plugin_id, version)` 只能阻止同版本重复。建议后续增加 plugin owner 表。

## 验证

- `pnpm typecheck`：通过。
- `pnpm test`：15 个文件、182 个用例通过（含 URL 策略与 secret 设置新增用例）。
- `pnpm test:integration`：27 个文件、202 个用例通过（含新增 secret/能力/归属/CSRF 用例）。
- `pnpm build`：通过。
- `node packages/commerce/scripts/check-exports.mjs --check`：892 个导出匹配基线。
- `node scripts/check-commerce-boundaries.mjs`：通过。
- `pnpm db:generate`：无 schema 漂移。
- `pnpm plugin:dry-run`、`pnpm plugin-assets:dry-run`、outbox `wrangler deploy --dry-run`：均通过。
