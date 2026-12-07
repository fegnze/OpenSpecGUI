## ADDED Requirements

### Requirement: 团队内部渠道使用 Apple Distribution 签名且不公证
发行命令 SHALL 接受 Apple Distribution 身份，此时 MUST NOT 要求或执行公证。应用本体的指定要求 SHALL 为：标识符 dev.openspec.gui、Apple 签发链和证书 OU 等于团队 ID，MUST NOT 绑定具体证书。候选包构建后 SHALL 核验签名有效、嵌入的指定要求与约定一致，以及版本、架构、更新地址和收件人映射；任一项不符 MUST 阻止发布。签名 SHALL 带 Apple 时间戳。

#### Scenario: 用 Distribution 证书构建
- **WHEN** 发行环境配置 Apple Distribution 身份，运行发行构建
- **THEN** 两个架构的 ZIP 签名有效、指定要求只认团队 ID，并通过核验，不触发公证

#### Scenario: 指定要求被改动
- **WHEN** 候选包嵌入的指定要求与约定不一致
- **THEN** 发布被拒绝并说明更新器将无法校验后续版本
