# CV 前端操作清单

适用于产品为 cv 的环境（如 CV 测试一服）。坐标是 Chrome 窗口（1728×1007 点，截图 2682×1563）下的相对千分比 `[x, y]`，窗口大小不同要重新换算。

## 全新无痕会话的首登流程

| 操作 | 坐标 | 出现条件 |
|---|---|---|
| 选服：环境清单里 serverLabel 对应的 Select | 662,300 | 每次打开或刷新页面后 |
| 隐私协议：I AGREE | 499,656 | 全新会话首次 |
| 欢迎奖励：OK | 508,663 | 新号首次 |
| 新手引导：点高亮机台 | 456,470 | 欢迎奖励之后 |
| 新手引导：Click to SPIN | 698,715 | 进入关卡后，花费 1 次 Spin |

## Debug 面板

| 操作 | 坐标 | 说明 |
|---|---|---|
| 打开 Debug | 210,194 | 大厅或关卡左上角 |
| 点指令输入框 | 369,234 | 输入后用 `typeText` |
| Apply | 497,237 | 执行指令 |
| 关闭Debug | 761,215 | Apply 后必须点，否则面板会盖住结果弹窗 |
| 结果弹窗 OK | 499,644 | `/run` 的 TrickMan.run 弹窗 |

常用指令：`/run game.PlayerMan.getInstance().playerId`（取 pid，Apply 后点「关闭Debug」，弹窗里显示 pid，点 OK）、`/go <关卡 subjectId>`（进关卡，即 goto）。

## 登录后弹窗链（改数据后重登时出现，顺序以截图为准）

| 弹窗 | 操作 | 坐标 |
|---|---|---|
| Collect your free coins 引导 | 点 Free Coins | 790,708 |
| Bonus Reward | 点左侧 HOURLY BONUS 的 COLLECT，再点右上 X | 331,670 / 754,187 |
| Daily Bonus 日历 | 点右上 X（会触发领取） | 761,194 |
| Daily Bonus Congrats | COLLECT | 500,599 |
| Once In A Lifetime 促销 | 右上 X | 768,197 |
| Invitation Letter（Royal Club） | OPEN | 499,455 |
| Exclusive Offer | No, Thanks（会追问 Are you sure，再点一次） | 500,719 |
| 侧边快捷栏引导 | 点手指指向的高亮图标 | 205,368 |

## 关卡内

| 操作 | 坐标 | 说明 |
|---|---|---|
| BET MAX | 496,725 | Spin 前先切，余额要够（chips 要先设大） |
| SPIN | 698,715 | |
| 筹码不一致警告 OK | 499,644 | "Client chips is not equal to server chips"，直接关掉 |
