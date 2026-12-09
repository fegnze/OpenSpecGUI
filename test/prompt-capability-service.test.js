'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PromptCapabilityService } = require('../src/main/prompt-capability-service');
const { registerIpc } = require('../src/main/ipc');
const { recordFileName } = require('../src/core/capability-records');
const { execFileSync } = require('node:child_process');

const catalogRoot = path.join(__dirname, '..', 'src', 'capabilities');
const pilot = require('../src/capabilities/rules/openspec-driven-development/capability.json');
const WTC = 'github.com/luckyzen/worldtourcasino';

async function setup(t, { origin = WTC } = {}) {
    const homeDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-service-')));
    t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
    const bin = path.join(homeDir, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, 'openspec'), '#!/bin/sh\necho 2.2.0\n', { mode: 0o755 });
    const home = path.join(homeDir, '.agent-workbench');
    const state = { origin };
    // 已完成仓库迁移的工作树：远端主分支和当前分支都不锁定 OpenSpec。
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
    const seed = path.join(homeDir, 'seed');
    await fs.mkdir(seed);
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: seed, env });
    await fs.writeFile(path.join(seed, 'package.json'), JSON.stringify({ devDependencies: {} }));
    execFileSync('git', ['add', '-A'], { cwd: seed, env });
    execFileSync('git', ['commit', '-q', '-m', 'migrated'], { cwd: seed, env });
    execFileSync('git', ['clone', '-q', seed, 'wtc'], { cwd: homeDir, env });
    const root = path.join(homeDir, 'wtc');
    const service = new PromptCapabilityService({ catalogRoot, home, homeDir, pathValue: bin,
        getActive: () => ({ id: 'p', rootPath: root }), readOrigin: async () => state.origin, log: { error() {} } });
    await service.publish();
    pilotDigest = service.published.capabilities.find(item => item.declaration.id === pilot.id).digest;
    return { homeDir, home, service, state };
}

// 当前发布的试点能力摘要，由 setup 在发布后写入；记录需要带上它才会被判为已接入。
let pilotDigest = 'x';

function pilotRecord(overrides = {}) {
    return {
        schemaVersion: 1, capabilityId: pilot.id, capabilityVersion: pilot.version, digest: pilotDigest, host: 'codex',
        scope: { type: 'repository', repository: WTC, worktree: '/tmp/wtc' }, operation: 'upgrade', result: 'achieved',
        verification: ['T1', 'T2', 'T3', 'T4'].map((target, index) => ({ id: 'V' + (index + 1), target, passed: true, evidence: 'ok' })),
        placements: [{ type: 'context-block', path: '~/.codex/AGENTS.md', blockId: pilot.id }],
        reportedAt: new Date().toISOString(), ...overrides
    };
}

async function writeRecord(home, host, record, dir = host) {
    const file = path.join(home, 'records', dir, recordFileName(record.capabilityId, record.scope));
    await fs.writeFile(file, JSON.stringify(record));
}

async function writeContext(homeDir, text) {
    const file = path.join(homeDir, '.codex', 'AGENTS.md');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
}

async function pilotStatus(service, host = 'codex') {
    const list = await service.list();
    return list.capabilities.find(item => item.id === pilot.id).hosts[host];
}

test('列表区分本机接入与能力，并按记录、探测和旧区块判定状态', async t => {
    const { homeDir, home, service } = await setup(t);
    const list = await service.list();
    assert.equal(list.access.id, 'workbench-access');
    assert.deepEqual(list.hosts.map(host => host.id), ['codex', 'claude', 'dsh']);
    assert.equal(list.repository, WTC);
    const item = list.capabilities.find(entry => entry.id === pilot.id);
    assert.equal(item.applicable, true);
    assert.equal(item.hosts.codex.status, 'not-installed');
    assert.equal(item.hosts.codex.label, '未接入');

    await writeContext(homeDir, '<!-- agent-workbench:rule:openspec-driven-development-abc:begin -->\n旧\n<!-- agent-workbench:rule:openspec-driven-development-abc:end -->\n');
    assert.equal((await pilotStatus(service)).status, 'upgrade-available');

    await writeContext(homeDir, '<!-- agent-workbench:openspec-driven-development:begin v=2.1.0 -->\n新\n<!-- agent-workbench:openspec-driven-development:end -->\n');
    const unreported = await pilotStatus(service);
    assert.equal(unreported.status, 'not-installed');
    assert.match(unreported.reasons[0], /缺少汇报记录/);
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'openspec'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.agents', 'skills', 'openspec', 'SKILL.md'), 'x');
    await writeRecord(home, 'codex', pilotRecord());
    assert.equal((await pilotStatus(service)).status, 'achieved');

    await writeContext(homeDir, '# 已被手动删除\n');
    const abnormal = await pilotStatus(service);
    assert.equal(abnormal.status, 'abnormal');
    assert.ok(abnormal.reasons.some(reason => reason.includes('找不到区块')));
});

