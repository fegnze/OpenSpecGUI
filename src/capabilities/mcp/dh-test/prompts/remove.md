# DoubleHit 测试 MCP · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的 MCP「{{capability.name}}」。只移除本宿主的登记，钥匙串中的令牌可能被其他宿主使用，保留不动。

## 目标状态

- T1：本宿主的用户级 MCP 配置中不再有 {{serverName}}。

## 步骤

1. {{placement.unregister}}

## 验证

- V1（T1）：确认本宿主已找不到 {{serverName}} 的登记。
