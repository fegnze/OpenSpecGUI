'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { DshRegistration } = require('../src/main/dsh-registration');
const { inspectDsh } = require('../src/main/dsh-host-adapter');
const installer = require('../src/main/installed-dsh-registration');
const guards = require('../src/main/installed-portable-guard');
const { readInstalledVerification } = require('../src/main/host-verification');
const { WIKI_LIST } = require('../src/main/feishu-wiki-tools');

const sha = value => createHash('sha256').update(value).digest('hex');

async function temp(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-dsh-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    return fs.realpath(directory);
}

async function apply(edits) {
    for (const edit of edits) {
        if (edit.after === null) { await fs.unlink(edit.path); }
        else {
            await fs.mkdir(path.dirname(edit.path), { recursive: true });
            await fs.writeFile(edit.path, edit.after, { mode: edit.mode });
        }
    }
}

test('DSH CV MCP 只使用当前工作树和修订的独立接入，凭据不进入描述及错误', async t => {
    const fixture = await temp(t);
    const root = path.join(fixture, 'project');
    const sibling = path.join(root, 'nested-worktree');
    const userDataPath = path.join(fixture, 'standalone');
    const legacyUserDataPath = path.join(fixture, 'legacy');
    await fs.mkdir(path.join(sibling, '.git'), { recursive: true });
    await fs.mkdir(path.join(root, '.git'));
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, legacyUserDataPath, node,
        targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);

    const id = 'cv-test1';
    const revision = sha(id);
    const endpoint = 'https://fixture.example.test/mcp';
    const config = { endpoint, credential: 'cv-fixture' };
    const configRevision = sha(JSON.stringify(config));
    const authorization = 'Bearer cv_test_fixture';
    const file = 'installed-capability-runtime.cjs';
    const runtime = 'if (process.argv[3] !== "--cv-headers") process.exit(1);\n' +
        'process.stdout.write(JSON.stringify({ Authorization: ' + JSON.stringify(authorization) + ' }));\n';
    async function install(base) {
        const location = path.join(base, 'agent-installations', sha(root), 'dsh', id);
        const directory = path.join(location, revision);
        const snapshotFile = path.join(directory, 'snapshot.json');
        const activeFile = path.join(location, 'active.json');
        const record = { id, host: 'dsh', kind: 'mcp', root, node, version: '1.0.0', revision,
            directory, snapshotFile, configRevision, files: [{ path: file, digest: sha(runtime) }] };
        const snapshot = { schema: 1, id, host: 'dsh', root, activeFile, revision, config, configRevision };
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(path.join(directory, file), runtime, { mode: 0o600 });
        await fs.writeFile(snapshotFile, JSON.stringify(snapshot), { mode: 0o600 });
        await fs.writeFile(activeFile, JSON.stringify(record), { mode: 0o600 });
        return { record, activeFile, snapshot };
    }
    function call(input, cwd = root, host = 'dsh') {
        const result = spawnSync(plan.dsh.entry.config.runnerPath, ['--cv-mcp', host], {
            cwd, input: JSON.stringify({ cwd: root, ...input }), encoding: 'utf8', timeout: 5000
        });
        assert.ifError(result.error);
        assert.equal(result.stderr, '');
        return { status: result.status, json: JSON.parse(result.stdout) };
    }
    await install(legacyUserDataPath);
    assert.deepEqual(call({ action: 'describe' }), { status: 0, json: {} });
    const { record, activeFile, snapshot } = await install(userDataPath);
    assert.deepEqual(call({ action: 'describe' }), { status: 0, json: { root, revision, endpoint } });
    assert.deepEqual(call({ action: 'authorization', revision }), { status: 0, json: { Authorization: authorization } });
    assert.deepEqual(call({ action: 'describe', cwd: sibling }, sibling), { status: 0, json: {} });
    assert.match(call({ action: 'describe' }, sibling).json.error, /工作目录与会话不匹配/);
    assert.match(call({ action: 'describe' }, root, 'codex').json.error, /请求无效/);
    assert.match(call({ action: 'authorization', revision: sha('stale') }).json.error, /已更新或解除/);

    const badRuntime = 'process.stdout.write(JSON.stringify({ error: ' + JSON.stringify(authorization) + ' })); process.exit(1);';
    await fs.writeFile(path.join(record.directory, file), badRuntime);
    assert.match(call({ action: 'authorization', revision }).json.error, /无法读取当前工作树的 CV MCP 凭据/);
    await fs.writeFile(activeFile, JSON.stringify({ ...record, files: [{ path: file, digest: sha(badRuntime) }] }));
    const failed = call({ action: 'authorization', revision });
    assert.equal(failed.status, 1);
    assert.match(failed.json.error, /无法读取当前工作树的 CV MCP 凭据/);
    assert.doesNotMatch(failed.json.error, /cv_test_fixture/);

    await fs.writeFile(record.snapshotFile, JSON.stringify({ ...snapshot, config: { ...config, endpoint: 'https://tampered.example.test/' } }));
    assert.match(call({ action: 'describe' }).json.error, /无法核对当前工作树的 CV MCP 接入/);
    await fs.writeFile(activeFile, JSON.stringify({ id, root, host: 'dsh', removed: true }));
    assert.deepEqual(call({ action: 'describe' }), { status: 0, json: {} });
    assert.match(call({ action: 'authorization', revision }).json.error, /已更新或解除/);
});

