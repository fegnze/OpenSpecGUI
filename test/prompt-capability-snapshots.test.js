'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { publishWorkbenchHome } = require('../src/main/workbench-home');

const catalogRoot = path.join(__dirname, '..', 'src', 'capabilities');
const snapshotRoot = path.join(__dirname, 'fixtures', 'prompt-snapshots');
const update = process.env.UPDATE_SNAPSHOTS === '1';

async function published(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-snapshots-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, '.agent-workbench');
    const result = await publishWorkbenchHome({ catalogRoot, home, displayHome: '~/.agent-workbench' });
    return { home, result };
}

async function compare(name, actual) {
    const file = path.join(snapshotRoot, name);
    if (update) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, actual);
        return;
    }
    assert.equal(actual, await fs.readFile(file, 'utf8'), name + ' 与快照不一致，确认后用 UPDATE_SNAPSHOTS=1 更新');
}

function normalize(text, home) {
    return text.split(home).join('<WORKBENCH_HOME>').replace(/[0-9a-f]{64}/g, '<DIGEST>')
        .replace(/Agent Workbench \d+\.\d+\.\d+/g, 'Agent Workbench <APP_VERSION>')
        .replace(/workbenchVersion 不是 \d+\.\d+\.\d+/g, 'workbenchVersion 不是 <APP_VERSION>');
}

test('随包 prompt 能力的提示词和区块与快照一致', async t => {
    const { home, result } = await published(t);
    for (const { declaration } of result.capabilities) {
        const versionDir = path.join(home, 'catalog', declaration.id, declaration.version);
        for (const host of Object.keys(declaration.hosts)) {
            for (const operation of ['access', 'upgrade', 'remove']) {
                const text = await fs.readFile(path.join(versionDir, 'prompts', host, operation + '.md'), 'utf8');
                assert.doesNotMatch(text, /Bearer (?!<令牌>)\S/, declaration.id + ' 提示词不得包含令牌值');
                await compare(path.join(declaration.id, host, operation + '.md'), normalize(text, home));
            }
            if (declaration.block) {
                const block = await fs.readFile(path.join(versionDir, 'blocks', host + '.md'), 'utf8');
                await compare(path.join(declaration.id, host, 'block.md'), normalize(block, home));
            }
        }
    }
});

test('本机接入为三个宿主生成各自的入口区块', async t => {
    const { home } = await published(t);
    const hosts = require('../src/capabilities/hosts.json');
    for (const [host, info] of Object.entries(hosts)) {
        const dir = path.join(home, 'catalog', 'workbench-access', '1.2.0');
        const access = await fs.readFile(path.join(dir, 'prompts', host, 'access.md'), 'utf8');
        assert.ok(access.includes(info.contextFile), host + ' 提示词写明全局上下文文档');
        assert.ok(access.includes('<!-- agent-workbench:workbench-access:begin v=1.2.0 -->'));
        assert.ok(access.includes('~/.agent-workbench/catalog/index.json'));
        assert.ok(!access.includes(home), host + ' 提示词不含主目录的绝对路径');
        assert.ok(!access.includes(os.homedir()), host + ' 提示词不含用户目录');
        assert.ok(access.includes('prompts/' + host + '/access.md'));
        assert.ok(access.includes('~/.agent-workbench/records/' + host + '/_access.json'));
        assert.match(access, /优先级：/);
    }
});

test('同步提示词与快照一致，索引给出记录文件名', async t => {
    const { home } = await published(t);
    for (const host of ['codex', 'claude', 'dsh']) {
        const dir = path.join(home, 'catalog', 'workbench-access', '1.2.0', 'prompts', host);
        for (const operation of ['access', 'upgrade']) {
            const text = await fs.readFile(path.join(dir, operation + '.md'), 'utf8');
            assert.ok(text.indexOf('## 汇报本机入口（必做）') < text.indexOf('# 同步当前项目的能力'), host + operation);
            assert.match(text, /跳过 .workbench-access.（刚刚已处理）/);
        }
        assert.doesNotMatch(await fs.readFile(path.join(dir, 'remove.md'), 'utf8'), /同步当前项目的能力/);
    }
    const hosts = require('../src/capabilities/hosts.json');
    for (const [host, info] of Object.entries(hosts)) {
        const text = await fs.readFile(path.join(home, 'catalog', 'sync', host + '.md'), 'utf8');
        await compare(path.join('_sync', host + '.md'), normalize(text, home));
        assert.ok(text.includes('hosts 包含 ' + '`' + host + '`'));
        assert.ok(text.includes(info.contextFile));
        assert.ok(text.includes('~/.agent-workbench/records/' + host));
    }
    await compare(path.join('_sync', 'all.md'), normalize(await fs.readFile(path.join(home, 'catalog', 'sync', 'all.md'), 'utf8'), home));
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    const access = index.capabilities.find(item => item.id === 'workbench-access');
    assert.deepEqual(access.recordFiles, { '*': '_access.json' });
    const pilot = index.capabilities.find(item => item.id === 'openspec-driven-development');
    assert.match(pilot.recordFiles['github.com/luckyzen/worldtourcasino'], /^openspec-driven-development@[0-9a-f]{12}\.json$/);
    const block = await fs.readFile(path.join(home, 'catalog', 'workbench-access', access.version, 'blocks', 'claude.md'), 'utf8');
    assert.ok(block.includes('~/.agent-workbench/catalog/sync/claude.md'));
});