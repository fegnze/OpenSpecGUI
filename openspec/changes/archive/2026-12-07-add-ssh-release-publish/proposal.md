# Proposal: 发行包通过 SSH 发布到打包机

## Why

应用内更新已经能检查、下载并安装，但发布只支持本机或已挂载的静态目录。团队的发行包托管在打包机的 ~/localResources/（由 nginx 以 HTTPS 和内网 HTTP 提供），发布机需要把两个架构的 ZIP 和索引直接推送过去，而不必挂载远端目录。

## What Changes

- 发布脚本把"本地目录"抽成存储后端，新增 SSH 后端：ZIP 先上传到临时名，在远端核对 SHA-256 后改名；通过线上 HTTPS 地址回读核对后，再逐架构原子替换 RELEASES.json；远端用 mkdir 加锁，同一时间只允许一个发布，中断后的锁需要人工确认清理。
- 新增环境变量 OPENSPEC_GUI_RELEASE_SSH（<ssh 别名>:<相对主目录的发布目录>），严格校验别名和路径；原有的本地目录发布不变。
- 文档说明打包机托管地址：HTTPS 基址用于应用内更新，内网 HTTP 地址只用于手动下载。

## Capabilities

### New Capabilities

### Modified Capabilities

- `release-packaging`: 发布到远端静态站点。

## Impact

scripts/mac-release.js、README 发行说明；新增发布测试。不改变应用本身，不需要重新打包应用。
