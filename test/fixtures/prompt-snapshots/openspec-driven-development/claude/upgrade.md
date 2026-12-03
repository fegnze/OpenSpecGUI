## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 openspec-driven-development，版本 2.1.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 openspec-driven-development 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 2.1.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# 使用 OpenSpec 进行规范驱动开发 · 升级（Claude Code）

你正在 Claude Code 中升级 Agent Workbench 的能力「使用 OpenSpec 进行规范驱动开发」（版本 2.1.0）。按目标状态逐项对齐，已接入的项目直接验证，不要重复安装。

## 目标状态

- T1：本机全局 OpenSpec CLI 为 2.2.0。
- T2：官方 OpenSpec Skills（openspec, openspec-propose, openspec-explore, openspec-apply-change, openspec-update-change, openspec-sync-specs, openspec-archive-change）全局安装在 ~/.agents/skills/；Claude Code 可通过 ~/.claude/skills/ 读取。
- T3：适用仓库（github.com/luckyzen/worldtourcasino）的主分支不锁定自己的 OpenSpec 依赖，也不提交官方生成的 Skills 或命令；当前分支已包含这次仓库迁移。
- T4：~/.claude/CLAUDE.md 包含下面的规范区块，版本为 2.1.0，且旧接入方式的区块已移除。

## 步骤

1. **CLI（T1）**：运行 `openspec --version`。不是 2.2.0 时，确认 Node.js 满足 >=22.20.0，再运行 `npm install -g @fission-ai/openspec@2.2.0`。Node.js 版本不满足时停止，记录为未达成并说明原因。
2. **Skills（T2）**：运行 `openspec init --scope global --tools claude,codex,dsh --no-animation`，然后确认上述每个 Skill 的 SKILL.md 都存在。
3. **项目（T3，仓库级，只在主分支做一次）**：当前工作目录不是适用仓库的工作树时，询问用户工作树路径；用户不提供时，T3 记为未达成并说明原因。在工作树中：
   1. 确定主分支：运行 `git symbolic-ref --short refs/remotes/origin/HEAD`（如 `origin/classic_vegas`），再运行 `git fetch origin <主分支>`（只更新远端引用，不要用 `git pull`）。获取失败时无法确认主分支状态，也无法推送：T3 记为未达成，reason 写明"无法获取远端"，不要继续迁移。
   2. 检查主分支是否已完成迁移：`git show origin/<主分支>:package.json` 的依赖中没有 `@fission-ai/openspec`，且 `git ls-tree` 在 `origin/<主分支>` 中找不到 `.claude/skills/openspec*`、`.claude/skills/.openspec-target`、`.claude/commands/opsx`、`.codex/skills/openspec*`、`.agents/skills/openspec*`。
   3. **主分支已完成**：不要在当前分支重做迁移。当前分支（HEAD）仍有上述内容时，直接运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，不需要征得同意，也不要单独运行 rebase 命令。无关的未提交改动自动收起并还原；与迁移相同的未提交改动内容一致，会自动合并。仍有冲突时：提示 `Applying autostash resulted in conflicts` 的，对属于迁移的路径（上面检查的依赖清单、锁文件和各生成目录）运行 `git checkout HEAD -- <路径>` 并 `git reset -q -- <路径>` 采用主分支版本，其余冲突文件不要裁决，保留 stash，列给用户；拉取停在重放提交的冲突处（`git status` 显示 rebase in progress）的，保持现场，列出冲突文件交给用户，不要运行 rebase 的 `--abort`、`--continue`、`--skip`。仍有未解决冲突时 T3 记为未达成，reason 写明冲突文件和当前状态；全部解决后运行 `git stash drop`。更新改写了已推送分支的历史时，在汇总中提醒用户（需要时由用户决定如何推送），不要强制推送。
   4. **主分支未完成**：基于远端主分支创建临时工作树：`git worktree add --detach <临时目录> origin/<主分支>`。在临时工作树中移除依赖清单和锁文件中的 `@fission-ai/openspec`、官方生成的 Skills 和命令；项目自写的治理脚本、测试、文档和 OpenSpec 配置如引用了旧入口，一并修改，并运行项目自己的检查。遵循仓库的提交约定（项目内有提交规范或提交 Skill 时按它执行），只暂存这次迁移的文件，提交后运行 `git push origin HEAD:<主分支>`。推送被拒绝时重新获取主分支并在其上重做，不要强制推送。完成后删除临时工作树，并按第 3 步把当前分支更新到主分支。不要改动用户当前工作树中与迁移无关的文件。
   5. 记录 V4 的 evidence：主分支名、迁移提交的完整哈希（主分支此前已完成时写包含迁移的那次提交），以及当前分支是否已包含。
