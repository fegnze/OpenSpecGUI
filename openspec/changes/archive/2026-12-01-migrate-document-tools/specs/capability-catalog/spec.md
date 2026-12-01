## ADDED Requirements

### Requirement: 只读探测可引用宿主资料并读取更多 CLI 版本
只读探测的路径 SHALL 可以引用当前宿主的资料（如用户级 Skills 目录），工作台按被判定的宿主渲染。版本探测 SHALL 支持 `lark-cli` 与 `gws`；版本探测的期望值 MAY 写为"任意版本"，此时只要求命令可运行并输出版本号。

#### Scenario: 按宿主检查 Skill 是否就位
- **WHEN** 一项能力声明探测 `{{host.skillsDir}}/lark-doc/SKILL.md`
- **THEN** 工作台对 Claude Code 检查 `~/.claude/skills/lark-doc/SKILL.md`，对 Codex 检查 `~/.agents/skills/lark-doc/SKILL.md`

#### Scenario: 只要求 CLI 可用
- **WHEN** 版本探测的期望值为任意版本，且命令能输出版本号
- **THEN** 探测通过
