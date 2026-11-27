# 绑定与适配

首次接入、启动 Target、字段歧义或通道缺失时阅读。由 `workbench_feishu_defect_prepare` 在宿主内完成启动向导。

## 共享配置与个人身份

在工作台为当前项目与宿主绑定内置飞书缺陷。打开「项目设置 → 项目配置」，粘贴飞书项目空间链接，查询并保存对应的缺陷工作项类型。项目标识、默认字段及工作树范围由工作台确定。

在「账号与授权」安装 Meegle CLI 并完成官方个人授权。消息应用使用飞书，在同一页面保存 App ID、App Secret 和收件人映射。工作台按当前 Git 工作树和宿主管理这些设置。项目数据取自个人 Meegle 账号，通知发自该项目配置的飞书应用。

工作台在首次接入和更新时核验运行依赖、工作树与项目绑定、Meegle 账号、飞书消息应用鉴权、当前账号的收件人映射，以及修复交付的固定配置。缺项时工作台阻止接入或更新，并在对应配置位置说明。接入后授权过期或依赖不可用时，向导返回 `status: "blocked"` 和具体原因，保留准备编号或运行编号。安装和授权诊断可单独调用 `doctor`。更新收件人映射后，通过工作台更新宿主接入。

## 启动前向导

用 `workbench_feishu_defect_prepare` 启动向导。三个宿主按同一顺序逐项询问：恢复任务（仅有候选时）、处理模式、工作分支、缺陷来源、QA 通知群、发布管道（仅直接修复）。首次调用可传用户已明确给出的来源、工作分支等字段，尚无选择时传入 `{}`。例如可传以下结构。

```json
{
  "choices": {
    "repository": {"branch": "当前已选分支"},
    "qa": {"chat_id": "EXAMPLE_CHAT_ID"},
    "sources": [{"link": "https://project.feishu.cn/EXAMPLE_SPACE/issueView/EXAMPLE_VIEW_ID"}],
    "release": {"pipeline": "已选发布管道"}
  }
}
```

### 恢复任务

向导第一步查找当前工作树、飞书账号和宿主内仍可恢复的运行，包括处理中、已暂停和等待关联 Goal 的运行，最多列出三条。没有候选时直接询问处理模式。选择恢复时，工具再次核对该运行的状态、账号、工作树和安装归属，返回以下回执，不创建新运行。

```json
{"status": "recovered", "preparation_id": "本次准备编号", "run_id": "原运行编号", "mode": "triage", "run_status": "paused", "branch": "原分支", "next": "resume", "goal_objective": "原运行的 Goal 文本"}
```

`next: "host-link"` 时按回执的 `goal_objective` 关联原 Goal，再执行 `resume`。`next: "resume"` 时直接执行 `resume`，原 Goal 缺失或不符时按其回执处理。`goal_objective` 仅在使用原生 Goal 的宿主返回。所选运行在核对时已结束，向导说明原因并重新列出候选。

### 沿用历史选项

用户明确要求沿用历史记录时，`choices` 子命令返回当前飞书身份在本项目最多三组已结束的运行配置，包含仓库与分支、缺陷来源、QA 群及发布管道。用 `choices.reuse_run_id` 指向用户明确选定的 `run_id`，再用 `repository`、`sources`、`qa` 或 `release` 传入用户明确修改的选项。候选若附 `source_count`，则 `sources` 是预览。沿用原来源时省略 `sources`。比如沿用原仓库和视图，同时另选 QA 群。

```json
{"choices": {"reuse_run_id": "所选历史运行 ID", "qa": {"chat_id": "EXAMPLE_NEW_CHAT_ID"}}}
```

向导一次只处理一个问题，优先使用当前会话支持的原生提问。选定模式后，向导保存答复并按缺项继续。同一轮中断后沿用准备编号和已答选项。分支不匹配时按工程约定切换后重新检查。预检就绪后才可创建本轮 Target。

用户明确要新开一轮时，发送 `new_preparation: true`，也可同时传入本轮已经确认的 `choices`。工具创建新准备记录，跳过恢复步骤，从模式选择开始。

```json
{"new_preparation": true, "choices": {"repository": {"branch": "当前已选分支"}}}
```

新任务可按提示沿用曾经填写过的值。在 Codex 中，用户明确要求忽略历史选项时，随 `new_preparation: true` 发送 `skip_prior_choices: true`，本轮只使用新确认的值。

缺陷来源使用当前飞书项目空间的缺陷详情链接或视图链接，支持多条链接。通知群使用飞书群链接或群 ID。

