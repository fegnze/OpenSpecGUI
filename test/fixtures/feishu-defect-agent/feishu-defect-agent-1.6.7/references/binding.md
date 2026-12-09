# 绑定与适配

首次接入、启动 Target、字段歧义或通道缺失时阅读。由 `workbench_feishu_defect_prepare` 在宿主内完成启动前向导，准备就绪后运行 `start`。

## 共享配置与个人身份

在工作台为当前项目与宿主绑定内置飞书缺陷。打开「项目设置 → 项目配置」，粘贴飞书项目空间链接，查询并保存对应的缺陷工作项类型。项目标识、默认字段及工作树范围由工作台确定。

在「账号与授权」安装 Meegle CLI 并完成官方个人授权。消息应用使用飞书，在同一页面保存 App ID、App Secret 和收件人映射。工作台按当前 Git 工作树和宿主管理这些设置。项目数据取自个人 Meegle 账号，通知发自该项目配置的飞书应用。

向导通过已接入的运行入口核对 Meegle 个人身份及元数据。安装和授权诊断可单独调用 `doctor`。遇到授权或私聊映射问题，向导会逐项引导用户在「账号与授权」处理并复查。更新收件人映射后，通过工作台更新宿主接入。

## 启动前向导

用 `workbench_feishu_defect_prepare` 启动向导。缺陷来源、工作分支及其他任务选择由用户本轮确定。首次调用只传已明确选择的字段，尚无任何选择时传入 `{}`。完整输入可使用下列结构。

```json
{
  "choices": {
    "repository": {"branch": "当前已选分支"},
    "qa": {"chat_id": "EXAMPLE_CHAT_ID"},
    "mode": "repair",
    "sources": [{"link": "https://project.feishu.cn/EXAMPLE_SPACE/issueView/EXAMPLE_VIEW_ID"}],
    "release": {"pipeline": "已选 Jenkins 任务", "destination": "已选测试槽位", "verification": "核对目标环境实际版本和来源提交"}
  }
}
```

用户明确要求沿用历史记录时，`choices` 子命令返回当前飞书身份在本项目最多三组已结束的运行配置，包含模式、仓库与分支、缺陷来源、QA 群及发布选择。用 `choices.reuse_run_id` 指向用户明确选定的 `run_id`。可通过 `repository`、`sources`、`qa`、`mode`、`release` 传入用户明确修改或确认的选项。候选若附 `source_count`，则 `sources` 是预览。沿用原来源时省略 `sources`。沿用原仓库和视图、另选 QA 群和模式的示例如下。

```json
{"choices": {"reuse_run_id": "所选历史运行 ID", "mode": "triage", "qa": {"chat_id": "EXAMPLE_NEW_CHAT_ID"}}}
```

向导一次只处理一个问题，优先使用当前会话支持的原生提问。提交后，向导保存本轮选择并继续预检。按工具返回的可选项提供沿用选择。分支不匹配时按工程约定切换后重新检查。预检就绪后才可创建本轮 Target。

在 Codex 中，用户明确要求新开一轮时，可以同时发送 `new_preparation` 和本轮已确认的 `choices`。工具新建准备记录，沿用本轮已经确认的输入。

```json
{"new_preparation": true, "choices": {"mode": "repair"}}
```

普通的新任务可按提示选择曾经填写过的值。用户明确要求不使用本地准备记录时，随 `new_preparation: true` 发送 `skip_prior_choices: true`，本轮只使用新确认的值。

缺陷来源使用当前飞书项目空间的缺陷详情链接或视图链接，支持多条链接。通知群使用飞书群链接或群 ID。

内置群链接解析接受 `https://applink.feishu.cn/client/chat/open?chatId=oc_...`，兼容同路径 `chat_id` 参数和 `applink.larksuite.com`；链接必须只包含一个明确群 ID。只有 opaque 邀请 token 的分享链接无法从中可靠取得 chat_id，此时引导获取 chat_id，不访问邀请链接或自动加入群。核对关联的群后再准备本轮任务。

准备就绪时返回 `ready: true`、`preparation_id`、选项回执和有效期。预检核对个人身份及项目元数据、仓库和分支、应用授权、通知群、机器人在群和当前账号的私聊映射。直接修复另查交接目录和交付 hooks。

### 恢复准备

