'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const account = 'agent-workbench';
const service = 'dev.openspec.gui.team.cv-test1';
const bearerToken = /^[A-Za-z0-9._~+\/=-]{1,8192}$/;

function isCvBearerToken(value) {
    return typeof value === 'string' && bearerToken.test(value);
}

/** 读取团队部署为当前 macOS 用户配置的 CV 测试一服凭据。 */
async function readCvTeamToken({ runCommand = execute, platform = process.platform } = {}) {
    if (platform !== 'darwin') { return null; }
    let result;
    try {
        result = await runCommand('/usr/bin/security', ['find-generic-password', '-a', account, '-s', service, '-w'],
            { encoding: 'utf8', timeout: 10000, maxBuffer: 16384 });
    } catch (error) {
        // security(1) 将 errSecItemNotFound 报告为退出码 44。
        if (error.code === 44) { return null; }
        throw new Error('无法从系统钥匙串读取团队访问令牌');
    }
    const token = result.stdout.trim();
    if (!isCvBearerToken(token)) { throw new Error('系统钥匙串中的团队访问令牌格式无效'); }
    return token;
}

module.exports = { isCvBearerToken, readCvTeamToken };
