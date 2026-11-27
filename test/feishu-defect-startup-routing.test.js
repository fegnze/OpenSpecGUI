'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const skillRoot = path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.6.13/scripts/lib');
const load = name => import(path.join(skillRoot, name));
const remote = 'https://example.invalid/team/project.git';
const source = 'https://project.feishu.cn/project/issue/detail/123';
const actor = { id: 'member' };
const pipelineDiagnostic = { code: 'RELEASE_SELECTION_REQUIRED', fields: ['pipeline'] };

test('启动只逐项询问模式、分支、来源、通知群和发布管道', async () => {
    const { applyStartupAnswer, nextStartupQuestion } = await load('startup-questions.mjs');
    const diagnostics = [pipelineDiagnostic, { code: 'QA_SELECTION_REQUIRED' }, { code: 'SOURCES_REQUIRED' },
        { code: 'BRANCH_SELECTION_REQUIRED', current_branch: 'task' }, { code: 'MODE_REQUIRED' }];
    let input = {};
    for (const [field, value] of [['mode', 'repair'], ['repository.branch', 'task'],
        ['sources', source], ['qa', 'oc_team'], ['release.pipeline', 'Build QA']]) {
        const next = nextStartupQuestion(diagnostics);
        assert.equal(next.field, field);
        const question = { ...next, question_id: field };
        input = applyStartupAnswer(input, question, { field, question_id: field, value });
        diagnostics.pop();
    }
    assert.deepEqual(input, { mode: 'repair', repository: { branch: 'task' }, sources: [source],
        qa: { chat_id: 'oc_team' }, release: { pipeline: 'Build QA' } });
    assert.equal(nextStartupQuestion(diagnostics), null);
    assert.equal(nextStartupQuestion([{ code: 'QA_CHAT_ID_REQUIRED' }]).field, 'qa');
    for (const field of ['retry', 'reuse_run_id', 'repository.id', 'release.destination', 'release.verification']) {
        const obsolete = { field, question_id: field };
        assert.throws(() => applyStartupAnswer(input, obsolete, { ...obsolete, value: 'value' }), { code: 'STARTUP_ANSWER_REQUIRED' });
    }
});

test('缺少修复交付、仓库绑定或权限时返回阻塞说明，跳过发布管道提问', async () => {
    const { nextStartupQuestion, startupPreflightBlocker } = await load('startup-questions.mjs');
    const delivery = { code: 'DELIVERY_EXECUTABLE_REQUIRED', phase: 'publish' };
    for (const [diagnostic, reason] of [
        [delivery, 'repair_delivery_unavailable'],
        [{ code: 'REPOSITORY_ROUTE' }, 'repository_misconfigured'],
        [{ code: 'BRANCH_SELECTION_REQUIRED' }, 'repository_branch_unavailable'],
        [{ code: 'AUTHENTICATION_REQUIRED' }, 'feishu_account_unavailable'],
        [{ code: 'NOTIFICATION_APP_AUTH' }, 'notification_preflight_blocked'],
        [{ code: 'ACTOR_NOTIFICATION_REQUIRED' }, 'recipient_mapping_unavailable'],
    ]) {
        const diagnostics = [pipelineDiagnostic, diagnostic];
        assert.equal(nextStartupQuestion(diagnostics), null);
        assert.equal(startupPreflightBlocker(diagnostics).reason, reason);
        assert.ok(startupPreflightBlocker(diagnostics).message);
    }
    for (const code of ['QA_BOT_NOT_IN_CHAT', 'QA_BOT_MEMBERSHIP_UNVERIFIED', 'QA_CHAT_UNVERIFIED', 'QA_CHAT_CHECK_FAILED']) {
        const question = nextStartupQuestion([pipelineDiagnostic, { code }]);
        assert.equal(question.field, 'qa');
        assert.match(question.question, /另一个群.*本轮使用哪个飞书通知群/);
    }
    const questions = [delivery, pipelineDiagnostic, { code: 'QA_SELECTION_REQUIRED' }, { code: 'SOURCES_REQUIRED' }];
    assert.equal(nextStartupQuestion(questions).field, 'sources');
    questions.pop();
    assert.equal(nextStartupQuestion(questions).field, 'qa');
    questions.pop();
    assert.equal(nextStartupQuestion(questions), null);
});

