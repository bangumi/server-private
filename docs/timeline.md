# 关于时间线的缓存策略

时间线以 MySQL 为权威数据源，读取行为与 PHP 版对齐。Redis 只缓存全站最新动态和单条内容，不再通过 Kafka 主动维护用户或好友的时间线列表。

## 用户时间胶囊

个人完整时间线始终查询 MySQL：

```sql
SELECT tml_id
FROM chii_timeline
WHERE tml_uid = ? [AND tml_id < until]
ORDER BY tml_id DESC
LIMIT limit
```

不再缓存 `tml:user:{uid}` 列表，也不存在对应的 visit key。

## 好友首页时间线

好友时间线始终查询 MySQL，查询范围为好友及自己，并按 `tml_id` 倒序分页。没有好友时回退到全站时间线。

不再缓存 `tml:inbox:{uid}` 列表，因此好友关系变化时不需要额外清理 inbox 缓存。

## 全站时间线

全站第一页采用 Redis Cache-Aside，与 PHP 版 `GlobalTimeline` 的短 TTL 缓存一致：

- 缓存 key：`tml:v4:inbox:0`。
- value 为按 `tml_id` 倒序排列的 JSON number array，最多 20 个 ID，空数组也会缓存。
- TTL 为 60 秒。
- 缓存命中后按请求的 `limit` 截取；未命中或 Redis 读写失败时查询 MySQL，并尝试回填 Redis。
- 带 `until` 的翻页请求始终查询 MySQL，不读取或写入第一页缓存。

新动态最晚在 60 秒后进入全站缓存；好友和个人完整时间线不使用该缓存，每次请求都直接读取 MySQL。

## 单条时间线内容

单条内容仍缓存到 `tml:v4:item:{tml_id}`，TTL 为 7 天。批量读取先 `mget`，missing 的部分查询 MySQL 并回填。

MQ 消费 Debezium 的 `chii_timeline` binlog：

- create：只发布 Redis SSE 事件，不修改列表缓存。
- update：删除 `tml:v4:item:{tml_id}`。
- delete：删除 `tml:v4:item:{tml_id}`。

## SSE

create 事件仍发布到 `events:tml:create`，由主服务订阅并推送给客户端。SSE 与时间线列表缓存相互独立。
