'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const skillLib = path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.6.13/scripts/lib');
const load = name => import(path.join(skillLib, name));
const remote = 'https://example.invalid/team/project.git';
const fields = Object.fromEntries(['title', 'state', 'priority', 'owners', 'description'].map(name => [name, name]));
const source = 'https://project.feishu.cn/space/issueView/view1';
const phases = ['validate', 'commit', 'push', 'publish', 'verify'];

async function fixture(t, { delivery = true, host = 'codex' } = {}) {
    const { Runtime } = await load('runtime.mjs');
    const { Fault, Store } = await load('io.mjs');
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-defect-recovery-')));
    t.after(() => fs.rm(home, { force: true, recursive: true }));
    const checkoutRoot = path.join(home, 'project');
    await fs.mkdir(path.join(checkoutRoot, 'docs', 'defect-handoffs'), { recursive: true });
    await exec('git', ['init', '-b', 'task-branch'], { cwd: checkoutRoot });
    await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '--allow-empty', '-m', 'fixture'], { cwd: checkoutRoot });
    await exec('git', ['remote', 'add', 'origin', remote], { cwd: checkoutRoot });
    const route = { id: 'current', path: checkoutRoot,
        ...(delivery ? { delivery: Object.fromEntries(phases.map(phase => [phase, [process.execPath]])) } : {}) };
    const binding = { version: 1, host: 'project.feishu.cn', project_space: 'space', project_key: 'fixture',
        work_item_type: 'issue', issue_url_template: 'https://project.feishu.cn/space/issue/detail/{issue_id}',
        fields, owners_semantics: 'current_state_operator', sources: [], repositories: [route],
        notifications: { provider: 'feishu-app', app_id: 'cli_fixture',
            actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_actor' } } } };
    const store = new Store({ bindingPath: path.join(home, 'project.json'), bindingDir: checkoutRoot,
        stateDir: path.join(home, 'runtime'), owned: true });
    await store.init();
    const state = { actor: 'actor', authenticated: true, botInChat: true };
    const client = {
        identity: async () => {
            if (!state.authenticated) { throw new Fault('AUTHENTICATION_REQUIRED', 'signed out'); }
            return { id: state.actor };
        },
        fields: async () => ({ items: Object.values(fields).map(field_key => ({ field_key })), complete: true, diagnostics: [] }),
        roles: async () => ({ items: [], complete: true, diagnostics: [] }),
    };
    const managed = { appId: 'cli_fixture', fetch: async () => ({ ok: true, status: 200,
        json: async () => ({ code: 0, data: { is_in_chat: state.botInChat, chat_mode: 'group' } }) }) };
    const runtime = overrides => new Runtime({ binding, store, client, managed, worktree: checkoutRoot, cwd: checkoutRoot,
        host, ...overrides });
    return { binding, store, state, runtime, checkoutRoot };
}

const answer = (receipt, value) => ({ preparation_id: receipt.preparation_id, answer: {
    field: receipt.next_question.field, question_id: receipt.next_question.question_id, value,
} });

async function answerAll(runtime, receipt, values) {
    for (const [field, value] of values) {
        assert.equal(receipt.next_question?.field, field, JSON.stringify(receipt));
        receipt = await runtime.prepare(answer(receipt, value));
    }
    return receipt;
}

async function startedRun(runtime, mode = 'triage') {
    const first = await runtime.prepare();
    const values = [['mode', mode], ['repository.branch', 'task-branch'], ['sources', source], ['qa', 'oc_group'],
        ...(mode === 'repair' ? [['release.pipeline', 'Build QA']] : [])];
    const ready = await answerAll(runtime, first, values);
    assert.equal(ready.status, 'ready', JSON.stringify(ready));
    return runtime.start({ preparation_id: ready.preparation_id, confirmed: true });
}

test('无可恢复运行时首问处理模式，按固定顺序收集任务参数，直接修复只问发布管道', async t => {
    const { runtime, store } = await fixture(t);
    const first = await runtime().prepare();
    assert.equal(first.next_question.field, 'mode');
    assert.deepEqual(first.next_question.options.map(option => option.value), ['triage', 'repair']);
    const ready = await answerAll(runtime(), first, [['mode', 'repair'], ['repository.branch', 'task-branch'],
        ['sources', source], ['qa', 'oc_group'], ['release.pipeline', 'Build QA']]);
    assert.equal(ready.status, 'ready');
    assert.deepEqual(ready.selection.release, { pipeline: 'Build QA' });
    const started = await runtime().start({ preparation_id: ready.preparation_id, confirmed: true });
    assert.equal(started.status, 'awaiting_target');
    assert.equal((await store.load(started.run_id)).selection.release.pipeline, 'Build QA');
});

test('项目未配置交付命令时直接修复仍可用，只询问发布管道', async t => {
    const { runtime } = await fixture(t, { delivery: false });
    const first = await runtime().prepare();
    assert.deepEqual(first.next_question.options.map(option => option.value), ['triage', 'repair']);
    const ready = await answerAll(runtime(), first, [['mode', 'repair'], ['repository.branch', 'task-branch'],
        ['sources', source], ['qa', 'oc_group'], ['release.pipeline', 'Build QA']]);
    assert.equal(ready.status, 'ready', JSON.stringify(ready));
    assert.deepEqual(ready.selection.release, { pipeline: 'Build QA' });
});

test('有可恢复运行时先询问恢复，选择恢复只返回原运行和原 Goal 文本', async t => {
    const { runtime, store } = await fixture(t);
    const started = await startedRun(runtime());
    const before = await store.load(started.run_id);

    const offer = await runtime().prepare();
    assert.equal(offer.next_question.field, 'recover_run');
    assert.deepEqual(offer.next_question.options.map(option => option.value), [started.run_id, 'new']);
    assert.match(offer.next_question.options[0].label, /仅排查.*task-branch/);

    const invalid = await runtime().prepare(answer(offer, 'not-a-listed-run'));
    assert.equal(invalid.next_question.question_id, offer.next_question.question_id);
    assert.equal(typeof invalid.feedback, 'string');

    const recovered = await runtime().prepare(answer(offer, started.run_id));
    assert.deepEqual({ ...recovered, goal_objective: undefined }, { ready: false, status: 'recovered',
        preparation_id: offer.preparation_id, run_id: started.run_id, mode: 'triage', run_status: 'awaiting_target',
        branch: 'task-branch', next: 'host-link', goal_objective: undefined });
    assert.equal(recovered.goal_objective, started.goal_objective);
    assert.deepEqual(await runtime().prepare({ preparation_id: offer.preparation_id }), recovered);
    assert.deepEqual(await runtime().start({ preparation_id: offer.preparation_id, confirmed: true }), recovered);
    assert.deepEqual(await store.load(started.run_id), before);
    const runs = (await fs.readdir(store.root, { withFileTypes: true })).filter(entry => entry.isDirectory() &&
        /^[0-9a-f-]{36}$/.test(entry.name));
    assert.equal(runs.length, 1);

    const linked = { ...before, codex_goal: { threadId: 'thread', objective: started.goal_objective, status: 'active', createdAt: 1 },
        status: 'paused' };
    await store.save(linked);
    const paused = await runtime().prepare(answer(await runtime().prepare(), started.run_id));
    assert.equal(paused.next, 'resume');
    assert.equal(paused.run_status, 'paused');
});

test('选择开始新任务沿用同一准备编号进入处理模式，明确新开时跳过恢复', async t => {
    const { runtime } = await fixture(t);
    await startedRun(runtime());
    const offer = await runtime().prepare();
    const mode = await runtime().prepare(answer(offer, 'new'));
    assert.equal(mode.preparation_id, offer.preparation_id);
    assert.equal(mode.next_question.field, 'mode');
    assert.equal((await runtime().prepare({ preparation_id: offer.preparation_id })).next_question.field, 'mode');
    assert.equal((await runtime().prepare({ new_preparation: true })).next_question.field, 'mode');
    const withChoices = await runtime().prepare({ sources: [source] });
    assert.equal(withChoices.next_question.field, 'recover_run');
});

test('所选运行在答复前已结束时重新列出候选，其他账号或项目配置看不到该运行', async t => {
    const { runtime, store, state, binding } = await fixture(t);
    const started = await startedRun(runtime());
    const offer = await runtime().prepare();
    await store.save({ ...await store.load(started.run_id), status: 'stopped' });
    const stale = await runtime().prepare(answer(offer, started.run_id));
    assert.equal(stale.next_question.field, 'mode');

    await store.save({ ...await store.load(started.run_id), status: 'paused' });
    state.actor = 'other';
    const otherBinding = { ...binding, notifications: { ...binding.notifications,
        actors: { other: { receive_id_type: 'open_id', receive_id: 'ou_other' } } } };
    assert.equal((await runtime({ binding: otherBinding }).prepare()).next_question.field, 'mode');
    state.actor = 'actor';
    assert.equal((await runtime({ binding: { ...binding, project_key: 'elsewhere' } }).prepare()).next_question.field, 'mode');
    assert.equal((await runtime().prepare()).next_question.field, 'recover_run');
});

test('账号授权失效时返回具体原因并保留准备编号，恢复后沿原编号继续', async t => {
    const { runtime, state } = await fixture(t);
    state.authenticated = false;
    const blocked = await runtime({ expectedActor: 'actor' }).prepare();
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.reason, 'feishu_account_unavailable');
    assert.ok(blocked.preparation_id);
    state.authenticated = true;
    const resumed = await runtime({ expectedActor: 'actor' }).prepare({ preparation_id: blocked.preparation_id });
    assert.equal(resumed.preparation_id, blocked.preparation_id);
    assert.equal(resumed.next_question.field, 'mode');
});

