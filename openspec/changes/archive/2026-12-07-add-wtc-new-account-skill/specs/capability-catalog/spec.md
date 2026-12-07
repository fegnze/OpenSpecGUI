## ADDED Requirements

### Requirement: 能力可随包发布结构化环境清单
能力声明 MAY 通过 `environments` 指向 assets 目录内的 JSON 清单。清单 SHALL 包含 schema 为 1 的 environments 数组，每项有唯一的小写 kebab-case id、名称、产品、是否启用、管理 MCP 登记名、页面（http(s) 地址、选服标签、可选启动说明）和默认参数；MUST NOT 包含令牌等凭据，且至少有一个启用的环境，否则收录失败。清单 SHALL 随能力一起发布，参与内容摘要，并以表格形式写入该能力的接入和升级提示词。新增或调整环境 SHALL 通过发布新版本完成。

#### Scenario: 新增尚未启用的环境
- **WHEN** 清单新增一个 enabled 为 false 的环境并发布
- **THEN** 提示词表格列出该环境，状态为未启用，目标状态的 MCP 检查不要求它

#### Scenario: 清单格式错误
- **WHEN** 清单含重复 id、缺少字段或疑似凭据
- **THEN** 收录失败并指出具体环境和字段，主目录保持上一份内容

### Requirement: 建号 Skill 不写死环境
WTC Agent 建号 Skill SHALL 从同目录的环境清单读取环境：用户指明环境时用该环境，未指明且只有一个启用环境时默认使用，有多个启用环境而未指明时询问用户；用户指明的环境不在清单或未启用时 MUST 告知可用环境而不是自行拼接地址或 MCP 名。环境专属内容 MUST 只出现在环境清单和产品文档中。

#### Scenario: 指明的环境不在清单
- **WHEN** 用户要求在清单里没有的环境建号
- **THEN** Agent 列出当前可用环境，不使用猜测的页面地址或 MCP
