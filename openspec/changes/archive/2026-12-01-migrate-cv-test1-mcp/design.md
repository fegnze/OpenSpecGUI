# Design

## Context

旧接入方式：令牌按工作树保存在工作台（团队令牌来自钥匙串条目 `-a agent-workbench -s dev.openspec.gui.team.cv-test1`）；Codex 在工作树 `.codex/config.toml` 登记 `[mcp_servers.cv-test1]`，Claude Code 在 `~/.claude.json` 的项目段登记 `cv-test1`，两者都用 `http_headers_helper` / `headersHelper` 调用工作台安装的程序（命令含 `--cv-headers`）取令牌；DeepSeek Harness 由工作台插件代理。

## Decisions

### 1. 用户级登记，令牌写入宿主配置

| 宿主 | 登记位置与方式 |
|---|---|
| Codex | `~/.codex/config.toml` 增加 `[mcp_servers.cv-test1]`：`url` 与 `http_headers = { "Authorization" = "Bearer <令牌>" }` |
| Claude Code | `claude mcp add --scope user --transport http cv-test1 <url> --header "Authorization: Bearer <令牌>"` |
| DeepSeek Harness | `~/.dsh/profiles/desktop/cordis.patch.yml` 中 `id: mcp` 条目的 `config.servers.cv-test1`：`transport: streamable-http`、`url`、`headers.Authorization` |

选择用户级而不是项目级：不碰业务仓库，也不需要逐工作树登记。成员已确认令牌写入宿主配置可以接受。没有采用动态取令牌的辅助命令：各宿主对辅助命令的支持不一致，Claude Code 的 `headersHelper` 也有被忽略的已知问题。

DeepSeek Harness 的补丁文件会整体替换 `servers`：提示词要求先读取补丁中已有的 `mcp` 条目，保留其中的其他服务，只增改 `cv-test1`。修改后需重启 DeepSeek Harness 生效。

### 2. 令牌来源

先运行 `security find-generic-password -a agent-workbench -s dev.openspec.gui.team.cv-test1 -w`。读不到时向成员索取，用 `security add-generic-password -U -a agent-workbench -s dev.openspec.gui.team.cv-test1 -w` 存入，这样其他宿主接入时可直接复用。令牌只经过 Agent 的命令，不出现在提示词和记录中。

### 2a. 转存旧令牌

旧接入方式的令牌加密保存在工作台的凭据库（`installed-capability-credentials/cv-*.enc.json`），解密所需的引用位于旧安装记录中，而旧安装记录会在启动时清除。因此工作台在清除前先检查团队钥匙串条目：为空时遍历凭据库中的 CV 条目，取出 `Bearer` 令牌，通过 `security -i` 从标准输入写入钥匙串，令牌不进入进程参数和日志。

### 3. 目标状态与验证

- T1 本宿主的用户级 MCP 配置中有 `cv-test1`，地址为团队端点，带有效令牌；
- T2 向端点发送 MCP `initialize` 请求返回成功；
- T3 工作树中没有旧接入方式的 `cv-test1` 登记（Codex 的 `.codex/config.toml`、Claude Code 的项目段）。

T2 用 `curl` 完成，不依赖宿主是否已重新加载配置。

### 4. 接入方式类型

`mcp-server` 加入合法接入方式；`hosts.json` 增加 `mcpConfig`（Codex `~/.codex/config.toml`、Claude Code `~/.claude.json`、DSH `~/.dsh/profiles/desktop/cordis.patch.yml`），供提示词引用。

## Risks / Trade-offs

- [令牌明文存于宿主配置] → 仅在用户主目录的宿主配置中；令牌轮换后执行升级提示词更新。
- [改坏 DSH 配置文件] → 修改前备份，写完用 YAML 解析器校验。
- [宿主需要重新加载配置] → 提示词结尾提示重启宿主或新开会话。