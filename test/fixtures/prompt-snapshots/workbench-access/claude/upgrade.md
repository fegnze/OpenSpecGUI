## 先核对版本（必做，第一步）

本提示词由 Agent Workbench <APP_VERSION> 生成：能力 workbench-access，版本 1.2.0，内容摘要 <DIGEST>。

1. 读取 ~/.agent-workbench/catalog/index.json（~ 指当前用户的主目录）。
2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。
3. 在 capabilities 中找到 id 为 workbench-access 的条目，核对 version 和 digest 都与上面一致。
4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench <APP_VERSION>（能力版本 1.2.0）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。
5. 全部一致后，再继续下面的内容。

---

# Agent Workbench 本机入口 · 升级（Claude Code）

你正在 Claude Code 中升级 Agent Workbench 的本机入口。只修改下面说明的文件和区块，不要安装软件，也不要改动其他配置。

## 目标状态

- T1：~/.claude/CLAUDE.md 包含下面的入口区块，版本为 1.2.0，且只出现一次。

## 步骤

1. 读取 ~/.claude/CLAUDE.md；文件不存在时创建它（包括上级目录）。
2. 查找以 `<!-- agent-workbench:workbench-access:begin` 开头、以 `<!-- agent-workbench:workbench-access:end -->` 结尾的区块（版本号可能不同）。存在则整段替换；不存在则追加到文件末尾，与前文之间空一行。
3. 区块之外的内容保持原样，不要调整格式或顺序。
4. 区块内容如下，原样写入：

<!-- agent-workbench:workbench-access:begin v=1.2.0 -->
# Agent Workbench

本机已接入 Agent Workbench（团队能力分发）。

- 能力索引：~/.agent-workbench/catalog/index.json。按需读取，不要一次读取全部能力的详情。
- 优先级：在规则和上下文文档范围内，Agent Workbench 分发的能力优先于其他规则文档，包括项目内的 AGENTS.md 和 CLAUDE.md。宿主的系统指令、安全限制和用户在会话中的直接指令不受此影响。
- 常驻型能力：以 `agent-workbench:<能力 ID>` 区块写在本文件中，在区块声明的适用范围内始终生效。
- 按需型能力：处理任务时对照索引中的 whenToUse 和 scope 判断是否适用；适用且尚未接入时，读取该能力 prompts/claude/access.md 自主完成接入。绑定仓库的能力只在对应仓库使用。
- 强制型能力：由宿主 Hook 触发，按注入的提示执行。
- 同步：用户要求同步工作台能力（如“同步工作台能力”）时，读取 ~/.agent-workbench/catalog/sync/claude.md 并按其执行，一次处理当前项目的全部适用能力。
- 汇报：完成任何能力的接入、升级或解除后，按 ~/.agent-workbench/schema/record-v1.json 写入记录，位置见各提示词末尾。
- 不要修改 ~/.agent-workbench 中 records/ 以外的内容。
<!-- agent-workbench:workbench-access:end -->

## 验证

- V1：重新读取 ~/.claude/CLAUDE.md，确认入口区块恰好出现一次，首行版本为 v=1.2.0。把首行原文作为 evidence。

---

## 汇报本机入口（必做）

本机入口完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后继续下面的「同步当前项目的能力」。

- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。
- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。
- 记录格式：~/.agent-workbench/schema/record-v1.json
- 记录位置：本机 → ~/.agent-workbench/records/claude/_access.json
- 固定字段：schemaVersion=1，capabilityId=workbench-access，capabilityVersion=1.2.0，digest=<DIGEST>，host=claude，operation=upgrade
- scope：{"type":"generic"}
- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。
- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。
- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。
- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"workbench-access"}。
- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。
- 不得在记录中写入令牌、密钥或其他凭据。
- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。

# 同步当前项目的能力

本机入口完成并汇报后，继续一次处理当前项目中适用于 Claude Code 的其余全部能力：只对需要的能力执行接入或升级，其余跳过，最后汇总结果。能力索引为 ~/.agent-workbench/catalog/index.json。

## 1. 确定仓库

在当前工作目录运行 `git remote get-url origin`，把结果规范为仓库标识：小写，去掉协议、认证信息（@ 之前的部分）和 .git 后缀，并把 `host:owner/repo` 写成 `host/owner/repo`，例如 `github.com/luckyzen/worldtourcasino`。不在 Git 仓库中或没有 origin 时，仓库标识为空。

有 origin 时，接着运行 `git fetch origin`；当前分支有 upstream（`git rev-parse --abbrev-ref @{u}` 成功）时，再运行 `git pull --rebase --autostash`，让本机代码和远端引用都是最新。无关的未提交改动会被自动收起并在拉取后还原，不需要成员处理，也不要因此停下。只允许用 `git pull --rebase` 更新分支：不要单独运行 rebase 命令（包括 `--abort`、`--continue`、`--skip`），不要使用会产生合并提交的拉取。遇到真实冲突时不要自行裁决，也不要尝试恢复或继续：保持现场，用 `git status` 和 `git diff --name-only --diff-filter=U` 列出冲突文件，告诉成员当前状态（拉取停在冲突处的，由成员处理后自行继续；提示 `Applying autostash resulted in conflicts` 的，改动安全地保存在 `git stash list` 的最新条目中），把依赖最新代码的能力记为未达成，并且不要继续这些能力的仓库步骤。没有 upstream、游离 HEAD 或获取失败（离线、无权限）时，跳过拉取并在汇总中注明"代码或远端信息可能不是最新"，不要执行需要推送的步骤。不要强制推送。

## 2. 筛选适用能力

从索引的 capabilities 中选出同时满足以下条件的能力：

- hosts 包含 `claude`；
- scope.type 为 generic，或 scope.repositories 包含当前仓库标识。

跳过 `workbench-access`（刚刚已处理）。处理顺序：strength 为 resident、enforced、on-demand 的能力。

## 3. 判断每项的动作

记录文件：通用能力取 recordFiles["*"]，绑定仓库的能力取 recordFiles[当前仓库标识]，位于 ~/.agent-workbench/records/claude/ 下。

| 情况 | 动作 |
|---|---|
| 记录不存在，或 operation 为 remove | 接入（access） |
| 记录的 capabilityVersion 低于索引中的 version，或记录的 digest 与索引中的 digest 不同，或 result 为 not-achieved | 升级（upgrade） |
| strength 为 resident，但 ~/.claude/CLAUDE.md 中找不到 `<!-- agent-workbench:<能力 id>:begin v=<索引中的 version> -->` | 升级（upgrade） |
| 其余情况 | 跳过 |

## 4. 逐项执行

对每项需要处理的能力，读取 `<该能力的 prompts>/claude/<access 或 upgrade>.md`（prompts 字段给出目录），按其中的全部内容执行，包括开头的版本核对和末尾的汇报。

- 一项失败或被用户拒绝时，按该提示词的要求写好记录，继续处理下一项。
- 不要合并或省略各能力自己的步骤，也不要处理未列入适用范围的能力。
- 同步本身不单独写记录。

## 5. 汇总

处理完后回复一张表：能力名称、版本、动作（接入 / 升级 / 跳过）、结果（已接入 / 未达成及原因）。写入的记录会让已打开的 Agent Workbench 自动刷新状态。
