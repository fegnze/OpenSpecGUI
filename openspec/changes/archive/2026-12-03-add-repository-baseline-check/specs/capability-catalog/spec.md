## ADDED Requirements

### Requirement: 能力参数是对仓库公开的约定
能力声明中标为公开的参数 SHALL 视为对业务仓库的稳定约定，仓库脚本可以从本机能力目录读取。工作台 MUST 用测试保证这些参数存在且格式有效；改名或删除公开参数时 MUST 升级能力的主版本。OpenSpec 规范驱动开发的公开参数为 baselineVersion、nodeRange 和 skills。

#### Scenario: WTC 治理脚本读取基线
- **WHEN** WTC 的 `check:openspec` 从本机能力目录读取 OpenSpec 基线
- **THEN** 读取到的 CLI 版本、Node.js 要求和 Skills 清单与工作台发布的能力一致
