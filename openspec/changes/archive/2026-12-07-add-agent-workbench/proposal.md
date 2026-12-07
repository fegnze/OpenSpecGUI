# Proposal: 将 OpenSpec GUI 演进为 Agent Workbench 桌面外壳

## Why

团队需要一个桌面应用，同时承载 Agent 能力分发和 OpenSpec 工作流。本变更负责应用外壳：更名、项目登记、侧栏结构、归档预检和 macOS 整包更新。

> 本变更早期包含宿主安装式的能力接入设计，已由 `redesign-capability-distribution` 取代并从本变更移除，历史见 Git 记录。

## What Changes

- 桌面应用更名为 Agent Workbench（Agent 工作台），更新 macOS 应用图标与侧栏品牌标识，沿用本机已有的项目和个人授权。
- 在同一应用中支持现有 OpenSpec 项目、普通 Git 仓库和 worktree，项目可用性与 OpenSpec 可用性分开判断。
- 侧栏分设「Agent 配置」和「OpenSpec」，执行台、专项、规范、归档平铺；「Agent 配置」的内容由 `redesign-capability-distribution` 定义。
- 提案详情按需查看 JSON 验收记录。
- 桌面归档与受控 Agent 归档入口共用只读预检，桌面端保留原有差异预览、确认和事务边界。
- 客户端从稳定的 HTTPS 地址检查版本，成员确认后更新应用；维护者先上传通过签名、公证和验证的各架构发行包，再发布指向它们的版本索引。

## Capabilities

### New Capabilities

### Modified Capabilities

- `project-registry`: 导入与发现普通 Git 仓库及 worktree，项目可用性与 OpenSpec 可用性分开。
- `desktop-workbench`: 侧栏分区、JSON 验收记录、应用内整包更新，以及项目切换和文件访问边界。
- `workbench-visual-system`: macOS 应用图标和侧栏使用用户指定的圆形徽章。
- `change-archive`: 桌面与受控 Agent 入口共用只读预检，保留桌面端原有的审阅与事务边界。

## Impact

涉及 Electron 主进程、项目注册表、渲染导航、preload、归档预检和 macOS 更新分发。发行端复用 `release-packaging` 已有的分架构构建与包内源码校验。
