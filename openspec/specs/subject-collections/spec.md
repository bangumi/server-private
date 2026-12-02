# subject-collections Specification

## Purpose

定义条目收藏写接口 `PUT /p1/collections/subjects/:subjectID`（新增或修改条目收藏）的鉴权、条目可见性、文本清理、部分更新、收藏与评分计数、进度完成及时间线行为，作为该接口现有语义的规格来源。

## Requirements

### Requirement: 更新条目收藏需要登录和 write:collection 权限

请求 SHALL 先通过鉴权，再执行任何写入：未登录返回 401 `NEED_LOGIN`；OAuth2 access token 必须包含 `write:collection`，否则返回 403 `MISSING_SCOPE`；未验证邮箱的账号返回 403 `EMAIL_NOT_VERIFIED`；被封禁账号返回 401 `USER_BANNED`。cookie session 与不受 scope 限制的凭据不受 `write:collection` 约束。

#### Scenario: 匿名请求

- **WHEN** 请求未携带 session 或 access token
- **THEN** 返回 401 `NEED_LOGIN`，不写入收藏

#### Scenario: 只读 token

- **WHEN** 使用只有 `read:collection` scope 的 OAuth2 access token 调用
- **THEN** 返回 403 `MISSING_SCOPE`，不写入收藏

#### Scenario: 合法 cookie session

- **WHEN** 已验证邮箱的账号通过 cookie session 调用
- **THEN** 鉴权通过，不因缺少 `write:collection` 被拒绝

#### Scenario: 未验证邮箱

- **WHEN** 邮箱未验证的账号调用
- **THEN** 返回 403 `EMAIL_NOT_VERIFIED`，不写入收藏

### Requirement: 被隐藏的条目按不存在处理

接口 SHALL 以请求者的 NSFW 权限查找条目；条目不存在、`chii_subjects.ban = 1`、或条目为 NSFW 且请求者无权查看 NSFW 时，返回 404 `NOT_FOUND`，且不写入收藏、不消耗该接口的限流额度。

#### Scenario: 不存在的条目

- **WHEN** `subjectID` 没有对应条目
- **THEN** 返回 404 `NOT_FOUND`

#### Scenario: 被禁止的条目

- **WHEN** 条目 `ban = 1`
- **THEN** 返回 404 `NOT_FOUND`

#### Scenario: 无权查看的 NSFW 条目

- **WHEN** 条目 `nsfw = true` 且请求者没有查看 NSFW 的权限
- **THEN** 返回 404 `NOT_FOUND`

### Requirement: 评价文本清理与长度上限

当请求包含 `comment` 时，接口 SHALL 依次执行 NFC 规范化、去除首尾空白、不可见字符检查、长度检查：包含 `U+061C`、`U+200B`–`U+200F`、`U+202A`–`U+202E`、`U+2066`–`U+2069` 或 `U+FEFF` 时返回 400 `BAD_REQUEST`；清理后的评价按 Unicode code point 计数，超过 380 时返回 400。空字符串是合法输入，表示清空评价；省略 `comment` 时保留原值。`interest_has_comment` SHALL 与写入后的评价保持一致：新建收藏时按评价是否为空写入 1 或 0；更新时提供 `comment` 则同步更新，省略 `comment` 时保持不变。

#### Scenario: 不可见字符

- **WHEN** `comment` 包含零宽字符或双向控制字符
- **THEN** 返回 400 `BAD_REQUEST`，不写入收藏

#### Scenario: 超长评价

- **WHEN** 清理后的 `comment` 长度为 381 个 Unicode code point
- **THEN** 返回 400 `BAD_REQUEST`

#### Scenario: 评价首尾空白

- **WHEN** 请求 `comment: "  test  "`
- **THEN** 首尾空白被去除，数据库中的评价为 `test`

#### Scenario: 清空评价

- **WHEN** 已收藏条目收到 `comment: ""`
- **THEN** 数据库中的评价被清空，`interest_has_comment` 写为 0

#### Scenario: 写入非空评价

- **WHEN** 已收藏条目收到非空 `comment`
- **THEN** 数据库中的评价被更新，`interest_has_comment` 写为 1

#### Scenario: 省略评价

- **WHEN** 更新请求不包含 `comment`
- **THEN** 数据库中的评价和 `interest_has_comment` 都保持不变

### Requirement: 可见性与屏蔽状态

接口 SHALL 按以下规则确定最终可见性：`private: true` 映射为私密（1），`private: false` 映射为公开（0），省略时保留现有值，新建时默认为公开。账号具有 `ban_subject_interest` 权限，或请求提供了 `comment` 且（评价命中敏感词或账号具有 `ban_post` 权限）时，最终可见性 SHALL 为屏蔽（2）。现有收藏为屏蔽状态且请求未提供 `comment` 时，无论 `private` 传什么，最终可见性 SHALL 保持屏蔽。

#### Scenario: 未提交评价时不能解除屏蔽

- **WHEN** 现有收藏的可见性为屏蔽，请求只发送 `private: false`
- **THEN** 可见性仍为屏蔽，且不产生收藏时间线

