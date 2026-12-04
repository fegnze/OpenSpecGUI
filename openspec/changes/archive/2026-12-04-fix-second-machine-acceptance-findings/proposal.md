# Proposal: 修复第二台设备验收发现的三处问题

## Why

第二台设备对 0.9.21 的验收发现：DeepSeek Harness 的飞书缺陷调用报"独立能力安装内容缺失"；WTC 的归档预检选中 node_modules 残留的 OpenSpec 1.8.0，并拒绝迁移后的语言检查脚本；6 项能力的 18 条记录使用旧摘要，状态仍显示已接入。

## What Changes

- 飞书缺陷安装工具写入的 active.json 带上 files 清单（相对路径和 SHA-256），DeepSeek Harness 桥接器据此核验并运行安装内容。
- 归档预检只在项目 package.json 声明了 OpenSpec 依赖时才优先使用 node_modules 中的 CLI；语言检查脚本白名单加入迁移后的版本。
- 状态判定比较记录摘要与当前能力摘要：版本相同、摘要不同时显示「待升级」；同步提示词的判定表同步说明。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-status`: 摘要不同时为待升级。

## Impact

飞书缺陷安装工具、OpenSpec CLI 选择与归档项目规则、状态计算与同步提示词（渲染版本 8）；测试。已接入的能力在内容更新后会显示「待升级」。
