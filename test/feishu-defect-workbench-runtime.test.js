'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const skill = path.resolve(__dirname, './fixtures/feishu-defect-agent/feishu-defect-agent-1.4.0');
const load = name => import(path.join(skill, 'scripts/lib', name));
const loadStartup = name => import(path.resolve(__dirname, './fixtures/feishu-defect-agent/feishu-defect-agent-1.5.0/scripts/lib', name));
const loadResumableStartup = name => import(path.resolve(__dirname, './fixtures/feishu-defect-agent/feishu-defect-agent-1.6.0/scripts/lib', name));
const remote = 'https://example.invalid/team/project.git';
const fields = Object.fromEntries(['title', 'state', 'priority', 'owners', 'description'].map(name => [name, name]));

async function fixture(t) {
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-task-')));
    t.after(() => fs.rm(home, { force: true, recursive: true }));
    const checkoutRoot = path.join(home, 'project');
    await fs.mkdir(checkoutRoot);
    await exec('git', ['init', '-b', 'task-branch'], { cwd: checkoutRoot });
    await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '--allow-empty', '-m', 'fixture'], { cwd: checkoutRoot });
    await exec('git', ['remote', 'add', 'origin', remote], { cwd: checkoutRoot });
    const binding = { version: 1, host: 'project.feishu.cn', project_space: 'space', project_key: 'fixture',
        work_item_type: 'issue', issue_url_template: 'https://project.feishu.cn/space/issue/detail/{issue_id}',
        fields, owners_semantics: 'current_state_operator', sources: [],
        repositories: [{ id: 'current', path: checkoutRoot }], notifications: { provider: 'feishu-app' } };
    return { home, checkoutRoot, binding };
}

test('飞书缺陷启动逐项续接，拒绝批量和过期答案，全部核验后才能开始', async t => {
    const { Runtime } = await loadStartup('runtime.mjs');
    const { Fault, Store } = await loadStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    binding.notifications.app_id = 'cli_fixture';
    binding.notifications.actors = { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } };
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'runtime'), owned: true });
    await store.init();
    let now = 1_000;
    let authenticated = true;
    const actor = { id: 'actor' };
    const client = {
        identity: async () => {
            if (!authenticated) throw new Fault('AUTHENTICATION_REQUIRED', 'signed out');
            return { ...actor };
        },
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
    };
    const managed = { appId: 'cli_fixture', fetch: async () => ({ ok: true, status: 200,
        json: async () => ({ code: 0, data: { is_in_chat: true, chat_mode: 'group' } }) }) };
    const newRuntime = overrides => new Runtime({ binding, store, client, managed, worktree: checkoutRoot, cwd: checkoutRoot,
        now: () => now, ...overrides });
    const runtime = newRuntime();
    const pending = await runtime.prepare();
    const preparation_id = pending.preparation_id;
    const stored = await store.preparation(preparation_id);
    assert.equal(pending.status, 'awaiting_input');
    assert.equal(pending.next_question.field, 'sources');
    assert.deepEqual(Object.keys(pending).sort(), ['next_question', 'preparation_id', 'ready', 'status']);
    assert.equal(stored.version, 2);
    assert.ok(stored.diagnostics.some(item => item.code === 'QA_SELECTION_REQUIRED'));
    const legacy = { ...stored, id: 'legacy-draft', version: 1 };
    delete legacy.next_question;
    delete legacy.startup_input;
    await store.savePreparation(legacy);
    await assert.rejects(runtime.prepare({ preparation_id: legacy.id }), { code: 'PREPARATION_UPGRADE_REQUIRED' });
    assert.deepEqual(await runtime.start({ preparation_id, confirmed: true }), pending);
    await assert.rejects(store.load(stored.run_id), { code: 'ENOENT' });
    const answer = (receipt, value) => ({ preparation_id, answer: {
        field: receipt.next_question.field, question_id: receipt.next_question.question_id, value,
    } });
    const source = 'https://project.feishu.cn/space/issueView/view1';
    const valid = answer(pending, source);
    const bundled = await runtime.prepare({ ...valid, answer: { ...valid.answer, mode: 'repair' } });
    assert.equal(bundled.next_question.question_id, pending.next_question.question_id);
    assert.equal(typeof bundled.feedback, 'string');
    await assert.rejects(runtime.prepare({ ...valid, qa: { chat_id: 'oc_group' } }), { code: 'STARTUP_INPUT' });

    const invalid = await runtime.prepare(answer(pending, 'https://project.feishu.cn/elsewhere/issueView/view1'));
    assert.equal(invalid.next_question.field, 'sources');
    assert.notEqual(invalid.next_question.question_id, pending.next_question.question_id);
    const stale = await runtime.prepare(valid);
    assert.equal(stale.next_question.question_id, invalid.next_question.question_id);
    assert.equal(typeof stale.feedback, 'string');

    now += 3_600_000;
    assert.deepEqual(await newRuntime().prepare({ preparation_id }), invalid);
    const activeAnswer = answer(invalid, source);
    const apply = () => store.withLock(() => newRuntime().prepare(activeAnswer));
    const replies = process.platform === 'darwin' ? await Promise.all([apply(), apply()]) : [await apply(), await apply()];
    assert.equal(replies.filter(receipt => receipt.feedback).length, 1);
    const [branch] = replies;
    assert.equal(branch.next_question.field, 'repository.branch');
    assert.deepEqual(replies[0].next_question, replies[1].next_question);

    actor.id = 'other';
    await assert.rejects(newRuntime().prepare({ preparation_id }), { code: 'ACTOR_CHANGED' });
    await assert.rejects(newRuntime().start({ preparation_id, confirmed: true }), { code: 'ACTOR_CHANGED' });
    await assert.rejects(newRuntime({ expectedActor: 'actor' }).prepare(), { code: 'ACTOR_CHANGED' });
    actor.id = 'actor';
    const modifiedBinding = { ...binding, project_key: 'other' };
    await assert.rejects(newRuntime({ binding: modifiedBinding }).prepare({ preparation_id }), { code: 'BINDING_CHANGED' });

    const mode = await runtime.prepare(answer(branch, 'task-branch'));
    assert.equal(mode.next_question.field, 'mode');
    const qa = await runtime.prepare(answer(mode, 'triage'));
    assert.equal(qa.next_question.field, 'qa');
    const invalidChat = await runtime.prepare(answer(qa, 'https://applink.feishu.cn/client/chat/open'));
    assert.equal(invalidChat.next_question.field, 'qa');
    assert.match(invalidChat.next_question.question, /chatId/);
    const ready = await runtime.prepare(answer(invalidChat, 'oc_group'));
    assert.equal(ready.status, 'ready');
    assert.deepEqual(ready.selection.sources, [{ kind: 'view', id: 'view1' }]);
    assert.equal(ready.selection.repositories[0].branch, 'task-branch');
    assert.equal(ready.selection.mode, 'triage');
    assert.equal(ready.selection.qa.receive_id, 'oc_group');
    assert.deepEqual(await newRuntime().prepare({ preparation_id }), ready);
    assert.deepEqual(await newRuntime().prepare(answer(invalidChat, 'oc_group')), ready);
    await assert.rejects(store.load(stored.run_id), { code: 'ENOENT' });

    authenticated = false;
    const auth = await newRuntime().start({ preparation_id, confirmed: true });
    assert.equal(auth.status, 'awaiting_input');
    assert.equal(auth.next_question.field, 'retry');
    assert.equal(auth.preparation_id, preparation_id);
    authenticated = true;
    assert.equal((await newRuntime().prepare(answer(auth, true))).status, 'ready');

    await exec('git', ['checkout', '-b', 'temporary'], { cwd: checkoutRoot });
    const changed = await newRuntime().start({ preparation_id, confirmed: true });
    assert.equal(changed.status, 'awaiting_input');
    assert.equal(changed.next_question.field, 'repository.branch');
    await assert.rejects(store.load(stored.run_id), { code: 'ENOENT' });
    await exec('git', ['checkout', 'task-branch'], { cwd: checkoutRoot });
    assert.equal((await newRuntime().prepare(answer(changed, true))).status, 'ready');
    const result = await newRuntime().start({ preparation_id, confirmed: true });
    assert.equal(result.run_id, stored.run_id);
    assert.equal((await store.load(result.run_id)).selection.repositories[0].branch, 'task-branch');
    assert.equal((await runtime.start({ preparation_id, confirmed: true })).reused, true);

    const repairBinding = { ...binding, release_provider: 'jenkins', repositories: [{ ...binding.repositories[0],
        delivery: Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify'].map(phase => [phase, [process.execPath]])),
    }] };
    const repair = newRuntime({ binding: repairBinding });
    let repairReceipt = await repair.prepare({ mode: 'repair', qa: { chat_id: 'oc_group' },
        sources: [source], repository: { branch: 'task-branch' } });
    for (const [field, value] of [['release.pipeline', 'build'], ['release.destination', 'test'], ['release.verification', 'health']]) {
        assert.equal(repairReceipt.next_question.field, field);
        repairReceipt = await repair.prepare({ ...answer(repairReceipt, value), preparation_id: repairReceipt.preparation_id });
    }
    assert.equal(repairReceipt.status, 'ready');
    assert.deepEqual(repairReceipt.selection.release, { pipeline: 'build', destination: 'test', verification: 'health' });
});

