## ADDED Requirements

### Requirement: 接入方式支持 MCP 服务登记
能力声明的宿主接入方式 SHALL 支持 `mcp-server` 类型，表示由 Agent 在该宿主的用户级 MCP 配置中登记服务。宿主资料 MUST 给出每个宿主的 MCP 配置位置。

#### Scenario: 收录一项 MCP 能力
- **WHEN** 维护者为三个宿主都声明 `mcp-server` 接入方式
- **THEN** 收录校验通过，提示词可引用各宿主的 MCP 配置位置
