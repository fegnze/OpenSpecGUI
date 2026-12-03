## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 git-commit，版本 3.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 git-commit 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 3.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# WTC 提交与推送 · 升级（DeepSeek Harness）

你正在 DeepSeek Harness 中升级 Agent Workbench 的 Skill「WTC 提交与推送」（版本 3.0.0）。本 Skill 自成整体，不依赖仓库里的提交类 Skill、规则文档或项目脚本；仓库迁移只改下面说明的位置。

## 目标状态

- T1：~/.agents/skills/git-commit/ 与随包的 Skill 完全一致。
- T2：工作树中没有 Agent Workbench 旧接入方式留下的 git-commit 副本和本地忽略区块。
- T3：适用仓库（github.com/luckyzen/worldtourcasino）的主分支不再自带早期 git-commit Skill，也不再引用它；当前分支已包含这次仓库迁移。

## 步骤

1. **安装（T1）**：把 ~/.agent-workbench/catalog/git-commit/3.0.0/assets/skill/git-commit/ 完整复制到 ~/.agents/skills/git-commit/（不存在则创建，存在则整体替换，包括 scripts/ 和 references/）。不要修改其中的文件。
2. **确认仓库**：本能力只适用于 github.com/luckyzen/worldtourcasino。当前工作目录不是该仓库的工作树时，询问用户工作树路径；用户不提供时，T2、T3 记为未达成并说明原因，T1 仍可完成。
3. **清理旧接入（T2）**：读取工作树的 `.git/info/exclude`（用 `git rev-parse --git-path info/exclude` 定位）。对每个 `# BEGIN Agent Workbench <路径> <宿主> git-commit` 区块，删除区块中列出的、仍未被 Git 跟踪的文件和目录，再删除整个区块（含 `# END` 行）。不要动其他区块和已跟踪的文件。
4. **项目（T3，仓库级，只在主分支做一次）**：
   1. 确定主分支：运行 `git symbolic-ref --short refs/remotes/origin/HEAD`（如 `origin/classic_vegas`），再运行 `git fetch origin <主分支>`（只更新远端引用）。获取失败时无法确认主分支状态，也无法推送：T3 记为未达成，reason 写明"无法获取远端"，不要继续迁移。
   2. 检查主分支是否已完成：`git ls-tree origin/<主分支>` 中找不到 `.claude/skills/git-commit`、`.agents/skills/git-commit`、`.codex/skills/git-commit`。
   3. **主分支已完成**：不要在当前分支重做。当前分支（HEAD）仍有这些目录时，直接运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，不需要征得同意，也不要单独运行 rebase 命令。无关的未提交改动自动收起并还原。仍有冲突时：提示 `Applying autostash resulted in conflicts` 的，对属于迁移的路径运行 `git checkout HEAD -- <路径>` 并 `git reset -q -- <路径>` 采用主分支版本，其余冲突文件不要裁决，保留 stash，列给用户；拉取停在重放提交的冲突处（`git status` 显示 rebase in progress）的，保持现场，列出冲突文件交给用户，不要运行 rebase 的 `--abort`、`--continue`、`--skip`。仍有未解决冲突时 T3 记为未达成，reason 写明冲突文件和当前状态；全部解决后运行 `git stash drop`。更新改写了已推送分支的历史时，在汇总中提醒用户，不要强制推送。
   4. **主分支未完成**：基于远端主分支创建临时工作树：`git worktree add --detach <临时目录> origin/<主分支>`。在其中：删除 `.claude/skills/git-commit/`（以及已提交的 `.agents/skills/git-commit`、`.codex/skills/git-commit`）；从 `.claude/plugins.json` 等清单中移除登记该 Skill 的条目；把 AGENTS.md、CLAUDE.md、其他 Skill 和文档中指向仓库内该 Skill 的链接或路径，改成"Agent Workbench 分发的 git-commit Skill"，规则本身保留；项目的治理脚本、规范或测试把该 Skill 文件列为必须存在或必须读取的，按项目自己的 OpenSpec 流程（先读取项目规范和 AGENTS.md）同步修改，并运行项目自己的检查。提交时按本 Skill（~/.agents/skills/git-commit/ 中已安装的）的规则，只暂存这次迁移的文件，提交后运行 `git push origin HEAD:<主分支>`。推送被拒绝时重新获取主分支并在其上重做，不要强制推送。完成后删除临时工作树，并按上一条把当前分支更新到主分支。不要改动用户当前工作树中与迁移无关的文件。
   5. 记录 V3 的 evidence：主分支名、迁移提交的完整哈希（主分支此前已完成时写包含迁移的那次提交），以及当前分支是否已包含。

## 验证

- V1（T1）：比对 ~/.agents/skills/git-commit/ 与 ~/.agent-workbench/catalog/git-commit/3.0.0/assets/skill/git-commit/ 的文件清单和 SKILL.md 内容一致。
- V2（T2）：`.git/info/exclude` 中已没有 git-commit 的旧区块，列出删除的文件。
- V3（T3）：主分支名、迁移提交的完整哈希，以及当前分支是否已包含。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/git-commit@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=git-commit，capabilityVersion=3.0.0，digest=<DIGEST>，host=dsh，operation=upgrade
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"git-commit"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
