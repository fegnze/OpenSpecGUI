'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { OPENSPEC_RULE_ID, OPENSPEC_GUIDE_FILE, projectRuleIdentity, planRule, inspectRule } = require('../src/main/installed-rule-adapter');

const run = promisify(execFile);

async function worktree(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-rule-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return fs.realpath(root);
}

async function applyEdits(edits) {
    for (const edit of edits) {
        if (edit.after === null) { await fs.unlink(edit.path); }
        else {
            await fs.mkdir(path.dirname(edit.path), { recursive: true });
            await fs.writeFile(edit.path, edit.after);
        }
    }
}

const capabilityId = 'portable-paths';
const text = '## 路径\n\n规则内容';

test('真实规则目标共享时只规划一次修改并保留符号链接', async (t) => {
    const root = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    const claude = path.join(root, 'CLAUDE.md');
    const anchor = '## 路径\n\n已有约定';
    const before = '# 项目规则\r\n\r\n' + anchor.replace(/\n/g, '\r\n') + '\r\n\r\n## 验证\r\n\r\n原有内容\r\n';
    await fs.writeFile(agents, before);
    await fs.symlink('AGENTS.md', claude);

    const input = { root, host: 'codex', capabilityId, anchor, text };
    const first = await planRule(input);
    assert.deepEqual(first.sharedHosts, ['codex', 'claude']);
    assert.equal(first.edits.length, 1);
    assert.equal(first.edits[0].path, agents);
    assert.equal(first.edits[0].before, before);
    assert.match(first.edits[0].after, /规则内容\r\n/);
    await applyEdits(first.edits);
    assert.equal(await fs.readlink(claude), 'AGENTS.md');

    const paired = await planRule({ ...input, host: 'claude', previous: first.installation });
    assert.deepEqual(paired.edits, []);
    const updated = await planRule({ ...input, text: text + '更新', previous: first.installation });
    assert.equal(updated.edits.length, 1);
    await applyEdits(updated.edits);
    await fs.appendFile(agents, '\r\n## 用户追加\r\n');

    assert.equal((await inspectRule({ ...input, installation: updated.installation })).state, 'installed');
    const removal = await planRule({ ...input, previous: updated.installation, remove: true });
    await applyEdits(removal.edits);
    assert.equal(await fs.readFile(agents, 'utf8'), before + '\r\n## 用户追加\r\n');
    assert.equal(await fs.readlink(claude), 'AGENTS.md');
});

test('Claude Code 项目规则使用宿主专用路径且保留现有项目说明', async (t) => {
    const root = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    await fs.writeFile(agents, '原项目说明');
    const input = { root, host: 'claude', capabilityId, text };
    const planned = await planRule(input);
    assert.equal(planned.installation.relativePath, '.claude/rules/agent-workbench-portable-paths.md');
    assert.deepEqual(planned.sharedHosts, []);
    await applyEdits(planned.edits);
    assert.equal((await inspectRule({ ...input, installation: planned.installation })).state, 'installed');
    assert.equal(await fs.readFile(agents, 'utf8'), '原项目说明');
    const removal = await planRule({ ...input, previous: planned.installation, remove: true });
    assert.equal(removal.edits[0].after, null);
    await applyEdits(removal.edits);
    await assert.rejects(fs.access(path.join(root, planned.installation.relativePath)), { code: 'ENOENT' });
});

