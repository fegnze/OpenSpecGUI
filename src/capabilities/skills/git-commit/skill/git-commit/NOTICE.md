# 来源与适用范围

源自 `LuckyZen/WorldTourCasino@cdc79728e92` 的 `.claude/skills/git-commit`。当前团队在工作台内分发该工程 Skill。源仓库没有公布对外再分发许可，如需对外分发应核对权利人的授权。本目录保留来源归属。

本版将命令中的脚本路径改为当前加载的 Skill 目录。运行需要 Node.js、Git、配置好的提交身份和目标仓库权限。两批次提交并推送要求 upstream 已配置、当前变更已收口。本版不再依赖目标检出中的提交类 Skill、规则文档或项目脚本：提交类型、主项目格式、产品代号映射和构建产物清单并入 `references/commit-rules.md`（整理自 WTC-Docs 的《Git 提交类型规范》和《主项目 Git 提交规则》，并按最新规则保留 `resource_dirs.json` 为核心配置），OpenSpec 提醒和校验使用全局 OpenSpec CLI。多仓顺序和构建产物清单适用于 WTC 项目。

本版另将 `references/sync-recovery.md` 中直接运行 `git rebase @{upstream}` 的步骤改为 `git pull --rebase`，并把冲突边界改为无法处理时明确停止并提示，与团队约定保持一致。