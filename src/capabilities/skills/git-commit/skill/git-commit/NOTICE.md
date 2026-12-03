# 来源与适用范围

源自 `LuckyZen/WorldTourCasino@cdc79728e92` 的 `.claude/skills/git-commit`。当前团队在工作台内分发该工程 Skill。源仓库没有公布对外再分发许可，如需对外分发应核对权利人的授权。本目录保留来源归属。

本版将命令中的脚本路径改为当前加载的 Skill 目录。运行需要 Node.js、Git、配置好的提交身份和目标仓库权限。两批次提交并推送要求 upstream 已配置、当前变更已收口。工程中的 `list:openspec`、`check:openspec`、`docs/工程-工具/ai-rules/shared/git-commit-types.md` 和 `docs/工程-工具/ai-rules/WTC/git-commits.md` 仍来自目标检出。多仓顺序和构建产物清单适用于 WTC 项目。

本版另将 `references/sync-recovery.md` 中直接运行 `git rebase @{upstream}` 的步骤改为 `git pull --rebase`，并把冲突边界改为无法处理时明确停止并提示，与团队约定保持一致。
