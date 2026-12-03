# WTC 提交与推送 · 接入（{{host.name}}）

你正在 {{host.name}} 中接入 Agent Workbench 的 Skill「{{capability.name}}」（版本 {{capability.version}}）。本 Skill 自成整体，不依赖仓库里的提交类 Skill、规则文档或项目脚本；仓库迁移只改下面说明的位置。

## 目标状态

- T1：{{host.skillsDir}}/{{skillName}}/ 与随包的 Skill 完全一致。
- T2：工作树中没有 Agent Workbench 旧接入方式留下的 {{skillName}} 副本和本地忽略区块。
- T3：适用仓库（{{repositories}}）的主分支不再自带早期 {{skillName}} Skill，也不再引用它；当前分支已包含这次仓库迁移。

## 步骤

1. **安装（T1）**：把 {{capability.dir}}/assets/skill/{{skillName}}/ 完整复制到 {{host.skillsDir}}/{{skillName}}/（不存在则创建，存在则整体替换，包括 scripts/ 和 references/）。不要修改其中的文件。
2. **确认仓库**：本能力只适用于 {{repositories}}。当前工作目录不是该仓库的工作树时，询问用户工作树路径；用户不提供时，T2、T3 记为未达成并说明原因，T1 仍可完成。
3. **清理旧接入（T2）**：读取工作树的 `.git/info/exclude`（用 `git rev-parse --git-path info/exclude` 定位）。对每个 `# BEGIN Agent Workbench <路径> <宿主> {{skillName}}` 区块，删除区块中列出的、仍未被 Git 跟踪的文件和目录，再删除整个区块（含 `# END` 行）。不要动其他区块和已跟踪的文件。
4. **项目（T3，仓库级，只在主分支做一次）**：
   1. 确定主分支：运行 `git symbolic-ref --short refs/remotes/origin/HEAD`（如 `origin/classic_vegas`），再运行 `git fetch origin <主分支>`（只更新远端引用）。获取失败时无法确认主分支状态，也无法推送：T3 记为未达成，reason 写明"无法获取远端"，不要继续迁移。
   2. 检查主分支是否已完成：`git ls-tree origin/<主分支>` 中找不到 `.claude/skills/{{skillName}}`、`.agents/skills/{{skillName}}`、`.codex/skills/{{skillName}}`。
   3. **主分支已完成**：不要在当前分支重做。当前分支（HEAD）仍有这些目录时，直接运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，不需要征得同意，也不要单独运行 rebase 命令。无关的未提交改动自动收起并还原。仍有冲突时：提示 `Applying autostash resulted in conflicts` 的，对属于迁移的路径运行 `git checkout HEAD -- <路径>` 并 `git reset -q -- <路径>` 采用主分支版本，其余冲突文件不要裁决，保留 stash，列给用户；拉取停在重放提交的冲突处（`git status` 显示 rebase in progress）的，保持现场，列出冲突文件交给用户，不要运行 rebase 的 `--abort`、`--continue`、`--skip`。仍有未解决冲突时 T3 记为未达成，reason 写明冲突文件和当前状态；全部解决后运行 `git stash drop`。更新改写了已推送分支的历史时，在汇总中提醒用户，不要强制推送。
   4. **主分支未完成**：基于远端主分支创建临时工作树：`git worktree add --detach <临时目录> origin/<主分支>`。在其中：删除 `.claude/skills/{{skillName}}/`（以及已提交的 `.agents/skills/{{skillName}}`、`.codex/skills/{{skillName}}`）；从 `.claude/plugins.json` 等清单中移除登记该 Skill 的条目；把 AGENTS.md、CLAUDE.md、其他 Skill 和文档中指向仓库内该 Skill 的链接或路径，改成"Agent Workbench 分发的 {{skillName}} Skill"，规则本身保留；项目的治理脚本、规范或测试把该 Skill 文件列为必须存在或必须读取的，按项目自己的 OpenSpec 流程（先读取项目规范和 AGENTS.md）同步修改，并运行项目自己的检查。提交时按本 Skill（{{host.skillsDir}}/{{skillName}}/ 中已安装的）的规则，只暂存这次迁移的文件，提交后运行 `git push origin HEAD:<主分支>`。推送被拒绝时重新获取主分支并在其上重做，不要强制推送。完成后删除临时工作树，并按上一条把当前分支更新到主分支。不要改动用户当前工作树中与迁移无关的文件。
   5. 记录 V3 的 evidence：主分支名、迁移提交的完整哈希（主分支此前已完成时写包含迁移的那次提交），以及当前分支是否已包含。

## 验证

- V1（T1）：比对 {{host.skillsDir}}/{{skillName}}/ 与 {{capability.dir}}/assets/skill/{{skillName}}/ 的文件清单和 SKILL.md 内容一致。
- V2（T2）：`.git/info/exclude` 中已没有 {{skillName}} 的旧区块，列出删除的文件。
- V3（T3）：主分支名、迁移提交的完整哈希，以及当前分支是否已包含。