async function fixtureDirectory(t) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-startup-routing-')));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}

test('修复准备只校验管道名，启动选择和历史候选只投影管道名', async t => {
    const { prepareProject } = await load('preparation.mjs');
    const { previousTargetChoice } = await load('target-choices.mjs');
    const worktree = await fixtureDirectory(t);
    const git = new Map([['rev-parse', worktree], ['remote', remote], ['branch', 'work']]);
    const command = async ([tool, operation]) => {
        assert.equal(tool, 'git');
        assert.ok(git.has(operation));
        return { code: 0, stdout: git.get(operation) };
    };
    const delivery = Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify'].map(phase => [phase, [process.execPath]]));
    const qa = { receive_id_type: 'chat_id', receive_id: 'oc_team' };
    const binding = { host: 'project.feishu.cn', project_space: 'project', project_key: 'project', work_item_type: 'issue',
        repositories: [{ id: 'project', path: worktree, delivery }], notifications: { provider: 'feishu-app',
            actors: { member: { receive_id_type: 'open_id', receive_id: 'ou_member' } } } };
    const input = { mode: 'repair', repository: { branch: 'work' }, sources: [source], qa: { chat_id: 'oc_team' } };
    const prepare = release => prepareProject(binding, { cwd: worktree, worktree, actor, input: { ...input, release },
        command, managed: {}, notificationInspector: async () => ({ ready: true, qa }) });
    for (const pipeline of [undefined, ' ', 'x'.repeat(241), 'internal\nline']) {
        const invalid = await prepare({ pipeline });
        assert.equal(invalid.ready, false);
        assert.deepEqual(invalid.diagnostics.map(({ code, fields }) => ({ code, fields })), [pipelineDiagnostic]);
    }
    const oldRelease = { pipeline: 'Build QA', destination: 'qa', verification: 'health' };
    const ready = await prepare({ ...oldRelease, pipeline: '  Build QA  ' });
    assert.equal(ready.ready, true);
    assert.deepEqual(ready.selection.release, { pipeline: 'Build QA' });

    const id = '11111111-1111-1111-1111-111111111111';
    const bindingKey = 'binding';
    await fs.mkdir(path.join(worktree, id));
    await fs.writeFile(path.join(worktree, id, 'run.json'), '{}');
    for (const release of [oldRelease, ready.selection.release]) {
        const run = { id, actor, binding_key: bindingKey, status: 'complete', selection: { ...ready.selection, release } };
        const prior = await previousTargetChoice({ root: worktree, load: async () => run }, id, { actorId: actor.id, bindingKey });
        assert.deepEqual(prior.release, ready.selection.release);
    }
});

test('受信任交付程序取得新管道名，已启动任务保留原交付参数', async t => {
    const { deliveryPhase } = await load('delivery.mjs');
    const cwd = await fixtureDirectory(t);
    await fs.writeFile(path.join(cwd, 'changed.txt'), 'changed');
    const git = new Map([['remote', remote], ['branch', 'work'], ['rev-parse', 'baseline'], ['status', ' M changed.txt\0']]);
    const binding = { repositories: [{ id: 'project', path: cwd, remote, branch: 'work',
        delivery: { validate: { argv: [process.execPath] } } }] };
    for (const release of [{ pipeline: 'Build QA' }, { pipeline: 'Build QA', destination: 'qa', verification: 'health' }]) {
        const payloads = [];
        const command = async ([tool, operation], options) => {
            if (tool === 'git') {
                assert.ok(git.has(operation));
                return { code: 0, stdout: git.get(operation) };
            }
            assert.equal(tool, process.execPath);
            payloads.push(JSON.parse(options.input));
            return { code: 0, stdout: '{}' };
        };
        const task = { key: 'issue', baseline: { head: 'baseline', status: '' } };
        const run = { id: 'run', selection: { release }, issues: { issue: task } };
        const result = await deliveryPhase({ run, task, binding, bindingDir: cwd, phase: 'validate',
            input: { reviewed: true, changed_paths: ['changed.txt'] },
            io: { command, save: async () => {}, artifact: async () => 'fixture' } });
        assert.equal(result.status, 'confirmed');
        assert.equal(payloads.length, 1);
        assert.deepEqual(payloads[0].release, release);
    }
});

