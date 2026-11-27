# 宿主与委派

仅在接入宿主、创建目标/任务或委派具体缺陷时阅读。本文件描述适配协议，不假定某个产品版本始终提供同一组工具。

## 宿主发现与调用

在工作台配置飞书缺陷并接入所用宿主。使用对应的 Git 工作树启动或重开宿主会话，检查 `workbench_feishu_defect_prepare` 已通过当前宿主接入。用 `doctor` 诊断本机运行环境。

Codex 可以直接使用当前会话的 Ask，也可以通过项目 MCP 连接提问。Claude Code 通过项目 MCP 提问，DeepSeek Harness 通过项目插件提问。会话保留已确认的选择，恢复时沿用原准备回执。

三个宿主的启动顺序相同：恢复任务（仅有候选时）、处理模式、工作分支、缺陷来源、QA 通知群、发布管道（仅直接修复）。恢复选项按运行状态、账号、工作树和安装归属筛选，最多三条，`recover_run` 只接受列出的选项。

### Claude Code 命令入口

用 `workbench_feishu_defect_prepare` 启动并获取运行回执。工具用原生 Ask 先询问是否恢复已有运行（仅有候选时），再询问新一轮的处理模式，然后按缺项逐项提问。预检就绪后直接创建运行，收到 `awaiting_target` 后提示用户在同一会话执行回执指定的 `/goal`，然后用当前 Skill 的 `scripts/run-installed.cjs` 关联原运行。收到 `status: "recovered"` 时，提示用户在同一会话用回执的 `goal_objective` 执行 `/goal`，对原 `run_id` 执行 `host-link`，再执行 `resume`。接入文件缺失、失效或仍指向旧版本时，在工作台核对并更新 Claude Code 接入，重开会话后沿用原准备编号或运行编号。

### DeepSeek Harness 命令入口

用户发起任务后，`workbench_feishu_defect_prepare` 先通过原生 Ask 询问是否恢复已有运行（仅有候选时），再询问处理模式并逐项询问缺项。预检就绪后，工具直接返回运行回执，并在当前回合支持原生创建时建立并关联 Goal。选择恢复且原运行尚未关联 Goal 时，工具同样建立并关联原 Goal。回执 `next: "resume"` 时对原 `run_id` 执行 `resume`。等待 Goal 时按下文处理，收到 `next: "refresh"` 时立即扫描。恢复准备或运行时沿用原编号。

用 `workbench_feishu_defect_run` 调用后续命令。把子命令放入 `command`，`--run`、`--issue`、`--phase` 和 `--transition` 分别对应 `run_id`、`issue`、`phase` 和 `transition`。原来存入输入文件的 JSON 对象直接传给 `input`。例如 `{"command":"refresh","run_id":"实际运行编号"}`。当前会话的原生 Goal 由插件读取。

### Codex 提问

1. 当前会话提供同步 `request_user_input`，或同时提供 `request_user_input_async` 和可被用户消息唤醒的等待工具（例如 `clock.sleep`）时，在调用 `workbench_feishu_defect_prepare` 时传 `ask_in_host: true`。其他会话由启动工具尝试 MCP 表单。
2. 收到 `next_action: "ask_user"` 后，下一次工具调用就是原生 Ask。用这一张表单原样展示 `next_question.question` 和选项标签，保留标签与值的对应关系。仅当 Ask 或等待工具实际不可用时，在普通对话展示当前问题一次。
3. 恢复问题的字段为 `recover_run`，值是列出的原运行编号或 `new`。选择恢复后工具返回 `status: "recovered"`，按回执的 `next` 关联原 Goal 或执行 `resume`，不再执行 `start`。
4. 同步 Ask 直接等待答复。异步 Ask 发出后，立即调用可被用户消息唤醒的等待工具。每次最多等 60 秒，仍无答复且能继续等待时沿用同一表单。收到用户答复后，下一个调用是向原工具提交 `preparation_id` 和带有原 `question_id` 的 `answer`。跳过、取消或收到 `next_action: "wait_for_user"` 时，保留准备编号，等用户明确继续。

## 原生目标与任务

保留启动回执中的 `run_id`。需要关联 Goal 时，使用回执中的完整 `goal_objective`。已有本轮目标时复用。当前会话有其他活动 Goal 时，通过宿主原生 Ask 提示用户处理该目标。

| 宿主 | 建立 Goal | `host-link` 的输入 |
|---|---|---|
| Codex | 当前会话有原生 Goal 工具且允许创建时，传入回执中的完整目标文本。需要用户从界面设置时，给出完整目标文本。 | `{"host":"codex","codex_goal":true}` |
| Claude Code | 请用户在原会话运行一条 `/goal <完整目标文本>`。该命令启动下一回合，继续用原运行编号关联。 | `{"host":"claude-code","native_goal":true}` |
| DeepSeek Harness | 在当前主会话用 `get_goal` 检查。实时用户回合提供原生 `create_goal` 时，用完整目标文本创建。需要用户操作时，给出 `/goal <完整目标文本>`。 | `{"host":"dsh","native_goal":true}` |

关联通过后才汇报 Target 已建立并执行 `refresh`。如果没有 Goal、目标不符或宿主无法核验，保留原编号和检查点，按回执处理具体问题。若 Codex 的查询被权限拦截，按宿主授权流程重试本次 Skill 命令。Claude Code 需要可用的 `/goal` 和本机当前会话记录。DeepSeek Harness 需要主会话加载已更新的项目插件及原生 Goal 服务。

为进入处理范围的缺陷建立逐项任务，任务注明处理模式。业务稳定键为 `(project_key, work_item_type, issue_id)`。REOPEN 增加尝试记录，恢复同一运行复用已有任务。宿主提供任务工具时，在 `host-link` 输入中附上实际 `tasks` 映射。工程已有 OPSX 计划时引用原计划。

### 暂停恢复与停止

空闲时保持 Goal 活动，并按 `next_refresh_at` 复查。暂停或停止时先保存 Skill 检查点，再同步宿主。权限或故障中断时保留运行编号与未决事项。

- Codex 使用当前会话支持的原生 Goal 控制。恢复原 Goal 后执行 `resume`。
- Claude Code 用当前会话的 `/goal clear` 停止原生循环。暂停后继续时，在同一会话用原目标文本重新设置 `/goal`，对原运行执行 `host-link`，再执行 `resume`。
- DeepSeek Harness 的持久暂停用 `/goal pause`，恢复用 `/goal resume`。重开会话时先恢复原 Goal 的执行状态，再执行 Skill 的 `resume`。停止时用 `/goal clear` 清除当前原生 Goal。

## 具体缺陷的子任务

先由主 Agent 执行 `begin` 确认签名，再用 `worker` 准备任务材料。优先以精简或独立任务上下文派发；若宿主只提供继承上下文，说明真实行为，不把 fork 称作隔离。

交给子任务的最小材料：

- `worker` 返回的 `worker_prompt_path`、主 `run_id` 与缺陷 ID。
- 指定仓库或 worktree、目标基线和本轮模式。「仅排查」只读查看并运行不会修改源码的检查，交回结论和证据或需 QA 补证的具体项。「直接修复」还需指定允许修改的范围。
- 排查目的、相关依赖、工程必须执行的检查和证据保存位置。子任务读取 `worker` 提供的私有详情文件。需要补读时由关联 Goal 的主会话执行 `detail` 或 `relations` 并提供返回的证据路径。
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
- [Claude Code Goal](https://code.claude.com/docs/en/goal)
- [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
