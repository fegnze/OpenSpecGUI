---
name: wtc-new-account
description: 在 WorldTourCasino 的测试环境（可用环境见 environments.json）建新号并造高等级账号：无痕 Chrome 登录、取 pid、经该环境的管理 MCP 设置 newLevel、chips、iapTotal 并把建号时间前推一年，再用 Max Bet Spin 到升级并验收，输出含 pid、等级、激活活动和操作统计的报告。用户要求建新号、造测试号、验证建号流程时使用。
allowed-tools: Bash, Read, Write
---

# WTC Agent 建号

在 WorldTourCasino 的某个测试环境里建新号。环境不写死在本 Skill 中，而由同目录的 `environments.json`（结构化环境清单，由 Agent Workbench 发布）给出：页面地址、选服标签、管理 MCP 的登记名和默认参数。

按固定顺序完成：选环境 → 启动 → 登录 → 完成新手引导 → 取 pid → 改数据 → 刷新重登 → 进关卡 → Spin 升级 → 刷新验收 → 报告。开始前先读 `references/frontend-ops.md`、`references/mcp-ops.md`，以及该环境产品对应的 `references/product-<产品>.md`（如 CV 为 `product-cv.md`）。

## 选环境

1. 读取本 Skill 目录下的 `environments.json`，只看 `enabled` 为 true 的环境。
2. 用户指明了环境（名称或 id）时用该环境；没有指明且只有一个启用的环境时用它；有多个启用的环境而用户没指明时，列出名称让用户选，不要猜。
3. 用户指明的环境不在清单里或未启用时，告诉用户当前可用的环境，不要自己拼页面地址或 MCP 名。
4. 下文中的 `<env.…>` 指所选环境在清单中的字段。

## 前置条件

- 宿主已登记 `<env.mcp>` 这个 MCP；能操作本机 Chrome（截图、点击、键入）。
- Chrome 专供 Agent 使用，允许退出重开、允许独占。
- `<env.page.url>` 已在运行；没有运行且 `<env.page.start>` 有说明时，按它启动。
- 默认参数取 `<env.defaults>`（newLevel、chips、iapTotal、subjectId），createTime 前推一年，下注切 Max Bet；用户另有指定则以用户为准。

## 流程

1. **启动**：先 `osascript -e 'tell application "Google Chrome" to quit'` 彻底退出，再 `open -na "Google Chrome" --args --incognito --new-window "<env.page.url>"`。Chrome 已在运行时 `--args` 会被吞掉，所以必须先退出。无法使用无痕时，改为清掉游戏本地存储后再建号。等待约 25 秒加载。
2. **登录**：选服列表点第一项标签为 `<env.page.serverLabel>` 的 Select，自动游客登录。全新会话的隐私协议、欢迎奖励等首登弹窗见产品文档。
3. **完成新手引导（必须先于改数据和刷新）**：按产品文档完成引导，直到只剩任务提示。
4. **取 pid**：打开 Debug 面板，按产品文档的方式取得 playerId，并以 MCP `player_query` 交叉确认（`createTime` 为刚才、`newLevel`=1）。
5. **改数据**：一次 `player_modify`：`set: {newLevel, chips, iapTotal, createTime}`，createTime 为 `player_query` 读到的建号时间减一年；随后 `player_query` 读回确认。
6. **刷新重登**：刷新页面，回到服务器列表，再选 `<env.page.serverLabel>`，然后按产品文档的"登录后弹窗链"逐个关闭，直到大厅干净。弹窗顺序随账号状态变化，以每次截图为准，不要盲点。
7. **进关卡**：Debug 面板输入 `/go <env.defaults.subjectId>`（用户指定了关卡则用用户的），关闭 Debug，切 BET MAX。
8. **Spin 到升级**：点 SPIN，每次后用 `player_query` 看 `newLevel`/`spinTimes`；`spinTimes` 没涨说明被弹窗挡住，截图后处理。出现"Client chips is not equal to server chips"警告直接点 OK。`newLevel` 变大即升级完成。
9. **刷新验收**：刷新、选服、关闭弹窗；用 MCP 取 `player_query`（level、newLevel、chips、iapTotal、purchaseCount、createTime、vipPoints）和 `player_activity_state`，活动名称用 `activity_group_time` 的 `get_open` 按 groupId 对应。
10. **报告**：见下。

## 硬规则

- 每次点击前先截图确认界面；点击后要有可验证的结果（MCP 数据变化或下一张截图），不要重复盲点同一坐标。
- 坐标是窗口相对千分比（0–999），超范围直接报错；窗口大小变化后重新截图换算。
- 刷新页面后每次都要重新选服，不会自动登录。
- 不要在新手引导未完成时改数据或刷新。
- 只改本次新建的 pid，不动其他玩家；所有数据操作只用所选环境的 MCP，不要跨环境。
- 产品文档不存在（该产品的页面还没有整理过）时，先截图探索并向用户说明，不要套用其他产品的坐标。

## 报告内容

必须包含：所选环境（名称和 id）、pid、等级（newLevel，附旧 level）、筹码、iapTotal/purchaseCount、建号时间、激活的活动（名称+groupId，标出限时活动即 `disableGlobal=0`）；以及本次的操作统计：前端点击/键入/截图次数、刷新次数、各阶段耗时、遇到的卡点。统计方法见 `references/frontend-ops.md` 末尾。