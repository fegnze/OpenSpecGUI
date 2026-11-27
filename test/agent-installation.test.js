'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { AgentInstallation } = require('../src/main/agent-installation');
const { readJson, writeJson } = require('../src/main/local-config');
const { parse: parseToml } = require('smol-toml');

async function fixture(t, { id = 'portable-paths', kind = 'rule', source = 'rule.md' } = {}) {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-installation-')));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const userDataPath = path.join(base, 'local');
    const root = path.join(base, 'project');
    const catalogRoot = path.join(base, 'catalog');
    await Promise.all([fs.mkdir(userDataPath), fs.mkdir(root), fs.mkdir(catalogRoot)]);
    const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '--initial-branch=main');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    await fs.writeFile(path.join(root, 'AGENTS.md'), '# Team\n');
    git('add', 'AGENTS.md');
    git('commit', '-m', 'Initial');
    await fs.mkdir(path.dirname(path.join(catalogRoot, source)), { recursive: true });
    await fs.writeFile(path.join(catalogRoot, source), '# Installed\n');
    const item = { id, name: id, kind, latest: '1.0.0', versions: [{ version: '1.0.0', source }],
        bindings: { project: '1.0.0' }, preparedOnly: true, description: 'Fixture' };
    const getProject = (projectId, host) => ({ projectId, root, host });
    let config = { configured: 'first' };
    let stage = async () => {};
    const service = new AgentInstallation({
        userDataPath, home: base, capabilities: { catalogRoot, context: getProject, list: async () => ({ items: [item] }) },
        hosts: { inspectCapabilityHost: async () => ({ status: 'available', version: '0.171.0' }) },
        resolveNode: async () => process.execPath,
        runtimePlanner: async () => ({ config, files: [], stage })
    });
    const request = { projectId: 'fixture', host: 'codex', capabilityId: id };
    const inspect = async (host = 'codex') => (await service.inspect({ ...request, host })).entries[0];
    const update = async (action = 'update', host = 'codex') => {
        const plan = await service.preview({ ...request, host, action });
        await service.apply({ projectId: request.projectId, planId: plan.id });
        return plan;
    };
    return { root, userDataPath, home: base, service, git, item, request, inspect, update, catalogRoot,
        setConfig(value) { config = value; }, setStage(action) { stage = action; } };
}

async function sharedSkillFixture(t) {
    const f = await fixture(t, { id: 'example', kind: 'skill', source: 'sample/SKILL.md' });
    const shared = path.join(f.root, '.claude/skills/example/SKILL.md');
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), '---\nname: example\ndescription: Fixture\n---\n\nNew skill.\n');
    await fs.mkdir(path.dirname(shared), { recursive: true });
    await fs.mkdir(path.join(f.root, '.agents'));
    await fs.symlink('../.claude/skills', path.join(f.root, '.agents/skills'));
    return { ...f, shared };
}

test('同一个更新操作完整应用能力和配置，更新之前保持安装内容', async t => {
    const f = await fixture(t, { id: 'google-drive', kind: 'tool', source: 'drive.json' });
    await f.update('install');
    const first = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    f.setConfig({ configured: 'second' });
    assert.deepEqual((await f.inspect()).updateReasons, ['configuration']);
    assert.equal((await readJson(first.record.snapshotFile)).config.configured, 'first');
    await f.update();
    const second = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    assert.equal(second.record.version, '1.0.0');
    assert.equal((await readJson(second.record.snapshotFile)).config.configured, 'second');
    f.setConfig({ configured: 'second' });
    assert.deepEqual((await f.inspect()).updateReasons, []);
    f.item.latest = '1.1.0';
    f.item.versions.unshift({ version: '1.1.0', source: 'drive.json' });
    await fs.writeFile(path.join(f.catalogRoot, 'drive.json'), '{"description":"v2"}');
    assert.deepEqual((await f.inspect()).updateReasons, ['capability']);
    f.setConfig({ configured: 'third' });
    assert.deepEqual((await f.inspect()).updateReasons, ['capability', 'configuration']);
    await f.update();
    const third = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    assert.equal(third.record.version, '1.1.0');
    assert.equal((await readJson(third.record.snapshotFile)).config.configured, 'third');
    assert.deepEqual((await f.inspect()).updateReasons, []);
    await f.update('remove');
    assert.equal((await f.inspect()).state, 'available');
});

