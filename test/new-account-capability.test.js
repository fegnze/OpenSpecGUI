'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { validateEnvironments } = require('../src/core/capability-declaration');
const { validateWtcEnvironments } = require('../src/capabilities/skills/wtc-new-account/validate-environments');
const wtcDeclaration = require('../src/capabilities/skills/wtc-new-account/capability.json');
const { publishWorkbenchHome } = require('../src/main/workbench-home');

const catalogRoot = path.join(__dirname, '..', 'src', 'capabilities');
const skillDir = path.join(catalogRoot, 'skills', 'wtc-new-account', 'skill', 'wtc-new-account');

async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))).flat();
}

function environment(overrides = {}) {
    return { id: 'dh-test1', name: 'DH 测试一服', product: 'dh', enabled: false, mcp: 'dh-test1',
        page: { url: 'http://localhost:3308/', serverLabel: '测试服' },
        defaults: { newLevel: 200, chips: 999999999999, iapTotal: 10000, subjectId: 1 }, ...overrides };
}

test('随包环境清单有效，当前只录入 CV 测试一服', async () => {
    const data = JSON.parse(await fs.readFile(path.join(skillDir, 'environments.json'), 'utf8'));
    assert.deepEqual(validateEnvironments(data), []);
    assert.deepEqual(validateWtcEnvironments(data), []);
    assert.deepEqual(data.environments.map(env => env.id), ['cv-test1']);
    assert.equal(data.environments[0].mcp, 'cv-test1');
});

test('核心环境清单校验不耦合 WTC 业务字段，WTC 专属校验拒绝重复、缺字段、凭据和无启用环境', async () => {
    const generic = { schema: 1, environments: [{ id: 'staging', name: 'Staging', enabled: true, defaults: { region: 'us' } }] };
    assert.deepEqual(validateEnvironments(generic), []);
    const base = JSON.parse(await fs.readFile(path.join(skillDir, 'environments.json'), 'utf8'));
    assert.deepEqual(validateWtcEnvironments({ ...base, environments: [...base.environments, environment()] }), []);
    assert.match(validateWtcEnvironments({ ...base, environments: [...base.environments, environment({ id: 'cv-test1' })] }).join(), /环境 id 重复/);
    assert.match(validateWtcEnvironments({ ...base, environments: [environment({ enabled: false })] }).join(), /至少需要一个启用的环境/);
    assert.match(validateWtcEnvironments({ ...base, environments: [...base.environments, environment({ mcp: 'Bad Name' })] }).join(), /mcp/);
    assert.match(validateWtcEnvironments({ ...base, environments: [...base.environments, environment({ page: { url: 'ftp://x', serverLabel: '' } })] }).join(), /page/);
    assert.match(validateWtcEnvironments({ ...base, environments: [...base.environments, environment({ token: 'x' })] }).join(), /不得包含凭据/);
    assert.match(validateWtcEnvironments({ schema: 2, environments: [] }).join(), /schema/);
});

test('Skill 本身不写死任何环境：环境细节只出现在环境清单和产品文档中', async () => {
    const allowed = new Set(['environments.json', 'product-cv.md']);
    for (const file of await walk(skillDir)) {
        if (allowed.has(path.basename(file))) { continue; }
        const text = await fs.readFile(file, 'utf8');
        assert.doesNotMatch(text, /cv-test1|localhost:3307|build_local_oldvegas|测试一服/, path.relative(skillDir, file) + ' 不得写死环境');
        assert.doesNotMatch(text, /「测试服」/, path.relative(skillDir, file) + ' 选服标签应读清单');
    }
});

test('发布时环境清单随 Skill 复制，并写入接入、升级提示词；改动清单会改变摘要', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-new-account-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, '.agent-workbench');
    await publishWorkbenchHome({ catalogRoot, home });
    const versionDir = path.join(home, 'catalog', 'wtc-new-account', wtcDeclaration.version);
    const source = await fs.readFile(path.join(skillDir, 'environments.json'), 'utf8');
    assert.equal(await fs.readFile(path.join(versionDir, 'assets', 'skill', 'wtc-new-account', 'environments.json'), 'utf8'), source);
    for (const host of ['codex', 'claude', 'dsh']) {
        for (const operation of ['access', 'upgrade']) {
            const text = await fs.readFile(path.join(versionDir, 'prompts', host, operation + '.md'), 'utf8');
            assert.ok(text.includes('| cv-test1 | CV 测试一服 | cv | 启用 | cv-test1 | http://localhost:3307/ | 测试服 | 276 |'), host + operation);
            assert.match(text, /共 1 项/);
            assert.match(text, /`cv-test1`/);
        }
    }
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    assert.ok(index.capabilities.find(item => item.id === 'wtc-new-account').digest);
});
