# Design

## Context

- `lib/auth/index.ts` 从 `chiiUsers` 构造 `IAuth`，用户信息由 `AuthUser` 缓存在 `auth:v3:user:`，TTL 1 小时；session 鉴权先校验密码再走 `byUserID`，OAuth token 鉴权先缓存 token → userID/scope，再走 `getAuthUser`。
- 邮箱验证状态存放在 `chii_memberfields.email_verified` 与 `email_verify_dateline`；旧站只在登录时用 `FreyaCore::isEmailVerified` 拦截，新版 `/p1/login` 未移植该检查。
- `event/user.ts` 已经在消费 `chii_memberfields` CDC 事件，目前只失效 privacy 与 force-reset-password 缓存。

## Goals / Non-Goals

**Goals:**

- 未验证账号的已登录请求在鉴权层统一返回 403，不依赖任何路由或 handler 的单独检查。
- 邮箱验证状态随现有鉴权用户缓存加载，不增加逐请求数据库查询。
- 旧站完成验证后，通过 CDC 缓存失效让新状态在下一个请求生效。

**Non-Goals:**

- 不修改 Go `bangumi/server`。
- 不修改 `/p1/login` 本身；未验证账号仍可换取 session，但除匿名接口外的请求都会被鉴权层拒绝。
- 不改变旧站、OAuth 授权流程或 token 签发逻辑。
- 不增加数据库迁移或新配置项。

## Decisions

### 在鉴权用户查询中 inner join `chii_memberfields`

`fetchAuthUser` 改为 `chiiUsers` inner join `chiiUserFields`，同时取出 `email_verified` 与 `email_verify_dateline`，在构造 `AuthUser` 时按旧站语义算出布尔值 `emailVerified`，随现有 `auth:v4:user:` 缓存保存。

替代方案是新增独立的 `isEmailVerified()` 查询与缓存；它会在每个请求多一次 Redis 读取，缓存未命中时多一次数据库查询，而且容易漏掉某些鉴权入口。inner join 只影响缓存未命中的那一次查询。

inner join 也把“没有 memberfields 行”的账号视为无效鉴权用户；正常注册流程总会写入该行，因此接受这一约束。

### 在 `userToAuth` 统一拒绝未验证账号

在封禁检查之后增加 `emailVerified` 判断，未验证时抛出 403 `EMAIL_NOT_VERIFIED`。session、OAuth token、旧站 cookie 三条鉴权路径都会经过 `userToAuth`，因此不需要在 `collection.ts`、`subject.ts` 或任何 handler 上挂额外守卫。

替代方案是 Fastify 全局 preHandler；效果相同，但 `userToAuth` 更靠近凭据解析，且能覆盖不经过 HTTP 中间件的内部调用。逐路由 `requireEmailVerified` 已排除：它无法覆盖未来新增的写接口，也容易漏掉“创建收藏”这类副作用路径。

### 沿用旧站验证语义

判定为：`email_verified !== 0 || email_verify_dateline === 0`。旧站把 `email_verified = 0` 且 `email_verify_dateline = 0` 的历史账号视为已验证；新逻辑必须保持一致，否则会误伤大量老账号。`email_verified` 为 2/3/4 的邮箱变更/注销流程状态也按已验证处理，与旧站一致。

### CDC 事件按字段变化失效鉴权缓存

`handleFields` 在 Create/Delete，或 Update 中 `email_verified` / `email_verify_dateline` 发生变化时调用 `invalidateUserCache`。隐私等无关字段更新不触发鉴权缓存失效，避免频繁的资料编辑造成无谓的缓存重建。

token 缓存与 session 缓存只保存 userID/密码，不保存邮箱状态；用户缓存失效后它们会重新读取最新的 `AuthUser`，无需额外失效。

### 缓存 key 升级

`auth:user:` 缓存版本从 v3 升到 v4，避免部署后读到缺少 `emailVerified` 字段的旧结构。token 缓存不需要升级，因为它不保存该字段。

## Risks / Trade-offs

- **所有已登录接口对未验证账号返回 403** → 这是有意的权限收紧；在 proposal 中标记为 BREAKING，并保留旧站历史账号的兼容判定。
- **inner join 使缺少 memberfields 行的账号鉴权失败** → 正常注册流程均会创建该行；异常数据会得到 401 而不是被静默放行。
- **CDC 事件延迟** → 验证完成后到事件被消费前，请求仍可能返回 403；延迟由 Kafka 消费决定，不额外增加轮询。
- **未验证账号仍可登录** → 登录接口返回成功但拿到的凭据无法访问已登录接口；这是“鉴权层统一拒绝”的直接结果，避免在登录 handler 中再维护一套规则。

## Migration Plan

1. 部署代码，无数据库迁移；`auth:v4:user:` 会在冷启动后自然建立。
2. 验证：用未验证测试账号请求任意已登录接口应为 403；在旧站完成验证并等待 CDC 事件后，同一凭据应恢复访问。
3. 回滚只需回退代码；旧缓存版本与数据库内容均无需处理。

## Open Questions

（无。）
