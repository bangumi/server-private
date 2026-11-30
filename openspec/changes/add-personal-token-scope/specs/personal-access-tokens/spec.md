# Spec Delta

## Purpose

定义个人令牌创建时的 scope 选择与持久化规则，以及创建接口在 cookie 会话下的跨站请求保护，使用户可以按需签发权限更小的长期令牌。

## ADDED Requirements

### Requirement: 创建页展示可选 scope

`/demo/access-token/create` SHALL 展示 `lib/scope.ts` 中定义的全部 scope 及其中文描述，并默认勾选 legacy 默认集合（`read/write:collection`、`read/write:indices`）。

#### Scenario: 展示全部已知 scope

- **WHEN** 已登录用户打开个人令牌创建页
- **THEN** 页面列出 `Scope` 中的 14 个 scope，每个都带有对应的 `ScopeDescription` 描述

#### Scenario: 默认勾选 legacy 集合

- **WHEN** 用户首次打开创建页且未做任何修改
- **THEN** `read:collection`、`write:collection`、`read:indices`、`write:indices` 处于勾选状态，其余 scope 未勾选

### Requirement: 创建接口保存显式 scope

`POST /demo/access-tokens` SHALL 接受可选的 `scope` 字符串数组，只接受已知 scope，去重后用 `scopeColumnValue` 写入 `chii_oauth_access_tokens.scope`；未提供 `scope` 时使用 legacy 默认集合，空数组写入 `'{}'`。

#### Scenario: 选择部分 scope

- **WHEN** 请求体包含 `scope: ["read:collection", "write:wiki"]`
- **THEN** 新令牌的 scope 列为 `{"read:collection":true,"write:wiki":true}`，使用该令牌的请求只获得这两个 scope

#### Scenario: 省略 scope 参数

- **WHEN** 请求体不包含 `scope` 字段
- **THEN** 新令牌的 scope 列写入 legacy 默认集合，与本次变更前创建的个人令牌有效权限一致

#### Scenario: 显式选择空 scope

- **WHEN** 请求体包含 `scope: []`
- **THEN** scope 列写为 `'{}'`，新令牌不获得任何 scope，而不是回落到 legacy 默认集合

#### Scenario: 未知 scope

- **WHEN** 请求体包含不在 `Scope` 定义中的 scope 名称
- **THEN** 接口返回 400，不创建令牌

### Requirement: 创建接口要求 CSRF token

创建页 SHALL 下发与当前用户绑定的签名 CSRF token 和同名 cookie；`POST /demo/access-tokens` SHALL 校验请求体中的 `csrf_token` 与该 cookie，校验失败时 MUST NOT 创建令牌。创建页与创建响应 SHALL 返回 `Cache-Control: no-store`。

#### Scenario: 缺少或伪造 CSRF token

- **WHEN** 创建请求缺少 `csrf_token`，或 token 与签名 cookie 不一致，或 token 属于其他用户
- **THEN** 接口返回 400，数据库中不新增令牌

#### Scenario: 正常创建流程

- **WHEN** 用户从创建页取得 token 并在同一会话中提交 `csrf_token`
- **THEN** 接口返回 200 和新令牌，响应头包含 `Cache-Control: no-store`

### Requirement: 创建接口拒绝跨站 fetch

`POST /demo/access-tokens` SHALL 在请求携带 `Sec-Fetch-Site` 且值不是 `same-origin` 时返回 403；请求未携带该头时由 CSRF token 提供保护。

#### Scenario: 跨站请求

- **WHEN** 请求头包含 `Sec-Fetch-Site: cross-site` 或 `Sec-Fetch-Site: same-site`
- **THEN** 接口返回 403，不创建令牌

#### Scenario: 同源 fetch

- **WHEN** 请求头包含 `Sec-Fetch-Site: same-origin`，且 CSRF token 校验通过
- **THEN** 接口正常创建令牌