test('重新授权后续接同一准备回执并保留已收集的选择', async t => {
    const { Runtime } = await loadStartup('runtime.mjs');
    const { Fault, Store } = await loadStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot, stateDir: path.join(home, 'runtime') });
    await store.init();
    let authenticated = true;
    const client = {
        doctor: async () => {
            if (!authenticated) throw new Fault('AUTHENTICATION_REQUIRED', 'signed out');
            return { identity: { id: 'actor' } };
        },
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
    };
    const runtime = new Runtime({ binding, store, client, worktree: checkoutRoot, cwd: checkoutRoot });
    const sources = ['https://project.feishu.cn/space/issueView/view1'];
    const branch = await runtime.prepare({ sources });
    const preparation_id = branch.preparation_id;
    const answer = (question, value) => ({ preparation_id, answer: {
        field: question.field, question_id: question.question_id, value,
    } });
    assert.equal(branch.next_question.field, 'repository.branch');
    authenticated = false;
    const auth = await runtime.prepare(answer(branch.next_question, 'task-branch'));
    assert.equal(auth.next_question.field, 'retry');
    assert.deepEqual(await runtime.prepare({ preparation_id }), auth);
    authenticated = true;
    const stale = await runtime.prepare(answer(branch.next_question, 'task-branch'));
    assert.equal(stale.next_question.question_id, auth.next_question.question_id);
    const resumed = await runtime.prepare(answer(auth.next_question, true));
    assert.equal(resumed.next_question.field, 'repository.branch');
    assert.notEqual(resumed.next_question.question_id, branch.next_question.question_id);
    assert.deepEqual((await store.preparation(preparation_id)).startup_input.sources, sources);
});

test('启动工具超时后按本机回执继续，重跑预检并提供已填值供新任务选择', async t => {
    const { Runtime } = await loadResumableStartup('runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const makeStore = async host => {
        const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
            stateDir: path.join(home, 'runtime', host), owned: true });
        await store.init();
        return store;
    };
    const store = await makeStore('codex');
    let actorId = 'actor';
    const client = {
        identity: async () => ({ id: actorId }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] })
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const newRuntime = overrides => new Runtime({ binding, store, client, managed, worktree: checkoutRoot,
        cwd: checkoutRoot, ...overrides });
    const source = 'https://project.feishu.cn/space/issueView/view1';
    const answer = (receipt, value) => ({ preparation_id: receipt.preparation_id, answer: {
        field: receipt.next_question.field, question_id: receipt.next_question.question_id, value
    } });
    const first = await newRuntime().prepare();
    const branch = await newRuntime().prepare(answer(first, source));
    assert.equal(branch.next_question.field, 'repository.branch');
    const interrupted = newRuntime();
    interrupted.checkPreparation = async () => { throw new Error('test interrupted preflight'); };
    await assert.rejects(interrupted.prepare(answer(branch, 'task-branch')), /interrupted preflight/);
    const saved = await store.preparation(first.preparation_id);
    assert.equal(saved.needs_preflight, true);
    assert.deepEqual(saved.startup_input, { sources: [source], repository: { branch: 'task-branch' } });

    assert.deepEqual(await newRuntime().prepare(), { ready: false, status: 'resume_available', preparation_id: first.preparation_id });
    const mode = await newRuntime().prepare({ resume: true });
    assert.equal(mode.preparation_id, first.preparation_id);
    assert.equal(mode.next_question.field, 'mode');
    const qa = await newRuntime().prepare(answer(mode, 'triage'));
    const blocked = await newRuntime().prepare(answer(qa, 'oc_group'));
    assert.match(blocked.next_question.question, /收件人映射/);
    const mapped = () => newRuntime({ identityMappings: { app_id: 'cli_fixture', actors: {
        actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' }
    } } });
    const ready = await mapped().prepare({ resume: true });
    assert.equal(ready.ready, true);
    assert.equal(ready.preparation_id, first.preparation_id);
    assert.equal(ready.selection.qa.receive_id, 'oc_group');
    assert.equal(ready.selection.mode, 'triage');
    assert.deepEqual(ready.selection.sources, [{ id: 'view1', kind: 'view' }]);
    await assert.rejects(store.load(saved.run_id), { code: 'ENOENT' });

    actorId = 'another-actor';
    await assert.rejects(newRuntime().prepare({ resume: true }), { code: 'PREPARATION_REQUIRED' });
    const unrelated = await newRuntime().prepare({ new_preparation: true });
    assert.equal(unrelated.next_question.options, undefined);
    actorId = 'actor';
    const otherHost = await makeStore('claude');
    await assert.rejects(newRuntime({ store: otherHost }).prepare({ resume: true }), { code: 'PREPARATION_REQUIRED' });
    await assert.rejects(newRuntime({ binding: { ...binding, project_key: 'other-project' } }).prepare({ resume: true }),
        { code: 'PREPARATION_REQUIRED' });

    const fresh = await mapped().prepare({ new_preparation: true });
    assert.notEqual(fresh.preparation_id, first.preparation_id);
    assert.equal(fresh.next_question.field, 'sources');
    assert.deepEqual(fresh.next_question.options.map(option => option.value), [[source]]);
    const withoutQa = await mapped().prepare({ sources: [source], repository: { branch: 'task-branch' }, mode: 'triage' });
    assert.equal(withoutQa.next_question.field, 'qa');
    assert.deepEqual(withoutQa.next_question.options.map(option => option.value), ['oc_group']);
});

test('新版先核对项目交付适配，缺少适配时保留原准备并允许明确改为仅排查', async t => {
    const { Runtime: PreviousRuntime } = await loadResumableStartup('runtime.mjs');
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.1/scripts/lib/runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'runtime'), owned: true });
    await store.init();
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    const options = { binding, store, client, managed, identityMappings, worktree: checkoutRoot, cwd: checkoutRoot };
    const sources = ['https://project.feishu.cn/space/issueView/view1'];
    const repository = { branch: 'task-branch' };
    const qa = { chat_id: 'oc_group' };
    const previous = await new PreviousRuntime(options).prepare({ sources, repository, qa, mode: 'repair' });
    assert.equal(previous.next_question.field, 'release.pipeline');

    const updated = new Runtime(options);
    const pending = await updated.prepare({ preparation_id: previous.preparation_id });
    assert.equal(pending.preparation_id, previous.preparation_id);
    assert.equal(pending.next_question.field, 'delivery');
    assert.match(pending.next_question.question, /团队维护者/);
    assert.deepEqual(pending.next_question.options.map(option => option.value), ['triage']);
    const withoutQa = await updated.prepare({ sources, repository, mode: 'repair' });
    assert.equal(withoutQa.next_question.field, 'delivery');
    const answer = (receipt, value) => ({ preparation_id: receipt.preparation_id, answer: {
        field: receipt.next_question.field, question_id: receipt.next_question.question_id, value,
    } });
    const rejected = await updated.prepare(answer(pending, true));
    assert.equal(rejected.next_question.question_id, pending.next_question.question_id);
    assert.equal((await store.preparation(pending.preparation_id)).startup_input.mode, 'repair');
    const ready = await updated.prepare(answer(pending, 'triage'));
    assert.equal(ready.preparation_id, previous.preparation_id);
    assert.equal(ready.ready, true);
    assert.equal(ready.selection.mode, 'triage');
    assert.equal(ready.selection.qa.receive_id, qa.chat_id);
    assert.deepEqual(ready.selection.sources, [{ kind: 'view', id: 'view1' }]);
    assert.equal(ready.selection.repositories[0].branch, repository.branch);
    await assert.rejects(store.load((await store.preparation(ready.preparation_id)).run_id), { code: 'ENOENT' });

    const withAdapter = delivery => new Runtime({ ...options, binding: { ...binding, repositories: [{ ...binding.repositories[0], delivery }] } });
    const incomplete = await withAdapter({ validate: [process.execPath] }).prepare({ sources, repository, qa, mode: 'repair' });
    assert.equal(incomplete.next_question.field, 'delivery');
    assert.deepEqual(incomplete.next_question.options.map(option => option.value), [true, 'triage']);
    const delivery = Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify'].map(phase => [phase, [process.execPath]]));
    const repair = withAdapter(delivery);
    const repairReceipt = await repair.prepare({ sources, repository, qa, mode: 'repair' });
    assert.equal(repairReceipt.next_question.field, 'release.pipeline');
    const prepared = await repair.prepare({ sources, repository, qa, mode: 'repair',
        release: { pipeline: 'build', destination: 'test', verification: 'health' } });
    assert.equal(prepared.ready, true);
    assert.equal(prepared.selection.mode, 'repair');
});

