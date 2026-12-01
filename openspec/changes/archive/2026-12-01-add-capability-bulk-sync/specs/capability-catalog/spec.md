## ADDED Requirements

### Requirement: 能力索引给出本机记录文件名
能力索引中的每项能力 SHALL 给出本机记录的文件名：通用能力给出一个文件名，绑定仓库的能力按仓库标识分别给出。Agent MUST 能据此直接定位记录，无需自行计算。

#### Scenario: 查找绑定仓库能力的记录
- **WHEN** Agent 需要判断某项绑定 WorldTourCasino 的能力在本宿主是否已接入
- **THEN** 它从索引中取得该仓库对应的记录文件名，到本宿主的记录目录中读取
