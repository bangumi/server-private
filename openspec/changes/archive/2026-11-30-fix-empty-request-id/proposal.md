# Proposal

## Why

生产环境的 request id 依赖 `Cf-Ray`，但非 Cloudflare 入口（镜像站直连、内部请求）没有这个头；Caddy 会把 `X-Request-Id` 写成空字符串，而 `genReqId` 的 `??` 不会对空字符串 fallback，最终 `req.id` 为空，日志无法关联同一次请求。

客户端 IP 的信任边界已经在 Caddy：`trusted_proxies` + `client_ip_headers CF-Connecting-IP` 计算出真实客户端 IP，再用 `header_up X-Real-IP {client_ip}` 覆盖。应用侧直接使用该头即可，不需要也不应该在 Fastify 里再实现一套代理信任逻辑。

## What Changes

- 新增 `request-metadata` capability，固定 request id 与 client IP 的来源和信任边界。
- `genReqId` 对 `X-Request-Id` 做非空判断，空值回退到运行时生成的 UUID，保证 request id 永不为空。
- 生产环境仍通过 `server.requestIDHeader: cf-ray` 优先使用 `Cf-Ray`；`Cf-Ray` 可被伪造这一点接受，request id 仅用于日志排查，不作为安全边界。
- client IP 继续直接读取 Caddy 覆盖后的 `X-Real-IP`，不启用 Fastify `trustProxy`，不增加可信代理白名单配置。
- 不改 Caddyfile 与 deploy 的 `config.private.yaml`。
- **BREAKING**：无。

## Capabilities

### New Capabilities

- `request-metadata`: HTTP 请求的 request id 与 client IP 如何从网关头派生，以及这些值是否作为安全边界。

### Modified Capabilities

（无。）

## Impact

- 代码：`bin/main.ts` 的 `genReqId`；为避免入口文件难以测试，可能提取一个小的 request id 生成函数并补充单元测试。
- 部署：无 Caddyfile / `config.private.yaml` 变更。
- 行为：`Cf-Ray` 存在时 request id 不变；缺失时从空字符串变为生成的 UUID。
- 安全：接受 `Cf-Ray` 伪造与绕过 Caddy 直连的残余风险，信任边界写入 capability spec。
