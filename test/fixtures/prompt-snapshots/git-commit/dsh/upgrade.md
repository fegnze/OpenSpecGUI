## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 git-commit，版本 2.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 git-commit 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# WTC 提交与推送 · 升级（DeepSeek Harness）

你正在 DeepSeek Harness 中升级 Agent Workbench 的 Skill「WTC 提交与推送」（版本 2.0.0）。只改动下面说明的位置，不要改动业务代码。

## 目标状态

- T1：~/.agents/skills/git-commit/ 与随包的 Skill 一致；或当前仓库已自带 git-commit Skill。
- T2：工作树中没有 Agent Workbench 旧接入方式留下的 git-commit 副本和本地忽略区块。

## 步骤

1. **确认仓库**：本 Skill 只适用于 github.com/luckyzen/worldtourcasino。当前工作目录不是该仓库的工作树时，询问用户工作树路径；用户不提供时，T2 记为未通过并说明原因，T1 仍可完成。
2. **仓库自带的 Skill**：检查仓库中已提交的 `.claude/skills/git-commit/SKILL.md`、`.agents/skills/git-commit/SKILL.md`、`.codex/skills/git-commit/SKILL.md`（用 `git ls-files` 判断是否已提交）。存在时沿用仓库的 Skill，跳过第 3 步，在 V1 中写明路径。
3. **安装（T1）**：把 ~/.agent-workbench/catalog/git-commit/2.0.0/assets/skill/git-commit/ 完整复制到 ~/.agents/skills/git-commit/（不存在则创建，存在则整体替换）。不要修改其中的文件。
4. **清理旧接入（T2）**：读取工作树的 `.git/info/exclude`（用 `git rev-parse --git-path info/exclude` 定位）。对每个 `# BEGIN Agent Workbench <路径> <宿主> git-commit` 区块，删除区块中列出的、仍未被 Git 跟踪的文件和目录，再删除整个区块（含 `# END` 行）。不要动其他区块和已跟踪的文件。

## 验证

- V1（T1）：比对 ~/.agents/skills/git-commit/SKILL.md 与 ~/.agent-workbench/catalog/git-commit/2.0.0/assets/skill/git-commit/SKILL.md 内容一致；或写出仓库 Skill 的路径。
- V2（T2）：`.git/info/exclude` 中已没有 git-commit 的旧区块，列出删除的文件。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/git-commit@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=git-commit，capabilityVersion=2.0.0，digest=<DIGEST>，host=dsh，operation=upgrade
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"git-commit"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