test('Codex 以已选内容开始新一轮，缺少交付适配时保留修复选择并给出明确阻塞', async t => {
    const { Runtime: PreviousRuntime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.1/scripts/lib/runtime.mjs');
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.4/scripts/lib/runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'runtime'), owned: true });
    await store.init();
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
    };
    let chatChecks = 0;
    const managed = { appId: 'cli_fixture', fetch: async () => {
        chatChecks++;
        return Response.json({ code: 0, data: { is_in_chat: true, chat_mode: 'group' } });
    } };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    const options = { binding, store, client, managed, identityMappings, worktree: checkoutRoot, cwd: checkoutRoot };
    const previousSources = ['https://project.feishu.cn/space/issueView/previous'];
    const sources = ['https://project.feishu.cn/space/issueView/current'];
    const repository = { branch: 'task-branch' };
    const qa = { chat_id: 'oc_group' };
    const prior = await new PreviousRuntime(options).prepare({ sources: previousSources, repository, mode: 'triage' });
    const priorDraft = await store.preparation(prior.preparation_id);
    const runtime = new Runtime({ ...options, host: 'codex' });
    const ordinaryFresh = await runtime.prepare({ new_preparation: true });
    assert.deepEqual(ordinaryFresh.next_question.options.map(option => option.value), [previousSources]);

    const inputs = { sources, repository, qa, mode: 'repair' };
    const blocked = await runtime.prepare({ new_preparation: true, skip_prior_choices: true, ...inputs });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.reason, 'delivery_adapter_required');
    assert.match(blocked.message, /团队维护者/);
    assert.equal(blocked.next_question.field, 'delivery');
    assert.notEqual(blocked.preparation_id, prior.preparation_id);
    const saved = await store.preparation(blocked.preparation_id);
    assert.deepEqual(saved.startup_input, inputs);
    assert.equal(saved.skip_prior_choices, true);
    assert.equal(chatChecks, 0);
    assert.deepEqual(await runtime.start({ preparation_id: blocked.preparation_id, confirmed: true }), blocked);
    assert.deepEqual(await store.preparation(prior.preparation_id), priorDraft);
    await assert.rejects(store.load(saved.run_id), { code: 'ENOENT' });

    const answer = (receipt, value) => ({ preparation_id: receipt.preparation_id, answer: {
        field: receipt.next_question.field, question_id: receipt.next_question.question_id, value
    } });
    const rejected = await runtime.prepare(answer(blocked, true));
    assert.equal(rejected.status, 'blocked');
    assert.equal(rejected.next_question.question_id, blocked.next_question.question_id);
    assert.equal((await store.preparation(blocked.preparation_id)).startup_input.mode, 'repair');
    const ready = await runtime.prepare(answer(blocked, 'triage'));
    assert.equal(ready.status, 'ready');
    assert.equal(ready.preparation_id, blocked.preparation_id);
    assert.equal(ready.selection.mode, 'triage');
    assert.deepEqual(ready.selection.sources, [{ kind: 'view', id: 'current' }]);
    assert.equal(ready.selection.repositories[0].branch, repository.branch);
    assert.equal(ready.selection.qa.receive_id, qa.chat_id);
    await assert.rejects(store.load(saved.run_id), { code: 'ENOENT' });

    const repairOnly = await runtime.prepare({ new_preparation: true, skip_prior_choices: true, mode: 'repair' });
    assert.equal(repairOnly.status, 'blocked');
    const afterTriage = await runtime.prepare(answer(repairOnly, 'triage'));
    assert.equal(afterTriage.next_question.field, 'sources');
    assert.equal(afterTriage.next_question.options, undefined);
    const ordinaryWithChoices = await runtime.prepare({ new_preparation: true, mode: 'triage' });
    assert.equal(ordinaryWithChoices.next_question.field, 'sources');
    assert.ok(ordinaryWithChoices.next_question.options.some(option => option.value[0] === previousSources[0]));
    await assert.rejects(runtime.prepare({ skip_prior_choices: true }), { code: 'STARTUP_INPUT' });
    await assert.rejects(runtime.prepare({ new_preparation: true, skip_prior_choices: false }), { code: 'STARTUP_INPUT' });
    const wrongBranch = await runtime.prepare({ sources, mode: 'repair', repository: { branch: 'other' } });
    assert.equal(wrongBranch.status, 'awaiting_input');
    assert.equal(wrongBranch.next_question.field, 'repository.branch');
    for (const host of ['claude', 'dsh']) {
        const nativeRuntime = new Runtime({ ...options, host });
        const native = await nativeRuntime.prepare({ mode: 'repair' });
        assert.equal(native.status, 'awaiting_input');
        assert.equal(native.next_question.field, 'sources');
        await assert.rejects(nativeRuntime.prepare({ new_preparation: true, skip_prior_choices: true }), { code: 'STARTUP_INPUT' });
    }
});

test('项目元数据 CLI 参数不兼容时停止提问，修复后可用原准备编号继续', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.5/scripts/lib/runtime.mjs');
    const { Fault, Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const inputs = { sources: ['https://project.feishu.cn/space/issueView/current'], repository: { branch: 'task-branch' },
        qa: { chat_id: 'oc_group' }, mode: 'triage' };
    let failingOperation;
    let chatChecks = 0;
    const metadata = (operation, items) => async () => {
        if (failingOperation === operation) {
            throw new Fault('MEEGLE_CLI_ARGUMENTS_REJECTED', 'fixture private CLI output', {
                operation, reason: 'CLIENT_MISSING_REQUIRED', remote_message: 'fixture private remote response'
            });
        }
        return { items, complete: true, diagnostics: [] };
    };
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: metadata('workitem meta-fields', Object.values(fields).map(field_key => ({ field_key }))),
        roles: metadata('workitem meta-roles', []),
    };
    const managed = { appId: 'cli_fixture', fetch: async () => {
        chatChecks++;
        return Response.json({ code: 0, data: { is_in_chat: true, chat_mode: 'group' } });
    } };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    for (const host of ['codex', 'claude', 'dsh']) {
        const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
            stateDir: path.join(home, 'runtime', host), owned: true });
        await store.init();
        const runtime = new Runtime({ binding, store, client, managed, identityMappings, worktree: checkoutRoot, cwd: checkoutRoot, host });
        failingOperation = 'workitem meta-fields';
        const previousChatChecks = chatChecks;
        const blocked = await runtime.prepare(inputs);
        const preparation_id = blocked.preparation_id;
        const saved = await store.preparation(preparation_id);
        assert.deepEqual(Object.keys(blocked).sort(), ['cli_reason', 'command', 'message', 'preparation_id', 'ready', 'reason', 'status']);
        assert.equal(blocked.ready, false);
        assert.equal(blocked.status, 'blocked');
        assert.equal(blocked.reason, 'meegle_cli_arguments_rejected');
        assert.equal(blocked.command, 'workitem meta-fields');
        assert.equal(blocked.cli_reason, 'CLIENT_MISSING_REQUIRED');
        assert.match(blocked.message, /workitem meta-fields.*Agent Workbench.*原准备编号/);
        assert.doesNotMatch(JSON.stringify(saved.diagnostics), /fixture private/);
        assert.deepEqual(saved.startup_input, inputs);
        assert.equal(chatChecks, previousChatChecks);
        assert.deepEqual(await runtime.prepare({ preparation_id }), blocked);
        assert.deepEqual(await runtime.prepare(), { ready: false, status: 'resume_available', preparation_id });
        assert.deepEqual(await runtime.prepare({ resume: true }), blocked);

        failingOperation = null;
        const ready = await runtime.prepare({ resume: true });
        assert.equal(ready.status, 'ready');
        assert.equal(ready.preparation_id, preparation_id);
        assert.deepEqual(ready.selection.sources, [{ kind: 'view', id: 'current' }]);
        assert.equal(ready.selection.repositories[0].branch, inputs.repository.branch);
        assert.equal(ready.selection.qa.receive_id, inputs.qa.chat_id);
        assert.equal(ready.selection.mode, inputs.mode);

        failingOperation = 'workitem meta-roles';
        const blockedAtStart = await runtime.start({ preparation_id, confirmed: true });
        assert.equal(blockedAtStart.status, 'blocked');
        assert.equal(blockedAtStart.reason, blocked.reason);
        assert.equal(blockedAtStart.command, 'workitem meta-roles');
        assert.equal(blockedAtStart.preparation_id, preparation_id);
        assert.match(blockedAtStart.message, /workitem meta-roles/);
        assert.equal(Object.hasOwn(blockedAtStart, 'next_question'), false);
        await assert.rejects(store.load(saved.run_id), { code: 'ENOENT' });
        failingOperation = null;
        const readyAgain = await runtime.prepare({ preparation_id });
        assert.equal(readyAgain.preparation_id, preparation_id);
        assert.deepEqual(readyAgain.selection, ready.selection);
        const started = await runtime.start({ preparation_id, confirmed: true });
        assert.equal(started.run_id, saved.run_id);
    }
});

