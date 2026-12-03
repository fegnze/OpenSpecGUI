# Proposal: 随包 git-commit Skill 不再直接运行 git rebase

## Why

随包发布的 WTC git-commit Skill 的恢复流程直接写了 `git rebase @{upstream}`，与"更新分支只用 git pull --rebase"的团队约定冲突。

## What Changes

- `references/sync-recovery.md` 中的 `git rebase @{upstream}` 改为 `git pull --rebase`；冲突边界改为"无法处理的冲突明确停止并提示用户"。
- `NOTICE.md` 记录这处改动。
- 提示词扫描测试覆盖随包的 git-commit Skill。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 更新分支只用 `git pull --rebase`，覆盖随包 Skill。

## Impact

`src/capabilities/skills/git-commit` 的 Skill 内容与 NOTICE；git-commit 能力摘要变化，已接入的宿主会显示「待升级」，升级提示词会重新安装 Skill。