test('DSH 原生飞书工具按当前工作树发现并调用已配置文档和 Wiki 入口', async t => {
    const fixture = await temp(t);
    const root = path.join(fixture, 'project');
    const sibling = path.join(root, 'nested-worktree');
    await fs.mkdir(path.join(sibling, '.git'), { recursive: true });
    await fs.mkdir(path.join(root, '.git'));
    const userDataPath = path.join(fixture, 'standalone');
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const registration = new Map();
    loadPlugin({ on: () => {}, tools: { guard: () => {}, register: (tool, predicate) => registration.set(tool.name, { tool, predicate }) },
        logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });

    const name = 'workbench_feishu_read_configured_document';
    const { tool, predicate } = registration.get(name);
    const wiki = registration.get(WIKI_LIST);
    assert.equal(wiki.tool.parameters.properties.parent.type, 'string');
    assert.equal(tool.parameters.properties.title.type, 'string');
    assert.equal(Object.hasOwn(tool.parameters.properties, 'document'), false);
    const context = cwd => ({ signal: new AbortController().signal, agent: { session: {}, ctx: { get: service => ({
        workingDirectory: { get: () => cwd }, fs: { processPathFromHostPath: value => value }
    })[service] } } });
    assert.equal(await predicate.when(context(root)), false);
    const id = 'feishu';
    const revision = sha(id);
    const ledger = path.join(userDataPath, 'agent-installations', sha(root), 'dsh', id);
    const directory = path.join(ledger, revision);
    const file = 'installed-capability-runtime.cjs';
    const runtime = `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const input = JSON.parse(fs.readFileSync(0));
        assert.equal(process.argv[3], '--tools');
        const reply = input.action === 'list' ? { tools: [{ name: ${JSON.stringify(name)} }] } :
            { result: { content: input.arguments.title } };
        if (input.action === 'call') assert.equal(input.name, ${JSON.stringify(name)});
        process.stdout.write(JSON.stringify(reply));`;
    const record = { id, root, host: 'dsh', kind: 'tool', node, version: '3.1.0', revision, directory,
        snapshotFile: path.join(directory, 'snapshot.json'), files: [{ path: file, digest: sha(runtime) }] };
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, file), runtime, { mode: 0o600 });
    await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify(record), { mode: 0o600 });
    assert.equal(await predicate.when(context(root)), true);
    assert.equal(await predicate.when(context(sibling)), false);
    assert.deepEqual(await tool.execute({ title: 'Notebook' }, context(root)), { content: 'Notebook' });
    assert.equal(await wiki.predicate.when(context(root)), false);

    const updated = runtime.replaceAll(name, WIKI_LIST).replace('input.arguments.title', 'input.arguments.parent');
    await fs.writeFile(path.join(directory, file), updated);
    await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify({
        ...record, version: '3.2.0', files: [{ path: file, digest: sha(updated) }]
    }));
    assert.equal(await wiki.predicate.when(context(root)), true);
    assert.equal(await wiki.predicate.when(context(sibling)), false);
    assert.deepEqual(await wiki.tool.execute({ parent: 'wikiFixtureRoot1234567' }, context(root)), { content: 'wikiFixtureRoot1234567' });
});

test('DSH Google 工具登记符合 PTC 支持的参数结构', async t => {
    const fixture = await temp(t);
    const userDataPath = path.join(fixture, 'standalone');
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const tools = new Map();
    loadPlugin({ on: () => {}, tools: { guard: () => {}, register: tool => tools.set(tool.name, tool) },
        logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });

    const googleTools = [...tools.values()].filter(tool => /^google_(?:docs|drive)_/.test(tool.name));
    assert.ok(googleTools.length > 0);
    for (const { parameters } of googleTools) {
        const keywords = new Set(['type', 'description', 'enum', 'default']);
        for (const schema of Object.values(parameters.properties)) {
            assert.ok(Object.keys(schema).every(key => keywords.has(key)), JSON.stringify(schema));
        }
    }
    const read = tools.get('google_docs_read_document').parameters;
    const download = tools.get('google_drive_download_file').parameters;
    assert.deepEqual(read.required, ['document']);
    assert.equal(read.properties.document.type, 'string');
    assert.equal(read.properties.limit.type, 'integer');
    assert.deepEqual(download.required, ['fileId', 'localPath']);
    assert.equal(download.properties.localPath.type, 'string');
    assert.ok(download.properties.format.enum.includes('txt'));
});