test('能力先完成配置再接入，执行时配置失效会保留原接入并允许解除', async t => {
    const f = await fixture(t, { id: 'google-drive', kind: 'tool', source: 'drive.json' });
    f.item.bindings.project = null;
    const error = '请先在工作台完成文档服务授权';
    let authorized = false;
    f.service.runtimePlanner = async () => {
        if (!authorized) { throw new Error(error); }
        return { config: { authorization: 'fixture' }, files: [], stage: async () => {} };
    };
    const preview = action => f.service.preview({ ...f.request, action });
    const apply = plan => f.service.apply({ projectId: f.request.projectId, planId: plan.id });
    let entry = await f.inspect();
    assert.equal(entry.state, 'not-ready');
    assert.equal(entry.ready, false);
    assert.equal(entry.readinessReason, error);
    await assert.rejects(preview('install'), /文档服务授权/);

    authorized = true;
    entry = await f.inspect();
    assert.equal(entry.state, 'available');
    assert.equal(entry.ready, true);
    assert.equal(entry.readinessReason, '');
    await f.update('install');
    const { file } = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    const installed = await fs.readFile(file, 'utf8');
    const update = await preview('update');
    authorized = false;
    await assert.rejects(apply(update), /文档服务授权/);
    entry = await f.inspect();
    assert.equal(entry.state, 'installed');
    assert.equal(entry.ready, false);
    assert.equal(entry.readinessReason, error);
    assert.equal(await fs.readFile(file, 'utf8'), installed);
    await f.update('remove');
    assert.equal((await f.inspect()).installedVersion, null);
});

test('分支往返刷新检测规则状态，拒绝过期的写入预览', async t => {
    const f = await fixture(t, { id: 'task-scope' });
    const agents = path.join(f.root, 'AGENTS.md');
    f.git('branch', 'original');
    await f.update('install');
    const installed = await fs.readFile(agents, 'utf8');
    assert.match(installed, /# Installed/);
    assert.equal((await f.inspect()).state, 'installed');
    f.git('add', 'AGENTS.md');
    f.git('commit', '-m', 'Install fixture rule');
    const plan = await f.service.preview({ ...f.request, action: 'update' });
    f.git('switch', 'original');
    assert.equal((await f.inspect()).state, 'drifted');
    assert.equal(f.git('status', '--porcelain'), '');
    await assert.rejects(f.service.apply({ projectId: f.request.projectId, planId: plan.id }), /重新预览/);
    assert.equal(await fs.readFile(agents, 'utf8'), '# Team\n');
    f.git('switch', '--detach', 'main');
    const detached = await f.service.inspect(f.request);
    assert.equal(detached.branch, null);
    assert.match(detached.head, /^[a-f0-9]{40}$/);
    assert.equal(detached.entries[0].state, 'installed');
    assert.equal(await fs.readFile(agents, 'utf8'), installed);
});

test('OpenSpec 基础规范和手册从应用副本接入，跨工作树共用且随发布完整更新', async t => {
    const id = 'openspec-driven-development';
    const f = await fixture(t, { id });
    const guide = 'agent-workbench/openspec-opsx-guide.md';
    const text = '# 使用 OpenSpec 进行规范驱动开发\n\n[团队 OPSX 使用手册](' + guide + ')\n';
    const source = path.join(f.catalogRoot, 'rule.md');
    const manual = path.join(f.catalogRoot, guide);
    f.item.versions[0].guide = guide;
    await fs.mkdir(path.dirname(manual));
    await fs.writeFile(source, text);
    await fs.writeFile(manual, '# 第一版\n');
    f.service.resolveNode = async () => { throw new Error('规则无需部署 Node.js 运行时'); };
    f.git('remote', 'add', 'origin', 'git@github.com:team/game.git');
    const secondRoot = path.join(f.home, 'linked');
    f.git('worktree', 'add', '-b', 'linked', secondRoot);
    let activeRoot = f.root;
    f.service.capabilities.context = (projectId, host) => ({ projectId, root: activeRoot, host });

    const plan = await f.update('install', 'dsh');
    const entry = plan.files.find(file => file.path.endsWith('/.dsh/AGENTS.md'));
    const guideCopy = plan.files.find(file => file.section === '团队 OPSX 使用手册');
    assert.ok(entry && guideCopy);
    assert.match(await fs.readFile(entry.path, 'utf8'), /github\.com\/team\/game/);
    assert.equal(await fs.readFile(guideCopy.path, 'utf8'), '# 第一版\n');
    assert.equal(f.git('status', '--porcelain'), '');

    activeRoot = secondRoot;
    assert.equal((await f.inspect('dsh')).state, 'installed');
    assert.equal((await f.inspect('codex')).state, 'available');
    f.item.latest = '1.1.0';
    f.item.versions.unshift({ ...f.item.versions[0], version: '1.1.0' });
    await fs.writeFile(manual, '# 第二版\n');
    assert.deepEqual((await f.inspect('dsh')).updateReasons, ['capability']);
    await f.update('update', 'dsh');
    assert.equal(await fs.readFile(guideCopy.path, 'utf8'), '# 第二版\n');
    assert.equal(f.git('-C', secondRoot, 'status', '--porcelain'), '');
    await f.update('remove', 'dsh');
    await assert.rejects(fs.stat(entry.path), { code: 'ENOENT' });
    await assert.rejects(fs.stat(guideCopy.path), { code: 'ENOENT' });
    activeRoot = f.root;
    assert.equal((await f.inspect('dsh')).state, 'available');
});

test('原生入口只覆盖目标 Skill，解除接入恢复原值', async t => {
    const f = await fixture(t, { id: 'example', kind: 'skill', source: 'sample/SKILL.md' });
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), '---\nname: example\ndescription: Fixture\n---\n\nNew skill.\n');
    const skill = path.join(f.root, '.agents/skills/example/SKILL.md');
    await fs.mkdir(path.dirname(skill), { recursive: true });
    await fs.writeFile(skill, 'existing skill\n');
    const referenceName = 'reference [draft].md';
    await fs.writeFile(path.join(f.catalogRoot, 'sample', referenceName), 'Included reference.\n');
    const exclude = f.git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
    const manual = '/personal.txt\n';
    await fs.writeFile(exclude, manual);
    const plan = await f.service.preview({ ...f.request, action: 'install' });
    assert.ok(plan.files.some(entry => entry.path === exclude && entry.section === 'Skill 本地忽略规则'));
    assert.equal(await fs.readFile(exclude, 'utf8'), manual);
    await f.service.apply({ projectId: f.request.projectId, planId: plan.id });
    assert.ok(plan.files.some(entry => entry.path === skill && entry.kind === '覆盖'));
    assert.match(await fs.readFile(skill, 'utf8'), /New skill/);
    const reference = path.join(path.dirname(skill), referenceName);
    assert.equal(await fs.readFile(reference, 'utf8'), 'Included reference.\n');
    assert.equal(f.git('status', '--short', '--untracked-files=all'), '');
    const installedRules = await fs.readFile(exclude, 'utf8');
    await f.update();
    assert.equal(await fs.readFile(exclude, 'utf8'), installedRules);
    const extra = '.agents/skills/example/reference d.md';
    await fs.writeFile(path.join(f.root, extra), 'Project file.\n');
    assert.equal(f.git('ls-files', '--others', '--exclude-standard', '-z'), extra + '\0');
    await fs.unlink(path.join(f.root, extra));
    await f.update('remove');
    assert.equal(await fs.readFile(skill, 'utf8'), 'existing skill\n');
    await assert.rejects(fs.access(reference), { code: 'ENOENT' });
    assert.equal(await fs.readFile(exclude, 'utf8'), manual);
    assert.equal(f.git('status', '--short', '--untracked-files=all'), '?? .agents/skills/example/SKILL.md');
});

