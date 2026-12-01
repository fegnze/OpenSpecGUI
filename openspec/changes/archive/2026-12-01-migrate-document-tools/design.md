# Design

## Context

旧接入：工作台用自建 OAuth 应用为飞书和 Google 授权，令牌加密存于凭据库；宿主通过工作台登记的 MCP 工具（`workbench-feishu`、`workbench-google-drive`，DSH 经工作台插件）调用工作台服务。新模式下工作台不再常驻服务。

## Decisions

### 1. 官方 CLI + 官方 Skills

| 能力 | CLI | 授权 | Skills |
|---|---|---|---|
| 飞书文档 | `@larksuite/cli`（`lark-cli`） | `lark-cli auth status` 用户身份可用；否则 `lark-cli auth login`，由成员在浏览器完成 | `npx skills add larksuite/cli -g -y`，至少 lark-shared、lark-doc、lark-wiki、lark-drive |
| Google Drive | `@googleworkspace/cli`（`gws`） | `gws drive about get` 能返回成员邮箱；否则 `gws auth login -s drive,docs` | `npx skills add` 官方仓库的 gws-shared、gws-drive、gws-docs |

官方 Skills 由 CLI 维护方随版本更新，工作台不再维护调用细节。Skills 装到全局后，Agent 确认它们出现在本宿主的 Skills 目录（Claude Code 读取 `~/.claude/skills`，缺少时链接到 `~/.agents/skills` 下的同名目录）。

### 2. 不保留按工作树的文档配置

旧版在工作树保存"验证用文档"和"Wiki 根节点"，用于限制范围和默认目标。CLI 按成员账号的实际权限访问，范围由飞书和 Google 自身权限裁决；默认目标改为成员在会话中给出链接。

### 3. 授权转存

飞书：`lark-cli` 使用自己的应用和登录态，旧的工作台飞书令牌属于另一个 OAuth 应用，无法转用；若成员尚未登录 `lark-cli`，接入时引导登录一次。

Google：`gws` 支持 `~/.config/gws/credentials.json` 中的 authorized_user 凭据（优先级最低，不会覆盖成员自己的登录）。工作台在清除旧台账前转存：取凭据库中 provider 为 google-drive、scope 含 `https://www.googleapis.com/auth/drive`、最近写入的一条，写入 client_id、client_secret、refresh_token，文件权限 0600。实测该凭据可访问 Drive 与 Docs。

### 4. 探测

- 版本探测允许 `lark-cli`、`gws`；`expect` 为 `*` 时只要求输出版本号。
- 探测参数加入当前宿主资料，路径可写 `{{host.skillsDir}}/...`。

### 5. 旧登记清理

提示词清理：Codex 工作树 `.codex/config.toml` 中的 `[mcp_servers.workbench-feishu]`、`[mcp_servers.workbench-google-drive]`；Claude Code 当前工作树 local 范围的同名登记。DSH 由工作台插件提供，清除台账后不再生效。

## Risks / Trade-offs

- [Google 凭据以明文存于用户目录] → 文件 0600，且与成员自行 `gws auth login` 的加密凭据互不冲突；成员可随时 `gws auth login` 替换。
- [官方 Skills 更新可能改变用法] → 属于 CLI 维护方的正常演进，升级提示词会重新安装。
