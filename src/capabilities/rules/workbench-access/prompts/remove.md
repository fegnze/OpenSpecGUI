# Agent Workbench 本机入口 · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的本机入口。只修改下面说明的文件和区块，不要安装软件，也不要改动其他配置。

## 目标状态

- T1：{{host.contextFile}} 中不再包含 Agent Workbench 入口区块，区块之外的内容保持不变。

## 步骤

1. 读取 {{host.contextFile}}；文件不存在时视为已解除。
2. 删除以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的整段区块，以及因此多出的一个空行。
3. 区块之外的内容保持原样。

## 验证

- V1：重新读取 {{host.contextFile}}，确认已找不到 `{{blockBegin}}`。evidence 写明检查结果。