test('Claude Code 和 DeepSeek Harness 核验原生 Goal 后才继续同一缺陷任务', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.7/scripts/lib/runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    for (const [host, scope, key, errorPrefix] of [
        ['claude', 'claude-code', 'claude_goal', 'CLAUDE_GOAL'],
        ['dsh', 'dsh', 'dsh_goal', 'DSH_GOAL']
    ]) {
        const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
            stateDir: path.join(home, host), owned: true });
        await store.init();
        let currentGoal = null;
        let now = Date.now();
        let scans = 0;
        const client = {
            identity: async () => ({ id: 'actor' }),
            fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
            roles: async () => ({ items: [], complete: true, diagnostics: [] }),
            scan: async () => {
                scans++;
                return { issues: [], complete: true, diagnostics: [], raw: [] };
            },
        };
        const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
            data: { is_in_chat: true, chat_mode: 'group' } }) };
        const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
        const runtime = new Runtime({ binding, store, client, managed, identityMappings, cwd: checkoutRoot,
            worktree: checkoutRoot, host, now: () => now, readClaudeGoal: () => currentGoal, readDshGoal: () => currentGoal });
        const ready = await runtime.prepare({ sources: ['https://project.feishu.cn/space/issueView/current'],
            repository: { branch: 'task-branch' }, qa: { chat_id: 'oc_group' }, mode: 'triage' });
        const receipt = await runtime.start({ preparation_id: ready.preparation_id, confirmed: true });
        const run = await store.load(receipt.run_id);
        const link = { host: scope, native_goal: true };
        assert.equal(receipt.status, 'awaiting_target');
        assert.equal((await runtime.refresh(run)).status, 'awaiting_target');
        await assert.rejects(runtime.requireNativeGoal(run), { code: errorPrefix + '_LINK_REQUIRED' });
        await assert.rejects(runtime.hostLink(run, { ...link, goal_id: 'self-reported' }), { code: 'HOST_SCHEMA' });
        await assert.rejects(runtime.hostLink(run, link), { code: errorPrefix + '_REQUIRED' });
        currentGoal = { threadId: 'session-instance', nativeId: 'native-instance', status: 'active', objective: 'other run' };
        await assert.rejects(runtime.hostLink(run, link), { code: errorPrefix + '_UNRELATED' });
        assert.equal(scans, 0);
        currentGoal.objective = receipt.goal_objective;
        assert.equal((await runtime.hostLink(run, link)).status, 'running');
        assert.deepEqual((await store.load(run.id))[key], currentGoal);
        await runtime.refresh(run);
        assert.equal(scans, 1);
        now += 300_000;
        currentGoal.status = 'paused';
        await assert.rejects(runtime.refresh(run), { code: errorPrefix + '_INACTIVE' });
        assert.equal((await runtime.pause(run, { reason: 'fixture pause' })).status, 'paused');
        assert.equal(scans, 1);
        currentGoal.status = 'active';
        if (host === 'claude') {
            currentGoal.nativeId = 'native-after-clear';
            await assert.rejects(runtime.resume(run), { code: errorPrefix + '_CHANGED' });
            await assert.rejects(runtime.hostLink(run, { ...link, tasks: [] }), { code: 'HOST_SCHEMA' });
            assert.equal((await runtime.hostLink(run, link)).next, 'resume');
        }
        const same = await runtime.resume(run);
        assert.equal(same.run_id, receipt.run_id);
        assert.equal(same.status, 'running');
        assert.equal(scans, 2);
        currentGoal.threadId = 'different-session';
        await assert.rejects(runtime.hostLink(run, link), { code: errorPrefix + '_CHANGED' });
        assert.equal((await runtime.stop(run, { reason: 'fixture stop' })).status, 'stopped');
    }
});

test('DeepSeek Harness 续接启动中断的仅排查运行，修复准备仍需明确选择', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.8/scripts/lib/runtime.mjs');
    const { Runtime: UpdatedRuntime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.10/scripts/lib/runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'dsh'), owned: true });
    await store.init();
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] })
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    const options = { binding, store, client, managed, identityMappings, cwd: checkoutRoot,
        worktree: checkoutRoot, host: 'dsh' };
    const runtime = new Runtime(options);
    const ready = await runtime.prepare({ sources: ['https://project.feishu.cn/space/issueView/current'],
        repository: { branch: 'task-branch' }, qa: { chat_id: 'oc_group' }, mode: 'triage' });
    const start = { preparation_id: ready.preparation_id, confirmed: true };
    assert.equal((await runtime.prepare()).preparation_id, ready.preparation_id);
    const saved = await runtime.start(start);
    assert.equal(saved.status, 'awaiting_target');
    assert.equal((await runtime.prepare()).preparation_id, ready.preparation_id);
    assert.equal((await runtime.start(start)).run_id, saved.run_id);
    await exec('git', ['switch', '-c', 'other-branch'], { cwd: checkoutRoot });
    const wrongBranch = await runtime.start(start);
    assert.equal(wrongBranch.run_id, saved.run_id);
    assert.equal(wrongBranch.reason, 'original_checkout_required');
    assert.equal(wrongBranch.goal_objective, undefined);
    await exec('git', ['switch', 'task-branch'], { cwd: checkoutRoot });

    const draft = await store.preparation(ready.preparation_id);
    const updated = new UpdatedRuntime({ ...options, now: () => draft.expires_at + 1 });
    const recovered = await updated.prepare();
    assert.equal(recovered.preparation_id, ready.preparation_id);
    assert.equal(recovered.status, 'ready');
    assert.equal(recovered.selection.mode, 'triage');
    assert.deepEqual(await updated.prepare({ preparation_id: ready.preparation_id }), recovered);
    assert.deepEqual(await updated.start(start), { ...saved, reused: true });
    assert.deepEqual(await store.preparation(ready.preparation_id), draft);

    draft.selection.mode = 'repair';
    await store.savePreparation(draft);
    const requiresChoice = await runtime.prepare();
    assert.equal(requiresChoice.status, 'resume_available');
    assert.equal(requiresChoice.preparation_id, ready.preparation_id);
});

