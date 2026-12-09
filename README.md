# Agent Workbench

Agent Workbench（Agent 工作台）是团队的本地桌面应用。成员在这里给项目选用 Skills、MCP、Tools 和基础规范，连接个人账号，接入 Codex、Claude Code 或 DeepSeek Harness。工作台可登记 Git 仓库和独立 worktree。带有 `openspec/` 的项目还可直接浏览提案、专项、规范与归档。

## 产品下载介绍页

[site/index.html](site/index.html) 是团队内部使用的单页，介绍 Agent Workbench、提供两个架构的最新版下载、首次安装步骤、能力清单和更新记录。纯静态，无构建依赖，浏览器直接打开即可预览。

- 下载链接、版本号、包大小和更新说明在页面打开时读取发布索引，始终指向最新版。
- 能力清单由 npm run site:build 根据 src/capabilities 的声明生成；新增或升级能力后运行一次，test/site-page.test.js 会在页面与声明不一致时失败。新增能力需要在 scripts/build-site.js 的 BLURBS 中补一句话说明。
- 页面只限团队内部使用：应用包随带团队凭据，下载地址在团队内网。

## 功能

- 添加单个项目，或在父目录内扫描并区分 Git 与 OpenSpec 项目
- 在侧栏快速切换项目，维护失效路径、重新关联或移除注册项
- 切换项目时恢复上次访问的项目页面。每项能力在详情中显示 Codex、Claude Code 和 DeepSeek Harness 的接入状态
- 按进行中、待归档、需要处理查看提案状态
- 在提案详情首屏查看 task 阶段、当前任务和精确分段进度
- 阅读 proposal、design、tasks、delta specs、正式 specs 和归档记录
- 在活跃提案或归档详情展开「验收记录」查看 JSON 附件清单。选中文件后才读取第一段原文，使用「下一段」继续阅读
- 从活跃提案详情检查、预览并确认归档，可审阅正式规范的完整文件差异；无需 AI Agent、聊天历史或模型服务
- 在同一项目内并列管理独立 OpenSpec Changes、普通 Initiative 与独立 Initiative App
- 自动发现 `openspec/initiatives/<id>/initiative.yaml` 普通专项，并以通用页面展示关联 Change 与登记成果
- 从 `openspec/<collection>/<id>/initiative-app.json` 固定深度发现独立专项应用，并在原生隔离视图中原样运行项目自己的静态 Dashboard
- 在侧栏使用透明圆形徽章，在 Dock、Finder 和应用包中为徽章配浅银灰渐变圆角底板
- 优先使用项目 OpenSpec CLI，CLI 不可用时自动回退为文件推断
- 多个项目共用一个 Electron 实例。文档 OAuth 授权期间临时监听本机回环地址接收回调

## 项目能力绑定

在侧栏「Agent 配置 → 能力绑定」选择能力，在同一详情中完成项目配置并查看各宿主的状态。对目标宿主点击接入、更新或解除后，可预览影响并确认。切换 Git 分支后可手动刷新状态。能力随工作台整包发布，成员可以自主将能力或配置更新应用到已接入的宿主。独立 worktree 可以管理各自的连接参数。本机显示别名按能力 ID 保存。

接入状态以实际安装文件和宿主配置为准。需要验证时，从同一工作树打开目标 Agent 的新会话，按能力详情的提示检查发现或实际调用。「可移植路径」保留本机检查证据，以便核对当前安装是否执行过检查。

维护者在 `src/capabilities/catalog.json` 和配套目录中收录能力，随应用发版。规则文件可使用 YAML 元数据 `workbench.requires` 声明键值约束。工作台在绑定前报告同一范围内互相冲突的规则及其来源。

