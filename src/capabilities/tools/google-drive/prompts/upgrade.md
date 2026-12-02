# Google Drive · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的工具「{{capability.name}}」（版本 {{capability.version}}）。使用官方命令行工具和官方 Skills，不要改动业务仓库。

## 目标状态

- T1：本机已安装 gws（@googleworkspace/cli），可在终端运行。
- T2：gws 能以用户本人身份访问 Google Drive。
- T3：官方 Skills（gws-shared、gws-drive、gws-docs）已全局安装，且出现在本宿主的 Skills 目录中。
- T4：工作树和宿主中没有 Agent Workbench 旧接入方式登记的同类 MCP 工具。

## 步骤

1. **CLI（T1）**：运行 `gws --version`。不可用时运行 `npm install -g @googleworkspace/cli`；已安装时运行同一命令升级到最新版，再确认版本输出。
2. **授权（T2）**：运行 `gws drive about get --params '{"fields":"user(emailAddress)"}'`。能返回邮箱即通过（Agent Workbench 已把此前在工作台完成的 Google 授权转存给 gws）。失败时运行 `gws auth login -s drive,docs`。
   - 若 login 报 `No OAuth client configured`，说明本机还没有团队的 OAuth 客户端：随包团队客户端 `{{capability.dir}}/assets/private/client_secret.json` 存在时，把它复制为 `~/.config/gws/client_secret.json`（权限 600），再重新运行 login。随包文件缺少 project_id 等字段导致 gws 报错时，原样报告错误，不要自行改写文件。随包文件不存在时，向用户索取团队 Google OAuth 客户端（Client ID `{{clientId}}`）的 Client Secret，按 `{"installed":{"client_id":"{{clientId}}","client_secret":"<Secret>","auth_uri":"https://accounts.google.com/o/oauth2/auth","token_uri":"https://oauth2.googleapis.com/token","redirect_uris":["http://localhost"]}}` 写入同一文件。Secret 不要回显，也不要写进回复或记录。
   - **等待授权完成**：授权命令会输出授权链接并等待浏览器回调。运行 `open '<授权链接>'` 在本机浏览器打开授权页，同时在回复中给出该链接，告诉用户"请在打开的页面完成授权"。让授权命令在前台运行到结束；宿主限制单条命令时长时，改为每 10 秒复查一次授权状态，最多等待 10 分钟。授权完成并复核通过后，才继续后面的步骤。
   - 只有用户明确表示本轮无法授权，或等待超时，才把 T2 记为未达成，并在 reason 中写明原因。
3. **官方 Skills（T3）**：运行 `npx skills add https://github.com/googleworkspace/cli/tree/main/skills/gws-shared -g -y`、`npx skills add https://github.com/googleworkspace/cli/tree/main/skills/gws-drive -g -y` 和 `npx skills add https://github.com/googleworkspace/cli/tree/main/skills/gws-docs -g -y`。安装后确认 `{{host.skillsDir}}/gws-shared/SKILL.md`、`{{host.skillsDir}}/gws-drive/SKILL.md`、`{{host.skillsDir}}/gws-docs/SKILL.md` 都存在；{{host.skillsDir}} 下缺少时，从 `~/.agents/skills/` 中的同名目录建立符号链接。不要修改 Skill 文件内容。
4. **清理旧接入（T4）**：当前工作目录是 Git 工作树时：工作树 `.codex/config.toml` 中若有 `[mcp_servers.workbench-google-drive]`，删除该段（文件因此变空时删除文件）；在 Claude Code 中运行 `claude mcp get workbench-google-drive`，若存在 local 范围的登记，运行 `claude mcp remove --scope local workbench-google-drive`（在其他宿主中执行时也可检查并清理）。DeepSeek Harness 的旧接入由工作台插件提供，无需清理。

## 验证

- V1（T1）：gws 输出版本号。
- V2（T2）：`gws drive about get --params '{"fields":"user(emailAddress)"}'` 返回用户邮箱（写明邮箱，不写凭据）。
- V3（T3）：宿主 Skills 目录中的 gws-shared/SKILL.md 存在。
- V4（T3）：宿主 Skills 目录中的 gws-drive/SKILL.md 存在。
- V5（T3）：宿主 Skills 目录中的 gws-docs/SKILL.md 存在。
- V6（T4）：旧登记的检查结果；不在工作树中时写明未检查的原因。

完成后提醒用户：新开会话后，直接给出 Google Drive 或 Docs 链接即可操作；用法以官方 gws Skills 为准。