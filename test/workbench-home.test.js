'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { publishWorkbenchHome, readPublishedPrompt, displayHomeFor } = require('../src/main/workbench-home');

const hosts = require('../src/capabilities/hosts.json');

async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-home-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const catalogRoot = path.join(dir, 'capabilities');
    const home = path.join(dir, 'home', '.agent-workbench');
    await fs.mkdir(catalogRoot, { recursive: true });
    await fs.writeFile(path.join(catalogRoot, 'hosts.json'), JSON.stringify(hosts));
    await writeCapability(catalogRoot, 'alpha-rule', '1.0.0', '- 规则 A，基线 {{baselineVersion}}');
    await writeCapability(catalogRoot, 'beta-rule', '1.0.0', '- 规则 B');
    await writeCatalog(catalogRoot, [['alpha-rule', '1.0.0'], ['beta-rule', '1.0.0']]);
    return { dir, catalogRoot, home };
}

async function writeCatalog(catalogRoot, items) {
    await fs.writeFile(path.join(catalogRoot, 'catalog.json'), JSON.stringify([
        { id: 'legacy-skill', kind: 'skill', version: '1.0.0', source: 'skills/legacy/SKILL.md', delivery: 'legacy' },
        ...items.map(([id, version]) => ({ id, kind: 'rule', version, source: 'rules/' + id + '/capability.json', delivery: 'prompt' }))
    ]));
}

async function writeCapability(catalogRoot, id, version, block, overrides = {}) {
    const dir = path.join(catalogRoot, 'rules', id);
    await fs.mkdir(path.join(dir, 'prompts'), { recursive: true });
    const declaration = {
        id, name: id, version, kind: 'rule', summary: '示例', whenToUse: '始终', strength: 'resident',
        scope: { type: 'repository', repositories: ['git@github.com:LuckyZen/WorldTourCasino.git'] },
        params: { baselineVersion: '2.2.0' },
        targetStates: [{ id: 'T1', description: '区块存在' }],
        verification: [{ id: 'V1', target: 'T1', description: '区块存在', probe: { type: 'block' } }],
        prompts: { access: 'prompts/access.md', upgrade: 'prompts/upgrade.md', remove: 'prompts/remove.md' },
        block: 'block.md', docs: ['guide.md'],
        hosts: { codex: { type: 'context-block' }, claude: { type: 'context-block' } }, unsupportedHosts: ['dsh'],
        ...overrides
    };
    await fs.writeFile(path.join(dir, 'capability.json'), JSON.stringify(declaration));
    await fs.writeFile(path.join(dir, 'block.md'), block + '\n- 手册：{{docsDir}}/guide.md');
    await fs.writeFile(path.join(dir, 'guide.md'), '# 手册\n基线 {{baselineVersion}}');
    for (const operation of ['access', 'upgrade', 'remove']) {
        await fs.writeFile(path.join(dir, 'prompts', operation + '.md'),
            '# ' + operation + ' {{capability.name}}\n把下列区块写入 {{host.contextFile}}：\n\n{{blockContent}}\n');
    }
}

