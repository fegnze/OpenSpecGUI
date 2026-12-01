## ADDED Requirements

### Requirement: 按需型 Skill 安装到宿主的用户级 Skills 目录
宿主资料 SHALL 给出每个宿主读取的用户级 Skills 目录。按需型 Skill 能力的提示词 MUST 让 Agent 把随包的 Skill 目录安装到该位置，MUST NOT 写入业务仓库。当前仓库已自带同名 Skill 时，Agent SHALL 沿用仓库的 Skill，不重复安装，并在记录中说明。

#### Scenario: 接入一项 Skill 能力
- **WHEN** Agent 按接入提示词接入 git-commit
- **THEN** 该宿主的用户级 Skills 目录出现完整的 git-commit Skill，业务仓库的文件不变

#### Scenario: 仓库已自带同名 Skill
- **WHEN** 当前仓库已提交了自己的 git-commit Skill
- **THEN** Agent 不再安装随包副本，记录中写明沿用仓库 Skill 的证据
