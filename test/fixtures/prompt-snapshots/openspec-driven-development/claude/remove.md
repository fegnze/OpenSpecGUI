## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 openspec-driven-development，版本 2.1.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 openspec-driven-development 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.1.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# 使用 OpenSpec 进行规范驱动开发 · 解除（Claude Code）

你正在 Claude Code 中解除 Agent Workbench 的能力「使用 OpenSpec 进行规范驱动开发」。只移除规范区块；OpenSpec CLI 和全局 Skills 可能被其他项目使用，保留不动。

## 目标状态

- T4：~/.claude/CLAUDE.md 中不再包含本能力的区块，也不包含旧接入方式的区块。

## 步骤

1. 读取 ~/.claude/CLAUDE.md；文件不存在时视为已解除。
2. 删除以 `<!-- agent-workbench:openspec-driven-development:begin` 开头、以 `<!-- agent-workbench:openspec-driven-development:end -->` 结尾的区块，以及所有以 `<!-- agent-workbench:rule:openspec-driven-development-` 开头的旧区块。区块之外的内容保持原样。
3. 删除 ~/.claude/agent-workbench/ 下各子目录中的 openspec-opsx-guide.md，再删除因此变空的目录。

## 验证

- V5（T4）：重新读取 ~/.claude/CLAUDE.md，确认两种区块都已不存在。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
解除时 verification 记录已删除的落位，result 为 achieved。

- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/claude/openspec-driven-development@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=openspec-driven-development，capabilityVersion=2.1.0，digest=<DIGEST>，host=claude，operation=remove
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"openspec-driven-development"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