#### Scenario: 重新提交评价解除屏蔽

- **WHEN** 现有收藏的可见性为屏蔽，请求发送 `private: false` 和未被判定为敏感内容的 `comment`
- **THEN** 可见性变为公开

#### Scenario: 敏感评价强制屏蔽

- **WHEN** 请求发送 `private: false`，但 `comment` 命中敏感词或账号具有 `ban_post` 权限
- **THEN** 可见性写为屏蔽，即使账号没有 `ban_subject_interest` 权限

#### Scenario: 省略可见性

- **WHEN** 更新请求不包含 `private`
- **THEN** 可见性保持数据库中的原值

### Requirement: 部分更新保留省略字段

请求体中的 `type`、`rate`、`comment`、`private`、`tags` 均为可选；接口 SHALL 只修改请求中提供且产生变化的字段，省略的字段保持数据库原值。空请求体在收藏已存在时 SHALL 返回 200 且不修改任何列。

#### Scenario: 只修改评分

- **WHEN** 收藏已存在，请求只包含 `rate`
- **THEN** 只更新评分及条目评分计数，收藏类型、评价、可见性、标签均保持不变

#### Scenario: 只修改收藏类型

- **WHEN** 收藏已存在，请求只包含 `type`
- **THEN** 只更新收藏类型及其计数，评分和评价保持原值

#### Scenario: 空请求体

- **WHEN** 收藏已存在，请求体为 `{}`
- **THEN** 返回 200，数据库不发生变化

### Requirement: 新建收藏

当账号对该条目没有收藏时，请求 SHALL 包含 `type`，否则返回 400 `BAD_REQUEST`。新建行 SHALL 写入：条目 ID、账号 ID、条目类型、收藏类型、评分（省略时为 0）、评价（省略时为空串）、标签（省略时为空串）、`hasComment`（评价非空时为 1）、章节与卷进度（未启用 `progress` 时为 0）、请求 IP 作为创建与更新 IP、当前时间作为 `updatedAt`；五个收藏类型时间字段中只有本次 `type` 对应的时间写为当前时间，其余为 0。新建同时 SHALL 将该类型的条目收藏计数加一。

#### Scenario: 新建收藏

- **WHEN** 账号未收藏该条目，请求包含 `type: 3`（在看）
- **THEN** 创建收藏行，`chii_subjects.doing` 加一，`doingDateline` 为当前时间，其余类型时间字段为 0

#### Scenario: 新建时缺少收藏类型

- **WHEN** 账号未收藏该条目，请求不包含 `type`
- **THEN** 返回 400 `BAD_REQUEST`，不创建收藏行

### Requirement: 收藏类型切换更新时间与计数

当请求提供的 `type` 与现有收藏类型不同时，接口 SHALL 将新类型的条目收藏计数加一、旧类型的计数减一，将新类型对应的收藏时间字段写为当前时间，并更新 `updatedAt` 和 `updateIp`；旧类型的时间字段保持历史值不变。请求的 `type` 与现有类型相同时，接口 SHALL NOT 修改计数、时间字段、`updatedAt` 或 `updateIp`。

#### Scenario: 切换收藏状态

- **WHEN** 现有收藏为在看，请求 `type: 2`（看过）
- **THEN** `doing` 减一、`collect` 加一，`collectDateline` 和 `updatedAt` 更新为当前时间，`doingDateline` 保持原值

#### Scenario: 收藏状态未变化

- **WHEN** 请求的 `type` 与现有类型相同
- **THEN** 收藏计数和时间字段都不变化

#### Scenario: 只修改其他字段

- **WHEN** 请求只修改 `rate`、`comment`、`private` 或 `tags`，不包含 `type`
- **THEN** `updatedAt` 和 `updateIp` 不更新

### Requirement: 评分计数

评分 SHALL 存储在收藏行的 `interest_rate`，取值 0–10，0 表示没有评分。收藏类型为想看（1）时评分 SHALL 为 0：收藏切换为想看时，评分写为 0 并递减原评分计数；有效类型为想看时请求中的 `rate` SHALL 被忽略。当有效评分从旧值变为新值时，接口 SHALL 将 `chii_subject_fields` 中对应的 `rate{新值}` 加一并把 `rate{旧值}` 减一；0 没有对应的评分列，只做另一侧的增减。省略 `rate` 时有效评分等于原值，评分计数不变化。

#### Scenario: 新增评分

- **WHEN** 收藏已存在且评分为 0，请求 `rate: 10`
- **THEN** 收藏评分写为 10，`chii_subject_fields.rate10` 加一

#### Scenario: 修改评分

- **WHEN** 收藏评分为 10，请求 `rate: 8`
- **THEN** 收藏评分写为 8，`rate10` 减一、`rate8` 加一

#### Scenario: 删除评分

- **WHEN** 收藏评分为 10，请求 `rate: 0`
- **THEN** 收藏评分写为 0，`rate10` 减一

#### Scenario: 切换到想看

