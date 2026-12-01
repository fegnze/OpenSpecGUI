'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readArchivePolicy } = require('../src/main/archive-binding-policy');

const origin = value => async () => value;

test('归档前同步由能力作用范围决定，与成员绑定无关', async () => {
    assert.deepEqual(await readArchivePolicy(null, '/repo', { readOrigin: origin('github.com/luckyzen/worldtourcasino') }), { requireSyncedSpecs: true });
    assert.deepEqual(await readArchivePolicy(null, '/repo', { readOrigin: origin('github.com/other/repo') }), { requireSyncedSpecs: false });
    assert.deepEqual(await readArchivePolicy(null, '/repo', { readOrigin: origin('') }), { requireSyncedSpecs: false });
});

test('能力不是提示词模式或目录不可读时不要求同步，通用作用范围始终要求', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-archive-policy-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    assert.deepEqual(await readArchivePolicy(null, '/repo', { catalogRoot: path.join(dir, 'missing'), readOrigin: origin('x') }), { requireSyncedSpecs: false });
    await fs.writeFile(path.join(dir, 'catalog.json'), JSON.stringify([{ id: 'archive-synced-specs', delivery: 'legacy', source: 'a.md' }]));
    assert.deepEqual(await readArchivePolicy(null, '/repo', { catalogRoot: dir, readOrigin: origin('x') }), { requireSyncedSpecs: false });
    await fs.writeFile(path.join(dir, 'catalog.json'), JSON.stringify([{ id: 'archive-synced-specs', delivery: 'prompt', source: 'c.json' }]));
    await fs.writeFile(path.join(dir, 'c.json'), JSON.stringify({ scope: { type: 'generic' } }));
    assert.deepEqual(await readArchivePolicy(null, '/repo', { catalogRoot: dir, readOrigin: origin('') }), { requireSyncedSpecs: true });
});
