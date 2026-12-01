# Proposal: 删除旧接入方式

## Why

全部能力已迁移到提示词模式并在三个宿主验收。旧接入方式的逐项目绑定、工作台直接安装、宿主适配器、连接授权界面和对应接口已无使用者，继续保留会增加维护负担并误导后续开发。

## What Changes

- **BREAKING** 删除旧接入方式：能力登记与绑定、宿主检测与原生安装、规则适配、文档连接授权、飞书缺陷项目配置与账号授权、CV 令牌设置等主进程模块，以及对应的 IPC、preload 接口和界面（`capability-installation`、`defect-setup`）。
- 「Agent 配置」页面只展示本机接入与能力状态；不再有"旧接入方式的能力"列表。
- 启动时清理已迁移能力旧台账的逻辑独立为 `legacy-installation-cleanup`；保留受控 Agent 归档入口（固定启动器）。
- 飞书缺陷的独立运行时、DSH 插件与钩子程序随能力包发布，继续保留在源码中作为打包来源。
- 删除只覆盖旧接入方式的测试和视觉基线。

## Capabilities

### New Capabilities

### Modified Capabilities

- `desktop-workbench`: 「Agent 配置」不再展示旧接入方式的能力。

## Impact

主进程删除约 30 个模块；渲染层删除两个脚本和一个样式表；测试删除约 30 个文件。
