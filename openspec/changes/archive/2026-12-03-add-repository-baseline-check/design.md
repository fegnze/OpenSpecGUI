# Design

## Decisions

### 1. 主分支是唯一基线

主分支取远端默认分支（`git symbolic-ref refs/remotes/origin/HEAD`），WTC 为 classic_vegas。迁移只在主分支做一次，其他分支通过合并获得，避免每个分支各自迁移造成冲突。成员已确认可直接推送到主分支。

### 2. 提示词流程

1. `git fetch origin <主分支>`，检查主分支是否已符合基线；
2. 已符合：当前分支未包含时引导合并（经用户同意后由 Agent 合并，冲突交给用户），不重做；
3. 未符合：`git worktree add --detach <临时目录> origin/<主分支>`，完成迁移并运行项目自己的检查，按仓库提交约定（项目自带提交 Skill 时遵循之）只暂存迁移文件，`git push origin HEAD:<主分支>`；被拒绝时重新获取后重做，不强推；完成后删除临时工作树；
4. 记录写主分支名、提交哈希和当前分支是否已包含。

### 3. 只读检查

`repo-baseline` 探测声明 `absent`（路径，最后一级可用 `*` 通配）和 `packageForbid`（不得出现在 package.json 依赖中的包名）。分别在主分支、HEAD（`git ls-tree`、`git show <ref>:package.json`）和工作树（文件系统）计算违规项，按 spec 中的优先级给出状态与原因。只用本机已有的远端引用，不联网；每条 git 命令有超时。探测结果可附带 `status`，由 `computeStatus` 采用（未达成或异常）。

### 4. 公开参数

在 `docs/capability-authoring.md` 说明公开参数约定，测试断言 OpenSpec 能力的 baselineVersion、nodeRange、skills 存在且格式与 WTC 脚本的校验一致。

### 5. 状态名

STATUS_LABELS 的 achieved 显示为「已接入」，同步提示词中的汇总说明、规范和文档。记录中的 result 取值仍为 achieved，不改数据格式。
