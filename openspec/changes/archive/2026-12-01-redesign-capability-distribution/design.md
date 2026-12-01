# Design

## Context

动机见 proposal.md。现有实现由主进程替 Agent 完成能力接入：各宿主有适配器（`codex-host-adapter`、`claude-host-adapter`、`dsh-host-adapter`），配合安装台账、宿主事件和刷新探测；OpenSpec 基础规范另有依赖检查、安装与迁移（`openspec-baseline` 及「能力绑定」中的相应操作）。能力目录在 `src/capabilities/catalog.json`，基础规范已能写入三个宿主的用户级上下文文档（带 `agent-workbench:rule:...` 标记），手册放在各宿主配置目录下的 `agent-workbench/<hash>/`。

本设计新建一套「声明 + 提示词 + 记录」通道，先承载 OpenSpec 基础规范；其余能力暂留在旧通道。

## Goals / Non-Goals

**Goals:**
- 工作台只负责：收录与发布能力、生成提示词、读取记录、只读校验、判定状态。
- 一套记录格式覆盖本机接入，以及能力的接入、升级和解除。
- 新旧两条通道在同一目录中共存，迁移按能力逐项进行。

**Non-Goals:**
- 团队共享和汇总（记录格式预留标识，汇总另行提案）。
- 工作台自动把提示词派发进 Agent 会话。
- 迁移试点以外的能力，或删除旧通道代码。
- macOS 以外的平台。

## Decisions

### 1. 统一的工作台主目录

主目录固定为 `~/.agent-workbench/`：

```
~/.agent-workbench/
  catalog/index.json                      能力索引（渐进披露的第一层）
  catalog/<id>/<version>/capability.json  完整声明
  catalog/<id>/<version>/prompts/*.md     已渲染的接入 / 升级 / 解除提示词
  catalog/<id>/<version>/docs/...         手册等正文
  schema/record-v1.json                   记录格式（供 Agent 自查）
  records/<host>/_access.json             本机接入记录
  records/<host>/<id>[@<scopeKey>].json   能力记录，scopeKey 由仓库标识派生
```

只有 `records/` 由 Agent 写，其余只由工作台写。

- 不按宿主分别存放（即现在的 `~/.dsh/agent-workbench/<hash>/` 做法）：同一份内容复制三份，各宿主的 Agent 看到的版本可能不一致。
- 不放在 Electron 的 userData：路径带空格且依附应用身份，不适合写进提示词长期引用。

### 2. 声明格式与源码布局

源码中每项新模式能力位于 `src/capabilities/<kind>/<id>/`，包含 `capability.json`（声明）、`prompts/{access,upgrade,remove}.md`（带 `{{param}}` 占位的模板）和正文资料。`catalog.json` 为每个条目增加 `delivery: "prompt" | "legacy"`。宿主资料（全局上下文文档路径、可用的 Hook 触发点）集中放在 `src/capabilities/hosts.json`，由维护者在收录时引用，作为预植入参数的来源。

收录校验在构建和测试中执行：字段齐全；目标状态与验证标准一一对应；所有支持的宿主都有接入方式；冲突检查（落位区块重叠、同一 Hook 触发点上规则矛盾、作用范围重叠且目标状态互斥）。不通过时构建失败，从而满足"未解决冲突不得发布"。

### 3. 发布到主目录

应用启动或整包更新后，主进程把 `delivery: "prompt"` 的能力渲染到主目录：先写临时目录再原子改名，已存在的同版本目录不重写。提示词在这一步填入预植入参数，并在末尾统一追加"汇报约定"：记录路径、格式文件位置和必填字段。成员复制的提示词与主目录中的文件内容一致。

### 4. 本机接入与落位标记

本机接入本身也是一项内置的 prompt 能力（`workbench-access`）。它为每个宿主写入入口区块，内容包括：索引位置、按需 / 常驻 / 强制三类的使用规则、优先级声明、汇报约定。

所有受管区块使用统一标记：

```
<!-- agent-workbench:<id>:begin v=<version> -->
...
<!-- agent-workbench:<id>:end -->
```

替换和删除只按标记进行，区块外的内容不动。旧标记 `agent-workbench:rule:<id>-<hash>:begin` 由试点的升级提示词识别，并替换为新标记。

