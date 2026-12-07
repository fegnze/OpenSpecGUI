# WTC Agent 建号 · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的 Skill「{{capability.name}}」。

## 目标状态

- T1：本宿主不再使用 Agent Workbench 安装的 {{skillName}} Skill。

## 步骤

1. {{host.skillsDir}} 可能由多个宿主共用（Codex 与 DeepSeek Harness 都读取 ~/.agents/skills）。先查看 {{workbenchHome}}/records/ 下其他宿主目录中是否有 {{capability.id}} 的记录，且 operation 不是 remove、result 为 achieved。
2. 没有其他宿主在用时，删除 {{host.skillsDir}}/{{skillName}}/；有其他宿主在用时保留，在 evidence 中写明哪个宿主仍在使用。
3. 不要删除各环境管理 MCP 的登记，也不要改动其他 Skill。

## 验证

- V1（T1）：写明 {{host.skillsDir}}/{{skillName}}/ 是否已删除，或因其他宿主在用而保留。