test('Skill 接入预览指出已经跟踪的文件和优先级更高的 Git 规则', async t => {
    const f = await fixture(t, { id: 'example', kind: 'skill', source: 'sample/SKILL.md' });
    const skill = '.agents/skills/example/SKILL.md';
    const reference = '.agents/skills/example/reference.md';
    await fs.mkdir(path.dirname(path.join(f.root, skill)), { recursive: true });
    await fs.writeFile(path.join(f.root, skill), 'Tracked Skill.\n');
    await fs.writeFile(path.join(f.root, '.gitignore'), '!/' + reference + '\n');
    f.git('add', '--', skill, '.gitignore');
    f.git('commit', '-m', 'Track project Skill and Git rule');
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), '---\nname: example\ndescription: Fixture\n---\n\nNew skill.\n');
    await fs.writeFile(path.join(f.catalogRoot, 'sample/reference.md'), 'Included reference.\n');
    const plan = await f.update('install');
    assert.ok(plan.reason.includes('Git 已跟踪的 Skill 文件仍会显示变更：' + skill));
    assert.ok(plan.reason.includes('项目 .gitignore 的反向规则优先，这些文件可能仍出现在 Git 变更中：' + reference));
    assert.equal(f.git('diff', '--name-only'), skill);
    assert.equal(f.git('ls-files', '--others', '--exclude-standard'), reference);
    assert.equal(f.git('diff', '--cached', '--name-only'), '');
});

