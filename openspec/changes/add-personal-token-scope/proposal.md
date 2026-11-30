# Proposal

## Why

个人令牌（`/demo/access-token/create`）目前只能设置名称和有效期，`chii_oauth_access_tokens.scope` 留空，实际权限由 legacy 解析规则固定为 `read/write:collection` + `read/write:indices`。用户既无法按需收窄令牌权限，也无法为只读客户端或维基工具签发合适范围的令牌；同时创建接口依赖 cookie 会话，却没有 CSRF 校验，只靠 JSON Content-Type 间接挡跨站请求。

## What Changes

- 创建页展示 `lib/scope.ts` 中定义的全部 scope（附 `ScopeDescription` 描述），默认勾选 legacy 默认集合（`read/write:collection`、`read/write:indices`）。
- `POST /demo/access-tokens` 接受可选的 `scope` 字符串数组，按已知 scope 白名单校验并去重后，用 `scopeColumnValue` 写入 `chii_oauth_access_tokens.scope`；省略时写入 legacy 默认集合，空数组写入 `'{}'`。
- 创建接口要求 CSRF token：创建页下发签名 `csrf-secret` cookie，提交时校验 body 中的 `csrf_token`，与现有 OAuth 授权 POST 使用同一套实现。
- 创建接口拒绝 `Sec-Fetch-Site` 存在且不为 `same-origin` 的请求；创建页与创建响应均返回 `Cache-Control: no-store`。
- 创建页的错误与 token 输出改用文本节点写入，不再把服务端返回内容拼进 HTML。
- 修正 `oauth-scopes` spec 中“个人令牌不受 scope 限制”的过时表述。

## Capabilities

### New Capabilities

- `personal-access-tokens`: 个人令牌创建时的 scope 选择、存储格式与创建接口的 CSRF / Fetch Metadata 保护。

### Modified Capabilities

- `oauth-scopes`: “非 OAuth 凭据保持不受限”不再覆盖个人令牌，个人令牌按显式选择的 scope 受限。

## Impact

- 代码：新增 `lib/csrf.ts`；修改 `routes/oauth/index.ts`、`routes/demo/token/index.ts`、`templates/token/create.liquid`、`routes/demo/token/index.test.ts`、`routes/oauth/index.test.ts`。
- 行为：新建个人令牌的权限从固定 legacy 集合变为用户选择；默认勾选保持现有有效权限，旧客户端不传 `scope` 时行为不变。
- 数据：复用已有 `chii_oauth_access_tokens.scope` 列，无数据库迁移；既有 scope 为 `NULL` 的个人令牌仍按 legacy 规则解析，不扩大权限。
- 跨仓库：`bangumi/server` 的 `parseTokenScope` 已按 JSON 对象解析，无需改动。
