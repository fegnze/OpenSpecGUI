# Proposal: WTC 提交与推送自成整体，并移除仓库内的早期 Skill

## Why

「WTC 提交与推送」随包的 Skill 仍依赖目标检出里的两份规则文档（位于 WTC-Docs，主分支上并不存在）和项目脚本，仓库里还保留着早期版本的同名 Skill 和大量引用。能力收进工作台的目的，是与项目解耦：工作台提供的能力应完整、独立。

## What Changes

- 随包 Skill 并入 `references/commit-rules.md`（提交类型、主项目格式、分支与产品代号映射、构建产物清单），OpenSpec 提醒和校验改用全局 OpenSpec CLI，项目脚本只作为"定义了才用"的可选项。合并时按最新规则保留 `resource_dirs.json` 为核心配置，不沿用文档中过时的排除写法。
- 能力升到 3.0.0：T1 不再接受"仓库自带"作为替代；新增 T3——适用仓库的主分支不再自带早期 Skill，也不再引用它。V1 增加只读检查 Skill 已安装，V3 使用仓库基线检查。
- 提示词按"主分支一次完成"流程处理仓库迁移：移除早期 Skill 和插件登记、改写引用、同步项目治理，按 Skill 规则提交并推送到主分支。
- WTC 已按此流程在 classic_vegas 完成移除（提交 4e29b483585）。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-access`: 随包能力自成整体，不依赖业务仓库中的同类 Skill、文档或脚本。

## Impact

`src/capabilities/skills/git-commit` 的 Skill 内容、声明和提示词；已接入的宿主因版本升级显示「待升级」。