test('发布生成索引、版本化能力包、记录格式和记录目录', async t => {
    const { catalogRoot, home } = await fixture(t);
    const result = await publishWorkbenchHome({ catalogRoot, home });
    assert.deepEqual(result.written.sort(), ['alpha-rule@1.0.0', 'beta-rule@1.0.0']);
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    assert.deepEqual(index.capabilities.map(item => item.id), ['alpha-rule', 'beta-rule']);
    const alpha = index.capabilities[0];
    assert.deepEqual(alpha.hosts, ['codex', 'claude']);
    assert.deepEqual(alpha.scope, { type: 'repository', repositories: ['github.com/luckyzen/worldtourcasino'] });
    assert.equal(alpha.detail, path.join(home, 'catalog', 'alpha-rule', '1.0.0', 'capability.json'));
    assert.ok(!('targetStates' in alpha), '索引只包含少量字段');
    const versionDir = path.join(home, 'catalog', 'alpha-rule', '1.0.0');
    assert.match(await fs.readFile(path.join(versionDir, 'docs', 'guide.md'), 'utf8'), /基线 2\.2\.0/);
    const block = await fs.readFile(path.join(versionDir, 'blocks', 'codex.md'), 'utf8');
    assert.match(block, /^<!-- agent-workbench:alpha-rule:begin v=1\.0\.0 -->\n- 规则 A，基线 2\.2\.0/);
    await assert.rejects(fs.access(path.join(versionDir, 'prompts', 'dsh')), '不为不支持的宿主生成提示词');
    const prompt = await readPublishedPrompt({ home, id: 'alpha-rule', version: '1.0.0', host: 'codex', operation: 'upgrade' });
    assert.match(prompt, /写入 ~\/\.codex\/AGENTS\.md/);
    assert.match(prompt, /## 汇报（必做，最后一步）/);
    assert.match(prompt, /capabilityVersion=1\.0\.0/);
    assert.match(prompt, /records\/codex\/alpha-rule@[0-9a-f]{12}\.json/);
    const schema = JSON.parse(await fs.readFile(path.join(home, 'schema', 'record-v1.json'), 'utf8'));
    assert.equal(schema.properties.schemaVersion.const, 1);
    for (const host of ['codex', 'claude', 'dsh']) { await fs.access(path.join(home, 'records', host)); }
});

test('重复发布不重写未变更的能力，变更的能力只替换自己的版本目录', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home });
    const betaFile = path.join(home, 'catalog', 'beta-rule', '1.0.0', 'capability.json');
    const before = await fs.stat(betaFile);
    assert.deepEqual((await publishWorkbenchHome({ catalogRoot, home })).written, []);
    await writeCapability(catalogRoot, 'alpha-rule', '1.1.0', '- 规则 A 新版');
    await writeCatalog(catalogRoot, [['alpha-rule', '1.1.0'], ['beta-rule', '1.0.0']]);
    assert.deepEqual((await publishWorkbenchHome({ catalogRoot, home })).written, ['alpha-rule@1.1.0']);
    assert.equal((await fs.stat(betaFile)).mtimeMs, before.mtimeMs);
    await fs.access(path.join(home, 'catalog', 'alpha-rule', '1.0.0'));
    const entries = await fs.readdir(path.join(home, 'catalog', 'alpha-rule'));
    assert.deepEqual(entries.sort(), ['1.0.0', '1.1.0'], '不留临时目录');
});

test('声明不合格时拒绝发布，并保留上一份主目录', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home });
    const index = await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8');
    await writeCapability(catalogRoot, 'beta-rule', '1.0.1', '- 规则 B', { params: { teamToken: 'x' } });
    await writeCatalog(catalogRoot, [['alpha-rule', '1.0.0'], ['beta-rule', '1.0.1']]);
    await assert.rejects(publishWorkbenchHome({ catalogRoot, home }), /预植入参数不得包含凭据/);
    assert.equal(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'), index);
    await assert.rejects(fs.access(path.join(home, 'catalog', 'beta-rule', '1.0.1')));
});

test('同版本内容在开发中被修改时原子替换', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home });
    await writeCapability(catalogRoot, 'beta-rule', '1.0.0', '- 规则 B 修订');
    assert.deepEqual((await publishWorkbenchHome({ catalogRoot, home })).written, ['beta-rule@1.0.0']);
    assert.match(await fs.readFile(path.join(home, 'catalog', 'beta-rule', '1.0.0', 'blocks', 'claude.md'), 'utf8'), /规则 B 修订/);
    assert.deepEqual((await fs.readdir(path.join(home, 'catalog', 'beta-rule'))), ['1.0.0']);
});
test('给 Agent 看的路径在用户主目录下时使用 ~ 写法', async t => {
    assert.equal(displayHomeFor(path.join(os.homedir(), '.agent-workbench')), '~/.agent-workbench');
    assert.equal(displayHomeFor('/opt/agent-workbench'), '/opt/agent-workbench');
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home, displayHome: '~/.agent-workbench' });
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    assert.equal(index.workbenchHome, '~/.agent-workbench');
    assert.equal(index.capabilities[0].detail, '~/.agent-workbench/catalog/alpha-rule/1.0.0/capability.json');
    const prompt = await readPublishedPrompt({ home, id: 'alpha-rule', version: '1.0.0', host: 'claude', operation: 'access' });
    assert.ok(!prompt.includes(home));
    assert.match(prompt, /~\/\.agent-workbench\/records\/claude\/alpha-rule@[0-9a-f]{12}\.json/);
    assert.match(prompt, /~\/\.agent-workbench\/catalog\/alpha-rule\/1\.0\.0\/docs\/guide\.md/);
});
test('每份提示词先核对执行机器上的能力版本和摘要，不一致时停止', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home, appVersion: '9.9.9' });
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    assert.equal(index.workbenchVersion, '9.9.9');
    const entry = index.capabilities.find(item => item.id === 'alpha-rule');
    assert.match(entry.digest, /^[0-9a-f]{64}$/);
    for (const operation of ['access', 'upgrade', 'remove']) {
        const prompt = await readPublishedPrompt({ home, id: 'alpha-rule', version: '1.0.0', host: 'codex', operation });
        assert.ok(prompt.startsWith('## 先核对版本（必做，第一步）'), operation);
        assert.ok(prompt.includes('Agent Workbench 9.9.9 生成：能力 alpha-rule，版本 1.0.0，内容摘要 ' + entry.digest));
        assert.match(prompt, /不一致时停止，不做任何改动，也不要写记录/);
        assert.ok(prompt.indexOf('## 先核对版本') < prompt.indexOf('# ' + operation));
    }
});

