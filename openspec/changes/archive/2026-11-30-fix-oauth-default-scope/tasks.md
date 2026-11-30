# Tasks

## 1. scope 解析

- [x] 1.1 在 `lib/scope.ts` 增加 `LegacyDefaultScope()` 与共享的显式格式解析逻辑，并实现 `parseClientScopeColumn`；验证 `pnpm vitest --run lib/scope.test.ts` 通过
- [x] 1.2 调整 `parseScopeColumn`：legacy 列返回 collection/indices，JSON 数组/对象按显式列表解析并过滤未知 scope，空格分隔与非法内容返回空数组；验证 `lib/scope.test.ts` 覆盖这些分支
- [x] 1.3 将 `lib/auth/index.ts` 的 token 缓存 key 从 `auth:v5:token:` 升级到 `auth:v6:token:`，验证部署后不会复用旧的 `null` scope 缓存

## 2. 授权流程

- [x] 2.1 修改 `/authorize` GET：删除请求 scope 解析，改用 `parseClientScopeColumn(client.scope)` 生成展示范围，验证页面只展示客户端配置的 scope
- [x] 2.2 修改 `/authorize` POST：改用客户端配置的 scope 写入 redis 授权码，忽略请求体 scope，并移除模板中的隐藏 `scope` 输入；验证签发的 token scope 与授权页一致
- [ ] 2.3 更新 `routes/oauth/index.test.ts` 覆盖显式 scope、legacy client 与空 scope 三种客户端配置，验证 `pnpm vitest --run routes/oauth/index.test.ts` 通过

## 3. 验证

- [x] 3.1 运行 `pnpm tsc` 与 `pnpm lint`，确认无类型与 lint 错误
- [ ] 3.2 运行 `pnpm test`（需要 MySQL/Redis 测试环境），确认 scope 相关用例与既有 OAuth 用例通过

## Workflow follow-up

- 归档 change 并在归档后检查 `openspec/specs/oauth-scopes/spec.md` 内容完整。
