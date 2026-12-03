## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 google-drive，版本 3.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 google-drive 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 3.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# Google Drive · 解除（DeepSeek Harness）

你正在 DeepSeek Harness 中解除 Agent Workbench 的工具「Google Drive」。gws 和官方 Skills 可能被其他宿主或其他用途使用，只做下面的检查，不要卸载。

## 目标状态

- T1：本宿主不再由 Agent Workbench 管理此工具。

## 步骤

1. 查看 ~/.agent-workbench/records/ 下其他宿主目录中是否有 google-drive 的已接入记录。没有其他宿主在用，且 ~/.agents/skills 下的 gws-shared、gws-drive、gws-docs 是指向 `~/.agents/skills` 的符号链接时，删除这些链接；其他情况保留。
2. 不要卸载 gws，也不要退出它的登录。

## 验证

- V1（T1）：写明删除或保留了哪些 Skill 链接及原因。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
解除时 verification 记录已删除的落位，result 为 achieved。

- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：本机 → ~/.agent-workbench/records/dsh/google-drive.json
- 固定字段：schemaVersion=1，capabilityId=google-drive，capabilityVersion=3.0.0，digest=<DIGEST>，host=dsh，operation=remove
- scope：{"type":"generic"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"google-drive"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