test('工作台版本变化而能力内容不变时，摘要不变但提示词按新版本重写', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home, appVersion: '1.0.0' });
    const first = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8')).capabilities[0].digest;
    const result = await publishWorkbenchHome({ catalogRoot, home, appVersion: '1.0.1' });
    assert.deepEqual(result.written.sort(), ['alpha-rule@1.0.0', 'beta-rule@1.0.0']);
    const index = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8'));
    assert.equal(index.capabilities[0].digest, first);
    const prompt = await readPublishedPrompt({ home, id: 'alpha-rule', version: '1.0.0', host: 'claude', operation: 'access' });
    assert.ok(prompt.includes('Agent Workbench 1.0.1 生成'));
});
test('随包原样文件按原样发布并计入摘要，越界引用被拒绝', async t => {
    const { catalogRoot, home } = await fixture(t);
    const skillDir = path.join(catalogRoot, 'rules', 'alpha-rule', 'skill', 'alpha');
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: alpha\n---\n原样保留 {{notAParam}}\n');
    await fs.writeFile(path.join(skillDir, 'scripts', 'run.mjs'), 'console.log(1)\n');
    await writeCapability(catalogRoot, 'alpha-rule', '1.0.0', '- 规则 A', { assets: ['skill/alpha'] });
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: alpha\n---\n原样保留 {{notAParam}}\n');
    await fs.writeFile(path.join(skillDir, 'scripts', 'run.mjs'), 'console.log(1)\n');
    await publishWorkbenchHome({ catalogRoot, home });
    const assetRoot = path.join(home, 'catalog', 'alpha-rule', '1.0.0', 'assets', 'skill', 'alpha');
    assert.equal(await fs.readFile(path.join(assetRoot, 'SKILL.md'), 'utf8'), '---\nname: alpha\n---\n原样保留 {{notAParam}}\n');
    assert.equal(await fs.readFile(path.join(assetRoot, 'scripts', 'run.mjs'), 'utf8'), 'console.log(1)\n');
    const digest = async () => JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8')).capabilities[0].digest;
    const before = await digest();
    await fs.writeFile(path.join(skillDir, 'scripts', 'run.mjs'), 'console.log(2)\n');
    await publishWorkbenchHome({ catalogRoot, home });
    assert.notEqual(await digest(), before);
    assert.equal(await fs.readFile(path.join(assetRoot, 'scripts', 'run.mjs'), 'utf8'), 'console.log(2)\n');
    await writeCapability(catalogRoot, 'alpha-rule', '1.0.0', '- 规则 A', { assets: ['../beta-rule'] });
    await assert.rejects(publishWorkbenchHome({ catalogRoot, home }), /assets/);
});

test('宿主资料给出用户级 Skills 目录', () => {
    assert.equal(hosts.codex.skillsDir, '~/.agents/skills');
    assert.equal(hosts.claude.skillsDir, '~/.claude/skills');
    assert.equal(hosts.dsh.skillsDir, '~/.agents/skills');
});

test('发布一键接入 / 升级提示词：列出全部宿主的检测方式，逐个处理并复用各宿主的入口提示词', async t => {
    const { catalogRoot, home } = await fixture(t);
    await publishWorkbenchHome({ catalogRoot, home, appVersion: '9.9.9' });
    const text = await fs.readFile(path.join(home, 'catalog', 'sync', 'all.md'), 'utf8');
    for (const [id, info] of Object.entries(hosts)) {
        assert.ok(text.includes('| ' + id + ' | ' + info.name + ' |'), id + ' 应在检测表中');
        assert.ok(text.includes(info.contextFile), id + ' 的入口文档');
    }
    assert.match(text, /命令 `codex` 可运行/);
    assert.match(text, /命令 `claude` 可运行/);
    assert.match(text, /workbenchVersion 不是 9\.9\.9 时停止/);
    assert.match(text, /一次只处理一个宿主/);
    assert.match(text, /<宿主 id>\/upgrade\.md/);
    assert.match(text, /<宿主 id>\/access\.md/);
    assert.match(text, /不要启动其他宿主的 Agent，也不要使用跳过权限确认的参数/);
    assert.match(text, /不存在的宿主跳过/);
    assert.doesNotMatch(text, /git\s+rebase/i);
    assert.ok(!text.includes(os.homedir()), '提示词不得包含用户主目录的绝对路径');
});
