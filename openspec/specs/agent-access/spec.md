# agent-access Specification

## Purpose

定义 Agent 宿主如何一次性接入工作台，以及各能力如何按约束强度落位到宿主，使 Agent 无需逐项目、逐能力绑定就能发现并使用团队能力。

## Requirements

### Requirement: 每个宿主一次本机接入
工作台 SHALL 为每个支持的宿主提供一份本机接入提示词。Agent 执行后 MUST 在该宿主的全局上下文文档写入工作台入口区块，内容包括能力索引位置、各约束强度的使用规则、工作台优先级和汇报要求。本机接入 MUST NOT 依赖具体项目，也 MUST NOT 随能力数量增加而重复。

#### Scenario: 首次接入一个宿主
- **WHEN** 成员把某宿主的本机接入提示词交给该宿主的 Agent，Agent 完成写入并汇报
- **THEN** 该宿主的全局上下文文档包含带标识和版本的工作台入口区块
- **AND** 工作台显示该宿主为已接入，此后新收录的按需型能力无需重新接入宿主

#### Scenario: 入口区块已存在
- **WHEN** Agent 再次执行同一版本的本机接入提示词
- **THEN** 原区块被原地替换，不产生重复区块，也不改动区块外的内容

### Requirement: 按需型能力由 Agent 自主发现和接入
按需型能力 SHALL 通过能力索引供 Agent 发现。Agent 判断某能力适用于当前任务和仓库时，SHALL 读取该能力的完整声明，并按接入提示词自主完成接入，之后汇报结果。

#### Scenario: 任务需要一项尚未接入的按需型能力
- **WHEN** Agent 在已接入的宿主中处理任务，并根据索引判断某按需型能力适用
- **THEN** Agent 按该能力的接入提示词完成接入和验证，并在工作台主目录写入记录

#### Scenario: 能力绑定的仓库与当前仓库不符
- **WHEN** Agent 在其他仓库中读到一项绑定仓库的能力
- **THEN** Agent 不接入、不使用该能力

### Requirement: 常驻型能力写入宿主全局上下文文档
常驻型能力 MUST 以受管区块写入宿主的全局上下文文档。区块 MUST 带能力 ID 和版本标识，只包含简短规则、适用条件和详情链接，正文留在工作台主目录。绑定仓库的常驻型能力 MUST 在区块内声明仓库判断条件，MUST NOT 写入业务仓库。

#### Scenario: 接入绑定仓库的常驻规范
- **WHEN** Agent 按接入提示词接入一项绑定 WorldTourCasino 的常驻规范
- **THEN** 宿主全局上下文文档新增带标识的区块，声明仅在该仓库适用，并链接到工作台主目录中的手册
- **AND** WorldTourCasino 仓库中的文件不因接入而改变

#### Scenario: 升级或解除常驻能力
- **WHEN** Agent 执行该能力的升级或解除提示词
- **THEN** 只替换或删除带该能力标识的区块，用户自行编写的内容保持不变

### Requirement: 强制型能力通过 Hook 触发
强制型能力 SHALL 使用声明中为该宿主确定的 Hook 触发点。Hook MUST 只注入提示文本或执行声明的简单拦截，MUST NOT 在 Hook 中实现安装、修复或业务逻辑。

#### Scenario: 在会话开始时注入规则
- **WHEN** 已接入一项使用会话开始 Hook 的强制型能力，成员在该宿主开启新会话
- **THEN** Hook 将声明的提示文本注入会话，不执行其他操作

### Requirement: 工作台为最高规则来源
工作台入口区块 MUST 声明：在规则和上下文文档范围内，工作台分发的能力优先于其他规则文档。宿主的系统指令、安全限制，以及成员在会话中的直接指令不在此列。项目的特殊要求 SHALL 以绑定该项目的能力收录，不作为覆盖工作台的例外规则。

#### Scenario: 项目文档与工作台能力冲突
- **WHEN** 业务仓库的上下文文档与一项已接入的工作台能力要求不一致
- **THEN** Agent 按工作台能力执行

#### Scenario: 成员在会话中给出不同指令
- **WHEN** 成员在会话中直接要求与工作台能力不同的做法
- **THEN** 工作台入口区块不要求 Agent 拒绝成员的直接指令

