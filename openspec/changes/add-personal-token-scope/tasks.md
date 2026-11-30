# Tasks

## 1. 共享 CSRF 实现

- [x] 1.1 把 `routes/oauth/index.ts` 中的 `CSRF` 类迁移到 `lib/csrf.ts`，OAuth 路由改为引用新模块，保持签名格式、cookie 名和校验语义不变；验证 `pnpm tsc` 通过（`routes/oauth/index.test.ts` 因本地无 MySQL/Redis 未运行）

## 2. 创建页与 scope 选择

- [x] 2.1 修改 `GET /demo/access-token/create`：用 `csrf.newToken` 下发 token，向模板传入 `csrfToken`、全部 scope 与描述、默认勾选集合，并设置 `Cache-Control: no-store`；验证注入请求返回 200 且响应体包含全部 14 个 scope 和默认勾选状态
- [x] 2.2 修改 `templates/token/create.liquid`：渲染 scope 复选框和隐藏的 `csrf_token`，提交时收集选中的 scope、使用 `credentials: 'same-origin'`，错误与令牌改用文本节点写入；验证页面渲染结果包含复选框且不再有 HTML 字符串注入

## 3. 创建接口

- [x] 3.1 修改 `POST /demo/access-tokens`：body 增加必填 `csrf_token` 与可选 `scope` 数组，按 `Scope.properties` 生成的白名单联合类型校验并去重，写入 `scopeColumnValue(...)`；省略时使用 `LegacyDefaultScope()`，空数组写 `'{}'`；校验 CSRF token、拒绝非 `same-origin` 的 `Sec-Fetch-Site`，响应设置 `Cache-Control: no-store`；验证未知 scope 返回 400，未知 scope 不落库
- [ ] 3.2 更新 `routes/demo/token/index.test.ts`：注册 `@fastify/cookie` 并在每个用例先 GET 创建页取得 CSRF token 与 cookie，覆盖选择部分 scope、省略 scope、空 scope、未知 scope、缺失/伪造 CSRF、跨站 `Sec-Fetch-Site` 与正常创建；验证 `pnpm vitest --run routes/demo/token/index.test.ts` 通过（测试已写，待 MySQL 环境运行）

## 4. 集成验证

- [x] 4.1 运行 `pnpm tsc` 与 `pnpm lint`，确认无类型和 lint 错误
- [ ] 4.2 运行 `pnpm test`，确认 OAuth 与个人令牌相关用例通过（需要 MySQL/Redis 测试环境，本地未运行）

## Workflow follow-up

- 评审通过后归档 change，并确认 `openspec/specs/personal-access-tokens/spec.md` 与更新后的 `openspec/specs/oauth-scopes/spec.md` 内容完整。
