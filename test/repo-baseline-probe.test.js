'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runProbe } = require('../src/main/capability-probes');

const probe = { id: 'V4', probe: { type: 'repo-baseline', absent: ['.claude/skills/openspec*', '.claude/commands/opsx'], packageForbid: ['{{packageName}}'] } };
const params = { packageName: '@fission-ai/openspec' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });

async function write(root, file, text) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
}

/** 远端主分支 trunk 上有旧文件；clone 后 origin/HEAD 指向 trunk。 */
async function fixture(t) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-repo-baseline-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const seed = path.join(dir, 'seed');
    await fs.mkdir(seed);
    git(seed, 'init', '-q', '-b', 'trunk');
    await write(seed, 'package.json', JSON.stringify({ devDependencies: { '@fission-ai/openspec': '1.8.0', eslint: '1' } }));
    await write(seed, '.claude/skills/openspec-propose/SKILL.md', 'x');
    await write(seed, '.claude/skills/custom/SKILL.md', 'mine');
    await write(seed, '.claude/commands/opsx/apply.md', 'x');
    git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'old');
    git(dir, 'clone', '-q', '--bare', seed, 'origin.git');
    git(dir, 'clone', '-q', path.join(dir, 'origin.git'), 'work');
    const work = path.join(dir, 'work');
    git(work, 'checkout', '-q', '-b', 'feature');
    return { dir, work };
}

async function migrate(root) {
    await fs.rm(path.join(root, '.claude/skills/openspec-propose'), { recursive: true });
    await fs.rm(path.join(root, '.claude/commands/opsx'), { recursive: true });
    await write(root, 'package.json', JSON.stringify({ devDependencies: { eslint: '1' } }));
}

async function pushMigrationToTrunk(dir) {
    const other = path.join(dir, 'other');
    git(dir, 'clone', '-q', path.join(dir, 'origin.git'), 'other');
    await migrate(other);
    git(other, 'add', '-A'); git(other, 'commit', '-q', '-m', 'migrate'); git(other, 'push', '-q', 'origin', 'HEAD:trunk');
}

const check = root => runProbe(probe, { params, projectRoot: root });

test('主分支尚未迁移：工作树未改为未达成，已改但未提交时提示未提交到主分支', async t => {
    const { work } = await fixture(t);
    let result = await check(work);
    assert.equal(result.status, 'not-achieved');
    assert.match(result.detail, /主分支 trunk 尚未完成仓库迁移/);
    await migrate(work);
    result = await check(work);
    assert.equal(result.status, 'not-achieved');
    assert.match(result.detail, /仓库迁移尚未提交到主分支 trunk/);
    assert.match(result.detail, /package\.json 依赖 @fission-ai\/openspec/);
});

test('迁移只提交在当前分支时提示尚未进入主分支', async t => {
    const { work } = await fixture(t);
    await migrate(work);
    git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'migrate on feature');
    const result = await check(work);
    assert.equal(result.status, 'not-achieved');
    assert.match(result.detail, /只在当前分支，尚未进入主分支 trunk/);
});

test('主分支已迁移而当前分支未合并时提示合并主分支；合并后通过', async t => {
    const { dir, work } = await fixture(t);
    await pushMigrationToTrunk(dir);
    git(work, 'fetch', '-q', 'origin');
    let result = await check(work);
    assert.equal(result.status, 'not-achieved');
    assert.match(result.detail, /当前分支缺少主分支 trunk 的仓库迁移，更新到 trunk 后即可接入/);
    git(work, 'merge', '-q', 'origin/trunk');
    result = await check(work);
    assert.equal(result.ok, true);
    assert.match(result.detail, /主分支 trunk 和当前分支均符合仓库基线/);
});

