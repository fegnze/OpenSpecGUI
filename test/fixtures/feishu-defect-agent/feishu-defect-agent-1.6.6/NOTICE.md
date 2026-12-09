# 来源与运行条件

源自 `fegnze/my-space@bb39a55` 的 `skills/feishu-defect-agent`。1.6.0 合入 `fegnze/my-space@4c6d4f2` 的飞书短签名实现。此 Skill 由 Agent Workbench 仓库维护和发布。许可见本目录的 [LICENSE](LICENSE)。

在工作台按 Git 工作树和宿主选用本 Skill。运行使用工作台内置的 Node、当前设备的 Git 和在工作台安装或检查的官方 Meegle CLI。个人 Meegle 授权用于访问飞书项目。飞书应用的消息权限、机器人是否在 QA 群中及收件人映射决定消息通道能否使用。

排查模式会按用户选定的目标写回缺陷结论。直接修复模式另外依赖绑定工程提供的验证、提交、推送、发布和复核入口及权限，按该工程约定处理交接文档。每个执行环境使用自己的授权与交付工具。
