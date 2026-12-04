'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { tomlSection, actorMapping, normalizeRepository, cleanupWorktree, removeLegacyClaudeProjectEntry, manifestOf } = require('../src/main/feishu-defect-setup.cjs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { publishWorkbenchHome } = require('../src/main/workbench-home');

test('Codex 登记段只替换飞书缺陷启动工具，保留其他段', () => {
    const before = '[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.workbench-feishu-defect-agent]\ncommand = "old"\n[mcp_servers.workbench-feishu-defect-agent.env]\nA = "1"\n[profile]\nmodel = "m"\n';
    const after = tomlSection(before, 'workbench-feishu-defect-agent', 'command = "new"');
    assert.match(after, /\[mcp_servers\.other\]\ncommand = "x"/);
    assert.match(after, /\[profile\]\nmodel = "m"/);
    assert.equal((after.match(/workbench-feishu-defect-agent/g) || []).length, 1);
    assert.match(after, /\[mcp_servers\.workbench-feishu-defect-agent\]\ncommand = "new"\n$/);
    assert.equal(tomlSection('[mcp_servers.workbench-feishu-defect-agent]\ncommand = "a"\n', 'workbench-feishu-defect-agent', ''), '');
});

test('收件人映射只取当前消息应用和账号的条目', () => {
    const mapping = { app_id: 'cli_a', actors: { u1: { receive_id_type: 'open_id', receive_id: 'ou_abc' }, u2: { receive_id_type: 'email', receive_id: 'x' } } };
    assert.deepEqual(actorMapping(mapping, 'cli_a', 'u1'), { version: 1, app_id: 'cli_a', actors: { u1: { receive_id_type: 'open_id', receive_id: 'ou_abc' } } });
    assert.equal(actorMapping(mapping, 'cli_b', 'u1'), null);
    assert.equal(actorMapping(mapping, 'cli_a', 'u2'), null);
    assert.equal(actorMapping(null, 'cli_a', 'u1'), null);
    assert.equal(normalizeRepository('git@github.com:LuckyZen/WorldTourCasino.git'), 'github.com/luckyzen/worldtourcasino');
});

test('飞书缺陷能力随包发布 Skill、独立安装工具和团队绑定模板', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-kit-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, '.agent-workbench');
    await publishWorkbenchHome({ catalogRoot: path.join(__dirname, '..', 'src', 'capabilities'), home });
    const assets = path.join(home, 'catalog', 'feishu-defect-agent', '2.0.1', 'assets');
    for (const file of ['skill/feishu-defect-agent/SKILL.md', 'skill/feishu-defect-agent/scripts/defects.mjs', 'kit/feishu-defect-setup.cjs',
        'kit/installed-capability-runtime.cjs', 'kit/installed-dsh-bridge.cjs', 'kit/index.mjs', 'kit/feishu-defect-launcher.cjs', 'team-binding.json']) {
        await fs.access(path.join(assets, file));
    }
    const binding = JSON.parse(await fs.readFile(path.join(assets, 'team-binding.json'), 'utf8'));
    assert.equal(binding.repositories[0].path, '<当前工作树>');
    assert.doesNotMatch(JSON.stringify(binding), /\/Users\/|secret"\s*:/i);
    const { execFileSync } = require('node:child_process');
    const out = execFileSync(process.execPath, [path.join(assets, 'kit', 'feishu-defect-setup.cjs'), 'inspect', '--host', 'codex',
        '--worktree', path.join(__dirname, '..'), '--install-data', path.join(dir, 'install')], { encoding: 'utf8' });
    const result = JSON.parse(out);
    assert.equal(result.ok, true);
    assert.equal(result.installed, false);
    assert.deepEqual(result.reusable, []);
});
async function legacyWorktree(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-wt-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', root]);
    for (const dir of ['.codex/skills/feishu-defect-agent', '.claude/skills/feishu-defect-agent', '.dsh/skills/feishu-defect-agent']) {
        await fs.mkdir(path.join(root, dir), { recursive: true });
        await fs.writeFile(path.join(root, dir, 'SKILL.md'), 'x');
    }
    await fs.mkdir(path.join(root, '.agents', 'skills'), { recursive: true });
    await fs.symlink('../../.codex/skills/feishu-defect-agent', path.join(root, '.agents', 'skills', 'feishu-defect-agent'));
    const exclude = path.join(root, '.git', 'info', 'exclude');
    const blocks = ['codex', 'claude'].map(host => '# BEGIN Agent Workbench ' + root + ' ' + host + ' feishu-defect-agent\n/.' + host + '/skills/feishu-defect-agent/\n# END Agent Workbench ' + root + ' ' + host + ' feishu-defect-agent\n');
    await fs.writeFile(exclude, '# user rule\n*.log\n' + blocks.join(''));
    return { root, exclude };
}

