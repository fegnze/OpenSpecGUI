# Proposal: 同步开始时先获取远端，判断依据保持最新

## Why

仓库基线检查和迁移提示词都依据本机已有的远端分支信息，但同步提示词在判断前没有获取远端。别人刚推送的迁移，本机未获取时会被误判为"主分支尚未迁移"，Agent 还可能重复迁移。

## What Changes

- 同步提示词在确定仓库后运行 `git fetch origin`：只更新远端引用，不用 `git pull`，不改动工作树和当前分支；失败时继续但注明远端信息可能不是最新，并且不执行需要推送的步骤。
- OpenSpec 规范驱动开发的 T3 在获取失败时不继续迁移，记为未达成并写明原因。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 同步开始时先获取远端。

## Impact

同步提示词渲染版本升到 5；OpenSpec 规范驱动开发提示词。