test('记录版本落后、未达成或格式无效时给出对应状态', async t => {
    const { homeDir, home, service } = await setup(t);
    await service.list();
    await writeContext(homeDir, '<!-- agent-workbench:openspec-driven-development:begin v=1.9.0 -->\n<!-- agent-workbench:openspec-driven-development:end -->\n');
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'openspec'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.agents', 'skills', 'openspec', 'SKILL.md'), 'x');
    await writeRecord(home, 'codex', pilotRecord({ capabilityVersion: '1.9.0' }));
    assert.equal((await pilotStatus(service)).status, 'upgrade-available');
    await writeRecord(home, 'codex', pilotRecord({ result: 'not-achieved', reason: 'Node.js 过旧',
        verification: [{ id: 'V1', target: 'T1', passed: false, evidence: 'node 20' }] }));
    const failed = await pilotStatus(service);
    assert.equal(failed.status, 'not-achieved');
    assert.equal(failed.reasons[0], 'Node.js 过旧');
    await writeRecord(home, 'codex', pilotRecord({ host: 'claude' }), 'codex');
    assert.equal((await pilotStatus(service)).status, 'abnormal');
    await fs.writeFile(path.join(home, 'records', 'codex', recordFileName(pilot.id, { type: 'repository', repository: WTC })), '{');
    assert.equal((await pilotStatus(service)).status, 'abnormal');
});

test('当前仓库不在能力作用范围内时各宿主都显示无需接入，不读取其他仓库的记录', async t => {
    const { home, service } = await setup(t, { origin: 'github.com/other/repo' });
    // 即使存在绑定仓库的记录，也不会在其他项目里显示成已接入。
    await writeRecord(home, 'codex', pilotRecord());
    const item = (await service.list()).capabilities.find(entry => entry.id === pilot.id);
    assert.equal(item.applicable, false);
    for (const host of ['codex', 'claude', 'dsh']) {
        assert.equal(item.hosts[host].status, 'not-applicable');
        assert.equal(item.hosts[host].label, '无需接入');
    }
    const generic = (await service.list()).capabilities.find(entry => entry.id === 'portable-paths');
    assert.equal(generic.applicable, true);
    assert.notEqual(generic.hosts.codex.status, 'not-applicable');
});

test('详情返回目标状态与验证标准，提示词与主目录内容一致', async t => {
    const { home, service } = await setup(t);
    const detail = await service.detail({ id: pilot.id });
    assert.deepEqual(detail.targetStates.map(item => item.id), ['T1', 'T2', 'T3', 'T4']);
    assert.deepEqual(detail.verification.find(item => item.id === 'V3').hosts, ['claude']);
    const { text } = await service.prompt({ id: pilot.id, host: 'dsh', operation: 'upgrade' });
    assert.equal(text, await fs.readFile(path.join(home, 'catalog', pilot.id, pilot.version, 'prompts', 'dsh', 'upgrade.md'), 'utf8'));
    await assert.rejects(service.prompt({ id: pilot.id, host: 'other', operation: 'access' }), /宿主无效/);
    await assert.rejects(service.prompt({ id: '../etc', host: 'codex', operation: 'access' }), /能力 ID 无效/);
    await assert.rejects(service.detail({ id: 'missing-capability' }), /找不到能力/);
});

