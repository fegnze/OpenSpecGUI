## ADDED Requirements

### Requirement: MCP 能力登记到宿主的用户级配置
MCP 能力的提示词 MUST 让 Agent 使用宿主自带的方式，在用户级 MCP 配置中登记服务，MUST NOT 写入业务仓库。需要令牌时，Agent SHALL 优先读取团队部署在系统钥匙串中的条目，没有时向成员索取并存入该条目；令牌 MUST NOT 出现在提示词和本机记录中。

#### Scenario: 钥匙串已有团队令牌
- **WHEN** Agent 接入 CV 测试一服 MCP，且系统钥匙串中已有团队部署的令牌
- **THEN** Agent 不向成员索取令牌，直接用它完成登记和验证

#### Scenario: 钥匙串没有令牌
- **WHEN** 系统钥匙串中没有该令牌
- **THEN** Agent 向成员索取，存入钥匙串条目后再登记；记录中只写令牌来源，不写令牌值

#### Scenario: 验证服务可用
- **WHEN** 登记完成
- **THEN** Agent 用令牌向服务端发送 MCP initialize 请求得到成功响应，并确认宿主的 MCP 列表包含该服务
### Requirement: 迁移时保留旧接入方式的令牌
工作台启动时，若团队钥匙串条目中没有 CV 测试一服令牌，SHALL 在清除旧安装记录之前，从旧接入方式的加密凭据库中取出已保存的 CV 令牌并写入该钥匙串条目。令牌 MUST NOT 写入日志、提示词或记录。

#### Scenario: 成员此前用旧接入方式配置过令牌
- **WHEN** 成员升级工作台，钥匙串条目为空，旧凭据库中有 CV 令牌
- **THEN** 工作台把令牌写入钥匙串条目，Agent 接入时直接读取，无需成员重新提供
