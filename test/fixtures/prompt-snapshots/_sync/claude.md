# 同步 Agent Workbench 能力（Claude Code）

本提示词由 Agent Workbench <APP_VERSION> 生成。你将一次处理当前项目中适用于 Claude Code 的全部能力：只对需要的能力执行接入或升级，其余跳过，最后汇总结果。路径中的 ~ 指当前用户的主目录。

## 1. 核对工作台

读取 ~/.agent-workbench/catalog/index.json。文件不存在时停止，告诉用户这台机器尚未安装或启动过 Agent Workbench。workbenchVersion 不是 <APP_VERSION> 时停止，告诉用户两边的版本，请在本机 Agent Workbench 中复制本机入口的升级提示词。

## 2. 确定仓库

在当前工作目录运行 `git remote get-url origin`，把结果规范为仓库标识：小写，去掉协议、认证信息（@ 之前的部分）和 .git 后缀，并把 `host:owner/repo` 写成 `host/owner/repo`，例如 `github.com/luckyzen/worldtourcasino`。不在 Git 仓库中或没有 origin 时，仓库标识为空。

有 origin 时，接着运行 `git fetch origin`，让本机的远端分支信息保持最新：工作台判断状态和后面各能力检查主分支，都依据本机已有的远端引用。获取只更新远端引用，不改动工作树和当前分支，不要用 `git pull`；需要把主分支合并进当前分支时，由对应能力的提示词征得用户同意后再做。获取失败（离线或无权限）时，告诉用户并继续，但在汇总中注明"远端信息可能不是最新"，并且不要执行需要推送的步骤。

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
| 记录的 capabilityVersion 低于索引中的 version，或 result 为 not-achieved | 升级（upgrade） |
| strength 为 resident，但 ~/.claude/CLAUDE.md 中找不到 `<!-- agent-workbench:<能力 id>:begin v=<索引中的 version> -->` | 升级（upgrade） |
| 其余情况 | 跳过 |

## 5. 逐项执行

对每项需要处理的能力，读取 `<该能力的 prompts>/claude/<access 或 upgrade>.md`（prompts 字段给出目录），按其中的全部内容执行，包括开头的版本核对和末尾的汇报。

- 一项失败或被用户拒绝时，按该提示词的要求写好记录，继续处理下一项。
- 不要合并或省略各能力自己的步骤，也不要处理未列入适用范围的能力。
- 同步本身不单独写记录。

## 6. 汇总

处理完后回复一张表：能力名称、版本、动作（接入 / 升级 / 跳过）、结果（已接入 / 未达成及原因）。写入的记录会让已打开的 Agent Workbench 自动刷新状态。
