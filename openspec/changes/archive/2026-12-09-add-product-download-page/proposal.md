# Proposal: 产品下载介绍页

## Why

下载链接带版本号、散在研讨会文档里，新成员没有固定入口，也没有地方说明首次安装要清除隔离属性、之后如何更新。

## What Changes

- 新增 site/index.html：团队内部使用的产品下载介绍页，包含定位、两个架构的下载、首次安装、支持的宿主、能力清单、更新记录和常见问题。
- 下载链接、版本、包大小、更新说明在页面打开时读取发布索引，始终指向最新版；读取失败保留页面内的默认链接，索引里出现非发布站点的地址时忽略。
- 能力清单由脚本根据能力声明生成，测试保证页面与声明一致。
- 页面只限内部使用，放在本仓库，不对外发布。

## Capabilities

### New Capabilities

### Modified Capabilities

- release-packaging: 内部分发入口页。

## Impact

新增 site/、scripts/build-site.js、test/site-page.test.js 和 npm 脚本 site:build；不影响应用本身与发行流程。
