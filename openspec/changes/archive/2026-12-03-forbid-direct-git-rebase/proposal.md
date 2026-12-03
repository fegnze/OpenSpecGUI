# Proposal: 禁止直接运行 git rebase，只用 git pull --rebase

## Why

上一版提示词让 Agent 直接运行 `git rebase --autostash origin/<主分支>`，并在冲突时运行 `git rebase --abort`。团队约定不允许 Agent 直接使用 `git rebase`，更新分支一律通过 `git pull --rebase`。

## What Changes

- 把当前分支更新到主分支改为 `git pull --rebase --autostash origin <主分支>`。
- 冲突时 Agent 不运行任何 rebase 子命令（含 --abort、--continue、--skip）：保持现场，用 `git status` 列出冲突文件并告诉成员；依赖最新代码的能力记为未达成，不继续这些能力的仓库步骤。
- 新增测试：扫描所有随包提示词与同步提示词模板，出现 `git rebase` 即失败。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 更新分支只用 `git pull --rebase`，冲突时不运行 rebase 子命令。

## Impact

同步提示词、OpenSpec 规范驱动开发提示词；git 流程测试改用 `git pull --rebase --autostash`；渲染版本升到 7。
