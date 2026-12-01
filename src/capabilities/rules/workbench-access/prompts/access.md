# Agent Workbench 本机入口 · 接入（{{host.name}}）

你正在 {{host.name}} 中接入 Agent Workbench 的本机入口。只修改下面说明的文件和区块，不要安装软件，也不要改动其他配置。

## 目标状态

- T1：{{host.contextFile}} 包含下面的入口区块，版本为 {{capability.version}}，且只出现一次。

## 步骤

1. 读取 {{host.contextFile}}；文件不存在时创建它（包括上级目录）。
2. 查找以 `{{blockBegin}}` 开头、以 `{{blockEnd}}` 结尾的区块（版本号可能不同）。存在则整段替换；不存在则追加到文件末尾，与前文之间空一行。
3. 区块之外的内容保持原样，不要调整格式或顺序。
4. 区块内容如下，原样写入：

{{blockContent}}

## 验证

- V1：重新读取 {{host.contextFile}}，确认入口区块恰好出现一次，首行版本为 v={{capability.version}}。把首行原文作为 evidence。

接入完成后，告诉用户可以回到 Agent Workbench 的「Agent 配置」查看需要接入的常驻能力。