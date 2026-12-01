# Design

## Decisions

1. **删除范围按可达性确定**：以主进程入口、preload，以及飞书缺陷能力包 `bundle` 声明的运行时文件为起点计算依赖闭包，闭包外的主进程模块删除（构建脚本仍使用的 `feishu-recipient-mapping` 保留）。
2. **保留的旧路径**：受控 Agent 归档入口依赖 `host-launcher` 与 `workbench-hook`，属于归档能力而非能力分发，保留并在启动时安装启动器。
3. **历史 Skill 版本**：`feishu-defect-agent-*` 历史版本是 Skill 内容并被 Skill 单元测试使用，本次不删除。
4. **台账清理**：`purgeCapabilities` 从 `AgentInstallation` 中移出为独立模块，行为不变（跳过 `keepInstallations`）。

## Risks / Trade-offs

- [成员机器上仍有旧版工作台登记的宿主文件] → 各能力的升级提示词已负责清理；本次不触碰宿主文件。
