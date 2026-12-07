# Proposal: 收录通用的 WTC Agent 建号 Skill，环境清单随能力发布

## Why

团队验证过的"Agent 建号"流程只绑定 CV 测试一服：MCP 名、页面地址、选服标签、默认关卡都写死在 Skill 里。之后会陆续有 CV 测试二服、三服、模拟服、高性能服和 DH 的各个环境，每加一个环境都改 Skill 不可维护。

## What Changes

- 收录能力 `wtc-new-account`（WTC Agent 建号），把 Skill 通用化：环境不写死，由随 Skill 发布的结构化环境清单 `environments.json` 给出（环境 id、名称、产品、是否启用、管理 MCP 登记名、页面地址和启动方式、选服标签、默认参数）。用户指明环境，或只有一个启用环境时默认使用，多个时询问。
- 产品相关的前端坐标和弹窗链按产品拆到 `references/product-<产品>.md`，目前只有 cv。
- 清单随能力发布、随包带一份团队默认清单（现在只录入 CV 测试一服）；接入和升级提示词植入清单表格，目标状态 T2 改为"每个启用环境的管理 MCP 都已登记"。清单只读，新增或调整环境由 Agent Workbench 发布新版本，成员复制升级提示词后生效。
- 「Agent 配置」中能力详情展示环境清单（只读）。
- 能力声明新增 `environments`（指向 assets 内的清单文件）并校验清单：id 唯一、字段完整、不得含凭据、至少一个启用的环境。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-catalog`: 能力可随包发布结构化环境清单。
- `desktop-workbench`: 能力详情展示环境清单。

## Impact

能力声明校验与加载、发布时的提示词模板参数、能力详情接口和页面；新增能力目录 `skills/wtc-new-account`；Skills 页签变为 3 项。
