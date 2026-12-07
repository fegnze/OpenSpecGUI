# Agent Workbench 0.9.11 · ghost-mac 复测交接（飞书缺陷）

上一轮报告 RESULT-ghost-mac-0.9.10.md 的 A 组（页签）已通过，本轮不必重测。本轮只复测 B 组中失败或阻塞的飞书缺陷 Agent，并顺带确认现场恢复。请在本机桌面会话执行，结果写到同目录的 RESULT-ghost-mac-0.9.11.md。

## 修复内容

1. 安装工具只清理**当前宿主**由旧接入方式复制到工作树的 Skill 副本和该宿主自己的 info/exclude 区块。其他宿主的副本、链接和区块保留，并在输出的 preserved 中列出。
2. Claude Code 迁移时，同时移除工作树 .mcp.json 中指向独立安装目录的同名旧项目级登记，结果写在 registration.legacy。不是旧接入方式写入的条目不动。
3. 飞书缺陷能力升到 2.0.1，所以上轮已显示「已达成」的 Claude Code 会变为「待升级」。
4. 记录的 reportedAt 改为写入时运行 date 取得的系统时间。

工作台已通过 SSH 部署并启动：~/Applications/Agent Workbench.app 为 0.9.11，本机索引中飞书缺陷为 2.0.1。

## 开始前

1. 核对运行中的 app 和 ~/.agent-workbench/catalog/index.json 均为 0.9.11，飞书缺陷为 2.0.1。
2. 在 ~/work/WorldTourCasino 记录 git status --short、.git/info/exclude 中所有 "Agent Workbench" 区块的首行、.mcp.json 内容（脱敏）、~/.claude.json 中该工作树的 workbench-feishu-defect-agent 登记位置，以及 5 份历史缺陷检查点。上轮备份 ~/.codex/outputs/workbench-0.9.10-before-ogvfbua0/ 保留不动，本轮另建备份。
3. 已知现场：上轮 Claude 执行旧版安装工具时，已删除 Codex 与 Claude 的旧 Skill 副本和两段忽略区块。本轮不需要手工恢复这些副本：Codex 迁移后由用户级 Skill 和新的项目 MCP 登记替代。

## 复测顺序

先 Claude Code（验证升级时清掉重复登记），再 Codex，最后 DeepSeek Harness。每个宿主在 WTC 工作树的新会话中，执行本机卡片主按钮的升级提示词一次。

| 宿主 | 预期 |
|---|---|
| Claude Code | 飞书缺陷从「待升级」升到 2.0.1 并「已达成」。setup 输出的 registration.legacy 表明已移除 .mcp.json 中的旧登记（若该文件只含这一项则整份删除）。之后 claude mcp list 在该工作树只有一个 workbench-feishu-defect-agent。cleaned 只含 Claude 自己的项。 |
| Codex | 飞书缺陷接入 2.0.1。cleaned 只含 Codex 的项；.dsh 等其他宿主的副本出现在 preserved。工作树 .codex/ 重新被 info/exclude 忽略，git status 不再出现 ?? .codex/。 |
| DeepSeek Harness | 飞书缺陷接入 2.0.1，cleaned 只含 DSH 的项。重启 DSH 后新会话能发现 workbench_feishu_defect_prepare。 |

每个宿主完成后：

- 新会话只验证启动工具发现，或在工作树运行只读 doctor。不要创建缺陷运行、回写飞书或发送消息。
- 再同步一次，飞书缺陷应跳过，没有重复登记或副本。
- 核对 5 份历史检查点与备份逐字节一致。
- 若发现任何其他宿主的文件、登记或区块被改动，立即停止后续宿主，保留现场，在报告中写明路径和前后差异。

## 仍需用户在本机授权的项（不属于本轮失败）

- **CV 测试一服 MCP**：本机钥匙串没有团队令牌，SSH 无法写入。需要在桌面会话由用户提供令牌，Agent 按 CV 提示词存入钥匙串后接入。若用户本轮未提供，继续记为阻塞。
- **Google Drive**：本机没有旧 Google 授权可转存，需要在桌面运行 gws auth login -s drive,docs 完成浏览器授权。未授权则继续记为阻塞。

## 回传

RESULT-ghost-mac-0.9.11.md 首行给出飞书缺陷复测结论（通过 / 失败）。按「宿主 | 升级前状态 | setup 的 cleaned / preserved / registration.legacy | 升级后状态 | 启动工具发现 | 重复同步」列表。附开始前与结束后的 git status、exclude 区块首行、MCP 登记位置对比，以及检查点一致性结果。CV 和 Google Drive 只需注明是否已授权。不得在报告中写入令牌、App Secret 或 OAuth 内容。
