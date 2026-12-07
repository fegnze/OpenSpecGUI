# Proposal: 团队内部渠道用 Apple Distribution 证书签名发行

## Why

应用内更新要求新旧版本的代码签名要求一致，而发行脚本只接受 Developer ID Application 证书并公证。团队目前没有 Developer ID 证书，只有团队的 Apple Distribution 证书，发行和应用内更新无法落地。

## What Changes

- 发行脚本接受 Apple Distribution 身份作为"团队内部渠道"：只签名不公证，不需要 notarytool 配置；Developer ID 的正式流程不变。
- 应用本体的指定要求写成「标识符 dev.openspec.gui，Apple 签发链，证书 OU 为团队 ID」，不绑定具体证书，所以证书续期，以及以后换成同团队的 Developer ID，都能连续升级。
- 构建后核验最终 ZIP：签名有效、指定要求与约定一致、版本、架构、更新地址、收件人映射快照。
- 签名带 Apple 时间戳，使签名在证书到期后仍有效。

## Capabilities

### New Capabilities

### Modified Capabilities

- `release-packaging`: 团队内部渠道的签名与核验。

## Impact

scripts/mac-release.js、forge.config.js、README；新增测试。首次从临时签名的旧版本升级到团队签名版本需要手动重装一次。
