## ADDED Requirements

### Requirement: 同步开始时先获取远端
同步提示词 SHALL 在确定仓库后、判断各能力动作前，对有 origin 的仓库运行 `git fetch origin`，只更新远端引用。提示词 MUST NOT 使用 `git pull` 或在未征得用户同意时合并分支。获取失败时 Agent SHALL 继续并在汇总中注明远端信息可能不是最新，且 MUST NOT 执行需要推送的步骤。

#### Scenario: 别人刚推送了迁移
- **WHEN** 主分支已有他人推送的仓库迁移而本机尚未获取，成员执行同步
- **THEN** Agent 先获取远端，随后识别主分支已迁移，只引导合并，不重复迁移

#### Scenario: 离线
- **WHEN** 获取远端失败
- **THEN** Agent 继续处理不依赖远端的能力，需要推送的迁移记为未达成并写明"无法获取远端"
