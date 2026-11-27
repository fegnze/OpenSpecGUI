## MODIFIED Requirements

### Requirement: 提供专属且一致的产品标识
macOS 应用图标与应用内侧栏 SHALL 从用户指定的同一圆形徽章制作。macOS 应用图标 SHALL 使用带纵向渐变、微亮描边和柔和阴影的浅银灰圆角底板。侧栏标识 SHALL 使用透明背景。

#### Scenario: 在应用内部识别产品
- **WHEN** 用户在明暗主题的完整侧栏或最小窗口导航轨道中查看品牌位
- **THEN** 圆形徽章直接显示在侧栏背景上，外轮廓清晰可辨

#### Scenario: 启动打包应用
- **WHEN** 用户启动 arm64 或 x64 macOS 版本的 Agent Workbench
- **THEN** 应用包、Finder 和 Dock 显示浅银灰底板上的圆形徽章，窗口品牌区域显示同一幅徽章的透明版本

#### Scenario: 在系统界面显示 APPICON
- **WHEN** macOS 在 Dock、Finder 或应用切换器中绘制应用图标
- **THEN** 徽章完整居中显示，可见宽度约占银灰底板宽度的 90%，四周仍可见底板，底板与阴影以外使用透明像素
