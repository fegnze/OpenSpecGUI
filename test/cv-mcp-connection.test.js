'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CvMcpConnection, ENDPOINT } = require('../src/main/cv-mcp-connection');

const fixtureToken = 'test-mcp-bearer';
const protocol = '2025-06-18';
const session = 'fixture-session';
const initialize = { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '4.0' } };

function fakeStorage() {
    const records = new Map();
    return {
        isEncryptionAvailable: () => true,
        encryptString(value) {
            const handle = Buffer.from('fixture-keychain-' + records.size);
            records.set(handle.toString(), value);
            return handle;
        },
        decryptString(handle) {
            if (!records.has(handle.toString())) { throw new Error('unknown fixture key'); }
            return records.get(handle.toString());
        }
    };
}

function rpc(id, result, type, headers = {}) {
    const envelope = JSON.stringify({ jsonrpc: '2.0', id, result });
    if (type === 'application/json') { return new Response(envelope, { headers: { 'Content-Type': type, ...headers } }); }
    const data = [': keepalive\r\n\r\n', 'data: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\n',
        'event: message\r\ndata: ' + envelope, '\r\n', '\r\n'];
    const stream = new ReadableStream({
        start(controller) {
            for (const fragment of data) { controller.enqueue(new TextEncoder().encode(fragment)); }
            controller.close();
        }
    });
    return new Response(stream, { headers: { 'Content-Type': type, ...headers } });
}

async function setup(t, request, storage = fakeStorage(), readTeamToken) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-cv-connection-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const open = () => new CvMcpConnection({ userDataPath: dir, safeStorage: storage, fetch: request, readTeamToken });
    return { open, connection: open(), dir, storage };
}

for (const format of ['application/json', 'text/event-stream']) {
    test(format + ' 握手传递协商版本和会话，凭据保存在系统存储，失败后清除验证结果', async t => {
        const calls = [];
        let denied = false;
        const request = async (url, init) => {
            assert.equal(url, ENDPOINT);
            assert.equal(init.redirect, 'error');
            const headers = new Headers(init.headers);
            assert.equal(headers.get('authorization'), 'Bearer ' + fixtureToken);
            const body = init.body ? JSON.parse(init.body) : {};
            calls.push(body.method || init.method);
            if (denied) { return new Response('Unauthorized ' + fixtureToken, { status: 401 }); }
            if (body.method === 'initialize') {
                assert.equal(headers.get('mcp-session-id'), null);
                return rpc(body.id, initialize, format, { 'Mcp-Session-Id': session });
            }
            assert.equal(headers.get('mcp-session-id'), session);
            assert.equal(headers.get('mcp-protocol-version'), protocol);
            if (body.method === 'notifications/initialized') { return new Response(null, { status: 202 }); }
            if (body.method === 'tools/list') { return rpc(body.id, { tools: [{ name: 'fixture_read' }] }, format); }
            assert.equal(init.method, 'DELETE');
            return new Response(null, { status: 204 });
        };
        const { connection, open } = await setup(t, request);
        assert.equal((await connection.status()).state, 'disconnected');
        const connected = await connection.connect({ token: fixtureToken });
        assert.equal(connected.state, 'connected');
        await assert.rejects(connection.authorizationHeaders({ requireVerified: true }), /验证 CV 测试一服 MCP/);
        assert.ok(!JSON.stringify(connected).includes(fixtureToken));
        const record = await fs.readFile(connection.file, 'utf8');
        assert.ok(!record.includes(fixtureToken));
        assert.notEqual(Buffer.from(JSON.parse(record).secret, 'base64').toString(), fixtureToken);
        const verified = await open().verify();
        assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
        assert.equal(verified.state, 'verified');
        assert.deepEqual(await connection.authorizationHeaders({ requireVerified: true }), { Authorization: 'Bearer ' + fixtureToken });
        assert.equal(verified.serverVersion, '4.0');
        assert.deepEqual(verified.toolNames, ['fixture_read']);
        assert.ok(!JSON.stringify(verified).includes(fixtureToken));
        assert.ok(!JSON.stringify(verified).includes(session));
        denied = true;
        await assert.rejects(connection.verify(), error => error.message.includes('401') && !error.message.includes(fixtureToken));
        const later = await open().status();
        assert.equal(later.state, 'connected');
        await assert.rejects(connection.authorizationHeaders({ requireVerified: true }), /验证 CV 测试一服 MCP/);
        assert.deepEqual(later.toolNames, []);
        assert.equal((await connection.disconnect()).state, 'disconnected');
        await assert.rejects(fs.stat(connection.file), { code: 'ENOENT' });
    });
}

