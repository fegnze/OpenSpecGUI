## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 wtc-new-account，版本 1.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 wtc-new-account 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 1.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# WTC Agent 建号 · 解除（DeepSeek Harness）

你正在 DeepSeek Harness 中解除 Agent Workbench 的 Skill「WTC Agent 建号」。

## 目标状态

- T1：本宿主不再使用 Agent Workbench 安装的 wtc-new-account Skill。

## 步骤

1. ~/.agents/skills 可能由多个宿主共用（Codex 与 DeepSeek Harness 都读取 ~/.agents/skills）。先查看 ~/.agent-workbench/records/ 下其他宿主目录中是否有 wtc-new-account 的记录，且 operation 不是 remove、result 为 achieved。
2. 没有其他宿主在用时，删除 ~/.agents/skills/wtc-new-account/；有其他宿主在用时保留，在 evidence 中写明哪个宿主仍在使用。
3. 不要删除各环境管理 MCP 的登记，也不要改动其他 Skill。

## 验证

- V1（T1）：写明 ~/.agents/skills/wtc-new-account/ 是否已删除，或因其他宿主在用而保留。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
解除时 verification 记录已删除的落位，result 为 achieved。

- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/wtc-new-account@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=wtc-new-account，capabilityVersion=1.0.0，digest=<DIGEST>，host=dsh，operation=remove
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"wtc-new-account"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
