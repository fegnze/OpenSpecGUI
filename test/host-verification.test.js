'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { readHostVerification } = require('../src/main/host-verification');

async function fixture(t) {
    const userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'host-verification-'));
    t.after(() => fs.rm(userDataPath, { recursive: true, force: true }));
    const project = { id: 'project-a', rootPath: path.join(userDataPath, 'project-a') };
    const dir = path.join(userDataPath, 'host-integration', 'receipts', project.id);
    const baseTime = Date.now() - 60_000;
    async function write(host, event, offset, data = {}) {
        const timestamp = baseTime + offset;
        const file = path.join(dir, host, timestamp + '-' + randomUUID() + '.json');
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, JSON.stringify({ schema: 1, checkVersion: '1.0.0',
            host, event, root: project.rootPath, projectId: project.id, timestamp: new Date(timestamp).toISOString(),
            decision: 'skipped', reason: '此工作树和宿主没有生效绑定', bindings: [], ...data }), { mode: 0o600 });
        return file;
    }
    return { write, userDataPath, project, baseTime, dir, read: sinceByHost => readHostVerification({ userDataPath, project, sinceByHost }) };
}

test('从既有回执分别取得三个宿主最新的原生事件，只向界面提供摘要，并按接入时间过滤', async t => {
    const f = await fixture(t);
    await f.write('dsh', 'tools.guard', 10);
    await f.write('dsh', 'system-prompt/assemble', 20);
    await f.write('dsh', 'system-prompt/assemble', 30, { decision: 'error', reason: '读取失败' });
    await f.write('codex', 'SessionStart', 40, { decision: 'context', bindings: [{ id: 'rule', version: '1.0.0' }] });
    await f.write('claude', 'PreToolUse', 50, { decision: 'deny' });
    const observed = await f.read();
    assert.deepEqual(observed.dsh['system-prompt/assemble'], {
        timestamp: new Date(f.baseTime + 30).toISOString(), decision: 'error', reason: '读取失败'
    });
    assert.equal(observed.dsh['tools.guard'].decision, 'skipped');
    assert.equal(observed.codex.SessionStart.decision, 'context');
    assert.equal(observed.claude.PreToolUse.decision, 'deny');
    const changed = await f.read({ dsh: new Date(f.baseTime + 21).toISOString(), claude: f.baseTime + 51, codex: 'unknown' });
    assert.deepEqual(changed, { codex: {}, claude: {}, dsh: { 'system-prompt/assemble': observed.dsh['system-prompt/assemble'] } });
    await f.write('dsh', 'tools.guard', 60, { decision: 'pass' });
    assert.equal((await f.read()).dsh['tools.guard'].decision, 'pass');
});

test('拒绝跨工作树、错宿主、非可用版本、事件结果不配对和错误时间的回执', async t => {
    const f = await fixture(t);
    const overrides = [
        { root: path.join(f.userDataPath, 'different') }, { projectId: 'different' }, { host: 'claude' },
        { schema: 2 }, { checkVersion: '2.0.0' }, { event: 'PreToolUse' }, { decision: 'context' }, { bindings: null },
        { timestamp: '2000-01-01T00:00:00.000Z' }
    ];
    for (const [index, data] of overrides.entries()) { await f.write('dsh', 'tools.guard', index + 1, data); }
    await f.write('dsh', 'tools.guard', 3_600_000);
    const broken = await f.write('dsh', 'tools.guard', 100);
    await fs.writeFile(broken, '{');
    assert.deepEqual(await f.read(), { codex: {}, claude: {}, dsh: {} });
});

test('宿主目录尚未生成时无证据，新文件无权读取时将该宿主标为待核对', async t => {
    const f = await fixture(t);
    assert.deepEqual(await f.read(), { codex: {}, claude: {}, dsh: {} });
    const older = await f.write('dsh', 'tools.guard', 10);
    await f.write('dsh', 'system-prompt/assemble', 20);
    assert.equal((await f.read()).dsh['tools.guard'].decision, 'skipped');
    const blocked = await f.write('dsh', 'tools.guard', 15);
    const canonicalBlocked = await fs.realpath(blocked);
    const open = fs.open;
    t.mock.method(fs, 'open', async (file, ...options) => {
        if (file === canonicalBlocked) { throw Object.assign(new Error('fixture'), { code: 'EACCES' }); }
        return open(file, ...options);
    });
    assert.deepEqual(await f.read(), { codex: {}, claude: {}, dsh: null });
    assert.equal(await fs.stat(older).then(info => info.isFile()), true);
});

test('目录或回执替换后丢弃旧缓存，忽略软链接指向的回执', async t => {
    const f = await fixture(t);
    const file = await f.write('dsh', 'tools.guard', 10);
    assert.equal((await f.read()).dsh['tools.guard'].decision, 'skipped');
    const saved = path.join(f.userDataPath, 'saved.json');
    await fs.rename(file, saved);
    await fs.symlink(saved, file);
    assert.deepEqual((await f.read()).dsh, {});
    await fs.unlink(file);
    await fs.rename(saved, file);
    const dir = path.join(f.dir, 'dsh');
    const moved = path.join(f.userDataPath, 'moved');
    await fs.rename(dir, moved);
    await fs.symlink(moved, dir);
    assert.deepEqual((await f.read()).dsh, {});
    assert.deepEqual(await readHostVerification({ userDataPath: f.userDataPath, project: { ...f.project, id: '../another' } }),
        { codex: {}, claude: {}, dsh: {} });
});

test('工具检查明确超时可见于最近触发摘要', async t => {
    const f = await fixture(t);
    await f.write('claude', 'PreToolUse', 1, { decision: 'timeout', reason: '路径检查超时' });
    assert.equal((await f.read()).claude.PreToolUse.decision, 'timeout');
});