- **Skills** 提供内置飞书缺陷 Agent。绑定飞书缺陷后，在条目详情的「项目配置」填写飞书项目链接，并在「账号与授权」安装和检查 CLI、配置飞书消息应用及收件人映射。保存消息应用后，点击「授权飞书个人身份」并在飞书官方页面确认，工作台会核验授权结果。同一工作树启用其他宿主时，可直接沿用这些设置和已核验的账号授权。接入宿主后，在 Agent 对话中发起飞书缺陷任务，按提示提供本轮缺陷或视图链接和工作分支。任务运行期间可在同一会话请求暂停、恢复原任务或结束。
- **MCP** 的 cv-test1 固定使用团队提供的 Streamable HTTP 地址。同一工作树验证一次访问令牌，再分别接入 Codex、Claude Code 和 DeepSeek Harness。成员可使用团队预填、保存本机覆盖或恢复团队预填。团队部署可在使用者的 macOS 钥匙串预置通用密码，服务为 `dev.openspec.gui.team.cv-test1`，账户为 `agent-workbench`。
- **Tools** 包含飞书文档和 Google Drive。在「能力绑定」选择工作树，在条目详情授权并验证连接，然后接入所需宿主。成员可在能力详情展开「在 Agent 中验证」并复制提示词。
- **基础规范** 包含可移植路径、「使用 OpenSpec 进行规范驱动开发」和「归档前同步规范」。在 OpenSpec 规范详情可展开团队 OPSX 手册，并在「OpenSpec 依赖」中检查和一键安装团队基线 OpenSpec 2.2.0 的 CLI 与全局官方 Skills。按钮随状态显示一键安装、升级、迁移或接入。迁移会先列出仓库改动并经确认。项目特有的残留可复制 Agent 提示词交给宿主处理。接入后，按仓库适用的规则和手册副本位于选定宿主的用户配置目录。已接入的基础规范会随新版应用的能力版本自动更新。

从早期版本升级后，原有项目绑定和显示别名继续保留。旧全局绑定和本机自定义条目可在「能力绑定 → 旧版记录」查看原始备份路径。工作台会迁移已绑定的飞书缺陷项目设置。新任务采用随包实现，旧任务可在原工作树和宿主按运行 ID 恢复。飞书文档继续按该连接的实际授权开放操作。

接入会按能力和宿主写入独立安装副本。Codex 和 Claude Code 从项目的 Skill 目录、上下文或 MCP 配置加载。DeepSeek Harness 桌面版从 `.dsh/skills` 发现 Skill，通过 Cordis 插件提供部分规则、检查和工具。新副本的运行程序、私有配置和加密凭据与工作台的 App 和用户数据分开保存。早期依赖原工作台目录的接入可在能力详情中更新为完整副本。Codex 或 Claude Code 请求信任项目配置或钩子时，在目标宿主审阅并确认。

### 在 Agent 会话中使用文档工具

在文档工具的能力详情授权并接入目标宿主，然后从已绑定的工作树打开新会话。Codex 和 Claude Code 通过 MCP 发现文档工具，DeepSeek Harness 通过插件注册文档工具。每次调用都使用接入时选择的账号和权限。

- **飞书文档**　3.0 支持读取 docx 和知识库中的新版文档，并可创建全文评论或文末批注。在飞书自建应用后台开通用户身份权限 `docx:document`、`wiki:node:read`、`docs:document.comment:create` 和 `offline_access`，发布后登记回调 `http://127.0.0.1:47921/oauth/callback`，在工作台填写 App ID、App Secret 和一份本人可访问的文档。已有 1.0/2.0 绑定可继续读取 docx 正文。要使用知识库和评论，在所选宿主升级绑定至 3.0，并按提示补充授权。
- **Google Drive**　2.0 使用启用了 Google Drive API 和 Google Docs API 的桌面 OAuth 客户端，以个人账号授权 `drive` 范围。Agent 可在有权限的个人或共享云端硬盘中新建 Google Docs 和目录、读取及编辑 Google Docs 正文、重命名或移动文件、移入回收站及恢复，还可上传、下载和导出。上传和下载使用相对于当前工作树的路径。已有元数据连接可在工作台点击「授权 Google Drive 读写」，完成一次项目授权与验证后，在所需宿主点击「更新」。

先用「用工作台的飞书工具读取〈文档链接〉，返回正文开头的一句话」或「用工作台的 Google Drive 工具列出最多 3 个文件的名称和 ID」验证实际读取。要验证写入，请选择可评论的测试文档，明确要求「在〈测试文档链接〉的文末添加一条‘测试’批注，返回评论 ID、所在段落链接，以及该段是否列出了这条评论」。文末批注定位到最后一个含内容的段落或媒体块。工具返回评论 ID、块位置及飞书在该块上列出评论 ID 的情况。选用飞书 3.0 的成员可以请 Agent 用原回执的 `blockId` 和 `commentId` 核对原位置和当前文末。飞书客户端中的实际展示需在原文档查看。

## 开发

从源码运行需要 Node.js 22.13.0 或更高版本，macOS 应用自带运行环境。

```bash
npm install
npm start
```