test('linked worktree 解除 Skill 接入时保留同一仓库另一工作树的忽略规则', async t => {
    const f = await fixture(t, { id: 'example', kind: 'skill', source: 'sample/SKILL.md' });
    const linked = path.join(f.home, 'linked');
    f.git('worktree', 'add', '--quiet', '--detach', linked);
    const linkedRequest = { ...f.request, projectId: 'linked' };
    const context = f.service.capabilities.context;
    f.service.capabilities.context = (projectId, host) => projectId === 'linked'
        ? { projectId, host, root: linked } : context(projectId, host);
    const exclude = f.git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
    const manual = '/personal.txt';
    await fs.writeFile(exclude, manual);
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), '---\nname: example\ndescription: Fixture\n---\n\nNew skill.\n');
    await f.update('install');
    const linkedPlan = await f.service.preview({ ...linkedRequest, action: 'install' });
    assert.ok(linkedPlan.files.some(entry => entry.path === exclude));
    await f.service.apply({ projectId: linkedRequest.projectId, planId: linkedPlan.id });
    const gitLinked = (...args) => f.git('-C', linked, ...args);
    const relative = '.agents/skills/example/SKILL.md';
    assert.equal(gitLinked('status', '--short', '--untracked-files=all'), '');
    await f.update('remove');
    assert.equal(gitLinked('check-ignore', relative), relative);
    assert.equal(gitLinked('check-ignore', 'personal.txt'), 'personal.txt');
    const remove = await f.service.preview({ ...linkedRequest, action: 'remove' });
    await f.service.apply({ projectId: linkedRequest.projectId, planId: remove.id });
    assert.equal(await fs.readFile(exclude, 'utf8'), manual + '\n');
    await assert.rejects(fs.access(path.join(linked, relative)), { code: 'ENOENT' });
});

test('上次事务中断时按记录恢复且刷新不写宿主文件', async t => {
    const f = await fixture(t, { id: 'task-scope' });
    await f.update('install');
    const l = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    const file = path.join(f.root, 'AGENTS.md');
    const before = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, 'interrupted\n');
    const mode = (await fs.lstat(file)).mode & 0o777;
    await writeJson(l.journal, { operationId: 'interrupted', edits: [{ path: file, before, after: 'interrupted\n', mode, beforeMode: mode }] });
    assert.equal((await f.inspect()).state, 'drifted');
    assert.equal(await fs.readFile(file, 'utf8'), 'interrupted\n');
    const recovery = await f.service.preview({ ...f.request, action: 'update' });
    assert.equal(recovery.recovery, true);
    assert.equal(await fs.readFile(file, 'utf8'), 'interrupted\n');
    assert.deepEqual(await f.service.apply({ projectId: f.request.projectId, planId: recovery.id }), { ok: true, recovered: true });
    assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.equal((await f.inspect()).state, 'installed');
});