test('独立插件替换同一旧登记，不重复挂载并保留用户补丁', async (t) => {
    const fixture = await temp(t);
    const userDataPath = path.join(fixture, 'standalone');
    const legacyUserDataPath = path.join(fixture, 'app-data');
    const targetPath = path.join(fixture, 'desktop', 'cordis.patch.yml');
    const oldEntry = { id: 'openspec-gui-workbench', name: '/old/app/plugin.mjs', config: { runnerPath: '/old/runner' } };
    await fs.mkdir(path.dirname(targetPath));
    const other = '- insert:\n  - name: example-custom\n    config: !secret opaque\n';
    const existing = other + '- ' + JSON.stringify({ insert: [oldEntry] }) + '\n';
    await fs.writeFile(targetPath, existing);
    await new DshRegistration({ userDataPath: legacyUserDataPath }).save({ targetPath, entry: oldEntry, verifiedSince: 1 });
    const options = { userDataPath, legacyUserDataPath, targetPath, node: await fs.realpath(process.execPath) };
    const plan = await installer.plan(options);
    await apply(plan.edits);
    const installed = await fs.readFile(targetPath, 'utf8');
    assert.ok(installed.startsWith(other));
    assert.equal(installed.match(/openspec-gui-workbench/g).length, 1);
    assert.doesNotMatch(installed, /\/old\//);
    assert.equal(await installer.inspect(plan.dsh), '');
    assert.deepEqual((await installer.plan({ ...options, previous: plan.dsh })).edits, []);
    await apply((await installer.plan({ ...options, previous: plan.dsh, remove: true })).edits);
    assert.equal(await fs.readFile(targetPath, 'utf8'), existing);
});

test('更新共享插件时保留历史能力登记，现存文件改动可被核对', async (t) => {
    const fixture = await temp(t);
    const userDataPath = path.join(fixture, 'standalone');
    const targetPath = path.join(fixture, 'desktop', 'cordis.patch.yml');
    const options = { userDataPath, targetPath, node: await fs.realpath(process.execPath) };
    const initial = await installer.plan(options);
    await apply(initial.edits);
    const pluginFile = initial.dsh.entry.name;
    const oldPlugin = '// 旧工作台提供的独立插件。\n';
    await fs.writeFile(pluginFile, oldPlugin);
    await fs.unlink(path.join(path.dirname(pluginFile), 'bridge.json'));
    const previous = { ...initial.dsh, files: initial.dsh.files.map(file => file.path === pluginFile
        ? { ...file, digest: sha(oldPlugin) } : file) };
    assert.equal(await installer.inspect(previous), '');
    const refreshed = await installer.plan({ ...options, previous });
    assert.ok(refreshed.edits.some(edit => edit.path === pluginFile));
    await apply(refreshed.edits);
    assert.equal(await installer.inspect(previous), '');
    assert.equal(await installer.inspect(refreshed.dsh), '');
    await fs.appendFile(pluginFile, '// 用户的编辑。\n');
    assert.match(await installer.inspect(previous), /文件已缺失或变化/);
});

test('独立插件逐项使用 DSH 原生提问，续接时可选择历史值', async (t) => {
    const fixture = await temp(t);
    const userDataPath = path.join(fixture, 'standalone');
    const root = path.join(fixture, 'project');
    const other = path.join(root, 'other-worktree');
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    await fs.mkdir(path.join(other, '.git'), { recursive: true });
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const id = 'feishu-defect-agent';
    const revision = sha(id);
    const ledger = path.join(userDataPath, 'agent-installations', sha(root), 'dsh', id);
    const directory = path.join(ledger, revision);
    const file = 'installed-capability-runtime.cjs';
    const fixtureCode = `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        assert.equal(process.argv[3], '--prepare-step');
        const input = JSON.parse(fs.readFileSync(0));
        const pending = (field, question) => ({ ready: false, status: 'awaiting_input', preparation_id: 'prep-test',
            expires_at: 100, next_question: { field, question_id: field + '-id', question } });
        let reply;
        if (!input.preparation_id && !input.resume) {
            assert.deepEqual(input, { mode: 'triage' });
            reply = pending('sources', '请给出飞书缺陷链接');
        } else if (input.answer?.field === 'repository.branch') {
            assert.deepEqual(input, { preparation_id: 'prep-test', answer: {
                field: 'repository.branch', question_id: 'repository.branch-id', value: 'feature/a' } });
            reply = { ready: true, preparation_id: 'prep-test' };
        } else {
            if (input.resume) assert.deepEqual(input, { resume: true });
            else assert.equal(input.preparation_id, 'prep-test');
            if (input.answer) assert.deepEqual(input.answer, { field: 'sources', question_id: 'sources-id',
                value: ['https://example.test/1', 'https://example.test/2'] });
            reply = pending('repository.branch', '请指定工作分支');
            reply.next_question.options = [{ label: '沿用 feature/a', value: 'feature/a' }];
        }
        process.stdout.write(JSON.stringify(reply));`;
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, file), fixtureCode, { mode: 0o600 });
    const record = { root, node, host: 'dsh', id, version: '1.6.0', revision, directory,
        snapshotFile: path.join(directory, 'snapshot.json'), files: [{ path: file, digest: sha(fixtureCode) }] };
    await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify(record), { mode: 0o600 });
    const registration = new Map();
    let cwd = root;
    const session = {};
    const agent = { session, ctx: { get: name => ({
        workingDirectory: { get: () => cwd }, fs: { processPathFromHostPath: value => value }
    })[name] } };
    const signal = new AbortController().signal;
    const questionsAsked = [];
    const responses = [{ custom: 'https://example.test/1 https://example.test/2' }, {}, { selected: ['沿用 feature/a'] }];
    const firstQuestion = Promise.withResolvers();
    const releaseFirst = Promise.withResolvers();
    const service = { async ask(request) {
        assert.equal(request.agent, agent);
        assert.equal(request.signal, signal);
        assert.equal(request.questions.length, 1);
        const [question] = request.questions;
        questionsAsked.push(question.question);
        if (questionsAsked.length === 1) {
            firstQuestion.resolve();
            await releaseFirst.promise;
        } else {
            assert.deepEqual(question.options, [{ label: '沿用 feature/a' }, { label: '手动填写新值' }]);
        }
        return { answers: [{ id: question.id, selected: [], ...responses.shift() }] };
    } };
    loadPlugin({ on: () => {}, get: name => name === 'userQuestions' ? service : undefined,
        tools: { guard: () => {}, register: (tool, predicate) => registration.set(tool.name, { tool, predicate }) },
        logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });
    const { tool, predicate } = registration.get('workbench_feishu_defect_prepare');
    assert.equal(tool.parameters.properties.resume.type, 'boolean');
    assert.equal(await predicate.when({ agent, signal }), true);
    const run = tool.execute({ choices: { mode: 'triage' } }, { agent, signal });
    await Promise.race([firstQuestion.promise, run]);
    try {
        await assert.rejects(tool.execute({ choices: { mode: 'triage' } }, { agent, signal }), /正在等待回答/);
        assert.deepEqual(questionsAsked, ['请给出飞书缺陷链接']);
    } finally { releaseFirst.resolve(); }
    const paused = await run;
    assert.deepEqual(paused, { ready: false, status: 'paused', preparation_id: 'prep-test', reason: 'cancelled' });
    assert.deepEqual(questionsAsked, ['请给出飞书缺陷链接', '请指定工作分支']);
    assert.deepEqual(await tool.execute({ resume: true }, { agent, signal }),
        { ready: true, preparation_id: 'prep-test' });
    assert.deepEqual(questionsAsked, ['请给出飞书缺陷链接', '请指定工作分支', '请指定工作分支']);
    cwd = other;
    assert.equal(await predicate.when({ agent, signal }), false);
    cwd = root;
    await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify({ ...record, version: '1.4.0' }));
    assert.equal(await predicate.when({ agent, signal }), false);
});