Codex 通过 `ask_in_host: true` 请求当前问题，或向导的 MCP 表单未能取得答复时，工具可随 `status: "paused"` 返回 `preparation_id` 和 `next_question`。按[Codex 提问](hosts.md#codex-提问)收集当前一项。宿主返回中断但原因不明确时，保留原问题供用户继续。每个答复携带原问题的 `field`、`question_id` 和用户选定的 `value`。选择已有选项时使用该项的 `value`。继续以工具的最新回执为准。

```json
{"preparation_id": "本轮准备回执", "answer": {"field": "sources", "question_id": "当前问题编号", "value": ["用户提供的飞书链接"]}}
```

等待中断时保留原准备编号。用户要求继续后传入该编号。宿主超时、关闭或拿不到编号时，单独传入 `{"resume":true}`。工具不可见时，在工作台能力详情更新当前宿主的接入，并打开宿主新会话。

Meegle CLI 明确拒绝项目字段或角色查询参数时，工具返回 `status: "blocked"`、`reason: "meegle_cli_arguments_rejected"`、失败的命令和准备编号。用这些信息定位实际接入的 CLI，修正后以原编号继续，之前确认的缺陷来源、工作分支和 QA 群可沿用。

每次准备都必须显式传入 `mode`，示例中的 `repair` 不是默认值。「直接修复」要求 validate/commit/push/publish/verify 全部入口齐备；「仅排查」传入 `"mode": "triage"`，不沿用发布选择，无需发布 hooks 或交接目录，但仍须核对当前授权飞书账号的私聊映射和本轮 QA 群。运行结果见 [仅排查](operations.md#仅排查)。

### 发布管道确认

发布管道是 `repair` Target 的必要条件。启动前从工程既有说明和可信配置确定可用入口。按向导返回的当前问题引导选择，所需信息包括以下几项。

- 实际发布入口：本地脚本、CI/Jenkins 任务或工程专用工具，以及 validate → commit → push → publish → verify 各阶段对应的既有命令。
- 本次目的地：产品或风格、测试/正式环境、具体槽位或部署目标，以及使用的源码分支或提交。不能按脚本默认值推断本轮目的地。
- 所需运行环境、个人凭据和适用发布权限；只读取或核对已有配置，不在准备阶段发起真实构建、上传或发布来探测权限。
- 发布日志的实际入口、参数和换行规则，以仓库脚本或流水线定义为准。写法及 WTC-Web 示例见 [发布日志规范](operations.md#发布日志规范)。
- 核验依据：如何读取实际发布标识及来源提交、如何确认目标已使用该次产物；单纯推送 Git、触发 CI、回显预期版本或模拟发布均不能代替真实发布核验。

把本轮确认的任务名、目的地和核验方式分别记录为 `release.pipeline`、`release.destination`、`release.verification`，下轮可选择沿用。不填凭据、带密钥的 URL 或命令。`release` 只是对已确认发布选择的记录；命令与实际目标仍由当前可信 hooks 决定。记录与 hook 实际行为不符时先修正并重新准备，不从旧命令或默认参数推断目的地。

项目交付适配通过检查后，向导逐项确认缺少的管道、目的地和核验方式。Codex 收到 `status: "blocked"` 和 `reason: "delivery_adapter_required"` 时，说明需要团队维护者接入交付管道，保留准备编号并结束本轮工具调用。只有用户随后明确要求改为「仅排查」，才采纳阻塞回执中切换模式的选项并提交。交付适配就绪后可以按原准备编号继续直接修复。

`prepare` 静态核验五阶段 argv 和首个程序的可执行性，未证明脚本参数、发布凭据、部署连通性或实际发布成功；Agent 仍须完成上述确认，不能把 `ready:true` 当作已验证可上线。

用户选择 `triage` 时，启动摘要记录“本轮仅排查与补证”。后续要修复交付时重新选择并准备 `repair` Target。

准备结果与用户已确认的选择一致时，直接用 `start --input FILE` 传入 `{"preparation_id":"本轮准备回执","confirmed":true}`。`confirmed` 记录已取得本轮明确选择。回执绑定本机项目配置和当前账号，就绪回执有效期 10 分钟。启动复查返回待输入时，用同一编号再次进入宿主启动工具。沿用历史选项也要通过向导建立新运行。同一已启动的回执复用原运行，恢复既有运行时用 `resume` 沿用原选择和检查点。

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

工作台以当前 Git 工作树和宿主选择项目绑定。准备阶段核对实际仓库、检出分支和工程交付适配。运行和交接文档使用本轮已确认的检出分支。需要换工作树时，从工作台已绑定的目标工作树重新发起相应任务。

同一工程和发布通道交付串行。并发调查使用工程允许的独立 worktree 或明确写范围，不能把多条修复落进同一待发布变更。

## 交付 hooks

`delivery` 为 `validate`、`commit`、`push`、`publish`、`verify` 各阶段配置 `{argv: [...]}`。命令数组来自工作台管理的可信工程适配，以 `shell: false` 执行。

阶段上下文通过 stdin JSON 传递，包含运行、缺陷、工程与已知交付事实。新 repair 运行还传入已确认的 `release: {pipeline, destination, verification}`，通用适配器可据此选择受信任的发布目标；旧运行未记录时不传该字段。适配命令应校验目标，不依赖 shell 字符串替换或拼接缺陷正文。缺少阶段命令时保留诊断和待办，不能以空命令当成功。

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