test('飞书缺陷的完整宿主副本与运行配置脱离工作台目录', async t => {
    const f = await fixture(t, { id: 'feishu-defect-agent', kind: 'skill', source: 'sample/SKILL.md' });
    await fs.cp(path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.4.0'), path.join(f.catalogRoot, 'sample'),
        { recursive: true });
    const runtime = 'const s = require(process.argv[2]); process.stdout.write(JSON.stringify(s.config));';
    f.setStage(({ directory }) => fs.writeFile(path.join(directory, 'installed-capability-runtime.cjs'), runtime));
    await f.update('install');
    const { record } = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    const directory = path.dirname(record.registration.file);
    const contents = await fs.readFile(record.registration.file, 'utf8');
    assert.match(contents, /逐条调度/);
    assert.match(contents, /scripts\/run-installed.cjs/);
    assert.doesNotMatch(contents, /已安装的完整 Skill：|\/Users\//);
    await fs.access(path.join(directory, 'references', 'binding.md'));
    await fs.access(path.join(directory, 'scripts', 'defects.mjs'));
    await fs.rename(f.userDataPath, f.userDataPath + '-offline');
    await fs.rename(f.catalogRoot, f.catalogRoot + '-offline');
    const reply = execFileSync(process.execPath, [path.join(directory, 'scripts/run-installed.cjs'), 'doctor'], {
        cwd: f.root, env: { ...process.env, HOME: f.home }, encoding: 'utf8'
    });
    assert.deepEqual(JSON.parse(reply), { configured: 'first' });
});

test('飞书缺陷更新后按宿主登记启动工具，解除时恢复原配置', async t => {
    const f = await fixture(t, { id: 'feishu-defect-agent', kind: 'skill', source: 'sample/SKILL.md' });
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), '---\nname: feishu-defect-agent\ndescription: 旧版夹具\n---\n\n旧版技能。\n');
    for (const host of ['codex', 'claude']) { await f.update('install', host); }
    const latest = '1.5.0';
    f.item.latest = latest;
    f.item.versions.unshift({ version: latest, source: 'guided/SKILL.md' });
    await fs.cp(path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.5.0'), path.join(f.catalogRoot, 'guided'),
        { recursive: true });
    const server = 'workbench-feishu-defect-agent';
    for (const host of ['codex', 'claude']) {
        assert.deepEqual((await f.inspect(host)).updateReasons, ['capability']);
        await f.update('update', host);
        const { record } = await f.service.ledger({ ...f.request, host, root: f.root }, f.item.id);
        assert.equal(record.mcp.name, server);
        assert.equal(record.mcp.entry.args.at(-1), '--mcp');
        const config = await fs.readFile(record.mcp.file, 'utf8');
        const entry = host === 'codex' ? parseToml(config).mcp_servers[server] : JSON.parse(config).projects[f.root].mcpServers[server];
        assert.deepEqual(entry.args, record.mcp.entry.args);
        assert.equal(f.git('status', '--short', '--untracked-files=all'), '');
    }
    f.item.latest = '1.5.1';
    f.item.versions.unshift({ version: f.item.latest, source: 'guided/SKILL.md' });
    for (const host of ['codex', 'claude']) {
        const ctx = { ...f.request, host, root: f.root };
        const { record: previous } = await f.service.ledger(ctx, f.item.id);
        assert.deepEqual((await f.inspect(host)).updateReasons, ['capability']);
        assert.deepEqual((await f.update('update', host)).updateReasons, ['capability']);
        const { record } = await f.service.ledger(ctx, f.item.id);
        assert.equal(record.version, '1.5.1');
        assert.equal(record.sourceDigest, previous.sourceDigest);
        assert.equal(record.configRevision, previous.configRevision);
        assert.equal(record.mcp.entry.args.at(-1), '--mcp');
    }

    for (const version of ['1.6.0', '1.6.1', '1.6.2', '1.6.3', '1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13']) {
        f.item.latest = version;
        f.item.versions.unshift({ version, source: 'resumable-' + version + '/SKILL.md' });
        await fs.cp(path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-' + version),
            path.join(f.catalogRoot, 'resumable-' + version), { recursive: true });
        for (const host of ['codex', 'claude']) {
            const ctx = { ...f.request, host, root: f.root };
            const { record: previous } = await f.service.ledger(ctx, f.item.id);
            const expectedReasons = ['1.6.6', '1.6.7'].includes(version) ? ['capability', 'git-ignore'] : ['capability'];
            assert.deepEqual((await f.update('update', host)).updateReasons, expectedReasons);
            const { record } = await f.service.ledger(ctx, f.item.id);
            assert.equal(record.version, version);
            assert.notEqual(record.sourceDigest, previous.sourceDigest);
            assert.equal(record.configRevision, previous.configRevision);
            assert.equal(record.mcp.entry.args.at(-1), '--mcp');
            const contents = await fs.readFile(record.registration.file, 'utf8');
            assert.match(contents, /run-installed\.cjs/);
            assert.match(contents, /resume/);
            if (['1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(version)) {
                assert.match(contents, /workbench_feishu_defect_prepare/);
                assert.match(contents, /workbench_feishu_defect_run/);
            }
            assert.equal(f.git('status', '--short', '--untracked-files=all'), '');
        }
    }
    for (const host of ['codex', 'claude']) {
        const { record } = await f.service.ledger({ ...f.request, host, root: f.root }, f.item.id);
        await f.update('remove', host);
        await assert.rejects(fs.access(record.mcp.file), { code: 'ENOENT' });
    }
});

test('旧 Skill 转发入口可更新为完整副本，并保留解除时的原文件', async t => {
    const f = await fixture(t, { id: 'example', kind: 'skill', source: 'sample/SKILL.md' });
    const ctx = { ...f.request, root: f.root };
    const skill = path.join(f.root, '.agents/skills/example/SKILL.md');
    await fs.mkdir(path.dirname(skill), { recursive: true });
    await fs.writeFile(skill, 'Original project skill.\n', { mode: 0o644 });
    const current = '---\nname: example\ndescription: Fixture\n---\n\nInstalled skill.\n';
    await fs.writeFile(path.join(f.catalogRoot, 'sample/SKILL.md'), current);
    await fs.writeFile(path.join(f.catalogRoot, 'sample/reference.md'), 'Included reference.\n');
    await f.update('install');
    const { file, record } = await f.service.ledger(ctx, f.item.id);
    const legacyDirectory = path.join(f.service.legacyRoot, path.relative(f.service.root, record.directory));
    const legacyFile = path.join(path.dirname(legacyDirectory), 'active.json');
    const forwarding = 'Read the installed skill at ' + path.join(legacyDirectory, 'skill/SKILL.md') + '\n';
    const old = { ...record, nativeFiles: undefined, skillIgnore: undefined };
    const { file: exclude, block } = record.skillIgnore;
    const ignoreRules = await fs.readFile(exclude, 'utf8');
    await fs.writeFile(exclude, ignoreRules.replace(block, ''));
    await fs.mkdir(path.dirname(legacyDirectory), { recursive: true });
    await fs.rename(record.directory, legacyDirectory);
    await fs.unlink(file);
    await writeJson(legacyFile, { ...old, directory: legacyDirectory, snapshotFile: path.join(legacyDirectory, 'snapshot.json'),
        registration: { ...record.registration, content: forwarding } });
    await fs.writeFile(skill, forwarding);
    await fs.unlink(path.join(path.dirname(skill), 'reference.md'));

    assert.deepEqual((await f.inspect()).updateReasons, ['standalone', 'git-ignore']);
    const updated = await f.update();
    assert.ok(updated.updateReasons.includes('git-ignore'));
    assert.equal((await f.inspect()).state, 'installed');
    assert.deepEqual((await f.inspect()).updateReasons, []);
    assert.equal(f.git('status', '--short', '--untracked-files=all'), '');
    assert.equal(await fs.readFile(skill, 'utf8'), current);
    assert.equal(await fs.readFile(path.join(path.dirname(skill), 'reference.md'), 'utf8'), 'Included reference.\n');
    await f.update('remove');
    assert.equal(await fs.readFile(skill, 'utf8'), 'Original project skill.\n');
    assert.equal((await fs.stat(skill)).mode & 0o777, 0o644);
    assert.equal((await f.service.ledger(ctx, f.item.id)).record, null);
    await fs.access(legacyFile);
});

