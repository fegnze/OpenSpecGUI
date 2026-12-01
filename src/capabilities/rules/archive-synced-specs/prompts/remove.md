# 归档前同步规范 · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的规范「{{capability.name}}」。

## 目标状态

- T1：{{host.contextFile}} 中不再包含本规范的区块。

## 步骤

1. 读取 {{host.contextFile}}；文件不存在时视为已解除。
2. 删除以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块，以及因此多出的一个空行。区块之外的内容保持原样。

## 验证

- V1（T1）：重新读取 {{host.contextFile}}，确认已找不到 `{{blockBegin}}`。