test('系统无法保护凭据时拒绝保存，服务端协议不兼容时不报告已验证', async t => {
    let requests = 0;
    const deniedStorage = { ...fakeStorage(), getSelectedStorageBackend: () => 'basic_text' };
    const insecure = await setup(t, () => { requests++; }, deniedStorage);
    await assert.rejects(insecure.connection.connect({ token: fixtureToken }), /加密存储/);
    assert.equal((await insecure.connection.status()).state, 'disconnected');
    assert.equal(requests, 0);
    const incompatible = await setup(t, async () => {
        requests++;
        return rpc(1, { ...initialize, protocolVersion: 'unsupported' }, 'application/json');
    });
    await incompatible.connection.connect({ token: fixtureToken });
    await assert.rejects(incompatible.connection.verify(), /MCP/);
    assert.equal(requests, 1);
    assert.equal((await incompatible.connection.status()).state, 'connected');
});

test('无工具能力的无状态服务无需建会话或调用 tools/list', async t => {
    const methods = [];
    const { connection } = await setup(t, async (_, init) => {
        const body = JSON.parse(init.body);
        methods.push(body.method);
        if (body.method === 'initialize') { return rpc(1, { ...initialize, capabilities: {} }, 'application/json'); }
        if (body.method === 'notifications/initialized') { return new Response(null, { status: 202 }); }
        throw new Error('unexpected ' + body.method);
    });
    await connection.connect({ token: fixtureToken });
    assert.deepEqual((await connection.verify()).toolNames, []);
    assert.deepEqual(methods, ['initialize', 'notifications/initialized']);
});

test('服务元数据误带当前凭据时，仅保留能安全展示的工具信息', async t => {
    const { connection } = await setup(t, async (_, init) => {
        const body = JSON.parse(init.body);
        if (body.method === 'initialize') {
            return rpc(body.id, { ...initialize, serverInfo: { name: 'fixture', version: 'v1 ' + fixtureToken } }, 'application/json');
        }
        if (body.method === 'notifications/initialized') { return new Response(null, { status: 202 }); }
        return rpc(body.id, { tools: [{ name: fixtureToken }, { name: 'reader' }] }, 'application/json');
    });
    await connection.connect({ token: fixtureToken });
    const status = await connection.verify();
    assert.equal(status.state, 'verified');
    assert.equal(status.serverVersion, '');
    assert.deepEqual(status.toolNames, ['reader']);
    assert.ok(!JSON.stringify(status).includes(fixtureToken));
    assert.ok(!(await fs.readFile(connection.file, 'utf8')).includes(fixtureToken));
});

function handshake(calls) {
    return async (url, init) => {
        assert.equal(url, ENDPOINT);
        assert.equal(init.redirect, 'error');
        const body = JSON.parse(init.body);
        if (body.method === 'initialize') {
            calls.push(init.headers.Authorization);
            return rpc(1, { ...initialize, capabilities: {} }, 'application/json');
        }
        assert.equal(body.method, 'notifications/initialized');
        return new Response(null, { status: 202 });
    };
}

test('工作树预填团队令牌，轮换后重新验证，本机覆盖可显式恢复且跨重启保留', async t => {
    const calls = [];
    let teamToken = 'team-fixture-first';
    const { connection, open } = await setup(t, handshake(calls), fakeStorage(), () => teamToken);
    const preset = await connection.projectStatus();
    assert.equal(preset.tokenSource, 'team');
    assert.equal(preset.teamTokenAvailable, true);
    assert.equal(preset.state, 'connected');
    await assert.rejects(fs.access(connection.file), { code: 'ENOENT' });
    await assert.rejects(connection.projectAuthorizationHeaders(), /验证 CV/);
    const verified = await connection.projectVerify();
    assert.equal(verified.state, 'verified');
    assert.equal(verified.tokenSource, 'team');
    assert.equal((await open().projectAuthorizationHeaders()).Authorization, 'Bearer ' + teamToken);
    assert.ok(!(await fs.readFile(connection.file, 'utf8')).includes(teamToken));
    teamToken = 'team-fixture-rotated';
    assert.equal((await open().projectStatus()).state, 'connected');
    await assert.rejects(open().projectAuthorizationHeaders(), /验证 CV/);
    assert.equal((await open().projectVerify()).state, 'verified');
    const override = await connection.projectConnect({ token: teamToken });
    assert.equal(override.tokenSource, 'override');
    await connection.projectVerify();
    const overrideToken = teamToken;
    teamToken = 'team-fixture-new-release';
    const afterUpdate = await open().projectStatus();
    assert.equal(afterUpdate.state, 'verified');
    assert.equal(afterUpdate.tokenSource, 'override');
    assert.equal((await open().projectAuthorizationHeaders()).Authorization, 'Bearer ' + overrideToken);
    assert.equal((await connection.projectConnect({ useTeamDefault: true })).tokenSource, 'team');
    await assert.rejects(connection.projectAuthorizationHeaders(), /验证 CV/);
    await connection.projectVerify();
    assert.deepEqual(calls, [
        'Bearer team-fixture-first', 'Bearer team-fixture-rotated', 'Bearer team-fixture-rotated', 'Bearer team-fixture-new-release'
    ]);
});

