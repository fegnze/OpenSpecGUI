# 管理 MCP 操作

用所选环境的 `mcp` 登记名对应的 MCP；各环境的管理 MCP 暴露同一套工具。该 MCP 实际暴露的工具名或参数与下表不同时，先用它的 `find_capability` 和 `describe_operation` 核对，再操作。

| 目的 | 工具和参数 | 备注 |
|---|---|---|
| 确认玩家 | `player_query` `{id: pid, fields: [...]}` | 参数名是 `id`，不是 `pid`；可加 `by: "udid"` 等 |
| 改数据 | `player_modify` `{pid, set: {newLevel, chips, iapTotal, createTime}}` | 一次写入，返回 `applied` 和 `after` |
| 活动进度 | `player_activity_state` `{pid}` | 返回 `groups[]`，含 groupId、activityId、进度 |
| 活动名称 | `activity_group_time` `{action: "get_open"}` | 返回 `activities[]`（activityName、isOpen、disableGlobal、stopTime）；`get` 会被截断 |

## 字段副作用

- `newLevel`：玩家不在 3100 分组时会被强制加入 3100 的 b 组并移出 3700 分组，同时清空 transitLevelState 和 bonusRatioInfo。旧 `level` 不变。
- `iapTotal`：付费次数 ≤ 0 时会被置为 1，最近付费金额 ≤ 0 时置为该值，之后 `vipPoints` 会随之增加。
- `createTime`：ISO 8601；前推一年用建号时间减一年，不要用当前时间。
- `chips`：绝对值，不是增量。设置后客户端显示和服务端不一致，Spin 时会弹筹码不一致警告，点 OK 即可。

## 等级与 Spin

- `newLevel=200` 时 Max Bet 约 75 亿，一次 Spin 经验足够升到约 220 级；低等级时 Max Bet 较小，需要多次 Spin。
- 用 `spinTimes` 判断 Spin 是否真的发生；不涨说明有弹窗挡住。

## 已知问题

- 偶发 "no available server"，重试一次即可。
- `player_activity_state` 的活动组数量随账号状态变化（本次 26–27 个）。