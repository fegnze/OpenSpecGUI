'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const exec = promisify(execFile);
const threadId = '01a217a9-899a-7090-8dd6-f8e2ebcdea05';
const goal = { threadId, status: 'active', objective: '处理本轮飞书缺陷', createdAt: 1795693316 };
const reader = pathToFileURL(path.resolve(__dirname, './fixtures/feishu-defect-agent/feishu-defect-agent-1.6.6/scripts/lib/codex-goal.mjs'));

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-codex-goal-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await fs.writeFile(path.join(directory, 'codex'), `#!/usr/bin/env node
        const { appendFileSync } = require('node:fs');
        const { createInterface } = require('node:readline');
        const { ok, deepStrictEqual } = require('node:assert/strict');
        deepStrictEqual(process.argv.slice(2), ['app-server', '--listen', 'stdio://']);
        const send = response => process.stdout.write(JSON.stringify(response) + '\\n');
        let step = 0;
        createInterface({ input: process.stdin }).on('line', line => {
            const request = JSON.parse(line);
            appendFileSync('calls.log', request.method + '\\n');
            if (step++ === 0) {
                deepStrictEqual(request.id, 1);
                deepStrictEqual(request.method, 'initialize');
                ok(request.params.capabilities.experimentalApi);
                send({ method: 'thread/goal/updated', params: { goal: 'ignored' } });
                return send({ id: 1, result: {} });
            }
            if (step === 2) return deepStrictEqual(request, { method: 'initialized' });
            deepStrictEqual(request, { id: 2, method: 'thread/goal/get', params: { threadId: process.env.CODEX_THREAD_ID } });
            const response = JSON.parse(process.env.WORKBENCH_GOAL_TEST_RESPONSE);
            if (response.largeOutput) return process.stdout.write('x'.repeat(270 * 1024));
            process.stdout.write('{"id":2,');
            setTimeout(() => process.stdout.write(JSON.stringify(response).slice(1) + '\\n'), 5);
        });
    `, { mode: 0o700 });
    return {
        async query(response, context = threadId) {
            const { stdout } = await exec(process.execPath, ['--input-type=module', '--eval', `
                import { readCodexGoal } from ${JSON.stringify(reader.href)};
                try { console.log(JSON.stringify(await readCodexGoal())); }
                catch (error) { console.log(JSON.stringify({ code: error.code, message: error.message })); }
            `], {
                cwd: directory, timeout: 7000,
                env: { ...process.env, PATH: [directory, path.dirname(process.execPath)].join(path.delimiter),
                    CODEX_THREAD_ID: context, WORKBENCH_GOAL_TEST_RESPONSE: JSON.stringify(response) }
            });
            return JSON.parse(stdout);
        },
        calls: async () => (await fs.readFile(path.join(directory, 'calls.log'), 'utf8')).trim().split('\n')
    };
}

test('飞书缺陷通过 Codex App Server 只读当前会话的 Goal', async t => {
    const { query, calls } = await fixture(t);
    const actual = await query({ result: { goal: { ...goal, updatedAt: goal.createdAt + 1, tokensUsed: 6 } } });
    assert.deepEqual(actual, goal);
    assert.deepEqual(await calls(), ['initialize', 'initialized', 'thread/goal/get']);
    assert.equal(await query({ result: { goal: null } }), null);
});

test('飞书缺陷拒绝不匹配的 Goal，并以固定错误报告查询故障', async t => {
    const { query, calls } = await fixture(t);
    const expected = { code: 'CODEX_GOAL_QUERY_FAILED', message: '无法核验当前 Codex 会话的 Goal。' };
    for (const response of [
        { result: { goal: { ...goal, threadId: 'different-thread' } } },
        { result: { goal: { ...goal, createdAt: '1795693316' } } },
        { result: {} },
        { error: { code: -32601, message: 'synthetic private host details' } },
        { largeOutput: true }
    ]) {
        assert.deepEqual(await query(response), expected);
    }
    const before = await calls();
    assert.deepEqual(await query({ result: { goal } }, ''), expected);
    assert.deepEqual(await calls(), before);
});
