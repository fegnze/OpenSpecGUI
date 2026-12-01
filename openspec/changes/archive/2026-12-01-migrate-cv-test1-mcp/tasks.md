# Tasks

## 1. 能力目录

- [x] 1.1 收录校验接受 `mcp-server` 接入方式；`hosts.json` 增加 `mcpConfig`；用声明测试和宿主资料测试验证。

## 2. 能力改写

- [x] 2.1 CV 测试一服 MCP 改写为按需型 prompt 能力（2.0.0）：目标状态 T1–T3，三个宿主的接入 / 升级 / 解除提示词（令牌来源、登记方式、initialize 验证、旧登记清理、DSH 合并已有服务并备份）；`catalog.json` 改为 prompt；通过收录校验和提示词快照，并确认提示词与记录中不含令牌。
- [x] 2.2 启动时在清除旧安装记录前，把旧凭据库中的 CV 令牌转存到团队钥匙串条目（钥匙串已有时跳过）；用单元测试覆盖已有、转存、跳过无效条目和无凭据库。

## 3. 集成

- [x] 3.1 运行 `npm test`、`npm run check`、视觉测试和 Apple Silicon 打包。
- [x] 3.2 在 WorldTourCasino 用三个宿主同步，确认 CV MCP 已达成、宿主中可调用 cv-test1 的工具、旧登记已清除；结果记入 `acceptance/`。