## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 wtc-new-account，版本 1.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 wtc-new-account 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 1.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# WTC Agent 建号 · 升级（DeepSeek Harness）

你正在 DeepSeek Harness 中升级 Agent Workbench 的 Skill「WTC Agent 建号」（版本 1.0.0）。本 Skill 只含说明、参考文档和环境清单，不含需要安装依赖的脚本，也不依赖仓库里的文件。

## 目标状态

- T1：~/.agents/skills/wtc-new-account/ 与随包的 Skill 完全一致，包括环境清单 environments.json。
- T2：环境清单中每个启用的环境，其管理 MCP 都已登记在本宿主。

## 环境清单（随能力发布，共 1 项）

| 环境 id | 名称 | 产品 | 状态 | MCP 登记名 | 页面地址 | 选服标签 | 默认关卡 |
|---|---|---|---|---|---|---|---|
| cv-test1 | CV 测试一服 | cv | 启用 | cv-test1 | http://localhost:3307/ | 测试服 | 276 |

清单由 Agent Workbench 维护和发布，随 Skill 一起复制到 ~/.agents/skills/wtc-new-account/environments.json。不要手工改它；需要新增或调整环境时，告诉用户由 Agent Workbench 发布新版本。

## 步骤

1. **安装（T1）**：把 ~/.agent-workbench/catalog/wtc-new-account/1.0.0/assets/skill/wtc-new-account/ 完整复制到 ~/.agents/skills/wtc-new-account/（不存在则创建，存在则整体替换，包括 references/ 和 environments.json）。不要修改其中的文件。
2. **检查依赖（T2）**：本 Skill 要用各启用环境的管理 MCP（`cv-test1`）改玩家数据，并要宿主能操作本机 Chrome（截图、点击、键入）。对每个启用的环境：能力索引中有 id 与 MCP 登记名相同的能力时，按它的提示词中"列出登记"的方式确认本宿主已登记；没有对应能力时用宿主自己的 MCP 列表命令确认。不要读取或回显令牌。某个环境的 MCP 未登记时，提示用户先接入对应的 MCP 能力，T2 记为未达成并写明是哪几个环境，T1 仍可完成。
3. 不要改动仓库中的任何文件。

## 验证

- V1（T1）：比对 ~/.agents/skills/wtc-new-account/ 与 ~/.agent-workbench/catalog/wtc-new-account/1.0.0/assets/skill/wtc-new-account/ 的文件清单、SKILL.md 和 environments.json 内容一致。
- V2（T2）：逐个环境写明本宿主是否看到其 MCP 登记，不要写令牌。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/wtc-new-account@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=wtc-new-account，capabilityVersion=1.0.0，digest=<DIGEST>，host=dsh，operation=upgrade
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"wtc-new-account"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
