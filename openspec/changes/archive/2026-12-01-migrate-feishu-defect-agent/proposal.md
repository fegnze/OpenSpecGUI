# Proposal: 迁移飞书缺陷 Agent 到提示词模式

## Why

飞书缺陷 Agent 是最后一项旧接入方式的能力：项目设置、账号授权、消息应用和收件人映射都在工作台界面里配置，安装和宿主登记由工作台完成。按新模式，这些都应由 Agent 依据提示词完成，工作台只分发和判定状态。

## What Changes

- **飞书缺陷 Agent**（2.0.0，内含 Skill 1.6.13）：按需型，绑定 WorldTourCasino，迁移为 prompt 能力。
- 能力包随附独立安装工具（setup）：生成与旧接入方式相同结构的独立安装（运行时、Skill、快照、激活记录），并登记本宿主的启动工具。Codex 和 Claude Code 为项目级 MCP，DeepSeek Harness 为本机插件。工具还把 Skill 安装到用户级 Skills 目录，并清理工作树中的旧副本。
- 项目绑定使用随包的团队模板，只替换仓库路径；消息应用凭据和收件人映射沿用本机已有安装，没有时由成员提供 App Secret（经标准输入），映射取随包团队映射。
- 能力声明新增 `bundle`：从应用源码原样打包运行时文件和 Skill，计入摘要；源码中不存在的可选项（如打包时才生成的收件人映射）跳过。
- 旧安装与运行记录原地保留，进行中的任务可继续；启动时不清除该能力的安装目录（目录项 `keepInstallations`）。
- **BREAKING** 工作台不再提供飞书缺陷的项目配置、账号授权和收件人映射界面（随最后的清理提案删除）。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-catalog`: 声明可从应用源码打包文件。
- `agent-access`: 需要本机运行时的能力由随包安装工具生成独立安装。

## Impact

新增 `src/main/feishu-defect-setup.cjs`、`src/main/feishu-defect-launcher.cjs` 与 `src/capabilities/skills/feishu-defect-agent-prompt/`；`capability-declaration` 支持 `bundle`；`index.js` 清理旧台账时跳过 `keepInstallations` 能力。
