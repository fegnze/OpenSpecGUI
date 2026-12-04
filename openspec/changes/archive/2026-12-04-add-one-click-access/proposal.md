# Proposal: 一键接入 / 升级提示词

## Why

接入和升级要在每个宿主的卡片上分别复制提示词、分别交给对应的 Agent，宿主多时很繁琐，也容易漏掉某个宿主。

## What Changes

- 「本机接入」新增一个「复制一键接入 / 升级提示词」按钮。提示词交给任意一个 Agent，它检测本机是否存在 Codex、Claude Code、DeepSeek Harness，对存在的宿主逐个完成本机入口和当前项目全部适用能力：已有入口的升级，没有的接入。
- 提示词发布到主目录的 catalog/sync/all.md，宿主资料增加检测方式（目录和命令）。
- 执行者可直接代为操作其他宿主的文件和命令行，不启动其他宿主的 Agent，不使用跳过权限确认的参数；只能在宿主自己的会话里完成的步骤记为未达成并告诉用户去该宿主复制它自己的升级提示词。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 一键接入 / 升级提示词。
- `desktop-workbench`: 本机接入的一键按钮。

## Impact

同步提示词渲染版本升到 9；宿主资料、IPC、预加载桥和「Agent 配置」页面；测试。
