# 飞书缺陷 Agent · 解除（{{host.name}}）

你正在 {{host.name}} 中解除 Agent Workbench 的 Skill「{{capability.name}}」。运行记录会保留，以后重新接入可继续原任务。

## 目标状态

- T1：当前工作树不再为 {{host.name}} 提供飞书缺陷启动工具。

## 步骤

1. 在工作树中运行 `node "{{capability.dir}}/assets/kit/feishu-defect-setup.cjs" remove --host {{host.id}} --worktree "<工作树路径>"`。
2. 其他工作树或宿主仍在使用时，保留用户级 Skills 目录中的 feishu-defect-agent。

## 验证

- V1（T1）：setup 输出 removed:true，并写明登记的移除结果。
