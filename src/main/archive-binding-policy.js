'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const { readJson } = require('./local-config');
const hosts = ['codex', 'claude', 'dsh'];
const id = 'archive-synced-specs';

/** 同一工作树的归档会修改共享规范，两个归档入口读取同一条本机选择。 */
async function readArchivePolicy(userDataPath, root) {
    const worktree = createHash('sha256').update(root).digest('hex');
    const installations = await Promise.all(hosts.map(host =>
        readJson(path.join(userDataPath, 'agent-installations', worktree, host, id, 'active.json'), null)));
    for (const [index, record] of installations.entries()) {
        if (!record) { continue; }
        if (record.id !== id || record.root !== root || record.host !== hosts[index] ||
            (record.removed !== true && record.version !== '1.0.0')) {
            throw new Error('归档规则的本机安装记录无法核验，请在工作台检查接入。');
        }
    }
    if (installations.some(record => record && !record.removed)) { return { requireSyncedSpecs: true }; }
    const store = await readJson(path.join(userDataPath, 'capabilities', 'registry.json'), null);
    if (!store || store.schema === 1) { return { requireSyncedSpecs: false }; }
    if (store.schema !== 2 || !Array.isArray(store.bindings)) { throw new Error('无法核对归档规则，请检查本机能力登记。'); }
    const selected = store.bindings.filter(entry => entry?.root === root && entry.id === id && !entry.preparedOnly &&
        hosts.includes(entry.host) && !installations[hosts.indexOf(entry.host)]);
    if (selected.some(entry => entry.version !== '1.0.0')) { throw new Error('归档规则版本不受支持，请在工作台核对绑定。'); }
    return { requireSyncedSpecs: selected.length > 0 };
}

module.exports = { readArchivePolicy };
