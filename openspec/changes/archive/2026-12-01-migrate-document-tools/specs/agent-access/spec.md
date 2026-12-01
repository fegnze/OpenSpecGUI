## ADDED Requirements

### Requirement: 迁移时把旧的 Google 授权转存给官方 CLI
工作台启动时，若 `gws` 的配置目录中没有任何凭据，SHALL 从旧接入方式的凭据库中取出最近一次、具备 Drive 读写权限的 Google 授权，写入 `~/.config/gws/credentials.json`（authorized_user 格式，仅本人可读）。已有 `gws` 凭据时 MUST NOT 覆盖。凭据 MUST NOT 写入日志、提示词或记录。

#### Scenario: 成员此前在工作台授权过 Google Drive
- **WHEN** 成员升级工作台，本机还没有 `gws` 凭据
- **THEN** 工作台写入转存的凭据，Agent 接入时 `gws` 可直接访问 Drive，无需重新授权

#### Scenario: 已经登录过 gws
- **WHEN** `~/.config/gws` 中已有凭据
- **THEN** 工作台不做任何写入
