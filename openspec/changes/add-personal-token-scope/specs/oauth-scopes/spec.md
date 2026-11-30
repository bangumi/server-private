# Spec Delta

## MODIFIED Requirements

### Requirement: 非 OAuth 凭据保持不受限

站点 cookie session SHALL 保持不受 OAuth scope 限制。个人令牌不再沿用这一豁免：本次变更后创建的个人令牌按创建时选择的 scope 受限，既有无 scope 记录的个人令牌继续按 token scope 列的 legacy 规则解析。

#### Scenario: cookie session 访问写接口

- **WHEN** 用户通过 cookie session 调用需要 `write:collection` 的接口
- **THEN** 请求被允许，不因 OAuth scope 缺失而被拒绝

#### Scenario: 个人令牌未选择写 scope

- **WHEN** 个人令牌创建时只选择 `read:collection`，随后用该令牌调用受 `requireScope('write:collection')` 保护的接口
- **THEN** 请求被拒绝，而不是按不受限凭据放行
