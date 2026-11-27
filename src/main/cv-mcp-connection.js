'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readJson, writeJson } = require('./local-config');
const { isCvBearerToken } = require('./cv-team-token');

const { name, version } = require('../../package.json');
const ENDPOINT = require('../capabilities/mcp/cv-test1.json').url;
const PROTOCOLS = ['2025-11-25','2025-06-18','2025-03-26'];
const MAX_RESPONSE = 2 * 1024 * 1024;
const hosts = ['codex', 'claude', 'dsh'];

function responseValue(message, id) {
    if (!message || message.jsonrpc !== '2.0' || message.id !== id || message.error || !message.result || typeof message.result !== 'object') {
        throw new Error('服务未返回有效的 MCP 响应');
    }
    return message.result;
}

async function rpcResult(response, id) {
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!['application/json','text/event-stream'].includes(type) || !response.body) { throw new Error('服务响应格式不兼容'); }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', bytes = 0;
    function eventResult(event) {
        const payload = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!payload) { return; }
        const message = JSON.parse(payload);
        if (message.id === id) { return responseValue(message, id); }
    }
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) { break; }
            bytes += chunk.value.length;
            if (bytes > MAX_RESPONSE) { throw new Error('MCP 响应超出大小限制'); }
            buffer += decoder.decode(chunk.value, { stream: true });
            if (type === 'text/event-stream') {
                const events = buffer.split(/\r?\n\r?\n/);
                buffer = events.pop();
                for (const event of events) { const result = eventResult(event); if (result) { return result; } }
            }
        }
        buffer += decoder.decode();
        if (type === 'application/json') { return responseValue(JSON.parse(buffer), id); }
        const result = eventResult(buffer);
        if (result) { return result; }
        throw new Error('MCP 未返回匹配请求的结果');
    } finally { await reader.cancel().catch(() => {}); }
}

function safeMetadata(value, maximum, token) {
    return typeof value === 'string' && !value.includes(token) && !/[\x00-\x1f]/.test(value) ? value.slice(0, maximum) : '';
}

