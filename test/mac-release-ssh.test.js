'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { distribute, sshStore, parseRemote } = require('../scripts/mac-release');

/** 用本地目录模拟远端主目录：脚本照原样交给 sh 运行，上传是文件复制。 */
function fakeRemote(home, { corruptUpload = false } = {}) {
    const exec = (host, args, { input }) => new Promise((resolve, reject) => {
        const child = spawn('/bin/sh', ['-s', '--', ...args], { cwd: home });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', part => { stdout += part; });
        child.stderr.on('data', part => { stderr += part; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, stdout, stderr }));
        child.stdin.end(input);
    });
    const upload = async (host, local, remote) => {
        const target = path.join(home, remote);
        await fs.copyFile(local, target);
        if (corruptUpload && !target.endsWith('.json.part')) { await fs.appendFile(target, 'x'); }
    };
    return { exec, upload };
}

const sha = text => crypto.createHash('sha256').update(text).digest('hex');

async function setup(t, options) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-ssh-release-'));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const home = path.join(temp, 'home');
    await fs.mkdir(home);
    const zips = arch => path.join(temp, arch + '.zip');
    for (const arch of ['arm64', 'x64']) { await fs.writeFile(zips(arch), 'zip-' + arch); }
    const dir = 'localResources/agent-workbench';
    const store = sshStore({ host: 'build-machine-1', dir, ...fakeRemote(home, options) });
    const config = { base: 'https://example.test/agent-workbench', notes: '说明' };
    const verify = async () => 'mapping';
    const remote = (...parts) => path.join(home, dir, ...parts);
    return { temp, home, store, config, verify, zips, remote, dir };
}

test('解析 OPENSPEC_GUI_RELEASE_SSH，拒绝绝对路径、上级目录和异常字符', () => {
    assert.deepEqual(parseRemote('build-machine-1:localResources/agent-workbench/'), { host: 'build-machine-1', dir: 'localResources/agent-workbench' });
    for (const bad of ['', 'host', 'host:', 'host:/abs/path', 'host:../up', 'host:a/../b', 'host:a b', 'host:a;rm -rf', '-oProxy:dir', 'ho st:dir', 'host:$(id)']) {
        assert.throws(() => parseRemote(bad), /OPENSPEC_GUI_RELEASE_SSH/, bad);
    }
});

test('通过 SSH 发布：两个架构的 ZIP 与索引到位，线上校验先于索引，临时文件和锁被清理', async t => {
    const { store, config, verify, zips, remote } = await setup(t);
    const seen = [];
    await distribute({ store, config, verify, version: '1.0.0', sourceZip: zips, checkDownload: async url => {
        // 校验线上 ZIP 时索引还没有切换。
        const relative = new URL(url).pathname.replace('/agent-workbench/', '');
        await assert.rejects(fs.stat(remote('darwin', url.includes('arm64') ? 'arm64' : 'x64', 'RELEASES.json')));
        seen.push(relative);
        return sha(await fs.readFile(remote(relative)));
    } });
    assert.deepEqual(seen.sort(), ['darwin/arm64/agent-workbench-1.0.0-darwin-arm64.zip', 'darwin/x64/agent-workbench-1.0.0-darwin-x64.zip']);
    for (const arch of ['arm64', 'x64']) {
        const index = JSON.parse(await fs.readFile(remote('darwin', arch, 'RELEASES.json'), 'utf8'));
        assert.equal(index.currentRelease, '1.0.0');
        assert.equal(index.releases[0].updateTo.sha256, sha('zip-' + arch));
        assert.equal(index.releases[0].updateTo.url, 'https://example.test/agent-workbench/darwin/' + arch + '/agent-workbench-1.0.0-darwin-' + arch + '.zip');
        assert.deepEqual((await fs.readdir(remote('darwin', arch))).sort(), ['RELEASES.json', 'agent-workbench-1.0.0-darwin-' + arch + '.zip']);
    }
    await assert.rejects(fs.stat(remote('.release-lock')));
});

test('SSH 发布可重试：同内容幂等，同版本不同内容被拒绝，更高版本已发布时被拒绝', async t => {
    const { store, config, verify, zips, remote } = await setup(t);
    const base = { store, config, verify, sourceZip: zips };
    await distribute({ ...base, version: '1.0.0' });
    await distribute({ ...base, version: '1.0.0' });
    await fs.writeFile(zips('arm64'), 'different');
    await assert.rejects(distribute({ ...base, version: '1.0.0' }), /已存在且内容不同|其他发行内容/);
    await fs.writeFile(zips('arm64'), 'zip-arm64');
    await distribute({ ...base, version: '1.1.0' });
    await assert.rejects(distribute({ ...base, version: '1.0.0' }), /更高版本/);
    assert.equal(JSON.parse(await fs.readFile(remote('darwin', 'x64', 'RELEASES.json'), 'utf8')).currentRelease, '1.1.0');
});

test('已有发布在进行时拒绝，且不会删除别人的锁；上传摘要不一致时删除临时文件且索引不变', async t => {
    const first = await setup(t);
    await fs.mkdir(first.remote('.release-lock'), { recursive: true });
    await assert.rejects(distribute({ store: first.store, config: first.config, verify: first.verify, version: '1.0.0', sourceZip: first.zips }), /已有发布在进行/);
    await fs.stat(first.remote('.release-lock'));

    const second = await setup(t, { corruptUpload: true });
    await assert.rejects(distribute({ store: second.store, config: second.config, verify: second.verify, version: '1.0.0', sourceZip: second.zips }), /摘要与本地不一致/);
    assert.deepEqual((await fs.readdir(second.remote('darwin', 'arm64'))), []);
    await assert.rejects(fs.stat(second.remote('.release-lock')));
});
