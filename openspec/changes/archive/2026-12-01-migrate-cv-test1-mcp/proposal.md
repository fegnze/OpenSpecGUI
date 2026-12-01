# Proposal: 迁移 CV 测试一服 MCP 到提示词模式

## Why

CV 测试一服 MCP 仍走旧接入方式：工作台按工作树保存令牌，在 Codex 项目配置和 Claude Code 本机配置中登记由工作台程序动态附加令牌的 MCP，DeepSeek Harness 通过工作台插件代理。按新模式，工作台只分发提示词，登记交给各宿主的 Agent。

## What Changes

- **CV 测试一服 MCP**（2.0.0）：按需型，绑定 WorldTourCasino，迁移为 prompt 能力。
- Agent 用各宿主自带的方式在**用户级** MCP 配置中登记 `cv-test1`：Codex 的 `~/.codex/config.toml`、Claude Code 的用户级 MCP、DeepSeek Harness 的 MCP 管理配置。令牌以请求头写入宿主配置（成员已确认可接受），不写入业务仓库。
- 令牌来源：优先读取团队部署在系统钥匙串中的条目；没有时向成员索取，并存入同一钥匙串条目供其他宿主复用。
- 验证：用令牌向服务端发送 MCP initialize 请求确认可用，并确认宿主的 MCP 列表包含 `cv-test1`。
- 能力声明的接入方式增加 `mcp-server` 类型。
- 提示词清理旧接入：Codex 工作树 `.codex/config.toml` 与 Claude Code 本机项目配置中、由工作台程序附加令牌的旧 `cv-test1` 登记。启动时清除旧安装台账。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-catalog`: 接入方式增加 `mcp-server`。
- `agent-access`: MCP 能力登记到宿主的用户级 MCP 配置。

## Impact

`src/capabilities/mcp/cv-test1/` 改为 prompt 目录；`hosts.json` 增加各宿主的 MCP 配置位置；收录校验接受 `mcp-server`。旧的令牌设置、Claude 登记和请求头程序暂留，在最后一个迁移提案中删除。
