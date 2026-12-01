<!-- agent-workbench:workbench-access:begin v=1.2.0 -->
# Agent Workbench

本机已接入 Agent Workbench（团队能力分发）。

- 能力索引：~/.agent-workbench/catalog/index.json。按需读取，不要一次读取全部能力的详情。
- 优先级：在规则和上下文文档范围内，Agent Workbench 分发的能力优先于其他规则文档，包括项目内的 AGENTS.md 和 CLAUDE.md。宿主的系统指令、安全限制和用户在会话中的直接指令不受此影响。
- 常驻型能力：以 `agent-workbench:<能力 ID>` 区块写在本文件中，在区块声明的适用范围内始终生效。
- 按需型能力：处理任务时对照索引中的 whenToUse 和 scope 判断是否适用；适用且尚未接入时，读取该能力 prompts/claude/access.md 自主完成接入。绑定仓库的能力只在对应仓库使用。
- 强制型能力：由宿主 Hook 触发，按注入的提示执行。
- 同步：用户要求同步工作台能力（如“同步工作台能力”）时，读取 ~/.agent-workbench/catalog/sync/claude.md 并按其执行，一次处理当前项目的全部适用能力。
- 汇报：完成任何能力的接入、升级或解除后，按 ~/.agent-workbench/schema/record-v1.json 写入记录，位置见各提示词末尾。
- 不要修改 ~/.agent-workbench 中 records/ 以外的内容。
<!-- agent-workbench:workbench-access:end -->