侧栏直接使用透明徽章 `src/renderer/assets/product-mark.png`。更换徽章后运行以下命令，将徽章合成到浅银灰渐变圆角底板上，生成 Dock 使用的 `assets/app-icon.png` 和 macOS 应用包使用的 `assets/app-icon.icns`。

```bash
npm run icons:build
```

若 Electron 官方下载源不可用，可以只为安装命令指定镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

## 验证

```bash
npm test
npm run check
npm audit
npm run package
npm run make
npm run package:mac:arm64
npm run package:mac:x64
openspec validate build-multi-project-desktop-app --strict --no-interactive
```

端到端和视觉测试默认在后台运行 Electron。测试窗口保持隐藏，截图写入 `artifacts/`：

```bash
npm run test:e2e
npm run test:visual
```

需要检查系统焦点、原生确认框和 macOS 二次启动时，可用 `OPENSPEC_GUI_TEST_VISIBLE=1 npm run test:e2e` 显式打开测试窗口。

独立 Initiative App 的发现、协议、动作和原生 View 生命周期有独立聚焦测试：

```bash
node --test test/embedded-initiative-app.test.js
```

发现文件规范见 [`docs/contracts/initiative-app-v1.schema.json`](docs/contracts/initiative-app-v1.schema.json)。Agent Workbench 使用合成 fixture 验证发现、校验和挂载边界；消费项目独立验证自己的静态应用，二者互不构成交叉仓库门禁。

## 打包

```bash
npm run package:mac:arm64
npm run package:mac:x64
npm run package:mac
npm run make
```

`npm run package:mac:arm64` 与 `npm run package:mac:x64` 分别构建并验证单一架构；`npm run package:mac`（也是 `npm run package`）依次构建并验证两种 macOS 架构。每次打包都会覆盖同架构的旧输出，且命令仅在目标 `app.asar` 中的生产源码与当前工作区一致时成功。

本地构建位于 `out/Agent Workbench-darwin-arm64/Agent Workbench.app` 和 `out/Agent Workbench-darwin-x64/Agent Workbench.app`。本地包可以直接打开体验，应用菜单「检查更新…」会说明当前包的更新渠道状态。

### 应用内更新

侧栏底部是应用更新区，只显示当前版本和一个随状态变化的按钮：

| 状态 | 版本行 | 按钮 |
|---|---|---|
| 空闲 | 版本 x.y.z | 检查更新 |
| 已是最新 | 版本 x.y.z · 已是最新 | 检查更新 |
| 有新版本 | 版本 x.y.z | 下载更新 x.y.z |
| 下载中 | 版本 x.y.z | 禁用，显示下载百分比 |
| 已就绪 | 版本 x.y.z | 重新启动并安装 x.y.z |
| 出错 | 附失败原因 | 重试检查更新 |

没有更新源的构建（本机打包的版本）只显示版本和"此版本未启用在线更新"，没有按钮。

- **自动检查**：每次启动后立即检查一次，之后每小时检查一次。发现新版本时每个版本只弹一次提示，选择「稍后」后不再重复弹出，侧栏仍显示有新版本。应用菜单「检查更新…」同样可用。
- **下载进度**：下载更新期间显示进度窗口，依次是下载（已下载大小和百分比，Dock 图标同步显示进度）、校验、系统验证代码签名；确认重启后显示"正在安装"。任何失败都会关闭窗口并说明原因，当前版本不受影响。
- **重启提示**：无论从侧栏、菜单还是自动检查触发，更新包下载并通过系统验证后都会弹出"重新启动并安装 / 稍后"。选择稍后后，侧栏按钮仍为"重新启动并安装"，随时可以安装。
- **归档进行中不安装**：正在执行归档时不会安装或重启，状态里会说明原因。
- **同一时间只做一件事**：检查、下载、安装互斥，重复点击不会重复发起。

### 团队整包发布

成员首次安装与自己 Mac 架构相符的团队签名版。后续在侧栏更新区或应用菜单检查更新（见上文「应用内更新」），查看版本说明并在准备好后确认重启。从 OpenSpec GUI 0.7.0 或更早版本首次迁移时，退出旧应用，再手动安装并打开 Agent Workbench。旧更新器按原产品名查找发行包。新应用复用原数据目录、系统凭据身份和已登记宿主的固定入口。项目选用、别名和个人授权保存在同一应用用户目录。

发行机需具备签名证书及其私钥，二选一：

