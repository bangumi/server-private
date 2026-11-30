# Proposal

## Why

server-private 的鉴权链路从未读取 `chii_memberfields.email_verified`，邮箱验证只在旧 PHP 站的登录环节生效。未验证邮箱的账号只要持有有效的 session 或 OAuth token，就可以调用写接口收藏条目、角色、人物和目录；新版 `/p1/login` 也不检查验证状态，未验证账号可以直接登录。

## What Changes

- 鉴权用户信息通过 `chii_memberfields` inner join 一并加载邮箱验证状态，`IAuth` 增加 `emailVerified` 字段。
- 所有已登录请求在构建 `IAuth` 时统一校验：未验证邮箱直接返回 403 `EMAIL_NOT_VERIFIED`，不再按 handler 或路由逐个判断。
- 沿用旧站 `FreyaCore::isEmailVerified` 语义：`email_verified !== 0` 或 `email_verify_dateline === 0` 视为已验证；`email_verified === 0` 且 `email_verify_dateline !== 0` 视为未验证。
- 用户鉴权缓存的 key 版本升级，避免读到不带 `emailVerified` 的旧缓存。
- `chii_memberfields` 的 CDC binlog 事件在 `email_verified` / `email_verify_dateline` 变化（含 Create/Delete）时使对应用户的鉴权缓存失效。
- **BREAKING**：未验证邮箱的账号将无法再通过 server-private 调用任何需要登录的 API。

## Capabilities

### New Capabilities

- `account-email-verification`: 邮箱验证状态如何从数据库进入鉴权结果，以及未验证账号访问新版 API 的权限边界与缓存一致性要求。

### Modified Capabilities

（无。）

## Impact

- 代码：`lib/auth/index.ts`（`IAuth`、`fetchAuthUser`、`userToAuth`、错误定义、缓存版本）、`event/user.ts`（CDC 失效）、`drizzle/schema.ts`（补 `email_verified` / `email_verify_dateline` 列）。
- 行为：未验证账号的所有已登录 API 请求返回 403；通过旧站验证后，CDC 最多在事件处理完成后立即恢复访问，不再等待缓存 TTL。
- 兼容性：旧站在 `email_verify_dateline` 为空时把账号当作已验证，新逻辑保持一致，避免历史账号被误伤。
- 数据库：无迁移，仅读取现有列。
- 其他 API：Go `bangumi/server` 不在本仓库范围，本次不改动。
