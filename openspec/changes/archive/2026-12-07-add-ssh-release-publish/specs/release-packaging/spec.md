## ADDED Requirements

### Requirement: 发行包可通过 SSH 发布到远端静态站点
发布命令 SHALL 支持通过 OPENSPEC_GUI_RELEASE_SSH 把两个架构的 ZIP 和更新索引推送到远端发布目录。ZIP MUST 先以临时名上传并在远端核对 SHA-256 后才改名；线上 HTTPS 回读的摘要与发行包一致后，才 SHALL 逐架构原子替换 RELEASES.json。同一发布目录同一时间 MUST 只有一个发布，已有锁时拒绝且不得删除他人的锁。同版本不同内容、已有更高版本和摘要不一致 MUST 被拒绝并保留旧索引。别名和目录 MUST 仅含受限字符，目录不得是绝对路径或含上级引用。

#### Scenario: 正常发布
- **WHEN** 发布机用 OPENSPEC_GUI_RELEASE_SSH 发布已验证的两个架构发行包
- **THEN** 远端出现两个版本号命名的 ZIP 和两份 RELEASES.json，线上地址回读的摘要一致，临时文件和锁已清理

#### Scenario: 中断后重试
- **WHEN** 发布在上传中途失败
- **THEN** 旧索引保持不变，重试可复用已就绪的 ZIP，同内容重复发布是幂等的
