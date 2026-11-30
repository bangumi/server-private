# oauth-scopes Specification

## Purpose

定义 OAuth 授权页、授权码与 token 的 scope 来源与解析规则，确保客户端只能拿到自己在 `chii_oauth_clients.scope` 中配置的权限，并与 PHP 旧站的 legacy 兼容语义保持一致。

## Requirements

### Requirement: 授权页使用客户端配置的 scope

`/authorize` 的 GET 与 POST 请求 SHALL 忽略请求参数中的 `scope`，改为按 `chii_oauth_clients.scope` 解析出的 scope 集合展示授权范围并写入授权码。

#### Scenario: 客户端配置了显式 scope

- **WHEN** 客户端 `scope` 列为 `["read:collection","write:collection"]`，用户请求 `/authorize` 并提交授权
- **THEN** 授权页只展示这两个 scope，签发的授权码与最终 token 也只包含这两个 scope

#### Scenario: legacy 客户端

- **WHEN** 客户端 `scope` 列为 `NULL`、空串或 `'null'`
- **THEN** 使用默认 scope 集合：`read/write:collection`、`read/write:indices`、`read/write:relationship`、`read/write:notify`、`read:wiki`、`read/write:user`

#### Scenario: 客户端显式选择空 scope

- **WHEN** 客户端 `scope` 列为 `[]`
- **THEN** 授权页不展示任何读写 scope，签发的 token 不授予任何 scope，且 scope 列写为 `'{}'` 而不是 `NULL`

#### Scenario: 请求的 scope 与客户端配置不同

- **WHEN** 请求参数携带的 `scope` 与客户端配置不一致
- **THEN** 请求参数被忽略，授权页与签发的 token 仍以客户端配置为准

### Requirement: token scope 列的解析

`chii_oauth_access_tokens.scope` 与 `chii_oauth_refresh_tokens.scope` SHALL 按 PHP `AppCore` 语义解析：legacy 列映射为 collection/indices，JSON 数组按显式列表解析，JSON 对象只取值为 `true` 的 scope，未知 scope 一律过滤。

#### Scenario: legacy token 列

- **WHEN** token 的 `scope` 列为 `NULL`、空串或 `'null'`
- **THEN** 该 token 只被授予 `read/write:collection` 与 `read/write:indices`

#### Scenario: JSON 数组列

- **WHEN** token 的 `scope` 列为 `["read:collection","write:wiki","unknown:scope"]`
- **THEN** 该 token 被授予 `read:collection` 与 `write:wiki`，未知 scope 被丢弃

#### Scenario: JSON 对象列

- **WHEN** token 的 `scope` 列为 `{"read:collection":true,"write:wiki":false}`
- **THEN** 该 token 只被授予 `read:collection`

#### Scenario: 无法解析的列

- **WHEN** token 的 `scope` 列是空格分隔的旧格式、非法 JSON 或其他非数组/对象值
- **THEN** 该 token 不获得任何 scope，而不是不受限制

### Requirement: 非 OAuth 凭据保持不受限

个人令牌与站点 cookie session SHALL 继续不受 OAuth scope 限制；只有从 token 列解析出的 OAuth 凭据受 scope 约束。

#### Scenario: cookie session 访问写接口

- **WHEN** 用户通过 cookie session 调用需要 `write:collection` 的接口
- **THEN** 请求被允许，不因 OAuth scope 缺失而被拒绝

### Requirement: token 响应返回实际授予的 scope

`/access_token` 的响应 SHALL 返回实际授予的 scope 列表，空授权返回空字符串；刷新 token 时沿用原 token 的 scope。

#### Scenario: 空授权换取 token

- **WHEN** 授权码对应的 scope 为空
- **THEN** 响应中的 `scope` 为空字符串，且 refresh token 刷新后仍为空

#### Scenario: 刷新 legacy token

- **WHEN** 使用 legacy scope 列的 refresh token 刷新
- **THEN** 新 token 的 scope 为 collection/indices，而不是不受限制
