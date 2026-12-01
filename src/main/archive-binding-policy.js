'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { normalizeRepository } = require('../core/capability-declaration');

const id = 'archive-synced-specs';
const defaultCatalogRoot = path.resolve(__dirname, '../capabilities');

function gitOrigin(root) {
    return new Promise(resolve => {
        execFile('git', ['-C', root, 'remote', 'get-url', 'origin'], { timeout: 3000, windowsHide: true },
            (error, stdout) => resolve(error ? '' : normalizeRepository(String(stdout).trim())));
    });
}

/** 读取随包目录中「归档前同步」能力的作用范围；不是 prompt 能力或读不到时返回 null。 */
function syncScope(catalogRoot) {
    try {
        const entries = JSON.parse(fs.readFileSync(path.join(catalogRoot, 'catalog.json'), 'utf8'));
        const entry = entries.find(item => item.id === id && item.delivery === 'prompt');
        if (!entry) { return null; }
        const declaration = JSON.parse(fs.readFileSync(path.join(catalogRoot, entry.source), 'utf8'));
        return declaration.scope;
    } catch { return null; }
}

/**
 * 归档前是否必须先同步增量规范，由工作台「归档前同步」能力的作用范围决定，
 * 与成员是否接入这项能力无关。桌面归档与受控 Agent 归档读取同一结果。
 * 第一个参数为兼容旧调用保留，不再读取用户数据。
 */
async function readArchivePolicy(_userDataPath, root, { catalogRoot = defaultCatalogRoot, readOrigin = gitOrigin } = {}) {
    const scope = syncScope(catalogRoot);
    if (!scope) { return { requireSyncedSpecs: false }; }
    if (scope.type === 'generic') { return { requireSyncedSpecs: true }; }
    const repository = await readOrigin(root);
    const repositories = (scope.repositories || []).map(normalizeRepository);
    return { requireSyncedSpecs: Boolean(repository) && repositories.includes(repository) };
}

module.exports = { readArchivePolicy };
