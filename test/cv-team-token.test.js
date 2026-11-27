'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readCvTeamToken } = require('../src/main/cv-team-token');

test('使用固定钥匙串条目读取团队访问令牌', async () => {
    const token = await readCvTeamToken({
        platform: 'darwin',
        async runCommand(command, argumentsList, options) {
            assert.equal(command, '/usr/bin/security');
            assert.deepEqual(argumentsList, ['find-generic-password', '-a', 'agent-workbench', '-s', 'dev.openspec.gui.team.cv-test1', '-w']);
            assert.equal(options.encoding, 'utf8');
            return { stdout: 'fixture-team-token\n' };
        }
    });
    assert.equal(token, 'fixture-team-token');
});

test('钥匙串缺项与非 macOS 平台视为没有预设', async () => {
    assert.equal(await readCvTeamToken({
        platform: 'darwin',
        async runCommand() { throw Object.assign(new Error(), { code: 44 }); }
    }), null);
    assert.equal(await readCvTeamToken({
        platform: 'linux',
        async runCommand() { assert.fail('非 macOS 不应调用 security'); }
    }), null);
});

test('读取失败和无效凭据仅报告脱敏错误', async () => {
    const unsafe = 'fixture sensitive value';
    await assert.rejects(readCvTeamToken({
        platform: 'darwin',
        async runCommand() { throw Object.assign(new Error(unsafe), { code: 51, stdout: unsafe }); }
    }), { message: '无法从系统钥匙串读取团队访问令牌' });
    await assert.rejects(readCvTeamToken({
        platform: 'darwin',
        async runCommand() { return { stdout: unsafe }; }
    }), { message: '系统钥匙串中的团队访问令牌格式无效' });
});
