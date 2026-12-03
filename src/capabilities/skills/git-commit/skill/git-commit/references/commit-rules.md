# 提交规则参考

仅在提交类型、主项目格式或产品代号不明确，或需要核对构建产物清单时读取。

## 提交类型

| 类型 | 描述 | 示例 |
|---|---|---|
| chore | 构建过程、辅助工具或杂项任务的变动 | chore: 更新 webpack 配置 |
| feat | 新增功能或特性 | feat: 添加用户登录功能 |
| fix | 修复 bug | fix: 解决首页加载错误 |
| docs | 文档更新 | docs: 更新 API 接口说明 |
| style | 代码格式调整（不影响代码逻辑） | style: 调整代码缩进 |
| refactor | 代码重构 | refactor: 优化用户查询模块结构 |
| test | 添加或修改测试 | test: 为用户服务添加单元测试 |
| perf | 性能优化 | perf: 优化数据库查询效率 |
| ci | 持续集成配置更改 | ci: 更新 GitHub Actions 工作流 |
| build | 构建系统或依赖变更 | build: 升级 webpack 到版本 5 |
| revert | 回滚提交 | revert: 撤销某次功能提交 |
| temp | 临时变更（需后续回退） | temp: 临时关闭某功能 |

通用规则：不添加 AI 标识；标题简洁，直接描述变更；中文优先，技术术语更适合英文时除外。

## 主项目提交格式

```text
[类型] 产品代号：描述
[关卡X] 产品代号：描述
```

- 类型用方括号包裹，放在最前面，使用中文冒号 `：`，描述紧随其后。
- 产品代号从当前分支推定，见下表；非产品或业务变更（工具、规则更新）可省略产品代号。
- 子项目使用 `docs: 描述` 或 `扩展名: 描述`。

| 分支模式 | 产品代号 |
|---|---|
| `classic_vegas_cvs_v*` | cv |
| `classic_vegas_dbh_v*` | dh |
| `classic_vegas_dh_v*` | dh |
| `classic_vegas_dhx_v*` | dhx |
| `classic_vegas_vs_v*` | vs |

示例：`[fix] cv：修复加载错误`（cvs 分支）、`[关卡100] cv：优化卡片收集`、`[chore] 更新构建脚本`（无产品代号的通用变更）。

## 多仓库顺序

"全部提交"时依次提交：`docs/` 子项目、`vscode-extensions/` 子项目、主项目。

## 构建产物

`build_local_app.sh` 产生的文件不提交，只提交源码修改：

- `res_*/flavor/index.html`
- `res_*/flavor/main*.css`
- `res_*/flavor/project.json`
- `res_*/flavor/js_src/common/util/Config.js`
- `res_*/resource_list/**/*.json`

`res_*/resource_dirs.json` 是核心配置，不得按文件名整体排除；功能相关的改动纳入明确的任务范围，构建验证的临时环境修改按 hunk 恢复。
