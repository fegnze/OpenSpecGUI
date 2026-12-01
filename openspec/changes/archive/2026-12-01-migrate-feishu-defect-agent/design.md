# Design

## Context

旧接入：工作台界面保存项目绑定（飞书空间链接、字段映射）与消息应用凭据（钥匙串加密），接入时由 `installed-capability-runtime-plan` 生成快照配置，由 `agent-installation` 写入 `~/Library/Application Support/Agent Capabilities/agent-installations/<工作树>/<宿主>/feishu-defect-agent/<修订>/`，并登记 Codex / Claude Code 的项目级 MCP 与 DSH 插件。运行时和 DSH 桥接只读取这些文件，不依赖工作台 App。

## Decisions

### 1. 安装工具复刻安装结构

`feishu-defect-setup.cjs` 写出相同的目录结构（运行时文件、`skill/`、`snapshot.json`、`active.json`），因此现有运行时、DSH 桥接和运行记录无需修改即可工作。运行记录目录 `feishu-defect-runs/<工作树>/<宿主>` 不变，进行中的任务可以继续。

### 2. 配置来源

| 配置 | 来源 |
|---|---|
| 项目绑定 | 随包 `team-binding.json`（团队共用，不含凭据），仓库路径替换为当前工作树 |
| Meegle CLI 与账号 | 本机查找 `meegle`，用 Skill 自带的 MeegleClient 读取当前账号 |
| 消息应用凭据 | 本机已有安装引用的钥匙串凭据；没有时成员经标准输入提供 App Secret |
| 收件人映射 | 随包团队映射（打包时生成），其次沿用已有安装的映射 |

工作台原先在界面上做的"飞书空间链接解析与字段映射"不再需要：团队只有一个项目，模板即结果。其他项目接入时，另行收录绑定该项目的能力。

### 3. 宿主登记

- Codex：工作树 `.codex/config.toml` 的 `[mcp_servers.workbench-feishu-defect-agent]`（stdio，`--mcp`），并确保 `.codex/` 被本地忽略。
- Claude Code：`claude mcp add-json --scope local`。
- DeepSeek Harness：写入本机插件目录 `agent-installations/dsh-host` 与 `cordis.patch.yml` 中的 `openspec-gui-workbench` 条目（已存在则只刷新文件）。
- Skill：复制到用户级 Skills 目录，`scripts/run-installed.cjs` 换成按当前工作树定位安装的启动器。

### 4. 打包

声明的 `bundle` 从 `src/main`、`src/capabilities` 原样打包运行时文件、DSH 插件入口和 Skill 1.6.13，避免在仓库中复制源码。

## Risks / Trade-offs

- [模板与飞书项目配置漂移] → 字段变化时更新模板并发布新版本，升级提示词会重新生成安装。
- [新成员缺少收件人映射] → 安装工具返回绑定页，映射随新版工作台发布后重试。