test('通知群缺少机器人时说明原因并沿原准备编号重新询问通知群', async t => {
    const { runtime, state } = await fixture(t);
    state.botInChat = false;
    const first = await runtime().prepare();
    const qa = await answerAll(runtime(), first, [['mode', 'triage'], ['repository.branch', 'task-branch'],
        ['sources', source], ['qa', 'oc_group']]);
    assert.equal(qa.status, 'awaiting_input');
    assert.equal(qa.preparation_id, first.preparation_id);
    assert.equal(qa.next_question.field, 'qa');
    assert.match(qa.next_question.question, /机器人/);
    const reuse = qa.next_question.options.find(option => option.value === 'oc_group');
    assert.ok(reuse);
    state.botInChat = true;
    const ready = await runtime().prepare(answer(qa, reuse.value));
    assert.equal(ready.status, 'ready');
    assert.equal(ready.selection.qa.receive_id, 'oc_group');
});

test('旧版准备中的重新检查和发布环境问题按当前流程重新计算，阻塞时提交答案仍返回原阻塞', async t => {
    const { runtime, store, binding } = await fixture(t);
    const first = await runtime().prepare();
    const qa = await answerAll(runtime(), first, [['mode', 'repair'], ['repository.branch', 'task-branch'],
        ['sources', source], ['qa', 'oc_group']]);
    assert.equal(qa.next_question.field, 'release.pipeline');
    const draft = await store.preparation(qa.preparation_id);
    for (const field of ['release.destination', 'release.verification', 'retry', 'delivery']) {
        await store.savePreparation({ ...draft, startup_input: { ...draft.startup_input, release: { pipeline: 'Build QA' } },
            next_question: { field, question: 'legacy', question_id: field } });
        const recomputed = await runtime().prepare({ preparation_id: qa.preparation_id,
            answer: { field, question_id: field, value: 'qa' } });
        assert.equal(recomputed.status, 'ready', field);
    }

    const missing = { ...binding, repositories: [{ ...binding.repositories[0],
        delivery: { ...binding.repositories[0].delivery, publish: ['/missing/publish'] } }] };
    const blockedRuntime = runtime({ binding: missing });
    const fresh = await blockedRuntime.prepare({ new_preparation: true });
    const blocked = await answerAll(blockedRuntime, fresh, [['mode', 'repair'], ['repository.branch', 'task-branch'],
        ['sources', source], ['qa', 'oc_group']]);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.reason, 'repair_delivery_unavailable');
    const again = await blockedRuntime.prepare({ preparation_id: blocked.preparation_id,
        answer: { field: 'mode', question_id: 'stale', value: 'triage' } });
    assert.deepEqual(again, blocked);
});
