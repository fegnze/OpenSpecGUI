# 可移植的路径 · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的规范「{{capability.name}}」（版本 {{capability.version}}）。只修改下面说明的位置，不要安装软件。

## 目标状态

- T1：宿主全局上下文文档包含本规范当前版本的区块，且只出现一次。
- T2：当前工作树中没有 Agent Workbench 旧接入方式登记的路径检查 Hook 和旧规范区块。

## 步骤

1. **规范区块**：读取 {{host.contextFile}}（不存在则创建）。查找以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块：存在则整段替换，否则追加到文件末尾，与前文空一行。区块之外的内容保持原样。区块内容如下，原样写入：

{{blockContent}}

2. **清理旧接入（工作树）**：当前工作目录是 Git 工作树时，检查其中的 `AGENTS.md`、`AGENTS.override.md`、`CLAUDE.md`、`CLAUDE.local.md` 是否含有 `<!-- agent-workbench:rule:portable-paths:begin -->` 到 `<!-- agent-workbench:rule:portable-paths:end -->` 的旧区块。发现时先列出位置并征得用户同意：文件被 Git 跟踪且该区块是未提交的改动时，用 Git 恢复这部分为已提交的内容；否则删除该区块。区块之外的内容保持原样。
3. **清理旧路径检查 Hook**：在当前工作树的 `.codex/hooks.json` 和 `.claude/settings.local.json` 中，删除 `hooks.PreToolUse` 里处理程序 `statusMessage` 为 `Agent Workbench · 可移植路径` 的那一组；因此变空的 `PreToolUse`、`hooks` 字段一并删除，文件因此变空时删除文件。其他 Hook 保持原样。

## 验证

- V1（T1）：全局上下文文档中本规范的区块恰好出现一次，首行版本与本次版本一致。
- V2（T2）：工作树的 .codex/hooks.json、.claude/settings.local.json 中没有 statusMessage 为「Agent Workbench · 可移植路径」的处理程序，项目上下文文件中没有旧区块；不在工作树中时写明未检查的原因。
