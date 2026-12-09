# 能力编写规范

Agent Workbench 只分发**带版本的能力提示词**，执行交给使用方的 Agent。本文说明如何编写一项提示词模式（`delivery: "prompt"`）的能力。收录校验见 `src/core/capability-declaration.js`，`npm test` 会对随包的全部能力执行校验。

## 1. 目录与登记

```
src/capabilities/<kind>/<id>/
  capability.json            声明
  block.md                   常驻型能力写入全局上下文文档的区块模板
  prompts/access.md          接入提示词模板
  prompts/upgrade.md         升级提示词模板
  prompts/remove.md          解除提示词模板
  docs/*.md                  手册等正文（可选）
```

在 `src/capabilities/catalog.json` 中登记：`id`、`kind`、`version`、`source`（指向 capability.json）和 `delivery: "prompt"`。登记的 id 和版本必须与声明一致。

## 2. 声明字段

| 字段 | 要求 |
|---|---|
| `id` | 小写字母开头，只含小写字母、数字和连字符 |
| `name` / `summary` / `whenToUse` | 必填。`summary` 和 `whenToUse` 会进入能力索引，供 Agent 判断是否适用 |
| `version` | `x.y.z`。内容、参数或提示词任何变化都要升版本 |
| `kind` | `skill` / `mcp` / `tool` / `rule` |
| `strength` | 约束强度：`on-demand`（按需）/ `resident`（常驻）/ `enforced`（强制） |
| `scope` | `{"type":"generic"}`，或 `{"type":"repository","repositories":[...]}`（仓库标识可写任意 Git 地址形式） |
| `params` | 预植入参数，生成提示词时填入。**不得包含凭据**，键名中出现 token、secret、password、credential、apiKey 等会被拒绝 |
| `targetStates` | 目标状态列表：`id`、`description`；可选 `key` / `value`，用于检查与其他能力的互斥 |
| `verification` | 验证标准：`id`、`target`（对应的目标状态）、`description`；可选 `probe`（只读探测）和 `hosts`（只适用于部分宿主） |
| `prompts` | `access` / `upgrade` / `remove` 三份模板 |
| `hosts` | 每个支持的宿主给出接入方式，见第 4 节 |
| `unsupportedHosts` | 不支持的宿主。所有宿主必须二选一：要么有接入方式，要么列在这里 |
| `block` / `blockId` | 写入全局上下文文档时必填 `block`；`blockId` 默认等于 `id` |
| `docs` | 随能力发布的正文 |
| `legacyBlockPrefix` | 可选。旧接入方式的区块标记前缀，工作台据此把已有旧接入显示为「待升级」 |

## 3. 目标状态与验证标准

- 目标状态写**最终要达到并且能验证的状态**，不写操作步骤，例如"本机全局 OpenSpec CLI 为 2.2.0"。
- 每条目标状态至少对应一条验证标准；验证标准写清楚"看到什么算通过"。
- 能让工作台复核的，加只读探测：
  - `{"type":"block"}`：宿主全局上下文文档中存在本能力的区块，且版本与记录一致；
  - `{"type":"file-exists","path":"~/..."}`：文件存在，路径必须在用户主目录内；
  - `{"type":"command-version","command":"openspec","expect":"{{baselineVersion}}"}`：读取版本号，命令只能是 openspec、node、npm、git、lark-cli、gws；
  - `{"type":"mcp-server","serverName":"...","url":"..."}`（或 `"fromEnvironments": true`）：只读检查宿主用户级 MCP 配置（`codex` 查 `~/.codex/config.toml`、`claude` 查 `~/.claude.json`、`dsh` 查 `~/.dsh/profiles/desktop/cordis.patch.yml`）中是否已登记目标服务名及可选地址，不读取或输出请求头与令牌。
- 探测只读，工作台不会因为探测结果去安装或修复。

## 4. 宿主接入方式

宿主资料在 `src/capabilities/hosts.json`，包括全局上下文文档路径、配置目录和可用的 Hook 触发点。宿主差异在收录时解决，Agent 拿到的提示词里不应出现"如果宿主不支持就……"之类的降级说明。