test('刷新识别新检出的入口缺失及优先级变化', async (t) => {
    const root = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    const override = path.join(root, 'AGENTS.override.md');
    await fs.writeFile(agents, '# 现有上下文');
    const git = (...args) => run('git', ['-c', 'user.name=Workbench', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', ...args], { cwd: root });
    await git('init', '-b', 'base');
    await git('add', 'AGENTS.md');
    await git('commit', '-m', '记录初始说明');
    await git('switch', '-c', 'prepared');
    const input = { root, host: 'codex', capabilityId, text };
    const planned = await planRule(input);
    await applyEdits(planned.edits);
    await git('add', 'AGENTS.md');
    await git('commit', '-m', '安装项目规则');
    const inspect = () => inspectRule({ ...input, installation: planned.installation });
    assert.equal((await inspect()).state, 'installed');
    await git('switch', 'base');
    assert.equal((await inspect()).state, 'missing');
    await git('switch', 'prepared');
    assert.equal((await inspect()).state, 'installed');
    await fs.writeFile(override, '# 当前分支覆盖入口');
    assert.equal((await inspect()).state, 'conflict');
    await fs.unlink(override);
    assert.equal((await inspect()).state, 'installed');
});

test('定位真实 Markdown 区段而保留代码围栏中的示例', async (t) => {
    const root = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    const anchor = '## 旧规则';
    const example = '~~~markdown\n' + anchor + '\n~~~';
    await fs.writeFile(agents, example + '\n\n' + anchor + '\n');
    const result = await planRule({ root, host: 'codex', capabilityId, text, anchor });
    assert.ok(result.edits[0].after.startsWith(example + '\n\n'));
    assert.match(result.edits[0].after, /规则内容/);
});

test('覆盖宿主实际加载的同题区段，更新和解除保留兄弟区段与原始内容', async (t) => {
    const root = await worktree(t);
    const claude = path.join(root, '.claude', 'CLAUDE.md');
    const agents = path.join(root, 'AGENTS.md');
    await fs.mkdir(path.dirname(claude));
    await fs.writeFile(agents, '# 路径\n\nCodex 约定\n');
    const before = '# 项目\r\n\r\n## 路径\r\n\r\n原来的项目约定  \r\n\r\n## 其他约定\r\n\r\n保留文字\r\n';
    await fs.writeFile(claude, before);
    const input = { root, host: 'claude', capabilityId, text: '# 路径\n\n随包规范' };
    const first = await planRule(input);
    assert.equal(first.edits[0].path, claude);
    assert.equal(first.edits[0].section, '路径');
    assert.match(first.edits[0].after, /## 路径\r\n\r\n随包规范/);
    assert.ok(first.edits[0].after.endsWith('\r\n\r\n## 其他约定\r\n\r\n保留文字\r\n'));
    await applyEdits(first.edits);
    assert.equal((await inspectRule({ ...input, installation: first.installation })).state, 'installed');
    const updated = await planRule({ ...input, previous: first.installation, text: '# 新路径标题\n\n新版' });
    await applyEdits(updated.edits);
    assert.match(await fs.readFile(claude, 'utf8'), /## 新路径标题\r\n\r\n新版/);
    assert.equal(await fs.readFile(agents, 'utf8'), '# 路径\n\nCodex 约定\n');
    await applyEdits((await planRule({ ...input, previous: updated.installation, remove: true })).edits);
    assert.equal(await fs.readFile(claude, 'utf8'), before);
});

test('Codex 读取有效覆写文件且不受其他宿主无效规则入口影响', async (t) => {
    const root = await worktree(t);
    const other = await worktree(t);
    const override = path.join(root, 'AGENTS.override.md');
    await fs.writeFile(override, '# 当前上下文');
    await fs.symlink(path.join(other, 'not-available'), path.join(root, 'AGENTS.md'));
    await fs.symlink(path.join(other, 'not-available'), path.join(root, 'CLAUDE.md'));
    const result = await planRule({ root, host: 'codex', capabilityId, text });
    assert.equal(result.edits[0].path, override);
    assert.deepEqual(result.sharedHosts, []);
});

test('基础规范仅修改当前 Git worktree 的原生上下文', async (t) => {
    const root = await worktree(t);
    const sibling = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    const before = '# 现有上下文\n';
    await fs.writeFile(agents, before);
    const git = (...args) => run('git', ['-c', 'user.name=Workbench', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', ...args], { cwd: root });
    await git('init', '-b', 'base');
    await git('add', 'AGENTS.md');
    await git('commit', '-m', '记录初始说明');
    await git('worktree', 'add', '--detach', sibling, 'HEAD');
    const input = { root, host: 'codex', capabilityId, text };
    const planned = await planRule(input);
    await applyEdits(planned.edits);
    const actualSibling = path.join(sibling, 'AGENTS.md');
    assert.equal(await fs.readFile(actualSibling, 'utf8'), before);
    assert.equal((await inspectRule({ ...input, root: sibling, installation: planned.installation })).state, 'missing');
    assert.equal((await run('git', ['status', '--porcelain'], { cwd: sibling })).stdout, '');
    await applyEdits((await planRule({ ...input, previous: planned.installation, remove: true })).edits);
    assert.equal((await git('status', '--porcelain')).stdout, '');
});

test('拒绝歧义区段、不明安装记录和跨工作树符号链接', async (t) => {
    const root = await worktree(t);
    const other = await worktree(t);
    const agents = path.join(root, 'AGENTS.md');
    const input = { root, host: 'codex', capabilityId, text };
    const anchor = '## 旧规则';
    await fs.writeFile(agents, anchor + '\n' + anchor + '\n');
    await assert.rejects(planRule({ ...input, anchor }), /不唯一/);
    await applyEdits((await planRule(input)).edits);
    await assert.rejects(planRule(input), /缺少可核对的安装记录/);
    await fs.unlink(agents);
    await fs.writeFile(path.join(other, 'AGENTS.md'), '别的工作树');
    await fs.symlink(path.join(other, 'AGENTS.md'), agents);
    await assert.rejects(planRule(input), /工作树之外/);
});

test('解除保留手动改动的区段，已确认的更新可覆盖该区段', async (t) => {
    const root = await worktree(t);
    const input = { root, host: 'codex', capabilityId, text };
    const planned = await planRule(input);
    await applyEdits(planned.edits);
    const [{ path: agents, after }] = planned.edits;
    await fs.writeFile(agents, after.replace('规则内容', '人工变更'));
    const previous = planned.installation;
    await assert.rejects(planRule({ ...input, previous, remove: true }), /手动修改/);
    const updated = await planRule({ ...input, previous, text: text + '更新' });
    assert.match(updated.edits[0].before, /人工变更/);
    assert.match(updated.edits[0].after, /规则内容更新/);
});

test('OpenSpec 规范和手册随三个宿主的用户级入口接入、更新和解除', async (t) => {
    const root = await worktree(t);
    const home = await worktree(t);
    const hosts = [
        ['codex', 'CODEX_HOME', 'AGENTS.md'],
        ['claude', 'CLAUDE_CONFIG_DIR', 'CLAUDE.md'],
        ['dsh', 'DSH_HOME', 'AGENTS.md']
    ];
    await run('git', ['init', '-b', 'base'], { cwd: root });
    await run('git', ['remote', 'add', 'origin', 'git@github.com:LuckyZen/WorldTourCasino.git'], { cwd: root });
    const rule = '# 使用 OpenSpec\n\n[团队手册](' + OPENSPEC_GUIDE_FILE + ')\n';
    const guide = '# 团队手册\n\n手册正文\n';
    const original = '# 用户原有约定\r\n';
    for (const [host, variable, filename] of hosts) {
        const directory = path.join(home, host);
        const file = path.join(directory, filename);
        await fs.mkdir(directory);
        await fs.writeFile(file, original);
        const input = { root, host, home, env: { [variable]: directory }, capabilityId: OPENSPEC_RULE_ID, text: rule, guide };
        const first = await planRule(input);
        assert.equal(first.edits.length, 2);
        assert.equal(first.edits[1].path, file);
        assert.match(first.edits[1].after, /github\.com\/luckyzen\/worldtourcasino/);
        assert.ok(!first.edits[1].after.includes(root));
        const guideRef = path.relative(directory, first.edits[0].path);
        assert.ok(first.edits[1].after.includes('(' + guideRef + ')'));
        await applyEdits(first.edits);
        assert.equal(await fs.readFile(first.edits[0].path, 'utf8'), guide);
        assert.equal((await inspectRule({ ...input, installation: first.installation })).state, 'installed');

        const updated = await planRule({ ...input, guide: guide + '更新\n', previous: first.installation });
        assert.equal(updated.edits.length, 1);
        await applyEdits(updated.edits);
        assert.equal((await inspectRule({ ...input, installation: first.installation })).state, 'conflict');
        assert.equal((await inspectRule({ ...input, installation: updated.installation })).state, 'installed');

        const removed = await planRule({ ...input, remove: true, previous: updated.installation });
        await applyEdits(removed.edits);
        assert.equal(await fs.readFile(file, 'utf8'), original);
        await assert.rejects(fs.access(first.edits[0].path), { code: 'ENOENT' });
    }
    assert.equal((await run('git', ['status', '--porcelain'], { cwd: root })).stdout, '');
});

test('OpenSpec 规范按远端仓库身份跨检出复用，并在同一宿主独立解除其他项目', async (t) => {
    const [root, alternate, another, home] = await Promise.all(Array.from({ length: 4 }, () => worktree(t)));
    const repos = [
        [root, 'git@github.com:LuckyZen/WorldTourCasino.git'],
        [alternate, 'https://github.com/luckyzen/worldtourcasino'],
        [another, 'https://github.com/luckyzen/another']
    ];
    for (const [directory, origin] of repos) {
        await run('git', ['init', '-b', 'base'], { cwd: directory });
        await run('git', ['remote', 'add', 'origin', origin], { cwd: directory });
    }
    assert.equal(await projectRuleIdentity(root), await projectRuleIdentity(alternate));
    const input = { root, host: 'codex', home, env: {}, capabilityId: OPENSPEC_RULE_ID,
        text: '# 使用 OpenSpec\n\n[团队手册](' + OPENSPEC_GUIDE_FILE + ')\n', guide: '# 团队手册\n' };
    const first = await planRule(input);
    await applyEdits(first.edits);
    assert.equal((await inspectRule({ ...input, root: alternate, installation: first.installation })).state, 'installed');
    const second = await planRule({ ...input, root: another });
    await applyEdits(second.edits);
    const fromAlternate = await planRule({ ...input, root: alternate, previous: first.installation, remove: true });
    await applyEdits(fromAlternate.edits);
    assert.equal((await inspectRule({ ...input, installation: first.installation })).state, 'missing');
    assert.equal((await inspectRule({ ...input, root: another, installation: second.installation })).state, 'installed');
});
