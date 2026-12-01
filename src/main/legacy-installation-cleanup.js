'use strict';

/**
 * 清除已迁到提示词模式的能力在旧安装台账中的条目。宿主文件中的旧痕迹由各能力的升级提示词迁移，这里不改动宿主文件。
 * 标为 keepInstallations 的能力沿用旧安装结构，不在此清除。
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

async function directories(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') { return []; }
        throw error;
    });
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
}

async function purgeCapabilities(roots, ids) {
    const removed = [];
    for (const root of roots) {
        for (const scope of await directories(root)) {
            for (const host of await directories(path.join(root, scope))) {
                const present = await directories(path.join(root, scope, host));
                for (const id of ids) {
                    if (!ID.test(id) || !present.includes(id)) { continue; }
                    const target = path.join(root, scope, host, id);
                    await fs.rm(target, { recursive: true, force: true });
                    removed.push(target);
                }
            }
        }
    }
    return removed;
}

module.exports = { purgeCapabilities };