test('更新仅登记插件的 DSH Skill 会补齐项目内完整副本和本地忽略规则', async t => {
    const f = await fixture(t, { id: 'feishu-defect-agent', kind: 'skill', source: 'sample/SKILL.md' });
    f.service.hosts.env = { DSH_HOME: path.join(f.home, 'dsh') };
    await fs.cp(path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.5.0'), path.join(f.catalogRoot, 'sample'),
        { recursive: true });
    const skill = path.join(f.root, '.dsh/skills/feishu-defect-agent/SKILL.md');
    const runner = path.join(path.dirname(skill), 'scripts/run-installed.cjs');
    const ctx = { ...f.request, root: f.root, host: 'dsh' };
    await f.update('install', 'dsh');
    const { file, record } = await f.service.ledger(ctx, f.item.id);
    const { registration, nativeFiles, skillIgnore, ...old } = record;
    assert.equal(registration.file, skill);
    assert.equal((await f.inspect('dsh')).state, 'installed');
    await Promise.all(nativeFiles.map(entry => fs.unlink(entry.file)));
    await fs.writeFile(skillIgnore.file, (await fs.readFile(skillIgnore.file, 'utf8')).replace(skillIgnore.block, ''));
    await writeJson(file, old);

    const previous = await f.inspect('dsh');
    assert.equal(previous.state, 'drifted');
    assert.match(previous.reason, /缺少 DeepSeek Harness 原生 Skill 副本/);
    assert.equal(previous.ready, true);

    const plan = await f.update('update', 'dsh');
    assert.ok(plan.files.some(entry => entry.path === skill && entry.kind === '新增'));
    assert.ok(plan.files.some(entry => entry.path === skillIgnore.file));
    assert.match(await fs.readFile(skill, 'utf8'), /^---\nname: feishu-defect-agent\n/);
    assert.match(await fs.readFile(runner, 'utf8'), /'\.dsh': 'dsh'/);
    assert.match(await fs.readFile(path.join(path.dirname(skill), 'references/binding.md'), 'utf8'), /启动前向导/);
    assert.equal(f.git('check-ignore', '.dsh/skills/feishu-defect-agent/SKILL.md'), '.dsh/skills/feishu-defect-agent/SKILL.md');
    assert.equal((await f.inspect('dsh')).state, 'installed');
    await f.update('remove', 'dsh');
    await assert.rejects(fs.access(skill), { code: 'ENOENT' });
    assert.equal((await f.inspect('dsh')).state, 'available');
});

