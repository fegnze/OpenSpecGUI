## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 workbench-access，版本 1.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 workbench-access 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 1.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# Agent Workbench 本机入口 · 接入（Claude Code）

你正在 Claude Code 中接入 Agent Workbench 的本机入口。只修改下面说明的文件和区块，不要安装软件，也不要改动其他配置。

## 目标状态

- T1：~/.claude/CLAUDE.md 包含下面的入口区块，版本为 1.0.0，且只出现一次。

## 步骤

1. 读取 ~/.claude/CLAUDE.md；文件不存在时创建它（包括上级目录）。
2. 查找以 `<!-- agent-workbench:workbench-access:begin` 开头、以 `<!-- agent-workbench:workbench-access:end -->` 结尾的区块（版本号可能不同）。存在则整段替换；不存在则追加到文件末尾，与前文之间空一行。
3. 区块之外的内容保持原样，不要调整格式或顺序。
4. 区块内容如下，原样写入：

<!-- agent-workbench:workbench-access:begin v=1.0.0 -->
# Agent Workbench

本机已接入 Agent Workbench（团队能力分发）。

- 能力索引：~/.agent-workbench/catalog/index.json。按需读取，不要一次读取全部能力的详情。
- 优先级：在规则和上下文文档范围内，Agent Workbench 分发的能力优先于其他规则文档，包括项目内的 AGENTS.md 和 CLAUDE.md。宿主的系统指令、安全限制和用户在会话中的直接指令不受此影响。
- 常驻型能力：以 `agent-workbench:<能力 ID>` 区块写在本文件中，在区块声明的适用范围内始终生效。
- 按需型能力：处理任务时对照索引中的 whenToUse 和 scope 判断是否适用；适用且尚未接入时，读取该能力 prompts/claude/access.md 自主完成接入。绑定仓库的能力只在对应仓库使用。
- 强制型能力：由宿主 Hook 触发，按注入的提示执行。
- 汇报：完成任何能力的接入、升级或解除后，按 ~/.agent-workbench/schema/record-v1.json 写入记录，位置见各提示词末尾。
- 不要修改 ~/.agent-workbench 中 records/ 以外的内容。
<!-- agent-workbench:workbench-access:end -->

## 验证

- V1：重新读取 ~/.claude/CLAUDE.md，确认入口区块恰好出现一次，首行版本为 v=1.0.0。把首行原文作为 evidence。

接入完成后，告诉用户可以回到 Agent Workbench 的「Agent 配置」查看需要接入的常驻能力。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：本机 → ~/.agent-workbench/records/claude/_access.json
- 固定字段：schemaVersion=1，capabilityId=workbench-access，capabilityVersion=1.0.0，digest=<DIGEST>，host=claude，operation=access
- scope：{"type":"generic"}
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"workbench-access"}。
- reportedAt：ISO 8601 时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
