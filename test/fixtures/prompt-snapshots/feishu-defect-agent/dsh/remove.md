## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 feishu-defect-agent，版本 2.0.1，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 feishu-defect-agent 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.0.1）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# 飞书缺陷 Agent · 解除（DeepSeek Harness）

你正在 DeepSeek Harness 中解除 Agent Workbench 的 Skill「飞书缺陷 Agent」。运行记录会保留，以后重新接入可继续原任务。

## 目标状态

- T1：当前工作树不再为 DeepSeek Harness 提供飞书缺陷启动工具。

## 步骤

1. 在工作树中运行 `node "~/.agent-workbench/catalog/feishu-defect-agent/2.0.1/assets/kit/feishu-defect-setup.cjs" remove --host dsh --worktree "<工作树路径>"`。
2. 其他工作树或宿主仍在使用时，保留用户级 Skills 目录中的 feishu-defect-agent。

## 验证

- V1（T1）：setup 输出 removed:true，并写明登记的移除结果。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
解除时 verification 记录已删除的落位，result 为 achieved。

- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/feishu-defect-agent@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=feishu-defect-agent，capabilityVersion=2.0.1，digest=<DIGEST>，host=dsh，operation=remove
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"feishu-defect-agent"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