- **Developer ID Application**（对外分发）：另需通过 `xcrun notarytool store-credentials` 配置的钥匙串凭据，发行时公证。
- **Apple Distribution**（团队内部渠道）：只签名，不公证，不需要 notarytool 配置。应用本体的指定要求只认 Apple 签发链和团队 ID，所以证书续期、以后换成同团队的 Developer ID 都能连续升级。浏览器下载的包会被 Gatekeeper 拦截，首次安装请用脚本安装并清除隔离属性（`xattr -dr com.apple.quarantine`）；应用内更新不受影响。证书到期前需要发一版新证书签名的包。

从临时签名的旧版本首次升级到团队签名版本，需要手动重装一次。

在本机导入证书时，除证书和私钥外，还需要钥匙串里有 Apple WWDR 中间证书（G3，新证书可能是 G6）和 Apple Root CA（均为公开证书，可从已配置好的机器导出，并核对 SHA-256 指纹），且不要给证书手动设置"始终信任"，否则 `codesign` 会报 `unable to build chain to self-signed root` 或 `errSecInternalComponent`。在发行环境设置以下变量。

| 变量 | 内容 |
| --- | --- |
| `OPENSPEC_GUI_UPDATE_URL` | 团队成员可直接读取的固定 HTTPS 基址，可含站点子目录 |
| `OPENSPEC_GUI_SIGN_IDENTITY` | 完整的签名身份名称（含团队 ID）：`Developer ID Application: …` 或团队内部渠道的 `Apple Distribution: …` |
| `OPENSPEC_GUI_NOTARY_PROFILE` | 本机 notarytool 钥匙串配置名（仅 Developer ID 需要） |
| `OPENSPEC_GUI_RELEASE_NOTES` | 成员检查新版时看到的更新说明 |
| `OPENSPEC_GUI_RELEASE_SSH` | 发布到打包机：`<ssh 别名>:<相对主目录的发布目录>`，如 `build-machine-1:localResources/agent-workbench`。发布目录需被 `OPENSPEC_GUI_UPDATE_URL` 对应的站点提供 |
| `OPENSPEC_GUI_RELEASE_WEBROOT` | 不用 SSH 时的替代：发布时对应 HTTPS 基址的静态站点目录，本机或挂载的 POSIX 文件系统，支持硬链接和原子重命名 |

1. 在仓库内更新目录与应用版本，用 `npm run release:mac` 生成两个架构的候选包。脚本解开实际 ZIP，核对包内生产文件、版本、架构、更新源、签名团队与公证票据，并将结果写入 `out/release/<版本>/darwin/<架构>/`。
2. 在相同源码和发行配置下运行 `npm run release:publish`。脚本先放置两个带版本号的 ZIP，经 HTTPS 回读并核对全部 SHA-256 后，逐架构原子替换 `RELEASES.json`。若两个架构的索引切换之间中断，两侧仍各自指向可用包。以同一组候选文件重试即可补齐。机器异常退出留下 `.openspec-gui-release-lock` 时，确认无发布任务后清理该临时目录再重试。

通过 SSH 发布到打包机时，ZIP 先以临时名上传并在远端核对 SHA-256 后改名，`RELEASES.json` 最后原子替换，同一时间只允许一个发布（远端 `<发布目录>/.release-lock`，中断后确认无其他发布再删除）。团队的打包机把 `~/localResources/` 作为静态站点提供：`https://ali-slots-res.me2zengame.com:8445/<发布目录>`（内网转到打包机的 8445 端口，证书有效）作为 `OPENSPEC_GUI_UPDATE_URL`；`http://10.10.31.14:8446/<发布目录>` 是同一目录的内网 HTTP 地址，只用于手动下载，应用内更新只接受 HTTPS。
3. 静态站点应让 `RELEASES.json` 每次重新验证缓存，带版本的 ZIP 可长期缓存。使用对象存储时也可以从候选目录先上传两个版本包，经线上核对摘要后再替换两个索引。

## 项目数据

项目注册表保存在本机的 Electron 用户数据目录。目录沿用首次发行的名称 `OpenSpec GUI`，升级后可直接读取。各平台的默认位置如下。

- macOS：`~/Library/Application Support/OpenSpec GUI/projects.json`
- Windows：`%APPDATA%/OpenSpec GUI/projects.json`
- Linux：`~/.config/OpenSpec GUI/projects.json`

注册表使用真实路径去重并原子替换，保留最近完整备份。移除项目只删除注册项，不删除项目文件。