test('发布失败时保留上一份主目录并报告原因', async t => {
    const { home, service } = await setup(t);
    await service.list();
    const index = await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8');
    const broken = new PromptCapabilityService({ catalogRoot: path.join(home, 'missing'), home, log: { error() {} } });
    await broken.publish();
    assert.match(broken.publishError, /ENOENT/);
    assert.equal(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'), index);
    await assert.rejects(broken.list(), /ENOENT/);
});

test('IPC 只接受能力 ID、宿主和操作，拒绝伪造路径和不受信任的来源', async t => {
    const { service } = await setup(t);
    const handlers = new Map();
    let copied = '';
    const sender = {};
    const window = { isDestroyed: () => false, webContents: sender };
    registerIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        dialog: {}, clipboard: { writeText: value => { copied = value; } },
        service: { registry: {} }, promptCapabilities: service, windowProvider: () => window
    });
    const event = { sender };
    assert.ok(handlers.has('prompt-capabilities:list'));
    assert.throws(() => handlers.get('prompt-capabilities:prompt')(event, { id: pilot.id, host: 'codex', operation: 'access', path: '/etc/passwd' }),
        /未支持字段：path/);
    assert.throws(() => handlers.get('prompt-capabilities:detail')(event, { id: '../../x' }), /格式无效/);
    assert.throws(() => handlers.get('prompt-capabilities:prompt')(event, { id: pilot.id, host: 'zsh', operation: 'access' }), /格式无效/);
    assert.throws(() => handlers.get('prompt-capabilities:list')({ sender: {} }, {}), /来源无效/);
    assert.equal(handlers.has('prompt-capabilities:copy-sync'), false);
    const result = await handlers.get('prompt-capabilities:copy')(event, { id: pilot.id, host: 'claude', operation: 'access' });
    assert.equal(result.ok, true);
    assert.equal(copied, (await service.prompt({ id: pilot.id, host: 'claude', operation: 'access' })).text);
});
test('Agent 写入记录后通知已打开的工作台刷新', async t => {
    const { home, service } = await setup(t);
    await service.list();
    let calls = 0;
    const changed = new Promise(resolve => {
        const stop = service.watchRecords(() => { calls += 1; stop(); resolve(); }, { delay: 50 });
        t.after(stop);
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    await writeRecord(home, 'codex', pilotRecord());
    await Promise.race([changed, new Promise((_, reject) => setTimeout(() => reject(new Error('没有收到记录变化通知')), 3000))]);
    assert.equal(calls, 1);
});

test('版本相同但记录摘要与当前能力内容不同时显示待升级', async t => {
    const { homeDir, home, service } = await setup(t);
    await writeContext(homeDir, '<!-- agent-workbench:openspec-driven-development:begin v=2.1.0 -->\n新\n<!-- agent-workbench:openspec-driven-development:end -->\n');
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'openspec'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.agents', 'skills', 'openspec', 'SKILL.md'), 'x');
    await writeRecord(home, 'codex', pilotRecord());
    assert.equal((await pilotStatus(service)).status, 'achieved');
    await writeRecord(home, 'codex', pilotRecord({ digest: 'older-digest' }));
    const stale = await pilotStatus(service);
    assert.equal(stale.status, 'upgrade-available');
    assert.match(stale.reasons[0], /能力内容已更新/);
});

test('一键接入 / 升级提示词来自已发布的主目录', async t => {
    const { home, service } = await setup(t);
    const { text } = await service.promptAll();
    assert.equal(text, await fs.readFile(path.join(home, 'catalog', 'sync', 'all.md'), 'utf8'));
    assert.match(text, /# 一键接入 \/ 升级 Agent Workbench/);
});

test('MCP 能力有记录但宿主配置已移除时判定为异常，防止假绿', async t => {
    const { homeDir, home, service } = await setup(t);
    await service.list();
    const cv = require('../src/capabilities/mcp/cv-test1/capability.json');
    const cvDigest = service.published.capabilities.find(item => item.declaration.id === cv.id).digest;
    const codexToml = path.join(homeDir, '.codex', 'config.toml');
    await fs.mkdir(path.dirname(codexToml), { recursive: true });
    await fs.writeFile(codexToml, `[mcp_servers.cv-test1]\nurl = "${cv.params.endpoint}"\n`);
    await writeRecord(home, 'codex', {
        schemaVersion: 1, capabilityId: cv.id, capabilityVersion: cv.version, digest: cvDigest, host: 'codex',
        scope: { type: 'repository', repository: WTC, worktree: '/tmp/wtc' }, operation: 'access', result: 'achieved',
        verification: ['T1', 'T2', 'T3'].map((target, index) => ({ id: 'V' + (index + 1), target, passed: true, evidence: 'ok' })),
        placements: [{ type: 'mcp-server', path: '~/.codex/config.toml' }],
        reportedAt: new Date().toISOString()
    });
    const listOk = await service.list();
    assert.equal(listOk.capabilities.find(item => item.id === cv.id).hosts.codex.status, 'achieved');

    await fs.writeFile(codexToml, '# 已被用户删除\n');
    const listBroken = await service.list();
    const brokenState = listBroken.capabilities.find(item => item.id === cv.id).hosts.codex;
    assert.equal(brokenState.status, 'abnormal');
    assert.ok(brokenState.reasons.some(reason => reason.includes('找不到 MCP cv-test1')));
});