4. **规范区块（T4）**：读取 ~/.claude/CLAUDE.md（不存在则创建）。删除所有以 `<!-- agent-workbench:rule:openspec-driven-development-` 开头的旧区块（到对应的 `:end -->` 为止）。查找以 `<!-- agent-workbench:openspec-driven-development:begin` 开头、以 `<!-- agent-workbench:openspec-driven-development:end -->` 结尾的区块：存在则整段替换，否则追加到文件末尾，与前文空一行。区块之外的内容保持原样。区块内容如下，原样写入：

<!-- agent-workbench:openspec-driven-development:begin v=2.1.0 -->
# 使用 OpenSpec 进行规范驱动开发

仅当当前仓库的 Git origin 对应 github.com/luckyzen/worldtourcasino 时适用。比较仓库标识时忽略访问协议、认证信息及 .git 后缀。

- 判断或说明何时使用 OPSX 前，读取团队手册，按其中各项独立条件判断。满足任一必走条件即使用 OPSX。实施前先读取命中的正式规范，已有活跃 Change 覆盖时沿用该 Change。手册：~/.agent-workbench/catalog/openspec-driven-development/2.1.0/docs/openspec-opsx-guide.md
- 使用团队基线 OpenSpec 2.2.0。CLI 和官方 Skills 安装在本机全局；项目不锁定自己的 OpenSpec 版本，也不提交官方生成的 Skills 或命令。
- 进入 OPSX 时，使用与团队基线配套的官方 CLI 和全局 Skills，依照官方工件及流转要求从提案走到归档。发现版本不一致，或项目仍自带 OpenSpec 依赖或 Skills 时，提醒用户在 Agent Workbench 中处理本能力，再继续。
- 直接修改期间若发现任务范围或影响扩大，按手册重新判定。命中任一必走条件时，先转入对应 Change，再继续相关修改。
- 本规范由 Agent Workbench 统一维护，优先于项目内的规则文档。项目的特殊要求以 Agent Workbench 中绑定本项目的能力为准。
<!-- agent-workbench:openspec-driven-development:end -->

5. **清理旧副本**：删除 ~/.claude/agent-workbench/ 下各子目录中的 openspec-opsx-guide.md，再删除因此变空的目录。不要删除其他文件。

## 验证

- V1（T1）：`openspec --version` 的输出。
- V2（T2）：逐个确认 ~/.agents/skills/<Skill>/SKILL.md 存在。
- V3（T2，仅 Claude Code）：~/.claude/skills/openspec/SKILL.md 可读取。
- V4（T3）：主分支名、迁移提交的完整哈希，以及当前分支是否已包含。
- V5（T4）：本能力的区块恰好出现一次且首行版本为 v=2.1.0，旧区块已不存在。

每条验证在记录中单独写一项，evidence 写实际看到的结果。

---

## 汇报（必做，最后一步）

完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：github.com/luckyzen/worldtourcasino → ~/.agent-workbench/records/claude/openspec-driven-development@119cf1e54e14.json
- 固定字段：schemaVersion=1，capabilityId=openspec-driven-development，capabilityVersion=2.1.0，digest=<DIGEST>，host=claude，operation=upgrade
- scope：{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"openspec-driven-development"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。
