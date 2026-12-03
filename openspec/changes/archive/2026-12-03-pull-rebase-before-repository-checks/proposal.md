# Proposal: 同步时真实拉取并变基，只有冲突才停下

## Why

上一版为避免改动当前分支，同步提示词只获取远端（fetch）、禁止 pull，并要求把主分支合并进当前分支前先征得同意。结果是本机代码不更新，接入状态只能靠 Agent 声明；无关的未提交改动也成了阻碍。

## What Changes

- 同步提示词在获取远端后，对有 upstream 的当前分支运行 `git pull --rebase --autostash`：无关的未提交改动自动收起并还原，不需要成员处理。
- 仓库迁移提示词：主分支已完成而当前分支未包含时，直接 `git rebase --autostash origin/<主分支>`，不再征得同意、不使用合并提交；还原收起内容时，迁移相关路径的冲突以主分支版本为准，其他路径的真实冲突才停下。
- 遇到无法自动解决的真实冲突：Agent 运行 `git rebase --abort` 恢复原状，列出冲突文件交给成员，该项记为未达成；不自行裁决语义冲突。
- Agent 不强制推送；变基改写了已推送分支的历史时，在汇总中提醒成员，由成员决定如何推送。
- 无 upstream、游离 HEAD 或获取失败时，跳过拉取并在汇总中注明。
- 只读检查的提示文字由"合并主分支"改为"更新到主分支"。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 同步开始时先获取并变基拉取；仓库迁移直接变基到主分支。
- `capability-status`: 基线检查的提示文字。

## Impact

同步提示词和 OpenSpec 规范驱动开发提示词、探测提示文字及测试；渲染版本升到 6。
