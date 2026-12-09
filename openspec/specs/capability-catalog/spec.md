# capability-catalog Specification

## Purpose

定义团队能力的声明结构、收录规则和能力索引的发布方式，使工作台能分发带版本、已完成宿主适配、相互不冲突的能力提示词。

## Requirements

### Requirement: 以版本化声明描述能力
每项能力 MUST 以一份声明登记：稳定 ID、名称、版本、用途与使用时机、约束强度（按需 / 常驻 / 强制）、作用范围（通用，或绑定一个或多个仓库标识）、目标状态、验证标准、接入 / 升级 / 解除提示词、预植入参数，以及支持的宿主及各自的接入方式。每条目标状态 MUST 至少对应一条验证标准。

#### Scenario: 收录一份完整的声明
- **WHEN** 维护者收录一项能力，声明的字段齐全，且每条目标状态都有对应的验证标准
- **THEN** 工作台接受该能力并在能力目录中展示其版本、约束强度、作用范围和支持的宿主

#### Scenario: 声明缺项或目标状态无法验证
- **WHEN** 声明缺少必需字段，或存在没有对应验证标准的目标状态
- **THEN** 工作台拒绝收录或发布该版本，并列出缺失的字段或目标状态

### Requirement: 收录时确定宿主接入方式
能力声明 MUST 为每个支持的宿主给出具体接入方式，包括落位位置以及是否使用 Hook。宿主不支持所需机制时，维护者 MUST 为该宿主提供专门的接入方式，或声明不支持该宿主。工作台 MUST NOT 向声明不支持的宿主分发该能力，也 MUST NOT 把宿主差异或降级判断交给 Agent。

#### Scenario: 某宿主不支持 Hook
- **WHEN** 一项强制型能力的某个支持宿主没有所需的 Hook 触发点
- **THEN** 声明须为该宿主提供专门的接入方式，否则须将该宿主标为不支持
- **AND** 该宿主的提示词只包含已确定的接入方式，不含运行时降级说明

#### Scenario: 能力声明不支持某宿主
- **WHEN** 成员查看一项不支持其宿主的能力
- **THEN** 工作台标明不支持，不为该宿主生成接入提示词

### Requirement: 收录时消除能力间冲突
工作台 MUST 在发布前检查已收录能力之间的冲突，包括同一落位区块重叠、同一 Hook 触发点上的规则相互矛盾，以及作用范围重叠且目标状态互斥。存在未解决冲突的版本 MUST NOT 发布。

#### Scenario: 两项能力的目标状态互斥
- **WHEN** 两项作用范围重叠的能力声明了互斥的目标状态
- **THEN** 工作台阻止发布，并指出冲突的能力、作用范围和目标状态条目

### Requirement: 预植入参数随能力版本管理
预植入参数 SHALL 在生成提示词时由工作台填入，例如团队基线版本、工作台主目录、仓库标识和手册路径。参数变化 MUST 产生新的能力版本。预植入参数和生成的提示词 MUST NOT 包含密钥、令牌或其他个人凭据。

#### Scenario: 只调整预植入参数
- **WHEN** 维护者只修改某能力的团队基线版本参数
- **THEN** 该能力获得新版本，已接入的宿主在工作台中显示为「待升级」

#### Scenario: 能力需要凭据
- **WHEN** 能力执行需要个人凭据
- **THEN** 提示词只说明向成员获取或从本机已有配置读取，不嵌入凭据值

### Requirement: 发布可渐进披露的能力索引
工作台 SHALL 在本机主目录发布一份能力索引。每项能力在索引中只占少量字段：ID、名称、用途与使用时机、约束强度、作用范围、当前版本和详情位置。完整的声明和提示词 MUST 按能力单独存放，供 Agent 按需读取。

#### Scenario: Agent 按索引查找能力
- **WHEN** Agent 读取能力索引
- **THEN** 无需读取各能力的完整内容，即可判断哪些能力适用于当前任务和当前仓库
- **AND** 可按索引给出的位置读取所需能力的完整声明和提示词

#### Scenario: 工作台发布新版本目录
- **WHEN** 新版工作台发布了变更的能力
- **THEN** 本机索引和对应能力包更新为新版本，未变更的能力保持原版本

### Requirement: 能力可附带原样发布的文件
能力声明 SHALL 可以列出随包原样发布的文件或目录（如完整的 Skill 目录）。工作台 MUST 按原样复制到该能力的版本目录，不做模板渲染，并 MUST 把这些文件的内容计入能力摘要。引用 MUST 位于能力目录之内。

#### Scenario: 发布带 Skill 目录的能力
- **WHEN** 一项能力声明了随包发布的 Skill 目录
- **THEN** 工作台主目录中该能力的版本目录包含与源码一致的 Skill 文件，提示词可以引用它们的位置

#### Scenario: 原样文件被修改
- **WHEN** 维护者修改了随包发布的文件但未升版本
- **THEN** 能力摘要随之变化，用旧摘要生成的提示词在版本核对时停止

### Requirement: 能力索引给出本机记录文件名
能力索引中的每项能力 SHALL 给出本机记录的文件名：通用能力给出一个文件名，绑定仓库的能力按仓库标识分别给出。Agent MUST 能据此直接定位记录，无需自行计算。

