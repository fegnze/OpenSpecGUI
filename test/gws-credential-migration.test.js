'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { migrateGwsCredentials } = require('../src/main/gws-credential-migration');

async function setup(t, entries) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-gws-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const root = path.join(dir, 'vault');
    await fs.mkdir(root);
    let time = 1000;
    for (const name of Object.keys(entries)) {
        const file = path.join(root, name + '.enc.json');
        await fs.writeFile(file, '{}');
        time += 1000;
        await fs.utimes(file, time, time);
    }
    const createVault = () => ({ root, read: async reference => {
        if (entries[reference] instanceof Error) { throw entries[reference]; }
        return entries[reference];
    } });
    return { configDir: path.join(dir, 'gws'), createVault };
}

const drive = (token, scopes = ['https://www.googleapis.com/auth/drive']) => ({ provider: 'google-drive', clientId: 'id', clientSecret: 'secret', refreshToken: token, grantedScopes: scopes });

test('转存最近一条具备 Drive 读写权限的 Google 授权，文件仅本人可读', async t => {
    const { configDir, createVault } = await setup(t, {
        'document-a': drive('old'), 'document-b': drive('meta', ['https://www.googleapis.com/auth/drive.metadata.readonly']),
        'document-c': new Error('locked'), 'document-d': { provider: 'feishu', refreshToken: 'x', grantedScopes: [] }, 'document-e': drive('latest')
    });
    assert.equal(await migrateGwsCredentials({ configDir, createVault }), 'migrated');
    const file = path.join(configDir, 'credentials.json');
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { type: 'authorized_user', client_id: 'id', client_secret: 'secret', refresh_token: 'latest' });
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test('已有 gws 凭据或没有合格条目时不写入', async t => {
    const { configDir, createVault } = await setup(t, { 'document-a': drive('token') });
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(configDir, 'credentials.enc'), 'x');
    assert.equal(await migrateGwsCredentials({ configDir, createVault }), 'present');
    await assert.rejects(fs.access(path.join(configDir, 'credentials.json')));
    const empty = await setup(t, { 'document-a': drive('m', ['https://www.googleapis.com/auth/drive.metadata.readonly']) });
    assert.equal(await migrateGwsCredentials(empty), 'none');
    assert.equal(await migrateGwsCredentials({ configDir: empty.configDir, createVault: () => ({ root: '/nonexistent', read: async () => null }) }), 'none');
});