test('DSH 沿用原准备，只逐项追问准备和启动时的缺口', async t => {
    const fixture = await temp(t);
    const root = path.join(fixture, 'project');
    const userDataPath = path.join(fixture, 'standalone');
    await fs.mkdir(root);
    const init = spawnSync('/usr/bin/git', ['init', '--quiet', root]);
    assert.ifError(init.error);
    assert.equal(init.status, 0);
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const id = 'feishu-defect-agent';
    const revision = sha(id);
    const ledger = path.join(userDataPath, 'agent-installations', sha(root), 'dsh', id);
    const directory = path.join(ledger, revision);
    const activeFile = path.join(ledger, 'active.json');
    const snapshotFile = path.join(directory, 'snapshot.json');
    const version = '1.6.13';
    const file = 'installed-capability-runtime.cjs';
    const skillFile = 'skill/SKILL.md';
    const callsFile = path.join(fixture, 'calls.jsonl');
    const changedFile = path.join(fixture, 'changed-preflight');
    const skill = '# 测试';
    const receipt = { ready: true, preparation_id: 'prep-original' };
    const started = { status: 'awaiting_target', run_id: 'run-original', goal_objective: '本轮目标' };
    const question = { field: 'qa', question_id: 'qa-original', question: '本轮使用哪个飞书通知群？',
        options: [{ label: '沿用上次的群', value: 'oc_previous' }] };
    const pending = { ...receipt, ready: false, status: 'awaiting_input', next_question: question };
    const runtimeSource = require.resolve('../src/main/installed-capability-runtime.cjs');
    const fixtureRuntime = `
        const fs = require('node:fs');
        const { execute } = require(${JSON.stringify(runtimeSource)});
        const [file, mode] = process.argv.slice(2);
        const input = JSON.parse(fs.readFileSync(0));
        fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ mode, request: input }) + '\\n');
        execute(file, mode, [], { input }).then(result => process.stdout.write(JSON.stringify(result)), error => {
            process.stderr.write(error.message);
            process.exitCode = 1;
        });`;
    const fixtureDefects = `
        import fs from 'node:fs';
        const changedFile = ${JSON.stringify(changedFile)};
        export function main([command], { runtimeInput: request }) {
            if (command === 'start' && fs.existsSync(changedFile)) {
                fs.writeFileSync(changedFile, 'unavailable');
                return ${JSON.stringify(pending)};
            }
            if (command !== 'prepare') return ${JSON.stringify(started)};
            if (request.qa?.chat_id === 'oc_changed') fs.writeFileSync(changedFile, 'valid');
            if (request.answer) fs.rmSync(changedFile, { force: true });
            const unavailable = request.preparation_id && fs.existsSync(changedFile) && fs.readFileSync(changedFile, 'utf8') === 'unavailable';
            return unavailable || (request.mode === 'triage' && !request.qa) ? ${JSON.stringify(pending)} : ${JSON.stringify(receipt)};
        }`;
    await fs.mkdir(path.join(directory, 'skill', 'scripts'), { recursive: true });
    await Promise.all([
        fs.writeFile(path.join(directory, file), fixtureRuntime, { mode: 0o600 }),
        fs.writeFile(path.join(directory, 'skill', 'scripts', 'defects.mjs'), fixtureDefects, { mode: 0o600 }),
        fs.writeFile(path.join(directory, skillFile), skill, { mode: 0o600 }),
        fs.writeFile(snapshotFile, JSON.stringify({ root, id, activeFile, host: 'dsh', schema: 1, version,
            config: { stateDir: path.join(fixture, 'runtime'), installDataPath: userDataPath } }), { mode: 0o600 }),
        fs.writeFile(activeFile, JSON.stringify({ root, node, host: 'dsh', id, kind: 'skill',
            version, revision, directory, snapshotFile, files: [
                { path: file, digest: sha(fixtureRuntime) }, { path: skillFile, digest: sha(skill) }
            ] }), { mode: 0o600 })
    ]);
    const registration = new Map();
    const agent = { session: { id: 'session-original', header: {} }, ctx: { get: name => ({
        goals: { get: () => undefined }, workingDirectory: { get: () => root }, fs: { processPathFromHostPath: value => value }
    })[name] } };
    const signal = new AbortController().signal;
    const questions = [];
    const userQuestions = { async ask({ questions: asked }) {
        assert.equal(asked.length, 1);
        questions.push(asked[0]);
        return { answers: [{ id: question.question_id, selected: ['沿用上次的群'] }] };
    } };
    loadPlugin({ on: () => {}, get: name => name === 'userQuestions' ? userQuestions : undefined,
        tools: { guard: () => {}, register: (tool, predicate) => registration.set(tool.name, { tool, predicate }) },
        logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });
    const { tool, predicate } = registration.get('workbench_feishu_defect_prepare');
    assert.equal(await predicate.when({ agent, signal }), true);
    const checkout = { mode: 'triage', sources: ['https://example.test/issue/1'], repository: { branch: 'task' } };
    const complete = { ...checkout, qa: { chat_id: 'oc_confirmed' } };
    const awaitingGoal = { ...started, target_pending: 'native_goal_required' };
    const parseCalls = async () => (await fs.readFile(callsFile, 'utf8')).trim().split('\n').map(JSON.parse);
    const start = { mode: '--defect-dsh', request: { args: ['start'], input: { preparation_id: 'prep-original', confirmed: true } } };
    const status = { mode: '--defect-dsh', request: { args: ['status', '--run', 'run-original'] } };
    const answer = { mode: '--prepare-step', request: { preparation_id: 'prep-original',
        answer: { field: 'qa', question_id: question.question_id, value: 'oc_previous' } } };
    const asked = { id: question.question_id, question: question.question,
        options: [{ label: '沿用上次的群' }, { label: '手动填写新值' }] };
    assert.deepEqual(await tool.execute({ resume: true }, { agent, signal }), awaitingGoal);
    assert.deepEqual(await tool.execute({ choices: complete }, { agent, signal }), awaitingGoal);
    assert.deepEqual(questions, []);
    assert.deepEqual(await parseCalls(), [
        { mode: '--prepare-step', request: { resume: true } }, start, status,
        { mode: '--prepare-step', request: complete }, start, status
    ]);
    assert.deepEqual(await tool.execute({ choices: checkout }, { agent, signal }), awaitingGoal);
    assert.deepEqual(questions, [asked]);
    assert.deepEqual((await parseCalls()).slice(6), [
        { mode: '--prepare-step', request: checkout }, answer, start, status
    ]);
    const changed = { ...checkout, qa: { chat_id: 'oc_changed' } };
    assert.deepEqual(await tool.execute({ choices: changed }, { agent, signal }), awaitingGoal);
    assert.deepEqual(questions, [asked, asked]);
    assert.deepEqual((await parseCalls()).slice(10), [
        { mode: '--prepare-step', request: changed }, start,
        { mode: '--prepare-step', request: { preparation_id: 'prep-original' } }, answer, start, status
    ]);
});