test('解除其中一个旧 DSH 接入后，共用插件保留其他安装并读取解除记录', async t => {
    const f = await fixture(t, { id: 'task-scope', source: 'task-scope.md' });
    const second = { ...f.item, id: 'portable-paths', name: 'portable-paths',
        versions: [{ version: '1.0.0', source: 'portable-paths.md' }] };
    await fs.writeFile(path.join(f.catalogRoot, 'portable-paths.md'), '# Remaining rule\n');
    f.service.capabilities.list = async () => ({ items: [f.item, second] });
    f.service.hosts.env = { DSH_HOME: path.join(f.home, 'dsh') };
    const legacy = new AgentInstallation({ ...f.service, installDataPath: f.userDataPath });
    const request = { ...f.request, host: 'dsh' };
    const apply = async (service, action, capabilityId) => {
        const plan = await service.preview({ ...request, action, capabilityId });
        await service.apply({ projectId: request.projectId, planId: plan.id });
    };
    await apply(legacy, 'install', f.item.id);
    await apply(legacy, 'install', second.id);
    await apply(f.service, 'remove', f.item.id);
    const { installedEntry } = require('../src/main/dsh-host-adapter');
    const patch = path.join(f.service.hosts.env.DSH_HOME, 'profiles/desktop/cordis.patch.yml');
    const { runnerPath } = installedEntry(f.service.installDataPath).config;
    assert.ok((await fs.readFile(patch, 'utf8')).includes(runnerPath));
    const bridge = spawnSync(runnerPath, ['--host', 'dsh'], { cwd: f.root, encoding: 'utf8',
        input: JSON.stringify({ hook_event_name: 'system-prompt/assemble', cwd: f.root }) });
    assert.equal(bridge.status, 0, bridge.stdout || bridge.stderr);
    const reply = JSON.parse(bridge.stdout);
    assert.match(reply.hookSpecificOutput.additionalContext, /Remaining rule/);
    assert.doesNotMatch(reply.hookSpecificOutput.additionalContext, /task-scope/);
    await apply(f.service, 'remove', second.id);
    const remaining = await fs.readFile(patch, 'utf8').catch(error => {
        if (error.code === 'ENOENT') { return ''; }
        throw error;
    });
    assert.doesNotMatch(remaining, /openspec-gui-workbench/);
});

test('Codex 原生登记文档工具和 CV MCP，解除只恢复目标条目', async t => {
    for (const [id, kind, server] of [['feishu', 'tool', 'workbench-feishu'], ['cv-test1', 'mcp', 'cv-test1']]) {
        const f = await fixture(t, { id, kind, source: 'tool.json' });
        const file = path.join(f.root, '.codex', 'config.toml');
        await fs.mkdir(path.dirname(file));
        await fs.writeFile(file, '[mcp_servers.other]\ncommand = "other"\n\n[mcp_servers.' + server + ']\ncommand = "original"\n');
        const read = async () => parseToml(await fs.readFile(file, 'utf8')).mcp_servers;
        await f.update('install');
        const installed = (await read())[server];
        if (kind === 'tool') { assert.equal(installed.args.at(-1), '--mcp'); }
        else { assert.match(installed.http_headers_helper, /--cv-headers/); }
        assert.equal((await read()).other.command, 'other');
        assert.equal((await f.inspect()).state, 'installed');
        await f.update('remove');
        assert.equal((await read())[server].command, 'original');
        assert.equal((await read()).other.command, 'other');
    }
});

test('DeepSeek Harness 在工作区外接入 CV MCP，更新凭据引用并解除登记', async t => {
    const f = await fixture(t, { id: 'cv-test1', kind: 'mcp', source: 'cv.json' });
    const dshHome = path.join(f.home, 'dsh');
    f.service.hosts.env = { DSH_HOME: dshHome };
    f.service.hosts.inspectCapabilityHost = async () => ({ status: 'available', version: '0.2.2-rc.5' });
    f.setConfig({ credential: 'first-ref' });
    const ctx = { ...f.request, root: f.root, host: 'dsh' };
    const patch = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
    await f.update('install', 'dsh');
    const first = (await f.service.ledger(ctx, f.item.id)).record;
    assert.equal(first.dsh.file, patch);
    assert.equal((await readJson(first.snapshotFile)).config.credential, 'first-ref');
    assert.equal(f.git('status', '--porcelain'), '');
    assert.equal((await f.inspect('dsh')).state, 'installed');

    f.setConfig({ credential: 'second-ref' });
    assert.deepEqual((await f.inspect('dsh')).updateReasons, ['configuration']);
    await f.update('update', 'dsh');
    const updated = (await f.service.ledger(ctx, f.item.id)).record;
    assert.equal((await readJson(updated.snapshotFile)).config.credential, 'second-ref');
    assert.notEqual(updated.revision, first.revision);
    await f.update('remove', 'dsh');
    assert.equal((await f.inspect('dsh')).state, 'available');
    assert.equal(f.git('status', '--porcelain'), '');
});

test('只在当前工作树隐藏共享同名 Skill，保留其源码并能恢复', async t => {
    const f = await sharedSkillFixture(t);
    await fs.writeFile(f.shared, 'Shared skill\n');
    await f.update('install');
    const { record } = await f.service.ledger({ ...f.request, root: f.root }, f.item.id);
    assert.equal(record.shadow.source, f.shared);
    assert.equal((await f.inspect()).ready, true);
    await f.update();
    await f.update('remove');
    assert.equal(await fs.readFile(f.shared, 'utf8'), 'Shared skill\n');
    await assert.rejects(fs.access(record.shadow.file), { code: 'ENOENT' });
});

