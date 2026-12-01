# Proposal: 迁移飞书文档与 Google Drive 到官方 CLI

## Why

飞书文档与 Google Drive 两项 Tool 仍走旧接入方式：工作台负责 OAuth 授权、按工作树保存连接，并常驻一个服务替 Agent 调用接口。两家都已有官方命令行工具和配套 Agent Skills，工作台不必再承担授权与调用。

## What Changes

- **飞书文档**（4.0.0）：按需型、通用。Agent 安装 `@larksuite/cli`，确认 `lark-cli` 的用户身份已授权（需要时引导成员在浏览器完成官方授权），并安装官方 lark Skills（至少 lark-shared、lark-doc、lark-wiki、lark-drive）。
- **Google Drive**（3.0.0）：按需型、通用。Agent 安装 `@googleworkspace/cli`（`gws`），确认已能以成员身份访问 Drive，并安装官方 gws Skills（gws-shared、gws-drive、gws-docs）。
- 工作台启动时，若 `gws` 尚无凭据，把旧接入方式保存的 Google 刷新令牌转存为 `~/.config/gws/credentials.json`（仅本人可读），成员无需重新授权。
- **BREAKING** 取消按工作树配置的"验证用文档"与"Wiki 根节点"；Agent 直接使用成员给出的文档链接。
- 只读探测支持 `lark-cli`、`gws` 的版本读取；探测路径可引用宿主资料（如 `{{host.skillsDir}}`）。
- 提示词清理旧接入：工作树和宿主中由工作台登记的 `workbench-feishu`、`workbench-google-drive` MCP 工具。启动时清除旧安装台账。

## Capabilities

### New Capabilities

### Modified Capabilities

- `capability-catalog`: 只读探测支持更多命令，探测路径可引用宿主资料。
- `agent-access`: 迁移时把旧的 Google 授权转存给官方 CLI。

## Impact

`src/capabilities/tools/feishu/`、`src/capabilities/tools/google-drive/` 改为 prompt 目录；`capability-declaration`、`capability-probes`、`prompt-capability-service` 小改；新增 Google 凭据转存。旧的文档连接、OAuth 和工具服务代码暂留，在最后一个迁移提案中删除。
