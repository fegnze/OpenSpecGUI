# 使用 OpenSpec 进行规范驱动开发 · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的能力「{{capability.name}}」（版本 {{capability.version}}）。按目标状态逐项对齐，已接入的项目直接验证，不要重复安装。

## 目标状态

- T1：本机全局 OpenSpec CLI 为 {{baselineVersion}}。
- T2：官方 OpenSpec Skills（{{skills}}）全局安装在 ~/.agents/skills/；Claude Code 可通过 ~/.claude/skills/ 读取。
- T3：适用仓库（{{repositories}}）的主分支不锁定自己的 OpenSpec 依赖，也不提交官方生成的 Skills 或命令；当前分支已包含这次仓库迁移。
- T4：{{host.contextFile}} 包含下面的规范区块，版本为 {{capability.version}}，且旧接入方式的区块已移除。

## 步骤

1. **CLI（T1）**：运行 `openspec --version`。不是 {{baselineVersion}} 时，确认 Node.js 满足 {{nodeRange}}，再运行 `npm install -g {{packageName}}@{{baselineVersion}}`。Node.js 版本不满足时停止，记录为未达成并说明原因。
2. **Skills（T2）**：运行 `openspec init --scope global --tools {{tools}} --no-animation`，然后确认上述每个 Skill 的 SKILL.md 都存在。
3. **项目（T3，仓库级，只在主分支做一次）**：当前工作目录不是适用仓库的工作树时，询问用户工作树路径；用户不提供时，T3 记为未达成并说明原因。在工作树中：
   1. 确定主分支：运行 `git symbolic-ref --short refs/remotes/origin/HEAD`（如 `origin/classic_vegas`），再运行 `git fetch origin <主分支>`（只更新远端引用，不要用 `git pull`）。获取失败时无法确认主分支状态，也无法推送：T3 记为未达成，reason 写明"无法获取远端"，不要继续迁移。
   2. 检查主分支是否已完成迁移：`git show origin/<主分支>:package.json` 的依赖中没有 `{{packageName}}`，且 `git ls-tree` 在 `origin/<主分支>` 中找不到 `.claude/skills/openspec*`、`.claude/skills/.openspec-target`、`.claude/commands/opsx`、`.codex/skills/openspec*`、`.agents/skills/openspec*`。
   3. **主分支已完成**：不要在当前分支重做迁移。当前分支（HEAD）仍有上述内容时，直接运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，不需要征得同意，也不要单独运行 rebase 命令。无关的未提交改动自动收起并还原；与迁移相同的未提交改动内容一致，会自动合并。仍有冲突时：提示 `Applying autostash resulted in conflicts` 的，对属于迁移的路径（上面检查的依赖清单、锁文件和各生成目录）运行 `git checkout HEAD -- <路径>` 并 `git reset -q -- <路径>` 采用主分支版本，其余冲突文件不要裁决，保留 stash，列给用户；拉取停在重放提交的冲突处（`git status` 显示 rebase in progress）的，保持现场，列出冲突文件交给用户，不要运行 rebase 的 `--abort`、`--continue`、`--skip`。仍有未解决冲突时 T3 记为未达成，reason 写明冲突文件和当前状态；全部解决后运行 `git stash drop`。更新改写了已推送分支的历史时，在汇总中提醒用户（需要时由用户决定如何推送），不要强制推送。
   4. **主分支未完成**：基于远端主分支创建临时工作树：`git worktree add --detach <临时目录> origin/<主分支>`。在临时工作树中移除依赖清单和锁文件中的 `{{packageName}}`、官方生成的 Skills 和命令；项目自写的治理脚本、测试、文档和 OpenSpec 配置如引用了旧入口，一并修改，并运行项目自己的检查。遵循仓库的提交约定（项目内有提交规范或提交 Skill 时按它执行），只暂存这次迁移的文件，提交后运行 `git push origin HEAD:<主分支>`。推送被拒绝时重新获取主分支并在其上重做，不要强制推送。完成后删除临时工作树，并按第 3 步把当前分支更新到主分支。不要改动用户当前工作树中与迁移无关的文件。
   5. 记录 V4 的 evidence：主分支名、迁移提交的完整哈希（主分支此前已完成时写包含迁移的那次提交），以及当前分支是否已包含。
4. **规范区块（T4）**：读取 {{host.contextFile}}（不存在则创建）。删除所有以 `<!-- {{legacyBlockPrefix}}` 开头的旧区块（到对应的 `:end -->` 为止）。查找以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块：存在则整段替换，否则追加到文件末尾，与前文空一行。区块之外的内容保持原样。区块内容如下，原样写入：

{{blockContent}}

5. **清理旧副本**：删除 {{host.configDir}}/agent-workbench/ 下各子目录中的 openspec-opsx-guide.md，再删除因此变空的目录。不要删除其他文件。

## 验证

- V1（T1）：`openspec --version` 的输出。
- V2（T2）：逐个确认 ~/.agents/skills/<Skill>/SKILL.md 存在。
- V3（T2，仅 Claude Code）：~/.claude/skills/openspec/SKILL.md 可读取。
- V4（T3）：主分支名、迁移提交的完整哈希，以及当前分支是否已包含。
- V5（T4）：本能力的区块恰好出现一次且首行版本为 v={{capability.version}}，旧区块已不存在。

每条验证在记录中单独写一项，evidence 写实际看到的结果。