test('未配置交付命令时按本轮分支提交推送，按管道回执记录发布和自动核验', async t => {
    const { deliveryPhase } = await load('delivery.mjs');
    const { execFile } = require('node:child_process');
    const run$ = (args, cwd) => new Promise((resolve, reject) => execFile('git', args, { cwd }, (error, stdout) =>
        error ? reject(error) : resolve(stdout.trim())));
    const base = await fixtureDirectory(t);
    const origin = path.join(base, 'origin.git');
    const cwd = path.join(base, 'work');
    await run$(['init', '--bare', '-b', 'work', origin], base);
    await run$(['init', '-b', 'work', cwd], base);
    for (const [key, value] of [['user.name', 'Fixture'], ['user.email', 'fixture@example.invalid'], ['commit.gpgsign', 'false']]) {
        await run$(['config', key, value], cwd);
    }
    await fs.writeFile(path.join(cwd, 'app.txt'), 'before\n');
    await run$(['add', 'app.txt'], cwd);
    await run$(['commit', '-m', 'baseline'], cwd);
    await run$(['remote', 'add', 'origin', origin], cwd);
    await run$(['push', 'origin', 'work'], cwd);
    const head = await run$(['rev-parse', 'HEAD'], cwd);
    await fs.writeFile(path.join(cwd, 'app.txt'), 'fixed\n');

    const binding = { repositories: [{ id: 'project', path: cwd, remote: origin, branch: 'work', delivery: {} }] };
    const task = { key: 'issue', baseline: { head, status: '' } };
    const run = { id: 'run', selection: { release: { pipeline: 'Build QA' } }, issues: { issue: task } };
    const io = { save: async () => {}, artifact: async () => 'artifact' };
    const phase = (name, input) => deliveryPhase({ run, task, binding, bindingDir: cwd, phase: name, input, io });

    await assert.rejects(phase('validate', { reviewed: true, changed_paths: ['app.txt'] }), { code: 'VALIDATION_EVIDENCE' });
    assert.equal((await phase('validate', { reviewed: true, changed_paths: ['app.txt'],
        checks: [{ command: 'npm test', result: 'passed' }] })).status, 'confirmed');
    await assert.rejects(phase('commit', {}), { code: 'COMMIT_MESSAGE_REQUIRED' });
    assert.equal((await phase('commit', { message: 'fix: issue' })).status, 'confirmed');
    const commit = await run$(['rev-parse', 'HEAD'], cwd);
    assert.equal(task.delivery.commit_oid, commit);
    assert.equal((await phase('push', {})).status, 'confirmed');
    assert.equal(await run$(['rev-parse', 'refs/heads/work'], origin), commit);

    await assert.rejects(phase('publish', { publication: { id: 'build-7', source_commit: head }, evidence: 'Jenkins #7' }),
        { code: 'PUBLICATION_EVIDENCE' });
    assert.equal(task.delivery.phases.publish.status, 'failed');
    assert.equal((await phase('publish', { publication: { id: 'build-7', source_commit: commit }, evidence: 'Jenkins Build QA #7 成功' })).status, 'confirmed');
    assert.equal((await phase('verify', { verified: true, publication: { id: 'build-7', source_commit: commit },
        evidence: '目标环境版本页显示 build-7 和本次提交' })).status, 'confirmed');
    assert.equal(task.delivery.active, false);
});