### Requirement: 按需型 Skill 安装到宿主的用户级 Skills 目录
宿主资料 SHALL 给出每个宿主读取的用户级 Skills 目录。按需型 Skill 能力的提示词 MUST 让 Agent 把随包的 Skill 目录安装到该位置，MUST NOT 写入业务仓库。当前仓库已自带同名 Skill 时，Agent SHALL 沿用仓库的 Skill，不重复安装，并在记录中说明。

#### Scenario: 接入一项 Skill 能力
- **WHEN** Agent 按接入提示词接入 git-commit
- **THEN** 该宿主的用户级 Skills 目录出现完整的 git-commit Skill，业务仓库的文件不变

#### Scenario: 仓库已自带同名 Skill
- **WHEN** 当前仓库已提交了自己的 git-commit Skill
- **THEN** Agent 不再安装随包副本，记录中写明沿用仓库 Skill 的证据

### Requirement: 一次同步当前项目的全部适用能力
本机入口的接入和升级提示词 MUST 在入口完成并汇报后包含"同步当前项目的能力"。执行同步时，Agent MUST 读取能力索引，按当前仓库的标识筛出作用范围适用、且支持本宿主的全部能力，并对照本机记录逐项判断：没有记录或已解除的执行接入提示词，记录版本落后、结果未达成或常驻区块缺失的执行升级提示词，已接入且版本一致的跳过。每项 MUST 按其自身提示词执行（含版本核对与汇报），一项失败不影响其余各项，最后 SHALL 汇总每项的结果。

#### Scenario: 在项目中同步
- **WHEN** 成员在 WorldTourCasino 工作树把某宿主的本机入口升级提示词交给该宿主的 Agent
- **THEN** Agent 先更新入口并汇报，再依次处理所有适用于该仓库和该宿主的能力，只对需要的能力执行接入或升级，并列出每项的结果

#### Scenario: 不在适用仓库中
- **WHEN** 成员在其他仓库中同步
- **THEN** Agent 只处理通用能力，跳过绑定其他仓库的能力

#### Scenario: 某项能力需要成员确认
- **WHEN** 某项能力的提示词要求修改业务仓库前征得同意，而成员拒绝
- **THEN** 该项记为未达成，Agent 继续处理其余能力

### Requirement: 入口区块提供同步口令
本机接入的入口区块 SHALL 写明：成员要求同步工作台能力时，Agent 读取并执行工作台为本宿主发布的同步提示词，其同步内容与入口提示词中的一致。

#### Scenario: 成员说出同步口令
- **WHEN** 成员在已接入的宿主中说"同步工作台能力"
- **THEN** Agent 读取本宿主的同步提示词并执行，无需成员复制任何内容

### Requirement: MCP 能力登记到宿主的用户级配置
MCP 能力的提示词 MUST 让 Agent 使用宿主自带的方式，在用户级 MCP 配置中登记服务，MUST NOT 写入业务仓库。需要令牌时，Agent SHALL 优先读取团队部署在系统钥匙串中的条目，没有时向成员索取并存入该条目；令牌 MUST NOT 出现在提示词和本机记录中。

#### Scenario: 钥匙串已有团队令牌
- **WHEN** Agent 接入 CV 测试一服 MCP，且系统钥匙串中已有团队部署的令牌
- **THEN** Agent 不向成员索取令牌，直接用它完成登记和验证

#### Scenario: 钥匙串没有令牌
- **WHEN** 系统钥匙串中没有该令牌
- **THEN** Agent 向成员索取，存入钥匙串条目后再登记；记录中只写令牌来源，不写令牌值

#### Scenario: 验证服务可用
- **WHEN** 登记完成
- **THEN** Agent 用令牌向服务端发送 MCP initialize 请求得到成功响应，并确认宿主的 MCP 列表包含该服务

### Requirement: 迁移时保留旧接入方式的令牌
工作台启动时，若团队钥匙串条目中没有 CV 测试一服令牌，SHALL 在清除旧安装记录之前，从旧接入方式的加密凭据库中取出已保存的 CV 令牌并写入该钥匙串条目。令牌 MUST NOT 写入日志、提示词或记录。

#### Scenario: 成员此前用旧接入方式配置过令牌
- **WHEN** 成员升级工作台，钥匙串条目为空，旧凭据库中有 CV 令牌
- **THEN** 工作台把令牌写入钥匙串条目，Agent 接入时直接读取，无需成员重新提供

