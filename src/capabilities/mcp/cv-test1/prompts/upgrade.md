# CV 测试一服 MCP · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的 MCP「{{capability.name}}」（版本 {{capability.version}}）。登记写入用户级配置，不要改动业务仓库。

## 目标状态

- T1：本宿主的用户级 MCP 配置中登记了 {{serverName}}，地址为 {{endpoint}}，带有效令牌。
- T2：用该令牌向 {{endpoint}} 发送 MCP initialize 请求返回成功。
- T3：工作树中没有 Agent Workbench 旧接入方式登记的 {{serverName}}。

## 步骤

1. **取得令牌**：依次尝试，取到即停：
   - 钥匙串：`security find-generic-password -a {{keychainAccount}} -s {{keychainService}} -w`。
   - 随包团队令牌：读取 `{{capability.dir}}/assets/private/team-token.json` 的 token 字段。取到后运行 `security add-generic-password -U -a {{keychainAccount}} -s {{keychainService}} -w '<令牌>'` 存入钥匙串供复用；存不进时直接使用。
   - 以上都没有时，向用户索取令牌，并按上一条存入钥匙串。

   令牌不要回显，也不要写进回复或记录；记录中只写令牌来源（钥匙串 / 随包 / 用户提供）。
2. **验证令牌（T2）**：

   ```bash
   curl -sS -o /tmp/cv-init.json -w '%{http_code}' -X POST '{{endpoint}}' \
     -H 'Authorization: Bearer <令牌>' -H 'Content-Type: application/json' \
     -H 'Accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"agent-workbench-check","version":"1"}}}'
   ```

   状态码为 200 且响应中含 serverInfo 才算通过；401 或 403 说明令牌无效，请用户提供新令牌后重试，并更新钥匙串。
3. **登记（T1）**：{{placement.register}}
4. **清理旧接入（T3）**：当前工作目录是 WorldTourCasino 工作树时：{{placement.legacy}}

## 验证

- V1（T1）：{{placement.list}}
- V2（T2）：initialize 的 HTTP 状态码和 serverInfo.name。
- V3（T3）：旧登记的检查结果；不在工作树中时写明未检查的原因。

完成后提醒用户：新开会话（DeepSeek Harness 需重启）后即可使用 {{serverName}} 的工具。