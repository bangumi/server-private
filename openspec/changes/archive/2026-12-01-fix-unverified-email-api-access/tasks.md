# Tasks

## 1. 鉴权层拒绝未验证账号

- [x] 1.1 在 `drizzle/schema.ts` 的 `chiiUserFields` 中补上 `email_verified` 与 `email_verify_dateline` 列，运行 `pnpm exec tsc --noEmit` 确认通过
- [x] 1.2 `lib/auth/index.ts` 的 `IAuth` / `AuthUser` 增加 `emailVerified`，`fetchAuthUser` 通过 inner join `chiiUserFields` 读取两个字段并按旧站语义计算，缓存 key 升到 `auth:v4:user:`；运行 `pnpm exec tsc --noEmit` 确认通过
- [x] 1.3 新增 `EMAIL_NOT_VERIFIED`（403）错误，在 `userToAuth` 的封禁检查之后拒绝未验证账号；运行 `pnpm exec tsc --noEmit` 确认通过
- [ ] 1.4 新增回归测试：把测试账号的 `email_verified` 设为 0、`email_verify_dateline` 设为非 0，断言 `byUserID()` 以 `EMAIL_NOT_VERIFIED` 拒绝；运行 `pnpm exec vitest --run lib/auth/index.test.ts`（需要 MySQL/Redis，本机未运行）
- [x] 1.5 移除 `routes/hooks/pre-handler.ts` 的 `requireEmailVerified` 以及 `routes/private/routes/collection.ts`、`routes/private/routes/subject.ts` 中的逐路由引用，恢复 `IAuth` 构造改为直接在测试中注入 `emailVerified` 的写法；运行 `pnpm exec eslint -c eslint.config.mjs` 确认通过

## 2. CDC 缓存一致性

- [x] 2.1 `event/user.ts` 的 `handleFields` 在 Create/Delete 或 `email_verified` / `email_verify_dateline` 变化时调用 `invalidateUserCache`，无关字段更新不失效；运行 `pnpm exec tsc --noEmit` 确认通过
- [ ] 2.2 更新 `tests/event/user.spec.ts`：CDC 事件后 `byUserID()` 从已验证变为 `EMAIL_NOT_VERIFIED`；运行 `pnpm exec vitest --run tests/event/user.spec.ts`（需要 MySQL/Redis，本机未运行）

## 3. 验证

- [x] 3.1 运行 `pnpm exec tsc --noEmit`、`pnpm exec eslint -c eslint.config.mjs`、Prettier 检查全部通过
- [ ] 3.2 在 MySQL/Redis 可用的环境运行受影响的 vitest 用例，确认未验证账号的已登录请求返回 403、验证后缓存失效并恢复访问；若环境不可用，在交付说明中明确记录未验证项（本机无 MySQL/Redis）

## Workflow follow-up

- Review 并归档 change。