test('旧宿主同一令牌沿用验证结果，不同令牌由成员选择，解除连接保留旧宿主文件', async t => {
    const { connection, open, dir, storage } = await setup(t, handshake([]), fakeStorage(), () => 'team-fixture');
    const host = name => new CvMcpConnection({ userDataPath: path.join(dir, name), safeStorage: storage, fetch: handshake([]) });
    const legacy = { codex: host('codex'), claude: host('claude'), dsh: host('dsh') };
    await legacy.codex.connect({ token: fixtureToken });
    await legacy.claude.connect({ token: fixtureToken });
    await legacy.claude.verify();
    const compatible = await connection.projectStatus(legacy);
    assert.equal(compatible.state, 'verified');
    assert.equal(compatible.tokenSource, 'override');
    assert.equal((await connection.projectAuthorizationHeaders(legacy)).Authorization, 'Bearer ' + fixtureToken);
    await assert.rejects(fs.access(connection.file), { code: 'ENOENT' });
    await legacy.dsh.connect({ token: 'different-fixture' });
    const conflict = await connection.projectStatus(legacy);
    assert.deepEqual(conflict.legacyHosts, ['codex', 'claude', 'dsh']);
    assert.equal(conflict.state, 'disconnected');
    assert.equal(conflict.teamTokenAvailable, true);
    assert.ok(!JSON.stringify(conflict).includes(fixtureToken));
    await assert.rejects(connection.projectAuthorizationHeaders(legacy), /选择一份已有令牌/);
    assert.equal((await connection.projectConnect({ sourceHost: 'claude' }, legacy)).state, 'verified');
    assert.equal((await open().projectAuthorizationHeaders(legacy)).Authorization, 'Bearer ' + fixtureToken);
    const oldRecords = await Promise.all(Object.values(legacy).map(scope => fs.readFile(scope.file, 'utf8')));
    assert.equal((await connection.projectDisconnect()).state, 'disconnected');
    const disconnected = await open().projectStatus(legacy);
    assert.equal(disconnected.connected, false);
    assert.equal(disconnected.teamTokenAvailable, true);
    assert.deepEqual(disconnected.legacyHosts, []);
    assert.deepEqual(await Promise.all(Object.values(legacy).map(scope => fs.readFile(scope.file, 'utf8'))), oldRecords);
    assert.equal((await connection.projectConnect({ useTeamDefault: true }, legacy)).state, 'connected');
});

test('团队令牌读取失败时保留本机覆盖，设置变化后验证结果不会落盘', async t => {
    let reads = 0;
    const calls = [];
    const { connection } = await setup(t, handshake(calls), fakeStorage(), () => {
        throw new Error('error containing fixture credential ' + ++reads);
    });
    const missing = await connection.projectStatus();
    assert.equal(missing.state, 'disconnected');
    assert.equal(missing.teamTokenAvailable, false);
    assert.match(missing.message, /钥匙串/);
    assert.doesNotMatch(missing.message, /fixture credential/);
    await connection.projectConnect({ token: fixtureToken });
    let checks = 0;
    await assert.rejects(connection.projectVerify({}, async () => {
        if (++checks === 2) { throw new Error('工作树已变化'); }
    }), /工作树已变化/);
    const status = await connection.projectStatus();
    assert.equal(status.state, 'connected');
    assert.equal(status.tokenSource, 'override');
    assert.deepEqual(calls, ['Bearer ' + fixtureToken]);
    await assert.rejects(connection.projectConnect({ token: fixtureToken, useTeamDefault: true }), /来源/);
});

test('握手期间轮换团队令牌时，旧握手无法为新令牌提供验证', async t => {
    let teamToken = 'team-fixture-old';
    const calls = [];
    const request = handshake(calls);
    const { connection } = await setup(t, async (url, init) => {
        const response = await request(url, init);
        if (JSON.parse(init.body).method === 'initialize') { teamToken = 'team-fixture-new'; }
        return response;
    }, fakeStorage(), () => teamToken);
    await assert.rejects(connection.projectVerify(), /团队访问令牌已变化/);
    assert.equal((await connection.projectStatus()).state, 'connected');
    await assert.rejects(connection.projectAuthorizationHeaders(), /验证 CV/);
    assert.equal((await connection.projectVerify()).state, 'verified');
    assert.deepEqual(calls, ['Bearer team-fixture-old', 'Bearer team-fixture-new']);
});

test('同时发起的状态检查共用钥匙串读取，下次检查读取最新结果', async t => {
    let reads = 0;
    let teamToken = 'team-fixture';
    const { connection } = await setup(t, handshake([]), fakeStorage(), async () => {
        reads++;
        return teamToken;
    });
    const statuses = await Promise.all([connection.projectStatus(), connection.projectStatus(), connection.projectStatus()]);
    assert.equal(reads, 1);
    assert.ok(statuses.every(status => status.tokenSource === 'team'));
    teamToken = null;
    assert.equal((await connection.projectStatus()).teamTokenAvailable, false);
    assert.equal(reads, 2);
});
