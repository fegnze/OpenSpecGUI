'use strict';

/**
 * 打包时读取构建机上的团队凭据，写入应用包（不进仓库）。缺少的凭据跳过并给出提示，提示词会退回向成员索取。
 * - CV / DoubleHit 各服 MCP 令牌：发行机上的令牌文件 src/capabilities/team-credentials/<能力 id>.json（目录不入库，仓库公开）；
 *   构建机钥匙串条目 agent-workbench / dev.openspec.gui.team.<能力 id> 存在时覆盖之
 * - Google OAuth 客户端：OPENSPEC_GUI_GOOGLE_CLIENT 指定的文件，默认 ~/.config/agent-workbench/google-oauth-client.json
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const directory = path.join('src', 'capabilities', 'team-credentials');
const GOOGLE_CLIENT_ID = '187762496343-0l1h0u28i593h5vor0379t9a2mei32e2.apps.googleusercontent.com';
const MCP_IDS = ['cv-test1', 'cv-test2', 'cv-test3', 'cv-test4', 'cv-simulator', 'dh-test'];
const bearer = /^[A-Za-z0-9._~+\/=-]{16,8192}$/;

async function readCvToken({ run = exec, id = 'cv-test1' } = {}) {
    try {
        const { stdout } = await run('/usr/bin/security', ['find-generic-password', '-a', 'agent-workbench', '-s', 'dev.openspec.gui.team.' + id, '-w'],
            { encoding: 'utf8', timeout: 10000, maxBuffer: 16384 });
        const token = stdout.trim();
        return bearer.test(token) ? token : null;
    } catch { return null; }
}

async function readGoogleClient({ file = process.env.OPENSPEC_GUI_GOOGLE_CLIENT || path.join(os.homedir(), '.config', 'agent-workbench', 'google-oauth-client.json') } = {}) {
    try {
        const data = JSON.parse(await fs.readFile(file, 'utf8'));
        const client = data.installed || data.web;
        if (!client || client.client_id !== GOOGLE_CLIENT_ID || typeof client.client_secret !== 'string' || !client.client_secret) { return null; }
        // gws 要求 project_id 等字段齐全，原样保留 Google Cloud Console 下载的客户端信息。
        if (typeof client.project_id !== 'string' || !client.project_id) { return null; }
        return { installed: { ...client, auth_uri: client.auth_uri || 'https://accounts.google.com/o/oauth2/auth',
            token_uri: client.token_uri || 'https://oauth2.googleapis.com/token',
            redirect_uris: client.redirect_uris || ['http://localhost'] } };
    } catch { return null; }
}

async function fetchCredentials(options = {}) {
    const mcpTokens = {};
    for (const id of MCP_IDS) { const token = await readCvToken({ ...options, id }); if (token) { mcpTokens[id] = token; } }
    const credentials = { cvToken: mcpTokens['cv-test1'] || null, mcpTokens, googleClient: await readGoogleClient(options) };
    const tracked = id => require('node:fs').existsSync(path.join(__dirname, '..', directory, id + '.json'));
    const missing = [...MCP_IDS.filter(id => !mcpTokens[id] && !tracked(id)).map(id => id + ' 令牌'), !credentials.googleClient && 'Google OAuth 客户端'].filter(Boolean);
    if (missing.length) { console.warn('[team-credentials] 未打包：' + missing.join('、') + '。对应能力的提示词会向成员索取。'); }
    return credentials;
}

async function writeCredentials(buildPath, credentials) {
    const target = path.join(buildPath, directory);
    await fs.mkdir(target, { recursive: true });
    const tokens = { ...(credentials.cvToken ? { 'cv-test1': credentials.cvToken } : {}), ...(credentials.mcpTokens || {}) };
    for (const [id, token] of Object.entries(tokens)) {
        if (!MCP_IDS.includes(id)) { throw new Error('未知的 MCP 能力：' + id); }
        await fs.writeFile(path.join(target, id + '.json'), JSON.stringify({ token }) + '\n', { mode: 0o600 });
    }
    if (credentials.googleClient) {
        await fs.writeFile(path.join(target, 'google-oauth-client.json'), JSON.stringify(credentials.googleClient) + '\n', { mode: 0o600 });
    }
}

module.exports = { MCP_IDS, fetchCredentials, writeCredentials, readGoogleClient, GOOGLE_CLIENT_ID, directory };