test('DSH 在飞书缺陷运行入口读取当前会话原生 Goal，支持已安装版本和工作树隔离', async t => {
    const fixture = await temp(t);
    const root = path.join(fixture, 'project');
    const sibling = path.join(fixture, 'sibling');
    const userDataPath = path.join(fixture, 'standalone');
    await Promise.all([root, sibling].map(directory => fs.mkdir(path.join(directory, '.git'), { recursive: true })));
    const node = await fs.realpath(process.execPath);
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const id = 'feishu-defect-agent';
    const ledger = path.join(userDataPath, 'agent-installations', sha(root), 'dsh', id);
    const revision = sha(id);
    const directory = path.join(ledger, revision);
    const file = 'installed-capability-runtime.cjs';
    const readyFile = path.join(fixture, 'child-ready');
    const stoppedFile = path.join(fixture, 'child-stopped');
    const nestedScript = `
        const fs = require('node:fs');
        process.on('SIGTERM', () => {
            fs.writeFileSync(${JSON.stringify(stoppedFile)}, 'stopped');
            process.exit(0);
        });
        fs.writeFileSync(${JSON.stringify(readyFile)}, 'ready');
        setTimeout(() => process.exit(2), 5000);`;
    const fixtureRuntime = `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        assert.equal(process.argv[3], '--defect-dsh');
        const request = JSON.parse(fs.readFileSync(0));
        if (request.input?.fixture_cancel === true) {
            process.on('SIGTERM', () => {});
            require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(nestedScript)}], { stdio: 'ignore' })
                .once('exit', code => process.exit(code));
            return;
        }
        if (request.args[0] === 'host-link' && request.goal === null) {
            process.stdout.write(JSON.stringify({ error: { code: 'NATIVE_GOAL_REQUIRED', message: '本轮需原生 Goal',
                details: { run_id: 'run-original', goal_objective: '本轮目标' } } }));
            process.exit(1);
        }
        process.stdout.write(JSON.stringify(request));`;
    const skillFile = 'skill/SKILL.md';
    const skill = '# 测试';
    const record = { root, node, host: 'dsh', id, kind: 'skill', version: '1.6.7', revision, directory,
        snapshotFile: path.join(directory, 'snapshot.json'), files: [
            { path: file, digest: sha(fixtureRuntime) }, { path: skillFile, digest: sha(skill) }
        ] };
    await fs.mkdir(path.join(directory, 'skill'), { recursive: true });
    await Promise.all([
        fs.writeFile(path.join(directory, file), fixtureRuntime, { mode: 0o600 }),
        fs.writeFile(path.join(directory, skillFile), skill, { mode: 0o600 })
    ]);
    const activeFile = path.join(ledger, 'active.json');
    const activate = version => fs.writeFile(activeFile, JSON.stringify({ ...record, version }), { mode: 0o600 });
    await activate('1.6.7');

    const registration = new Map();
    let cwd = root;
    let goalsAvailable = true;
    let goal = { id: 'native-goal-original', objective: '本轮目标', phase: 'active', activation: 'armed' };
    const session = { id: 'session-primary', header: {} };
    const agent = { session, ctx: { get: name => ({
        goals: goalsAvailable && { get: actual => { assert.equal(actual, agent); return goal; } },
        workingDirectory: { get: () => cwd },
        fs: { processPathFromHostPath: value => value }
    })[name] } };
    loadPlugin({ on: () => {}, tools: { guard: () => {},
        register: (tool, predicate) => registration.set(tool.name, { tool, predicate }) },
    logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });
    const { tool, predicate } = registration.get('workbench_feishu_defect_run');
    const execution = { agent, signal: new AbortController().signal };
    assert.equal(await predicate.when(execution), true);
    assert.equal(tool.parameters.properties.goal, undefined);
    const snapshot = { threadId: session.id, nativeId: goal.id, objective: goal.objective, status: 'active' };
    const run_id = 'run-original';
    const start = { command: 'start', input: { preparation_id: 'prepared', confirmed: true } };
    assert.deepEqual(await tool.execute(start, execution), { args: ['start'], input: start.input, goal: snapshot });
    for (const command of ['status', 'pause', 'stop']) {
        assert.deepEqual(await tool.execute({ command, run_id }, execution), { args: [command, '--run', run_id], goal: snapshot });
    }
    const link = { command: 'host-link', run_id, input: { host: 'dsh', native_goal: true } };
    assert.deepEqual(await tool.execute(link, execution),
        { args: ['host-link', '--run', run_id], input: link.input, goal: snapshot });
    await assert.rejects(tool.execute({ ...link, goal: snapshot }, execution), /命令或参数无效/);
    await assert.rejects(tool.execute({ command: 'prepare' }, execution), /命令或参数无效/);
    await assert.rejects(tool.execute({ command: 'refresh', run_id: '--input' }, execution), /命令参数无效/);
    goal.activation = 'disarmed';
    assert.equal((await tool.execute({ command: 'refresh', run_id }, execution)).goal.status, 'inactive');
    goal.activation = 'armed';
    goal.phase = 'paused';
    assert.equal((await tool.execute({ command: 'refresh', run_id }, execution)).goal.status, 'inactive');
    session.header.origin = 'subagent';
    assert.equal((await tool.execute({ command: 'refresh', run_id }, execution)).goal, undefined);
    delete session.header.origin;
    goalsAvailable = false;
    assert.equal((await tool.execute({ command: 'refresh', run_id }, execution)).goal, undefined);
    goalsAvailable = true;
    goal = undefined;
    assert.deepEqual(await tool.execute(link, execution), { error: { code: 'NATIVE_GOAL_REQUIRED', message: '本轮需原生 Goal',
        details: { run_id, goal_objective: '本轮目标' } } });

    if (process.platform !== 'win32') {
        const controller = new AbortController();
        const pending = assert.rejects(tool.execute({ command: 'refresh', run_id, input: { fixture_cancel: true } },
            { agent, signal: controller.signal }), /飞书缺陷操作已中断/);
        const existsSoon = async file => {
            for (let retry = 0; retry < 100; retry++) {
                if (await fs.stat(file).then(() => true, () => false)) { return true; }
                await delay(20);
            }
            return false;
        };
        try { assert.equal(await existsSoon(readyFile), true); }
        finally { controller.abort(); }
        await pending;
        assert.equal(await existsSoon(stoppedFile), true);
    }

    cwd = sibling;
    assert.equal(await predicate.when(execution), false);
    await assert.rejects(tool.execute(link, execution), /请在工作台更新/);
    cwd = root;
    await activate('1.6.6');
    assert.equal(await predicate.when(execution), false);
});

