# account-email-verification Specification

## Purpose

定义邮箱验证状态如何从数据库进入新版 API 鉴权、未验证账号的权限边界，以及验证状态变化后通过 CDC 使缓存及时失效的一致性要求。

## Requirements

### Requirement: 未验证邮箱的账号禁止访问已登录 API

当账号的邮箱验证状态为未验证时，任何携带该账号 session 或访问令牌的 API 请求 SHALL 返回 403 `EMAIL_NOT_VERIFIED`，与具体路由和 handler 无关。

#### Scenario: 未验证账号收藏条目

- **WHEN** 未验证邮箱的账号携带 session 调用 `PUT /p1/collections/subjects/:subjectID`
- **THEN** 返回 403，错误码为 `EMAIL_NOT_VERIFIED`，且不写入收藏

#### Scenario: 未验证账号访问只读接口

- **WHEN** 未验证邮箱的账号携带 session 调用任意已登录可访问的 GET 接口
- **THEN** 同样返回 403 `EMAIL_NOT_VERIFIED`

#### Scenario: 匿名请求

- **WHEN** 请求不带 session 或访问令牌
- **THEN** 不受邮箱验证检查影响，按接口原有匿名权限处理

#### Scenario: 已验证账号

- **WHEN** 已验证邮箱的账号调用需要登录的接口
- **THEN** 正常通过鉴权，行为与改动前一致

### Requirement: 邮箱验证状态与旧站语义一致

鉴权 SHALL 使用旧站 `FreyaCore::isEmailVerified` 的判定：`email_verified` 非 0，或 `email_verify_dateline` 为 0 时视为已验证；仅当 `email_verified` 为 0 且 `email_verify_dateline` 非 0 时视为未验证。

#### Scenario: 历史账号

- **WHEN** 账号的 `email_verified = 0` 且 `email_verify_dateline = 0`
- **THEN** 视为已验证，不被新检查拦截

#### Scenario: 等待验证的新账号

- **WHEN** 账号的 `email_verified = 0` 且 `email_verify_dateline` 非 0
- **THEN** 视为未验证，返回 403 `EMAIL_NOT_VERIFIED`

#### Scenario: 非 0 验证状态

- **WHEN** 账号的 `email_verified` 为 1、2、3 或 4
- **THEN** 视为已验证，与旧站一致

### Requirement: 验证状态变更后权限及时生效

`chii_memberfields` 的邮箱验证字段发生变化时，系统 SHALL 使该用户的鉴权缓存失效，使新的验证状态在下一次 API 请求生效，不需要等待缓存 TTL。

#### Scenario: 旧站完成邮箱验证

- **WHEN** 用户在旧站完成邮箱验证，`chii_memberfields` 更新并产生 CDC 事件
- **THEN** 事件处理完成后，该账号的已登录 API 请求不再返回 `EMAIL_NOT_VERIFIED`

#### Scenario: 无关的 memberfields 更新

- **WHEN** `chii_memberfields` 更新但 `email_verified` 与 `email_verify_dateline` 均未变化
- **THEN** 无需因邮箱状态使鉴权缓存失效
