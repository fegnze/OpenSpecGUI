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
    assert.match(result.detail, /当前分支缺少主分支 trunk 的仓库迁移，合并 trunk 后即可接入/);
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
