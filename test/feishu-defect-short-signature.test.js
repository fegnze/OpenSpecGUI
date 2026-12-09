'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const load = name => import(`./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.0/scripts/lib/${name}.mjs`);
const issue = { id: '7', project_key: 'project', work_item_type: 'issue', title: '重现示例', state: 'OPEN', priority: 'P1', owners: ['operator'] };
const issueKey = 'project/issue/7';
const actor = { id: 'operator' };
const complete = { complete: true };

test('飞书缺陷短签名与两种旧签名共存，归属和截断判断保持保守', async () => {
    const { encodeClaim, encodeSignature, parseSignature, latestSignature, owns, readableComments, evidenceFingerprint } = await load('core');
    const marker = (run_id, state, recorded_at) => ({ version: 1, issue_key: issueKey, actor: actor.id, run_id, state, recorded_at });
    const old = marker('old-run', 'processing', 10);
    const oldDone = marker('old-run', 'done', 20);
    const next = marker('next-run', 'processing', 30);
    const ended = marker('next-run', 'wait_qa', 40);
    const comment = (record, content) => ({ id: String(record.recorded_at), created_at: record.recorded_at, author_id: actor.id, content });
    const processing = comment(next, encodeClaim(next));
    const parked = comment(ended, `请补充环境。${encodeClaim(ended)}`);
    const legacy = [comment(old, encodeSignature(old)), comment(oldDone, `[Agent缺陷处理]${JSON.stringify(oldDone)}`)];
    assert.equal(latestSignature(legacy, issueKey, complete).signature.state, 'done');
    assert.equal(latestSignature([processing], `${issueKey}0`, complete).status, 'none');
    assert.equal(latestSignature([{ ...processing, author_id: 'other' }], issueKey, complete).status, 'none');
    assert.equal(latestSignature([{ ...processing, author_id: null }], issueKey, complete).status, 'unknown');
    assert.equal(latestSignature([{ ...processing, content: processing.content.slice(0, -1) }], issueKey, complete).reason, 'short_signature_unreadable');
    const active = latestSignature([...legacy, processing], issueKey, complete).signature;
    assert.equal(active.state, 'processing');
    assert.equal(owns(active, { id: next.run_id, actor }), false);
    const claims = new Map([[parseSignature(processing.content).token, next], [parseSignature(parked.content).token, ended]]);
    assert.equal(owns(latestSignature([...legacy, processing], issueKey, { ...complete, claims }), { id: next.run_id, actor }), true);
    assert.deepEqual(latestSignature([...legacy, processing, parked], issueKey, { ...complete, claims }).signature, ended);
    assert.deepEqual(readableComments([...legacy, processing, parked], issueKey), [{ ...parked, content: '请补充环境。' }]);
    assert.equal(evidenceFingerprint({ issue_key: issueKey, comments: [...legacy, processing, parked] }), evidenceFingerprint({}));
});

test('飞书缺陷写入短签名，可用本地检查点确认和恢复，缺少原回执时停放', async t => {
    const { Runtime } = await load('runtime');
    const { Store, readJson } = await load('io');
    const { createRun, ensureTask, parseSignature } = await load('core');
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-short-signature-')));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const makeStore = state => new Store({ bindingPath: path.join(home, 'binding.json'), stateDir: path.join(home, state) });
    const store = makeStore('original');
    const isolated = makeStore('other-host');
    const binding = { version: 1, host: 'project.feishu.cn', project_key: issue.project_key, work_item_type: issue.work_item_type,
        sources: [{ kind: 'issue', id: issue.id }], owners_semantics: 'current_state_operator',
        fields: Object.fromEntries(['title', 'state', 'priority', 'owners', 'description'].map(field => [field, field])) };
    const items = [];
    let now = 100;
    let readbackUnavailable = false;
    const client = {
        comments: async () => ({ complete: !readbackUnavailable, items: readbackUnavailable ? [] : items }),
        addComment: async (_project, _issue, content) => {
            assert.ok(Buffer.byteLength(content) < 200);
            items.push({ id: String(items.length + 1), author_id: actor.id, created_at: now++, content });
        },
        get: async () => ({ ...issue, description: '缺陷描述' }),
        scan: async () => ({ ...complete, issues: [{ ...issue, key: issueKey }] }),
    };
    const runtime = new Runtime({ binding, store, client, now: () => now });
    const run = createRun(binding, actor, { now });
    const task = ensureTask(run, issue);
    readbackUnavailable = true;
    await assert.rejects(runtime.comment(run, task, 'processing'), { code: 'EFFECT_UNKNOWN' });
    const recovered = await store.load(run.id);
    readbackUnavailable = false;
    await new Runtime({ binding, store, client }).reconcile(recovered);
    assert.equal(Object.values(recovered.effects)[0].status, 'confirmed');
    assert.equal(items.length, 1);

    const text = '请补充环境。';
    const saved = { evidence_fingerprint: 'previous', recovery_detail: '私有回执'.repeat(1000) };
    const written = await runtime.comment(recovered, task, 'wait_qa', { text, extra: { result: saved } });
    assert.equal(written.status, 'confirmed');
    assert.match(items[1].content, /\[Agent缺陷处理\]wait_qa\.[a-f0-9]{32}$/u);
    const token = parseSignature(items[1].content).token;
    assert.equal((await fs.stat(store.claimPath(token))).mode & 0o777, 0o600);
    const anotherRun = createRun(binding, actor, { now });
    const anotherTask = ensureTask(anotherRun, issue);
    const restored = await runtime.snapshot(anotherRun, anotherTask);
    assert.deepEqual(restored.comments.state.signature.result, saved);
    assert.deepEqual((await readJson(restored.artifact)).comments, [{ ...items[1], content: text }]);

    const otherHost = new Runtime({ binding, store: isolated, client, now: () => now });
    const remote = await otherHost.comments(anotherRun, anotherTask);
    assert.equal(remote.state.signature.claim_reference, token);
    await otherHost.refresh(anotherRun);
    assert.equal(anotherTask.status, 'wait_qa');
    assert.equal(anotherTask.reason, 'original_checkpoint_required');
    await assert.rejects(otherHost.begin(anotherRun, anotherTask), { code: 'CHECKPOINT_REQUIRED' });
    assert.equal(items.length, 2);
});