test('Claude Code 复用有效的项目共享 Skill，保留项目内容和安装记录', async t => {
    const f = await sharedSkillFixture(t);
    const request = { ...f.request, host: 'claude' };
    const ledger = await f.service.ledger({ ...request, root: f.root }, f.item.id);
    const source = '---\nname: example\ndescription: Shared fixture\n---\n\nProject skill.\n';
    await fs.writeFile(f.shared, source);
    f.git('add', '.agents/skills', '.claude/skills');
    f.git('commit', '-m', 'Track shared fixture skill');
    assert.equal((await f.inspect('claude')).state, 'reused');
    const reused = await f.service.preview({ ...request, action: 'install' });
    assert.equal(reused.reused, true);
    assert.deepEqual(reused.files, []);
    assert.deepEqual(await f.service.apply({ projectId: request.projectId, planId: reused.id }), { ok: true, reused: true });
    assert.equal(await fs.readFile(f.shared, 'utf8'), source);
    assert.equal(f.git('status', '--porcelain'), '');
    await assert.rejects(fs.access(ledger.directory), { code: 'ENOENT' });

    const stale = await f.service.preview({ ...request, action: 'install' });
    const edited = source + '\nUpdated by project.\n';
    await fs.writeFile(f.shared, edited);
    await assert.rejects(f.service.apply({ projectId: request.projectId, planId: stale.id }), /重新预览/);
    assert.equal(await fs.readFile(f.shared, 'utf8'), edited);

    for (const invalid of ['Missing frontmatter\n', source.replace('name: example', 'name: different')]) {
        await fs.writeFile(f.shared, invalid);
        const row = await f.inspect('claude');
        assert.equal(row.state, 'not-ready');
        assert.match(row.reason, /Skill/);
        await assert.rejects(f.service.preview({ ...request, action: 'install' }), /Skill/);
        assert.equal(await fs.readFile(f.shared, 'utf8'), invalid);
    }
    await assert.rejects(fs.access(ledger.directory), { code: 'ENOENT' });
});

test('共享目录新增 Claude Code Skill 后可单独移除，Codex 保留已有接入', async t => {
    const f = await sharedSkillFixture(t);
    const codexScope = { ...f.request, root: f.root };
    const config = path.join(f.home, '.codex/config.toml');
    const originalConfig = 'model = "fixture-model"\n';
    await fs.mkdir(path.dirname(config));
    await fs.writeFile(config, originalConfig);
    await f.update('install');
    const { record: codex } = await f.service.ledger(codexScope, f.item.id);
    const codexSource = await fs.readFile(codex.registration.file, 'utf8');
    assert.equal((await f.inspect()).state, 'installed');
    assert.equal((await f.inspect('claude')).state, 'available');
    await assert.rejects(fs.access(f.shared), { code: 'ENOENT' });

    await f.update('install', 'claude');
    assert.match(await fs.readFile(f.shared, 'utf8'), /New skill/);
    const settings = parseToml(await fs.readFile(config, 'utf8'));
    assert.equal(settings.model, 'fixture-model');
    assert.deepEqual(settings.skills.config.map(rule => ({ ...rule })), [{ path: f.shared, enabled: false }]);
    assert.equal((await f.inspect()).state, 'installed');
    assert.equal((await f.inspect('claude')).state, 'installed');

    await f.update('remove', 'claude');
    await assert.rejects(fs.access(f.shared), { code: 'ENOENT' });
    assert.equal(await fs.readFile(config, 'utf8'), originalConfig);
    assert.equal(await fs.readlink(path.join(f.root, '.agents/skills')), '../.claude/skills');
    assert.equal(await fs.readFile(codex.registration.file, 'utf8'), codexSource);
    assert.equal((await f.service.ledger(codexScope, f.item.id)).record.revision, codex.revision);
    assert.equal((await f.inspect()).state, 'installed');
    assert.equal((await f.inspect('claude')).state, 'available');
});

test('部署期间宿主入口被外部修改时保留已生效的安装和外部改动', async t => {
    const f = await fixture(t, { id: 'google-drive', kind: 'tool', source: 'drive.json' });
    await f.update('install');
    const scope = { ...f.request, root: f.root };
    const { record } = await f.service.ledger(scope, f.item.id);
    f.setConfig({ configured: 'second' });
    const target = path.join(f.root, '.codex/config.toml');
    const original = await fs.readFile(target, 'utf8');
    f.setStage(() => fs.writeFile(target, original + '# External change\n'));
    await assert.rejects(f.update(), /重新预览/);
    assert.equal((await f.service.ledger(scope, f.item.id)).record.revision, record.revision);
    assert.equal(await fs.readFile(target, 'utf8'), original + '# External change\n');
});