test('三个宿主每轮都先确认模式，修复交付不可用时可暂停并续接原准备', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.10/scripts/lib/runtime.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] })
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    for (const host of ['codex', 'claude', 'dsh']) {
        const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
            stateDir: path.join(home, host), owned: true });
        await store.init();
        const makeRuntime = project => new Runtime({ binding: project, store, client, managed, identityMappings,
            cwd: checkoutRoot, worktree: checkoutRoot, host });
        const runtime = makeRuntime(binding);
        const first = await runtime.prepare({ new_preparation: true, mode: 'repair',
            sources: ['https://project.feishu.cn/space/issueView/current'],
            repository: { branch: 'task-branch' }, qa: { chat_id: 'oc_group' } });
        const id = first.preparation_id;
        const answer = (receipt, value) => ({ preparation_id: id, answer: {
            field: receipt.next_question.field, question_id: receipt.next_question.question_id, value
        } });
        assert.equal(first.next_question.field, 'mode');
        assert.deepEqual(first.next_question.options.map(option => option.value).sort(), ['repair', 'triage']);
        assert.equal((await runtime.start({ preparation_id: id, confirmed: true })).next_question.question_id,
            first.next_question.question_id);
        const delivery = await runtime.prepare(answer(first, 'repair'));
        assert.equal(delivery.status, 'awaiting_input');
        assert.equal(delivery.next_question.field, 'delivery');
        const pause = await runtime.prepare(answer(delivery, 'pause'));
        assert.equal(pause.status, 'paused');
        assert.equal(pause.preparation_id, id);
        assert.equal(pause.next_question, undefined);
        await assert.rejects(store.load((await store.preparation(id)).run_id), { code: 'ENOENT' });

        const changed = structuredClone(binding);
        changed.repositories[0].delivery = Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify']
            .map(phase => [phase, { argv: ['/usr/bin/true'] }]));
        const resumed = makeRuntime(changed);
        assert.deepEqual(await resumed.prepare(), { ready: false, status: 'resume_available', preparation_id: id });
        const pipeline = await resumed.prepare({ resume: true });
        assert.equal(pipeline.preparation_id, id);
        assert.equal(pipeline.next_question.field, 'release.pipeline');
        assert.deepEqual(await resumed.prepare({ preparation_id: id }), pipeline);
        const destination = await resumed.prepare(answer(pipeline, 'fixture pipeline'));
        assert.equal(destination.next_question.field, 'release.destination');
        const verification = await resumed.prepare(answer(destination, 'fixture test environment'));
        assert.equal(verification.next_question.field, 'release.verification');
        const ready = await resumed.prepare(answer(verification, 'fixture verification'));
        assert.equal(ready.ready, true);
        const started = await resumed.start({ preparation_id: id, confirmed: true });
        assert.equal(started.mode, 'repair');
        assert.equal(started.status, 'awaiting_target');
        await assert.rejects(runtime.prepare({ resume: true }), { code: 'PREPARATION_REQUIRED' });
        await assert.rejects(runtime.prepare({ preparation_id: id }), { code: 'BINDING_CHANGED' });
    }
});

test('飞书缺陷 1.6.12 保留修复选择，交付接通后续接原准备', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.12/scripts/lib/runtime.mjs');
    const { Runtime: PreviousRuntime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.11/scripts/lib/runtime.mjs');
    const { Store } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.12/scripts/lib/io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] })
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    const source = 'https://project.feishu.cn/space/issueView/current';
    const answer = (receipt, value) => ({ preparation_id: receipt.preparation_id, answer: {
        field: receipt.next_question.field, question_id: receipt.next_question.question_id, value
    } });
    const assertBlocked = (receipt, preparationId) => {
        assert.equal(receipt.status, 'blocked');
        assert.equal(receipt.reason, 'repair_delivery_unavailable');
        assert.equal(receipt.preparation_id, preparationId);
        assert.equal(receipt.ready, false);
        assert.equal(receipt.next_question, undefined);
        assert.equal(receipt.options, undefined);
    };
    for (const host of ['codex', 'claude', 'dsh']) {
        await t.test(host, async () => {
            const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
                stateDir: path.join(home, host), owned: true });
            await store.init();
            const options = { binding, store, client, managed, identityMappings, cwd: checkoutRoot, worktree: checkoutRoot, host };
            const runtime = new Runtime(options);
            const mode = await runtime.prepare({ new_preparation: true, mode: 'triage' });
            const id = mode.preparation_id;
            assert.equal(mode.next_question.field, 'mode');
            const branch = await runtime.prepare(answer(mode, 'repair'));
            assert.equal(branch.next_question.field, 'repository.branch');
            const sources = await runtime.prepare(answer(branch, 'task-branch'));
            assert.equal(sources.next_question.field, 'sources');
            const qa = await runtime.prepare(answer(sources, [source]));
            assert.equal(qa.next_question.field, 'qa');
            const blocked = await runtime.prepare(answer(qa, 'oc_group'));
            assertBlocked(blocked, id);
            assert.deepEqual(await runtime.prepare({ resume: true }), blocked);
            assert.deepEqual(await runtime.start({ preparation_id: id, confirmed: true }), blocked);

            const draft = await store.preparation(id);
            assert.equal(draft.mode_confirmed, true);
            assert.deepEqual(draft.startup_input, { mode: 'repair', repository: { branch: 'task-branch' },
                sources: [source], qa: { chat_id: 'oc_group' } });
            await assert.rejects(store.load(draft.run_id), { code: 'ENOENT' });

            const updated = structuredClone(binding);
            updated.repositories[0].delivery = Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify']
                .map(phase => [phase, { argv: [process.execPath] }]));
            const repaired = new Runtime({ ...options, binding: updated });
            const pipeline = await repaired.prepare({ resume: true });
            assert.equal(pipeline.preparation_id, id);
            assert.equal(pipeline.next_question.field, 'release.pipeline');
            const destination = await repaired.prepare(answer(pipeline, 'fixture pipeline'));
            assert.equal(destination.next_question.field, 'release.destination');
            const verification = await repaired.prepare(answer(destination, 'fixture test environment'));
            assert.equal(verification.next_question.field, 'release.verification');
            const ready = await repaired.prepare(answer(verification, 'fixture verification'));
            assert.equal(ready.ready, true);
            assert.equal(ready.preparation_id, id);
            const started = await repaired.start({ preparation_id: id, confirmed: true });
            assert.equal(started.mode, 'repair');
            assert.equal(started.run_id, draft.run_id);
            assert.equal(started.status, 'awaiting_target');
        });
    }

    await t.test('从 1.6.11 续接时拒绝旧交付选项', async () => {
        const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
            stateDir: path.join(home, 'legacy'), owned: true });
        await store.init();
        const options = { binding, store, client, managed, identityMappings, cwd: checkoutRoot, worktree: checkoutRoot, host: 'codex' };
        const previous = new PreviousRuntime(options);
        const mode = await previous.prepare({ new_preparation: true, repository: { branch: 'task-branch' },
            sources: [source], qa: { chat_id: 'oc_group' } });
        const delivery = await previous.prepare(answer(mode, 'repair'));
        assert.equal(delivery.next_question.field, 'delivery');

        const runtime = new Runtime(options);
        const blocked = await runtime.prepare(answer(delivery, 'triage'));
        assertBlocked(blocked, delivery.preparation_id);
        const draft = await store.preparation(delivery.preparation_id);
        assert.equal(draft.startup_input.mode, 'repair');
        assert.equal(draft.next_question, undefined);
        await assert.rejects(store.load(draft.run_id), { code: 'ENOENT' });
    });
});

