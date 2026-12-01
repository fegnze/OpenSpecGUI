# WTC 提交与推送 · 接入（{{host.name}}）

你正在 {{host.name}} 中接入 Agent Workbench 的 Skill「{{capability.name}}」（版本 {{capability.version}}）。只改动下面说明的位置，不要改动业务代码。

## 目标状态

- T1：{{host.skillsDir}}/{{skillName}}/ 与随包的 Skill 一致；或当前仓库已自带 {{skillName}} Skill。
- T2：工作树中没有 Agent Workbench 旧接入方式留下的 {{skillName}} 副本和本地忽略区块。

## 步骤

1. **确认仓库**：本 Skill 只适用于 {{repositories}}。当前工作目录不是该仓库的工作树时，询问用户工作树路径；用户不提供时，T2 记为未通过并说明原因，T1 仍可完成。
2. **仓库自带的 Skill**：检查仓库中已提交的 `.claude/skills/{{skillName}}/SKILL.md`、`.agents/skills/{{skillName}}/SKILL.md`、`.codex/skills/{{skillName}}/SKILL.md`（用 `git ls-files` 判断是否已提交）。存在时沿用仓库的 Skill，跳过第 3 步，在 V1 中写明路径。
3. **安装（T1）**：把 {{capability.dir}}/assets/skill/{{skillName}}/ 完整复制到 {{host.skillsDir}}/{{skillName}}/（不存在则创建，存在则整体替换）。不要修改其中的文件。
4. **清理旧接入（T2）**：读取工作树的 `.git/info/exclude`（用 `git rev-parse --git-path info/exclude` 定位）。对每个 `# BEGIN Agent Workbench <路径> <宿主> {{skillName}}` 区块，删除区块中列出的、仍未被 Git 跟踪的文件和目录，再删除整个区块（含 `# END` 行）。不要动其他区块和已跟踪的文件。

## 验证

- V1（T1）：比对 {{host.skillsDir}}/{{skillName}}/SKILL.md 与 {{capability.dir}}/assets/skill/{{skillName}}/SKILL.md 内容一致；或写出仓库 Skill 的路径。
- V2（T2）：`.git/info/exclude` 中已没有 {{skillName}} 的旧区块，列出删除的文件。
