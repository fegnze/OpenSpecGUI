# 团队 OPSX 使用手册

## 哪些任务必须走 OPSX

逐项核对下列四类条件。任一项命中时，先沿用适用的活跃 Change，或用官方流程创建 Change，再实施。说明何时使用 OPSX 时，保留四类条件各自的触发作用。

| 情况 | 常见例子 |
| --- | --- |
| 新增能力，或有意改变已有行为及验收标准 | 新的授权流程、调整用户可用范围、改动审批或状态流转 |
| 改变其他人或系统依赖的正式契约 | API、数据格式、共享组件约定、项目规范、构建或发布流程 |
| 需要管理跨模块迁移或交付风险 | 数据迁移、兼容性切换、分阶段发布，以及需要明确回滚条件的变更 |
| 工作已经属于活跃 Change，或项目明确要求使用 OPSX | 完成某个 Change 的任务和验收，维护团队的 OpenSpec 治理规则 |

用户可见行为保持原样的跨模块数据迁移，仍按 OPSX 管理切换与回滚。已纳入活跃 Change 的局部补测，随原 Change 推进。用项目正式规范及可验证的实现或测试确认既有行为。证据不足时先调查。修复已明确有编辑权限的用户无法保存，可以按既有契约直改。扩大哪些角色能编辑，则须走 OPSX。

## 哪些任务可以直接修改（vibe coding）

目标明确、影响局部、可直接验证，并且保持既有行为和契约时，可以直接修改。例如修正错别字、调整纯展示对齐、局部整理实现、补测，或把明确背离已有规范的局部缺陷恢复到规范要求。

只读调查、方案讨论和本机临时原型也可直接进行。原型进入正式实现时重新判断。直接修改仍执行项目要求的测试和交付门禁。若实施中发现任务边界变化或影响扩大到共享模块，重新核对上表。命中任一必走条件时，先转入对应 Change，再继续相关写入。已完成的调查和验证可以带入 Change。

## 团队如何统一版本

1. Agent Workbench 维护团队基线，当前为 OpenSpec `{{baselineVersion}}`，npm 安装需要 Node.js `{{nodeRange}}`。CLI 和官方 Skills 安装在本机全局：Skills 位于 `~/.agents/skills/`，Claude Code 通过 `~/.claude/skills/` 中的链接读取同一套文件。
2. 项目不在依赖清单中锁定 OpenSpec，也不提交官方生成的 Skills 或 commands。项目自写的治理脚本、测试和规范保留，其中对旧接入的引用需要同步修改。
3. 对齐由 Agent 完成：成员在 Agent Workbench 的「Agent 配置」中复制本能力的接入或升级提示词，交给对应宿主的 Agent。Agent 按目标状态对齐 CLI、全局 Skills、项目依赖和规范区块，逐条验证后写入记录。
4. Agent Workbench 根据记录和只读校验显示本能力在各宿主上的状态。基线升级后显示「待升级」，成员复制升级提示词交给 Agent。
5. 升级基线由工作台维护者统一发起：核对官方发行说明，更新本能力的预植入参数和本手册，发布新版本。

## 按官方 OPSX 流转

1. **定位**。查看命中的正式规范与活跃 Change。目标、范围或验收仍在探索时，使用该版本提供的官方探索入口。
2. **提案**。用项目已启用的官方入口建立 Change，按项目 schema 和 CLI 工件指引完成适用的 proposal、design、delta specs 与 tasks。以 CLI 返回的依赖和状态为准。
3. **实施和验证**。通过官方 apply 入口处理任务。行为、范围或验收发生变更时，用该版本支持的官方方式修订相关工件。核对实现与规范，按完成情况勾选任务，再完成项目要求的验收和 CLI 严格校验。
4. **同步和归档**。按官方归档入口和项目门禁处理。delta specs 的同步时机由项目和团队基线版本确定。项目明确要求归档前同步时，先完成并验证同步结果。

在 CLI 中可通过 `openspec list`、`openspec status --change <id>` 和 `openspec instructions <artifact> --change <id>` 核对实际工件与流程。2.x 不再提供 `/opsx:*` 命令：Claude Code 和 DeepSeek Harness 使用 `/openspec` 路由或独立 Skill（如 `/openspec-propose`、`/openspec-apply-change`、`/openspec-archive-change`），Codex 使用 `$openspec` 或 `$openspec-*`。 [官方 OPSX 文档](https://openspec.dev/docs)

## WorldTourCasino 试点

WorldTourCasino 原先自行锁定 OpenSpec `1.8.0`，并提交了 Claude Code `/opsx:*` 命令、官方 Skills 和治理脚本。迁移后，项目删除这些内容，`npm run check:openspec` 保留中文检查和 `openspec validate --all --strict`。工作流之外的项目门禁，包括归档前同步，以该仓库的 `openspec/specs/openspec-governance/spec.md` 为准，后续收录为绑定该项目的能力。 [官方 2.x 迁移文档](https://openspec.dev/docs/upgrade-to-2) · [2.2.0 发行说明](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.2.0)

## 维护手册

维护 OPSX 触发条件、例子和适用版本说明时，修改本手册。版本以本能力的预植入参数为准，工件和命令以相应官方版本为准。修改后发布本能力的新版本，各宿主经升级提示词更新。
