'use strict';

/**
 * 工作台统一维护的 OpenSpec 团队基线。CLI 与官方 Skills 安装到成员本机全局，
 * 项目不再锁定自己的 OpenSpec 版本。升级时同步修改团队 OPSX 手册中的版本说明。
 */
module.exports = Object.freeze({
    packageName: '@fission-ai/openspec',
    version: '2.2.0',
    node: '>=22.20.0',
    tools: Object.freeze(['claude', 'codex', 'dsh']),
    skills: Object.freeze(['openspec', 'openspec-propose', 'openspec-explore', 'openspec-apply-change',
        'openspec-update-change', 'openspec-sync-specs', 'openspec-archive-change'])
});