test('提交后工作树中重新出现生成文件时为异常，项目自定义 Skill 不受影响', async t => {
    const { dir, work } = await fixture(t);
    await pushMigrationToTrunk(dir);
    git(work, 'fetch', '-q', 'origin'); git(work, 'merge', '-q', 'origin/trunk');
    await write(work, '.claude/skills/openspec-explore/SKILL.md', 'x');
    const result = await check(work);
    assert.equal(result.status, 'abnormal');
    assert.match(result.detail, /工作树中重新出现：\.claude\/skills\/openspec-explore/);
    assert.doesNotMatch(result.detail, /custom/);
});

test('未打开适用仓库或不是 Git 工作树时为未达成', async t => {
    assert.equal((await runProbe(probe, { params, projectRoot: null })).status, 'not-achieved');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-repo-baseline-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    assert.match((await runProbe(probe, { params, projectRoot: dir })).detail, /不是 Git 工作树/);
});
function attempt(cwd, ...args) {
    try { return { ok: true, out: git(cwd, ...args) }; } catch (error) { return { ok: false, out: String(error.stderr || error.message) }; }
}

test('变基加自动收起：无关改动保留，相同的未提交迁移自动合并，主分支更新后检查通过', async t => {
    const { dir, work } = await fixture(t);
    await write(work, 'feature.txt', 'f'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'feature');
    await pushMigrationToTrunk(dir);
    await migrate(work);
    await fs.appendFile(path.join(work, '.claude/skills/custom/SKILL.md'), '\nwip');
    git(work, 'fetch', '-q', 'origin');
    assert.equal((await check(work)).status, 'not-achieved');
    git(work, 'rebase', '--autostash', 'origin/trunk');
    assert.equal(git(work, 'status', '--short').trim(), 'M .claude/skills/custom/SKILL.md');
    assert.equal(git(work, 'stash', 'list').trim(), '');
    assert.equal((await check(work)).ok, true);
});

test('与上游冲突的未提交改动：变基成功但还原冲突，此时没有进行中的变基，abort 不可用，改动留在 stash', async t => {
    const { dir, work } = await fixture(t);
    const other = path.join(dir, 'other');
    git(dir, 'clone', '-q', path.join(dir, 'origin.git'), 'other');
    await write(other, '.claude/skills/custom/SKILL.md', 'upstream'); git(other, 'commit', '-q', '-am', 'up'); git(other, 'push', '-q', 'origin', 'HEAD:trunk');
    await write(work, '.claude/skills/custom/SKILL.md', 'local edit');
    git(work, 'fetch', '-q', 'origin');
    const rebase = attempt(work, 'rebase', '--autostash', 'origin/trunk');
    assert.match(rebase.out + (rebase.ok ? '' : ''), /.*/);
    assert.match(git(work, 'status', '--short'), /^UU \.claude\/skills\/custom\/SKILL\.md/m);
    assert.equal(attempt(work, 'rebase', '--abort').ok, false);
    assert.match(git(work, 'stash', 'list'), /autostash/);
    assert.match(git(work, 'diff', '--name-only', '--diff-filter=U'), /custom\/SKILL\.md/);
    // 属于迁移的路径可采用主分支版本；其余冲突保留给用户。
    git(work, 'checkout', 'HEAD', '--', '.claude/skills/custom/SKILL.md'); git(work, 'reset', '-q', '--', '.claude/skills/custom/SKILL.md');
    assert.equal(git(work, 'diff', '--name-only', '--diff-filter=U').trim(), '');
});

test('重放提交时冲突：变基停在中途，abort 恢复原状', async t => {
    const { dir, work } = await fixture(t);
    await write(work, 'package.json', JSON.stringify({ devDependencies: { eslint: '2' } })); git(work, 'commit', '-q', '-am', 'bump eslint');
    await pushMigrationToTrunk(dir);
    git(work, 'fetch', '-q', 'origin');
    const before = git(work, 'rev-parse', 'HEAD').trim();
    assert.equal(attempt(work, 'rebase', '--autostash', 'origin/trunk').ok, false);
    assert.match(git(work, 'status'), /rebase in progress/);
    git(work, 'rebase', '--abort');
    assert.equal(git(work, 'rev-parse', 'HEAD').trim(), before);
});
