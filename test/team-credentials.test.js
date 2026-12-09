'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { publishWorkbenchHome } = require('../src/main/workbench-home');
const { writeCredentials, readGoogleClient, GOOGLE_CLIENT_ID } = require('../scripts/package-team-credentials');
const cvVersion = require('../src/capabilities/mcp/cv-test1/capability.json').version;
const googleVersion = require('../src/capabilities/tools/google-drive/capability.json').version;

async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return (await Promise.all(entries.map(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))).flat();
}

test('随包团队凭据发布到能力资源目录，仅本人可读，且不出现在提示词和索引中', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-team-cred-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'src');
    await fs.cp(path.join(__dirname, '..', 'src', 'capabilities'), path.join(source, 'capabilities'), { recursive: true });
    await fs.rm(path.join(source, 'capabilities', 'team-credentials'), { recursive: true, force: true });
    await fs.cp(path.join(__dirname, '..', 'src', 'main'), path.join(source, 'main'), { recursive: true });
    const token = 'fixture-team-token-0123456789abcdef';
    const secret = 'fixture-google-client-secret';
    await writeCredentials(dir, { cvToken: token, googleClient: { installed: { client_id: GOOGLE_CLIENT_ID, project_id: 'team-project', client_secret: secret } } });
    const home = path.join(dir, '.agent-workbench');
    await publishWorkbenchHome({ catalogRoot: path.join(source, 'capabilities'), home });
    const tokenFile = path.join(home, 'catalog', 'cv-test1', cvVersion, 'assets', 'private', 'team-token.json');
    const clientFile = path.join(home, 'catalog', 'google-drive', googleVersion, 'assets', 'private', 'client_secret.json');
    assert.equal(JSON.parse(await fs.readFile(tokenFile, 'utf8')).token, token);
    assert.equal(JSON.parse(await fs.readFile(clientFile, 'utf8')).installed.client_secret, secret);
    assert.equal((await fs.stat(tokenFile)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(clientFile)).mode & 0o777, 0o600);
    for (const file of await walk(home)) {
        if (file.includes(path.sep + 'private' + path.sep)) { continue; }
        const text = await fs.readFile(file, 'utf8');
        assert.ok(!text.includes(token) && !text.includes(secret), path.relative(home, file) + ' 不得包含团队凭据');
    }
});

test('未打包团队凭据时照常发布，Google 客户端文件需匹配团队 Client ID', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-team-cred-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, '.agent-workbench');
    const source = path.join(dir, 'src', 'capabilities');
    await fs.cp(path.join(__dirname, '..', 'src', 'capabilities'), source, { recursive: true });
    await fs.cp(path.join(__dirname, '..', 'src', 'main'), path.join(dir, 'src', 'main'), { recursive: true });
    await fs.rm(path.join(source, 'team-credentials'), { recursive: true, force: true });
    await publishWorkbenchHome({ catalogRoot: source, home });
    await assert.rejects(fs.access(path.join(home, 'catalog', 'cv-test1', cvVersion, 'assets', 'private')));
    const other = path.join(dir, 'other.json');
    await fs.writeFile(other, JSON.stringify({ installed: { client_id: 'someone-else', client_secret: 'x' } }));
    assert.equal(await readGoogleClient({ file: other }), null);
});
test('Google 客户端缺少 project_id 时不打包', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-team-cred-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'client.json');
    await fs.writeFile(file, JSON.stringify({ installed: { client_id: GOOGLE_CLIENT_ID, client_secret: 'x' } }));
    assert.equal(await readGoogleClient({ file }), null);
    await fs.writeFile(file, JSON.stringify({ installed: { client_id: GOOGLE_CLIENT_ID, project_id: 'p', client_secret: 'x' } }));
    assert.equal((await readGoogleClient({ file })).installed.project_id, 'p');
});