test('更新应用数据内的旧独立插件后，解除接入不会复活已解除的旧记录', async (t) => {
    const fixture = await temp(t);
    const legacyUserDataPath = path.join(fixture, 'app-data');
    const userDataPath = path.join(fixture, 'standalone');
    const targetPath = path.join(fixture, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
    const node = await fs.realpath(process.execPath);
    const old = await installer.plan({ userDataPath: legacyUserDataPath, targetPath, node });
    await apply(old.edits);
    const options = { userDataPath, legacyUserDataPath, targetPath, node, previous: old.dsh };
    const migrated = await installer.plan(options);
    await apply(migrated.edits);
    const detected = await inspectDsh({ version: '0.2.2', home: fixture, installDataPath: userDataPath,
        runnerPath: path.join(legacyUserDataPath, 'host-integration', 'bin', 'workbench-hook') });
    assert.equal(detected.status, 'configured');
    assert.equal(detected.independent, true);
    assert.equal(detected.runnerPath, migrated.dsh.entry.config.runnerPath);
    await apply((await installer.plan({ ...options, remove: true })).edits);
    await assert.rejects(fs.access(targetPath), { code: 'ENOENT' });
});

test('桌面桥接兼容旧安装，并在移走应用数据后按工作树读取独立能力和回执', async (t) => {
    const fixture = await temp(t);
    const userDataPath = path.join(fixture, 'standalone');
    const legacyUserDataPath = path.join(fixture, 'app-data');
    const root = path.join(fixture, 'project');
    const otherRoot = path.join(root, 'nested-project');
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    await fs.mkdir(path.join(otherRoot, '.git'), { recursive: true });
    await fs.mkdir(legacyUserDataPath);
    await fs.writeFile(path.join(legacyUserDataPath, 'projects.json'), JSON.stringify({ version: 1, projects: [
        { id: 'project', rootPath: root }, { id: 'project-other', rootPath: otherRoot }
    ] }), { mode: 0o600 });
    const node = await fs.realpath(process.execPath);
    const targetPath = path.join(fixture, 'desktop', 'cordis.patch.yml');
    const plan = await installer.plan({ userDataPath, legacyUserDataPath, targetPath, node });
    await apply(plan.edits);
    async function add(id, kind, relative, content, base = userDataPath) {
        const revision = sha(id);
        const ledger = path.join(base, 'agent-installations', sha(root), 'dsh', id);
        const directory = path.join(ledger, revision);
        const file = path.join(directory, relative);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, content, { mode: 0o600 });
        const record = { root, projectId: 'project', node, host: 'dsh', id, kind, name: id, version: '1.0.0', revision, directory,
            snapshotFile: path.join(directory, 'snapshot.json'), files: [{ path: relative, digest: sha(content) }] };
        await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify(record), { mode: 0o600 });
        return ledger;
    }
    await add('task-scope', 'rule', 'source/task-scope.md', '只能读取当前目标的规则');
    await add('task-scope', 'rule', 'source/task-scope.md', '已更新旧规则', legacyUserDataPath);
    await add('git-commit', 'skill', 'skill/SKILL.md', '# 提交技能');
    await add('legacy-skill', 'skill', 'skill/SKILL.md', '# 待更新技能', legacyUserDataPath);
    const removed = await add('removed-rule', 'rule', 'source/removed-rule.md', '已解除规则', legacyUserDataPath);
    const tombstone = path.join(userDataPath, path.relative(legacyUserDataPath, removed));
    await fs.mkdir(tombstone, { recursive: true });
    await fs.writeFile(path.join(tombstone, 'active.json'), JSON.stringify({
        id: 'removed-rule', root, host: 'dsh', removed: true
    }), { mode: 0o600 });
    const driveFunctions = [{ name: 'google_drive_get_file' }, { name: 'google_docs_read_document' }, { name: 'google_drive_upload_file' }];
    const fakeTool = 'const fs = require("node:fs");const input=JSON.parse(fs.readFileSync(0));' +
        'process.stdout.write(JSON.stringify(input.action==="list"?{tools:' + JSON.stringify(driveFunctions) + '}:{result:input.arguments}));';
    await add('google-drive', 'tool', 'installed-capability-runtime.cjs', fakeTool);
    const runner = plan.dsh.entry.config.runnerPath;
    function invoke(flag, input, cwd = root) {
        const result = spawnSync(runner, [flag, 'dsh'], { cwd, encoding: 'utf8', input: JSON.stringify(input) });
        assert.ifError(result.error);
        return { status: result.status, data: JSON.parse(result.stdout) };
    }
    const event = { hook_event_name: 'system-prompt/assemble', cwd: root };
    const hybrid = invoke('--host', event).data.hookSpecificOutput.additionalContext;
    assert.match(hybrid, /legacy-skill/);
    assert.doesNotMatch(hybrid, /已更新旧规则|已解除规则/);
    await fs.rename(legacyUserDataPath, legacyUserDataPath + '-offline');
    const context = invoke('--host', event);
    assert.equal(context.status, 0);
    assert.match(context.data.hookSpecificOutput.additionalContext, /当前目标的规则/);
    assert.match(context.data.hookSpecificOutput.additionalContext, /skill\/SKILL\.md/);
    assert.doesNotMatch(context.data.hookSpecificOutput.additionalContext, /legacy-skill/);
    const receipts = path.join(userDataPath, 'host-integration', 'receipts', 'project', 'dsh');
    for (const name of await fs.readdir(receipts)) {
        const record = JSON.parse(await fs.readFile(path.join(receipts, name)));
        assert.equal(record.projectId, 'project');
        assert.equal(record.root, root);
    }
    assert.deepEqual(invoke('--host', { hook_event_name: 'system-prompt/assemble', cwd: otherRoot }, otherRoot).data, {});
    assert.deepEqual(invoke('--tools', { action: 'list', cwd: root }).data.tools, driveFunctions);
    assert.equal(invoke('--tools', { action: 'list', cwd: otherRoot }).status, 1);
    assert.deepEqual(invoke('--tools', { action: 'list', cwd: otherRoot }, otherRoot).data.tools, []);
    assert.deepEqual(invoke('--tools', { action: 'call', cwd: root, name: 'google_drive_get_file', arguments: { fileId: '1' } })
        .data.result, { fileId: '1' });
    assert.deepEqual(invoke('--tools', { action: 'call', cwd: root, name: 'google_docs_read_document', arguments: { document: 'doc' } })
        .data.result, { document: 'doc' });
    assert.deepEqual(invoke('--tools', { action: 'call', cwd: root, name: 'google_drive_upload_file', arguments: { localPath: 'notes.txt' } })
        .data.result, { localPath: 'notes.txt' });
});

