'use strict';

/**
 * 迁移到提示词模式前，把旧接入方式保存的 CV 测试一服令牌转存到团队钥匙串条目，
 * 使 Agent 按新提示词接入时可直接复用，无需成员重新提供，令牌也不经过提示词。
 */

const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { InstalledCredentialVault } = require('./installed-credential-vault.cjs');
const { isCvBearerToken, readCvTeamToken } = require('./cv-team-token');

const ACCOUNT = 'agent-workbench';
const SERVICE = 'dev.openspec.gui.team.cv-test1';

function saveTeamToken(token, { spawnCommand = spawn } = {}) {
    return new Promise((resolve, reject) => {
        // security -i 从标准输入接收指令，令牌不进入进程参数。
        const child = spawnCommand('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
        const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
        child.stdin.on('error', () => {});
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('close', code => {
            clearTimeout(timeout);
            if (code === 0) { resolve(); } else { reject(new Error('无法把 CV 令牌保存到系统钥匙串')); }
        });
        child.stdin.end('add-generic-password -U -a ' + ACCOUNT + ' -s ' + SERVICE + ' -w ' + token + '\n');
    });
}

/** 返回 'present'（钥匙串已有）、'migrated'（已从旧凭据库转存）或 'none'（没有可用的旧令牌）。 */
async function migrateCvTeamToken({ installDataPath, readTeamToken = readCvTeamToken, createVault, save = saveTeamToken } = {}) {
    if (await readTeamToken()) { return 'present'; }
    const vault = createVault ? createVault() : new InstalledCredentialVault(installDataPath, { standalone: true });
    let names;
    try { names = await fs.readdir(vault.root); } catch { return 'none'; }
    for (const name of names.filter(item => /^cv-[a-z0-9-]+\.enc\.json$/.test(item)).sort()) {
        try {
            const value = await vault.read(name.replace(/\.enc\.json$/, ''));
            const match = /^Bearer (\S+)$/.exec(value && value.authorization || '');
            if (match && isCvBearerToken(match[1])) {
                await save(match[1]);
                return 'migrated';
            }
        } catch { /* 跳过无法解密的条目 */ }
    }
    return 'none';
}

module.exports = { migrateCvTeamToken, ACCOUNT, SERVICE };
