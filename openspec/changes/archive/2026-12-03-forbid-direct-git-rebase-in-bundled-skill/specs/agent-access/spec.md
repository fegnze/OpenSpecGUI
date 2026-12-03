## ADDED Requirements

### Requirement: 随包 Skill 不直接运行 git rebase
工作台随包发布的 Skill 和提示词 MUST NOT 直接运行 `git rebase`，更新分支 SHALL 一律通过 `git pull --rebase`。冲突无法自行处理时，Skill SHALL 明确停止并提示用户，列出冲突文件和当前状态。

#### Scenario: 同步恢复流程
- **WHEN** Agent 按随包 git-commit Skill 的同步恢复流程更新落后于 upstream 的分支
- **THEN** 使用 `git pull --rebase`，遇到无法处理的冲突时停止并提示用户
