'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const syntheticValue = 'SYNTHETIC_PRIVATE_VALUE';
const envelope = (code, retryable = false) => JSON.stringify({
    data: null,
    error: { code, retryable, message: 'invalid parameter ' + syntheticValue, params: { value: syntheticValue } }
});

test('飞书缺陷 1.6.5 识别 Meegle CLI 本地参数错误，只返回固定诊断字段', async () => {
    const { MeegleClient } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.5/scripts/lib/meegle.mjs');
    for (const [stdout, stderr, reason] of [
        ['', envelope('CLIENT_MISSING_REQUIRED'), 'CLIENT_MISSING_REQUIRED'],
        ['', envelope('CLIENT_INVALID_PARAM'), 'CLIENT_INVALID_PARAM'],
        ['', 'unknown flag: --' + syntheticValue + '\n', 'UNKNOWN_FLAG'],
        [envelope('CLIENT_INVALID_PARAM'), '', 'CLIENT_INVALID_PARAM']
    ]) {
        const runCommand = async () => ({ stdout, stderr, code: 1 });
        const client = new MeegleClient({ runCommand });
        await assert.rejects(client.fields(syntheticValue, 'defect'), error => {
            assert.equal(error.code, 'MEEGLE_CLI_ARGUMENTS_REJECTED');
            assert.deepEqual(error.details, { operation: 'workitem meta-fields', reason });
            assert.doesNotMatch(error.message, new RegExp(syntheticValue));
            return true;
        });
    }
    const unknownCommand = new MeegleClient({ runCommand: async () => ({
        stdout: '', stderr: 'unknown flag: --' + syntheticValue, code: 1
    }) });
    await assert.rejects(unknownCommand.call([syntheticValue]), {
        code: 'MEEGLE_CLI_ARGUMENTS_REJECTED', details: { operation: 'meegle', reason: 'UNKNOWN_FLAG' }
    });
});

test('飞书缺陷 Meegle CLI 保留正常数据、授权回执及其他失败的诊断', async () => {
    const { MeegleClient } = await import('./fixtures/feishu-defect-agent/feishu-defect-agent-1.6.5/scripts/lib/meegle.mjs');
    const clientFor = (result) => new MeegleClient({ runCommand: async () => result });
    const validationError = envelope('CLIENT_MISSING_REQUIRED');
    const success = clientFor({ stdout: JSON.stringify({ data: { user_key: 'test-id' }, error: null }), stderr: validationError, code: 0 });
    assert.equal((await success.identity()).id, 'test-id');
    const auth = clientFor({ stdout: JSON.stringify({ data: { authenticated: false }, error: null }), stderr: validationError, code: 1 });
    await assert.rejects(auth.doctor(), { code: 'AUTHENTICATION_REQUIRED' });
    const remote = clientFor({ stdout: envelope('401'), stderr: validationError, code: 1 });
    await assert.rejects(remote.identity(), { code: '401' });
    for (const result of [
        { stdout: '', stderr: envelope('CLIENT_INVALID_PARAM', true), code: 1 },
        { stdout: '', stderr: envelope('REMOTE_FORBIDDEN'), code: 1 },
        { stdout: '', stderr: 'remote error: unknown flag: --format', code: 1 },
        { stdout: '', stderr: validationError, code: 1, signal: 'SIGTERM' }
    ]) {
        await assert.rejects(clientFor(result).identity(), { code: 'CLI_ERROR' });
    }
});