- **WHEN** 收藏评分为 10，请求 `type: 1`（想看）
- **THEN** 收藏评分写为 0，`rate10` 减一，想看收藏不参与条目评分统计

#### Scenario: 想看状态提交评分

- **WHEN** 收藏类型为想看，请求携带 `rate: 10`
- **THEN** 评分保持 0，`rate10` 不变

#### Scenario: 省略评分

- **WHEN** 收藏评分为 10，请求不包含 `rate`
- **THEN** 收藏评分保持 10，评分计数不变

### Requirement: 标签整体替换

当请求包含 `tags` 时，接口 SHALL 用清理后的标签整体替换该账号在该条目上的既有标签，空数组表示清空。清理规则为：去除首尾空白并做 NFKC 规范化，丢弃长度小于 2 的标签、包含 `<`、`>`、`"`、`'` 或 `\` 的标签、命中敏感词的标签，去重后只保留前 10 个。标签清理 SHALL NOT 使请求失败；省略 `tags` 时既有标签保持不变。清理后的标签以单个空格连接写入 `interest_tag`。

#### Scenario: 替换标签

- **WHEN** 请求 `tags: [" 神作 ", "神作", "a"]`
- **THEN** 只保留 `神作`，既有标签被替换为该标签

#### Scenario: 清空标签

- **WHEN** 请求 `tags: []`
- **THEN** 该收藏的标签被清空

#### Scenario: 非法标签

- **WHEN** 请求的标签包含 `<script>` 或命中敏感词
- **THEN** 这些标签被丢弃，请求仍成功，其余合法标签正常写入

#### Scenario: 省略标签

- **WHEN** 请求不包含 `tags`
- **THEN** 既有标签保持不变

### Requirement: progress 自动完成收藏进度

`progress: true` SHALL 只在本次请求的有效收藏类型为看过（2），且收藏被新建或类型切换为看过时生效；其他情况（类型不是看过、类型未变化、更新既有看过收藏）SHALL 忽略 `progress`。生效时：书籍、音乐、游戏等条目在总话数或总卷数大于 0 时把 `epStatus` / `volStatus` 写为对应的总数；动画与三次元在此基础上还会把所有未禁止的正片章节（`type = 0`、`ban = 0`）标记为已看，已存在于其他章节上的已看状态保持不变，并同样按条目总数写入 `epStatus` / `volStatus`。`progress` 本身 SHALL NOT 产生进度时间线。

#### Scenario: 新建看过并完成进度

- **WHEN** 新建 `type: 2` 且 `progress: true` 的动画收藏
- **THEN** 所有正片章节被标记为已看，`epStatus` 等于条目总话数

#### Scenario: 非看过类型

- **WHEN** 请求 `type: 3` 且 `progress: true`
- **THEN** 不修改章节状态和进度字段

#### Scenario: 类型未变化

- **WHEN** 收藏已是在看，请求 `type: 3` 且 `progress: true`
- **THEN** 不修改章节状态和进度字段

### Requirement: 收藏时间线只在新建或类型切换且公开时产生

接口 SHALL 仅在收藏被新建、或收藏类型发生变化，且最终可见性为公开时发送收藏时间线。时间线写入 `timeline` topic，以账号 ID 为 key，消息类型为 `subject`，内容包含收藏 ID、新收藏类型、合并后的评分与评价。仅修改评分、评价、可见性或标签，收藏为私密或屏蔽，以及类型未变化时 SHALL NOT 产生收藏时间线。

#### Scenario: 新建公开收藏

- **WHEN** 新建公开的 `type: 3` 收藏
- **THEN** 发送一条 `subject` 时间线，包含新收藏类型、有效评分和有效评价

#### Scenario: 切换类型时保留旧评分和评价

- **WHEN** 公开收藏从在看切换为看过，请求省略 `rate` 与 `comment`
- **THEN** 时间线中的评分和评价使用数据库中的原值

#### Scenario: 私密或屏蔽收藏

- **WHEN** 最终可见性为私密或屏蔽，即使收藏被新建或类型发生变化
- **THEN** 不发送收藏时间线

#### Scenario: 只修改非类型字段

- **WHEN** 请求只修改评分、评价、可见性或标签
- **THEN** 不发送收藏时间线

### Requirement: 限流与响应

接口 SHALL 对每个账号应用 `subject` 限流：5 分钟内最多 15 次，超限返回 429 `RATE_LIMIT_EXCEEDED`。限流在条目查找与文本校验之后、数据库事务之前执行，因此 404 与 400 响应不消耗额度，而不产生实际修改的成功请求仍会消耗额度。成功请求 SHALL 返回 200 和空对象 `{}`。

#### Scenario: 超过限流

- **WHEN** 同一账号在 5 分钟内第 16 次调用
- **THEN** 返回 429 `RATE_LIMIT_EXCEEDED`，不写入收藏

#### Scenario: 成功的空更新

- **WHEN** 收藏已存在，请求体为 `{}` 且未触发限流
- **THEN** 返回 200 `{}`，并消耗一次限流额度
