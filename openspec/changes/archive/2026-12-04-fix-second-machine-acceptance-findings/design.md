# Design

1. **清单**：setup 在写 active.json 时遍历修订目录（不含 snapshot.json），记录相对路径与摘要；桥接器原本就按该清单核验，缺失导致 DSH 路径失败，Codex 和 Claude 走各自入口不受影响。
2. **CLI 选择**：项目是否声明依赖由 package.json 判断；未声明时忽略 node_modules 里的残留。声明了依赖的项目行为不变。
3. **语言检查白名单**：按内容摘要放行已核对的版本，新增 classic_vegas 上迁移提交的版本。
4. **摘要比较**：只在其余检查都通过后比较，避免掩盖更具体的状态。Claude Code 的 CV 工具列表超时未能复现（服务端 tools/list 约 1.8 秒，131KB），暂不修改。
