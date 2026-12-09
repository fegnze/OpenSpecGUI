'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const exec = promisify(execFile);
const reader = pathToFileURL(path.resolve(__dirname, './fixtures/feishu-defect-agent/feishu-defect-agent-1.6.7/scripts/lib/claude-goal.mjs'));

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'aw-claude-goal-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const sessionId = randomUUID();
    const projectDir = path.join(directory, 'project');
    const launchDir = path.join(projectDir, 'inner');
    const profile = path.join(directory, 'profile');
    const folder = path.join(profile, 'projects', launchDir.replace(/[^a-zA-Z0-9]/g, '-'));
    await fs.mkdir(launchDir, { recursive: true });
    await fs.mkdir(folder, { recursive: true });
    const transcript = path.join(folder, sessionId + '.jsonl');
    const line = (goal, record = {}) => ({
        type: 'attachment', isSidechain: false, sessionId, uuid: randomUUID(), cwd: launchDir,
        attachment: { type: 'goal_status', ...goal }, ...record
    });
    const query = async (profileOverride = {}) => {
        const script = `import { readClaudeGoal } from ${JSON.stringify(reader.href)};
            try { console.log(JSON.stringify(await readClaudeGoal({worktree:process.cwd()}))); }
            catch (error) { console.log(JSON.stringify({code:error.code,message:error.message})); }`;
        const { stdout } = await exec(process.execPath, ['--input-type=module', '--eval', script], {
            cwd: projectDir,
            env: { ...process.env, CLAUDE_CONFIG_DIR: profile, CLAUDE_CODE_PROJECT_DIR_NAME: '',
                CLAUDE_CODE_SESSION_ID: sessionId, ...profileOverride }
        });
        return JSON.parse(stdout);
    };
    const append = (...records) => fs.appendFile(transcript, records.map(item => JSON.stringify(item) + '\n').join(''), { mode: 0o600 });
    return { projectDir, profile, sessionId, transcript, line, query, append };
}

test('Claude 读取当前会话实际建立的 Goal，忽略其他消息，并识别原生结束与重新建立', async t => {
    const { sessionId, line, query, append } = await fixture(t);
    const condition = '飞书缺陷目标';
    const native = line({ sentinel: true, met: false, condition });
    await append({ type: 'assistant', message: { text: 'Goal set' } });
    assert.equal(await query(), null);

    await append(native, { type: 'assistant', message: { text: '大量上下文'.repeat(35000) } },
        line({ met: false, condition, reason: 'still pending' }),
        line({ sentinel: true, met: false, condition: 'child goal' }, { isSidechain: true }));
    const active = { threadId: sessionId, nativeId: native.uuid, objective: condition, status: 'active' };
    assert.deepEqual(await query(), active);

    await append(line({ met: false, failed: true, condition }));
    assert.deepEqual(await query(), { ...active, status: 'complete' });
    const resumed = line({ sentinel: true, met: false, condition });
    await append(resumed);
    assert.deepEqual(await query(), { ...active, nativeId: resumed.uuid });
    await append(line({ sentinel: true, met: true, condition }));
    assert.deepEqual(await query(), { ...active, nativeId: resumed.uuid, status: 'complete' });

    const unrelated = line({ sentinel: true, met: false, condition: 'another goal' });
    await append(unrelated);
    assert.deepEqual(await query(), { ...active, nativeId: unrelated.uuid, objective: 'another goal' });
});

test('Claude 按官方配置定位会话，并拒绝跨会话、跨工作树或通过符号链接读取', async t => {
    const { profile, sessionId, transcript, line, query, append } = await fixture(t);
    const expected = { code: 'CLAUDE_GOAL_QUERY_FAILED', message: '无法核验当前 Claude Code 会话的原生 Goal。' };
    const condition = '飞书缺陷目标';
    const active = line({ sentinel: true, met: false, condition });
    await append(active);
    assert.deepEqual(await query({ CLAUDE_CODE_SESSION_ID: '' }), expected);
    assert.deepEqual(await query({ CLAUDE_CODE_SESSION_ID: randomUUID() }), expected);

    const customDir = path.join(profile, 'projects', 'custom-project');
    await fs.mkdir(customDir);
    const customTranscript = path.join(customDir, path.basename(transcript));
    await fs.symlink(transcript, customTranscript);
    assert.deepEqual(await query({ CLAUDE_CODE_PROJECT_DIR_NAME: 'custom-project' }), expected);
    await fs.unlink(customTranscript);
    await fs.copyFile(transcript, customTranscript);
    assert.deepEqual(await query({ CLAUDE_CODE_PROJECT_DIR_NAME: 'custom-project' }), {
        threadId: sessionId, nativeId: active.uuid, objective: condition, status: 'active'
    });

    await append(line({ sentinel: true, met: false, condition }, { cwd: profile }));
    assert.deepEqual(await query(), expected);
});
