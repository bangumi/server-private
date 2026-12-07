# timeline Specification

## Purpose

定义个人、好友与全站时间线的读取和缓存行为。MySQL 是时间线列表的权威数据源；Redis 只缓存全站第一页和单条内容，Kafka 不主动维护时间线列表。

## Requirements

### Requirement: 个人完整时间线直接查询 MySQL

个人完整时间线 SHALL 始终按 `tml_uid` 和可选的 `until` 游标查询 MySQL，按 `tml_id` 倒序返回指定数量的 ID。系统 SHALL NOT 使用 Redis 缓存个人时间线 ID 列表。

#### Scenario: 读取个人第一页

- **WHEN** 请求个人时间线且不携带 `until`
- **THEN** 从 MySQL 查询该用户最新的时间线 ID，不读取或写入个人列表缓存

#### Scenario: 读取个人历史页

- **WHEN** 请求个人时间线且携带 `until`
- **THEN** 从 MySQL 查询 `tml_id < until` 的时间线 ID，不读取或写入个人列表缓存

### Requirement: 好友时间线直接查询 MySQL

好友时间线 SHALL 始终查询 MySQL，查询范围为当前用户的好友及当前用户自己，按 `tml_id` 倒序分页。系统 SHALL NOT 使用 Redis 缓存好友时间线 ID 列表，好友关系变化时也不需要清理好友时间线列表缓存。

#### Scenario: 用户有好友

- **WHEN** 有好友的用户请求好友时间线
- **THEN** 从 MySQL 查询好友及自己的时间线 ID，不读取或写入好友列表缓存

#### Scenario: 用户没有好友

- **WHEN** 没有好友的用户请求好友时间线
- **THEN** 回退到全站时间线读取行为

#### Scenario: 好友关系发生变化

- **WHEN** 用户关注或取消关注其他用户
- **THEN** 下一次好友时间线请求根据最新关系查询 MySQL，不依赖缓存失效消息

### Requirement: 全站第一页使用短期 Cache-Aside 缓存

全站时间线第一页 SHALL 使用 Redis Cache-Aside。缓存 key 为 `tml:v4:inbox:0`，value 为按 `tml_id` 倒序排列的 JSON number array，最多保存 20 个 ID，TTL 为 60 秒。空数组 SHALL 也可被缓存。

缓存命中时按请求的 `limit` 截取；缓存未命中或 Redis 读写失败时 SHALL 查询 MySQL，并尝试回填 Redis。Redis 故障 SHALL NOT 阻止 MySQL 回源。

#### Scenario: 缓存命中

- **WHEN** 全站第一页缓存存在
- **THEN** 按请求的 `limit` 截取缓存中的 ID，不查询 MySQL 时间线列表

#### Scenario: 缓存未命中

- **WHEN** 全站第一页缓存不存在
- **THEN** 从 MySQL 查询最新 ID，并将最多 20 个 ID 写入 Redis，TTL 为 60 秒

#### Scenario: 请求数量小于缓存数量

- **WHEN** 缓存保存 20 个 ID，请求 `limit` 小于 20
- **THEN** 返回缓存前 `limit` 个 ID，不额外查询 MySQL 时间线列表

#### Scenario: Redis 不可用

- **WHEN** 全站第一页缓存读取或回填失败
- **THEN** 仍从 MySQL 返回最新时间线 ID，并记录缓存错误

#### Scenario: 新动态产生后的缓存窗口

- **WHEN** 全站第一页缓存写入后产生新动态
- **THEN** 好友和个人完整时间线仍直接反映 MySQL 数据，全站第一页最晚在 60 秒缓存过期后回源更新

### Requirement: 全站历史页绕过第一页缓存

带 `until` 的全站时间线请求 SHALL 始终查询 MySQL，不读取或写入第一页缓存。

#### Scenario: 读取全站历史页

- **WHEN** 请求全站时间线且携带 `until`
- **THEN** 从 MySQL 查询 `tml_id < until` 的时间线 ID，已有第一页缓存保持不变

### Requirement: 时间线列表支持按分类和子类型筛选

`GET /p1/timeline`（全站与好友模式）和 `GET /p1/users/:username/timeline` SHALL 支持可选的 `cat`（`tml_cat`，1–9）和 `type`（`tml_type`）查询参数。携带筛选条件时 SHALL 直接查询 MySQL，不读取或写入全站第一页缓存。仅携带 `type` 而不携带 `cat` 时 SHALL 返回 400。

#### Scenario: 按分类筛选

- **WHEN** 请求时间线且携带 `cat`
- **THEN** 仅返回 `tml_cat` 等于该分类的时间线 ID，不影响未筛选的全站第一页缓存

#### Scenario: 按分类和子类型筛选

- **WHEN** 请求时间线且同时携带 `cat` 和 `type`
- **THEN** 仅返回同时匹配 `tml_cat` 和 `tml_type` 的时间线 ID

#### Scenario: 缺少分类的子类型筛选

- **WHEN** 请求时间线且仅携带 `type`
- **THEN** 返回 400，不查询时间线列表

### Requirement: Kafka 不主动维护时间线列表

时间线列表缓存 SHALL 由读取路径按需创建和过期，不依赖 Kafka 主动写入、访问标记或定时 truncate。Debezium create 事件 SHALL 只负责发布 SSE 事件；update 和 delete 事件 SHALL 只失效单条内容缓存。

#### Scenario: 创建时间线

- **WHEN** MQ 消费到时间线 create 事件
- **THEN** 发布对应 SSE 事件，不写入全站、好友或个人的时间线 ID 列表

#### Scenario: 更新或删除时间线

- **WHEN** MQ 消费到时间线 update 或 delete 事件
- **THEN** 删除对应的单条内容缓存，不维护时间线 ID 列表

### Requirement: 单条时间线内容缓存

单条时间线内容 SHALL 缓存到 `tml:v4:item:{tml_id}`，TTL 为 7 天。批量读取先使用 `mget`，缺失的内容从 MySQL 查询并回填。

#### Scenario: 批量读取存在缓存缺失

- **WHEN** 批量读取的部分时间线 ID 没有单条内容缓存
- **THEN** 从 MySQL 查询缺失内容并回填缓存

#### Scenario: 单条缓存被 update 或 delete 事件失效

- **WHEN** 单条内容缓存已被对应事件删除，且数据库中仍存在该记录
- **THEN** 下一次读取从 MySQL 回源并重新回填缓存

### Requirement: 时间线 SSE 独立于列表缓存

时间线 SSE SHALL 使用 Redis channel `events:tml:create` 发布和订阅 create 事件，不依赖时间线列表缓存是否存在或命中。

#### Scenario: 收到 create 事件

- **WHEN** 主服务收到 `events:tml:create` 消息
- **THEN** 按订阅条件处理并推送对应时间线事件，不修改时间线列表缓存
