## ADDED Requirements

### Requirement: 本机接入提供一键接入 / 升级按钮
「Agent 配置」的本机接入区 SHALL 在各宿主卡片之外提供「复制一键接入 / 升级提示词」按钮，复制主目录发布的一键提示词。该按钮 MUST 是唯一的批量入口，页面 MUST NOT 提供检查、安装或迁移类按钮。

#### Scenario: 复制一键提示词
- **WHEN** 成员点击「复制一键接入 / 升级提示词」
- **THEN** 剪贴板内容与主目录 catalog/sync/all.md 一致，页面提示可交给任意一个 Agent