test('迁移一个宿主时只清理该宿主的旧 Skill 副本和忽略区块，保留其他宿主的旧安装', async t => {
    const { root, exclude } = await legacyWorktree(t);
    const claude = cleanupWorktree(root, 'claude');
    assert.deepEqual(claude.removed, ['.claude/skills/feishu-defect-agent', 'info/exclude 中 claude 的区块']);
    await fs.access(path.join(root, '.codex/skills/feishu-defect-agent/SKILL.md'));
    await fs.access(path.join(root, '.agents/skills/feishu-defect-agent/SKILL.md'));
    await fs.access(path.join(root, '.dsh/skills/feishu-defect-agent/SKILL.md'));
    const text = await fs.readFile(exclude, 'utf8');
    assert.match(text, /# user rule\n\*\.log/);
    assert.match(text, / codex feishu-defect-agent\n/);
    assert.doesNotMatch(text, / claude feishu-defect-agent/);
    const codex = cleanupWorktree(root, 'codex');
    assert.deepEqual(codex.removed.sort(), ['.agents/skills/feishu-defect-agent', '.codex/skills/feishu-defect-agent', 'info/exclude 中 codex 的区块'].sort());
    await fs.access(path.join(root, '.dsh/skills/feishu-defect-agent/SKILL.md'));
    assert.ok(codex.preserved.includes('.dsh/skills/feishu-defect-agent'));
});

test('共享目录中指向其他宿主副本的链接不随当前宿主清理', async t => {
    const { root } = await legacyWorktree(t);
    await fs.rm(path.join(root, '.agents/skills/feishu-defect-agent'));
    await fs.symlink('../../.claude/skills/feishu-defect-agent', path.join(root, '.agents/skills/feishu-defect-agent'));
    const codex = cleanupWorktree(root, 'codex');
    assert.ok(codex.preserved.includes('.agents/skills/feishu-defect-agent（实际位于其他宿主目录）'));
    await fs.access(path.join(root, '.agents/skills/feishu-defect-agent/SKILL.md'));
});

test('Claude 迁移时移除 .mcp.json 中旧接入方式的同名项目级登记，保留其他服务', async t => {
    const { root } = await legacyWorktree(t);
    const file = path.join(root, '.mcp.json');
    const legacy = { type: 'stdio', command: 'node', args: ['/x/agent-installations/abc/claude/feishu-defect-agent/r/installed-capability-runtime.cjs'] };
    await fs.writeFile(file, JSON.stringify({ mcpServers: { 'workbench-feishu-defect-agent': legacy, other: { type: 'http', url: 'https://example.invalid' } } }));
    assert.equal(removeLegacyClaudeProjectEntry(root), '.mcp.json 中的旧项目级登记');
    assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')).mcpServers), ['other']);
    await fs.writeFile(file, JSON.stringify({ mcpServers: { 'workbench-feishu-defect-agent': legacy } }));
    removeLegacyClaudeProjectEntry(root);
    await assert.rejects(fs.access(file));
    await fs.writeFile(file, JSON.stringify({ mcpServers: { 'workbench-feishu-defect-agent': { type: 'stdio', command: 'custom', args: ['mine.js'] } } }));
    assert.equal(removeLegacyClaudeProjectEntry(root), null);
});
test('共享目录整体链接到其他宿主目录时，迁移 Codex 不删除 Claude 的物理副本', async t => {
    const { root, exclude } = await legacyWorktree(t);
    await fs.rm(path.join(root, '.agents'), { recursive: true, force: true });
    await fs.mkdir(path.join(root, '.agents'));
    await fs.symlink('../.claude/skills', path.join(root, '.agents', 'skills'));
    const codex = cleanupWorktree(root, 'codex');
    assert.deepEqual(codex.removed, ['.codex/skills/feishu-defect-agent', 'info/exclude 中 codex 的区块']);
    assert.ok(codex.preserved.includes('.agents/skills/feishu-defect-agent（实际位于其他宿主目录）'));
    await fs.access(path.join(root, '.claude/skills/feishu-defect-agent/SKILL.md'));
    await fs.access(path.join(root, '.dsh/skills/feishu-defect-agent/SKILL.md'));
    assert.match(await fs.readFile(exclude, 'utf8'), / claude feishu-defect-agent\n/);
    const dsh = cleanupWorktree(root, 'dsh');
    assert.deepEqual(dsh.removed, ['.dsh/skills/feishu-defect-agent']);
    await fs.access(path.join(root, '.claude/skills/feishu-defect-agent/SKILL.md'));
});

test('条目本身是指向本宿主副本的链接时只删除链接', async t => {
    const { root } = await legacyWorktree(t);
    const codex = cleanupWorktree(root, 'codex');
    assert.ok(codex.removed.includes('.agents/skills/feishu-defect-agent'));
    await assert.rejects(fs.lstat(path.join(root, '.agents/skills/feishu-defect-agent')));
    await fs.access(path.join(root, '.claude/skills/feishu-defect-agent/SKILL.md'));
});
test('安装清单列出修订目录中除 snapshot.json 外的全部文件及摘要，供 DeepSeek Harness 桥接器核验', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-manifest-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await fs.mkdir(path.join(dir, 'skill', 'scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, 'installed-capability-runtime.cjs'), 'runtime');
    await fs.writeFile(path.join(dir, 'skill', 'SKILL.md'), 'skill');
    await fs.writeFile(path.join(dir, 'skill', 'scripts', 'defects.mjs'), 'defects');
    await fs.writeFile(path.join(dir, 'snapshot.json'), '{}');
    const files = manifestOf(dir);
    assert.deepEqual(files.map(file => file.path), ['installed-capability-runtime.cjs', 'skill/SKILL.md', 'skill/scripts/defects.mjs']);
    assert.equal(files[1].digest, createHash('sha256').update('skill').digest('hex'));
});
