# Design

## Context

- `lib/scope.ts` 目前把 token 列的 `NULL` / 空串 / 空格分隔 / JSON 数组都解析为 `null`，`hasScope` 对 `null` 直接放行；`IAuth.scope` 同时用 `null` 表示个人令牌与 cookie session 的不受限状态。
- `routes/oauth/index.ts` 的 `parseScope` 只解析请求参数，`/authorize` 已 `select()` 出整行 client，但没有使用 `client.scope`。
- PHP 旧站语义见 `AppCore::getClientOAuthScopes`、`AppCore::parseStoredOAuthScopes`、`OAuthScopeStorage`：legacy client 使用 `getDefaultOAuthScopes()`，legacy token 使用 `getLegacyOAuthScopes()`，未知 scope 过滤，空授权写 `read:profile`。
- 仓库此前没有 OpenSpec 主 spec，本次新建 `oauth-scopes` capability。

## Goals / Non-Goals

**Goals:**

- 授权页与签发的 token 只包含 `chii_oauth_clients.scope` 配置的 scope。
- token 列解析与 PHP 对齐，legacy token 收紧到 collection/indices。
- 解析结果始终是显式 scope 数组，未知 scope 不授予任何权限。

**Non-Goals:**

- 不修改 Go 服务 `bangumi/server` 的 `parseTokenScope`，跨仓库对齐另行处理。
- 不引入 PHP 的 `read:profile` identity 标记。
- 不改变个人令牌、cookie session 的 `scope: null` 语义。
- 不修改 OAuth 客户端的创建/编辑流程。

## Decisions

### 用两个解析函数区分 client 列与 token 列

新增 `parseClientScopeColumn(raw)` 与调整后的 `parseScopeColumn(raw)`，二者共用“显式格式”解析逻辑：

- legacy 判定与 PHP 一致：`raw == null || raw === '' || raw === 'null'`。
- `parseClientScopeColumn` 的 legacy 结果 = `Object.keys(EpochDefaultScope())`（等价 PHP `getDefaultOAuthScopes()`）。
- `parseScopeColumn` 的 legacy 结果 = 新增的 `LegacyDefaultScope()`，即 `read/write:collection` + `read/write:indices`（等价 PHP `getLegacyOAuthScopes()`）。
- 非 legacy：`JSON.parse` 后，数组按元素、对象按值为 `true` 的键收集，再用 `Scope.properties` 过滤未知项；解析失败或其他类型返回 `[]`。空格分隔的旧格式因此自然落入空集合，与 PHP 一致。

替代方案是保留 `null` 表示 legacy，再由调用方决定放宽范围；但这会继续把“空列”与“不受限”混在一起，无法表达 legacy token 的 collection/indices 集合，因此不采用。

### `TokenScope` 类型保留 `null`，但 `parseScopeColumn` 不再返回 `null`

`IAuth.scope` 的 `null` 继续只表示“非 OAuth 凭据不受限”（个人令牌、cookie session），由 `userToAuth` 的默认参数产生。所有从 OAuth token 列解析出的值都是数组，`hasScope` 的 `null` 分支只服务非 OAuth 凭据。

### `/authorize` 完全忽略请求 scope

GET 与 POST 都改为 `parseClientScopeColumn(client.scope)`，删除 `parseScope` 函数与模板里的隐藏 `scope` 输入；授权码在 redis 中保存解析后的数组。这样 GET 展示的范围、POST 写入授权码的范围和最终 token 的范围来自同一来源，避免二次解析漂移。

### 空授权写 `'{}'`，不写 `read:profile`

`scopeColumnValue([])` 已经产生 `'{}'`，Go 的 `parseTokenScope` 与 `parseScopeColumn` 都把它解析为空数组；`read:profile` 不在 `Scope` 定义内，写入后会被两端过滤成空集合，没有额外语义。保持 `'{}'` 可以避免在两端引入一个只有 PHP 认识的标记。

### 授权范围展示沿用 `scopeMessage`

`scopeMessage` 只处理已知 scope，解析阶段已经过滤未知项，因此不需要额外改动。

## Risks / Trade-offs

- **legacy token 权限收紧**：scope 列为 `NULL` 的 token 从完全放行变为 collection/indices。这类 token 由 PHP 签发时 PHP 本来就只授予 collection/indices，因此对齐后不会比旧站更严格；仍可能影响依赖旧 `server-private` 宽松行为的客户端 → 在发布说明中标注为 BREAKING。
- **auth 缓存残留**：`lib/auth/index.ts` 的 `auth:v5:token:` 缓存最长保存 24 小时，部署后可能继续返回旧的 `null` scope → 将缓存 key 升级为 `auth:v6:token:`。
- **请求 scope 被忽略**：客户端传入与配置不一致的 scope 时不会报错，而是静默使用配置值。这与 PHP 一致，但需要在 spec/测试中固定该行为。
- **JSON 数组与对象两种格式共存**：数组是旧版本写入格式，对象是当前格式，解析逻辑需要同时覆盖 → 用单元测试覆盖两种格式和未知 scope 过滤。

## Migration Plan

1. 部署代码，无需数据库迁移。
2. 部署后缓存 key 版本变化使旧 scope 缓存失效，首次请求重新从数据库解析。
3. 回滚只需回退代码；数据库中的 scope 列格式未改变。

## Open Questions

（无。Go 侧对齐已明确列为 Non-Goal。）
