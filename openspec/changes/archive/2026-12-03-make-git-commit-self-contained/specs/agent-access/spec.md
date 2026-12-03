## ADDED Requirements

### Requirement: 随包能力自成整体
工作台随包分发的能力 MUST 自成整体：其 Skill 和提示词所需的脚本、规则和参考内容 SHALL 随能力一起发布，MUST NOT 依赖业务仓库中的同类 Skill、规则文档或项目脚本才能运行。项目已有的脚本只可作为"仓库定义了才使用"的可选分支，且 MUST 有不依赖项目的后备做法。能力以仓库迁移方式替换仓库内的早期版本时，SHALL 按"主分支一次完成"流程移除早期版本及对它的引用。

#### Scenario: 仓库没有任何提交类文件
- **WHEN** 成员在没有提交类 Skill、规则文档和脚本的 WTC 检出中使用「WTC 提交与推送」
- **THEN** Skill 使用随包的脚本和 references/commit-rules.md 完成提交，OpenSpec 提醒使用全局 OpenSpec CLI

#### Scenario: 仓库仍带早期 Skill
- **WHEN** WTC 主分支仍包含早期的 git-commit Skill
- **THEN** 该能力显示「未达成」，原因提示仓库迁移未完成；升级提示词在主分支一次完成移除并提交推送
