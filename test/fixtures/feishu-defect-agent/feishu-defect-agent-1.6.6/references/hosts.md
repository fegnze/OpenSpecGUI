# 宿主与委派

仅在接入宿主、创建目标/任务或委派具体缺陷时阅读。本文件描述适配协议，不假定某个产品版本始终提供同一组工具。

## 宿主发现与调用

在工作台配置飞书缺陷并选择接入的宿主。使用对应的 Git 工作树启动或重开宿主会话，检查 `workbench_feishu_defect_prepare` 已通过当前宿主接入。用 `node "<Skill 所在目录>/scripts/run-installed.cjs" doctor` 诊断本机运行环境。

Codex 可以直接使用当前会话的 Ask，也可以通过项目 MCP 连接提问。Claude Code 通过项目 MCP 提问，DeepSeek Harness 通过项目插件提问。会话保留已确认的选择，恢复时沿用原准备回执。

### Codex 提问

1. 确认当前会话实际提供同步 `request_user_input`，或同时提供 `request_user_input_async` 和可被用户消息唤醒的等待工具（例如 `clock.sleep`）。具备任一组合时，在首次调用或恢复 `workbench_feishu_defect_prepare` 时传 `ask_in_host: true`。同时可传本轮明确给出的选择。向导会返回当前一项和原准备编号。
2. 原样使用 `next_question` 的含义和选项，保留可选值与标签的对应关系。同步 Ask 可直接等待结果。使用异步 Ask 时只发一次提问，随后立刻调用可被用户消息唤醒的等待工具，保持当前回合。发出提问的成功回执只表示表单已打开。等待工具没有收到回复且当前回合仍支持继续等待时，继续等待同一问题，每次等待最多 60 秒。
3. 收到用户答复后，通过 `workbench_feishu_defect_prepare` 提交原 `preparation_id` 和对应的 `answer`，再处理新回执。用户跳过、取消或要求暂停时保留准备记录，结束等待。Ask 或等待工具实际不可用时，在普通对话中展示当前一项并等待答复。

## 原生目标与任务

先检查当前会话真实暴露的工具及调用限制。工具名称、创建权限与恢复方式由宿主决定；不要虚构 `Target`、`TaskCreate`、`create_goal` 或跨宿主统一 API。

1. 新运行通过 `workbench_feishu_defect_prepare` 进入[启动前向导](binding.md#启动前向导)。准备就绪后用原回执执行 `start`。保存返回的 `run_id`。恢复旧运行时复用原编号、选择和检查点。
2. Codex 的 `start` 返回 `awaiting_target` 时，使用宿主 Goal 工具检查当前会话。已有属于本轮的目标时复用。宿主允许且用户已经授权创建目标时，用回执中的完整 `goal_objective` 创建。宿主要求用户启动 Goal 时，展示该目标文本供用户操作。当前会话存在其他活动目标时，等待用户处理会话目标后再继续。
3. 在 Codex 用 `host-link --run ID --input FILE` 提交 `{"host":"codex","codex_goal":true}`。运行器从当前会话读取实际 Goal 并核对本轮目标。只有核验成功后才汇报 Target 已建立并执行 `refresh`。目标不可用时保留原编号。暂停后先在 Codex 恢复对应 Goal，再恢复本轮运行。
4. 为进入处理范围的缺陷建立逐项任务，任务注明处理模式。业务稳定键为 `(project_key, work_item_type, issue_id)`。REOPEN 增加尝试记录，恢复同一运行复用已有任务。通过 `host-link` 的 `tasks` 字段记录实际宿主任务标识。Codex 同时传入 `host: "codex"` 和 `codex_goal: true`。

若 Codex 报告 `CODEX_GOAL_QUERY_FAILED`，先核对当前会话确实有对应 Goal。当前权限限制了本机 Goal 查询时，按宿主的授权流程重试本次 Skill 命令。沿用原 Goal 和运行编号。

Claude Code 或 DeepSeek Harness 缺少原生目标或任务工具时，使用该宿主现有的运行记录并说明可用能力。工程已有 OPSX 计划时引用原计划。执行检查点只记录事实与回执。

空闲时保留原生 Target 为活动状态，并按 `next_refresh_at` 继续复查。用户手动暂停时保存检查点，手动停止时汇报停放项和未决事务。故障需要介入时保留恢复记录和实际结果。

## 具体缺陷的子任务

先由主 Agent 执行 `begin` 确认签名，再用 `worker` 准备任务材料。优先以精简或独立任务上下文派发；若宿主只提供继承上下文，说明真实行为，不把 fork 称作隔离。

交给子任务的最小材料：

- `worker` 返回的 `worker_prompt_path`、主 `run_id` 与缺陷 ID。
- 指定仓库或 worktree、目标基线和本轮模式。「仅排查」只读查看并运行不会修改源码的检查，交回结论和证据或需 QA 补证的具体项。「直接修复」还需指定允许修改的范围。
- 排查目的、相关依赖、工程必须执行的检查和证据保存位置。Codex 子任务读取 `worker` 提供的私有详情文件，需要补读时由关联 Goal 的主会话执行 `detail` 或 `relations` 并提供返回的证据路径。Claude Code 和 DeepSeek Harness 子任务可在原工作树使用所在宿主的接入入口补读。
- 返回结构与摘要预算。

任务提示只需说明本次具体目标，例如：

> 排查指定缺陷并在约定工程范围内完成可验证补丁。按指针读取必要详情和证据，遵循目标工程现有规则。主 Agent 已持有处理签名；你共用主运行 ID，不自行签名、提交、推送、发布、发消息或流转状态。交回结论、变更路径、实际验证及未决事项，日志保存文件。

不要要求每条缺陷并行。共享代码、依赖或交付通道时可以逐条串行委派；明确独立时再增加并发。工具权限、Bash 和 MCP 能力仍以宿主实际限制为准，提示词分工不构成强制只读沙箱。

## 子任务结果

子任务交回结构化结果后，由主 Agent 通过 `worker-result --run ID --issue ID --input FILE` 提交。至少提供以下字段。

- `conclusion`：结论及是否已获得可审查补丁。
- `changed_paths`：实际变更路径；无修改时为空数组。
- `tests`：`{command, result, evidence?}` 数组，写实际执行及结果；未执行则为空，并在未决事项说明原因。
- `evidence`：可读取的证据位置。
- `unresolved`：仍需主 Agent 或人工处理的问题。
- `log_paths`：完整日志位置，主 Agent 只在必要范围读取。

例如，描述不足而尚未修改的任务可以返回：

```json
{
  "conclusion": "描述仅为空模板，暂无法确认复现与预期行为。",
  "changed_paths": [],
  "tests": [],
  "evidence": [],
  "unresolved": ["请 QA 补充复现步骤及环境；当前未启动代码修改或测试。"],
  "log_paths": []
}
```

默认结果预算 8192 字节，超出时提供短摘要和证据指针，不能把全文拆成多条消息。主 Agent 仍须审查实际差异和验证证据，再统一交付。

宿主压缩、续接或任务切换前，保存签名、工程基线、任务/原生 ID、未决副作用及下一步的紧凑记录。没有 subAgent 时采用分段调查并明确降级，不丢弃这些检查点。

## 官方能力依据

- [Codex Skills](https://developers.openai.com/codex/skills/)
- [Codex subagents](https://developers.openai.com/codex/agent-configuration/subagents)
- [Claude Code Skills](https://code.claude.com/docs/en/skills)
- [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