test('DSH 取消 Google Drive 工具时会终止独立运行中的请求', { timeout: 10000 }, async t => {
    const fixture = await temp(t);
    const root = path.join(fixture, 'project');
    const userDataPath = path.join(fixture, 'standalone');
    const node = await fs.realpath(process.execPath);
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    const plan = await installer.plan({ userDataPath, node, targetPath: path.join(fixture, 'desktop', 'cordis.patch.yml') });
    await apply(plan.edits);
    const { apply: loadPlugin } = await import(pathToFileURL(plan.dsh.entry.name).href);
    const registration = new Map();
    loadPlugin({ on: () => {}, tools: { guard: () => {}, register: (tool, predicate) => registration.set(tool.name, { tool, predicate }) },
        logger: { warn: assert.fail } }, { runnerPath: plan.dsh.entry.config.runnerPath });
    const id = 'google-drive';
    const revision = sha(id);
    const ledger = path.join(userDataPath, 'agent-installations', sha(root), 'dsh', id);
    const directory = path.join(ledger, revision);
    const file = 'installed-capability-runtime.cjs';
    const name = 'google_drive_upload_file';
    const runtime = `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const input = JSON.parse(fs.readFileSync(0));
        if (input.action === 'list') {
            assert.equal(process.argv[3], '--tools');
            process.stdout.write(JSON.stringify({ tools: [{ name: ${JSON.stringify(name)} }] }));
            return;
        }
        assert.equal(input.name, ${JSON.stringify(name)});
        assert.equal(process.argv[3], '--tools-cancellable');
        if (input.arguments.localPath !== 'pending.txt') {
            process.stdout.write(JSON.stringify({ result: { name: input.arguments.localPath } }));
            return;
        }
        process.on('SIGTERM', () => {
            fs.writeFileSync('cancelled', 'SIGTERM');
            process.exit(0);
        });
        fs.writeFileSync('started', 'waiting');
        setTimeout(() => process.exit(1), 5000);`;
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, file), runtime, { mode: 0o600 });
    await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify({ id, root, host: 'dsh', kind: 'tool', node, version: '2.0.0',
        revision, directory, snapshotFile: path.join(directory, 'snapshot.json'), files: [{ path: file, digest: sha(runtime) }]
    }), { mode: 0o600 });
    const controller = new AbortController();
    t.after(() => controller.abort());
    const context = { signal: controller.signal, agent: { session: {}, ctx: { get: service => ({
        workingDirectory: { get: () => root }, fs: { processPathFromHostPath: value => value }
    })[service] } } };
    const { tool, predicate } = registration.get(name);
    assert.equal(await predicate.when(context), true);
    assert.deepEqual(await tool.execute({ localPath: 'notes.txt' }, context), { name: 'notes.txt' });
    async function waitForMarker(name) {
        const marker = path.join(root, name);
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            const value = await fs.readFile(marker, 'utf8').catch(error => {
                if (error.code !== 'ENOENT') { throw error; }
            });
            if (value) { return value; }
            await delay(20);
        }
        assert.fail('独立进程未写入标记 ' + name);
    }
    const cancelled = assert.rejects(tool.execute({ localPath: 'pending.txt' }, context), /重试前请核对目标状态/);
    assert.equal(await waitForMarker('started'), 'waiting');
    controller.abort();
    await cancelled;
    assert.equal(await waitForMarker('cancelled'), 'SIGTERM');
});

