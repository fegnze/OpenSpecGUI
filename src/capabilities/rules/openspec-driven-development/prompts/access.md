# 使用 OpenSpec 进行规范驱动开发 · 接入（{{host.name}}）

你正在 {{host.name}} 中接入 Agent Workbench 的能力「{{capability.name}}」（版本 {{capability.version}}）。按目标状态逐项对齐，已达成的项目直接验证，不要重复安装。

## 目标状态

- T1：本机全局 OpenSpec CLI 为 {{baselineVersion}}。
- T2：官方 OpenSpec Skills（{{skills}}）全局安装在 ~/.agents/skills/；Claude Code 可通过 ~/.claude/skills/ 读取。
- T3：适用仓库（{{repositories}}）的工作树不锁定自己的 OpenSpec 依赖，也不提交官方生成的 Skills 或命令。
- T4：{{host.contextFile}} 包含下面的规范区块，版本为 {{capability.version}}，且旧接入方式的区块已移除。

## 步骤

1. **CLI（T1）**：运行 `openspec --version`。不是 {{baselineVersion}} 时，确认 Node.js 满足 {{nodeRange}}，再运行 `npm install -g {{packageName}}@{{baselineVersion}}`。Node.js 版本不满足时停止，记录为未达成并说明原因。
2. **Skills（T2）**：运行 `openspec init --scope global --tools {{tools}} --no-animation`，然后确认上述每个 Skill 的 SKILL.md 都存在。
3. **项目（T3）**：如果当前工作目录是适用仓库的工作树，检查依赖清单和锁文件中的 `{{packageName}}`，以及仓库内的 `.claude/skills/openspec*`、`.claude/commands/opsx`、`.codex/skills/openspec*`、`.agents/skills/openspec*`。发现时先列出拟改动并征得用户同意，再移除依赖和官方生成的文件；项目自写的治理脚本、测试和规范保留，只同步修改其中对旧接入的引用。改动留在工作树，由用户审阅提交。当前目录不是适用仓库时，询问用户工作树路径；用户不提供时，T3 记为未通过并说明原因。
4. **规范区块（T4）**：读取 {{host.contextFile}}（不存在则创建）。删除所有以 `<!-- {{legacyBlockPrefix}}` 开头的旧区块（到对应的 `:end -->` 为止）。查找以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块：存在则整段替换，否则追加到文件末尾，与前文空一行。区块之外的内容保持原样。区块内容如下，原样写入：

{{blockContent}}

5. **清理旧副本**：删除 {{host.configDir}}/agent-workbench/ 下各子目录中的 openspec-opsx-guide.md，再删除因此变空的目录。不要删除其他文件。

## 验证

- V1（T1）：`openspec --version` 的输出。
- V2（T2）：逐个确认 ~/.agents/skills/<Skill>/SKILL.md 存在。
- V3（T2，仅 Claude Code）：~/.claude/skills/openspec/SKILL.md 可读取。
- V4（T3）：依赖清单、锁文件和上述目录的检查结果。
- V5（T4）：本能力的区块恰好出现一次且首行版本为 v={{capability.version}}，旧区块已不存在。

每条验证在记录中单独写一项，evidence 写实际看到的结果。
