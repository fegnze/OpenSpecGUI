# WTC Agent 建号 · 接入（{{host.name}}）

你正在 {{host.name}} 中接入 Agent Workbench 的 Skill「{{capability.name}}」（版本 {{capability.version}}）。本 Skill 只含说明、参考文档和环境清单，不含需要安装依赖的脚本，也不依赖仓库里的文件。

## 目标状态

- T1：{{host.skillsDir}}/{{skillName}}/ 与随包的 Skill 完全一致，包括环境清单 environments.json。
- T2：环境清单中每个启用的环境，其管理 MCP 都已登记在本宿主。

## 环境清单（随能力发布，共 {{environmentCount}} 项）

{{environmentsTable}}

清单由 Agent Workbench 维护和发布，随 Skill 一起复制到 {{host.skillsDir}}/{{skillName}}/environments.json。不要手工改它；需要新增或调整环境时，告诉用户由 Agent Workbench 发布新版本。

## 步骤

1. **安装（T1）**：把 {{capability.dir}}/assets/skill/{{skillName}}/ 完整复制到 {{host.skillsDir}}/{{skillName}}/（不存在则创建，存在则整体替换，包括 references/ 和 environments.json）。不要修改其中的文件。
2. **检查依赖（T2）**：本 Skill 要用各启用环境的管理 MCP（{{enabledMcps}}）改玩家数据，并要宿主能操作本机 Chrome（截图、点击、键入）。对每个启用的环境：能力索引中有 id 与 MCP 登记名相同的能力时，按它的提示词中"列出登记"的方式确认本宿主已登记；没有对应能力时用宿主自己的 MCP 列表命令确认。不要读取或回显令牌。某个环境的 MCP 未登记时，提示用户先接入对应的 MCP 能力，T2 记为未达成并写明是哪几个环境，T1 仍可完成。
3. 不要改动仓库中的任何文件。

## 验证

- V1（T1）：比对 {{host.skillsDir}}/{{skillName}}/ 与 {{capability.dir}}/assets/skill/{{skillName}}/ 的文件清单、SKILL.md 和 environments.json 内容一致。
- V2（T2）：逐个环境写明本宿主是否看到其 MCP 登记，不要写令牌。
