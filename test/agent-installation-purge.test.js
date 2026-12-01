'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AgentInstallation } = require('../src/main/agent-installation');

test('清除已迁到提示词模式的能力在旧台账中的条目，其他能力保持不变', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-purge-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const userDataPath = path.join(dir, 'user-data');
    const installDataPath = path.join(dir, 'install-data');
    const installation = new AgentInstallation({ userDataPath, installDataPath, home: dir, capabilities: {}, hosts: {} });
    const entries = [];
    for (const root of [installation.root, installation.legacyRoot]) {
        for (const host of ['codex', 'dsh']) {
            for (const id of ['openspec-driven-development', 'portable-paths']) {
                const file = path.join(root, 'scope-a', host, id, 'active.json');
                await fs.mkdir(path.dirname(file), { recursive: true });
                await fs.writeFile(file, '{}');
                entries.push({ id, file });
            }
        }
    }
    const removed = await installation.purgeCapabilities(['openspec-driven-development', '../escape']);
    assert.equal(removed.length, 4);
    for (const { id, file } of entries) {
        const exists = await fs.access(file).then(() => true, () => false);
        assert.equal(exists, id !== 'openspec-driven-development', file);
    }
    assert.deepEqual(await installation.purgeCapabilities(['openspec-driven-development']), []);
});