### 5. 记录、校验与状态判定

记录格式见 capability-status 规格，格式文件随应用发布。状态判定是一个纯函数，输入为当前声明版本、有效记录和只读探测结果：

| 条件 | 状态 |
|---|---|
| 没有有效记录 | 未接入 |
| 记录结果为未达成 | 未达成 |
| 记录格式无效、缺少验证证据，或探测与记录不符 | 异常 |
| 记录版本低于当前版本 | 待升级 |
| 以上都不满足 | 已达成 |

只读探测仅支持三种：`block`（文件中存在标记且版本一致）、`file-exists`、`command-version`（固定参数、无 shell、带超时，用于读取版本号）。探测在打开「Agent 配置」和状态需要重算时运行，不做任何修复。路径只能来自声明和宿主资料，主进程按此拒绝越界请求。

### 6. 「Agent 配置」页面

列表展示 prompt 能力的状态矩阵（能力 × 宿主），旧接入方式的能力附「旧接入方式」标识，继续使用现有详情。prompt 能力的详情展示目标状态、验证标准、各宿主状态和异常原因，并提供复制提示词的操作。本机接入状态放在页面顶部。

### 7. 试点：使用 OpenSpec 进行规范驱动开发

声明为常驻型，作用范围绑定 `github.com/luckyzen/worldtourcasino`。目标状态：

| # | 目标状态 | 验证与探测 |
|---|---|---|
| T1 | 本机全局 OpenSpec CLI 为团队基线版本（预植入参数，当前 2.2.0） | `command-version` |
| T2 | 宿主可用的官方 OpenSpec Skills 已全局安装 | 声明的 Skill 目录 `file-exists` |
| T3 | WorldTourCasino 不再锁定自带的 OpenSpec 依赖或 Skills | Agent 自查并提供证据 |
| T4 | 宿主全局上下文文档包含当前版本的规范区块 | `block` |

规范区块文本按团队基线和"工作台为最高来源"重写，手册移到主目录。归档预检继续通过 `openspec-baseline` 读取基线版本；该模块中的安装和迁移逻辑，以及对应的 IPC 和界面一并删除。

### 8. 清理旧提案

`add-agent-workbench` 收窄为桌面外壳与发布：删除两项增量规范（`agent-capability-management`、`agent-host-integration`）和 `acceptance/`；从 `desktop-workbench` 增量中删去能力和宿主相关内容；设计只保留项目登记、归档预检、整包更新三部分；任务只保留这三部分（已完成项保留，宿主接入和能力相关任务删除，不做作废标记）。`add-deepseek-harness-host` 整体删除。提案中用一句话说明被本变更取代，细节留在 Git 历史。

## Risks / Trade-offs

- [Agent 漏写或写错记录] → 汇报约定作为每份提示词的最后一个必做步骤，并附格式文件路径；工作台对不合格的记录显示「异常」和具体原因，不静默忽略。
- [全局上下文文档膨胀] → 区块只放规则摘要和链接；收录校验限制区块长度。
- [宿主改变上下文文档位置或 Hook 机制] → 只需更新 `hosts.json` 并发布新的能力版本；只读探测会让受影响的接入显示「异常」。
- [记录可被本地随意修改] → 记录只用于本机状态展示，不作为安全边界；关键规则由宿主中的区块本身生效。
- [新旧通道并存，体验不一致] → 列表统一标注接入方式；旧通道冻结功能扩展，按能力逐项迁移。

## Migration Plan

1. 先合入本变更对 `add-agent-workbench` 的收窄，以及对 `add-deepseek-harness-host` 的删除，再开始实现。
2. 新版启动后发布主目录。试点能力在已有旧接入的宿主上显示「待升级」，成员复制升级提示词交给各宿主的 Agent：替换旧标记区块，迁移手册，删除宿主配置目录下的旧 `agent-workbench/<hash>/`，然后汇报。
3. 工作台不再读取试点能力的旧安装台账，旧台账中的相应条目在启动时清除。
4. 回退：旧版应用仍按旧台账工作；新区块使用新标记，旧版不识别也不会误删，成员可用解除提示词清理。
