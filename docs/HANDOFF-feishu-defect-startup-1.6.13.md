# 飞书缺陷 Skill 1.6.13 Handoff

2026-11-27。Agent Workbench 仓库为 `OpenSpecGUI`，当前分支为 `codex/agent-workbench`，暂停时的 HEAD 为 `65f2ad9`。继续开发时沿用活跃 OpenSpec Change `add-agent-workbench` 的任务 7.42。该任务仍未勾选，工作树包含本轮和此前的未提交改动，应保留现有改动并按文件核对范围。 [OpenSpec 任务](../openspec/changes/add-agent-workbench/tasks.md#7-宿主持久安装及主动更新)

应用能力目录仍选用 Skill 1.6.12。现有 Apple Silicon 预览包位于项目内 `out/preview-feishu-startup-1.6.12/Agent Workbench-darwin-arm64/Agent Workbench.app`。1.6.13 的独立源目录已建立，版本摘要、宿主集成验收和预览包待完成。 [能力目录](../src/capabilities/catalog.json)

## 接入和更新的验收标准

Agent Workbench 必须在首次接入和更新时确认对应项目与宿主具备启动一轮任务的条件。项目配置与授权共用，宿主各自获得能独立运行的副本。配置缺失时，工作台阻止接入或更新，并在对应配置位置说明缺项。用户在工作台选择要接入或更新的宿主。

工作台负责检查运行依赖、工作树与项目绑定、飞书项目授权和当前账号、飞书消息应用鉴权、当前账号的收件人映射，以及项目已支持的处理模式所需的固定交付能力。直接修复所需的交付适配器、管道配置或执行依赖缺失时，应在工作台指出。项目仅支持排查时如何体现可用模式，待结合项目的现有配置契约和正常入口核对。

Agent 通过宿主原生入口启动已接入的副本，每次 Ask 一个当前步骤的真实缺项。外部授权过期、依赖后来不可用，或所选通知群缺少机器人时，给出具体原因，保留准备编号或运行编号及已答内容。补齐后沿原编号继续。

## 三个宿主共用的启动顺序

| 顺序 | 步骤 | 行为 |
| --- | --- | --- |
| 1 | 恢复任务 | 查找当前项目、工作树、账号与宿主内可恢复的真实运行。有候选才 Ask 恢复或新开。选择恢复后沿用原运行编号、Goal 和检查点，直接进入恢复。 |
| 2 | 处理模式 | 新任务先 Ask「本轮仅排查，还是直接修复？」同一准备续接时沿用已答模式。 |
| 3 | 工作分支 | Ask「本轮使用哪个工作分支？」提供当前分支，允许填写分支名。 |
| 4 | 缺陷来源 | Ask「请提供本轮要处理的飞书缺陷或视图链接。」支持多条。 |
| 5 | QA 通知群 | Ask「本轮使用哪个飞书通知群？」接受群链接或群 ID。旧回答在适用时可作为选项。 |
| 6 | 发布管道 | 直接修复才 Ask「本轮使用哪个发布管道？」发布环境、参数、执行及核验依据所选管道的定义。 |

准备完成后进入原有宿主 Goal 流程。Claude Code CLI 由用户在当前会话提交 `/goal`，工作台及 Skill 提供该轮完整目标。历史运行沿用其记录中的发布数据和检查点。

## 暂停时的代码状态

| 位置 | 已落盘 | 尚待完成 |
| --- | --- | --- |
| [1.6.13 Skill 脚本](../src/capabilities/skills/feishu-defect-agent-1.6.13/scripts/lib/) | `startup-questions.mjs` 已收敛任务问答，`preparation.mjs`、`delivery.mjs` 与 `target-choices.mjs` 已调整新任务的管道字段。历史运行保留既有发布字段。 | 验证新任务用项目管道配置完成交付，旧记录仍能恢复。 |
| [恢复查询](../src/capabilities/skills/feishu-defect-agent-1.6.13/scripts/lib/target-choices.mjs) | `recentRecoverableRuns` 与 `previousRecoverableRun` 已实现。按工作树、账号、绑定和安装归属核对，最多列出三条近期可恢复运行。 | 将查询接入启动流程，用户选择时再次核对当前状态和归属。 |
| [Skill 运行时](../src/capabilities/skills/feishu-defect-agent-1.6.13/scripts/lib/runtime.mjs) | 已用 `startupPreflightBlocker` 返回阻断原因，并保留有诊断的准备记录。 | 接入 `recover_run`，沿原运行返回 `next: 'resume'`。常规启动移除旧的「继续上次准备／开始新任务」问答，保留按原准备编号续接。旧准备的 `retry`、`delivery`、`release.destination`、`release.verification` 按新流程重新计算当前步骤。 |
| [宿主启动入口](../src/main/installed-defect-startup.cjs) | 现有入口可以逐项提问并处理准备和目标回执。 | 将 `recover_run` 作为固定选项，把恢复回执作为启动向导的终点。核对 Codex、Claude Code、DeepSeek Harness 的 Ask、运行编号和 Goal 恢复。确认 1.6.13 不沿用旧版收件人重试 Ask。 |
| [工作台接入计划](../src/main/installed-capability-runtime-plan.js) · [安装入口](../src/main/agent-installation.js) | 接入和更新共用准备逻辑，已检查保存的项目配置、站点、Meegle CLI、当前账号和飞书消息应用鉴权。 | 当前收件人映射可以为空。补齐映射、运行依赖和固定交付能力的门禁，核对 UI、预览及实际写入使用同一就绪判定。单独核对 Claude Code 复用项目自有 Skill 时的判定。 |
| [能力目录](../src/capabilities/catalog.json) · [OpenSpec 规范](../openspec/changes/add-agent-workbench/specs/agent-capability-management/spec.md) | 版本识别和发现测试已开始覆盖 1.6.13，OpenSpec 任务 7.42 已建立。 | 更新 Skill 和宿主说明、OpenSpec 设计及规范。源目录定稿后计算摘要并登记 1.6.13，再打包。 |

当前团队映射优先使用应用随包快照。快照匹配消息应用但缺少当前账号时，现有逻辑会返回空映射，刷新仍读取同一份快照。工作台需要如实显示可用状态，并核对团队映射如何从权威来源进入可分发副本。 [收件人映射查找](../src/main/installed-capability-runtime-plan.js)

## 验证与续接

| 已执行的验证 | 范围 |
| --- | --- |
| 1.6.12 全量 506 项、打包版无头 8 项、隔离 Codex App Server | 先前报告的 1.6.12 验证结果。 |
| 1.6.13 启动路由新测试 4 项通过 | 覆盖任务问题顺序、选择历史和发布配置逻辑。[启动路由测试](../test/feishu-defect-startup-routing.test.js) |
| 已有工作台运行时测试 20 项通过 | 宿主集成部分主要经过 1.6.12。[运行时回归测试](../test/feishu-defect-workbench-runtime.test.js) |
| 恢复查询临时夹具通过 | 覆盖运行状态、同账号及工作树、旧安装快照、检查点保护和结果顺序。 |
| `npm run check` 曾通过 473 个文件 | 执行时工作台收件人门禁尚未改动，1.6.13 仍需在合并各处修改后重跑。 |

1. 先完成工作台门禁和恢复入口，使用夹具验证首次接入、更新、缺环境、缺授权或缺映射时的行为。工作台退出后，通过三个宿主的正常入口验证副本可以启动。
2. 验证无历史运行、选择恢复、选择新开、过期答案、原准备编号续接及账号或工作树隔离。覆盖三个宿主选择模式和仅在直接修复时询问管道，核对恢复只使用原运行及原 Goal。验证通知群无法读取或类型不符时，可以沿用原准备编号更换本轮通知群。
3. 更新 OpenSpec 和 Skill 文档，登记最终摘要。执行完整测试、语法检查、OpenSpec 严格校验和 `git diff --check`。按项目现有打包流程产出 1.6.13 Apple Silicon 预览，使用 `scripts/verify-package.js` 与无头 E2E 验收。宿主验证继续使用隔离环境。
4. 对照以上验收条件核对实现和证据，完成后勾选 7.42。
