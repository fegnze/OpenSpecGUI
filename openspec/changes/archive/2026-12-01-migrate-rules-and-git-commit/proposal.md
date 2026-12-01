# Proposal: 迁移 git-commit 与基础规范到提示词模式

## Why

能力分发已改为"版本化提示词 + 本机记录"，但 git-commit、可移植路径、归档前同步仍走旧接入方式：工作台逐项目绑定、直接写宿主文件、用自带的 Hook 程序做检查。这三项是剩余能力中最简单的，先迁移，验证 Skill 类能力和项目级规则在新模式下的写法。

## What Changes

- 能力声明支持随包发布原样文件（如 Skill 目录），供 Agent 复制安装，不做模板渲染。
- 宿主资料增加用户级 Skills 目录。按需型 Skill 由 Agent 安装到该目录；仓库自带同名 Skill 时沿用仓库的，不重复安装。
- **git-commit**（2.0.0）：按需型，绑定 WorldTourCasino，迁移为 prompt 能力，不再暂停分发。
- **可移植路径**（2.0.0）：常驻型，通用。取消工作台的 PreToolUse 检查程序，改为全局上下文文档中的规则区块。
- **归档前同步**（2.0.0）：常驻型，绑定 WorldTourCasino。**BREAKING** 桌面与受控 Agent 归档的"必须先同步"要求改由该能力的作用范围决定，不再取决于成员是否在某个工作树绑定了这项规则。
- 三项能力的接入和升级提示词负责清理旧接入方式留下的痕迹：工作树中的路径检查 Hook 登记、工作台安装的 Skill 副本及其本地忽略规则。启动时清除它们的旧安装台账。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-catalog`: 能力可附带原样发布的文件。
- `agent-access`: 按需型 Skill 安装到宿主的用户级 Skills 目录，仓库自带的同名 Skill 优先。
- `change-archive`: 归档前同步的要求来自工作台能力的作用范围。

## Impact

- `src/capabilities`：三项能力改为 prompt 目录结构，`hosts.json` 增加 `skillsDir`，`catalog.json` 改为 `delivery: "prompt"`。
- 主进程：发布原样文件；`archive-binding-policy` 改为读取能力声明。
- 旧通道：这三项从旧列表中消失，旧安装台账在启动时清除；Hook 检查程序等旧代码暂留，在最后一个迁移提案中统一删除。