### Requirement: 迁移时把旧的 Google 授权转存给官方 CLI
工作台启动时，若 `gws` 的配置目录中没有任何凭据，SHALL 从旧接入方式的凭据库中取出最近一次、具备 Drive 读写权限的 Google 授权，写入 `~/.config/gws/credentials.json`（authorized_user 格式，仅本人可读）。已有 `gws` 凭据时 MUST NOT 覆盖。凭据 MUST NOT 写入日志、提示词或记录。

#### Scenario: 成员此前在工作台授权过 Google Drive
- **WHEN** 成员升级工作台，本机还没有 `gws` 凭据
- **THEN** 工作台写入转存的凭据，Agent 接入时 `gws` 可直接访问 Drive，无需重新授权

#### Scenario: 已经登录过 gws
- **WHEN** `~/.config/gws` 中已有凭据
- **THEN** 工作台不做任何写入

### Requirement: 需要本机运行时的能力由随包安装工具生成独立安装
需要本机运行时的能力 SHALL 随包提供安装工具。Agent 运行该工具生成独立安装并登记宿主入口；工具 MUST 以结构化结果报告缺少的前置条件（如 CLI、账号登录、凭据、映射），Agent 据此引导成员处理。凭据 MUST 经标准输入传入，MUST NOT 出现在命令参数、提示词或记录中。迁移时 MUST 保留旧安装的运行记录，使进行中的任务可以继续。

#### Scenario: 本机已有旧安装
- **WHEN** Agent 在已用旧接入方式配置过飞书缺陷的机器上接入
- **THEN** 安装工具沿用已有的消息应用凭据和收件人映射，生成新安装并登记，不向成员索取任何信息

#### Scenario: 首次配置缺少凭据
- **WHEN** 本机没有可沿用的消息应用凭据
- **THEN** 安装工具返回 APP_SECRET_REQUIRED，Agent 向成员索取后经标准输入重试

#### Scenario: 继续进行中的任务
- **WHEN** 迁移前有进行中的缺陷任务
- **THEN** 迁移后在原工作树和宿主仍可恢复该任务

### Requirement: 仓库迁移在主分支一次完成并提交推送
需要改动业务仓库的能力，其提示词 SHALL 把仓库迁移作为仓库级的一次性步骤：先获取并检查主分支；主分支已完成时 MUST NOT 在当前分支重做，Agent SHALL 运行 `git pull --rebase --autostash origin <主分支>` 把当前分支更新到主分支，还原收起内容时迁移相关路径的冲突以主分支版本为准；主分支未完成时，Agent SHALL 基于远端主分支创建临时工作树完成迁移，遵循仓库自身的提交约定只暂存迁移文件，提交并推送到主分支，推送被拒绝时重新获取后重做而不强制推送。Agent MUST NOT 直接运行 `git rebase`，MUST NOT 改动用户当前工作树中与迁移无关的文件。更新改写了已推送分支的历史时，Agent SHALL 在汇总中提醒成员。记录 SHALL 写明主分支名和迁移提交的完整哈希。

#### Scenario: 首个成员接入
- **WHEN** WTC 主分支尚未迁移，成员在任意分支执行升级提示词
- **THEN** Agent 在临时工作树中完成迁移，提交并推送到 classic_vegas，记录中写明提交哈希，成员当前工作树中的其他改动不受影响

#### Scenario: 后续成员接入
- **WHEN** 主分支已完成迁移，另一成员在旧分支执行升级提示词
- **THEN** Agent 不重做迁移，运行 `git pull --rebase --autostash origin classic_vegas`，无关的未提交改动自动保留；完成后该能力显示「已接入」

#### Scenario: 工作树里有相同的未提交迁移
- **WHEN** 拉取后还原收起内容时，迁移相关路径与主分支版本冲突
- **THEN** 这些路径以主分支版本为准，其他路径的真实冲突才停下

### Requirement: 同步开始时先获取远端
同步提示词 SHALL 在确定仓库后、判断各能力动作前，对有 origin 的仓库运行 `git fetch origin`，再对有 upstream 的当前分支运行 `git pull --rebase --autostash`，使本机代码和远端引用都是最新。提示词 MUST NOT 使用产生合并提交的拉取方式，MUST NOT 直接运行 `git rebase`（含 `--abort`、`--continue`、`--skip`），MUST NOT 因无关的未提交改动停下。遇到无法自动解决的真实冲突时，Agent MUST NOT 自行裁决语义冲突，SHALL 保持现场、列出冲突文件并告诉成员，把依赖最新代码的能力记为未达成；拉取停在冲突处的，由成员处理后自行继续。无 upstream、游离 HEAD 或获取失败时，Agent SHALL 跳过拉取并在汇总中注明，且 MUST NOT 执行需要推送的步骤。Agent MUST NOT 强制推送。

