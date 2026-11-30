# request-metadata Specification

## Purpose

定义 HTTP 请求的 request id 与 client IP 如何从网关头派生，保证日志可关联、限流按真实客户端 IP 计数，同时明确信任边界在网关而不是应用进程。

## Requirements

### Requirement: request id 始终非空

应用 SHALL 优先使用 `Cf-Ray`（生产环境 `server.requestIDHeader: cf-ray`）作为 request id；该头缺失或为空时使用非空的 `X-Request-Id`；两者都不可用时生成一个非空且唯一的 request id，日志中不得出现空 request id。

#### Scenario: 存在 Cf-Ray

- **WHEN** 请求带有非空 `Cf-Ray`
- **THEN** `req.id` 等于该值

#### Scenario: Cf-Ray 缺失但 X-Request-Id 非空

- **WHEN** `Cf-Ray` 缺失或为空，且 `X-Request-Id` 非空
- **THEN** `req.id` 等于 `X-Request-Id`

#### Scenario: 两个头都不可用

- **WHEN** `Cf-Ray` 与 `X-Request-Id` 都缺失或为空
- **THEN** `req.id` 是一个新生成的、非空的唯一值，而不是空字符串

#### Scenario: 客户端伪造 Cf-Ray

- **WHEN** 客户端自行构造 `Cf-Ray`
- **THEN** 应用仍按原值使用；request id 只用于日志排查，不作为安全边界，不校验、不拒绝

### Requirement: client IP 来自网关提供的头

应用 SHALL 直接使用配置的 `server.clientIpHeader`（默认 `x-real-ip`）作为 client IP；该头缺失时回退到 socket 对端地址。应用 SHALL NOT 在请求处理层引入 `trustProxy` 或可信代理白名单。

#### Scenario: 网关写入 X-Real-IP

- **WHEN** 请求带有 Caddy 覆盖后的 `X-Real-IP`
- **THEN** `req.ip` 返回该值，登录与 passkey 限流按它计数

#### Scenario: 头缺失

- **WHEN** 请求没有 `X-Real-IP`
- **THEN** `req.ip` 回退到 socket 的 `remoteAddress`

#### Scenario: 绕过网关直连

- **WHEN** 本机或容器进程绕过 Caddy 直连应用端口并伪造 `X-Real-IP`
- **THEN** 应用仍使用该头；信任边界由部署侧保证（端口只暴露给可信来源），该残余风险被接受
