<!-- agent-workbench:openspec-driven-development:begin v=2.1.0 -->
# 使用 OpenSpec 进行规范驱动开发

仅当当前仓库的 Git origin 对应 github.com/luckyzen/worldtourcasino 时适用。比较仓库标识时忽略访问协议、认证信息及 .git 后缀。

- 判断或说明何时使用 OPSX 前，读取团队手册，按其中各项独立条件判断。满足任一必走条件即使用 OPSX。实施前先读取命中的正式规范，已有活跃 Change 覆盖时沿用该 Change。手册：~/.agent-workbench/catalog/openspec-driven-development/2.1.0/docs/openspec-opsx-guide.md
- 使用团队基线 OpenSpec 2.2.0。CLI 和官方 Skills 安装在本机全局；项目不锁定自己的 OpenSpec 版本，也不提交官方生成的 Skills 或命令。
- 进入 OPSX 时，使用与团队基线配套的官方 CLI 和全局 Skills，依照官方工件及流转要求从提案走到归档。发现版本不一致，或项目仍自带 OpenSpec 依赖或 Skills 时，提醒用户在 Agent Workbench 中处理本能力，再继续。
- 直接修改期间若发现任务范围或影响扩大，按手册重新判定。命中任一必走条件时，先转入对应 Change，再继续相关修改。
- 本规范由 Agent Workbench 统一维护，优先于项目内的规则文档。项目的特殊要求以 Agent Workbench 中绑定本项目的能力为准。
<!-- agent-workbench:openspec-driven-development:end -->
