# Tasks

- [x] 1.1 同步提示词加入 `git pull --rebase --autostash`、冲突恢复和跳过条件；渲染版本升到 6。
- [x] 1.2 OpenSpec 提示词：主分支已完成时直接 `git rebase --autostash`，迁移路径冲突以主分支为准，其余真实冲突停下；探测提示文字改为更新到主分支。
- [x] 2.1 用真实 Git 仓库验证 autostash 变基流程（无关改动保留、相同迁移改动以主分支为准、真实冲突可恢复）；全量测试、打包、部署 ghost-mac。
