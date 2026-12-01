# 使用 OpenSpec 进行规范驱动开发 · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的能力「{{capability.name}}」。只移除规范区块；OpenSpec CLI 和全局 Skills 可能被其他项目使用，保留不动。

## 目标状态

- T4：{{host.contextFile}} 中不再包含本能力的区块，也不包含旧接入方式的区块。

## 步骤

1. 读取 {{host.contextFile}}；文件不存在时视为已解除。
2. 删除以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块，以及所有以 `<!-- {{legacyBlockPrefix}}` 开头的旧区块。区块之外的内容保持原样。
3. 删除 {{host.configDir}}/agent-workbench/ 下各子目录中的 openspec-opsx-guide.md，再删除因此变空的目录。

## 验证

- V5（T4）：重新读取 {{host.contextFile}}，确认两种区块都已不存在。
