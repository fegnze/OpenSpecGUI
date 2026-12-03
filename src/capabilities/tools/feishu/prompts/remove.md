# 飞书文档 · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的工具「{{capability.name}}」。lark-cli 和官方 Skills 可能被其他宿主或其他用途使用，只做下面的检查，不要卸载。

## 目标状态

- T1：本宿主不再由 Agent Workbench 管理此工具。

## 步骤

1. 查看 {{workbenchHome}}/records/ 下其他宿主目录中是否有 {{capability.id}} 的已接入记录。没有其他宿主在用，且 {{host.skillsDir}} 下的 lark-shared、lark-doc、lark-wiki、lark-drive 是指向 `~/.agents/skills` 的符号链接时，删除这些链接；其他情况保留。
2. 不要卸载 lark-cli，也不要退出它的登录。

## 验证

- V1（T1）：写明删除或保留了哪些 Skill 链接及原因。