test('Codex 只在核实当前会话原生 Goal 后扫描和派发缺陷操作', async t => {
    const { Runtime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.6/scripts/lib/runtime.mjs');
    const { main } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.6/scripts/defects.mjs');
    const { Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const bindingPath = path.join(home, 'project.json');
    const stateDir = path.join(home, 'runtime');
    const store = new Store({ bindingPath, bindingDir: checkoutRoot, stateDir, owned: true });
    await store.init();
    let scanCount = 0;
    let nativeGoal = null;
    let goalReadFailed = false;
    const readCodexGoal = async () => {
        if (goalReadFailed) throw new Error('fixture private connection error');
        return nativeGoal;
    };
    const client = {
        identity: async () => ({ id: 'actor' }),
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
        scan: async () => {
            scanCount++;
            return { issues: [], complete: true, diagnostics: [], raw: [] };
        },
    };
    const managed = { appId: 'cli_fixture', fetch: async () => Response.json({ code: 0,
        data: { is_in_chat: true, chat_mode: 'group' } }) };
    const identityMappings = { app_id: managed.appId, actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } };
    const runtimeOptions = { binding, store, client, managed, identityMappings, worktree: checkoutRoot, cwd: checkoutRoot, readCodexGoal };
    const runtime = new Runtime({ ...runtimeOptions, host: 'codex' });
    const ready = await runtime.prepare({ sources: ['https://project.feishu.cn/space/issueView/current'],
        repository: { branch: 'task-branch' }, qa: { chat_id: 'oc_group' }, mode: 'triage' });
    const startInput = { preparation_id: ready.preparation_id, confirmed: true };
    const waiting = await runtime.start(startInput);
    const { run_id, goal_objective } = waiting;
    assert.equal(waiting.status, 'awaiting_target');
    assert.equal(waiting.next, 'host-link');
    assert.match(goal_objective, new RegExp(run_id));
    assert.match(goal_objective, /triage/);
    assert.match(goal_objective, /暂停或停止/);
    assert.deepEqual(await runtime.start(startInput), { ...waiting, reused: true });
    const run = await store.load(run_id);
    assert.equal((await runtime.refresh(run)).status, 'awaiting_target');
    assert.equal((await runtime.reconcile(run)).status, 'awaiting_target');
    assert.equal(scanCount, 0);

    const meegleCommand = [process.execPath, '-e', 'console.log(JSON.stringify({code:0,data:{user_key:"actor"}}))', '--'];
    const installed = { notifications: async () => managed, assertActive: async () => {},
        location: { binding, bindingPath, bindingDir: checkoutRoot, stateDir,
            workbench: { checkoutRoot, host: 'codex' } } };
    await assert.rejects(main(['park', '--workbench-host', 'codex', '--run', run_id, '--issue', 'fixture'],
        { meegleCommand, readCodexGoal, installed }), { code: 'CODEX_GOAL_LINK_REQUIRED' });
    const linkInput = { host: 'codex', codex_goal: true };
    await assert.rejects(runtime.hostLink(run, { ...linkInput, goal_id: 'made-up' }), { code: 'HOST_SCHEMA' });
    await assert.rejects(runtime.hostLink(run, linkInput), { code: 'CODEX_GOAL_REQUIRED' });
    goalReadFailed = true;
    await assert.rejects(runtime.hostLink(run, linkInput), {
        code: 'CODEX_GOAL_QUERY_FAILED', message: '无法核验当前 Codex 会话的原生 Goal。',
        details: { run_id, goal_objective, next: 'host-link' },
    });
    goalReadFailed = false;
    nativeGoal = { threadId: 'actual-thread', objective: 'unrelated objective', status: 'active', createdAt: 100 };
    await assert.rejects(runtime.hostLink(run, linkInput), { code: 'CODEX_GOAL_UNRELATED' });
    nativeGoal = { ...nativeGoal, objective: goal_objective, status: 'paused' };
    await assert.rejects(runtime.hostLink(run, linkInput), { code: 'CODEX_GOAL_INACTIVE' });

    nativeGoal = { ...nativeGoal, status: 'active' };
    const linked = await runtime.hostLink(run, linkInput);
    assert.equal(linked.status, 'running');
    assert.equal(linked.next, 'refresh');
    assert.deepEqual(linked.codex_goal, nativeGoal);
    assert.deepEqual((await store.load(run_id)).codex_goal, nativeGoal);
    await runtime.hostLink(run, { ...linkInput, tasks: { fixture: 'native-task-id' } });
    assert.deepEqual((await store.load(run_id)).host.codex.tasks, { fixture: 'native-task-id' });
    assert.equal((await runtime.refresh(run)).status, 'running');
    assert.equal(scanCount, 1);
    const actualGoal = nativeGoal;
    nativeGoal = { ...actualGoal, threadId: 'other-thread' };
    await assert.rejects(runtime.refresh(run), { code: 'CODEX_GOAL_CHANGED' });
    nativeGoal = { ...actualGoal, createdAt: 200 };
    await assert.rejects(runtime.hostLink(run, linkInput), { code: 'CODEX_GOAL_CHANGED' });
    nativeGoal = { ...actualGoal, status: 'complete' };
    await assert.rejects(runtime.refresh(run), { code: 'CODEX_GOAL_INACTIVE' });
    assert.equal(scanCount, 1);
    assert.equal((await runtime.pause(run, { reason: 'pause requested' })).status, 'paused');
    assert.equal((await runtime.stop(run, { reason: 'stop requested' })).status, 'stopped');

    // The update can associate a running checkpoint created by a previous Workbench version.
    const legacy = { ...run, status: 'running', host: { codex: { goal_id: 'previous-unverified-value' } },
        effects: { previous: { status: 'confirmed', result: { message_id: 'om_original' } } } };
    delete legacy.codex_goal;
    await store.save(legacy);
    assert.equal((await runtime.start(startInput)).status, 'awaiting_target');
    assert.equal((await runtime.refresh(legacy)).status, 'awaiting_target');
    const compactRuntime = new Runtime({ ...runtimeOptions, host: 'codex',
        binding: { ...binding, budgets: { summary_max_bytes: 1024 } } });
    const largeTarget = { ...legacy, target: 'original goal text '.repeat(500) };
    const compactStatus = compactRuntime.status(largeTarget);
    assert.equal(compactStatus._summary.truncated, true);
    assert.equal(compactStatus.goal_objective, goal_objective);
    assert.equal(compactStatus.run_id, run_id);
    await runtime.pause(legacy, { reason: 'pause requested before linking' });
    const paused = await runtime.resume(legacy);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.goal_objective, goal_objective);
    assert.equal(paused.next, 'host-link');
    assert.equal((await store.load(run_id)).status, 'paused');
    nativeGoal = actualGoal;
    assert.equal((await runtime.hostLink(legacy, linkInput)).next, 'resume');
    assert.equal((await runtime.resume(legacy)).status, 'running');
    assert.deepEqual((await store.load(run_id)).effects, legacy.effects);
    assert.equal(scanCount, 1);

    const nativeRuntime = new Runtime({ ...runtimeOptions, host: 'dsh' });
    const nativeReady = await nativeRuntime.prepare({ sources: ['https://project.feishu.cn/space/issueView/current'],
        repository: { branch: 'task-branch' }, qa: { chat_id: 'oc_group' }, mode: 'triage' });
    const nativeStarted = await nativeRuntime.start({ preparation_id: nativeReady.preparation_id, confirmed: true });
    assert.equal(nativeStarted.next, 'refresh');
    await nativeRuntime.refresh(await store.load(nativeStarted.run_id));
    assert.equal(scanCount, 2);
});

test('启动时授权暂不可用仍保存本轮选择，核验接入账号后按缺口续接', async t => {
    const { Runtime } = await loadResumableStartup('runtime.mjs');
    const { Fault, Store } = await loadResumableStartup('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'runtime') });
    await store.init();
    let authenticated = false;
    const client = {
        identity: async () => {
            if (!authenticated) throw new Fault('AUTHENTICATION_REQUIRED', 'signed out');
            return { id: 'actor' };
        },
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] })
    };
    const newRuntime = () => new Runtime({ binding, store, client, worktree: checkoutRoot, cwd: checkoutRoot, expectedActor: 'actor' });
    const sources = ['https://project.feishu.cn/space/issueView/view1'];
    const paused = await newRuntime().prepare({ sources });
    assert.equal(paused.next_question.field, 'retry');
    authenticated = true;
    const branch = await newRuntime().prepare({ resume: true });
    assert.equal(branch.preparation_id, paused.preparation_id);
    assert.equal(branch.next_question.field, 'repository.branch');
    authenticated = false;
    const blocked = await newRuntime().prepare({ preparation_id: branch.preparation_id, answer: {
        field: 'repository.branch', question_id: branch.next_question.question_id, value: 'task-branch'
    } });
    assert.equal(blocked.next_question.field, 'retry');
    authenticated = true;
    assert.equal((await newRuntime().prepare({ resume: true })).next_question.field, 'mode');
});