test('原生路径检查只作用于明确接入的工作树并保留其他宿主钩子', async (t) => {
    const userDataPath = await temp(t);
    const root = path.join(userDataPath, 'project');
    await fs.mkdir(path.join(root, '.codex'), { recursive: true });
    await fs.mkdir(path.join(root, '.claude'));
    const git = (...args) => {
        const result = spawnSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
    };
    git('init');
    await fs.writeFile(path.join(root, 'README.md'), 'Original');
    git('add', 'README.md');
    const owned = { hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'custom' }] }] } };
    for (const [host, relative] of [['codex', '.codex/hooks.json'], ['claude', '.claude/settings.local.json']]) {
        const settings = path.join(root, relative);
        await fs.writeFile(settings, JSON.stringify(owned, null, 2) + '\n');
        const options = { root, host, userDataPath, node: await fs.realpath(process.execPath) };
        const plan = await guards.plan(options);
        await apply(plan.edits);
        assert.equal(await guards.inspect(plan.guard), '');
        const installed = JSON.parse(await fs.readFile(settings, 'utf8'));
        assert.deepEqual(installed.hooks.PreToolUse[0], owned.hooks.PreToolUse[0]);
        const id = 'portable-paths';
        const revision = sha(id);
        const ledger = path.join(userDataPath, 'agent-installations', sha(root), host, id);
        const directory = path.join(ledger, revision);
        const rule = '规则内容';
        const file = 'source/portable-paths.md';
        await fs.mkdir(path.join(directory, 'source'), { recursive: true });
        await fs.writeFile(path.join(directory, file), rule, { mode: 0o600 });
        const record = { id, root, host, version: '1.0.0', projectId: 'project', hostVersion: '2.0.0', revision, directory,
            snapshotFile: path.join(directory, 'snapshot.json'), files: [{ path: file, digest: sha(rule) }] };
        await fs.writeFile(path.join(ledger, 'active.json'), JSON.stringify(record), { mode: 0o600 });
        const command = plan.guard.group.hooks[0].command;
        const tool = host === 'codex' ? {
            tool_name: 'apply_patch',
            tool_input: { command: '*** Begin Patch\n*** Update File: README.md\n+' + root + '/a\n*** End Patch' }
        } : { tool_name: 'Write', tool_input: { file_path: 'README.md', content: root + '/a' } };
        const invoke = input => {
            const state = spawnSync('/bin/sh', ['-c', command], { cwd: root, encoding: 'utf8',
                input: JSON.stringify({ cwd: root, hook_event_name: 'PreToolUse', ...input }) });
            assert.equal(state.status, 0, state.stderr || state.stdout);
            return JSON.parse(state.stdout).hookSpecificOutput;
        };
        const verification = { userDataPath, record, hostVersion: '2.0.0' };
        assert.equal(invoke(tool).permissionDecision, 'deny');
        assert.equal(await readInstalledVerification(verification), null);
        assert.equal(invoke({ ...tool, session_id: 'native-session-fixture' }).permissionDecision, 'deny');
        assert.equal((await readInstalledVerification(verification)).decision, 'deny');
        assert.equal(await readInstalledVerification({ ...verification, hostVersion: '2.1.0' }), null);
        assert.equal(await readInstalledVerification({ ...verification, record: { ...record, revision: sha('other') } }), null);
        const validInput = host === 'codex' ? { command: '*** Begin Patch\n*** Update File: README.md\n+a.md\n*** End Patch' } :
            { file_path: 'README.md', content: 'a.md' };
        assert.equal(invoke({ ...tool, tool_input: validInput, session_id: 'native-session-fixture' }), undefined);
        assert.equal((await readInstalledVerification(verification)).decision, 'pass');
        await apply((await guards.plan({ ...options, previous: plan.guard, remove: true })).edits);
        assert.deepEqual(JSON.parse(await fs.readFile(settings, 'utf8')), owned);
    }
});
