## ADDED Requirements

### Requirement: 能力详情展示环境清单
带环境清单的能力，其详情 SHALL 以只读表格展示每个环境的名称、产品、状态、MCP、页面、选服标签和默认关卡，并说明新增环境由 Agent Workbench 发布更新、复制升级提示词后生效。页面 MUST NOT 提供本地编辑清单的入口。

#### Scenario: 查看建号 Skill 的环境
- **WHEN** 成员在 Skills 页签打开 WTC Agent 建号
- **THEN** 详情显示环境清单表格，目前一行 CV 测试一服