async function probe(token, request) {
    const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const signal = AbortSignal.timeout(15000);
    async function post(body) {
        const response = await request(ENDPOINT, { method:'POST', headers: { ...headers }, redirect:'error', signal, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error('MCP 连接失败（HTTP ' + response.status + '）');
        }
        return response;
    }
    const response = await post({ id: 1, method:'initialize', params: { protocolVersion:PROTOCOLS[0], capabilities:{}, clientInfo: { name, version } } });
    const result = await rpcResult(response, 1);
    if (!PROTOCOLS.includes(result.protocolVersion) || !result.serverInfo || typeof result.serverInfo.name !== 'string' || !result.capabilities) {
        throw new Error('MCP 服务初始化信息不兼容');
    }
    const session = response.headers.get('mcp-session-id');
    if (session) { headers['Mcp-Session-Id'] = session; }
    headers['MCP-Protocol-Version'] = result.protocolVersion;
    try {
        const initialized = await post({method:'notifications/initialized'});
        await initialized.body?.cancel();
        let toolNames = [];
        if (result.capabilities.tools) {
            const listing = await rpcResult(await post({ id:2, method:'tools/list', params:{} }), 2);
            if (!Array.isArray(listing.tools)) { throw new Error('MCP 工具列表无效'); }
            toolNames = listing.tools.slice(0,128).map(tool => safeMetadata(tool.name, 128, token)).filter(Boolean);
        }
        return { serverVersion: safeMetadata(result.serverInfo.version, 100, token), toolNames };
    } finally {
        if (session) {
            try {
                const closed = await request(ENDPOINT, { method:'DELETE', headers, redirect:'error', signal:AbortSignal.timeout(2000) });
                await closed.body?.cancel();
            } catch { /* 服务可以自行释放会话。 */ }
        }
    }
}

async function verifyConnection(token, request) {
    try { return await probe(token, request); }
    catch (error) {
        const status = /HTTP (\d{3})/.exec(error?.message);
        throw new Error(status ? 'MCP 连接验证失败（HTTP ' + status[1] + '）' : 'MCP 验证未完成，请检查网络、凭据和服务的协议支持');
    }
}

function presentStatus(state, record, message) {
    return { provider: 'cv-test1', endpoint: ENDPOINT, state, connected: state !== 'disconnected',
        verifiedAt: record?.verifiedAt || null, serverVersion: record?.serverVersion || '', toolNames: record?.toolNames || [],
        message: message || ({ disconnected: '待填写个人 Bearer Token', connected: '凭据已保存，待验证连接', verified: '已完成 MCP 握手' })[state] };
}

class CvMcpConnection {
    constructor({ userDataPath, safeStorage, fetch: request = fetch, readTeamToken }) {
        this.file = path.join(userDataPath, 'connections', 'cv-test1.json');
        this.storage = safeStorage;
        this.request = request;
        this.readTeamToken = readTeamToken;
        this.teamTokenRead = null;
        this.pending = Promise.resolve();
    }
    run(task) {
        const job = this.pending.then(task);
        this.pending = job.catch(() => {});
        return job;
    }
    async status() {
        const record = await readJson(this.file, null);
        let state = 'disconnected';
        if (record?.secret) { state = record.verifiedAt ? 'verified' : 'connected'; }
        return presentStatus(state, record);
    }
    connect(settings) {
        return this.run(async () => {
            const secret = this.encryptToken(typeof settings?.token === 'string' ? settings.token.trim() : null);
            await writeJson(this.file, { secret });
            return this.status();
        });
    }
    reuseFrom(other) {
        return this.run(async () => {
            const prior = await readJson(other.file, null);
            if (!prior?.secret) { throw new Error('没有可复用的个人凭据'); }
            await writeJson(this.file, { secret: prior.secret });
            return this.status();
        });
    }
    encryptToken(token) {
        if (!isCvBearerToken(token)) { throw new Error('请填写有效的个人 Bearer Token'); }
        if (!this.storage.isEncryptionAvailable() || this.storage.getSelectedStorageBackend?.() === 'basic_text') {
            throw new Error('系统凭据加密存储不可用');
        }
        return this.storage.encryptString(token).toString('base64');
    }
    readToken(record) {
        if (!record?.secret) { throw new Error('请先填写个人 Bearer Token'); }
        try {
            const token = this.storage.decryptString(Buffer.from(record.secret, 'base64'));
            if (!isCvBearerToken(token)) { throw new Error(); }
            return token;
        } catch { throw new Error('系统无法解密此凭据，请重新设置'); }
    }
    async authorizationHeaders({ requireVerified = false } = {}) {
        const record = await readJson(this.file, null);
        const token = this.readToken(record);
        if (requireVerified && !record.verifiedAt) { throw new Error('请先在工作台验证 CV 测试一服 MCP 连接'); }
        return { Authorization: 'Bearer ' + token };
    }
    verify() {
        return this.run(async () => {
            const record = await readJson(this.file, null);
            if (!record?.secret) { throw new Error('请先填写个人 Bearer Token'); }
            await writeJson(this.file, { secret:record.secret });
            const token = this.readToken(record);
            const observed = await verifyConnection(token, this.request);
            await writeJson(this.file, { secret:record.secret, ...observed, verifiedAt:new Date().toISOString() });
            return this.status();
        });
    }
    disconnect() {
        return this.run(async () => { await fs.rm(this.file, { force:true }); return this.status(); });
    }

    getTeamToken() {
        if (!this.teamTokenRead) {
            this.teamTokenRead = Promise.resolve()
                .then(() => this.readTeamToken?.())
                .then(token => {
                    if (token != null && !isCvBearerToken(token)) { throw new Error(); }
                    return { token };
                })
                .catch(() => ({ problem: '无法从系统钥匙串读取团队访问令牌' }))
                .finally(() => { this.teamTokenRead = null; });
        }
        return this.teamTokenRead;
    }

    async legacyTokens(connections) {
        const candidates = await Promise.all(hosts.map(async host => {
            const connection = connections?.[host];
            if (!connection) { return null; }
            try {
                const record = await readJson(connection.file, null);
                if (!record?.secret) { return null; }
                return { host, record, token: connection.readToken(record) };
            } catch { return { host }; }
        }));
        return candidates.filter(Boolean);
    }

    async projectSelection(connections, team) {
        let record;
        try { record = await readJson(this.file, null); }
        catch { return { problem: '无法读取工作树的 MCP 凭据，请重新设置' }; }
        if (record?.source === 'none') { return {}; }
        if (record?.source === 'override' || (record?.secret && record.source !== 'team')) {
            try { return { source: 'override', record, token: this.readToken(record) }; }
            catch { return { source: 'override', problem: '系统无法解密此凭据，请重新设置' }; }
        }
        if (!record) {
            const candidates = await this.legacyTokens(connections);
            const first = candidates[0];
            if (first && (!first.token || candidates.some(candidate => candidate.token !== first.token))) {
                return { legacyHosts: candidates.map(candidate => candidate.host), problem: '请选择一份已有令牌，或设置当前工作树的访问令牌' };
            }
            if (first) {
                const usable = candidates.find(candidate => candidate.record.verifiedAt) || first;
                return { source: 'override', record: usable.record, token: usable.token };
            }
        }
        const currentTeam = team ?? await this.getTeamToken();
        if (!currentTeam.token) {
            return { source: record?.source === 'team' ? 'team' : undefined, problem: currentTeam.problem ||
                (record?.source === 'team' ? '本机尚无可用的团队访问令牌' : undefined) };
        }
        let verified;
        if (record?.verifiedAt) {
            try { if (this.readToken(record) === currentTeam.token) { verified = record; } }
            catch { /* 必须重新验证当前团队令牌。 */ }
        }
        return { source: 'team', record: verified, token: currentTeam.token };
    }

    async projectStatus(connections) {
        const team = await this.getTeamToken();
        const selected = await this.projectSelection(connections, team);
        const verified = Boolean(selected.record?.verifiedAt);
        const state = selected.token ? (verified ? 'verified' : 'connected') : 'disconnected';
        const message = selected.problem || (selected.source === 'team' && state === 'connected' ? '团队访问令牌待验证' : undefined);
        const status = presentStatus(state, selected.record, message);
        return { ...status, tokenSource: selected.source,
            teamTokenAvailable: Boolean(team.token), legacyHosts: selected.legacyHosts || [] };
    }

    projectConnect(settings, connections, check) {
        return this.run(async () => {
            const fields = Object.keys(settings || {});
            if (fields.length !== 1) { throw new Error('请选择一个 MCP 访问令牌来源'); }
            let record;
            if (settings.useTeamDefault === true) {
                const team = await this.getTeamToken();
                if (!team.token) { throw new Error(team.problem || '本机尚无可用的团队访问令牌'); }
                record = { source: 'team' };
            } else if (hosts.includes(settings.sourceHost)) {
                const candidate = (await this.legacyTokens(connections)).find(item => item.host === settings.sourceHost);
                if (!candidate?.token) { throw new Error('此宿主没有可沿用的访问令牌'); }
                const { secret, verifiedAt, serverVersion, toolNames } = candidate.record;
                record = { source: 'override', secret, verifiedAt, serverVersion, toolNames };
            } else {
                const token = typeof settings.token === 'string' ? settings.token.trim() : null;
                record = { source: 'override', secret: this.encryptToken(token) };
            }
            await check?.();
            await writeJson(this.file, record);
            return this.projectStatus(connections);
        });
    }

    projectVerify(connections, check) {
        return this.run(async () => {
            const selected = await this.projectSelection(connections);
            if (!selected.token) { throw new Error(selected.problem || '请先配置 MCP 访问令牌'); }
            const { source, token } = selected;
            const record = { source, secret: selected.record?.secret || this.encryptToken(token) };
            await check?.();
            await writeJson(this.file, source === 'team' ? { source } : record);
            const observed = await verifyConnection(token, this.request);
            if (source === 'team' && (await this.getTeamToken()).token !== token) {
                throw new Error('团队访问令牌已变化，请重新验证连接');
            }
            await check?.();
            await writeJson(this.file, { ...record, ...observed, verifiedAt: new Date().toISOString() });
            return this.projectStatus(connections);
        });
    }

    projectDisconnect(check) {
        return this.run(async () => {
            await check?.();
            await writeJson(this.file, { source: 'none' });
            return this.projectStatus();
        });
    }

    async projectAuthorizationHeaders(connections) {
        const selected = await this.projectSelection(connections);
        if (!selected.token || !selected.record?.verifiedAt) {
            throw new Error(selected.problem || '请先在工作台验证 CV 测试一服 MCP 连接');
        }
        return { Authorization: 'Bearer ' + selected.token };
    }
}

module.exports = { CvMcpConnection, probe, ENDPOINT };
