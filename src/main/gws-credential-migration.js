'use strict';

/**
 * 把旧接入方式保存的 Google 授权转存为官方 gws CLI 的 authorized_user 凭据。
 * 仅在 gws 配置目录中还没有任何凭据时写入，避免覆盖成员自己的登录。
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { InstalledCredentialVault } = require('./installed-credential-vault.cjs');

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const CREDENTIAL_FILES = ['credentials.json', 'credentials.enc'];

async function hasGwsCredentials(configDir) {
    for (const name of CREDENTIAL_FILES) {
        try { await fs.access(path.join(configDir, name)); return true; } catch { /* 继续检查 */ }
    }
    return false;
}

/** 返回 'present'、'migrated' 或 'none'。 */
async function migrateGwsCredentials({ installDataPath, configDir = path.join(os.homedir(), '.config', 'gws'), createVault } = {}) {
    if (await hasGwsCredentials(configDir)) { return 'present'; }
    const vault = createVault ? createVault() : new InstalledCredentialVault(installDataPath, { standalone: true });
    let names;
    try { names = await fs.readdir(vault.root); } catch { return 'none'; }
    const candidates = [];
    for (const name of names.filter(item => /^document-[a-z0-9-]+\.enc\.json$/.test(item))) {
        try {
            const value = await vault.read(name.replace(/\.enc\.json$/, ''));
            if (value && value.provider === 'google-drive' && Array.isArray(value.grantedScopes) &&
                value.grantedScopes.includes(DRIVE_SCOPE) && value.clientId && value.clientSecret && value.refreshToken) {
                const stat = await fs.stat(path.join(vault.root, name)).catch(() => ({ mtimeMs: 0 }));
                candidates.push({ value, time: stat.mtimeMs });
            }
        } catch { /* 跳过无法解密的条目 */ }
    }
    if (!candidates.length) { return 'none'; }
    candidates.sort((a, b) => b.time - a.time);
    const { value } = candidates[0];
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(configDir, 'credentials.json'), JSON.stringify({ type: 'authorized_user', client_id: value.clientId,
        client_secret: value.clientSecret, refresh_token: value.refreshToken }), { mode: 0o600, flag: 'wx' });
    return 'migrated';
}

module.exports = { migrateGwsCredentials };
