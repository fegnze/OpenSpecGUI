# 使用 OpenSpec 进行规范驱动开发

- 仅对本区段登记的仓库应用本规范。以仓库标识判断适用范围。
- 判断或说明何时使用 OPSX 前，从宿主用户配置目录读取团队手册，按其中各项独立条件判断。满足任一必走条件即使用 OPSX。实施前先读取命中的正式规范，已有活跃 Change 覆盖时沿用该 Change。 [团队 OPSX 使用手册](agent-workbench/openspec-opsx-guide.md)
- 成员和 Agent 使用 Agent Workbench 统一的 OpenSpec 团队基线。CLI 和官方 Skills 安装在本机全局，由工作台的 OpenSpec 依赖检查和安装。项目不再锁定自己的 OpenSpec 版本。
- 进入 OPSX 时，使用与团队基线配套的官方 CLI 和全局 Skills，依照官方工件及流转要求从提案走到归档。发现版本不一致，或项目仍自带 OpenSpec 依赖或 Skills 时，先按手册对齐。
- 直接修改期间若发现任务范围或影响扩大，按手册重新判定。命中任一必走条件时，先转入对应 Change，再继续相关修改。
- 项目规定了更严格的触发条件、验证或归档要求时，按项目规则执行。
