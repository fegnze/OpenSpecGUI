'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { migrateCvTeamToken } = require('../src/main/legacy-credential-migration');

async function vault(t, entries) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-vault-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    for (const name of Object.keys(entries)) { await fs.writeFile(path.join(root, name + '.enc.json'), '{}'); }
    return () => ({ root, read: async reference => {
        if (entries[reference] instanceof Error) { throw entries[reference]; }
        return entries[reference];
    } });
}

test('钥匙串已有团队令牌时不读取旧凭据库', async t => {
    let saved = null;
    const result = await migrateCvTeamToken({ readTeamToken: async () => 'team', createVault: await vault(t, { 'cv-a': { authorization: 'Bearer old' } }),
        save: async token => { saved = token; } });
    assert.equal(result, 'present');
    assert.equal(saved, null);
});

test('钥匙串没有令牌时转存旧凭据库中的 CV 令牌，跳过无法解密和格式不符的条目', async t => {
    let saved = null;
    const createVault = await vault(t, { 'cv-a': new Error('locked'), 'cv-b': { authorization: 'Token x' },
        'cv-c': { authorization: 'Bearer abc.DEF-123' }, 'document-x': { authorization: 'Bearer other' } });
    const result = await migrateCvTeamToken({ readTeamToken: async () => null, createVault, save: async token => { saved = token; } });
    assert.equal(result, 'migrated');
    assert.equal(saved, 'abc.DEF-123');
});

test('没有旧凭据库或没有 CV 条目时不写入', async t => {
    let saved = null;
    const empty = await vault(t, { 'document-x': { authorization: 'Bearer other' } });
    assert.equal(await migrateCvTeamToken({ readTeamToken: async () => null, createVault: empty, save: async token => { saved = token; } }), 'none');
    assert.equal(await migrateCvTeamToken({ readTeamToken: async () => null, createVault: () => ({ root: '/nonexistent/vault', read: async () => null }),
        save: async token => { saved = token; } }), 'none');
    assert.equal(saved, null);
});
