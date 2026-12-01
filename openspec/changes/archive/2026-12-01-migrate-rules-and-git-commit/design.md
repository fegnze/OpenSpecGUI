# Design

## Context

能力模型见正式规格 `capability-catalog`、`agent-access`、`capability-status`。这三项能力的旧接入方式：

- git-commit：工作台把 Skill 复制进工作树（`.agents/skills` 等），并在 `.git/info/exclude` 写入 `# BEGIN Agent Workbench <工作树> <宿主> git-commit` 区块；目录中标记为暂停分发。
- 可移植路径：工作台在工作树的 `.codex/hooks.json` / `.claude/settings.local.json` 登记 PreToolUse 检查（`statusMessage` 为 `Agent Workbench · 可移植路径`），DeepSeek Harness 通过工作台插件的 `tools.guard` 检查；同时写入项目上下文区块。
- 归档前同步：写入项目上下文区块；`archive-binding-policy` 依据成员的绑定和安装台账决定归档时是否要求先同步。

## Goals / Non-Goals

**Goals:** 三项能力全部改为 prompt 能力；旧痕迹由提示词清理；归档要求改由能力作用范围决定。

**Non-Goals:** 删除旧通道代码（最后一个迁移提案统一处理）；为可移植路径保留自动拦截。

## Decisions

### 1. 随包原样文件（assets）

声明新增 `assets`：相对能力目录的文件或目录列表。发布时原样复制到 `catalog/<id>/<version>/assets/<相对路径>`，内容计入摘要。提示词通过 `{{capability.dir}}/assets/...` 引用。之所以不用 `docs`：`docs` 会做模板渲染，而 Skill 内容里可能出现 `{{...}}` 等字面量。

### 2. 宿主的用户级 Skills 目录

`hosts.json` 增加 `skillsDir`：

| 宿主 | skillsDir | 依据 |
|---|---|---|
| Codex | `~/.agents/skills` | 官方 OpenSpec 全局安装位置，Codex 已能发现 |
| Claude Code | `~/.claude/skills` | Claude Code 只读取自己的用户目录 |
| DeepSeek Harness | `~/.agents/skills` | DSH 读取该目录（官方 OpenSpec Skills 已在 DSH 中出现） |

Codex 与 DSH 共用同一目录，两个宿主的接入写同一份副本；记录仍按宿主分别写。解除时，若另一宿主仍有该能力的已达成记录，只写解除记录，不删除共用副本。

### 3. git-commit

按需型，作用范围 WorldTourCasino，宿主接入方式 `skill-dir`。目标状态：

- T1 宿主的 Skills 目录中有与随包一致的 git-commit Skill，或当前仓库已自带 git-commit Skill；
- T2 工作树中没有工作台旧接入留下的 git-commit 副本和本地忽略区块。

旧版的"暂停分发"标记随迁移取消。按需型能力不进入全局上下文文档，由 Agent 根据索引在用户要求提交时自行接入。

### 4. 可移植路径

常驻型，通用，`context-block`。旧的 PreToolUse 检查需要在 Hook 中分析写入内容，属于业务逻辑，不符合"Hook 只注入或拦截"的约束，因此不保留，改为常驻规则。目标状态：

- T1 全局上下文文档包含当前版本的规则区块；
- T2 当前工作树中没有工作台旧版登记的路径检查 Hook。

DSH 的旧插件检查依赖已清除的安装台账，清除后不再生效。

### 5. 归档前同步

常驻型，作用范围 WorldTourCasino，`context-block`。`readArchivePolicy(root)` 改为：读取随包目录中该能力的声明，取项目 Git origin 的仓库标识，在作用范围内则 `requireSyncedSpecs: true`。不再读取用户数据中的绑定和台账。`archive-project-rules` 已有的 WorldTourCasino 判定和项目本地规则照旧，与之取"或"。

### 6. 旧台账

`purgeCapabilities` 已按 `catalog.json` 中所有 prompt 能力清除旧台账，三项改为 prompt 后自动生效，无需新代码。

## Risks / Trade-offs

- [可移植路径失去自动拦截] → 规则以常驻区块始终生效；如需强制，再按"强制型能力 + 注入式 Hook"另行收录。
- [Codex 与 DSH 共用 Skills 副本，一方解除影响另一方] → 解除提示词先检查另一宿主的记录，仍在使用时不删副本。
- [成员本机仍有工作台旧插件] → 清除台账后插件找不到记录即放行；最终删除旧通道时一并清理插件。

## Migration Plan

1. 新版启动后，三项能力在已有旧安装的机器上：常驻型若检测到旧区块显示「待升级」，否则显示「未接入」。
2. 成员在 WorldTourCasino 工作树中，把各宿主的接入（或升级）提示词交给 Agent，由它清理旧痕迹并写入记录。
3. 归档要求即时按能力作用范围生效，不依赖成员操作。
