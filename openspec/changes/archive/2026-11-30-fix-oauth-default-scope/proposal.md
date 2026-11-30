# Proposal

## Why

OAuth 客户端在 `/authorize` 省略 `scope` 时，`server-private` 会把 `EpochDefaultScope()` 的全部写权限授予该客户端，而不是使用 `chii_oauth_clients.scope` 中保存的授权范围。这既让未申请写权限的客户端拿到全部写权限，也让授权页展示的范围与客户端实际配置不一致；同时 token 列里的空 scope 被当成“不受限制”，与 PHP 旧站对 legacy token 的收紧行为不一致。

## What Changes

- `/authorize`（GET 与 POST）不再读取请求中的 `scope`，改为按 PHP `AppCore` 语义解析 `chii_oauth_clients.scope`：legacy client（`NULL` / `''` / `'null'`）使用默认 scope 集合，JSON 数组按显式列表解析，空数组保持为空。
- `parseScopeColumn` 对齐 PHP：legacy token 列映射为 `read/write:collection` + `read/write:indices`，JSON 数组按显式列表解析，JSON 对象只取 `true` 并过滤未知 scope；不再用 `null` 表示“不受限”，空格分隔的旧格式不再放行。
- **BREAKING**：scope 列为空的既有 OAuth token 从“完全放行”收紧为 collection/indices；这类 token 由 PHP 旧站签发时，PHP 侧本来就只授予 collection/indices，因此对齐后不会比旧站更严格。
- 空授权结果继续写成 `'{}'`，不引入 PHP 内部的 `read:profile` 标记：`server-private` 与 Go 的 `parseTokenScope` 都不认识该 scope，空对象已能与 legacy 的 `NULL` 区分。
- 补充 `lib/scope.ts` 与 `/authorize` 的回归测试。

## Capabilities

### New Capabilities

- `oauth-scopes`: OAuth 授权页与 token 的 scope 来源、legacy 兼容解析和未知 scope 过滤规则。

### Modified Capabilities

（无：仓库此前没有已归档的 OpenSpec spec。）

## Impact

- 代码：`lib/scope.ts`、`routes/oauth/index.ts`、`lib/scope.test.ts`、`routes/oauth/index.test.ts`。
- 行为：授权页展示与签发的 scope 改为客户端配置；legacy token 的权限收紧。
- 跨仓库：Go 服务 `bangumi/server` 的 `parseTokenScope` 需另行评估，本次不改动；两端都按 JSON 对象解析时行为一致。
- 不影响个人令牌与 cookie session：它们仍使用 `scope: null` 表示不受限，不经过 `parseScopeColumn`。