所选群无法读取、不是群聊，或缺少项目应用机器人时，向导说明具体原因并沿用原准备编号重新询问通知群。处理后可沿用原群重新检查，也可改用另一个群。

内置群链接解析接受 `https://applink.feishu.cn/client/chat/open?chatId=oc_...`，兼容同路径 `chat_id` 参数和 `applink.larksuite.com`；链接必须只包含一个明确群 ID。只有 opaque 邀请 token 的分享链接无法从中可靠取得 chat_id，此时引导获取 chat_id，不访问邀请链接或自动加入群。核对关联的群后再准备本轮任务。

准备就绪时返回 `ready: true`、`preparation_id`、选项回执和有效期。预检复核个人身份及项目元数据、仓库和分支、应用授权、通知群、机器人在群和当前账号的私聊映射。直接修复另查交接目录和项目已配置的交付命令。

### 恢复准备

Codex 通过 `ask_in_host: true` 请求当前问题，或向导的 MCP 表单未能取得答复时，工具可随 `status: "paused"` 返回 `preparation_id` 和 `next_question`。按[Codex 提问](hosts.md#codex-提问)收集当前一项。宿主返回中断但原因不明确时，保留原问题供用户继续。每个答复携带原问题的 `field`、`question_id` 和用户选定的 `value`。选择已有选项时使用该项的 `value`。继续以工具的最新回执为准。

```json
{"preparation_id": "本轮准备回执", "answer": {"field": "sources", "question_id": "当前问题编号", "value": ["用户提供的飞书链接"]}}
```

等待中断时保留原准备编号。用户要求继续后传入该编号。常规启动不再询问是否继续上次准备。宿主超时、关闭或拿不到编号时，可单独传入 `{"resume":true}`。早期版本留下的「重新检查」「交付」「发布环境」「发布核验」问题，续接时按当前流程重新计算。工具不可见时，在工作台能力详情更新当前宿主的接入，并打开宿主新会话。

Meegle CLI 明确拒绝项目字段或角色查询参数时，工具返回 `status: "blocked"`、`reason: "meegle_cli_arguments_rejected"`、失败的命令和准备编号。用这些信息定位实际接入的 CLI，修正后以原编号继续，之前确认的缺陷来源、工作分支和 QA 群可沿用。

「直接修复」使用本轮工作分支提交推送，使用本轮发布管道发布与核验，不要求项目预先配置交付命令。「仅排查」只需核对当前飞书账号的私聊映射和本轮 QA 群等任务准备条件。运行结果见 [仅排查](operations.md#仅排查)。

### 发布管道确认

发布管道是 `repair` Target 唯一的发布选择。管道定义已包含发布环境、参数、执行步骤与核验方式，向导只询问「本轮使用哪个发布管道？」，记录为 `release.pipeline`，下轮可选择沿用。不填凭据、带密钥的 URL 或命令。实际目标由所选管道的定义决定；项目另行配置了交付命令时以其为准。

- 发布日志的实际入口、参数和换行规则，以仓库脚本或流水线定义为准。写法及 WTC-Web 示例见 [发布日志规范](operations.md#发布日志规范)。
- 核验依据来自管道定义：读取实际发布标识及来源提交，确认目标已使用该次产物。单纯推送 Git、触发 CI、回显预期版本或模拟发布均不能代替真实发布核验。
- 历史运行沿用其记录中的 `release.destination`、`release.verification` 和检查点。

项目已配置的交付命令格式无效、程序不可用或交接目录越界时，通过 `status: "blocked"` 和 `reason: "repair_delivery_unavailable"` 返回。工具保留修复模式、准备编号和已答选项。简要转述回执的 `message`，修正后用原编号继续本轮直接修复。

`prepare` 只静态核验项目已配置命令的 argv 和首个程序的可执行性，未证明发布凭据、部署连通性或实际发布成功；不能把 `ready:true` 当作已验证可上线。

用户选择 `triage` 时，启动摘要记录“本轮仅排查与补证”。后续要修复交付时重新选择并准备 `repair` Target。

Claude Code 和 DeepSeek Harness 的启动工具在预检就绪后直接启动。Codex 通过 `start --input FILE` 传入 `{"preparation_id":"本轮准备回执","confirmed":true}` 直接启动。`confirmed` 表示预检已收齐所需选择。回执绑定本机项目配置和当前账号，就绪回执有效期 10 分钟。启动复查发现缺失项时，用原编号继续向导。同一已启动的回执复用原运行，恢复既有运行时用 `resume` 沿用原选择和检查点。

## 字段与来源

`fields.owners` 表示**当前状态负责人**。依据当前空间与工作项类型元数据确认后，设置 `owners_semantics: "current_state_operator"`；不能拿“实际负责人”、报告人或同名人员替代。负责人数组包含本人即可进入后续筛选；明确空数组才是未分配，缺失或不可读属于未知。

`fields.state` 和 `fields.priority` 绑定真实字段键及可识别值。示例状态键为 `work_item_status`；CLI 返回的 `work_item_attribute.work_item_name` 会在没有 `name` 时归一化为 `name`，供示例标题使用。仍需核对当前类型元数据。默认优先安排 Blocker 且处于 OPEN/REOPEN 的可执行条目；不同项目使用内部枚举或多语言显示值时，先核对元数据，不根据标签猜转换关系。需要 QA 补证时，依据该缺陷实际状态及允许流转查询 `EVIDENCE_LACK`，不能仅因视图筛选不包含该状态就断言它不存在。

视图来源读取真实成员及完整分页，不能推测筛选条件后用近似查询代替。多个来源按项目、类型和缺陷 ID 去重。`prepare --input FILE` 的 `sources` 保存本次选择。

```json
{
  "sources": [
    {"kind": "issue", "id": "EXAMPLE_ISSUE_ID"},
    {"kind": "view", "id": "EXAMPLE_VIEW_ID"}
  ]
}
```

## 工程关联

工作台以当前 Git 工作树和宿主选择项目绑定。准备阶段核对实际仓库、检出分支和项目已配置的交付命令。运行和交接文档使用本轮已确认的检出分支。需要换工作树时，从工作台已绑定的目标工作树重新发起相应任务。

同一工程和发布通道交付串行。并发调查使用工程允许的独立 worktree 或明确写范围，不能把多条修复落进同一待发布变更。

## 交付阶段

五个阶段依次为 validate → commit → push → publish → verify，均无需用户回答额外问题。项目未配置某阶段命令时按下表执行。

| 阶段 | 执行 | 工具核对 |
|---|---|---|
| validate | Agent 按工程规则运行检查，提交 `checks:[{command,result:"passed",evidence?}]` | 审查路径、基线与内容未被检查改动 |
| commit | 提供符合工程约定的 `message`，工具精确暂存审查路径并提交 | 恰好一个基于基线的新提交，路径与内容一致 |
| push | 工具推送到本轮工作分支 | 远端分支指向本次提交 |
| publish | Agent 触发本轮发布管道，提交 `publication:{id,source_commit}` 与 `evidence` | 来源提交等于本次提交 |
| verify | Agent 核对该次构建成功且目标使用本次产物，提交 `verified:true`、同一 `publication` 与 `evidence` | 发布标识和来源提交一致 |

commit 或 push 结果未知时，`deliver --phase reconcile` 回读仓库与远端。publish、verify 的证据不符时该阶段记为失败，可修正后重试。

### 项目自配的交付命令

项目需要专属工具时，可另行配置以下命令，已配置的阶段优先使用。

`delivery` 为 `validate`、`commit`、`push`、`publish`、`verify` 各阶段配置 `{argv: [...]}`。命令数组来自工作台管理的可信工程适配，以 `shell: false` 执行。

阶段上下文通过 stdin JSON 传递，包含运行、缺陷、工程与已知交付事实。新 repair 运行传入已确认的 `release: {pipeline}`，适配器依据该管道的定义选择发布目标、参数与核验方式。旧运行另有 `destination` 和 `verification` 时一并传入；未记录时不传该字段。适配命令应校验目标，不依赖 shell 字符串替换或拼接缺陷正文。缺少阶段命令时保留诊断和待办，不能以空命令当成功。

`validate` 可通过退出状态及日志核验；`commit/push` 另核对真实 Git 状态。`publish` 必须返回本次发布及准确来源提交：

```json
{
  "publication": {
    "id": "本次实际版本或部署标识",
    "source_commit": "本次实际来源提交"
  }
}
```

`verify` 返回同一 `publication`，并包含 `"verified": true`。证据必须来自真实发布或部署核对，不能只把预期 ID 原样回显当验收。

可选 `delivery.reconcile.<阶段>` 配置只读核对 hook；执行时接收原事务上下文。回执为 `status: "confirmed"` 并附该阶段必要证据，或已证实未发生时返回 `status: "not_applied"`。无法判断保持 unknown，不能通过删除记录再次派发。

工程规定专属 devkit、提案或发布工具时，hook 连接这些入口及其恢复接口。默认提交阶段先精确暂存已审查路径；若专属 devkit 必须自行管理暂存，设置 `delivery.commit.stage: "hook"`，由该可信命令处理传入的 `changed_paths`，工具仍核对实际提交。配置表达目的地和能力，不自行授予首次公开或额外发布权限；Target 启动所需的个人认证按启动前向导完成。

## 飞书消息与文档

内置 `feishu-app` 提供方的凭据按[共享配置与个人身份](#共享配置与个人身份)配置。准备阶段核对 APP token、群信息读取及机器人在群；摘要、诊断及 worker 材料不回显 secret/token。检查不发送探测消息，因此 `checks.message_send: "not_probed"` 不表示已验证真实发送或送达；运行中的实际消息仍以各自回执为准。

- 本轮 `qa` 选择会解析为 `receive_id_type: "chat_id"` 和已核验群 ID；群名可用于最终确认，不能用同名群猜目标。
- `actors` 以飞书项目稳定用户键映射已确认的 IM 收件人及 ID 类型，同时可用于创建者 @。项目 `user_key` 不等于 IM `open_id` 或 `user_id`；@ 使用已核验的 `open_id` 或 `user_id`，不能直接使用项目键。
- 仅排查结果卡片和直接修复的交接卡片均私聊当前授权飞书账号。没有收件人映射时在启动前引导补齐；不根据缺陷内容、姓名或浏览器账号推断目的地。QA 群卡片的创建者逐条按需核验，无法映射仍按既定 creator_mention 待办处理。

QA 卡片 @ 的目标只取缺陷详情的 `create_by`，包括官方 `work_item_attribute.create_by` 形态；不以当前负责人、报告人或姓名相同的成员替代。解析先使用合并后的显式 `notifications.actors[creatorProjectKey]`；没有显式映射时，读取项目 `person`，将 `person.out_id` 仅作为 `union_id` 候选，经 Contact 查询核对响应 `union_id` 与候选一致后取 IM `open_id`。`person.lark_user_id` 也仅作为 `user_id` 候选，必须以该类型查询 Contact、确认返回 `user_id` 完全相等且存在有效 `open_id` 后才可桥接；ID 保留原始精度，不接受已失真的数值。另可使用该权威人员资料中的完整 email，通过 `batch_get_id` 得到唯一且 email 一致的 IM 身份。不按姓名搜索匹配，不把跨租户或无权限响应视为身份确认。

创建者缺失、权限不足或桥接失败，只记录 `creator_mention: pending` 及原因，QA 群卡片仍可发送，后续缺陷继续处理。补齐映射后，`update-notification` 仅对已有 confirmed 的 `feishu-app` QA 消息按原 `message_id` 执行 PATCH，再 GET 回读核对；保留原消息 ID，不新发替代卡片。回执保留 `alert: "not_guaranteed_for_message_update"`：编辑已有卡片加入 `<at>` 无法保证产生新的推送提醒，新发卡片可直接包含真实 `<at>`。

`issue_url_template` 必须对应该空间真实缺陷 URL。URL 中空间短名可能与权威 `project_key` 不同，此时模板使用已确认的固定短名；不要把 opaque project_key 拼成错误链接。

`handoff.directory` 相对本轮源码仓库解析，默认 `docs/defect-handoffs`；项目可改为允许的其他目录，准备时核对不会逃出当前 checkout。`park` 在本次已选分支生成可提交文档后返回 `pending_commit` 及路径；主 Agent 审查后按工程约定单独提交该文档并推送，用 `handoff-result --input FILE` 提供 `{"commit_oid": "实际完整提交OID"}`。命令核对单文件提交、当前内容与提交 blob 一致、提交已包含于目标远端分支，再同步共享文档回执为 confirmed。此路径不触发产品发布；不能把生成成功报告为已提交。个人缓存中的原始响应和日志仍不提交。

本技能默认使用当前工程文件交接。使用者明确选择云文档时，沿用实际项目的文档入口与身份约束。

评论、群卡片、个人卡片和交接文档分别保存回执；一个成功不能替代其他通道。已知准备缺口应在 Target 启动前解决；运行中权限撤销、机器人被移群等意外失效记录具体待办或停止受影响通道，保留检查点并继续不依赖该通道的独立工作，不在缺陷执行中临时启动配置向导。

官方 CLI 参数与元数据以已安装版本的帮助为准：[Meegle CLI](https://github.com/larksuite/meegle-cli)。