test('项目可以没有默认来源和工作分支，本轮明确选择后才创建运行', async t => {
    const { Runtime } = await load('runtime.mjs');
    const { Store, validateBinding } = await load('io.mjs');
    const { validateWorkbenchValues } = await load('workbench-binding.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const bindingPath = path.join(home, 'project.json');
    const store = new Store({ bindingPath, bindingDir: checkoutRoot, stateDir: path.join(home, 'runtime') });
    await store.init();
    assert.throws(() => validateBinding(binding), { code: 'INVALID_BINDING' });
    validateWorkbenchValues(binding);
    const actor = { id: 'actor' };
    const bodies = [];
    const managed = { appId: 'cli_fixture', async fetch(url) {
        bodies.push(url);
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { is_in_chat: true, chat_mode: 'group' } }) };
    } };
    const client = {
        identity: async () => actor,
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
        scan: async ({ sources }) => {
            assert.deepEqual(sources, [{ kind: 'view', id: 'view1' }]);
            return { complete: true, issues: [], diagnostics: [] };
        }
    };
    const runtime = new Runtime({ binding, store, client, managed, worktree: checkoutRoot, cwd: checkoutRoot });
    const input = { mode: 'triage', qa: { chat_id: 'oc_group' }, actor_target: { receive_id_type: 'open_id', receive_id: 'ou_actor' } };
    const incomplete = await runtime.prepare(input);
    assert.equal(incomplete.ready, false);
    assert.deepEqual(incomplete.diagnostics.map(x => x.code), ['SOURCES_REQUIRED', 'BRANCH_SELECTION_REQUIRED']);
    await assert.rejects(runtime.start({ preparation_id: incomplete.preparation_id, confirmed: true }), { code: 'PREPARATION_REQUIRED' });
    const selection = { ...input, repository: { branch: 'task-branch' }, sources: [
        { link: 'https://project.feishu.cn/space/issueView/view1?foo=bar' }, { kind: 'view', id: 'view1' }
    ] };
    const outside = await runtime.prepare({ ...selection, sources: [{ link: 'https://project.feishu.cn/elsewhere/issueView/view1' }] });
    assert.equal(outside.ready, false);
    assert.equal(outside.diagnostics[0].code, 'SOURCES_REQUIRED');
    const mismatch = await runtime.prepare({ ...selection, repository: { branch: 'different' } });
    assert.equal(mismatch.diagnostics[0].code, 'BRANCH_NOT_CHECKED_OUT');
    const receipt = await runtime.prepare(selection);
    assert.equal(receipt.ready, true, JSON.stringify(receipt.diagnostics));
    assert.deepEqual(receipt.selection.sources, [{ kind: 'view', id: 'view1' }]);
    const result = await runtime.start({ preparation_id: receipt.preparation_id, confirmed: true });
    const run = await runtime.load(result.run_id);
    assert.equal((await runtime.refresh(run)).status, 'running');
    assert.ok(bodies.every(url => url.includes('/chats/')));
    await runtime.pause(run, { reason: 'operator pause' });
    assert.equal((await store.load(run.id)).status, 'paused');
    await exec('git', ['checkout', '-b', 'temporary'], { cwd: checkoutRoot });
    await assert.rejects(runtime.resume(run), { code: 'REPOSITORY_IDENTITY' });
    await exec('git', ['checkout', 'task-branch'], { cwd: checkoutRoot });
    assert.equal((await runtime.resume(run)).run_id, run.id);
    assert.equal(run.status, 'running');
    await runtime.stop(run, { reason: 'operator stop' });
    await assert.rejects(runtime.resume(run), { code: 'RUN_STOPPED' });
    const reuse = await runtime.prepare({ mode: 'triage', reuse_run_id: run.id, actor_target: input.actor_target });
    assert.equal(reuse.ready, true, JSON.stringify(reuse.diagnostics));
    assert.deepEqual(reuse.selection.sources, receipt.selection.sources);

    const customBinding = { ...binding, work_item_type: 'custom-defect' };
    delete customBinding.issue_url_template;
    const custom = new Runtime({ binding: customBinding, store, client, managed, worktree: checkoutRoot, cwd: checkoutRoot });
    const customReceipt = await custom.prepare(selection);
    assert.equal(customReceipt.ready, true, JSON.stringify(customReceipt.diagnostics));
    const { notificationPlan } = await load('notifications.mjs');
    const plan = notificationPlan({ ...customBinding,
        notifications: { provider: 'feishu-app', actors: { [actor.id]: input.actor_target } } }, actor, {
        kind: 'triage_result', request_key: 'actual-send', issue: { project_key: 'fixture', work_item_type: 'custom-defect', id: '42' }
    }, { managed });
    assert.equal(plan.reason, 'issue_link_missing');
});

