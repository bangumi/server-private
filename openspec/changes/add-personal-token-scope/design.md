# Design

## Context

- 个人令牌由 `routes/demo/token/index.ts` 创建，走 `/demo` 下的 cookie session 认证；插入行时没有写 `scope`，列为 `NULL`。
- `lib/auth/index.ts` 的 `byToken` 对包括个人令牌在内的所有 token 行调用 `parseScopeColumn`，所以 `NULL` 目前被解析为 `LegacyDefaultScope()`（collection/indices），而不是“不受限”。
- `lib/scope.ts` 已有 `Scope`、`ScopeDescription`、`LegacyDefaultScope()`、`scopeColumnValue()`，写接口通过 `requireScope()` 读取解析后的 `IAuth.scope`。
- `routes/oauth/index.ts` 已实现签名 cookie + body token 的 `CSRF` 类，用于 `/authorize` POST；`/demo` 路由没有复用。
- OAuth 授权页用 `requireAuthorizationNavigation` 检查 Fetch Metadata，是因为它必须是顶层导航；创建令牌是 `fetch` 请求，不能套用同一规则。

## Goals / Non-Goals

**Goals:**

- 用户可以在创建个人令牌时选择 scope，服务端按同一份 scope 定义校验并持久化。
- 创建接口在 cookie 会话下具备 CSRF 与跨站请求防护。
- 默认行为与现有个人令牌的有效权限一致。

**Non-Goals:**

- 不修改 `parseScopeColumn` / `LegacyDefaultScope` 的解析语义，也不为既有无 scope 令牌扩大权限。
- 不引入新的 scope 名称或调整 `requireScope` 的覆盖范围。
- 不在令牌列表页展示 scope，也不提供令牌编辑功能。
- 不改变 OAuth `/authorize` 的 scope 来源和 CSRF 行为。

## Decisions

### 复用现有 scope 定义与存储格式

创建页直接遍历 `Scope.properties`，描述取 `ScopeDescription`；提交后的 scope 集合用 `scopeColumnValue()` 写成 `{"<scope>":true}`，与 OAuth token 共用 `parseScopeColumn` 的解析路径。替代方案是为个人令牌单独定义一套权限名称，但那会与 `requireScope` 的白名单脱节，也会让 Go 服务需要理解第二套格式，因此不采用。

### 请求体使用字符串数组，服务端白名单校验

`scope` 在请求体中是可选字符串数组，因为 HTML checkbox 天然产生重复字段，前端只需收集选中值。TypeBox 的联合类型由 `Scope.properties` 的键生成，未知 scope 直接 400，而不是静默过滤——静默过滤会让拼写错误表现为“权限更小”且没有任何反馈。数组在服务端去重后写入。

替代方案是请求体直接传 `{"read:collection": true}` 对象：与存储格式一致，但客户端要自己拼布尔对象，服务端仍然需要对键做白名单校验，没有额外收益。

### 省略 scope 时默认 legacy 集合

不传 `scope` 时使用 `LegacyDefaultScope()`，与当前 `NULL` 列被解析出的权限一致，保证已有调用方和默认表单行为不变。显式传空数组则写 `'{}'`，表示用户主动选择零权限；这两种情况在 `parseScopeColumn` 中已经能区分。

### 空 scope 写成 `'{}'`，不写 `'[]'`

`scopeColumnValue([])` 已经产出 `'{}'`，它与 `'[]'` 在 PHP `parseStoredOAuthScopes` 和本站 `parseScopeColumn` 中都解析为空集合。保持对象格式的原因是 Go 的 `parseTokenScope` 直接反序列化到 `map[string]bool`：空数组碰巧等价，但任何非空数组都会 unmarshal 失败并被当成无 scope。对象是当前唯一的写入格式，OAuth token 也由同一个 `scopeColumnValue` 写入；个人令牌再引入数组会让同一列出现两种表示并被迫在读取方兼容。

### 抽取并复用 CSRF 实现

把 `routes/oauth/index.ts` 中的 `CSRF` 类原样移到 `lib/csrf.ts`，OAuth 路由与个人令牌路由共同引用。它是签名 double-submit cookie：cookie 由 `@fastify/cookie` 签名，token 内嵌 `userID:` 前缀，校验时同时比对 cookie 与签名。

替代方案一：只依赖会话 cookie 的 `SameSite=lax`。但 `@fastify/cookie` 的会话 cookie 只覆盖本站会话，`legacySessionAuth` 还会读取 PHP 旧站设置的 `chii_auth`，其属性不由本仓库控制，因此不能作为唯一防线。替代方案二：在两个路由各写一份 CSRF 校验，会带来实现漂移，因此不采用。

### 创建接口的 Fetch Metadata 规则

请求携带 `Sec-Fetch-Site` 时，只接受 `same-origin`；缺失该头时继续依赖 CSRF token。这样既拒绝浏览器的跨站/同站子域请求，也兼容 curl、集成测试和旧客户端——与 OAuth 授权页对缺失 Fetch Metadata 的容忍保持一致。不检查 `Sec-Fetch-Mode`/`Sec-Fetch-Dest`，因为合法的创建请求是 `cors`/`same-origin` + `empty`，用它们做白名单只会误伤不同浏览器的取值。

### 创建页与响应的缓存与输出

创建页和创建响应都设置 `Cache-Control: no-store`，避免带 CSRF token 的页面或新令牌被缓存。模板中的错误信息和令牌改用文本节点写入（jQuery 的 `.text()`），不再把服务端响应拼进 HTML 字符串，顺带消除当前错误处理里的 HTML 注入面。

## Risks / Trade-offs

- **新令牌权限变小是用户主动选择的结果**：默认勾选 legacy 集合，用户取消勾选即主动收窄；`requireLogin` / `requirePermission` 仍然先执行，scope 只能限制、不能提权。
- **既有个人令牌不回溯**：scope 列为 `NULL` 的旧令牌继续按 collection/indices 解析。若要按新选择迁移，需要单独的数据迁移，不在本次范围。
- **CSRF token 要求先 GET 创建页**：浏览器流程自然满足；纯 API 客户端如果直接 POST 会失败。该接口本来就是 demo 页面的一部分，可接受。
- **`csrf-secret` cookie 的 `secure: true`**：与现有 OAuth 流程一致，生产由网关提供 TLS；本地 `localhost` 被浏览器视为安全上下文，不受影响。
- **`scope` 列长度**：全部 14 个 scope 序列化后远小于 `varchar(4000)`，无需改列。

## Migration Plan

1. 部署代码，无数据库迁移。
2. 旧代码仍能解析新令牌写入的 JSON 对象格式；新代码对旧 `NULL` 行保持 legacy 语义，可安全滚动发布。
3. 回滚只需回退代码；已创建令牌的 scope 列保持可解析。

## Open Questions

（无。）
