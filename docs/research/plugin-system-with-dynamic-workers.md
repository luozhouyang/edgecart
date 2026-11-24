# edgecart 插件机制调研报告

> 参考 EmDash CMS，基于 Cloudflare Dynamic Workers 的插件架构设计
>
> 日期：2026-11-24  
> 范围：`edgecart-admin`（Next.js / OpenNext / Hono / D1）与 `edgecart-store`（Hono Worker）  
> 配套实施方案：[`docs/plans/plugin-implementation-plan.md`](../plans/plugin-implementation-plan.md)  
> 结论：借鉴 EmDash 的「信任契约 + 能力网关 + 可插拔沙箱运行器」，不要照搬它的单站点 CMS 假设

> 说明：EmDash 与 Cloudflare Dynamic Workers 都仍在快速演进。本报告的事实性描述以 2026-11-24 可访问的官方文档为准；成本、延迟、配额数字为量级估算，落地前需按当时的产品状态复核。

---

> **⚠️ 栈变更说明（2026-11-24）**：本文档编写于架构迁移之前。现行实现已改为**单个 `apps/edgecart` Worker（TanStack Start + Hono `/api/*`）+ Cloudflare D1 + Better Auth CLI 生成 schema + shadcn/ui(Base UI) + Tailwind 4**。文中出现的 `edgecart-admin`、`edgecart-store`、Next.js/OpenNext 等历史技术栈已被替换；涉及这些内容的代码片段不要直接照抄。


## 0. 结论摘要

EmDash 值得抄的不是「用 Dynamic Worker 跑插件」这个动作本身，而是它围绕插件建立的整套约束：

1. **Manifest 即信任契约**：插件在安装前用 `capabilities`、`allowedHosts`、`storage` 明确声明自己要什么；安装时逐项 consent，权限扩大要重新 consent。
2. **Capability-gated Bridge**：插件不直接拿数据库、R2、KV，而是拿到宿主注入的 RPC 能力对象；没声明 `content:read` 就连 `ctx.content` 都不存在。
3. **两档插件形态**：默认沙箱化（Dynamic Worker），只有需要 React 后台页、Portable Text 渲染、页面注入等构建期能力时才走 native（与站点同进程）。
4. **可插拔的 Sandbox Runner**：Cloudflare 上是 Dynamic Worker，Node.js 上是 `workerd` 子进程；插件格式本身不绑定 Cloudflare。
5. **声明式后台 UI（Block Kit）**：沙箱插件不向浏览器注入 JS，后台按 JSON 描述渲染页面；原生插件才允许 React。
6. **注册表 + 版本 + 发布签名 + 不可变 release + 卸载保留数据**：这是一套可运营的插件生命周期，而不只是运行时加载。

对 edgecart 来说，EmDash 有四个不能直接复制的地方：

| 差异 | EmDash | edgecart | 影响 |
|---|---|---|---|
| 租户模型 | 一个站点一个实例 | 一个平台多个 store | 插件实例、能力作用域、存储、计费都要按 store 隔离 |
| 业务域 | 内容 CMS | 电商交易 | 金额、库存、订单链路要求确定性、幂等、可审计，不能用「内容 hook」的松散语义 |
| 数据层 | D1（沙箱桥直连 D1） | D1 | EmDash 的 D1 桥在 D1 部署下不可用；必须改成宿主能力 RPC |
| 前台 UI | Astro 主题负责 | storefront 需要插件扩展（表单、聊天） | EmDash 的沙箱插件不能注入页面，只能 `page:metadata`；需要补一套 UI 扩展模型 |

**推荐落地架构（一句话）**：独立一个 `edgecart-plugins` 内核 Worker，统一持有 `LOADER`、`PluginBridge`、能力网关、配额与审计；`edgecart-admin` 和 `edgecart-store` 通过 service binding 调它；第三方插件跑 Dynamic Worker，内部热路径插件可跑 native，商家自定义逻辑单独一层（按 store 隔离的 Dynamic Worker / Durable Object facet）。

**必须先知道的硬约束**：

- Dynamic Workers 目前**仅 Workers Paid 计划**可用。
- 一个 Worker 请求的 I/O context 中，**最多 4 个不同的 Dynamic Worker 同时 in-flight**；Durable Object 中是 10 个。插件 fan-out 不能想并多少就并多少。
- 一个请求最多 **32 次 Worker invocation**（service binding 调用也计入）；EmDash 因此把一个插件单次调用限制在约 30 次 bridge 调用。
- Dynamic Worker 的 `get(id, callback)` 按 ID 缓存 isolate，**同一 ID 必须始终返回完全相同的代码和 env**；不同 store 若共用 ID，绝不能在模块级保存租户数据。
- 默认 50ms CPU / 30 subrequests / 30s wall time 是 EmDash 给沙箱插件的预算；电商热路径应按更细的分档设置。
- 计费按「每天创建的 distinct Dynamic Worker 数 + 请求数 + CPU 时间」；用 `load()` 每次新建会显著推高成本，热路径必须用稳定 ID 的 `get()`。

**推荐路线**：先用内部插件 dogfood 内核与 Hook 语义 → 再做后台声明式 UI → 再做 storefront 插槽（声明式 + iframe）→ 然后开放第三方注册表 → 最后做商家自定义函数与 DO facet 状态。

---

## 1. EmDash 插件机制拆解

### 1.1 EmDash 是什么

EmDash 是一个基于 Astro 的全栈 TypeScript CMS，自称 WordPress 的精神续作。它的核心卖点之一就是插件生态：插件运行在隔离的 Worker sandbox 中，通过 manifest 声明能力，而不是像 WordPress 插件那样直接拥有数据库、文件系统和用户数据的全部权限。

官方仓库把它概括为：

- 插件有两种格式：**sandboxed** 与 **native**。
- sandboxed 插件在 Cloudflare 上通过 **Dynamic Worker Loaders** 运行，每个插件一个 Worker 隔离；在 Node.js 上通过 `workerd` 子进程运行。
- 插件可以响应内容生命周期事件、存自己的数据、暴露设置、增加后台页面、提供 API 路由。
- 注册表使用 Atmosphere 账号（AT Protocol）作为发布者身份，release 不可变、可校验。

### 1.2 两种插件形态：Sandboxed vs Native

这是 EmDash 最关键的产品决策：**不是所有插件都适合沙箱**。

| 维度 | Sandboxed | Native |
|---|---|---|
| 编写形态 | `emdash-plugin.jsonc` + `src/plugin.ts` | `definePlugin()` descriptor |
| 安装方式 | 后台 registry 一键安装 | `npm install` + 改 `astro.config` + 重新部署 |
| 运行位置 | 独立沙箱运行时（Worker Loader / workerd） | 与 Astro 站点同进程 |
| 能力 API | 全部经过 sandbox bridge，严格按 capability 注入 | 有 `PluginContext` 门控，但不是安全边界 |
| 资源限制 | CPU、subrequests、wall time；平台内存上限 | 无每插件限制 |
| 网络 | 只能走 `ctx.http`，受 `allowedHosts` 限制 | `ctx.http` 仍受声明约束，但代码可直接 `fetch()` |
| Node API / `process.env` | 被 runner 阻止 | 可用（与宿主同权限） |
| 分发 | 签名 release + registry | npm 包 |
| 后台 UI | Block Kit（JSON 描述，宿主渲染） | React 组件，或 Block Kit |
| 设置 UI | Block Kit 页面 + `ctx.settings` | `admin.settingsSchema` 自动表单，或 Block Kit |
| Portable Text 渲染组件 | 不可用 | `componentsEntry` 提供 Astro 组件 |
| 页面 fragment 注入 | 不可用；只能用 `page:metadata` 贡献 meta / JSON-LD | `page:fragments` 可注入脚本、HTML |
| 构造参数 | 无；运行时从 KV 读配置 | descriptor 上可有 `options` |

EmDash 的建议很明确：**能沙箱就沙箱；只有在需要构建期集成时才 native**。它列出的 native-only 能力只有三类：

1. 自定义 React 后台页面 / 组件（Block Kit 表达力不够）。
2. 自定义 Portable Text block 类型（编辑配置和渲染组件要在构建期加载）。
3. 向公开页面注入原始 HTML / 脚本 / 样式（`page:fragments`）。

这个分层对 edgecart 直接适用：内部插件可以 native（热路径、React 后台），第三方插件默认 sandboxed，商家自定义逻辑单独一档。

### 1.3 Manifest 就是信任契约

每个 sandboxed 插件根目录都有 `emdash-plugin.jsonc`。它不只是元数据，而是安装时给站点运营者看的「权限合同」。核心字段分四组：

```jsonc
{
  "$schema": "./node_modules/@emdash-cms/plugin-cli/schemas/emdash-plugin.schema.json",
  "slug": "gallery",
  "publisher": "did:plc:abc123def456",
  "name": "Gallery",
  "description": "Image galleries for EmDash content.",
  "license": "MIT",
  "author": { "name": "Jane Doe", "url": "https://example.com" },
  "security": { "email": "security@example.com" },

  // 信任契约
  "capabilities": ["content:read", "network:request"],
  "allowedHosts": ["api.example.com", "*.cdn.example.com"],
  "storage": {
    "galleries": { "indexes": ["contentId"] }
  },

  // 后台 UI
  "admin": {
    "pages": [{ "path": "/gallery", "label": "Gallery", "icon": "image" }],
    "widgets": [{ "id": "recent-galleries", "title": "Recent galleries", "size": "half" }]
  },

  // 发布信息
  "repo": "https://github.com/example/plugin-gallery",
  "release": {
    "requires": { "env:emdash": ">=0.37.0" },
    "artifacts": { "icon": { "file": "./images/icon.png" } }
  }
}
```

几个值得注意的细节：

- `slug` 限定为 `/^[a-z][a-z0-9_-]*$/` 且最长 64 字符，因为它是插件 API 路由的一段。
- `publisher` 是 Atmosphere DID 或 handle；DID 更稳定，handle 可能换 owner。
- `network:request` 必须配合非空的 `allowedHosts`；`network:request:unrestricted` 反而要求空列表，语义是「允许任意公网 host，但只用于用户配置的 URL」。
- `storage` 里每个 key 是一个插件私有 collection；`indexes` / `uniqueIndexes` 决定插件能按哪些字段查询。
- **修改 capabilities / allowedHosts / storage 的任何部分，都要求新版本**，因为已安装站点此前 consent 的是旧合同；扩大权限按 semver major 处理。
- 安装 registry 插件时，EmDash 会校验 bundle 的 checksum、name、version、permissions；如果 publisher 要求 build provenance，还会验证 provenance。consent 对话框会展示验证状态和精确权限。

这套 manifest 设计的价值在于：**权限在构建期就固定，安装时只是展示和确认，运行时按声明注入**。它不是靠运行时扫描代码来判断权限，而是靠「没声明就没有对应 ctx API」。

### 1.4 Capability 模型：没声明，连对象都没有

EmDash 的 sandbox bridge 按 manifest 的 `capabilities` 决定注入哪些 `ctx` API。能力大致分几类：

| 能力 | 授予的 API |
|---|---|
| `content:read` | `ctx.content.get/list/getTranslations/getPublicUrl` |
| `content:write` | 创建、更新、删除内容（隐含 read） |
| `content:publish` | 发布、下线、定时发布（隐含 read） |
| `content:revisions:read` | 读取历史 revision |
| `content:restore` | 读取并恢复回收站内容 |
| `comments:read` / `comments:moderate` | 评论读取 / 审核 |
| `schema:read` | 读取 collection / field 定义 |
| `taxonomies:read/write` | 分类法读取 / 写入 |
| `bylines:read` | 署名信息 |
| `redirects:read/write` | 重定向规则 |
| `media:read` / `media:bytes:read` / `media:metadata:write` / `media:write` | 媒体元数据 / 字节 / 元数据写入 / 上传删除 |
| `users:read` | 用户目录查询 |
| `network:request` | `ctx.http.fetch`，受 `allowedHosts` 限制 |
| `network:request:unrestricted` | 无 host 限制的 `ctx.http.fetch`（用于用户配置 URL） |
| `email:send` | `ctx.email.send`（需要已配置 email transport） |
| `hooks.content-policy:register` | 注册发布 / 定时 / 下线前的 policy hook |
| `hooks.email-transport:register` | 注册独占的 `email:deliver` |
| `hooks.email-events:register` | 注册 `email:beforeSend` / `afterSend` |
| `hooks.page-fragments:register` | 注册 `page:fragments`（仅 native） |

还有几条语义上的规则：

- 隐含关系：`content:write`、`content:revisions:read`、`content:publish` 都隐含 `content:read`；`comments:moderate` 隐含 `comments:read`；`taxonomies:write` 隐含 `taxonomies:read`；`media:write` 隐含 `media:read`；`redirects:write` 隐含 `redirects:read`；`network:request:unrestricted` 隐含 `network:request`。
- 媒体权限是分开的：`media:read`、`media:bytes:read`、`media:metadata:write` 互不隐含。
- `hooks.content-policy:register` 不提供 `ctx.content`，只允许在 policy hook 中检查并拒绝状态变更。
- `email:send` 还依赖配置：插件声明了 capability，但如果没有其他插件注册 `email:deliver` transport，`ctx.email` 不会被填充。
- **未声明 capability 的 hook 不会让插件安装失败**：插件正常安装，其他 hook 正常跑，只有需要该 capability 的 hook 被静默丢弃，只在服务端日志里打一行 `[hooks] Plugin "<id>" declares <name> hook without <capability> capability — skipping`。这是一个容易踩的坑，edgecart 应该改成安装/校验期直接报错。

### 1.5 扩展点

#### 1.5.1 Hooks

EmDash 的 hook 覆盖内容、媒体、评论、邮件、页面和插件生命周期。代表性 hook：

| Hook | 触发时机 | 能做什么 |
|---|---|---|
| `content:beforeSave` | 内容保存前 | 修改内容；返回 `SAVE_REJECTED` 拒绝保存 |
| `content:afterSave` | 内容保存后 | 副作用、通知、外部同步 |
| `content:beforeDelete` | 移入回收站前 | 返回 `false` 取消 |
| `content:beforePublish` / `beforeSchedule` / `beforeUnpublish` | 发布状态变更前 | policy 拒绝，返回 `{ cancel: true, reason }` |
| `content:afterPublish` / `afterUnpublish` / `afterRestore` / `afterSchedule` / `afterUnschedule` | 状态变更后 | 副作用 |
| `media:beforeUpload` / `afterUpload` | 上传前后 | 改元数据 / 拒绝 / 处理 |
| `email:beforeSend` / `email:deliver` / `afterSend` | 邮件生命周期 | 修改、取消、提供 transport |
| `comment:*` | 评论创建 / 审核 | 修改 / 审核 |
| `byline:*` | 署名保存 / 删除 | 副作用 |
| `page:metadata` | 公开页面渲染 head | 贡献 meta / property / 受限 link / JSON-LD |
| `page:fragments` | 公开页面渲染 body | 注入脚本 / HTML（仅 native） |
| `cron` | 定时任务 | 后台任务 |
| `plugin:install/activate/deactivate/uninstall` | 插件生命周期 | 初始化 / 清理；默认保留数据 |

Hook 配置支持 `priority`、`timeout`、`exclusive`、`handler`，但文档明确说明：**sandbox runner 目前不保证 priority，按加载顺序执行，并使用 runner 的 wall-time 限制**。也就是说，跨插件的执行顺序在沙箱里不是可靠契约。这一点对电商定价 / 折扣链路是致命的，edgecart 必须自己定义确定性排序。

`content:beforeSave` 的返回值有两种模式：

```ts
// 直接返回修改后的内容
"content:beforeSave": async (event, ctx) => {
  if (typeof event.content.title === "string") {
    event.content.title = event.content.title.trim();
  }
  return event.content;
}

// 拒绝保存（sandbox 专用信封）
return {
  __emdashSandboxHookResult: true,
  version: 1,
  error: { code: "SAVE_REJECTED", reason: "Add a summary before saving." }
};
```

`reason` 会被 admin 当纯文本渲染，长度 1–500 字符；不允许 HTML。

#### 1.5.2 API Routes

插件可以暴露路由，挂在 `/_emdash/api/plugins/<slug>/<route-name>`，运行在同一个沙箱里，拿到和 hook 一样的 `PluginContext`。

关键语义：

- **默认需要登录**：dispatcher 要求 session 或带 `admin` scope 的 token；私有路由默认 `plugins:manage` 权限，可声明更窄的权限。
- Cookie 认证的请求还需要 `X-EmDash-Request: 1` CSRF header，GET/HEAD 也要。
- `public: true` 可以跳过认证，但 public route 是安装 consent 的一部分；新增 public route 或把私有改公开，升级时要重新 consent。
- `routeCtx.user` 是已认证调用者（私有路由），插件不应从 body 里读「当前用户」，否则可被冒充。
- 路由可以显式暴露为 MCP tool，工具名形如 `<pluginId>__<toolName>`；需要管理员单独启用，并同时具备路由权限和 MCP token scope。

这套「默认私有、public 要显式声明并重新 consent」的模型，适合 edgecart 的插件后台接口；storefront 的公开接口则应走另一套面向买家的签名/限流机制。

