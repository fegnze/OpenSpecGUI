## ADDED Requirements

### Requirement: 一键接入与升级提示词
工作台 SHALL 发布一份不绑定宿主的提示词，让任意一个 Agent 检测本机宿主并逐个完成接入或升级。提示词 SHALL 列出各宿主的检测方式，对存在的宿主依次处理（一次一个）：已有入口记录或入口区块的读取该宿主的升级提示词，否则读取接入提示词，并按其全部内容执行（含同步当前项目的能力和汇报）。不存在的宿主 MUST 跳过且不创建文件。提示词 MUST NOT 要求启动其他宿主的 Agent 或使用跳过权限确认的参数；只能在宿主自己会话里完成的步骤 SHALL 记为未达成并提示用户。

#### Scenario: 本机有多个宿主
- **WHEN** 成员把一键提示词交给 Codex，本机同时装有 Claude Code，没有 DeepSeek Harness
- **THEN** Agent 依次完成 Codex 和 Claude Code 的入口与适用能力，DeepSeek Harness 记为未安装，汇总给出宿主与能力的结果表

#### Scenario: 宿主拒绝被代写
- **WHEN** Agent 无法写入另一个宿主的配置
- **THEN** 该宿主相关能力记为未达成并说明原因，汇总提示用户在该宿主里复制它自己的升级提示词
