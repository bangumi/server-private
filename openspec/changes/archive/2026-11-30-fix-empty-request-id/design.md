# Design

## Context

- 生产环境 `deploy/config.private.yaml` 配置 `server.requestIDHeader: cf-ray`，Fastify 在 `Cf-Ray` 非空时直接使用它，只有缺失/为空时才调用 `genReqId`。
- Caddy 的 `(proxy-headers)` 用 `header_up X-Request-Id {header.CF-Ray}` 把同一个值写给上游；`Cf-Ray` 缺失时写空字符串。`bin/main.ts` 的 `genReqId` 用 `??` 读取 `X-Request-Id`，空字符串不会 fallback，导致 `req.id` 为空。
- Caddy 通过全局 `trusted_proxies`（Cloudflare + `192.168.165.190`）和 `client_ip_headers CF-Connecting-IP` 计算真实客户端 IP，再用 `header_up X-Real-IP {client_ip}` 覆盖；`lib/server.ts` 的 `ip` getter 直接读取该头，没有 `trustProxy`。
- 现有 OpenSpec spec 只有 `oauth-scopes`，本 change 新建 `request-metadata`。

## Goals / Non-Goals

**Goals:**

- `Cf-Ray` 存在时 request id 行为完全不变。
- `Cf-Ray` 缺失时 request id 不再为空，且可以在入口文件之外做单元测试。
- 明确 client IP 的信任边界在 Caddy，应用不引入第二套代理信任配置。

**Non-Goals:**

- 不启用 Fastify `trustProxy`，不增加可信代理白名单。
- 不修改 Caddyfile、deploy 配置或 Caddy 的 `X-Request-Id` 行为。
- 不校验或清洗 `Cf-Ray` / `X-Real-IP`；伪造风险已接受。
- 不改变 `X-Request-Id` 响应头、日志字段结构或限流 key 规则。

## Decisions

### 保留 `Cf-Ray` 作为生产 request id 的首选

继续依赖 Fastify `requestIdHeader: cf-ray`，不改成 Caddy 生成 UUID。这样 Cloudflare 日志和应用的 request id 可以直接对齐，也符合“可伪造但只用于 debug”的定位。

替代方案是让 Caddy 用 `{http.request.uuid}` 生成 id 并让应用读 `X-Request-Id`；这会丢失与 Cloudflare 的直接关联，且需要同时改 deploy 配置，因此不采用。

### fallback 只处理“空值”，不做格式校验

`genReqId` 接受任何非空字符串 `X-Request-Id`，空值/缺失/非字符串时生成 `dummy-prod-<uuid>`。不使用 `??`，因为它把空字符串当成有效值；也不引入长度或字符白名单，因为 request id 不是安全边界。

### 把 fallback 提取成可测试的小函数

在 `lib/request-id.ts` 提供 `generateRequestId(headers)`，`bin/main.ts` 的 production/stage 分支调用它。这样回归测试不需要启动 Fastify 或加载 `bin/main.ts`，也不会把入口文件的副作用带进测试。

替代方案是保留内联 `genReqId` 并只做手工验证；无法为这个 bug 写“先失败后通过”的回归测试，因此不采用。

### client IP 维持现状

`lib/server.ts` 继续读取 `server.clientIpHeader`，不启用 `trustProxy`。Caddy 已经保证该头是真实客户端 IP；启用 `trustProxy` 需要知道 Docker 端口映射后应用实际看到的对端地址（userland proxy 下是 infra 网桥网关），配置错误会让所有请求共享同一个限流 key，风险高于收益。

## Risks / Trade-offs

- **`Cf-Ray` 伪造** → request id 可被污染，但只影响日志排查；在 spec 中明确它不是安全边界。
- **绕过 Caddy 直连应用端口** → 可伪造 `X-Real-IP` 绕过登录/passkey 限流；部署侧把端口绑定在 `127.0.0.1`，该残余风险接受。
- **fallback id 格式变化** → 非 Cloudflare 入口的 request id 从空字符串变成 `dummy-prod-<uuid>`，查询日志时需要接受两种格式。
- **提取 helper 增加一个文件** → 换来可单元测试的 fallback；函数只做 header 读取和 UUID 生成，不引入新依赖。

## Migration Plan

1. 部署代码，无需数据库或配置迁移。
2. 验证：`Cf-Ray` 存在的请求 request id 与部署前一致；不带 `Cf-Ray` 的请求返回非空 id。
3. 回滚只需回退代码；`requestIDHeader` 与 Caddy 配置均未改变。

## Open Questions

（无。）