#### 1.5.3 后台 UI：Block Kit vs React

**Sandboxed 插件只能返回 Block Kit JSON**，宿主渲染，插件 JS 永远不进浏览器。交互模型是：

1. 用户打开插件后台页。
2. Admin 向插件 admin route 发送 `page_load`。
3. 插件返回 `{ blocks: [...] }`。
4. Admin 用 `BlockRenderer` 渲染。
5. 用户点击 / 提交表单，admin 把 `block_action` / `form_submit` 发回插件。
6. 插件返回新的 blocks，循环。

Block Kit 响应有硬限制：256 KiB、20 层嵌套、2,000 个节点、每个数组最多 1,000 项、每个字符串最多 64 KiB。URL 也受限：站内相对路径可以；外部图片必须 HTTPS 且 host 在 `allowedHosts` 内（声明 `network:request:unrestricted` 的插件可以从任意 HTTPS host 加载图片）；外部链接只允许 HTTP/HTTPS/mailto，并用 `noopener noreferrer` 打开。

**Native 插件可以加载 React 组件**，宿主控制导航、路由、dashboard 卡片、编辑器布局、内容表格、认证和 error boundary；插件只提供组件和放置元数据。后台页面挂在 `/_emdash/admin/plugins/<plugin-id><path>`。

这个分层的本质是：**第三方不可信 UI 用声明式 JSON；第一方 / 可信 UI 才用 React**。edgecart 的 admin 是 React/Next.js，可以直接复刻这个模式。

#### 1.5.4 公开页面 UI：EmDash 的边界

EmDash 对公开页面的插件 UI 非常克制：

- **Sandboxed 插件**只能通过 `page:metadata` 贡献：
  - `<meta name="...">`
  - `<meta property="...">`（OpenGraph 等）
  - 受限 `rel` 的 `<link>`（canonical、alternate、author、license、nlweb、site.standard.document；**不允许 stylesheet、prefetch 等加载资源的 rel**）
  - JSON-LD
- **Native 插件**才能用 `page:fragments` 注入：
  - `external-script`（`<script src>`）
  - `inline-script`
  - `html`（原样插入，不做 sanitize）
  - placement: `head`、`body:start`、`body:end`

EmDash 文档明确警告：raw HTML 会原样插入；渲染器只做属性转义、去掉 `on*` 属性、对 inline script 转义 `</`，但这些检查**不能把不可信 HTML/JS 变安全**。因此 `page:fragments` 只给 native 插件。

这正好说明：**「storefront UI 扩展」不能简单复用沙箱插件的 page fragment 机制**。EmDash 自己也没有解决「第三方插件在公开页面渲染一个表单 / 聊天框」的问题，它把公开页面交给了主题。edgecart 需要补这一块，见 4.12。

### 1.6 沙箱运行器：Cloudflare 与 Node.js

EmDash 把「沙箱」抽象成可插拔的 `sandboxRunner`，插件格式本身不绑定 Cloudflare。

#### Cloudflare Workers

要求：

- Workers Paid 计划。
- `wrangler.jsonc` 中声明 `worker_loaders` binding，名字必须是 `LOADER`（runner 按这个名字找）：

```jsonc
{
  "worker_loaders": [
    { "binding": "LOADER" }
  ]
}
```

- Worker 入口必须导出 `PluginBridge`：

```ts
import handler, { createScheduledHandler, PluginBridge } from "@emdash-cms/cloudflare/worker";
export { PluginBridge };
export default {
  ...handler,
  scheduled: createScheduledHandler(),
} satisfies ExportedHandler;
```

- 在 `emdash()` 集成里选择 `sandboxRunner: sandbox()`。

`PluginBridge` 是沙箱插件回调宿主的入口：内容、媒体、存储、邮件都通过它。runner 在入口模块的 exports 上找这个名字。

**关键限制**：EmDash 的 bridge 直接和名为 `DB` 的 D1 binding 通信，独立于配置的 adapter。因此**沙箱插件在 D1 部署下不可用**。这一点对 edgecart 非常重要，因为 `edgecart-admin` 已经使用 D1 + D1，不能照搬 D1 桥。

#### Node.js

- 安装 `@emdash-cms/sandbox-workerd` 和 `workerd`。
- `sandboxRunner: "@emdash-cms/sandbox-workerd/sandbox"`。
- 生产环境启动 `workerd` 子进程，每个插件作为 service 运行；插件监听 `127.0.0.1`，通过 Unix domain socket 回调宿主。
- 子进程只继承 `PATH`、`HOME`、`TMPDIR`、`TMP`、`TEMP`、`LANG`、`LC_ALL`，避免宿主环境变量里的 secret 泄漏；额外的变量要通过 `EMDASH_WORKERD_PASSTHROUGH_ENV` 显式放行。
- `workerd` 崩溃后按 1s → 30s 退避重启；60 秒内崩溃超过 5 次就停止重试（官方日志文案写的是 `crashed 5 times`，正文条件是 more than five times，存在 off-by-one 的表述差异）。

#### 资源限制

EmDash 内置 runner 的默认值：

| 限制 | 值 | Cloudflare | Node.js |
|---|---|---|---|
| CPU time | 50 ms | Worker Loader 强制；超限抛异常 | 不强制 |
| Subrequests | 30 | Worker Loader 强制 | 不强制 |
| Memory | 128 MB | 不按插件强制，平台 isolate 上限 | 不强制 |
| Wall time | 30 s | runner 强制 | runner 强制 |

Cloudflare 的 **32-invocation 限制**（一个请求最多 32 次 Worker invocation）意味着一个插件单次调用最多约 30 次 bridge 调用；设置、存储、HTTP 请求都算 subrequest，也都算 bridge 调用。

超 wall time 时，hook 会被记录为失败并继续请求（不带该插件结果）；插件 route 则直接失败。Node.js 生产 runner 还会探测超时插件，必要时强制重启 `workerd`；这会影响同进程的其他插件。

### 1.7 数据与状态

EmDash 给沙箱插件三类状态：

1. **`ctx.storage`：插件私有 collection**
   - manifest 里声明 collection 和 indexes。
   - 运行时按声明生成 `ctx.storage.<collection>`。
   - 存储按 runtime plugin ID 隔离；同名 collection 在不同插件之间互不可见。
   - 支持 `get/put/delete/exists`、`getMany/putMany/deleteMany`、`query/count`、条件写 `getVersioned/compareAndSet/compareAndDelete/updateIf`。

2. **`ctx.kv`：插件私有 KV**
   - 用于内部状态 / 缓存，例如 `state:lastSync`、`cache:feed`。
   - 同样支持条件写。

3. **`ctx.settings`：站点级配置**
   - 按插件命名空间隔离。
   - `type: "secret"` 的字段在写入数据库前加密，浏览器永远不会读回明文，只显示「已设置」。
   - 添加 settings 字段不会扩大 `declaredAccess`，也不会触发 capability re-consent；管理员在插件设置表单里填入凭据，本身就是授权。

条件写是这套存储的关键：

```ts
const current = await ctx.kv.getVersioned<number>("state:completedJobs");
const next = (current?.value ?? 0) + 1;
const result = await ctx.kv.compareAndSet("state:completedJobs", current?.revision ?? null, next);
if (!result.applied) {
  // 冲突，重新读取并重算
}
```

它只保证单 key 原子性；读内容 + 写插件记录是两次操作。EmDash 明确提醒：条件写不能让外部动作或重试「恰好执行一次」。

### 1.8 安装、升级、发布与注册表

EmDash 的插件生命周期设计相当完整，值得直接借鉴：

- **两种安装来源**：
  - Registry：后台一键安装，沙箱运行。
  - npm：`sandboxed: []` 或 `plugins: []`，改依赖 + 重新部署。
- **安装前校验**：下载 bundle 后校验 checksum、name、version、permissions；publisher 要求 provenance 时验证 provenance；任何失败都停止安装。
- **Consent**：对话框展示 publisher、版本、验证状态、精确权限、MCP tool；权限扩大 / 新增 public route / 新增 MCP tool 时，升级需要再次确认。
- **版本不可变**：同一 slug + version 不允许覆盖；覆盖会被 registry 视为 takedown / replacement 事件。修复要升 patch，新增 hook / route 升 minor，扩大信任契约升 major。
- **Bundle 限制**（RFC 0001，解压后）：总大小 ≤ 256 KB、单文件 ≤ 128 KB、≤ 20 个文件；`backend.js` 不能 import Node 内置模块（`fs`、`path`、`child_process` 等）。
- **发布身份**：使用 Atmosphere 账号（AT Protocol）的 DID / handle；CLI 把 manifest 的 `publisher` 和当前登录账号比对，不匹配直接失败，没有 override。
- **卸载**：默认保留插件存储数据；只有显式勾选「同时删除插件存储数据」才删。
- **更新**：显式更新只向前；如果 publisher 撤回了最新 release，跟随 latest 的更新可能回滚；要回到更旧版本，只能卸载后从 registry 页面安装指定版本。
- **实验性**：registry、lexicon、record shape 仍按 RFC 0001 演进，CLI 要精确 pin 版本。

这套东西的本质是「插件供应链治理」：发布者身份、不可变版本、签名/校验、权限 diff、安装 consent、升级 consent、数据保留策略。edgecart 不需要一上来就做 Atmosphere，但应该把**不可变 release + bundle 校验 + 权限 diff + consent** 做进第一版。

### 1.9 EmDash 做对了什么、没做什么

**做对了**：

- 把「插件要什么权限」变成构建期 manifest，而不是运行期扫描。
- 用 capability 注入代替「给插件一个万能 ctx」。
- 承认沙箱不是万能的，保留 native 档给构建期能力。
- 沙箱插件后台 UI 用声明式 Block Kit，避免第三方 JS 进 admin。
- 有 registry、签名、版本、consent、卸载数据保留的完整闭环。
- sandbox runner 可插拔，不被 Cloudflare 锁死。

**没做 / 不适合 edgecart 的**：

- 单站点假设：一个 EmDash 实例一个站点，插件安装、存储、bridge 都按站点隔离；edgecart 是多 store。
- D1-only bridge：D1 部署下沙箱插件不可用。
- 沙箱 hook 顺序不可靠：按加载顺序，priority 不保证；电商定价不能接受。
- 未声明 capability 的 hook 静默丢弃：排障不友好。
- 公开页面 UI 基本不管：sandbox 只能 metadata，fragment 只给 native；storefront 的表单/聊天没有现成答案。
- 默认 50ms CPU / 30 subrequests / 30s wall 对 CMS 够用，对电商 checkout 热路径不一定够，而且要分档。
- 计费模型对多租户平台可能不友好：如果每个站点使用独立的 worker ID / code 或独立部署，store 数量一多，distinct Dynamic Worker 成本会放大；具体取决于 EmDash 的 ID 方案，需实测。

---

## 2. Cloudflare Dynamic Workers 能力与边界

### 2.1 它是什么

Dynamic Workers 允许一个 Worker 在运行时创建并执行另一个 Worker。它面向的典型场景：

- AI Agent 的 Code Mode：让模型写代码，在沙箱里执行。
- AI 生成的应用 / Vibe Code 的隔离运行。
- 快速预览、Playground。
- 平台运行用户上传的应用。
- 自定义自动化 / 一次性工具。

对 edgecart 来说，它正好对应「第三方插件代码在运行时加载，不随平台发版」。

使用前提：

- Workers Paid 计划。
- 在 loader Worker 的 Wrangler 配置里声明 `worker_loaders` binding：

```jsonc
{
  "worker_loaders": [
    { "binding": "LOADER" }
  ]
}
```

### 2.2 API：`load` 与 `get`

```ts
// 每次都创建新的 Dynamic Worker，不缓存
const worker = env.LOADER.load({
  compatibilityDate: "2026-11-23",
  mainModule: "index.js",
  modules: {
    "index.js": `
      export default {
        fetch(request) {
          return new Response("Hello from a dynamic Worker");
        }
      }
    `,
  },
  globalOutbound: null, // 完全断网
});

const entrypoint = worker.getEntrypoint();
return entrypoint.fetch(request);
```

```ts
// 按 ID 缓存 isolate；代码不变就复用
const worker = env.LOADER.get("plugin:gallery@1.2.0", async () => {
  const code = await env.PLUGIN_BUNDLES.get("gallery/1.2.0/backend.js");
  return {
    compatibilityDate: "2026-11-23",
    mainModule: "backend.js",
    modules: { "backend.js": code },
    globalOutbound: null,
  };
});

return worker.getEntrypoint().fetch(request);
```

关键语义：

- `load(code)`：不按 ID 缓存，每次新建。适合一次性执行。**计费上，没有 ID 或使用 `load()` 时，每次调用都算一个新的 Dynamic Worker。**
- `get(id, callback)`：按 ID 缓存 isolate。首次见到 ID 时创建；后续可能复用 warm isolate，但**不保证**一定复用。
- 同一个 ID 的 callback 必须始终返回完全相同的内容；代码或配置变了就必须换新 ID。推荐用 `<worker-name>:<version>` 或代码 hash。
- 两个请求**不保证**落到同一个 isolate；即使复用同一个 `WorkerStub`，也可能在不同 isolate 执行。模块级可变状态不可依赖。

`WorkerCode` 的字段：

| 字段 | 说明 |
|---|---|
| `compatibilityDate` | 同 Wrangler 的 `compatibility_date` |
| `compatibilityFlags` | 可选的兼容 flag |
| `allowExperimental` | 允许实验 flag；调用方 Worker 自己也要有 `experimental` flag，生产不可用 |
| `mainModule` | 必须是 `modules` 里的一个 key |
| `modules` | `Record<string, string | Module>`；字符串模块名必须以 `.js` / `.py` 结尾；对象形式支持 `{ js }`、`{ cjs }`、`{ py }`、`{ text }`、`{ data }`、`{ wasm }`、`{ json }` |
| `globalOutbound` | `null` 断网；ServiceStub 可以拦截 / 转发；不填则继承父 Worker 的网络访问 |
| `env` | 传给 Dynamic Worker 的 env；可包含 structured clone 类型和 service bindings（包括 `ctx.exports` loopback） |
| `tails` | Tail Worker 数组，用于收集日志 |
| `limits` | `{ cpuMs, subRequests }`，per-invocation 上限 |

支持的模块类型包括 JavaScript（ESM / CJS）、Python、WebAssembly、text、data、json。Python 启动明显慢于 JS，AI 生成的一次性代码建议用 JS；TypeScript / npm 依赖必须在传入前编译 / bundle，可以用 `@cloudflare/worker-bundler` 的 `createWorker()` 在发布期或运行时打包。

### 2.3 自定义 binding：能力注入的核心

Dynamic Worker 的 `env` 不能直接塞 KV / R2 / D1 对象；这些资源要先在 loader Worker 中绑定，再用 `WorkerEntrypoint` 包一层，作为 service binding 传给 Dynamic Worker。

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export class ChatRoom extends WorkerEntrypoint<Cloudflare.Env, ChatRoomProps> {
  async post(text: string): Promise<void> {
    const { apiKey, botName, roomName } = this.ctx.props;
    text = `[${botName}]: ${text}`;
    await postToChat(apiKey, roomName, text);
  }
}

type ChatRoomProps = {
  apiKey: string;
  roomName: string;
  botName: string;
};
```

```ts
const chatRoom = ctx.exports.ChatRoom({
  props: { apiKey, roomName: "#bot-chat", botName: "Robo" },
});

const worker = env.LOADER.load({
  env: { CHAT_ROOM: chatRoom },
  compatibilityDate: "$today",
  mainModule: "index.js",
  modules: { "index.js": pluginCode },
  globalOutbound: null,
});