test('暂停、停止和查看工作台检查点不依赖网络，暂停后拒绝任务操作', async t => {
    const { digest, atomicJson } = await load('io.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const dataDir = path.join(home, 'data');
    const versionsDir = path.join(dataDir, 'capabilities', 'versions');
    const versionDigest = 'a'.repeat(64);
    const installed = path.join(versionsDir, versionDigest);
    await fs.mkdir(versionsDir, { mode: 0o700, recursive: true });
    await fs.cp(skill, installed, { recursive: true });
    await atomicJson(path.join(dataDir, 'capabilities', 'registry.json'), { schema: 2,
        records: [{ id: 'feishu-defect-agent', kind: 'skill', versions: [{ builtin: true, version: '1.4.0', digest: versionDigest, localEntry: path.join(installed, 'SKILL.md') }] }],
        bindings: [{ id: 'feishu-defect-agent', host: 'dsh', version: '1.4.0', root: checkoutRoot }]
    });
    const key = digest(checkoutRoot);
    const scoped = path.join(dataDir, 'capability-projects', key, 'dsh', 'feishu-defect-bindings', key);
    await atomicJson(path.join(scoped, 'project.json'), binding);
    await atomicJson(path.join(scoped, '..', '..', 'feishu-defect-notifications.enc'), { inaccessible: true });
    const runId = 'fixture-local-run';
    const runFile = path.join(scoped, 'runtime', runId, 'run.json');
    await atomicJson(runFile, { id: runId, binding_key: 'previous-app', actor: { id: 'actor' }, status: 'running',
        issues: {}, effects: {}, host: {}, sources: [{ kind: 'issue', id: '42' }] });
    const command = path.join(installed, 'scripts', 'defects.mjs');
    const input = path.join(home, 'input.json');
    await atomicJson(input, { reason: 'operator paused' });
    const run = async op => {
        const args = [command, op, '--workbench-host', 'dsh', '--run', runId, '--input', input];
        const result = await exec(process.execPath, args, { cwd: checkoutRoot, timeout: 6000 }).catch(error => error);
        return JSON.parse(result.stdout);
    };
    assert.equal((await run('pause')).status, 'paused');
    assert.equal((await run('status')).next_refresh_at, null);
    assert.equal((await run('refresh')).status, 'paused');
    assert.equal((await run('begin')).error.code, 'RUN_INACTIVE');
    assert.equal((await run('stop')).status, 'stopped');
    assert.equal((await run('resume')).error.code, 'RUN_STOPPED');
    assert.equal(JSON.parse(await fs.readFile(runFile)).status, 'stopped');
});

test('绑定的宿主共用项目设置，新宿主和已有宿主各自读取运行记录', async t => {
    const { digest, atomicJson, Fault } = await load('io.mjs');
    const { managedNotifications } = await load('workbench-notifications.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const dataDir = path.join(home, 'data');
    const versionDigest = 'a'.repeat(64);
    const installed = path.join(dataDir, 'capabilities', 'versions', versionDigest);
    await fs.mkdir(path.dirname(installed), { recursive: true, mode: 0o700 });
    await fs.cp(skill, installed, { recursive: true });
    await atomicJson(path.join(dataDir, 'capabilities', 'registry.json'), { schema: 2,
        records: [{ id: 'feishu-defect-agent', kind: 'skill', versions: [{ builtin: true, version: '1.4.0', digest: versionDigest, localEntry: path.join(installed, 'SKILL.md') }] }],
        bindings: ['codex', 'claude'].map(host => ({ id: 'feishu-defect-agent', host, version: '1.4.0', root: checkoutRoot }))
    });
    const key = digest(checkoutRoot);
    const project = path.join(dataDir, 'capability-projects', key);
    const defectDir = host => path.join(project, host, 'feishu-defect-bindings', key);
    const shared = path.join(defectDir('shared'), 'project.json');
    await atomicJson(shared, binding);
    await atomicJson(path.join(defectDir('codex'), 'project.json'), { ...binding, project_key: 'obsolete' });
    const { workbenchBinding } = await import(path.join(installed, 'scripts/lib/workbench-binding.mjs'));
    const codex = await workbenchBinding(checkoutRoot, 'codex');
    const claude = await workbenchBinding(checkoutRoot, 'claude');
    assert.equal(codex.bindingPath, shared);
    assert.equal(claude.bindingPath, shared);
    assert.deepEqual(codex.binding, binding);
    assert.deepEqual(claude.binding, binding);
    assert.equal(codex.stateDir, path.join(defectDir('codex'), 'runtime'));
    assert.equal(claude.stateDir, path.join(defectDir('claude'), 'runtime'));
    await assert.rejects(workbenchBinding(checkoutRoot, 'dsh'), { code: 'BINDING_REQUIRED' });

    const runId = 'shared-project-run';
    await atomicJson(path.join(codex.stateDir, runId, 'run.json'), {
        id: runId, binding_key: 'previous-app', actor: { id: 'actor' }, status: 'running',
        issues: {}, effects: {}, host: {}, sources: [{ kind: 'issue', id: '42' }]
    });
    const script = path.join(installed, 'scripts', 'defects.mjs');
    const status = async host => {
        const args = [script, 'status', '--workbench-host', host, '--run', runId];
        const result = await exec(process.execPath, args, { cwd: checkoutRoot, timeout: 6000 }).catch(error => error);
        return JSON.parse(result.stdout);
    };
    assert.equal((await status('codex')).status, 'running');
    assert.equal((await status('claude')).error.code, 'RUN_NOT_FOUND');

    const unavailable = async () => { throw new Fault('COMMAND_UNAVAILABLE', 'fixture', { system_code: 'ENOENT' }); };
    assert.equal(await managedNotifications(claude.workbench, unavailable), null);
    await atomicJson(path.join(project, 'shared', 'feishu-defect-notifications.enc'), {});
    await assert.rejects(managedNotifications(claude.workbench, unavailable), { code: 'NOTIFICATION_WORKBENCH_UNAVAILABLE' });
});

test('应用升级后通过原编号恢复旧检查点，保持原工作树、宿主和通知身份', async t => {
    const { digest, atomicJson } = await load('io.mjs');
    const { Runtime: PreviousRuntime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.3.0/scripts/lib/runtime.mjs');
    const { Runtime: OriginalRuntime } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent/scripts/lib/runtime.mjs');
    const { createRun } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.3.0/scripts/lib/core.mjs');
    const { home, checkoutRoot, binding } = await fixture(t);
    const dataDir = path.join(home, 'app');
    const key = digest(checkoutRoot);
    const scope = host => path.join(dataDir, 'capability-projects', key, host, 'feishu-defect-bindings', key);
    const versionDigest = 'a'.repeat(64);
    const installed = path.join(dataDir, 'capabilities', 'versions', versionDigest);
    await fs.mkdir(path.dirname(installed), { mode: 0o700, recursive: true });
    await fs.cp(skill, installed, { recursive: true });
    const registry = path.join(dataDir, 'capabilities', 'registry.json');
    const bindings = ['codex', 'claude'].map(host => ({ id: 'feishu-defect-agent', host, version: '1.4.0',
        legacyVersions: ['1.2.0', '1.3.0'], root: checkoutRoot }));
    const registryData = { schema: 2, bindings, records: [{ id: 'feishu-defect-agent', kind: 'skill', versions: [
        { builtin: true, version: '1.4.0', digest: versionDigest, localEntry: path.join(installed, 'SKILL.md') }
    ] }] };
    await atomicJson(registry, registryData);

    const previousPath = path.join(home, 'settings-from-previous-app.json');
    const previousBinding = { ...binding, sources: [{ kind: 'issue', id: '42' }] };
    await atomicJson(previousPath, previousBinding);
    for (const item of bindings) {
        await atomicJson(path.join(scope(item.host), 'reference.json'), { path: previousPath });
        await atomicJson(path.join(scope(item.host), 'project.json'), binding);
    }
    const actor = { id: 'actor' };
    const previous = new PreviousRuntime({ binding: previousBinding, managed: { appId: 'cli_fixture' } });
    const older = createRun(previousBinding, actor, { binding_key: previous.bindingKey });
    older.status = 'stopped';
    older.stopped_at = Date.now();
    older.next_refresh_at = Date.now() + 600_000;
    older.host = { codex: { goal_id: 'original-goal' } };
    older.selection = { mode: 'triage', sources: previousBinding.sources,
        repositories: [{ id: 'current', path: checkoutRoot, branch: 'task-branch', remote }], qa: { receive_id: 'oc_original' } };
    older.effects = { example: { status: 'confirmed', result: { message_id: 'om_original' } } };
    const previousRunFile = id => path.join(home, '.cache', 'feishu-defect-agent', digest(previousPath).slice(0, 20), id, 'run.json');
    const oldRunFile = previousRunFile(older.id);
    await atomicJson(oldRunFile, older);

    const launcher = path.join(dataDir, 'host-integration', 'bin', 'workbench-hook');
    await fs.mkdir(path.dirname(launcher), { recursive: true });
    await fs.writeFile(launcher, '#!/bin/sh\ncat >/dev/null\nprintf \'{"configured":true,"appId":"cli_fixture"}\\n\'\n', { mode: 0o700 });
    const meegle = path.join(home, 'meegle');
    await fs.writeFile(meegle, '#!/bin/sh\n[ "$1 $2" = "user me" ] || exit 1\nprintf \'{"code":0,"data":{"user_key":"actor"}}\\n\'\n', { mode: 0o700 });
    const input = path.join(home, 'input.json');
    await atomicJson(input, { reason: 'operator stopped' });
    const runWithFixtureHome = [
        "import os from 'node:os';",
        "import { pathToFileURL } from 'node:url';",
        'const [home, file, meegle, ...args] = process.argv.slice(1);',
        'os.homedir = () => home;',
        'const {main} = await import(pathToFileURL(file).href);',
        'try { console.log(JSON.stringify(await main(args, {meegleCommand: [meegle]}))); }',
        'catch (error) { console.log(JSON.stringify({error: {code: error.code, message: error.message}})); process.exitCode = 1; }'
    ].join('\n');
    const run = async (host, op, runId = older.id) => {
        const args = ['--input-type=module', '--eval', runWithFixtureHome, '--', home, path.join(installed, 'scripts', 'defects.mjs'), meegle,
            op, '--workbench-host', host, '--run', runId, '--input', input];
        const result = await exec(process.execPath, args, { cwd: checkoutRoot, timeout: 8000 }).catch(error => error);
        return JSON.parse(result.stdout);
    };
    assert.equal((await run('codex', 'status', 'some-no-run')).error.code, 'RUN_NOT_FOUND');
    assert.equal((await run('claude', 'status')).error.code, 'RUN_SCOPE');
    await atomicJson(oldRunFile, { ...older, host: {} });
    await atomicJson(registry, { ...registryData, bindings: [bindings[0]] });
    assert.equal((await run('codex', 'status')).error.code, 'RUN_SCOPE');
    assert.equal((await run('claude', 'status')).error.code, 'BINDING_REQUIRED');
    await atomicJson(registry, registryData);
    await atomicJson(oldRunFile, older);

    const currentRunFile = path.join(scope('codex'), 'runtime', older.id, 'run.json');
    await atomicJson(currentRunFile, { ...older, target: 'current-checkpoint' });
    assert.equal((await run('codex', 'status')).target, 'current-checkpoint');
    await fs.rm(currentRunFile);
    await exec('git', ['checkout', '-b', 'wrong-branch'], { cwd: checkoutRoot });
    assert.equal((await run('codex', 'resume')).error.code, 'REPOSITORY_IDENTITY');
    await exec('git', ['checkout', 'task-branch'], { cwd: checkoutRoot });
    const resumed = await run('codex', 'resume');
    assert.equal(resumed.status, 'running', JSON.stringify(resumed));
    assert.equal(resumed.run_id, older.id);
    assert.equal(resumed.selection.qa.receive_id, 'oc_original');
    const saved = JSON.parse(await fs.readFile(oldRunFile));
    assert.deepEqual(saved.host, older.host);
    assert.deepEqual(saved.effects, older.effects);
    await atomicJson(input, { host: 'claude-code', goal_id: 'unrelated-goal' });
    assert.equal((await run('codex', 'host-link')).error.code, 'HOST_SCOPE');
    await atomicJson(input, { reason: 'operator stopped' });
    const sharedProject = path.join(scope('shared'), 'project.json');
    await atomicJson(sharedProject, { ...binding, project_key: 'different-project' });
    assert.equal((await run('claude', 'status')).error.code, 'RUN_SCOPE');
    assert.equal((await run('codex', 'resume')).error.code, 'BINDING_CHANGED');
    assert.equal((await run('codex', 'status')).status, 'running');
    assert.equal((await run('codex', 'pause')).status, 'paused');
    assert.equal((await run('codex', 'stop')).status, 'stopped');
    await fs.rm(sharedProject);
    assert.equal((await run('codex', 'resume')).error.code, 'RUN_STOPPED');

    const original = createRun(previousBinding, actor);
    Object.assign(original, { host: older.host, selection: older.selection, next_refresh_at: older.next_refresh_at });
    const useOriginalApp = async appId => {
        const config = { ...previousBinding, notifications: { provider: 'feishu-app', app_id: appId } };
        original.binding_key = new OriginalRuntime({ binding: config }).bindingKey;
        await atomicJson(previousPath, config);
        await atomicJson(previousRunFile(original.id), original);
    };
    await useOriginalApp('cli_other');
    assert.equal((await run('codex', 'resume', original.id)).error.code, 'RUN_NOTIFICATION_APP');
    await useOriginalApp('cli_fixture');
    const originalResume = await run('codex', 'resume', original.id);
    assert.equal(originalResume.status, 'running', JSON.stringify(originalResume));
    assert.equal(originalResume.run_id, original.id);
});
