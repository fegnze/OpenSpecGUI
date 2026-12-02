# 飞书文档 · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的工具「{{capability.name}}」（版本 {{capability.version}}）。使用官方命令行工具和官方 Skills，不要改动业务仓库。

## 目标状态

- T1：本机已安装 lark-cli（@larksuite/cli），可在终端运行。
- T2：lark-cli 的用户身份已授权，可以读取文档。
- T3：官方 Skills（lark-shared、lark-doc、lark-wiki、lark-drive）已全局安装，且出现在本宿主的 Skills 目录中。
- T4：工作树和宿主中没有 Agent Workbench 旧接入方式登记的同类 MCP 工具。

## 步骤

1. **CLI（T1）**：运行 `lark-cli --version`。不可用时运行 `npm install -g @larksuite/cli`；已安装时运行同一命令升级到最新版，再确认版本输出。
2. **授权（T2）**：运行 `lark-cli auth status`。identities.user.available 不为 true 时，运行 `lark-cli auth login`。需要配置应用时按 `lark-cli config --help` 和 `lark-cli skills read lark-shared` 的说明引导用户。
   - **等待授权完成**：授权命令会输出授权链接并等待浏览器回调。运行 `open '<授权链接>'` 在本机浏览器打开授权页，同时在回复中给出该链接，告诉用户"请在打开的页面完成授权"。让授权命令在前台运行到结束；宿主限制单条命令时长时，改为每 10 秒运行 `lark-cli auth status` 复查一次，最多等待 10 分钟。授权完成并复核通过后，才继续后面的步骤。
   - 只有用户明确表示本轮无法授权，或等待超时，才把 T2 记为未达成，并在 reason 中写明原因。
3. **官方 Skills（T3）**：运行 `npx skills add larksuite/cli -g -y`。安装后确认 `{{host.skillsDir}}/lark-shared/SKILL.md`、`{{host.skillsDir}}/lark-doc/SKILL.md`、`{{host.skillsDir}}/lark-wiki/SKILL.md`、`{{host.skillsDir}}/lark-drive/SKILL.md` 都存在；{{host.skillsDir}} 下缺少时，从 `~/.agents/skills/` 中的同名目录建立符号链接。不要修改 Skill 文件内容。
4. **清理旧接入（T4）**：当前工作目录是 Git 工作树时：工作树 `.codex/config.toml` 中若有 `[mcp_servers.workbench-feishu]`，删除该段（文件因此变空时删除文件）；在 Claude Code 中运行 `claude mcp get workbench-feishu`，若存在 local 范围的登记，运行 `claude mcp remove --scope local workbench-feishu`（在其他宿主中执行时也可检查并清理）。DeepSeek Harness 的旧接入由工作台插件提供，无需清理。

## 验证

- V1（T1）：lark-cli 输出版本号。
- V2（T2）：`lark-cli auth status` 中 identities.user.available 为 true（写明 userName，不写令牌）。
- V3（T3）：宿主 Skills 目录中的 lark-shared/SKILL.md 存在。
- V4（T3）：宿主 Skills 目录中的 lark-doc/SKILL.md 存在。
- V5（T3）：宿主 Skills 目录中的 lark-wiki/SKILL.md 存在。
- V6（T3）：宿主 Skills 目录中的 lark-drive/SKILL.md 存在。
- V7（T4）：旧登记的检查结果；不在工作树中时写明未检查的原因。

完成后提醒用户：新开会话后，直接给出飞书文档链接即可读写；用法以官方 lark Skills 为准。