## 审阅后归档

活跃提案的任务和文档详情均提供“归档…”入口。工作台先检查产物与任务、运行结构校验，再展示正式规范的新增、修改或删除差异及完整变更目录的归档位置。没有增量规范或已经同步时，只移动变更目录；有规范更新时，确认按钮显示“同步规范并归档”。未完成任务或产物须逐项明确接受，校验或规则合并失败不能绕过。

“待归档”表示任务状态提示，不代表实现已经验收。GUI 不读取 Agent 会话，也不根据代码或测试推断需求是否完成；用户可以用任意工具处理内容，再回到界面检查。

归档需要本地 CLI 支持带根目录信息的 `status --json`、`list --json`、`validate --json` 和 `archive --json --yes`。GUI 优先解析项目 CLI，在受限的临时文件快照中计算结果，确认前不修改导入项目，确认后仅提交预览中的规范结果与目录移动。CLI 不可用、仅支持状态查询、自定义工作流无法在快照中复现，或项目指向外部 standalone store 时，浏览仍可用，归档入口会说明原因。开发环境可用 `node --test test/archive.test.js` 验证 CLI 兼容性。

从 Finder 启动时也会发现 nvm、Homebrew 和常见用户目录中的全局 CLI，无需先从终端启动应用。查询与归档共用发现逻辑，优先级为项目 CLI、显式配置、随应用提供的 CLI、`PATH`，最后检查上述安装位置；nvm 的多个安装按版本从新到旧查找。Node 脚本优先使用同目录的 Node，其次使用 `PATH` 中的 Node，均不可用时使用应用自身的 Node 运行时。

预览后相关文件、CLI、目录身份或归档日期变化，旧确认即失效；目标已存在时不会覆盖。写入期间暂时阻止切换或移除项目，并等待提交结束再退出应用。首期不提供批量归档、跳过校验或撤销成功归档。

在「能力绑定」接入「归档前同步正式规范」后，Agent 可在项目工作树使用受控归档入口。先运行 `preflight <change>` 查看规范差异、警告、目标和 `reviewFingerprint`，取得归档授权后运行 `commit <change> --review <reviewFingerprint>`。每项已接受的警告追加一个 `--accept-warning <id>`。受控入口会在临时快照中用 OpenSpec CLI 重新计算归档结果、核对审阅指纹，并通过与桌面相同的事务写入。写入中断时会返回恢复状态和操作记录位置。

发生写入失败时，系统尝试恢复本次修改；遇到其他工具的新修改时保留文件和备份。归档操作记录保存在上述用户数据目录的 `archive-operations/`，文件备份保存在相应规范文件旁的 `.gui-<操作 ID>.bak` 或 `.next` 文件中。界面会显示需要恢复的目录、记录位置和处理说明；请先备份并核对记录中的原始/期望内容与项目实际状态，手动恢复为原状态或完成预期归档后刷新。未决状态解决前，同一项目只能浏览，不能继续归档。系统不会在重启时自动覆盖文件，也不会用 Git 重置项目。

## 安全边界

- renderer 启用 `contextIsolation` 和 sandbox，关闭 Node integration
- renderer 只通过 `window.openSpecGUI` 的命名操作访问主进程
- 文档读取限定在当前项目的真实 `openspec` 根目录内
- Markdown 按不可信输入处理，移除脚本、事件属性和危险 URL
- 普通 Initiative 只解析固定 YAML 契约；独立 App manifest 只能声明基础身份、项目内静态根、首页和宿主预定义动作，不能声明命令、模块、任意 URL、iframe、IPC 或网络代理
- 独立 App 的静态文件先经过 realpath、符号链接、大小、数量和内容指纹校验，再以内存快照通过短生命周期 custom protocol 提供
- 独立 App 使用无 preload、无 Node、sandbox、context isolation、web security 的非持久 session 和 `WebContentsView`，只允许当前 instance origin
- 页面内部模型、路由、Markdown、Mermaid 和视觉依赖归独立 App 所有，宿主不注入 CSS，也不重建专项 UI
- Electron 权限请求默认拒绝，外部窗口与非 `app://` 导航默认拒绝
- OpenSpec CLI 使用参数数组执行，固定项目 cwd，并设置超时与输出上限

## OpenSpec

OpenSpec 生命周期以仓库当前 active change 为准。查询与验证示例：

```bash
openspec list
openspec validate --all --strict --no-interactive
```