| 约束强度 | 接入方式 | 要求 |
|---|---|---|
| 按需 | `skill-dir`、`mcp-server` 或仅通过索引发现 | 不得写入全局上下文文档 |
| 常驻 | `context-block` | 区块不超过 30 行，只放规则摘要、适用条件和详情链接；正文放 `docs/` |
| 强制（预留，当前目录尚无启用条目） | `hook`（`event`、可选 `matcher`、`action`） | `action` 只能是 `inject`（注入提示文本）或 `deny`（简单拦截），不得在 Hook 里做安装、修复或业务逻辑 |

宿主没有所需的 Hook 时，为该宿主提供专门的接入方式，或者把它列入 `unsupportedHosts`。

## 5. 区块标记

所有受管区块使用统一标记，替换和删除只按标记进行：

```
<!-- agent-workbench:<blockId>:begin v=<version> -->
...
<!-- agent-workbench:<blockId>:end -->
```

提示词中可直接使用 `{{blockContent}}`（含标记的完整区块）、`{{blockBegin}}`（不含版本的起始标记）和 `{{blockEnd}}`。

## 6. 提示词模板

可用参数：`params` 中的全部字段，以及 `workbenchHome`、`catalogIndex`、`recordSchema`、`docsDir`、`repositories`、`legacyBlockPrefix`、`capability.{id,name,version,digest,dir}`、`host.{id,name,contextFile,configDir,hooks}` 和区块相关参数。引用未定义的参数会导致发布失败。

编写要点：

1. 开头说明要做什么、只允许改动哪些位置。
2. 列出目标状态，再给出步骤。已接入的项只验证，不重复执行。
3. 会改动业务仓库或安装全局软件的步骤，要求先列出改动、征得用户同意。
4. 列出验证项，要求把每项的实际结果写入记录。
5. 不需要自己写汇报格式：工作台发布时会在每份提示词末尾追加统一的"汇报"段，包括记录位置、格式文件和固定字段。

## 7. 发布与版本

工作台在每次启动时把提示词能力发布到 `~/.agent-workbench/`。同版本内容不变时不重写；声明不合格时整体拒绝发布，主目录保持上一份内容。修改能力后：

1. 升 `version`，同步 `catalog.json`；
2. 运行 `UPDATE_SNAPSHOTS=1 node --test test/prompt-capability-snapshots.test.js` 更新提示词快照，审阅差异；
3. 运行 `npm test`。

## 8. 示例：`workbench-access`

`src/capabilities/rules/workbench-access/` 是本机接入能力，对照本规范：

| 规范项 | workbench-access |
|---|---|
| 声明字段齐全，已在 catalog.json 登记 | 是，1.0.0，`delivery: "prompt"` |
| 约束强度与接入方式匹配 | 常驻型，三个宿主均为 `context-block` |
| 每条目标状态都有验证标准 | T1 ↔ V1 |
| 可复核的项带只读探测 | V1 使用 `block` 探测 |
| 区块不超过 30 行，只放摘要和链接 | 是，正文是索引位置和各约束强度的使用规则 |
| 预植入参数不含凭据 | `params` 为空 |
| 提示词说明改动范围，只验证已接入项 | 是，只修改宿主全局上下文文档中的入口区块 |
| 使用统一区块标记 | `agent-workbench:workbench-access:begin v=1.0.0` |
| 不含宿主降级说明 | 是 |

## 改动业务仓库的能力

需要改动业务仓库（移除依赖、生成文件或更新脚本）的能力，按"仓库级、一次性"处理：

- 以远端默认分支（主分支）为基线。提示词先 `git fetch` 并检查主分支；已完成时只引导把主分支合并进当前分支，不在当前分支重做。
- 主分支未完成时，在基于 `origin/<主分支>` 的临时工作树中完成迁移，遵循仓库自身的提交约定只暂存迁移文件，提交并推送到主分支；推送被拒绝时重新获取后重做，不强制推送。
- 记录写明主分支名和迁移提交的完整哈希。
- 用 `repo-baseline` 探测让工作台只读检查：`absent` 列出应移除的仓库相对路径（最后一级可用 `*`），`packageForbid` 列出不得出现在 package.json 依赖中的包名。工作台比对主分支、当前分支和工作树，分别给出"尚未提交到主分支""当前分支需合并主分支""只在当前分支""工作树重新出现"等原因。

## 公开参数

业务仓库的脚本可以从本机能力目录读取能力参数（如 WTC 的 OpenSpec 治理脚本读取 `baselineVersion`、`nodeRange`、`skills`）。这些参数视为公开约定：在 `test/capability-declaration.test.js` 中用测试锁定格式，改名或删除时升级能力的主版本。