return worker.getEntrypoint("Agent").run();
```

Dynamic Worker 侧只看到：

```ts
await this.env.CHAT_ROOM.post("Hello!");
```

它看不到 `apiKey`、`roomName`、`botName`；这些在 `this.ctx.props` 里，只有 loader Worker 能读。`props` 由部署 Worker 的人设置，平台保证其真实性，不需要再签名。

这就是 capability 注入的理想形态：**插件拿到的是「能做什么」的窄接口，而不是「能访问什么资源」的凭据**。edgecart 的 bridge 应该完全采用这个模式：

- `ctx.catalog.getProduct(id)` 而不是 `ctx.db.query(...)`。
- `ctx.cart.addLine(...)` 而不是直接拿 cart 表。
- `ctx.storage.members.get(...)` 而不是拿 D1/KV 对象。
- `ctx.http.fetch(...)` 走 egress gateway，而不是直接 `fetch`。

### 2.4 网络出口控制

`globalOutbound` 是控制插件出网的唯一开关：

- `null`：完全断网，`fetch()` 和 `connect()` 都抛异常。**这是最安全的默认值**：先断网，再通过 binding 提供具体能力。
- 不设置：继承父 Worker 的网络访问，通常意味着插件可以访问整个公网。**不要在生产插件里这么做**。
- ServiceStub：所有出网请求都先到网关，可以按 host 允许 / 拒绝、注入凭据、记录审计、防 SSRF。

```ts
export class HttpGateway extends WorkerEntrypoint {
  async fetch(request: Request) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);

    if (url.hostname === "api.example.com") {
      headers.set("Authorization", `Bearer ${this.env.API_TOKEN}`);
      headers.set("X-Tenant-Id", this.ctx.props.tenantId);
    }

    return fetch(request, { headers });
  }
}
```

```ts
const worker = env.LOADER.get(`tenant:${tenantId}`, async () => ({
  mainModule: "index.js",
  modules: { "index.js": code },
  globalOutbound: ctx.exports.HttpGateway({ props: { tenantId } }),
}));
```

注意：网关本身也要做 SSRF 防护（禁止私网 IP、metadata endpoint、非 HTTP(S) scheme、重定向到非允许 host），不能只按 hostname 字符串匹配。

> edgecart 的选择见 4.8.1：为了按 install 做 per-invocation 授权，我们不把 gateway 放在 load-time 的 `globalOutbound`，而是固定 `globalOutbound: null`，让插件通过 `HOST.httpFetch` 出网；gateway 由 bridge 按 token 调用。

### 2.5 并发、调用次数与资源限制

这是 edgecart 设计里最容易被忽略、也最容易踩坑的部分。

| 限制 | 值 | 说明 |
|---|---|---|
| 每个 Worker 请求的 distinct Dynamic Worker in-flight | **4** | 同一个 Dynamic Worker 的多个并发请求只算 1 个 |
| 每个 Durable Object 的 distinct Dynamic Worker in-flight | **10** | DO 的所有并发请求共享一个 I/O context |
| 每个请求的 Worker invocation 总数 | **32** | service binding 调用也计入；超过抛异常 |
| 每个 Dynamic Worker invocation 的自定义限制 | `cpuMs` / `subRequests` | 可在 `WorkerCode.limits` 或 `getEntrypoint(name, { limits })` 设置；取两者较低值 |
| isolate 内存 | 128 MB | 平台上限，不按插件细分 |
| 默认 CPU | 30 s（Paid） | 可配置到 5 分钟；但插件应设更低 |
| 启动 CPU | 计费 | Dynamic Worker 的 startup time 也算 CPU |

对 edgecart 的直接含义：

1. **不要在 storefront 一个请求里并行调用超过 4 个不同插件。** 如果 6 个插件都挂了 `cart:calculate`，`Promise.all` 会直接撞上限。要么串行，要么通过 Durable Object（10）编排，要么限制同步插件数量。
2. **一个插件单次调用最多约 30 次 bridge 调用。** 如果定价 hook 需要读 50 个 SKU，不要逐个 `getProduct`；要让宿主在事件 payload 里带快照，或者提供批量 API。
3. **顺序执行是确定性定价的前提。** 折扣、运费、税费必须按固定顺序计算；并行 fan-out 不仅撞限制，还会让结果依赖调度。
4. **Durable Object 编排适合异步 / 批量场景**，不适合每个 storefront 请求都绕一层 DO。

### 2.6 存储与状态

Dynamic Worker 本身没有持久化存储。可选方案：

| 方案 | 做法 | 适用 |
|---|---|---|
| 宿主能力 RPC | loader Worker 里查 D1 / D1 / KV，插件通过 bridge 调用 | 默认方案；数据归平台，权限、审计、租户隔离都在宿主 |
| Durable Object Facets | 一个 supervisor DO 用 `ctx.facets.get(name, cb)` 加载动态 DO 类；每个 facet 有独立 SQLite | 需要强一致、按插件/租户隔离的持久状态；每个 DO 最多 10 个 dynamic worker in-flight |
| 静态资产 | 通过 binding 从 KV / R2 读，`@cloudflare/worker-bundler` 的 `handleAssetRequest` 提供文件 | 插件前端 bundle、图标、模板 |
| Dynamic Workflows | `@cloudflare/dynamic-workflows`，动态代码里跑 durable steps | 长任务、定时、人工审批、跨天流程 |

DO Facets 的模型：

```ts
export class AppRunner extends DurableObject {
  async fetch(request: Request) {
    const facet = this.ctx.facets.get("app", async () => {
      const worker = this.#loadDynamicWorker();
      const appClass = worker.getDurableObjectClass("App");
      return { class: appClass };
    });

    return await facet.fetch(request);
  }
}
```

facet 有自己的 SQLite，和 supervisor 的数据库隔离；`abort()` 会关闭 facet、使现有 stub 失效但保留存储，随后 `get()` 用新 class 重新启动（例如升级代码）；`delete()` 永久删除数据。一个 DO 可以有多个不同名字的 facet。

对 edgecart 的启示：

- 插件「自己的数据」优先放宿主管理的 D1 表（`plugin_kv` / `plugin_documents`），由 bridge 做租户前缀和权限检查。
- 需要强一致计数、限流、按 store 隔离状态的商家自定义逻辑，可以用 DO facet，一个 store 一个 supervisor DO，每个插件 / 函数一个 facet。
- 不要把 D1 / D1 连接直接交给插件；连接池、SQL 注入、跨租户查询都不是沙箱能替你解决的问题。

### 2.7 可观测性

Dynamic Worker 的 `console.log()` 默认丢弃。要保留日志：

1. loader Worker 开 `observability`。
2. 定义一个 Tail Worker（`WorkerEntrypoint` + `tail()`）。
3. 创建 Dynamic Worker 时把 Tail Worker 放进 `tails`，用 `ctx.exports.X({ props: { workerId } })` 传入标识。

```ts
export class DynamicWorkerTail extends WorkerEntrypoint {
  async tail(events) {
    for (const event of events) {
      for (const log of event.logs) {
        console.log({
          source: "dynamic-worker-tail",
          workerId: this.ctx.props.workerId,
          level: log.level,
          message: log.message,
        });
      }
    }
  }
}
```

Tail Worker 在响应之后异步执行，不增加请求延迟。实时调试可以把日志写进一个 Durable Object，由 fetch handler 读出来。

### 2.8 计费

Dynamic Workers 当前只在 Workers Paid 计划提供。计费维度：

| 维度 | 包含 | 超出 |
|---|---|---|
| distinct Dynamic Worker（按天计费） | 1,000 unique / 月 | +$0.002 / Dynamic Worker / 天 |
| 请求 | 10,000,000 / 月 | +$0.30 / 百万 |
| CPU time | 30,000,000 CPU ms / 月 | +$0.02 / 百万 CPU ms |

> 按 Cloudflare 文档，Dynamic Workers 的「按天创建的 distinct 数量」从 2026-05-26 起计费；实际账单以 Cloudflare 为准。

注意：

- 一个 Dynamic Worker 由 **Worker ID + code** 唯一标识；ID 或 code 变了就算新的。
- 同一 code、同一 ID 多次调用 = 1 个；同一 code、不同 ID = 每个 ID 1 个；同一 ID、不同 code 版本 = 每个版本 1 个；没有 ID 或 `load()` = 每次调用 1 个。
- 请求和 CPU 计入现有 Workers 账单，不单独出账。
- 启动 CPU 也计费；bundle 越大、依赖越多，冷启动成本越高。

对多租户 edgecart 的粗略估算（仅用于量级判断，实际以账单为准）：

| 场景 | distinct DW / 天 | 月成本（distinct DW 部分） |
|---|---|---|
| 共享 ID：20 个插件版本 × 1 个 ID | 20 | 包含在 1,000 内，约 $0 |
| 每 store 独立：500 stores × 6 插件 | 3,000 | (3,000 × 30 - 1,000) × $0.002 ≈ $178/月 |
| 每 store 独立：10,000 stores × 6 插件 | 60,000 | (60,000 × 30 - 1,000) × $0.002 ≈ $3,598/月 |

所以：**低风险第三方审核插件用共享 ID（按 plugin version + code hash）；高风险第三方插件和商家自定义代码用 per-store ID**，是成本和隔离的平衡点。

### 2.9 替代方案对比

| 方案 | 隔离 | 安装即用 | 热路径延迟 | 适用 |
|---|---|---|---|---|
| Native / in-process | 无（信任） | 否，随平台发版 | 最低 | 内部插件、支付、定价核心 |
| Service binding 固定 Worker | 强 | 否，每个插件部署一次 | 低 | 第一方插件、独立服务 |
| **Dynamic Workers** | 强（isolate + capability） | **是** | 中（冷启动 + bridge） | 第三方插件、商家函数 |
| Workers for Platforms | 强（每客户 Worker） | 是（通过 API 部署） | 中 | 客户需要完整应用、自定义域名、独立 limits |
| Containers / Sandbox SDK | 最强 | 是 | 高 | 重计算、长任务、需要任意运行时 |

**结论**：插件机制用 Dynamic Workers；支付、税费、核心定价等热路径用 native；如果未来要允许商家部署完整 storefront 应用 / 自定义域名，再评估 Workers for Platforms。

---

## 3. 从 EmDash 到 edgecart：差异与启示

### 3.1 edgecart 现状

从仓库看：

- pnpm monorepo，workspace 包含 `apps/**`、`packages/**`。
- `edgecart-admin`：Next.js 15 + OpenNext Cloudflare，Hono API 挂在 `/api/[[...route]]`，Better Auth + Drizzle + D1，有 rate limit、store 选择器、后台布局。
- `edgecart-store`：Hono Worker，目前只有 hello world；wrangler `compatibility_date` 是 `2025-10-22`。
- `edgecart-admin` 的 wrangler `compatibility_date` 是 `2025-03-01`，用了 `nodejs_compat`、`global_fetch_strictly_public`、D1、ratelimits。
- 领域模型目前只有 `Store`（id/name/domain/status/settings），还没有商品、购物车、订单。
- 没有现成的插件代码。

这意味着 edgecart 的插件系统是**从零设计**，正好可以在领域模型还没固化时把扩展点设计进去，而不是事后打补丁。

### 3.2 关键差异

| 维度 | EmDash | edgecart | 设计含义 |
|---|---|---|---|
| 租户 | 单站点 | 多 store | 每个 store 独立安装、独立授权、独立配置、独立存储命名空间 |
| 领域 | 内容 | 电商 | Hook 要覆盖 catalog / cart / checkout / order / payment / shipping / discount / inventory / customer |
| 数据层 | D1 | D1 | bridge 必须走宿主服务，不能把 DB binding 交给沙箱；EmDash 的 D1 桥不可用 |
| 后台 | Astro + React | Next.js + React | Block Kit 渲染器可以直接用 React 实现；native 插件可复用现有 shadcn 组件 |
| 前台 | Astro 主题 | Hono storefront | 需要自定义 slot / block / iframe 模型，不能依赖 page fragment |
| 金额 | 无 | 有 | 插件只能返回「调整建议」，宿主做最终金额校验和落账；不能直接改总额 |
| 一致性 | 内容最终一致 | 订单 / 库存强一致 | 同步 hook 要确定性、幂等、可重放；异步事件用队列 / Workflow |
| 规模 | 单站点 QPS 有限 | 多 store、可能高 QPS | 4 并发 DW / 请求、32 invocation、成本模型都要纳入设计 |

### 3.3 借鉴 / 调整 / 避免

| 类别 | 内容 |
|---|---|
| **直接借鉴** | manifest 信任契约；capability-gated ctx；sandboxed / native 两档；sandbox runner 抽象；Block Kit 声明式后台；plugin-owned storage + indexes + 条件写；安装 consent / 权限 diff / 不可变 release；插件测试 host；CLI 发布流程 |
| **必须调整** | 单站点 → 多租户（storeId 贯穿 token / props / storage / 计费）；D1 桥 → D1 能力服务；hook 顺序 → 平台定义的确定性顺序；50ms/30 subrequests 默认 → 按 hook 分档；Block Kit → 同时服务 admin 和 storefront slot；registry → 先做私有注册表，后做公开市场 |
| **不要照搬** | 沙箱插件静默丢弃未声明 capability 的 hook（应安装期报错）；sandbox hook 按加载顺序（定价不可接受）；native `page:fragments` 给第三方（XSS / 供应链风险）；每个 store 一套独立 DW ID（成本爆炸）；`load()` 放热路径（每次新建、每次计费） |

### 3.4 对 edgecart 的五条硬结论

1. **不要把插件运行时嵌进 Next.js / OpenNext 主应用。** 独立 `edgecart-plugins` Worker 更干净：共享 LOADER、bridge、egress、配额、审计；admin 和 store 通过 service binding 调它；OpenNext 不需要改入口导出 `PluginBridge`（虽然技术上可行）。
2. **不要把数据库连接或通用 SQL 暴露给插件。** 只暴露领域能力：catalog、cart、checkout、orders、customers、discounts、shipping、inventory、storage、email、http。
3. **不要用「注入 HTML/JS」做 storefront 第三方 UI。** 用「声明式 block + 沙箱 iframe」两档；前者覆盖表单/展示，后者覆盖聊天/复杂交互；native 才允许直接 React / HTML。
4. **不要把同步 hook 做成无限制 fan-out。** 每个 hook 限制插件数量（建议 ≤ 2–3 个同步插件），串行执行，总预算固定；其余走异步事件。
5. **不要忽略成本和 isolate 复用。** 低风险第三方插件共享版本化 ID；高风险第三方插件和商家代码按 store 隔离；热路径用 `get()`，不要 `load()`；bundle 控制在 200KB 级。

---

## 4. edgecart 插件架构方案

### 4.1 目标与非目标

**目标**：

- 平台内部插件：可独立开发、灰度、回滚，但仍享受统一的生命周期 / 权限 / 观测。
- 第三方开发者插件：运行时安装，不随平台发版；能力受限、可审计、可下架。
- 商家 / 租户自定义逻辑：每个 store 可以配置规则或上传受限函数，不能影响其他 store。
- Admin UI 扩展：设置页、订单详情面板、商品编辑面板、Dashboard 卡片。
- Storefront UI 扩展：商品页 / 购物车 / 结算 / 页头页脚等插槽，支持表单、聊天对话框等交互。
- 多租户隔离、金额安全、性能预算、成本可控、开发者体验可用。

**非目标（至少第一版）**：

- 允许插件部署完整应用 / 自定义域名（那是 Workers for Platforms 的领域）。
- 允许第三方接触原始支付卡数据（PCI 范围不收）。
- 允许第三方任意注入 storefront JS / 修改宿主 DOM。
- 替换 storefront 主题系统；插件只能填充主题预留的 slot。
- 让插件直接持有数据库连接 / 执行任意 SQL。

### 4.2 分层模型

| 层级 | 形态 | 信任级别 | 运行位置 | UI 能力 | 典型用途 |
|---|---|---|---|---|---|
| **L0 Native** | 仓库内 `packages/plugin-*`，随平台构建 | 完全信任 | admin / store 进程内 | 任意 React / HTML | 支付、税费、核心定价、内部运营工具 |
| **L1 Sandboxed** | 第三方 bundle，registry 安装 | 不可信 | `edgecart-plugins` 内的 Dynamic Worker | 声明式 Block + 可选 iframe | 营销、会员、评价、物流、Analytics |
| **L2 Merchant Functions** | 商家在后台写的 JS 函数 / 规则 | 不可信 | 按 store 隔离的 Dynamic Worker / DO facet | 无（纯服务端） | 自定义折扣、运费、订单校验、打标 |
| **L3 UI Extensions** | 声明式 blocks / iframe widget / native component | 取决于来源 | Admin React / Storefront renderer / iframe origin | 表单、表格、聊天、Dashboard | 设置页、订单面板、商品页 widget、聊天 |

L0 和 L1 的区别不是「代码放哪」，而是**信任边界**：L0 可以拿 DB、可以进热路径、可以渲染任意 React；L1 只能通过 bridge、只能声明式 UI、只能跑在限额内。L2 是 L1 的「按 store 隔离 + 更严格限制」变体。L3 是 UI 维度的分层，不改变服务端信任级别。

**L0 内部插件的两种形态**：

- **编译期内置**：放在 `packages/plugin-*`，导出 `definePlugin`，在 admin / store 构建期注册；可以直接 import `packages/core` 的仓储层，不需要 bridge。仍然使用同一套 hook 名称、manifest（capabilities 作为文档 / 审计）和测试 host，方便未来迁移到 L1。
- **平台发布但走沙箱**：由平台团队开发，但按第三方插件的方式打包、签名、安装、consent。适合需要独立灰度 / 回滚、或要验证沙箱链路的内部插件。它享受和第三方一样的隔离，但 publisher 是平台自己，审核可以自动化。

建议：支付、税费、核心定价用编译期内置；营销、报表、实验性功能可以走「平台发布 + 沙箱」，用真实插件链路 dogfood。

### 4.3 总体架构

```mermaid
flowchart TB
  subgraph Clients
    SF[edgecart-store<br/>Storefront Hono Worker]
    AD[edgecart-admin<br/>Next.js / OpenNext]
  end

  subgraph Kernel[edgecart-plugins Kernel Worker]
    API[Plugin RPC API]
    REG[Registry / Installation Resolver]
    HOOK[Hook Dispatcher]
    SLOT[Slot Renderer]
    BRIDGE[PluginBridge<br/>Capability Gateway]
    EGRESS[Egress Gateway]
    QUOTA[Quota / Circuit Breaker]
    AUDIT[Audit / Metering]
  end

  subgraph Runtime[Dynamic Worker Runtime]
    P1[Plugin A]
    P2[Plugin B]
    P3[Merchant Function]
  end

  subgraph Data
    PG[(D1)]
    R2[(R2<br/>bundles & assets)]
    KV[(KV<br/>config cache)]
    DO[(Durable Objects<br/>state / facets)]
    Q[Queues / Workflows]
  end

  SF -->|service binding| API
  AD -->|service binding| API
  API --> REG
  API --> HOOK
  API --> SLOT
  HOOK --> BRIDGE
  SLOT --> BRIDGE
  BRIDGE --> P1
  BRIDGE --> P2
  BRIDGE --> P3
  P1 -->|RPC capability| BRIDGE
  P2 -->|RPC capability| BRIDGE
  P3 -->|RPC capability| BRIDGE
  BRIDGE --> PG
  BRIDGE --> KV
  BRIDGE --> DO
  BRIDGE --> EGRESS
  EGRESS --> Internet
  REG --> PG
  REG --> R2
  HOOK --> Q
  API --> AUDIT
  AUDIT --> PG
```

一次 storefront 请求的插件路径：

1. `edgecart-store` 处理请求，构建 `StorefrontContext`（storeId、locale、currency、customer segment、cart id、product id 等）。
2. 需要插件时，通过 service binding 调 `edgecart-plugins` 的 `invokeHook` / `renderSlots`。
3. Kernel 从配置缓存 / D1 解析该 store 的安装列表、版本、授权能力。
4. Kernel 用 `LOADER.get(pluginId@version:codeHash, ...)` 拿到 Dynamic Worker，注入 capability stubs；`globalOutbound` 固定为 `null`，需要出网时统一走 `HOST.httpFetch`。
5. Plugin 执行，通过 bridge 回调宿主能力；bridge 做租户作用域、权限、配额、审计。
6. Kernel 返回结构化结果；storefront 渲染 block / iframe / 省略。
7. 异步副作用（订单创建、邮件、webhook）走 Queues / Workflows。

### 4.4 为什么是独立 Kernel Worker

**推荐独立 Worker，而不是把 LOADER 放进 admin 或 store：**

- **共享**：admin 和 storefront 都需要执行插件（admin 页面、storefront hook），一个 kernel 避免两套 LOADER / bridge / 配额 / 日志。
- **隔离**：插件运行时与 Next.js / OpenNext 的构建、冷启动、依赖树解耦；插件内核可以独立灰度、回滚、扩容。
- **安全边界**：kernel 是唯一持有 `LOADER`、R2 bundle、egress gateway、审计写入的地方；admin / store 只通过私有 service binding 调它。
- **避免 OpenNext 入口改造**：OpenNext 生成的 `.open-next/worker.js` 只导出 fetch handler；要导出 `PluginBridge` 和 DO 类，需要用 custom worker re-export（官方支持，但会增加构建复杂度）。独立 kernel 不需要改 OpenNext。
- **可替换 runner**：未来如果 Dynamic Workers 不满足需求，可以在 kernel 内换 workerd / Workers for Platforms / Containers，admin / store 不受影响。

**代价**：

- 多一跳 service binding（零成本、低延迟，但计入 32 invocation 预算）。
- Kernel 需要访问 D1或调用 admin / store 的内部 RPC；领域服务要抽到 `packages/core` 或由 kernel 代理。
- 部署顺序：先部署 kernel，再部署依赖它的 admin / store（service binding 目标必须先存在）。

**如果坚持嵌入 admin**：需要 custom worker：

```ts
// apps/edgecart-admin/worker.ts
import { default as handler } from "./.open-next/worker.js";
import { PluginBridge } from "@edgecart/plugin-kernel/admin-bridge";

export { PluginBridge };

export default {
  fetch: handler.fetch,
  // 其他 handler 按需
} satisfies ExportedHandler<CloudflareEnv>;
```

并把 `wrangler.jsonc` 的 `main` 指向这个文件，加 `worker_loaders` binding，并把 `compatibility_date` 提到 `2025-11-17` 之后（或加 `enable_ctx_exports` flag），因为 `ctx.exports` 需要它。`edgecart-store` 同理。即便如此，仍然建议独立 kernel，理由同上。

调用方在各自的 `wrangler.jsonc` 里声明 service binding：

```jsonc
{
  "services": [
    { "binding": "PLUGIN_KERNEL", "service": "edgecart-plugins" }
  ]
}
```

部署顺序必须是先 `edgecart-plugins`，再 `edgecart-admin` / `edgecart-store`。

**Kernel 的领域数据从哪来？** 两种做法：

- **MVP**：kernel 直接用 D1 + 共享的 `packages/core` 仓储层查 D1。admin / store / kernel 复用同一套 Drizzle schema 和领域服务，避免三套逻辑。
- **长期**：kernel 通过 service binding 调一个内部 `CommerceService`（可以由 `edgecart-admin` 或独立的 `edgecart-core` 暴露 `WorkerEntrypoint`），由它统一做权限、事务、业务规则。Kernel 只负责插件生命周期 / 能力网关 / 配额。代价是多一跳，且计入 32 次 invocation 预算。

不建议 kernel 自己复制一套订单 / 购物车业务逻辑；插件 bridge 的方法应该是领域服务的薄封装。

### 4.5 Manifest 设计

建议格式 `edgecart-plugin.json`（JSON，不用 JSONC，便于签名和校验），字段分五组：

```jsonc
{
  "$schema": "https://edgecart.dev/schemas/plugin.v1.json",
  "schemaVersion": 1,

  "id": "acme.loyalty",
  "name": "Acme Loyalty",
  "version": "1.2.0",
  "description": "Loyalty points and member pricing.",
  "license": "MIT",

  "publisher": {
    "id": "acme",
    "name": "Acme Inc.",
    "url": "https://acme.example",
    "security": "security@acme.example"
  },

  "engines": {
    "edgecart": ">=1.0.0 <2.0.0"
  },

  "runtime": "sandboxed",

  "capabilities": [
    "catalog:read",
    "cart:read",
    "cart:write",
    "customers:read",
    "discounts:propose",
    "storage",
    "network:request"
  ],
  "allowedHosts": ["api.acme.example"],

  "storage": {
    "members": {
      "indexes": ["customerId"],
      "uniqueIndexes": ["customerId"]
    },
    "ledger": {
      "indexes": [["customerId", "createdAt"]]
    }
  },

  "admin": {
    "pages": [
      { "path": "/loyalty", "label": "Loyalty", "icon": "gift", "group": "Marketing" }
    ],
    "orderPanels": [
      { "id": "points", "title": "Loyalty points", "route": "admin/order-panel" }
    ],
    "settingsSchema": {
      "apiKey": { "type": "secret", "label": "API key" },
      "pointsPerCurrencyUnit": { "type": "number", "label": "Points per unit", "default": 1 }
    }
  },

  "storefront": {
    "slots": [
      {
        "slot": "product.detail.after_price",
        "mode": "block",
        "route": "storefront/product"
      },
      {
        "slot": "site.floating",
        "mode": "iframe",
        "entry": "chat.html",
        "route": "storefront/chat-token"
      }
    ]
  },

  "hooks": [
    "cart:calculate",
    "order:created",
    "plugin:install"
  ],

  "routes": {
    "admin/order-panel": { "permission": "orders:read" },
    "storefront/product": { "public": true },
    "storefront/chat-token": { "public": true }
  },

  "limits": {
    "cpuMs": 50,
    "subRequests": 20,
    "wallMs": 3000
  },

  "assets": {
    "entry": "chat.html",
    "basePath": "assets/"
  }
}
```

字段说明（与 EmDash 的对应关系）：

| edgecart 字段 | 作用 | 对应 EmDash |
|---|---|---|
| `id` | 全局唯一，建议 `publisher.slug` | `slug` + `publisher` |
| `runtime` | `native` / `sandboxed` / `merchant` | sandboxed / native |
| `capabilities` | 能力列表 | `capabilities` |
| `allowedHosts` | 出网白名单 | `allowedHosts` |
| `storage` | 插件私有 collection + indexes | `storage` |
| `admin` | 后台页面 / 面板 / 设置 schema | `admin` |
| `storefront.slots` | 前台插槽声明 | EmDash 没有（新增） |
| `hooks` | 订阅的 hook | 运行时发现 + manifest 声明 |
| `routes` | 路由权限 / public | routes options |
| `limits` | 插件级预算 | runner limits |
| `assets` | 前端 bundle / iframe 入口 | bundle assets |

**信任契约 hash**：

```
trustHash = sha256(canonicalJson({
  capabilities,
  allowedHosts,
  storage,
  routes: publicRoutes,
  storefront: slots + iframe entries,
  admin: pages + panels
}))
```

安装记录里存 `trustHash`。升级时如果 `trustHash` 变了，必须重新 consent；只改描述、图标、README 不需要。

**Bundle 格式**：

```
plugin.tar.gz
├── manifest.json          # 构建生成，包含 id/version/capabilities/hooks/routes
├── backend.js             # 单文件 ESM，已 bundle，无 Node 内置依赖
├── assets/                # 可选：iframe / 静态资源，发布到 R2
├── README.md
├── icon.png
└── screenshots/
```

建议上限（比 EmDash 稍宽，但保持克制）：

- 解压后总大小 ≤ 512 KB（EmDash 256 KB；电商插件可能需要更多逻辑，但不要放大型依赖）。
- 单文件 ≤ 256 KB。
- ≤ 50 个文件。
- 禁止 Node 内置模块；禁止 `eval` / `new Function`（静态扫描 + 运行时 CSP 双重）。
- 发布期用 `@cloudflare/worker-bundler` 的 `createWorker()` 打包 TypeScript / npm 依赖，运行时不再 bundle。

### 4.6 Capability 模型

建议的能力命名空间（按资源:动作，必要时加子域）：

| 能力 | 作用域 | 说明 |
|---|---|---|
| `catalog:read` | store | 商品、变体、collection、库存数量（只读） |
| `catalog:write` | store | 创建 / 更新商品（后台插件） |
| `cart:read` | current cart | **只读当前购物车**，不能列出其他购物车 |
| `cart:write` | current cart | 加行、改数量、写 line properties、备注 |
| `checkout:read` | current checkout | 当前结算会话 |
| `checkout:validate` | current checkout | policy hook，只能拒绝，不能改金额 |
| `orders:read` | store / current order | 后台插件读全店；storefront 插件只读当前订单 |
| `orders:write` | store | 改标签、metafield、触发履约 |
| `customers:read` | current customer | 默认脱敏（邮箱 / 电话）；列出客户需要额外能力 |
| `customers:pii` | store | 读取完整 PII；高风险，单独 consent |
| `discounts:propose` | current cart | 返回折扣建议，宿主校验并落账 |
| `shipping:rates:propose` | current cart | 返回运费报价 |
| `payments:read` | current order | 支付状态，不含卡数据 |
| `payments:charge` | store | 宿主代调用支付网关；需要最高审核级别 |
| `inventory:read` | store | 库存查询 |
| `inventory:write` | store | 预留 / 释放 / 调整 |
| `email:send` | store | 通过宿主邮件服务发送 |
| `network:request` | store | 只能访问 `allowedHosts` |
| `network:request:unrestricted` | store | 任意公网；只允许商家配置的 URL，需强审核 |
| `storage` | install | 插件私有 collection / KV |
| `settings` | install | 插件配置（secret 加密） |
| `secrets:read` | install | 读取插件自己的 secret 明文；默认不授予，单独 consent + 审计 |
| `admin:ui` | store | 后台页面 / 面板 |
| `storefront:ui` | store | 前台插槽 |
| `hooks.policy:register` | store | 注册 veto 型 policy hook |
| `webhooks:receive` | store | 接收外部 webhook（public route） |
| `jobs:schedule` | store | 定时任务 |

规则：

1. **能力只从宿主上下文取 storeId，绝不从插件参数取。** 插件传入的 `storeId` 一律忽略或拒绝。
2. **当前上下文能力（cart/checkout/customer）绑定到本次 invocation 的 token**，插件不能枚举。
3. **PII 与普通读分开**；默认返回脱敏字段。
4. **写能力与 policy 能力分开**；`checkout:validate` 不能改金额，只能拒绝。
5. **出网能力单独 consent**；`network:request` 的 host 白名单是信任契约的一部分。
6. **能力扩大要重新 consent**；安装记录存 `grantedCapabilities`，升级时对比。
7. **未声明能力对应的 hook 在安装 / 校验期直接拒绝**，不要像 EmDash 那样静默丢弃。
8. **`secrets:read` 默认不授予**；优先用 egress gateway 注入凭据，确实需要插件自己签名时才单独 consent，并对每次读取写审计。

### 4.7 Hook 设计

#### 4.7.1 Hook 分类

| 类型 | 语义 | 执行时机 | 失败策略 | 示例 |
|---|---|---|---|---|
| **filter** | 读 payload，返回修改后的值 | 同步，请求内 | 可配置 fail-open / fail-closed | `cart:beforeAddLine`、`product:beforeRender` |
| **policy** | 只允许 / 拒绝，不改数据 | 同步，请求内 | **fail-closed** | `checkout:validate`、`discount:validate` |
| **provider** | 返回一组候选（运费、支付方式） | 同步，请求内 | fail-closed 或降级 | `shipping:rates`、`payment:methods` |
| **action** | 副作用，不参与响应 | 异步，Queues / Workflows | at-least-once + 幂等 | `order:created`、`customer:created` |
| **cron** | 定时任务 | 定时 | 重试 + 死信 | `cron:daily` |
| **ui** | 返回 block / iframe 描述 | 渲染时 | 省略该插件 | `storefront:slot`、`admin:page` |

#### 4.7.2 电商 Hook 目录（建议）

| Hook | 类型 | 预算 | 说明 |
|---|---|---|---|
| `product:beforeRender` | filter | 20ms | 修改商品展示数据（价格展示、标签） |
| `cart:beforeAddLine` | filter | 20ms | 校验 / 修改待加行（限购、赠品） |
| `cart:beforeUpdateLine` | filter | 20ms | 校验 / 修改行 |
| `cart:calculate` | filter | 50ms | 返回折扣 / 价格调整建议（宿主最终校验） |
| `discount:validate` | policy | 20ms | 拒绝不合规折扣码 |
| `shipping:rates` | provider | 100ms | 返回运费报价 |
| `checkout:validate` | policy | 50ms | 结算前校验（地址、年龄、最小金额） |
| `checkout:beforeComplete` | policy | 50ms | 下单前最后一道校验 |
| `order:beforeCreate` | filter | 50ms | 修改待创建订单（标签、备注） |
| `order:created` | action | async | 订单创建后副作用 |
| `order:paid` | action | async | 支付成功 |
| `order:fulfilled` | action | async | 履约 |
| `order:cancelled` | action | async | 取消 |
| `refund:created` | action | async | 退款 |
| `customer:created` | action | async | 新客户 |
| `inventory:low` | action | async | 库存预警 |
| `cart:abandoned` | action | async | 弃购 |
| `cron:daily` / `cron:hourly` | cron | 长任务 | 定时任务 |
| `admin:page` | ui | 256KB | 后台页面 |
| `admin:order-panel` | ui | 64KB | 订单详情面板 |
| `storefront:slot` | ui | 64KB | 前台插槽 |
| `plugin:install/activate/deactivate/uninstall/upgrade` | lifecycle | 30s | 生命周期 |

#### 4.7.3 执行语义

**顺序**：

- 平台定义每个 hook 的固定阶段（phase），例如 `cart:calculate` 分 `discount`、`shipping`、`tax` 三个阶段。
- 同一阶段内按 manifest `priority`（数字小优先）+ 安装时间 + plugin id 排序；**不依赖加载顺序**。
- 每个阶段最多 N 个同步插件（建议 2–3）；超出按 priority 截断，并记录告警。
- 后一个插件看到前一个插件的输出；policy hook 不修改数据。

**payload**：

- 事件 payload 带足够的数据快照，减少 bridge 往返（32 次限制）。
- 默认只带 ID + 必要字段；PII 字段按 capability 脱敏。
- 明确 `schemaVersion`；同一 major 内只加字段，不删不改语义。

**返回**：

- filter：返回新值或 `void`；返回非法结构直接判失败。
- policy：`{ allow: true }` 或 `{ allow: false, reason }`；`reason` 纯文本，≤ 500 字符。
- provider：`{ options: [...] }`，宿主校验候选（币种、范围、去重）。
- action：无返回值；失败重试。
- ui：`{ blocks: [...] }` 或 `{ iframe: {...} }`，宿主校验 schema / URL / 大小。

**超时与失败**：

- 每个插件每个 hook 有独立超时（wall time）和 CPU 限制。
- 同步 hook 总预算（例如 150ms）用尽后，剩余插件跳过并记录；policy hook 在预算耗尽时按失败处理（fail-closed）。
- 连续失败触发 per-install circuit breaker：打开后 N 分钟内跳过该插件，后台告警；管理员可手动恢复。
- 所有失败都写审计日志，包含 invocationId、pluginId、hook、错误码、耗时。

**幂等**：

- action hook 的 event 带 `eventId`；插件应用 `ctx.storage` 的条件写或幂等表去重。
- 平台保证 at-least-once，不保证 exactly-once；文档要明确写。
- 金额相关 action（退款、扣款）必须有宿主侧幂等键。

**确定性**：

- 同步 hook 的 payload 带 `now`（ISO 时间）、`currency`、`roundingMode`，插件不能自己取当前时间 / 随机数。
- 禁止同步 hook 出网（`globalOutbound: null`）；需要外部数据就提前同步到宿主，或走异步。
- 同一输入 + 同一插件版本必须得到同一输出；平台可以回放测试。

#### 4.7.4 金额链路的安全设计

这是电商插件和 CMS 插件最大的不同。建议：

1. **插件不直接改总额。** `cart:calculate` 返回「调整建议」：

```ts
type Adjustment = {
  kind: "line_discount" | "order_discount" | "shipping_discount" | "surcharge";
  targetId?: string;          // line id，order 级可省略
  code?: string;              // 展示用
  amount: { currency: string; minorUnits: number };
  message?: string;           // 展示给买家
  metadata?: Record<string, string>;
};
```

2. **宿主做最终校验**：
   - 币种必须与 cart 一致。
   - 金额必须是非负整数（minor units）。
   - 折扣不能超过行小计 / 订单小计。
   - 不能改税费（税费由平台 / 税务插件在独立阶段计算）。
   - 多个插件的调整按阶段顺序叠加，宿主重新计算总额。
   - 任何非法调整 → 整个插件结果丢弃，按 fail-closed 处理（checkout 场景）。
3. **宿主落账**：订单里保存 `appliedAdjustments`（含 pluginId、version、amount、code），用于审计 / 退款 / 对账。
4. **不允许插件读支付凭据**；`payments:charge` 是宿主代调用，插件只传金额 / 令牌 / 幂等键。
5. **回放测试**：同一 cart + 插件版本 + 时间，必须得到同一组调整；平台提供 `simulate` 接口给商家后台预览。

### 4.8 运行时协议与 Bridge

#### 4.8.1 Invocation 协议

Kernel 暴露给 admin / store 的 RPC（示意）：

```ts
interface PluginKernel {
  invokeHook(input: {
    storeId: string;
    hook: string;
    payload: unknown;
    context: {
      requestId: string;
      actor?: { type: "admin" | "customer" | "system"; id?: string };
      locale?: string;
      currency?: string;
      now: string;
    };
  }): Promise<HookResult>;

  invokeRoute(input: {
    storeId: string;
    installId: string;
    route: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
    context: InvocationContext;
  }): Promise<RouteResult>;

  renderSlots(input: {
    storeId: string;
    slots: string[];
    context: StorefrontContext;
    budgetMs?: number;
  }): Promise<SlotContribution[]>;
}
```

Kernel 内部：

```ts
async function invokePlugin(
  env: Env,
  execCtx: ExecutionContext,
  install: Install,
  hook: HookName,
  payload: unknown,
  context: InvocationContext,
) {
  const id = `plugin:${install.pluginId}@${install.version}:${install.codeHash}`;

  const worker = env.LOADER.get(id, async () => {
    const bundle = await env.PLUGIN_BUNDLES.get(install.bundleKey);
    if (!bundle) throw new Error("BUNDLE_NOT_FOUND");

    return {
      compatibilityDate: "2026-01-01",
      mainModule: "backend.js",
      modules: { "backend.js": bundle },
      // 注意：env / tails 是 plugin-version 级，不是 install 级。
      // 不要在这里放 storeId / installId / capabilities；这些必须走每次调用的 token。
      env: {
        HOST: execCtx.exports.PluginHost({
          props: { pluginId: install.pluginId },
        }),
      },
      // 统一走 HOST.httpFetch(token, request)：这里始终断网。
      // 原因：load-time 的 globalOutbound 拿不到 per-invocation token，
      // 无法按 install 收紧 allowlist；raw fetch 也无法被 capability 检查。
      globalOutbound: null,
      // WorkerCode.limits 必须对同一个 ID 保持一致；用 manifest 级上限。
      // 单个 install 更低的限制在 getEntrypoint 时再收紧。
      limits: { cpuMs: install.manifestLimits.cpuMs, subRequests: install.manifestLimits.subRequests },
      tails: [execCtx.exports.PluginTail({ props: { pluginId: install.pluginId } })],
    };
  });

  const token = await signToken(env.TOKEN_SECRET, {
    v: 1,
    installId: install.id,
    storeId: install.storeId,
    pluginId: install.pluginId,
    capabilities: install.grantedCapabilities,
    requestId: context.requestId,
    // 按 hook 分档：同步 30s / 异步 action 5min / cron 15min
    exp: Date.now() + tokenTtlMs(hook),
  });

  const entrypoint = worker.getEntrypoint(undefined, {
    limits: { cpuMs: install.limits.cpuMs, subRequests: install.limits.subRequests },
  });

  return entrypoint.fetch(new Request("https://plugin/invoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hook, payload, context, token }),
  }));
}
```

**关于 worker ID**：

- 低风险第三方插件：`plugin:${pluginId}@${version}:${codeHash}`，同一版本的所有 store 共享。但要注意：**`WorkerCode.env`、`globalOutbound`、`tails` 都是 load 时固定的，属于 plugin-version 级，不是 install 级**。如果把这些 props 做成 `installId` / `storeId` / 每个 install 的 capabilities，同一个 ID 的 env 就不一致，无法跨 store 共享。
- 解决办法：**load 时的 `HOST` / `PluginTail` props 只放 plugin 级常量（如 `pluginId`）**；每次 invocation 在请求体里带一个**短期签名 token**，bridge 方法用 token 解析 storeId / installId / capabilities。`EgressGateway` 不在 load 时注入，而是由 `PluginHost.httpFetch` 在每次调用时通过 loopback binding 创建，props 带 `installId`。这样同一个 worker ID 可以服务所有 store，且插件无法伪造别的 store 的 token。`WorkerCode.limits` 也要用 manifest 级上限；单个 install 更低的限制在 `getEntrypoint(name, { limits })` 时再收紧（取两者较低值），不影响 worker ID。
- 或者：每个 store 一个 ID `plugin:${pluginId}@${version}:${codeHash}:${storeId}`，env props 固定为该 store；隔离更强，成本更高。建议只对 L2 商家代码这么做。

**隔离级别选择**：

| 插件类型 | Worker ID 策略 | 理由 |
|---|---|---|
| 第一方 / 内部插件 | 共享 version ID（或 native） | 可信，不需要强隔离 |
| 第三方低风险（展示、营销、Analytics） | 共享 `pluginId@version:codeHash` | 无 PII、无订单写；成本最低 |
| 第三方高风险（PII、订单写、支付、库存写） | per-store `...:storeId` | 防止 isolate 模块级状态跨店残留；成本更高 |
| 商家 JS 函数 | per-store ID 或 DO facet | 代码质量不可控，必须强隔离 |
| 一次性任务 / 预览 | `load()` | 不缓存，不复用 |

共享 ID 的前提是：**插件代码不保存任何 store 级数据到模块作用域**。这一点无法完全靠运行时强制，只能靠代码审核 + 静态扫描 + 隔离测试；高风险插件不要共享。

**签名 token（推荐）**：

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
  exp: number; // 按 hook 分档：同步 30s / 异步 5min / cron 15min
};

const token = await signHmac(env.TOKEN_SECRET, {
  v: 1,
  installId,
  storeId,
  pluginId,
  capabilities,
  requestId,
  exp: Date.now() + ttlMs,
});
```

插件每次调用 bridge 方法都带 token；bridge 校验签名、过期、install / store / capability 匹配。token 只对本次 invocation 有效，插件无法跨 store 重用。即使插件把 token 发到自己的服务器，也只能在有效期内、以自己的权限调用，且宿主可以按 requestId 审计 / 撤销。

TTL 按 hook 类型分档：同步 hook 30 秒，异步 action 5 分钟，cron / 长任务 15 分钟；到期后 bridge 拒绝，长任务应重新申请 token 或改用 Workflow。

#### 4.8.2 Bridge 设计

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export class PluginHost extends WorkerEntrypoint<Env, HostProps> {
  // 用 # 而不是 TypeScript private：RPC 暴露的是运行时方法，
  // private 只是编译期修饰，插件仍可能调用到。
  async #authorize(token: string, capability: string) {
    const claims = await verifyHmac(this.env.TOKEN_SECRET, token);
    if (claims.exp < Date.now()) throw new Error("TOKEN_EXPIRED");
    if (claims.pluginId !== this.ctx.props.pluginId) throw new Error("PLUGIN_MISMATCH");
    if (!claims.capabilities.includes(capability)) throw new Error("CAPABILITY_DENIED");

    // 校验安装仍然有效，并确认 token 里的 store 与安装一致。
    // 注意：这里用的是 token 里的 installId，不是 load 时 props 里的 installId。
    const install = await this.env.INSTALLS.getActive(claims.installId);
    if (!install || install.storeId !== claims.storeId) throw new Error("INSTALL_INACTIVE");

    return claims;
  }

  async catalogGetProduct(token: string, id: string) {
    const claims = await this.#authorize(token, "catalog:read");
    return this.env.COMMERCE.getProduct(claims.storeId, id);
  }

  async cartAddLine(token: string, input: AddLineInput) {
    const claims = await this.#authorize(token, "cart:write");
    if (!claims.subject?.cartId) throw new Error("NO_CART_CONTEXT");
    return this.env.COMMERCE.addLine(claims.storeId, claims.subject.cartId, input);
  }

  async storageGet(token: string, collection: string, id: string) {
    const claims = await this.#authorize(token, "storage");
    return this.env.PLUGIN_STORAGE.get(claims.installId, collection, id);
  }

  async httpFetch(token: string, request: HttpRequest) {
    const claims = await this.#authorize(token, "network:request");
    // EgressGateway 是内部服务，不是 globalOutbound；用 loopback binding 调用
    const egress = this.ctx.exports.EgressGateway({
      props: { installId: claims.installId },
    });
    return egress.fetch(request);
  }
}
```

注意：

- `HOST` 是一个窄接口，不是通用 RPC。每个方法都要 `#authorize`。
- 方法名可以分组（`catalog.getProduct`），但 Workers RPC 的方法名是扁平的；可以在 SDK 里包一层 `ctx.catalog.getProduct()`，内部调用 `HOST.catalogGetProduct(token, id)`。
- `storageGet` / `storagePut` 还要校验 collection 是否在 install 的 manifest `storage` 声明里；不能只校验 `storage` capability。
- `httpFetch` 要委托给 EgressGateway，按 install 的有效 allowlist 校验 URL；不要只校验 `network:request` capability。
- `this.env.COMMERCE` 是 kernel 内部的领域服务（可以直接用 D1 / D1，或 service binding 到 `edgecart-admin` / `edgecart-store` 的内部 RPC）。
- 所有方法返回 JSON 可序列化的 DTO；不要泄露内部字段（DB id、软删除标记、内部备注）。
- 每个方法都记录审计：谁、哪个插件、哪个 store、哪个能力、耗时、结果。

#### 4.8.3 为什么不用「直接把 D1 连接给插件」

- 连接池 / D1 绑定是 Worker 级资源，不能安全地按插件隔离。
- 插件可以执行任意 SQL，绕过租户作用域、权限、审计。
- SQL 注入、慢查询、锁表会拖垮整个平台。
- 无法在不改插件的情况下调整 schema / 加索引 / 做迁移。
- 出问题时无法按插件限流 / 熔断。

EmDash 的 D1 桥之所以可行，是因为 D1 是单站点、schema 由 EmDash 控制、插件通过 `ctx.storage` 而不是裸 SQL。edgecart 也应该只暴露领域能力 + 插件私有存储 API。

### 4.9 数据与状态

#### 4.9.1 控制面表（D1）

```sql
-- 插件包（publisher + slug）
create table plugin_packages (
  id            text primary key,
  publisher_id  text not null,
  slug          text not null,
  name          text not null,
  description   text,
  created_at    timestamptz not null default now(),
  unique (publisher_id, slug)
);

-- 不可变 release
create table plugin_releases (
  id              text primary key,
  package_id      text not null references plugin_packages(id),
  version         text not null,
  manifest        jsonb not null,
  trust_hash      text not null,
  bundle_key      text not null,      -- R2
  bundle_hash     text not null,
  signature       text,
  published_at    timestamptz not null default now(),
  yanked_at       timestamptz,
  unique (package_id, version)
);

-- 每个 store 的安装
create table plugin_installations (
  id                    text primary key,
  store_id              text not null,
  release_id            text not null references plugin_releases(id),
  status                text not null,  -- installing | active | disabled | failed | uninstalling
  granted_capabilities  jsonb not null,
  trust_hash            text not null,
  settings_encrypted    jsonb,
  installed_by          text not null,
  installed_at          timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (store_id, release_id)
);

-- 每次权限变更的 consent 记录
create table plugin_consents (
  id              text primary key,
  installation_id text not null references plugin_installations(id),
  release_id      text not null references plugin_releases(id),
  capabilities    jsonb not null,
  accepted_by     text not null,
  accepted_at     timestamptz not null default now()
);

-- 插件私有 KV
create table plugin_kv (
  install_id  text not null,
  store_id    text not null,
  key         text not null,
  value       jsonb,
  revision    bigint not null default 1,
  updated_at  timestamptz not null default now(),
  primary key (install_id, key)
);

-- 插件私有 collection（MVP 用 JSONB + 索引表）
create table plugin_documents (
  install_id   text not null,
  store_id     text not null,
  collection   text not null,
  doc_id       text not null,
  data         jsonb not null,
  revision     bigint not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (install_id, collection, doc_id)
);

create table plugin_document_index (
  install_id   text not null,
  collection   text not null,
  field        text not null,
  value_text   text,
  value_num    numeric,
  doc_id       text not null
);
create index on plugin_document_index (install_id, collection, field, value_text);
create index on plugin_document_index (install_id, collection, field, value_num);

-- 审计 / 计量
create table plugin_invocations (
  id            text primary key,
  store_id      text not null,
  install_id    text not null,
  plugin_id     text not null,
  plugin_version text not null,
  hook          text not null,
  status        text not null,
  cpu_ms        integer,
  subrequests   integer,
  duration_ms   integer,
  error_code    text,
  created_at    timestamptz not null default now()
);

create table plugin_audit_log (
  id            bigserial primary key,
  store_id      text not null,
  install_id    text not null,
  actor_id      text,
  action        text not null,
  capability    text,
  detail        jsonb,
  created_at    timestamptz not null default now()
);
```

实际落地时可以按时间和 store 分区；`plugin_invocations` 可以只保留 30–90 天，明细进 R2 / 日志系统。

#### 4.9.2 插件存储方案对比

| 方案 | 一致性 | 延迟 | 隔离 | 运维 | 适用 |
|---|---|---|---|---|---|
| D1单表 + JSONB | 强 | 中 | 按 install_id / store_id 行级 | 已有 | MVP、设置、低量数据 |
| D1 动态表（每 collection 一张） | 强 | 中 | 按 schema | 迁移复杂 | 大 collection、需要 B-tree 索引 |
| D1 单库 + 命名空间 | 强（单库） | 低 | 行级 | 新增一套存储 | 读多写少、边缘低延迟 |
| DO facets（每 store/插件一个 SQLite） | 强 | 低（同 colo） | 强（独立 DB） | 复杂 | 商家函数、计数器、限流、强隔离状态 |
| KV | 最终一致 | 低 | key 前缀 | 简单 | 缓存、配置、非关键状态 |

**建议**：

- 第一版：D1 + `plugin_kv` / `plugin_documents` / `plugin_document_index`，控制面同库，简单。
- 高量 / 低延迟：把插件私有数据迁到 D1 单库，按 `install_id` 前缀；或按 store 分片。
- 商家函数 / 强隔离：DO facet，一 store 一 supervisor DO，一函数一 facet；数据不落 D1。
- 插件配置 / secret：D1，secret 用 envelope encryption（主密钥放 Cloudflare Secrets Store），host 只解密给 bridge 用，不返回给插件（除非插件明确需要调用外部 API；优先 egress gateway 注入）。

#### 4.9.3 数据生命周期

- 安装：创建 installation，跑 `plugin:install`，初始化默认 settings。
- 升级：保留数据；跑 `plugin:upgrade`（带 from/to 版本）；数据迁移必须向后兼容（expand / contract）。
- 卸载：默认保留数据 N 天（可配置），之后异步清理；管理员可以勾选立即删除。
- GDPR：提供 `plugin:export` / `plugin:delete` hook；插件必须实现；平台按 store / customer 触发。
- 备份：控制面 D1 已有备份；插件数据如果放 D1 / DO，需要单独的备份 / 导出策略。

### 4.10 多租户与安全

#### 4.10.1 威胁模型

| 威胁 | 场景 | 控制 |
|---|---|---|
| 恶意插件读别的 store 数据 | 插件传别人的 storeId / cartId | 能力方法从 token 取 storeId；所有 ID 校验归属；跨店返回 404 |
| 恶意插件出网外传数据 | `fetch` 到攻击者服务器 | 默认 `globalOutbound: null`；需要出网时走 gateway + allowlist + 审计 |
| 供应链攻击 | 插件包被替换 / publisher 被盗 | 不可变 release + 签名 + bundle hash + publisher 2FA/硬件密钥 |
| XSS | 插件 block 注入 HTML / script | Block schema 只允许文本 / 安全组件；URL allowlist；CSP |
| iframe 逃逸 / 读宿主 cookie | 第三方聊天 widget | 独立 origin + sandbox + 无 `allow-same-origin`；token 走 postMessage |
| SSRF | 插件让宿主访问内网 / metadata | gateway 禁止私网、非 HTTP(S)、重定向到非 allowlist host |
| 资源耗尽 | 死循环 / 大内存 / 大量子请求 | CPU / subrequest / wall limit；isolate 内存上限；熔断 |
| 金额篡改 | 插件返回负折扣 / 改币种 | 宿主校验 + 上限 + 审计；插件不直接改总额 |
| 跨租户 isolate 残留 | 共用 worker ID，模块级缓存了 store 数据 | 禁止模块级状态；token 每次请求；L2 用 per-store ID |
| 插件 API 被刷 | 公开 route 被恶意调用 | rate limit + 签名 / CAPTCHA + 配额 + WAF |

#### 4.10.2 调用方信任

`edgecart-plugins` 的 RPC 只通过 service binding 暴露，但 service binding 是「账户内可调用」，不是「已授权某个 store」。所以：

- `edgecart-admin` 在调用 kernel 前必须校验 Better Auth session + store membership + `plugins:manage`。
- `edgecart-store` 在调用 kernel 前必须校验 storefront / customer context（匿名购物车也要有签名 cart token）。
- Kernel 不应盲信调用方传入的 `storeId`；至少要再校验一次安装归属 / 成员关系，或要求调用方带一个短期的内部 token（绑定 storeId + actor + 过期时间）。
- 对 admin 发起的插件安装 / 卸载 / consent，kernel 要记录 actor 和审计；对 storefront 发起的插件调用，要记录 requestId 和限流键。

#### 4.10.3 密钥与敏感数据

- 平台密钥（HMAC token secret、加密主密钥、支付密钥）只存在 kernel / 领域服务的 Secrets Store，绝不下发给插件。
- 插件自己的 secret（API key）存在 `plugin_installations.settings_encrypted`；默认不返回给插件，由 egress gateway 注入到出站请求。如果插件必须自己签名（例如某些 API 需要 secret 参与签名），提供 `secrets:read` 能力并单独 consent + 审计。
- 客户 PII 默认脱敏：邮箱 `a***@example.com`、电话 `+86****1234`；需要 `customers:pii` 才能读全量。
- 日志默认脱敏：token、cookie、Authorization、邮箱、电话、地址。
- 审计日志保留 ≥ 180 天；插件开发者只能看自己插件的日志，不能看别的插件 / 别的 store。

#### 4.10.4 发布与审核

- 发布者身份：第一方用平台账号；第三方用 GitHub OAuth + 发布密钥（Ed25519），后续可接 Sigstore / OIDC。
- 签名：release 记录存 `bundle_hash` + `signature`；安装和每次加载都校验 hash（加载时至少校验一次，之后按 ID 缓存）。
- 审核分级：
  - **internal**：平台自己发布，自动通过。
  - **verified partner**：自动扫描 + 人工审核，允许 `network:request`、`admin:ui`、`storefront:ui`。
  - **community**：自动扫描 + 限制能力（默认无出网、无 PII、无支付），人工抽审。
  - **merchant private**：商家自己上传，不公开，最严格限制。
- 高风险能力（`payments:charge`、`customers:pii`、`network:request:unrestricted`、`orders:write`）单独人工审核。
- 下架 / kill switch：平台可以按 release / plugin / store 禁用；已安装实例立即停止调用，后台提示。

### 4.11 Admin UI 扩展

#### 4.11.1 三档

| 档位 | 形态 | 适用 | 安全 |
|---|---|---|---|
| **声明式 Block** | 插件返回 JSON，admin 的 `<BlockRenderer>` 渲染 | 设置页、列表、简单表单、Dashboard 卡片、订单面板 | 高：插件 JS 不进浏览器 |
| **iframe** | 插件提供独立页面，admin 用 sandbox iframe 嵌入 | 复杂图表、富交互、第三方 SDK | 中高：独立 origin + postMessage |
| **Native React** | 仓库内组件，构建期注册 | 内部插件、核心运营工具 | 信任：与 admin 同权限 |

第一版建议只做「声明式 Block + Native React」，iframe 作为后续。

#### 4.11.2 Block Kit 子集

建议支持的 block：

- `page`（标题 / 描述 / 返回）
- `header`
- `section`（文本 / 字段）
- `divider`
- `form`（fields + submit）
- `text_input` / `textarea` / `number_input` / `select` / `toggle` / `secret_input`
- `table`（列 + 行 + 行内按钮 / 链接 / 菜单）
- `actions`（按钮 / 链接）
- `callout`（info / warning / danger）
- `image`
- `empty_state`
- `toast`（响应级）
- `tabs`（可选）

限制与 EmDash 对齐：

- 响应 ≤ 256 KiB。
- 嵌套 ≤ 20 层。
- 节点 ≤ 2,000。
- 数组 ≤ 1,000 项。
- 字符串 ≤ 64 KiB。
- 外部图片 HTTPS + host 在 `allowedHosts`；声明 `network:request:unrestricted` 时允许任意 HTTPS host；站内图片只允许相对路径。
- 链接只允许站内 target / HTTPS / mailto；`noopener noreferrer`。
- 不接受 HTML / inline style / script。

交互协议：

```ts
type BlockInteraction =
  | { type: "page_load"; page: string }
  | { type: "form_submit"; action_id: string; block_id?: string; values: Record<string, unknown> }
  | { type: "block_action"; action_id: string; block_id?: string; value?: unknown };
```

Admin 的 Hono API 收到浏览器请求后，校验 Better Auth session + store membership + `plugins:manage`，再把 interaction 转给 kernel。Kernel 注入 storeId / installId / 用户身份，调用插件 admin route，返回 blocks。

#### 4.11.3 Native React 注册

内部插件在构建期注册：

```tsx
// apps/edgecart-admin/src/plugins/registry.ts
import type { ComponentType } from "react";

export const adminExtensions: Record<string, () => Promise<{ default: ComponentType }>> = {
  "edgecart.orders": () => import("@edgecart/plugin-orders/admin"),
  "edgecart.analytics": () => import("@edgecart/plugin-analytics/admin"),
};
```

不要在运行时从远程 URL `import()` React 组件；那等于把第三方 JS 放进 admin 同源上下文。第三方复杂 UI 用 iframe。

#### 4.11.4 设置页

大多数插件只需要设置页。建议提供 `settingsSchema`，由 admin 自动生成表单：

```jsonc
"settingsSchema": {
  "apiKey": { "type": "secret", "label": "API key" },
  "enabled": { "type": "boolean", "label": "Enabled", "default": true },
  "mode": { "type": "select", "label": "Mode", "options": [
    { "value": "test", "label": "Test" },
    { "value": "live", "label": "Live" }
  ]}
}
```

- secret 字段加密存储，永不回显。
- 清除非 secret 字段 = 删除存储值，回到默认。
- 设置页也走 Block Kit route（`admin`），但宿主可以用 schema 自动渲染，不需要插件每次返回 blocks。
- 设置变更写审计日志；涉及 secret 的变更要二次确认。

### 4.12 Storefront UI 扩展（重点）

这是 edgecart 相对 EmDash 必须新增的部分。需求包括：

- 商品页展示一个表单（例如「到货通知」「定制刻字」「预约试穿」）。
- 购物车 / 全站展示一个聊天对话框（客服 / AI 导购）。
- 可能还有：评价、倒计时、赠品推荐、配送时效、忠诚度积分、A/B 测试 banner。

#### 4.12.1 方案对比

| 方案 | 隔离 | 表达力 | SEO | 性能 | 主题一致性 | 适用 |
|---|---|---|---|---|---|---|
| **声明式 Block（宿主渲染）** | 最高（无插件 JS） | 中（受限组件） | 好（SSR） | 最好 | 最好（用宿主 design system） | 表单、展示、简单交互 |
| **沙箱 iframe（独立 origin）** | 高 | 最高（任意前端栈） | 无（iframe 内容不被爬） | 中（额外文档 / JS） | 中（插件自己适配主题） | 聊天、复杂配置器、第三方 SDK |
| **Web Component / Shadow DOM** | 中（JS 在宿主页执行） | 高 | 中 | 中 | 中 | 可信合作方；不建议第三方 |
| **HTML fragment 注入** | 低（XSS） | 最高 | 好 | 好 | 差 | 仅第一方 / native |
| **远程 React 组件** | 低（同源 JS） | 最高 | 好 | 好 | 好 | 仅第一方 / 构建期 |

**推荐**：

- 绝大多数 storefront UI 用**声明式 Block**，宿主渲染，天然 SSR、无 JS、可缓存、主题一致。
- 聊天 / 富交互用**沙箱 iframe**，独立 origin，postMessage bridge。
- 第一方复杂组件用 **native React/HTML**，构建期注册，不进第三方插件模型。
- 不做「第三方 Web Component / 远程 React 直接进宿主页」。

#### 4.12.2 插槽目录

主题声明支持哪些 slot；插件只能填充已声明的 slot。建议：

| Slot | 上下文 | 典型用途 |
|---|---|---|
| `header.after` | store, locale, cart summary | 公告条、语言切换 |
| `product.detail.before_title` | product | 标签、预售提示 |
| `product.detail.after_price` | product, variant | 到货通知表单、分期说明 |
| `product.detail.after_description` | product | 评价、FAQ、尺寸指南 |
| `cart.line.after` | cart, line | 赠品、刻字、配送预估 |
| `cart.summary.before_total` | cart | 积分、折扣、运费估算 |
| `checkout.after_contact` | checkout | 地址校验提示、年龄确认 |
| `checkout.payment.before_submit` | checkout | 支付方式说明（不能直接拿卡数据） |
| `order.confirmation.after` | order | 忠诚度、推荐、客服入口 |
| `site.floating` | store, locale | 聊天、客服、Cookie 同意 |
| `footer.before` | store | 信任徽章、支付图标 |

每个 slot 有布局约束（最大高度、是否允许 iframe、是否允许表单、是否参与 SSR 缓存）。主题可以按 slot 选择渲染模式。

#### 4.12.3 声明式 Block

服务端渲染示例（Hono JSX 或 React 都可以，因为输出是 HTML）：

```ts
type StorefrontBlock =
  | { type: "text"; text: string; tone?: "default" | "muted" | "danger" }
  | { type: "image"; src: string; alt: string; href?: string }
  | { type: "form"; action: string; method?: "post"; fields: FormField[]; submit: { label: string } }
  | { type: "button"; label: string; href?: string; action?: string; style?: "primary" | "secondary" }
  | { type: "callout"; tone: "info" | "warning" | "success"; text: string }
  | { type: "product_list"; productIds: string[] }
  | { type: "countdown"; endsAt: string; label?: string }
  | { type: "chat_launcher"; label: string; iframe: IframeSpec };
```

表单流程：

1. 插件 `storefront:slot` 返回：

```json
{
  "blocks": [
    {
      "type": "form",
      "action": "notify-me",
      "fields": [
        { "type": "email", "name": "email", "label": "Email", "required": true },
        { "type": "select", "name": "variant", "label": "Variant", "options": ["S", "M", "L"] }
      ],
      "submit": { "label": "Notify me" }
    }
  ]
}
```

2. 宿主渲染成原生 `<form method="post" action="/api/plugins/{installId}/actions/notify-me">`，带 CSRF token、store token、slot context。
3. 用户提交 → `edgecart-store` 的插件 action 路由 → kernel `invokeRoute` → 插件返回 `{ ok, message, blocks? }`。
4. 宿主重新渲染 slot / 显示 toast / redirect。
5. 没有 JS 也能工作；有 JS 时可以渐进增强（fetch + 局部替换）。

安全性：

- Block schema 严格校验；文本只做文本节点，不解析 HTML。
- 图片 URL 只允许 HTTPS + `allowedHosts`，或站内相对路径。
- 表单 action 只能是插件声明的 route，宿主生成 URL，不接受插件传任意 URL。
- 表单字段类型白名单；文件上传单独设计（病毒扫描、大小限制）。
- 速率限制：按 IP / store / install；防刷。
- CSRF：插件 action 路由同样需要 token；公开 route 用签名 + 限流。

#### 4.12.4 iframe 聊天 / 富交互

这是唯一允许第三方前端代码运行的档位。设计要点：

**独立 origin**：插件 UI 部署在 `https://plugin-assets.edgecart.dev/{pluginId}/{version}/...`，与 storefront 不同 origin。不要用 storefront 域名反代，否则 iframe 和宿主同源，sandbox 形同虚设。

**sandbox 属性**：

```html
<iframe
  src="https://plugin-assets.edgecart.dev/acme.loyalty/1.2.0/chat.html"
  sandbox="allow-scripts allow-forms"
  allow="clipboard-write"
  referrerpolicy="no-referrer"
  loading="lazy"
  title="Customer support chat"
></iframe>
```

- 不要加 `allow-same-origin`（除非 iframe 是独立 origin 且确实需要自己的 cookie / storage；即使这样也要确认不是宿主 origin）。
- 不加 `allow-top-navigation`、`allow-popups`（除非业务必须）。
- `allow="clipboard-write"` 按需。

**握手与 token**：

```ts
// Host
const iframe = document.querySelector("iframe")!;
const pluginOrigin = "https://plugin-assets.edgecart.dev";

window.addEventListener("message", (event) => {
  if (event.origin !== pluginOrigin) return;
  if (event.data?.type === "edgecart:ready") {
    iframe.contentWindow!.postMessage(
      {
        type: "edgecart:init",
        token,                       // 短期、绑定 store + customer session + install
        locale: "zh-CN",
        currency: "CNY",
        theme: { primary: "#111827", radius: 8 },
        context: { productId, cartId },
      },
      pluginOrigin,
    );
  }

  if (event.data?.type === "edgecart:rpc") {
    handleRpc(event.data);           // 按 capability 白名单
  }

  if (event.data?.type === "edgecart:resize") {
    iframe.style.height = `${Math.min(event.data.height, 640)}px`;
  }
});
```

- token 通过 `postMessage` 传，不要放 URL（避免 Referer / 日志泄漏）。
- token 短期（5 分钟）、绑定 installId + storeId + customerId + capability 子集；iframe 只能调用白名单 RPC。
- 双向验证 `event.origin`；host 只接受 `pluginOrigin`，iframe 只接受 storefront origin。
- RPC 方法白名单：`cart.getSummary`、`customer.getProfile`（脱敏）、`discount.apply`、`chat.log` 等；每个方法都走 kernel bridge 的 capability 检查。
- iframe 不能读宿主 cookie / localStorage；需要自己的会话就用 token。
- CSP：storefront 响应头 `frame-src https://plugin-assets.edgecart.dev`；插件页面 `default-src 'self'; connect-src 'self' https://api.acme.example; frame-ancestors https://shop.example.com`。**多 store 自定义域名时，`frame-ancestors` 不能写死在静态 HTML 里**：要么由边缘按 store 动态返回 CSP，要么统一用 `<store>.edgecart.app` 作为 iframe 的父页面。
- 高度自适应：`ResizeObserver` + `postMessage`；宿主设置 min/max，避免布局抖动。
- 可访问性：`title`、焦点管理、Esc 关闭、`aria-modal`（如果是 dialog）。
- 性能：`loading="lazy"` + IntersectionObserver；首屏不加载；聊天按钮先渲染为 block，点击再加载 iframe。
- 主题：通过 init payload 传 design tokens；插件自己适配；不要注入宿主 CSS。
- SEO：iframe 内容不参与 SEO；重要的营销文案 / 表单要用声明式 block，不要放 iframe。

**聊天按钮的推荐结构**：

- `site.floating` slot 渲染一个声明式 `chat_launcher` block（按钮 + 图标），点击后由宿主打开一个 modal，modal 内是 iframe。
- 这样首屏没有 iframe，LCP 不受影响；聊天窗口只在用户点击后加载。
- 或者 iframe 常驻但 `loading="lazy"` + 隐藏，点击显示；按业务选择。

#### 4.12.5 渲染流程与性能

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as edgecart-store
  participant K as edgecart-plugins
  participant P as Plugin (DW)
  participant D as D1/KV

  B->>S: GET /products/123
  S->>K: renderSlots(storeId, slots, context)
  K->>D: load installs + config (cache)
  K->>P: storefront:slot(product)
  P-->>K: blocks / iframe
  K-->>S: contributions
  S-->>B: SSR HTML (blocks + iframe placeholder)
  B->>B: lazy load iframe on click/visibility
```

性能预算：

- `renderSlots` 总预算 80ms（p95），其中同步插件每个 ≤ 20ms，最多 3 个。
- 只调用声明了该 slot 的插件；按 slot 缓存静态贡献 30–60s（按 store + plugin version + locale）。
- 动态价格 / 库存相关 slot 不缓存，或缓存 key 带 variant / cart hash。
- iframe 不参与 SSR；首屏只输出占位 / 按钮。
- 插件调用失败 / 超时 → 省略该 contribution，不影响页面；记录日志 + 告警。
- 每个 store 可以配置「禁用所有 storefront 插件」的紧急开关。

### 4.13 商家 / 租户自定义逻辑（L2）

商家自定义逻辑和第三方插件的区别：

- 只属于一个 store，代码 / 配置不跨店。
- 通常由商家自己（或代运营）编写，技术能力参差。
- 需要即时预览 / 模拟，不能等平台发版。
- 风险更高：可能写死循环、读不该读的数据、把价格算错。

建议提供两种形态：

#### 形态一：规则 DSL（优先）

面向非技术商家，用结构化规则表达：

```json
{
  "name": "满 300 减 30",
  "trigger": "cart:calculate",
  "when": {
    "all": [
      { "field": "cart.subtotal.minorUnits", "op": "gte", "value": 30000 },
      { "field": "cart.currency", "op": "eq", "value": "CNY" },
      { "field": "customer.tags", "op": "contains", "value": "member" }
    ]
  },
  "then": {
    "adjustment": {
      "kind": "order_discount",
      "code": "MEMBER30",
      "amount": { "currency": "CNY", "minorUnits": 3000 }
    }
  }
}
```

- 平台解析规则，在宿主进程内执行（不需要 Dynamic Worker）。
- 只支持白名单字段 / 操作符 / 调整类型；不能执行任意代码。
- 商家后台提供模拟器：选一个测试 cart，立即看到调整结果。
- 规则版本化；可以灰度 / 回滚。
- 适合：折扣、运费门槛、订单校验、打标、通知。

#### 形态二：JS 函数（高级）

面向技术商家，上传一个受限函数：

```ts
export default {
  "cart:calculate": async (event, ctx) => {
    const subtotal = event.cart.subtotal.minorUnits;
    if (subtotal < 30000) return;
    if (!event.customer.tags.includes("member")) return;
    return {
      adjustments: [{
        kind: "order_discount",
        code: "MEMBER30",
        amount: { currency: event.cart.currency, minorUnits: 3000 },
      }],
    };
  },
};
```

隔离与限制：

- Worker ID：`merchant:${storeId}:${functionId}:${version}`，每个 store 独立，不跨店共享 isolate。
- 或者用 Durable Object facet：一 store 一 supervisor DO，一函数一 facet；状态放 facet 的 SQLite，强隔离。
- 能力：`cart:read`、`discounts:propose`、`shipping:rates:propose`、`checkout:validate`、`orders:read`（仅当前订单）、`storage`（限额）；**默认无出网、无 PII、无订单写**。
- 限制：CPU 10ms、subrequests 5、wall 1s；同步 hook 只读事件 payload，不查库。
- 确定性：宿主传 `now`、`currency`、`roundingMode`；禁用 `Date.now` / `Math.random`（SDK 不提供，静态扫描 + 运行时限制）。
- 预览：商家必须先跑模拟器，看到调整结果 / 拒绝原因，才能激活。
- 发布：保存草稿 → 模拟 → 激活（版本号自增）→ 观察 → 回滚。
- 配额：每 store 最多 N 个函数、每函数每天 M 次调用、存储上限。
- 审计：每次调用记录输入摘要、输出、耗时；金额相关保留更久。
- 安全：函数不能读别的 store、不能出网、不能读 PII、不能写订单（只能 propose）；所有输出由宿主校验。

**选择建议**：

- 大部分商家需求用 DSL 覆盖（折扣、门槛、运费、通知、打标）。
- 复杂逻辑（例如按 SKU 组合、外部会员等级）用 JS 函数。
- 只有真正需要外部 API 的场景才考虑给 `network:request`，并且要走 allowlist + 审核。

这和 Shopify Functions 的思路相近：商家代码只做确定性计算 / 返回决策，平台负责执行、最终金额和落账。区别是 Shopify Functions 用 Wasm，我们用 Dynamic Worker + JS/DSL；隔离模型不同，但「商家不直接改总额」的原则一致。

### 4.14 版本、安装、升级、发布

- **版本**：semver；`engines.edgecart` 限定兼容范围；`schemaVersion` 用于 manifest 格式。
- **Release 不可变**：同一 `(package, version)` 不允许覆盖；修复必须升 patch。
- **安装流程**：
  1. 解析 manifest，校验 schema / id / version / engines。
  2. 校验 bundle hash + signature。
  3. 展示 consent（capabilities、allowedHosts、public routes、slots、admin pages、MCP tools）。
  4. 写入 installation，复制 release bundle key。
  5. 跑 `plugin:install`（幂等）。
  6. 激活，清配置缓存。
- **升级流程**：
  1. 对比 `trustHash`；如果变了，重新 consent。
  2. 跑 `plugin:upgrade`（from/to）。
  3. 切换 active release；保留旧 bundle 以便回滚。
  4. 灰度：按 store 百分比 / 白名单；观察错误率、延迟、CPU。
- **回滚**：切回旧 release；数据迁移必须向后兼容，否则需要 down migration。
- **卸载**：停用 → 跑 `plugin:uninstall`（默认保留数据）→ 标记删除；N 天后清理。
- **下架**：平台按 release / plugin / store 禁用；已安装实例立即停止；后台提示原因。
- **依赖**：插件不能依赖平台的内部包（除了 `@edgecart/plugin-sdk` 的类型）；SDK 版本要 semver 兼容。
- **废弃**：hook / capability 的废弃要有 deprecation 周期（至少一个大版本），文档 + 编译期警告 + 运行时日志。

#### 4.14.1 管理 API（admin Hono）

建议在现有 `/api` Hono 路由下增加（都需要 session + store membership + `plugins:manage`）：

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/stores/:storeId/plugins` | 已安装插件列表 / 状态 |
| `GET` | `/plugin-registry?q=` | 搜索注册表 |
| `GET` | `/plugin-registry/:packageId/releases` | 可用版本 |
| `POST` | `/stores/:storeId/plugins/install` | 安装（返回 consent 需求） |
| `POST` | `/stores/:storeId/plugins/:installId/consent` | 确认权限 |
| `PATCH` | `/stores/:storeId/plugins/:installId` | 启用 / 禁用 / 更新设置 |
| `DELETE` | `/stores/:storeId/plugins/:installId` | 卸载（可选删数据） |
| `POST` | `/stores/:storeId/plugins/:installId/simulate` | 模拟 hook / storefront slot |
| `POST` | `/stores/:storeId/plugins/:installId/rollback` | 回滚到上一个 release |
| `GET` | `/stores/:storeId/plugins/:installId/logs` | 插件日志 / 调用记录 |
| `POST` | `/stores/:storeId/plugins/:installId/kill` | 紧急停用 |

管理 API 只做鉴权、校验、写控制面；真正的插件执行 / consent 校验 / release 切换由 kernel 完成，避免 admin 和 kernel 各写一套。

### 4.15 可观测性与计量

**每次 invocation 记录**：

```json
{
  "invocationId": "inv_01J...",
  "traceId": "tr_01J...",
  "storeId": "store_123",
  "installId": "inst_456",
  "pluginId": "acme.loyalty",
  "pluginVersion": "1.2.0",
  "hook": "cart:calculate",
  "status": "ok",
  "durationMs": 18,
  "cpuMs": 7,
  "subrequests": 3,
  "errorCode": null,
  "cacheHit": false
}
```

**日志**：

- Tail Worker → Workers Logs / Logpush / R2；按 store / plugin 分索引。
- 插件开发者 portal：只能看自己插件的日志、错误、延迟、CPU、调用量；不能看别的插件。
- PII 脱敏；token / cookie / Authorization 永不记录。
- 采样：错误 100%，成功 1–10%（可配置）。

**指标**：

- 每个插件：调用量、错误率、p50/p95/p99 延迟、CPU、subrequests、超时率、熔断次数。
- 每个 store：插件调用量、失败率、配额使用。
- 平台：distinct DW 数、总请求、总 CPU、egress 拒绝数、审计写入延迟。

**告警**：

- 错误率 > 1%（5 分钟）。
- p95 超过 hook 预算。
- 熔断打开。
- egress 拒绝 / SSRF 尝试。
- 某个 store 的插件调用量异常（可能被刷）。
- 插件 CPU 持续接近上限（可能需要优化或升级配额）。

**计量**：

- 按 store / install 聚合调用量、CPU、egress 字节，供计费 / 配额 / 商家后台展示。
- 如果插件市场要分账，需要保留 publisher / plugin / store 维度。
- 计量数据写 D1 / Analytics Engine；不要只放在日志里。

### 4.16 开发者体验

**CLI**：

```bash
edgecart-plugin init my-plugin       # 脚手架
edgecart-plugin dev                  # 本地开发（workerd / mock host）
edgecart-plugin validate             # manifest + bundle 校验
edgecart-plugin test                 # 单测 + 契约测试
edgecart-plugin build                # 打包成 backend.js + manifest.json
edgecart-plugin publish              # 发布到私有 registry
edgecart-plugin info <id>            # 查看 release / 权限 / 安装量
```

**SDK**：

```ts
import { definePlugin } from "@edgecart/plugin-sdk";

export default definePlugin({
  hooks: {
    "cart:calculate": async (event, ctx) => {
      const member = await ctx.storage.members.get(event.customerId);
      if (!member) return;
      return {
        adjustments: [{
          kind: "order_discount",
          code: "LOYALTY10",
          amount: { currency: event.cart.currency, minorUnits: 1000 },
        }],
      };
    },
    "order:created": async (event, ctx) => {
      await ctx.storage.ledger.put(event.orderId, {
        customerId: event.customerId,
        points: Math.floor(event.total.minorUnits / 100),
      });
    },
  },
  routes: {
    admin: async (_routeCtx, ctx) => ({
      blocks: [
        { type: "header", text: "Loyalty settings" },
        { type: "form", fields: [
          { type: "number_input", name: "pointsPerUnit", label: "Points per unit" },
        ], submit: { label: "Save", action_id: "save" } },
      ],
    }),
    "storefront/product": async (routeCtx, ctx) => ({
      blocks: [{ type: "text", text: "Members earn 2x points on this item." }],
    }),
  },
});
```

**本地开发**：

- `edgecart-plugin dev` 启动一个本地 kernel（Miniflare / workerd）+ mock commerce API + 本地 registry。
- 插件在 workerd 中运行，宿主注入 mock bridge；可以用真实 D1（docker）或内存实现。
- `edgecart-plugin test` 提供 `createPluginTestHost()`，支持：
  - 调用 hook / route；
  - 断言 storage / kv / settings；
  - 模拟 capability 拒绝；
  - 模拟超时 / 错误；
  - 快照测试 Block 输出。
- CI：manifest validate + typecheck + test + bundle size check + 依赖扫描。

**文档 / AI**：

- 发布 TypeScript 类型和 hook 参考。
- 提供 `AGENTS.md` / skill，让 coding agent 能按 edgecart 的插件规范生成代码（EmDash 已经这么做了）。
- 提供示例插件：折扣、会员、评价、聊天、Analytics、库存预警。

### 4.17 性能与容量

**预算**（建议值，按业务校准）：

| 路径 | 总预算 | 插件预算 | 插件数上限 |
|---|---|---|---|
| 商品页 SSR `renderSlots` | 80ms p95 | 每个 20ms，总 60ms | 3 |
| 购物车计算 `cart:calculate` | 50ms p95 | 每个 30ms，总 40ms | 2 |
| 结算校验 `checkout:validate` | 80ms p95 | 每个 30ms，总 60ms | 2 |
| 订单创建后异步 | 不占请求 | 每个 5s | 不限（队列） |
| 后台页面 `admin` | 300ms p95 | 每个 100ms | 1（当前页） |
| 插件安装 | 30s | 30s | 1 |

**优化手段**：

- `get()` 稳定 ID，保持 warm isolate；不要每次 `load()`。
- Bundle 控制在 200KB 级；发布期 bundle，运行时只加载。
- 只在 JSON 里放必要数据；大对象走分页 / 批量 API。
- 缓存插件配置、slot 静态贡献、capability 列表；版本变更时失效。
- 同步 hook 不查外部网络；外部数据异步同步到宿主。
- 合并 bridge 调用：事件 payload 带快照，提供 `getMany` / `batch`。
- 熔断 + 降级：插件失败时省略该 contribution，不阻塞页面。
- 限制同步插件数量；其余走异步。
- 按 store 分片 / 限流；大促时可以对低优先级插件降级。

**容量**：

- 每个 storefront 请求最多 1–2 个同步插件；按 QPS 估算 Dynamic Worker 请求数。
- 4 并发 DW / 请求的约束意味着不要在一个请求里并行超过 4 个插件；建议串行 + 预算。
- DO 编排用于批量 / 异步，不用于每个请求。
- 如果单 store QPS 很高，考虑把该 store 的插件结果缓存 / 预计算，或降级为 native。

### 4.18 成本模型

**公式**：

```
monthlyCost ≈
  max(0, distinctDWPerDay * 30 - 1000) * $0.002
  + max(0, requests - 10_000_000) / 1_000_000 * $0.30
  + max(0, cpuMs - 30_000_000) / 1_000_000 * $0.02
```

**建议**：

- 低风险第三方插件：共享 ID（plugin version + code hash），distinct DW 数量 ≈ 活跃插件版本数，通常几十到几百，远低于 1,000；高风险第三方插件用 per-store ID，成本按安装数增长。
- 商家函数：per-store ID，distinct DW 数量 = 活跃商家函数数；只对真正需要隔离的商家开启。
- 监控 `distinctDynamicWorkerCount`（GraphQL Analytics），设置预算告警。
- 不要把 `load()` 放在任何热路径；一次性任务才用。
- 大促前评估 CPU / 请求峰值，必要时对低优先级插件限流。

---

## 5. 接口与代码草案

### 5.1 Kernel Worker 入口

```ts
// apps/edgecart-plugins/src/index.ts
import { WorkerEntrypoint } from "cloudflare:workers";
import { PluginHost } from "./bridge";
import { EgressGateway } from "./egress";
import { PluginTail } from "./tail";
import { handleHook, handleRoute, handleSlots } from "./dispatch";

export { PluginHost, EgressGateway, PluginTail };

export default class PluginKernel extends WorkerEntrypoint<Env> {
  async invokeHook(input: HookInput) {
    return handleHook(this.env, this.ctx, input);
  }

  async invokeRoute(input: RouteInput) {
    return handleRoute(this.env, this.ctx, input);
  }

  async renderSlots(input: SlotInput) {
    return handleSlots(this.env, this.ctx, input);
  }
}
```

`PluginHost` / `PluginTail` 通过 `ctx.exports` 注入动态 Worker；`EgressGateway` 不再作为 `globalOutbound`，而是作为内部出网服务，由 `PluginHost.httpFetch` 调用（见 4.8.2 与 5.2 的说明）。

### 5.2 Loader + bridge 的关键代码

```ts
// apps/edgecart-plugins/src/dispatch.ts
export async function invokePlugin(
  env: Env,
  ctx: ExecutionContext,
  install: Install,
  hook: string,
  payload: unknown,
  context: InvocationContext,
) {
  const id = `plugin:${install.pluginId}@${install.version}:${install.codeHash}`;

  const worker = env.LOADER.get(id, async () => {
    const code = await env.PLUGIN_BUNDLES.get(install.bundleKey);
    if (!code) throw new Error("BUNDLE_NOT_FOUND");

    return {
      compatibilityDate: "2026-01-01",
      mainModule: "backend.js",
      modules: { "backend.js": code },
      env: {
        HOST: ctx.exports.PluginHost({
          // 只放 plugin 级常量；store / install / capabilities 全部走 token
          props: { pluginId: install.pluginId },
        }),
      },
      // 统一走 HOST.httpFetch(token, request)；这里始终断网。
      globalOutbound: null,
      limits: {
        // 必须与同一 ID 的其他调用一致
        cpuMs: install.manifestLimits.cpuMs,
        subRequests: install.manifestLimits.subRequests,
      },
      tails: [ctx.exports.PluginTail({ props: { pluginId: install.pluginId } })],
    };
  });

  const token = await signToken(env.TOKEN_SECRET, {
    v: 1,
    installId: install.id,
    storeId: install.storeId,
    pluginId: install.pluginId,
    capabilities: install.grantedCapabilities,
    requestId: context.requestId,
    // 按 hook 分档：同步 30s / 异步 action 5min / cron 15min
    exp: Date.now() + tokenTtlMs(hook),
  });

  const request = new Request("https://plugin/invoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hook, payload, context, token }),
  });

  return worker.getEntrypoint(undefined, {
    limits: {
      cpuMs: install.limits.cpuMs,
      subRequests: install.limits.subRequests,
    },
  }).fetch(request);
}
```

**egress 与 tail 的归属**：

- 我们选择 **`globalOutbound: null` + `HOST.httpFetch(token, request)`**：load-time 的 gateway 拿不到本次 invocation 的 token，无法按 install 收紧 allowlist；raw `fetch` 也无法被 capability 检查。因此插件必须用 SDK 的 `ctx.http.fetch`，由 `HOST.httpFetch` 校验 token，再调用 `EgressGateway`，按 token 里的 `installId` 查该 install 的「有效 allowlist」（manifest allowlist ∩ store 策略），决定放行 / 注入凭据 / 拒绝。裸 `fetch` 会被 `globalOutbound: null` 直接阻断。
- `PluginTail` 的 props 只有 `pluginId`，所以 tail 日志默认按 plugin 归属，不按 store。需要按 store 归因时，SDK 在 `ctx.log` 的 JSON 里带 `storeId` / `installId`，或者由 kernel 另写一份 invocation 日志做关联。不要在 load 时把 `installId` 放进 tail props，否则 worker ID 无法跨 store 共享。

### 5.3 插件侧入口

```ts
// plugin/src/plugin.ts
import { definePlugin } from "@edgecart/plugin-sdk";

export default definePlugin({
  async fetch(request, env) {
    const { hook, payload, context, token } = await request.json();

    switch (hook) {
      case "cart:calculate": {
        const member = await env.HOST.storageGet(token, "members", payload.customerId);
        if (!member) return Response.json({ adjustments: [] });

        return Response.json({
          adjustments: [{
            kind: "order_discount",
            code: "LOYALTY10",
            amount: { currency: payload.cart.currency, minorUnits: 1000 },
          }],
        });
      }

      case "storefront:slot": {
        return Response.json({
          blocks: [{
            type: "text",
            text: "Members earn 2x points on this item.",
          }],
        });
      }

      default:
        return new Response("unknown hook", { status: 400 });
    }
  },
});
```

SDK 可以进一步把 `fetch` 包装成 `definePlugin({ hooks, routes })`，自动解析 token、分发 hook、校验返回值。

### 5.4 Admin Block 渲染（React 伪代码）

```tsx
function BlockRenderer({ blocks, onSubmit }: { blocks: Block[]; onSubmit: (i: Interaction) => void }) {
  return (
    <div className="space-y-4">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "header":
            return <h2 key={i} className="text-lg font-semibold">{block.text}</h2>;
          case "section":
            return <p key={i} className="text-sm text-muted-foreground">{block.text}</p>;
          case "form":
            return (
              <form key={i} onSubmit={(e) => {
                e.preventDefault();
                const values = Object.fromEntries(new FormData(e.currentTarget));
                onSubmit({ type: "form_submit", action_id: block.submit.action_id, values });
              }}>
                {block.fields.map((f) => <Field key={f.name} field={f} />)}
                <Button type="submit">{block.submit.label}</Button>
              </form>
            );
          case "table":
            return <Table key={i} block={block} />;
          case "callout":
            return <Callout key={i} tone={block.tone}>{block.text}</Callout>;
          default:
            return null;
        }
      })}
    </div>
  );
}
```

### 5.5 Storefront iframe host

```tsx
function PluginIframe({ spec, token }: { spec: IframeSpec; token: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(spec.minHeight ?? 320);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.origin !== spec.origin) return;

      if (event.data?.type === "edgecart:ready") {
        ref.current?.contentWindow?.postMessage({
          type: "edgecart:init",
          token,
          locale: spec.locale,
          theme: spec.theme,
          context: spec.context,
        }, spec.origin);
      }

      if (event.data?.type === "edgecart:resize") {
        setHeight(Math.max(spec.minHeight ?? 320, Math.min(event.data.height, spec.maxHeight ?? 640)));
      }
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [spec, token]);

  return (
    <iframe
      ref={ref}
      src={spec.src}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      loading="lazy"
      title={spec.title}
      style={{ width: "100%", height, border: 0 }}
    />
  );
}
```

### 5.6 `wrangler.jsonc` 草案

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
      "database_id": "REPLACE_ME"
    }
  ],
  "r2_buckets": [
    { "binding": "PLUGIN_BUNDLES", "bucket_name": "edgecart-plugin-bundles" },
    { "binding": "PLUGIN_ASSETS", "bucket_name": "edgecart-plugin-assets" }
  ],
  "kv_namespaces": [
    { "binding": "PLUGIN_CONFIG", "id": "REPLACE_ME" }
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

### 5.7 插件 SDK 的类型（简化）

```ts
export interface PluginContext {
  storage: Record<string, StorageCollection>;
  kv: KV;
  settings: Settings;
  log: Logger;
  catalog: CatalogApi;
  cart: CartApi;
  orders: OrdersApi;
  customers: CustomersApi;
  discounts: DiscountsApi;
  shipping: ShippingApi;
  http: HttpApi;
  email: EmailApi;
}

export function definePlugin<T extends PluginDefinition>(def: T): T {
  return def;
}
```

---

## 6. 落地路线

| 阶段 | 时间 | 范围 | 交付物 | 退出标准 |
|---|---|---|---|---|
| **P0 技术验证** | 1–2 周 | Kernel + LOADER + 一个内部插件 + `cart:calculate` | 可运行的 spike；bundle 加载；bridge 调用；日志 | 本地 / staging 跑通；确认 4 并发 / 32 invocation / 冷启动数据 |
| **P1 内核 MVP** | 3–4 周 | Manifest、安装表、capability bridge（catalog/cart/orders）、同步 hook、审计、熔断 | `edgecart-plugins` 可部署；admin 可安装内部插件；store 可调 hook | 2 个内部插件上线；金额校验通过；错误率 / 延迟达标 |
| **P2 Admin UI** | 3–4 周 | Block Kit renderer、设置页、订单面板、Dashboard 卡片；native React 注册 | 后台可配置插件；插件可展示订单信息 | 运营可在后台完成安装 / 配置 / 排障 |
| **P3 Storefront UI** | 4–6 周 | Slot 协议、声明式 block、表单 action、iframe host、聊天示例 | 商品页表单 + 客服聊天跑通 | SSR 预算达标；无第三方 JS 进宿主页；iframe 安全评审通过 |
| **P4 第三方 Registry** | 6–8 周 | 发布 CLI、签名、私有 registry、审核、consent、灰度 / 回滚 | 第三方可发布 / 安装；平台可下架 | 完成一次第三方插件从发布到安装到回滚的演练 |
| **P5 商家自定义** | 6–8 周 | 规则 DSL / JS 函数、DO facet、Workflows、配额 / 计费 | 商家可配置折扣 / 运费 / 校验 | 单 store 隔离测试通过；成本可控；商家可预览 / 回滚 |

**建议的优先级**：

1. 先做 **P0/P1**，因为 Hook 语义和 bridge 是地基；不要先做 UI。
2. P2 和 P3 可以并行，但 P3 依赖 P1 的 capability（cart/customer）。
3. P4 不要早于 P1 的 consent / 版本模型；否则后面要重构。
4. P5 最后做，因为它需要 DO facet / Workflow / 计费，复杂度最高。

**每个阶段的验收清单**：

- 功能：hook / route / UI 按预期工作。
- 安全：capability 拒绝、跨租户、SSRF、XSS、iframe 逃逸测试。
- 性能：p95 预算、冷启动、并发限制。
- 观测：日志、指标、审计、告警。
- 运维：部署顺序、回滚、kill switch。
- 成本：distinct DW / 请求 / CPU 估算。

---

## 7. 风险与开放问题

### 7.1 主要风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| Dynamic Workers 产品仍在演进 | API / 限制 / 计费可能变化 | 抽象 `PluginRunner` 接口；保留 workerd / Workers for Platforms 备选 |
| 4 并发 / 32 invocation 限制 | 无法在单请求 fan-out 很多插件 | 同步插件限 2–3 个；串行；异步走队列；DO 编排 |
| isolate 复用导致跨租户状态 | 数据泄漏 | 禁止模块级状态；token 每次请求；L2 用 per-store ID；隔离测试 |
| 金额链路被插件污染 | 错价 / 资损 | 插件只返回 adjustment；宿主校验；上限；审计；回放测试 |
| 第三方 UI 安全 | XSS / 供应链 / 钓鱼 | 声明式优先；iframe 独立 origin + sandbox；CSP；审核 |
| 成本随 store / 插件增长 | 账单超预期 | 低风险插件共享 ID；高风险 / 商家代码 per-store；监控 distinct DW；配额；缓存 |
| OpenNext / Next.js 耦合 | 构建 / 冷启动 / 入口导出问题 | 独立 kernel；需要嵌入时用 custom worker |
| D1 延迟 | 插件 bridge 变慢 | 批量 API；payload 快照；缓存；读副本；必要时 D1 |
| 插件质量 / 支持 | 商家体验差 | 审核分级；测试 host；日志 portal；熔断；下架 |
| 观测缺口 | 排障困难 | Tail Worker + 结构化日志 + traceId + 审计 |

### 7.2 开放问题

1. **领域层是否抽到 `packages/core`**：目前 admin 的 Drizzle schema、Hono 路由、store 逻辑都在 app 内；kernel 需要复用商品 / 购物车 / 订单 / 权限逻辑。建议先抽 schema + 仓储 + 权限，否则 kernel 会复制一套业务逻辑。
2. **Storefront 渲染栈**：`edgecart-store` 目前是 Hono，没有前端框架。Slot 渲染是用 Hono JSX、React SSR，还是纯 HTML 模板？这会影响 Block 渲染器 / 主题集成。
3. **Storefront 数据层**：商品 / 购物车 / 订单将来放 D1 还是 D1？如果放 D1，store worker 是否需要 D1 binding？
4. **Store 成员模型**：目前只有 Better Auth 的 user/session，没有 store membership / role。插件管理需要 `plugins:manage` 权限，得先补 `store_members` 表。
5. **支付边界**：哪些支付能力允许插件触碰？建议 `payments:charge` 只给 native / 最高审核级别；第三方只能读状态。
6. **商家代码的形态**：规则 DSL 还是 JS 函数？建议先 DSL（安全、可预览），再 JS 函数（灵活、需 sandbox）。
7. **插件市场商业模式**：免费 / 付费 / 分账？这会影响计量、发票、publisher 结算。
8. **数据驻留 / 合规**：不同地区 store 是否有数据驻留要求？插件数据放哪个区域？
9. **审核人力**：第三方插件审核需要多少人力？是否接受社区插件？建议先 verified partner。
10. **主题 / 插件边界**：主题负责布局，插件负责 slot 内容；如果插件想改布局怎么办？不允许，或提供更多 slot。
11. **A/B 测试 / 灰度**：插件版本是否支持按 store 百分比灰度？建议支持，但第一版可以白名单。

---

## 8. 参考资料

### EmDash

- [EmDash GitHub Repository](https://github.com/emdash-cms/emdash)
- [EmDash Plugins Overview](https://docs.emdashcms.com/plugins/overview/)
- [Choosing a Plugin Format](https://docs.emdashcms.com/plugins/creating-plugins/choosing-a-format/)
- [The Plugin Manifest](https://docs.emdashcms.com/plugins/creating-plugins/manifest/)
- [Capabilities and Security](https://docs.emdashcms.com/plugins/creating-plugins/capabilities/)
- [Hooks](https://docs.emdashcms.com/plugins/creating-plugins/hooks/)
- [Hook Reference](https://docs.emdashcms.com/reference/hooks/)
- [API Routes](https://docs.emdashcms.com/plugins/creating-plugins/api-routes/)
- [Storage](https://docs.emdashcms.com/plugins/creating-plugins/storage/)
- [Settings](https://docs.emdashcms.com/plugins/creating-plugins/settings/)
- [Block Kit](https://docs.emdashcms.com/plugins/creating-plugins/block-kit/)
- [React Admin Extensions](https://docs.emdashcms.com/plugins/creating-native-plugins/react-admin/)
- [Page Fragments](https://docs.emdashcms.com/plugins/creating-native-plugins/page-fragments/)
- [Plugin Sandbox](https://docs.emdashcms.com/deployment/plugin-sandbox/)
- [Installing Plugins](https://docs.emdashcms.com/plugins/installing/)
- [The Plugin Registry](https://docs.emdashcms.com/plugins/registry/)
- [Bundling and Publishing](https://docs.emdashcms.com/plugins/creating-plugins/publishing/)
- [Architecture (internals)](https://docs.emdashcms.com/contributing/architecture/)

### Cloudflare

- [Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/)
- [Dynamic Workers API Reference](https://developers.cloudflare.com/dynamic-workers/api-reference/)
- [Getting Started with Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/getting-started/)
- [Dynamic Workers Bindings](https://developers.cloudflare.com/dynamic-workers/usage/bindings/)
- [Egress Control](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/)
- [Custom Resource Limits](https://developers.cloudflare.com/dynamic-workers/usage/limits/)
- [Dynamic Workers Platform Limits](https://developers.cloudflare.com/dynamic-workers/platform/limits/)
- [Dynamic Workers Pricing](https://developers.cloudflare.com/dynamic-workers/pricing/)
- [Durable Object Facets](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/)
- [Static Assets for Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/usage/static-assets/)
- [Authentication and Authorization](https://developers.cloudflare.com/dynamic-workers/usage/authentication/)
- [Observability](https://developers.cloudflare.com/dynamic-workers/usage/observability/)
- [Dynamic Workflows](https://developers.cloudflare.com/dynamic-workers/usage/dynamic-workflows/)
- [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
- [RPC (WorkerEntrypoint)](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)
- [Context (ctx.exports / props)](https://developers.cloudflare.com/workers/runtime-apis/context/)
- [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/)
- [Compatibility Flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)
- [@cloudflare/worker-bundler](https://www.npmjs.com/package/@cloudflare/worker-bundler)
- [OpenNext Cloudflare: Custom Worker](https://opennext.js.org/cloudflare/howtos/custom-worker)

---

## 附录 A：一页纸决策表

| 问题 | 决策 |
|---|---|
| 插件运行在哪？ | 独立 `edgecart-plugins` Worker；admin/store 通过 service binding 调用 |
| 第三方插件怎么隔离？ | Dynamic Worker + capability bridge + `globalOutbound: null` 默认 |
| 内部插件怎么办？ | Native / in-process，随平台发版；热路径优先 |
| 商家自定义逻辑？ | L2：per-store Dynamic Worker 或 DO facet；先 DSL 后 JS |
| 插件数据存哪？ | 控制面 D1；插件 KV/collection 先 D1，后 D1/DO facet |
| 插件怎么装？ | Manifest + bundle + 签名 + consent；不可变 release |
| 后台 UI？ | 声明式 Block Kit；内部插件可 native React；复杂第三方用 iframe |
| 前台 UI？ | 声明式 Block（表单 / 展示）+ 沙箱 iframe（聊天 / 富交互） |
| 金额怎么算？ | 插件返回 adjustment；宿主校验、叠加、落账、审计 |
| 同步 hook 怎么跑？ | 串行、固定阶段、每阶段 ≤ 3 个插件、总预算 |
| 异步怎么跑？ | Queues / Workflows；at-least-once + 幂等 |
| 出网怎么管？ | `globalOutbound: null` 默认；需要时走 egress gateway + allowlist + 审计 |
| 怎么计费？ | 低风险插件共享 plugin version ID；高风险 / 商家函数 per-store；监控 distinct DW |
| 先做什么？ | P0 kernel spike → P1 内部插件 → P2 admin UI → P3 storefront UI → P4 registry → P5 商家函数 |

---

## 附录 B：与 EmDash 的对照速查

| EmDash 概念 | edgecart 对应 | 备注 |
|---|---|---|
| `emdash-plugin.jsonc` | `edgecart-plugin.json` | 增加 storefront slots / limits / engines |
| `capabilities` | `capabilities` | 电商能力命名空间 |
| `ctx.content` | `ctx.catalog` / `ctx.cart` / `ctx.orders` | 领域能力，不是通用内容 |
| `ctx.storage` / `ctx.kv` / `ctx.settings` | 同名 | 增加租户前缀 / token |
| `PluginBridge` | `PluginHost` + `EgressGateway` + `PluginTail` | 按能力拆多个 WorkerEntrypoint |
| `Block Kit` | `StorefrontBlock` / `AdminBlock` | 同一套 schema 思路，组件不同 |
| `page:fragments` | 不开放给第三方 | 第三方用 iframe / block |
| `sandboxRunner` | `PluginRunner` | Dynamic Worker / workerd / native |
| registry + Atmosphere | 私有 registry + 发布密钥 | 先不接 AT Protocol |
| 50ms CPU / 30 subrequests | 按 hook 分档 | 同步 20–50ms，异步 5s |
| 256KB bundle | 512KB bundle | 电商逻辑稍多，但保持克制 |

---

## 附录 C：最小可行 Hook 清单（第一版）

如果只想先做一版，建议只实现这些：

1. `cart:calculate`（filter，金额调整建议）
2. `checkout:validate`（policy，拒绝）
3. `order:created`（action，异步）
4. `product:beforeRender`（filter，展示）
5. `storefront:slot`（ui，block + iframe）
6. `admin:page`（ui，Block Kit）
7. `plugin:install` / `plugin:uninstall`（lifecycle）
8. `cron:daily`（cron）

这 8 个 hook 能覆盖大部分电商插件场景，同时把金额、异步、UI、生命周期四条主链路都验证一遍。
