# Tasks

## 1. Request ID fallback

- [x] 1.1 新增 `lib/request-id.ts`，实现 `generateRequestId(headers)`：`x-request-id` 为非空字符串时原样返回，否则返回 `dummy-prod-<uuid>`；在 `bin/main.ts` 的 production/stage 分支使用它，验证 `pnpm tsc` 通过
- [x] 1.2 新增 `lib/request-id.test.ts`，覆盖非空 header、空字符串、缺失 header、非字符串值；验证 `pnpm vitest --run lib/request-id.test.ts` 通过
- [x] 1.3 确认 `requestIdHeader: cf-ray` 与 Caddy 的 `X-Request-Id` 行为未改：`Cf-Ray` 非空时 Fastify 直接使用它，缺失时才进入 fallback；通过读取 `lib/server.ts`、deploy `config.private.yaml` 与单元测试确认

## 2. Verification

- [x] 2.1 运行 `pnpm tsc` 与 `pnpm lint`，确认无类型与 lint 错误
- [ ] 2.2 如测试环境（MySQL/Redis）可用，运行 `pnpm test`，确认没有其他回归

## Workflow follow-up

- Review 并归档 change。
- 归档后同步更新 `server-private` 安全审计文档：request-id finding 标记已修复，client-ip finding 标记接受风险。
