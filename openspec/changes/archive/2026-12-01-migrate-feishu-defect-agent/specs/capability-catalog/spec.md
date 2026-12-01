## ADDED Requirements

### Requirement: 声明可从应用源码打包文件
能力声明 SHALL 可以列出从应用源码（`main/` 或 `capabilities/` 下）打包的文件或目录及其在资源目录中的位置。工作台 MUST 原样发布并计入能力摘要；标为可选且不存在的项 SHALL 跳过，其余不存在的项 MUST 阻止发布。

#### Scenario: 发布带运行时的能力
- **WHEN** 能力声明打包运行时文件和 Skill 目录
- **THEN** 主目录中该能力版本的资源目录包含与源码一致的文件

#### Scenario: 可选项不存在
- **WHEN** 开发环境中缺少打包时才生成的收件人映射
- **THEN** 发布照常完成，资源目录中没有该文件
