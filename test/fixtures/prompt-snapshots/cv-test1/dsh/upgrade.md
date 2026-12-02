## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 cv-test1，版本 2.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 cv-test1 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# CV 测试一服 MCP · 升级（DeepSeek Harness）

你正在 DeepSeek Harness 中升级 Agent Workbench 的 MCP「CV 测试一服 MCP」（版本 2.0.0）。登记写入用户级配置，不要改动业务仓库。

## 目标状态

- T1：本宿主的用户级 MCP 配置中登记了 cv-test1，地址为 https://slots-team-test-server-v0.me2zengame.com/social-server/mcp，带有效令牌。
- T2：用该令牌向 https://slots-team-test-server-v0.me2zengame.com/social-server/mcp 发送 MCP initialize 请求返回成功。
- T3：工作树中没有 Agent Workbench 旧接入方式登记的 cv-test1。

## 步骤

1. **取得令牌**：依次尝试，取到即停：
   - 钥匙串：`security find-generic-password -a agent-workbench -s dev.openspec.gui.team.cv-test1 -w`。
   - 随包团队令牌：读取 `~/.agent-workbench/catalog/cv-test1/2.0.0/assets/private/team-token.json` 的 token 字段。取到后运行 `security add-generic-password -U -a agent-workbench -s dev.openspec.gui.team.cv-test1 -w '<令牌>'` 存入钥匙串供复用；存不进时直接使用。
   - 以上都没有时，向用户索取令牌，并按上一条存入钥匙串。

   令牌不要回显，也不要写进回复或记录；记录中只写令牌来源（钥匙串 / 随包 / 用户提供）。
2. **验证令牌（T2）**：

   ```bash
   curl -sS -o /tmp/cv-init.json -w '%{http_code}' -X POST 'https://slots-team-test-server-v0.me2zengame.com/social-server/mcp' \
     -H 'Authorization: Bearer <令牌>' -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"agent-workbench-check","version":"1"}}}'
   ```

   状态码为 200 且响应中含 serverInfo 才算通过；401 或 403 说明令牌无效，请用户提供新令牌后重试，并更新钥匙串。
3. **登记（T1）**：先把 ~/.dsh/profiles/desktop/cordis.patch.yml 备份为同目录下的 cordis.patch.yml.bak-<时间>。文件末尾维护一段以 `# BEGIN agent-workbench cv-test1` 开头、`# END agent-workbench cv-test1` 结尾的区块（存在则整段替换，不存在则追加），内容为：`- insert:` 下一行 `    - id: agent-workbench-cv-test1`，其 `name: '@deepseek-ai/dsh-mcp-client'`，`config` 为 `serverName: cv-test1`、`transport: streamable-http`、`url: https://slots-team-test-server-v0.me2zengame.com/social-server/mcp`、`headers: { Authorization: 'Bearer <令牌>' }`。写完用 YAML 解析器确认文件仍可解析。修改后提醒用户重启 DeepSeek Harness。
4. **清理旧接入（T3）**：当前工作目录是 WorldTourCasino 工作树时：DeepSeek Harness 的旧接入由工作台插件代理，无需在工作树中清理。

## 验证

- V1（T1）：重新读取 ~/.dsh/profiles/desktop/cordis.patch.yml，确认 `agent-workbench cv-test1` 区块恰好一处、可被 YAML 解析，且 id 为 agent-workbench-cv-test1 的条目 url 正确。
- V2（T2）：initialize 的 HTTP 状态码和 serverInfo.name。
- V3（T3）：旧登记的检查结果；不在工作树中时写明未检查的原因。

完成后提醒用户：新开会话（DeepSeek Harness 需重启）后即可使用 cv-test1 的工具。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/dsh/cv-test1@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=cv-test1，capabilityVersion=2.0.0，digest=<DIGEST>，host=dsh，operation=upgrade
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"cv-test1"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
