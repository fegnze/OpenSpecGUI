# Tasks

## 1. 能力目录基础

- [x] 1.1 声明新增 `assets`：收录校验检查路径位于能力目录内；发布时原样复制并计入摘要；用发布测试验证复制结果、摘要变化和越界拒绝。
- [x] 1.2 `hosts.json` 增加 `skillsDir`（Codex、DSH 为 `~/.agents/skills`，Claude Code 为 `~/.claude/skills`），模板可引用 `host.skillsDir`；用宿主资料测试验证。

## 2. 三项能力改写

- [x] 2.1 git-commit 改写为按需型 prompt 能力（2.0.0）：随包 Skill 作为 assets，目标状态 T1–T2，接入 / 升级 / 解除提示词（仓库自带同名 Skill 时沿用；清理旧副本和 `.git/info/exclude` 中的旧区块；共用目录解除前核对另一宿主记录）；通过收录校验和提示词快照。
- [x] 2.2 可移植路径改写为常驻型通用 prompt 能力（2.0.0）：区块、目标状态 T1–T2、提示词（清理工作树中 `statusMessage` 为 `Agent Workbench · 可移植路径` 的 PreToolUse 登记）；通过收录校验和快照。
- [x] 2.3 归档前同步改写为常驻型 prompt 能力（2.0.0），作用范围 WorldTourCasino；通过收录校验和快照。
- [x] 2.4 `catalog.json` 将三项改为 `delivery: "prompt"`，删除旧的源文件和暂停标记；用目录测试验证旧列表不再出现这三项。

## 3. 归档要求

- [x] 3.1 `readArchivePolicy` 改为依据「归档前同步」能力的作用范围和项目 Git origin 判定，不再读取绑定和台账；用单元测试覆盖作用范围内、范围外、无 origin，并运行归档和受控 Agent 归档回归。

## 4. 集成验证

- [x] 4.1 运行 `npm test`、`npm run check` 和 Apple Silicon 打包，确认全部通过。
- [x] 4.2 在 WorldTourCasino 用三个宿主分别执行三项能力的接入提示词，确认状态为「已达成」、旧痕迹已清除；结果记入本变更的 `acceptance/`。