## MODIFIED Requirements

### Requirement: 同步开始时先获取远端
同步提示词 SHALL 在确定仓库后、判断各能力动作前，对有 origin 的仓库运行 `git fetch origin`，再对有 upstream 的当前分支运行 `git pull --rebase --autostash`，使本机代码和远端引用都是最新。提示词 MUST NOT 使用产生合并提交的拉取方式，MUST NOT 直接运行 `git rebase`（含 `--abort`、`--continue`、`--skip`），MUST NOT 因无关的未提交改动停下。遇到无法自动解决的真实冲突时，Agent MUST NOT 自行裁决语义冲突，SHALL 保持现场、列出冲突文件并告诉成员，把依赖最新代码的能力记为未达成；拉取停在冲突处的，由成员处理后自行继续。无 upstream、游离 HEAD 或获取失败时，Agent SHALL 跳过拉取并在汇总中注明，且 MUST NOT 执行需要推送的步骤。Agent MUST NOT 强制推送。

#### Scenario: 别人刚推送了迁移
- **WHEN** 主分支已有他人推送的仓库迁移而本机尚未获取，成员执行同步
- **THEN** Agent 先获取并拉取，随后识别主分支已迁移，不重复迁移

#### Scenario: 存在无关的未提交改动
- **WHEN** 工作树中有与接入无关的未提交改动，成员执行同步
- **THEN** 改动被自动收起并在拉取后还原，Agent 不因此停下

#### Scenario: 重放提交时冲突
- **WHEN** `git pull --rebase` 在重放本分支提交时遇到冲突
- **THEN** Agent 不运行任何 rebase 子命令，保持现场，列出冲突文件，依赖最新代码的能力记为未达成并说明原因

#### Scenario: 收起的改动与上游冲突
- **WHEN** 拉取成功，但还原收起内容时与上游冲突
- **THEN** Agent 列出冲突文件，说明改动保存在 stash 中，该能力记为未达成并说明原因

#### Scenario: 离线
- **WHEN** 获取远端失败
- **THEN** Agent 继续处理不依赖远端的能力，需要推送的迁移记为未达成并写明"无法获取远端"

### Requirement: 仓库迁移在主分支一次完成并提交推送
需要改动业务仓库的能力，其提示词 SHALL 把仓库迁移作为仓库级的一次性步骤：先获取并检查主分支；主分支已完成时 MUST NOT 在当前分支重做，Agent SHALL 运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，还原收起内容时迁移相关路径的冲突以主分支版本为准；主分支未完成时，Agent SHALL 基于远端主分支创建临时工作树完成迁移，遵循仓库自身的提交约定只暂存迁移文件，提交并推送到主分支，推送被拒绝时重新获取后重做而不强制推送。Agent MUST NOT 直接运行 `git rebase`，MUST NOT 改动用户当前工作树中与迁移无关的文件。更新改写了已推送分支的历史时，Agent SHALL 在汇总中提醒成员。记录 SHALL 写明主分支名和迁移提交的完整哈希。

#### Scenario: 首个成员接入
- **WHEN** WTC 主分支尚未迁移，成员在任意分支执行升级提示词
- **THEN** Agent 在临时工作树中完成迁移，提交并推送到 classic_vegas，记录中写明提交哈希，成员当前工作树中的其他改动不受影响

#### Scenario: 后续成员接入
- **WHEN** 主分支已完成迁移，另一成员在旧分支执行升级提示词
- **THEN** Agent 不重做迁移，运行 `git pull --rebase --autostash origin classic_vegas`，无关的未提交改动自动保留；完成后该能力显示「已接入」

#### Scenario: 工作树里有相同的未提交迁移
- **WHEN** 拉取后还原收起内容时，迁移相关路径与主分支版本冲突
- **THEN** 这些路径以主分支版本为准，其他路径的真实冲突才停下