#### Scenario: 查找绑定仓库能力的记录
- **WHEN** Agent 需要判断某项绑定 WorldTourCasino 的能力在本宿主是否已接入
- **THEN** 它从索引中取得该仓库对应的记录文件名，到本宿主的记录目录中读取

### Requirement: 接入方式支持 MCP 服务登记
能力声明的宿主接入方式 SHALL 支持 `mcp-server` 类型，表示由 Agent 在该宿主的用户级 MCP 配置中登记服务。宿主资料 MUST 给出每个宿主的 MCP 配置位置。

#### Scenario: 收录一项 MCP 能力
- **WHEN** 维护者为三个宿主都声明 `mcp-server` 接入方式
- **THEN** 收录校验通过，提示词可引用各宿主的 MCP 配置位置

### Requirement: 只读探测可引用宿主资料、读取更多 CLI 版本并检查 MCP 登记
只读探测的路径 SHALL 可以引用当前宿主的资料（如用户级 Skills 目录、`mcpConfig`），工作台按被判定的宿主渲染。版本探测 SHALL 支持 `lark-cli` 与 `gws`；版本探测的期望值 MAY 写为"任意版本"，此时只要求命令可运行并输出版本号。只读探测 SHALL 支持 `mcp-server` 类型，用于只读检查宿主用户级 MCP 配置（`~/.codex/config.toml`、`~/.claude.json`、`~/.dsh/profiles/desktop/cordis.patch.yml`）中是否存在目标服务名及可选地址，并 MAY 通过 `fromEnvironments` 校验启用环境清单中的 MCP；探测 MUST NOT 读取或输出任何请求头与令牌。

#### Scenario: 按宿主检查 Skill 是否就位
- **WHEN** 一项能力声明探测 `{{host.skillsDir}}/lark-doc/SKILL.md`
- **THEN** 工作台对 Claude Code 检查 `~/.claude/skills/lark-doc/SKILL.md`，对 Codex 检查 `~/.agents/skills/lark-doc/SKILL.md`

#### Scenario: 只要求 CLI 可用
- **WHEN** 版本探测的期望值为任意版本，且命令能输出版本号
- **THEN** 探测通过

### Requirement: 声明可从应用源码打包文件
能力声明 SHALL 可以列出从应用源码（`main/` 或 `capabilities/` 下）打包的文件或目录及其在资源目录中的位置。工作台 MUST 原样发布并计入能力摘要；标为可选且不存在的项 SHALL 跳过，其余不存在的项 MUST 阻止发布。

#### Scenario: 发布带运行时的能力
- **WHEN** 能力声明打包运行时文件和 Skill 目录
- **THEN** 主目录中该能力版本的资源目录包含与源码一致的文件

#### Scenario: 可选项不存在
- **WHEN** 开发环境中缺少打包时才生成的收件人映射
- **THEN** 发布照常完成，资源目录中没有该文件

### Requirement: 能力参数是对仓库公开的约定
能力声明中标为公开的参数 SHALL 视为对业务仓库的稳定约定，仓库脚本可以从本机能力目录读取。工作台 MUST 用测试保证这些参数存在且格式有效；改名或删除公开参数时 MUST 升级能力的主版本。OpenSpec 规范驱动开发的公开参数为 baselineVersion、nodeRange 和 skills。

#### Scenario: WTC 治理脚本读取基线
- **WHEN** WTC 的 `check:openspec` 从本机能力目录读取 OpenSpec 基线
- **THEN** 读取到的 CLI 版本、Node.js 要求和 Skills 清单与工作台发布的能力一致

### Requirement: 能力可随包发布结构化环境清单
能力声明 MAY 通过 `environments` 指向 assets 目录内的 JSON 清单。核心收录校验 SHALL 验证清单的通用结构（schema 为 1 的非空 environments 数组、唯一的小写 kebab-case id、名称、是否启用、可选 defaults 为对象、MUST NOT 包含凭据字段，且至少有一个启用的环境），特定能力所需的业务字段（如 WTC 建号的 `product`、管理 MCP 登记名、`page` 与 `defaults` 数值约束）SHALL 由该能力目录内的专属校验模块（如 `validate-environments.js`）校验。清单 SHALL 随能力一起发布，参与内容摘要，并以表格形式写入该能力的接入和升级提示词。新增或调整环境 SHALL 通过发布新版本完成。

#### Scenario: 新增尚未启用的环境
- **WHEN** 清单新增一个 enabled 为 false 的环境并发布
- **THEN** 提示词表格列出该环境，状态为未启用，目标状态的 MCP 检查不要求它

#### Scenario: 清单格式错误
- **WHEN** 清单含重复 id、缺少字段或疑似凭据
- **THEN** 收录失败并指出具体环境和字段，主目录保持上一份内容

### Requirement: 建号 Skill 不写死环境
WTC Agent 建号 Skill SHALL 从同目录的环境清单读取环境：用户指明环境时用该环境，未指明且只有一个启用环境时默认使用，有多个启用环境而未指明时询问用户；用户指明的环境不在清单或未启用时 MUST 告知可用环境而不是自行拼接地址或 MCP 名。环境专属内容 MUST 只出现在环境清单和产品文档中。

#### Scenario: 指明的环境不在清单
- **WHEN** 用户要求在清单里没有的环境建号
- **THEN** Agent 列出当前可用环境，不使用猜测的页面地址或 MCP