test('确认的接管可由另一个没有本地回执的宿主识别，旧运行无法继续写入', async t => {
    const { Runtime } = await load('runtime');
    const { Store } = await load('io');
    const { createRun, ensureTask } = await load('core');
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-short-handover-')));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const binding = { version: 1, host: 'project.feishu.cn', project_key: issue.project_key, work_item_type: issue.work_item_type,
        sources: [{ kind: 'issue', id: issue.id }], owners_semantics: 'current_state_operator',
        fields: Object.fromEntries(['title', 'state', 'priority', 'owners', 'description'].map(field => [field, field])) };
    const items = [];
    let now = 100;
    const client = {
        comments: async () => ({ ...complete, items }),
        addComment: async (_project, _issue, content) => {
            assert.ok(Buffer.byteLength(content) < 160);
            items.push({ id: String(items.length + 1), author_id: actor.id, created_at: now++, content });
        },
        get: async () => issue,
    };
    const makeRuntime = state => new Runtime({ binding, client, now: () => now,
        store: new Store({ bindingPath: path.join(home, 'binding.json'), stateDir: path.join(home, state) }) });
    const oldHost = makeRuntime('original');
    const successor = makeRuntime('successor');
    const peer = makeRuntime('peer');
    const oldRun = createRun(binding, actor, { now });
    const oldTask = ensureTask(oldRun, issue);
    const newRun = createRun(binding, actor, { now });
    const newTask = ensureTask(newRun, issue);
    await oldHost.comment(oldRun, oldTask, 'processing');
    const takeover = { actor, run_id: oldRun.id, confirmed: true, previous_stopped: true };
    await assert.rejects(successor.begin(newRun, newTask, { ...takeover, previous_stopped: false }), { code: 'OTHER_RUN_PROCESSING' });
    await assert.rejects(successor.begin(newRun, newTask, { ...takeover, run_id: newRun.id }), { code: 'TAKEOVER_CHANGED' });
    await assert.rejects(successor.begin(newRun, newTask, { ...takeover, actor: { id: 'other' } }), { code: 'TAKEOVER_CHANGED' });
    assert.equal(items.length, 1);
    assert.equal((await successor.begin(newRun, newTask, takeover)).status, 'processing');
    const peerRun = createRun(binding, actor, { now });
    const peerTask = ensureTask(peerRun, issue);
    const processing = (await peer.comments(peerRun, peerTask)).state;
    assert.equal(processing.status, 'known');
    assert.equal(processing.signature.state, 'processing');
    assert.match(items[1].content, /\[Agent缺陷处理\]takeover\.[a-f0-9]{20}\n\[Agent缺陷处理\]processing\.[a-f0-9]{32}$/u);
    await assert.rejects(oldHost.guard(oldRun, oldTask), { code: 'OTHER_RUN_PROCESSING' });
    await successor.comment(newRun, newTask, 'cancelled');
    const cancelled = (await peer.comments(peerRun, peerTask)).state;
    assert.equal(cancelled.status, 'known');
    assert.equal(cancelled.signature.state, 'cancelled');
    assert.equal(cancelled.signature.claim_owner, processing.signature.claim_owner);
});
