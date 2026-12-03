# Design

1. **参考文档并入 Skill**：把 WTC-Docs 中两份规则整理为 `references/commit-rules.md`，仅保留 Skill 不重复的内容（类型表、格式、产品代号、顺序、构建产物），其余已在 SKILL.md。文档里把 `res_*/resource_dirs.json` 列为忽略项已过时，与主分支最近的修正（核心配置不得整体排除）冲突，以后者为准。
2. **OpenSpec 命令去项目化**：归档提醒用 `openspec list --json`，校验用 `openspec validate --all --strict --no-interactive`；仓库的 package.json 定义了 `check:openspec` 时改用它，以保留项目自己的语言门禁。
3. **能力 3.0.0**：语义变化（新增仓库迁移目标）按主版本升级；仓库基线检查 `absent` 覆盖三处可能的目录。
4. **WTC 一次性移除**：在基于 origin/classic_vegas 的临时工作树中，用 WTC 自己的 OPSX 流程（Change、规范增量、治理检查、归档）完成，不触碰成员工作区。
5. **遗留**：WTC-Docs 中的《主项目 Git 提交规则》仍引用旧路径，属于文档仓库，不在本次范围。
