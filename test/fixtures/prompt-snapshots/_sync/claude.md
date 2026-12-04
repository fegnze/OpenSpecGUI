# 同步 Agent Workbench 能力（Claude Code）

本提示词由 Agent Workbench <APP_VERSION> 生成。你将一次处理当前项目中适用于 Claude Code 的全部能力：只对需要的能力执行接入或升级，其余跳过，最后汇总结果。路径中的 ~ 指当前用户的主目录。

## 1. 核对工作台

读取 ~/.agent-workbench/catalog/index.json。文件不存在时停止，告诉用户这台机器尚未安装或启动过 Agent Workbench。workbenchVersion 不是 <APP_VERSION> 时停止，告诉用户两边的版本，请在本机 Agent Workbench 中复制本机入口的升级提示词。

## 2. 确定仓库

在当前工作目录运行 `git remote get-url origin`，把结果规范为仓库标识：小写，去掉协议、认证信息（@ 之前的部分）和 .git 后缀，并把 `host:owner/repo` 写成 `host/owner/repo`，例如 `github.com/luckyzen/worldtourcasino`。不在 Git 仓库中或没有 origin 时，仓库标识为空。

有 origin 时，接着运行 `git fetch origin`；当前分支有 upstream（`git rev-parse --abbrev-ref @{u}` 成功）时，再运行 `git pull --rebase --autostash`，让本机代码和远端引用都是最新。无关的未提交改动会被自动收起并在拉取后还原，不需要成员处理，也不要因此停下。只允许用 `git pull --rebase` 更新分支：不要单独运行 rebase 命令（包括 `--abort`、`--continue`、`--skip`），不要使用会产生合并提交的拉取。遇到真实冲突时不要自行裁决，也不要尝试恢复或继续：保持现场，用 `git status` 和 `git diff --name-only --diff-filter=U` 列出冲突文件，告诉成员当前状态（拉取停在冲突处的，由成员处理后自行继续；提示 `Applying autostash resulted in conflicts` 的，改动安全地保存在 `git stash list` 的最新条目中），把依赖最新代码的能力记为未达成，并且不要继续这些能力的仓库步骤。没有 upstream、游离 HEAD 或获取失败（离线、无权限）时，跳过拉取并在汇总中注明"代码或远端信息可能不是最新"，不要执行需要推送的步骤。不要强制推送。

## 3. 筛选适用能力

从索引的 capabilities 中选出同时满足以下条件的能力：

- hosts 包含 `claude`；
- scope.type 为 generic，或 scope.repositories 包含当前仓库标识。

处理顺序：先 `workbench-access`，再 strength 为 resident、enforced、on-demand 的能力。

## 4. 判断每项的动作

记录文件：通用能力取 recordFiles["*"]，绑定仓库的能力取 recordFiles[当前仓库标识]，位于 ~/.agent-workbench/records/claude/ 下。

| 情况 | 动作 |
|---|---|
| 记录不存在，或 operation 为 remove | 接入（access） |
| 记录的 capabilityVersion 低于索引中的 version，或记录的 digest 与索引中的 digest 不同，或 result 为 not-achieved | 升级（upgrade） |
| strength 为 resident，但 ~/.claude/CLAUDE.md 中找不到 `<!-- agent-workbench:<能力 id>:begin v=<索引中的 version> -->` | 升级（upgrade） |
| 其余情况 | 跳过 |

## 5. 逐项执行

对每项需要处理的能力，读取 `<该能力的 prompts>/claude/<access 或 upgrade>.md`（prompts 字段给出目录），按其中的全部内容执行，包括开头的版本核对和末尾的汇报。

- 一项失败或被用户拒绝时，按该提示词的要求写好记录，继续处理下一项。
- 不要合并或省略各能力自己的步骤，也不要处理未列入适用范围的能力。
- 同步本身不单独写记录。

## 6. 汇总

处理完后回复一张表：能力名称、版本、动作（接入 / 升级 / 跳过）、结果（已接入 / 未达成及原因）。写入的记录会让已打开的 Agent Workbench 自动刷新状态。