#### Scenario: 别人刚推送了迁移
- **WHEN** 主分支已有他人推送的仓库迁移而本机尚未获取，成员执行同步
- **THEN** Agent 先获取并拉取，随后识别主分支已迁移，不重复迁移

#### Scenario: 存在无关的未提交改动
- **WHEN** 工作树中有与接入无关的未提交改动，成员执行同步
- **THEN** 改动被自动收起并在拉取后还原，Agent 不因此停下

#### Scenario: 重放提交时冲突
- **WHEN** `git pull --rebase` 在重放本分支提交时遇到冲突
- **THEN** Agent 不运行任何 rebase 子命令，保持现场，列出冲突文件，依赖最新代码的能力记为未达成并说明原因

#### Scenario: 收起的改动与上游冲突
- **WHEN** 拉取成功，但还原收起内容时与上游冲突
- **THEN** Agent 列出冲突文件，说明改动保存在 stash 中，该能力记为未达成并说明原因

#### Scenario: 离线
- **WHEN** 获取远端失败
- **THEN** Agent 继续处理不依赖远端的能力，需要推送的迁移记为未达成并写明"无法获取远端"

### Requirement: 随包 Skill 不直接运行 git rebase
工作台随包发布的 Skill 和提示词 MUST NOT 直接运行 `git rebase`，更新分支 SHALL 一律通过 `git pull --rebase`。冲突无法自行处理时，Skill SHALL 明确停止并提示用户，列出冲突文件和当前状态。

#### Scenario: 同步恢复流程
- **WHEN** Agent 按随包 git-commit Skill 的同步恢复流程更新落后于 upstream 的分支
- **THEN** 使用 `git pull --rebase`，遇到无法处理的冲突时停止并提示用户

### Requirement: 随包能力自成整体
工作台随包分发的能力 MUST 自成整体：其 Skill 和提示词所需的脚本、规则和参考内容 SHALL 随能力一起发布，MUST NOT 依赖业务仓库中的同类 Skill、规则文档或项目脚本才能运行。项目已有的脚本只可作为"仓库定义了才使用"的可选分支，且 MUST 有不依赖项目的后备做法。能力以仓库迁移方式替换仓库内的早期版本时，SHALL 按"主分支一次完成"流程移除早期版本及对它的引用。

#### Scenario: 仓库没有任何提交类文件
- **WHEN** 成员在没有提交类 Skill、规则文档和脚本的 WTC 检出中使用「WTC 提交与推送」
- **THEN** Skill 使用随包的脚本和 references/commit-rules.md 完成提交，OpenSpec 提醒使用全局 OpenSpec CLI

#### Scenario: 仓库仍带早期 Skill
- **WHEN** WTC 主分支仍包含早期的 git-commit Skill
- **THEN** 该能力显示「未达成」，原因提示仓库迁移未完成；升级提示词在主分支一次完成移除并提交推送

### Requirement: 一键接入与升级提示词
工作台 SHALL 发布一份不绑定宿主的提示词，让任意一个 Agent 检测本机宿主并逐个完成接入或升级。提示词 SHALL 列出各宿主的检测方式，对存在的宿主依次处理（一次一个）：已有入口记录或入口区块的读取该宿主的升级提示词，否则读取接入提示词，并按其全部内容执行（含同步当前项目的能力和汇报）。不存在的宿主 MUST 跳过且不创建文件。提示词 MUST NOT 要求启动其他宿主的 Agent 或使用跳过权限确认的参数；只能在宿主自己会话里完成的步骤 SHALL 记为未达成并提示用户。

#### Scenario: 本机有多个宿主
- **WHEN** 成员把一键提示词交给 Codex，本机同时装有 Claude Code，没有 DeepSeek Harness
- **THEN** Agent 依次完成 Codex 和 Claude Code 的入口与适用能力，DeepSeek Harness 记为未安装，汇总给出宿主与能力的结果表

#### Scenario: 宿主拒绝被代写
- **WHEN** Agent 无法写入另一个宿主的配置
- **THEN** 该宿主相关能力记为未达成并说明原因，汇总提示用户在该宿主里复制它自己的升级提示词
