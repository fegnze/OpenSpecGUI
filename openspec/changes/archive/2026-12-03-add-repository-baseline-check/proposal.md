# Proposal: 仓库迁移在主分支一次完成，工作台只读检查仓库基线

## Why

「使用 OpenSpec 进行规范驱动开发」接入时会改动业务仓库（移除项目锁定的 OpenSpec 依赖、官方生成文件，并更新治理脚本），但提示词只把改动留在工作树，由成员自行提交；工作台也只凭 Agent 自证判断这一项。改动未提交或被还原、成员切换到旧分支时，工作台仍显示正常；两台机器还各自重复做了同一次迁移。

## What Changes

- 提示词把仓库迁移作为仓库级、一次性的步骤：以远端主分支为基线，主分支已完成则只引导合并，未完成则在临时工作树中完成迁移、按仓库约定提交并推送到主分支，记录写明提交哈希。
- 新增只读检查 `repo-baseline`：比对主分支、当前分支和工作树中应移除的路径与依赖，给出"未提交到主分支 / 当前分支需合并主分支 / 只在当前分支 / 工作树重新出现"等明确原因。
- OpenSpec 规范驱动开发的 T3 改由工作台检查，能力升到 2.1.0。
- 公开参数约定：baselineVersion、nodeRange、skills 由测试锁定，WTC 治理脚本可依赖。
- 状态名「已达成」改为「已接入」。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-status`: 新增仓库基线只读检查；状态名改为「已接入」。
- `agent-access`: 仓库迁移在主分支一次完成并提交推送。
- `capability-catalog`: 能力参数中的公开约定。
- `desktop-workbench`: 状态名改为「已接入」。

## Impact

`capability-probes` 新增探测类型，`capability-records` 允许探测给出状态，`prompt-capability-service` 传入当前项目根目录；OpenSpec 能力的声明与提示词；状态文案、规范、文档和测试。
