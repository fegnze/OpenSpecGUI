# 卡点与对策

| 卡点 | 现象 | 对策 |
|---|---|---|
| 无痕窗口打不开 | 已运行的 Chrome 吞掉 `--args --incognito` | 先 quit 再冷启动；热启动时用 AppleScript `make new window with properties {mode:"incognito"}` |
| 无痕窗口消失 | 创建后窗口丢失 | 重建并立即核对窗口模式和 URL |
| 没有浏览器自动化 | cua `browser:false`，只能坐标点击和截图 | 用相对坐标；后续由专门方案替代 |
| 坐标越界 | click 报 "Too big: expected number to be <=999" | 相对坐标只能 0–999；按窗口可见区域换算 |
| 点不中关闭 X | 弹窗不消失 | 重新截图换算；不要重复点同一错误坐标 |
| Debug 面板盖住弹窗 | /run 的结果只露出一半 | Apply 后点「关闭Debug」 |
| 新手引导挡住一切 | 不完成就无法正常操作 | 首登后必须先点完引导，再改数据和刷新 |
| 重登后弹窗很多 | 8 类弹窗依次出现 | 按产品文档的弹窗链逐个处理，每次先截图 |
| Max Bet 点了不动 | `spinTimes` 不涨 | 余额不够，先把 chips 设大 |
| 筹码不一致警告 | Spin 后弹 Warning | 直接 OK |
| 刷新后回到选服 | 不会自动登录 | 每次刷新后重选环境的 serverLabel |
| 盲点固定坐标 | 误开 VIP、Daily Bonus 等弹窗 | 只在截图确认后点击；用 MCP 数据验证结果 |