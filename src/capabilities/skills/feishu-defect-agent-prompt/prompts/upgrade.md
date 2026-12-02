# 飞书缺陷 Agent · 升级（{{host.name}}）

你正在 {{host.name}} 中升级 Agent Workbench 的 Skill「{{capability.name}}」（能力版本 {{capability.version}}，Skill {{skillVersion}}）。安装由随包的独立安装工具完成，不要手动修改安装目录。

## 目标状态

- T1：当前工作树为 {{host.name}} 生成了飞书缺陷独立安装，项目绑定、飞书项目账号、消息应用凭据和收件人映射均已核验。
- T2：{{host.name}} 已登记飞书缺陷启动工具。
- T3：Skill 已出现在宿主可读取的位置，工作树中没有旧接入方式复制的副本。

## 步骤

1. **确认工作树**：本能力只适用于 {{repositories}}。当前工作目录不是该仓库的工作树时，询问用户工作树路径；用户不提供时，记为未达成并说明原因。
2. **安装**：运行

   ```bash
   node "{{capability.dir}}/assets/kit/feishu-defect-setup.cjs" install --host {{host.id}} --worktree "<工作树路径>"
   ```

   输出为 JSON。ok 为 true 时继续第 3 步。ok 为 false 时按 code 处理，处理后重新运行同一命令：

   | code | 处理 |
   |---|---|
   | MEEGLE_CLI_REQUIRED | 运行 `npm install -g @lark-project/meegle` |
   | MEEGLE_LOGIN_REQUIRED | 按 message 运行登录命令；有授权链接时用 `open` 在浏览器打开并告诉用户，等待登录完成后再重试安装 |
   | APP_SECRET_REQUIRED | 向用户索取 message 中 App ID 对应的 App Secret，再用 `printf '%s' '<App Secret>' \| node ... install ... --app-secret-stdin` 传入；不要回显、记录或写入文件 |
   | RECIPIENT_MAPPING_REQUIRED | 请用户在浏览器打开输出中的 page 完成收件人绑定；映射随新版 Agent Workbench 发布后才能完成，本次记为未达成 |
   | 其他 | 记为未达成，原样说明 message |

3. **核对**：按下面的验证逐项检查。升级会生成新的安装修订；进行中的缺陷任务保留原运行记录，可在原工作树和宿主继续。

## 验证

- V1（T1）：setup 输出 ok:true，写明 version、revision 和 actor。
- V2（T2）：{{placement.check}}
- V3（T3）：{{placement.skillCheck}}

完成后提醒用户：新开会话（DeepSeek Harness 需重启）后，在该工作树中说"处理飞书缺陷"即可开始。