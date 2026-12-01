# Tasks

## 1. 清理旧提案

- [x] 1.1 收窄 `add-agent-workbench`：删除 `specs/agent-capability-management`、`specs/agent-host-integration` 和 `acceptance/`，从 `specs/desktop-workbench` 删去能力与宿主相关的要求和场景，重写 proposal、design、tasks，只保留桌面外壳、归档预检和整包更新；用 `openspec validate add-agent-workbench --strict` 验证通过。
- [x] 1.2 删除 `openspec/changes/add-deepseek-harness-host`；用 `openspec list` 确认仅剩 `add-agent-workbench` 和本变更，并用 `openspec validate redesign-capability-distribution --strict` 验证通过。

## 2. 能力声明与收录校验

- [x] 2.1 定义 `capability.json` 声明格式和 `src/capabilities/hosts.json` 宿主资料（三个宿主的全局上下文文档路径和可用 Hook 触发点），在 `catalog.json` 中为每个条目标注 `delivery`，现有能力全部标为 `legacy`；用单元测试验证读取结果。
- [x] 2.2 实现收录校验：必填字段、目标状态与验证标准对应、支持宿主的接入方式齐全、预植入参数不含凭据，以及冲突检查（区块重叠、同一 Hook 触发点上规则矛盾、作用范围重叠且目标状态互斥）；单元测试覆盖每类失败，并接入 `npm test`，使不合格的声明导致测试失败。

## 3. 发布到工作台主目录

- [x] 3.1 实现把 prompt 能力发布到 `~/.agent-workbench/`：生成索引、按版本存放能力包、渲染提示词（填入参数并追加汇报约定）、发布 `schema/record-v1.json`；以临时目录加原子改名写入，不重写同版本目录。用临时 HOME 的单元测试验证目录结构、原子性和未变更能力保持原样。
- [x] 3.2 在应用启动和整包更新后触发发布，失败时保留上一份主目录并记录原因；用启动测试验证首次发布、重复启动和发布失败三种情况。

## 4. 本机接入能力

- [x] 4.1 新增内置 prompt 能力 `workbench-access`，为 Codex、Claude Code、DeepSeek Harness 各提供接入、升级和解除提示词。入口区块包含索引位置、三类约束强度的规则、优先级声明和汇报约定，并使用统一的 `agent-workbench:<id>:begin v=<version>` 标记；用渲染快照测试核对三个宿主的提示词和区块内容。
- [x] 4.2 在 `docs/` 编写《能力编写规范》：声明字段、提示词模板、目标状态与验证标准的写法、标记约定、Hook 只做注入或拦截的限制；以 `workbench-access` 为示例，确认它满足规范中的每一项。

## 5. 记录、只读校验与状态判定

- [x] 5.1 实现记录读取与格式校验（record-v1），不合格的记录给出具体问题；单元测试覆盖缺字段、缺验证证据、含凭据字段和格式版本不符。
- [x] 5.2 实现 `block`、`file-exists`、`command-version` 三种只读探测，路径只能来自声明和宿主资料，命令无 shell、带超时；测试验证越界路径被拒绝、命令超时，以及探测前后文件不变。
- [x] 5.3 实现状态判定纯函数（未接入 / 已达成 / 待升级 / 未达成 / 异常）和主进程 IPC，渲染层只能按能力 ID 和宿主查询；用表驱动测试覆盖设计中的状态表，用 IPC 测试验证伪造路径被拒绝。

## 6. 「Agent 配置」页面

- [x] 6.1 将「能力绑定」改为「Agent 配置」：顶部展示本机接入状态，列表展示能力 × 宿主的状态矩阵，旧接入方式的能力附标识并沿用现有详情；用页面 E2E 测试验证状态展示、旧接入方式标识，以及写入记录后回到页面时状态更新。
- [x] 6.2 实现 prompt 能力详情（目标状态、验证标准、各宿主状态与异常原因）和复制提示词操作；E2E 测试验证剪贴板内容与主目录中的提示词一致，且页面不出现检查、安装、迁移按钮；更新视觉基线。
- [x] 6.3 监听本机记录目录，Agent 写入记录后推送给已打开的页面自动刷新，窗口重新获得焦点时也刷新；用服务单元测试验证写入后收到通知，用页面 E2E 验证不切换页面即可看到新状态。
- [x] 6.4 每份提示词开头加入版本核对（来源工作台版本、能力版本、内容摘要，与执行机器的能力索引比对，不一致即停止），给 Agent 看的路径统一为 `~` 写法；用发布测试和提示词快照验证。

## 7. 试点：使用 OpenSpec 进行规范驱动开发

- [x] 7.1 将该能力改写为 prompt 能力：编写目标状态 T1–T4、验证标准与探测、接入 / 升级 / 解除提示词（升级时替换旧 `agent-workbench:rule:...` 标记，迁移手册，清理旧 `agent-workbench/<hash>/` 目录）；按"工作台为最高来源、项目特殊要求收录为项目能力"重写规范区块，手册移入能力包；通过收录校验和渲染快照测试。
- [x] 7.2 删除 `openspec-dependencies` 及 `openspec-baseline` 中的检查、安装和迁移逻辑，以及对应的 IPC、preload 和界面；保留归档预检读取基线版本的接口；用 `npm test` 中的归档和预检回归，以及 `npm run check` 验证。
- [x] 7.3 启动时清除旧安装台账中该能力的条目，工作台不再按旧通道显示它；用迁移测试验证旧数据被清除、其他能力的台账保持不变。

## 8. 集成验证

- [x] 8.1 在 Codex、Claude Code、DeepSeek Harness 中分别执行本机接入提示词，确认全局上下文文档中有入口区块、主目录中有接入记录，并且「Agent 配置」显示已接入；将宿主版本和结果记入本变更的 `acceptance/`。
- [x] 8.2 在 WorldTourCasino 已有旧接入的机器上，用试点的升级提示词完成三个宿主的迁移，确认状态从「待升级」变为「已达成」；手动删除一个区块后确认显示「异常」；结果记入 `acceptance/`。
- [x] 8.3 运行 `npm test`、`npm run check` 和 Apple Silicon 打包（`npm run package:mac:arm64`），确认全部通过，且打包产物包含声明、宿主资料和记录格式文件。

  - 验收记录见 [acceptance/integration.json](acceptance/integration.json)。

## Workflow follow-up

- 先归档 `add-agent-workbench`（剩余的签名、公证、正式地址发布完成后），再归档本变更。
- 后续按能力逐项提案，把飞书缺陷、CV 测试一服 MCP、飞书文档、Google Drive、git-commit 和其余基础规范迁移到 prompt 模式，最后删除旧通道代码。
- 团队共享与汇总另行提案。