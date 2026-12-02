## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 portable-paths，版本 2.0.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 portable-paths 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.0.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# 可移植的路径 · 升级（DeepSeek Harness）

你正在 DeepSeek Harness 中升级 Agent Workbench 的规范「可移植的路径」（版本 2.0.0）。只修改下面说明的位置，不要安装软件。

## 目标状态

- T1：宿主全局上下文文档包含本规范当前版本的区块，且只出现一次。
- T2：当前工作树中没有 Agent Workbench 旧接入方式登记的路径检查 Hook 和旧规范区块。

## 步骤

1. **规范区块**：读取 ~/.dsh/AGENTS.md（不存在则创建）。查找以 `<!-- agent-workbench:portable-paths:begin` 开头、以 `<!-- agent-workbench:portable-paths:end -->` 结尾的区块：存在则整段替换，否则追加到文件末尾，与前文空一行。区块之外的内容保持原样。区块内容如下，原样写入：

<!-- agent-workbench:portable-paths:begin v=2.0.0 -->
# 仓库文档使用可移植路径

适用于所有仓库。

- 提交到仓库的文本用相对路径指向本工程中的文件。从当前文档或项目根解析路径，并遵守子项目的链接约定。
- 跨仓库引用使用目标仓库名称和仓库内路径，或指向确定版本的仓库链接。
- 个人检出路径（如 /Users/<用户名>/…）只留在本机配置中，不写入会提交的文件。
<!-- agent-workbench:portable-paths:end -->

2. **清理旧接入（工作树）**：当前工作目录是 Git 工作树时，检查其中的 `AGENTS.md`、`AGENTS.override.md`、`CLAUDE.md`、`CLAUDE.local.md` 是否含有 `<!-- agent-workbench:rule:portable-paths:begin -->` 到 `<!-- agent-workbench:rule:portable-paths:end -->` 的旧区块。发现时先列出位置并征得用户同意：文件被 Git 跟踪且该区块是未提交的改动时，用 Git 恢复这部分为已提交的内容；否则删除该区块。区块之外的内容保持原样。
3. **清理旧路径检查 Hook**：在当前工作树的 `.codex/hooks.json` 和 `.claude/settings.local.json` 中，删除 `hooks.PreToolUse` 里处理程序 `statusMessage` 为 `Agent Workbench · 可移植路径` 的那一组；因此变空的 `PreToolUse`、`hooks` 字段一并删除，文件因此变空时删除文件。其他 Hook 保持原样。

## 验证

- V1（T1）：全局上下文文档中本规范的区块恰好出现一次，首行版本与本次版本一致。
- V2（T2）：工作树的 .codex/hooks.json、.claude/settings.local.json 中没有 statusMessage 为「Agent Workbench · 可移植路径」的处理程序，项目上下文文件中没有旧区块；不在工作树中时写明未检查的原因。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：本机 → ~/.agent-workbench/records/dsh/portable-paths.json
- 固定字段：schemaVersion=1，capabilityId=portable-paths，capabilityVersion=2.0.0，digest=<DIGEST>，host=dsh，operation=upgrade
- scope：{"type":"generic"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"portable-paths"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
