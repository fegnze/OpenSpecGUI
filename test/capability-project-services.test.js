'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CapabilityProjectServices } = require('../src/main/capability-project-services');
const { GOOGLE_DRIVE_SCOPE, missingToolScopes } = require('../src/main/document-connections');
const { FeishuDefectBinding, PROJECT_SKILL_VERSION } = require('../src/main/feishu-defect-binding');
const { documentCredentialReference } = require('../src/main/scoped-document-connections');

async function fixture(t, extra = {}) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-scopes-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const active = { project: { id: 'a', rootPath: path.join(dir, 'a') } };
    await fs.mkdir(active.project.rootPath);
    const a = { projectId: 'a', host: 'codex', root: active.project.rootPath };
    const b = { projectId: 'b', host: 'codex', root: path.join(dir, 'b') };
    await fs.mkdir(b.root);
    const options = { userDataPath: path.join(dir, 'data'), getActive: () => active.project,
        safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString() },
        ...extra };
    return { a, b, options, scopes: new CapabilityProjectServices(options) };
}

test('当前工作树和宿主主动复用 CV 凭据，其余范围仍需各自选择', async t => {
    const { a, b, scopes } = await fixture(t);
    const call = (ctx, op, settings) => scopes.connection(ctx, 'cv-test1', op, settings);
    const dsh = { ...a, host: 'dsh' };
    await call(dsh, 'connect', { token: 'test1' });
    for (const ctx of [a, { ...a, host: 'claude' }, b]) {
        const status = await call(ctx, 'status');
        assert.equal(status.connected, false);
        assert.equal(status.canReuse, true);
    }
    await call(b, 'reuse', {});
    await call(b, 'disconnect');
    assert.equal((await call(dsh, 'status')).connected, true);
    assert.equal((await call(b, 'status')).canReuse, true);
});

test('CV MCP 工作树令牌供三个宿主接入，旧宿主令牌与其他工作树保持隔离', async t => {
    const { a, b, scopes } = await fixture(t, { readTeamToken: async () => null });
    const hosts = ['codex', 'claude', 'dsh'];
    const call = (operation, settings) => scopes.projectCvConnection(a, operation, settings);
    const legacy = scopes.get({ ...a, host: 'dsh' }).cvConnection;
    await legacy.connect({ token: 'legacy-project-token' });
    assert.equal((await call('status')).tokenSource, 'override');
    await assert.rejects(scopes.projectCvAuthorization(a), /验证/);
    const shared = scopes.get({ ...a, host: 'shared' }).cvConnection;
    shared.request = async (_url, request) => {
        assert.equal(request.headers.Authorization, 'Bearer legacy-project-token');
        const body = JSON.parse(request.body);
        return body.method === 'initialize'
            ? Response.json({ jsonrpc: '2.0', id: body.id, result: {
                protocolVersion: '2025-11-25', serverInfo: { name: 'fixture' }, capabilities: {}
            } })
            : new Response(null, { status: 202 });
    };
    assert.equal((await call('verify')).state, 'verified');
    for (const host of hosts) {
        assert.deepEqual(await scopes.projectCvAuthorization({ ...a, host }), { Authorization: 'Bearer legacy-project-token' });
    }
    assert.equal((await scopes.projectCvConnection(b, 'status')).connected, false);
    assert.equal((await call('disconnect')).connected, false);
    assert.deepEqual(await legacy.authorizationHeaders(), { Authorization: 'Bearer legacy-project-token' });
});

test('文档应用逐项沿用团队版本或本机覆盖，已有 OAuth 凭据独立保留', async t => {
    const provider = 'google-drive';
    const authorizations = [];
    const { a, b, options, scopes } = await fixture(t, {
        documentDefaults: { feishu: { clientId: 'team-feishu' }, [provider]: { clientId: 'team-drive-v1' } },
        openExternal: async input => {
            const consent = new URL(input);
            const redirect = new URL(consent.searchParams.get('redirect_uri'));
            redirect.searchParams.set('state', consent.searchParams.get('state'));
            redirect.searchParams.set('code', 'test-code');
            const result = await fetch(redirect);
            assert.equal(result.status, 200, await result.text());
        },
        fetch: async (_url, { body }) => {
            const form = new URLSearchParams(body);
            authorizations.push([form.get('client_id'), form.get('client_secret')]);
            return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh',
                expires_in: 3600, token_type: 'Bearer', scope: GOOGLE_DRIVE_SCOPE });
        }
    });
    const status = (service, ctx) => service.projectDocumentConnection(ctx, provider, 'status');
    const record = { version: 1, provider, clientId: 'team-drive-v1', clientSecret: 'old-secret',
        authorizationId: 'fixture-auth', accessToken: 'fixture-old-access', refreshToken: 'fixture-old-refresh' };
    await scopes.get({ ...a, host: 'shared' }).documentConnections.write(provider, record);
    assert.equal((await status(scopes, a)).oauthSettings.clientIdSource, 'override');
    assert.equal((await status(scopes, b)).oauthSettings.clientIdSource, 'team');
    const feishu = await scopes.projectDocumentConnection(a, 'feishu', 'status');
    assert.equal(feishu.oauthSettings.clientId, 'team-feishu');

    const authorize = (service, ctx, clientId, clientIdSource, clientSecret = '') =>
        service.projectDocumentConnection(ctx, provider, 'connect', { clientId, clientIdSource, clientSecret });
    assert.equal((await authorize(scopes, a, 'team-drive-v1', 'override')).oauthSettings.clientIdSource, 'override');
    assert.equal((await authorize(scopes, b, 'team-drive-v1', 'team', 'old-secret')).oauthSettings.clientIdSource, 'team');

    const upgraded = new CapabilityProjectServices({ ...options, documentDefaults: { [provider]: { clientId: 'team-drive-v2' } } });
    assert.deepEqual((await status(upgraded, a)).oauthSettings, { clientId: 'team-drive-v1', teamClientId: 'team-drive-v2',
        clientIdSource: 'override', clientIdWithSavedSecret: 'team-drive-v1' });
    assert.deepEqual((await status(upgraded, b)).oauthSettings, { clientId: 'team-drive-v2', teamClientId: 'team-drive-v2',
        clientIdSource: 'team', clientIdWithSavedSecret: 'team-drive-v1' });
    assert.equal((await upgraded.get({ ...b, host: 'shared' }).documentConnections.read(provider)).clientId, 'team-drive-v1');
    await assert.rejects(authorize(upgraded, a, 'team-drive-v2', 'team'), /填写 OAuth 客户端 ID 和密钥/);
    await assert.rejects(authorize(upgraded, a, 'team-drive-v1', 'team'), /团队预设已变化/);
    assert.equal((await authorize(upgraded, a, 'team-drive-v2', 'team', 'new-secret')).oauthSettings.clientIdSource, 'team');
    assert.deepEqual(authorizations, [['team-drive-v1', 'old-secret'], ['team-drive-v1', 'old-secret'], ['team-drive-v2', 'new-secret']]);
    assert.doesNotMatch(JSON.stringify(await status(upgraded, a)), /new-secret|fixture-refresh|fixture-access/);

    const disconnect = ctx => upgraded.projectDocumentConnection(ctx, provider, 'disconnect');
    assert.equal((await disconnect(a)).oauthSettings.clientIdSource, 'team');
    assert.equal((await disconnect(b)).oauthSettings.clientId, 'team-drive-v2');
    assert.equal((await status(upgraded, b)).oauthSettings.clientIdWithSavedSecret, '');
});

test('Claude 登记失败时令牌可重试，宿主清理失败时仍解除令牌', async t => {
    let available = false;
    let configured = false;
    const cvClaudeRegistration = {
        status: async () => ({ state: configured ? 'configured' : 'missing' }),
        async install(ctx, check) {
            await check();
            if (!available) { throw new Error('fixture install failed'); }
            configured = true;
            return this.status(ctx);
        },
        async remove() { throw new Error('fixture cleanup failed'); }
    };
    const { a, scopes } = await fixture(t, { cvClaudeRegistration });
    const ctx = { ...a, host: 'claude' };
    const call = (operation, settings) => scopes.connection(ctx, 'cv-test1', operation, settings, async () => ctx);
    await assert.rejects(call('install'), /请先填写/);
    const saved = await call('connect', { token: 'fixture-cv-token' });
    assert.equal(saved.state, 'connected');
    assert.equal(saved.hostRegistration, 'unavailable');
    available = true;
    assert.equal((await call('install')).hostRegistration, 'configured');
    const disconnected = await call('disconnect');
    assert.equal(disconnected.state, 'disconnected');
    assert.match(disconnected.hostRegistrationMessage, /登记未能清理/);
    await assert.rejects(scopes.get(ctx).cvConnection.authorizationHeaders(), /请先填写/);
    assert.equal((await call('status')).canReuse, false);
});

test('同一 OAuth 授权只轮换一次，文档及验证状态按绑定隔离，断开最后一个引用才清除共享凭据', async t => {
    let rotations = 0;
    const docs = [];
    const { a, b, scopes } = await fixture(t, { now: () => 5_000_000, fetch: async (url, init) => {
        if (url.includes('/oauth/')) {
            const body = new URLSearchParams(init.body);
            assert.equal(body.get('scope'), 'docx:document:readonly');
            assert.equal(body.get('refresh_token'), 'refresh-' + rotations++);
            return Response.json({ access_token: 'fresh', refresh_token: 'refresh-' + rotations, expires_in:3600, token_type:'bearer' });
        }
        assert.equal(init.headers.Authorization, 'Bearer fresh');
        const doc = url.split('/').pop();
        docs.push(doc);
        return Response.json({ code:0, data:{document:{document_id:doc}} });
    } });
    const call = (ctx, op, settings) => scopes.connection(ctx, 'feishu', op, settings);
    const provider = 'feishu';
    const source = scopes.get(a).documentConnections;
    await source.write(provider, { version:1,provider,clientId:'fixture',clientSecret:'fixture',accessToken:'old',
        refreshToken:'refresh-0',expiresAt:0,grantedScopes:['docx:document:readonly', 'im:message'],documentId:'A'.repeat(16),verifiedAt:'saved' });
    await scopes.rememberAccount(provider,scopes.get(a).key,true);
    assert.equal((await call(b, 'status')).connected, false);
    await assert.rejects(call(b, 'reuse', {}), /文档 ID/);
    const reused = await call(b, 'reuse', {documentId:'B'.repeat(16)});
    assert.equal(reused.verifiedAt, null);
    assert.deepEqual(reused.scopes, ['docx:document:readonly', 'im:message']);
    assert.equal((await call(a, 'status')).verifiedAt,'saved');
    await Promise.all([call(a, 'verify'), call(b, 'verify')]);
    assert.equal(rotations,1);
    assert.deepEqual((await call(a, 'status')).scopes, ['docx:document:readonly']);
    assert.deepEqual((await call(b, 'status')).scopes, ['docx:document:readonly']);
    assert.deepEqual(docs.sort(),['A'.repeat(16),'B'.repeat(16)]);
    await call(a,'disconnect');
    assert.equal((await call(b,'verify')).state,'verified');
    assert.equal((await call(a,'status')).canReuse,true);
    await call(b,'disconnect');
    assert.equal((await call(a,'status')).canReuse,false);
    assert.deepEqual(await fs.readdir(scopes.options.accounts),[]);
});

test('项目沿用同一宿主授权的验证结果及独立凭据，解除后不会从旧宿主恢复', async t => {
    const { a, b, options } = await fixture(t);
    const services = new CapabilityProjectServices({ ...options, installDataPath: path.join(options.userDataPath, 'independent') });
    const provider = 'feishu';
    const standalone = services.get(a).documentConnections;
    standalone.standaloneVault.key = async () => Buffer.alloc(32, 1);
    const verifiedAt = '2026-11-26T06:00:00.000Z';
    const record = { version: 1, provider, clientId: 'fixture', clientSecret: 'fixture-secret', authorizationId: 'fixture-identity',
        accessToken: 'fixture-token', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 60_000,
        grantedScopes: ['docx:document', 'wiki:node:read', 'docs:document.comment:create'],
        documentId: 'A'.repeat(16), verifiedAt };
    await standalone.write(provider, record);
    const credential = documentCredentialReference(record);
    await standalone.persistInstalledCredential(provider, credential, standalone.standaloneVault);
    const other = services.get({ ...a, host: 'claude' }).documentConnections;
    await other.write(provider, { ...record, documentId: 'B'.repeat(16), verifiedAt: null });
    const targets = [a, { ...a, host: 'claude' }, { ...a, host: 'dsh' }];
    const shared = services.get({ ...a, host: 'shared' }).documentConnections;
    shared.standaloneVault.key = standalone.standaloneVault.key;
    const status = ctx => services.projectDocumentConnection(ctx, provider, 'status');
    assert.deepEqual((await Promise.all(targets.map(status))).map(result => result.verifiedAt), targets.map(() => verifiedAt));
    assert.equal((await status(b)).connected, false);
    await assert.rejects(fs.access(shared.localFile(provider)), { code: 'ENOENT' });
    assert.equal((await standalone.localRecord(provider)).account, undefined);
    for (const target of targets) {
        const { documents, record: current } = await services.projectDocuments(target, provider, { adopt: true });
        assert.equal(documents, shared);
        assert.equal(current.documentId, record.documentId);
        assert.equal(documentCredentialReference(current), credential);
    }
    await services.projectDocumentConnection(a, provider, 'disconnect');
    const reopened = new CapabilityProjectServices(services.options);
    const disconnected = await reopened.projectDocumentConnection(a, provider, 'status');
    assert.equal(disconnected.connected, false);
    assert.equal(disconnected.oauthSettings.clientId, record.clientId);
    assert.equal(disconnected.oauthSettings.clientIdSource, 'override');
    assert.equal(disconnected.oauthSettings.clientIdWithSavedSecret, '');
    assert.equal(disconnected.oauthSettings.documentId, record.documentId);
    assert.deepEqual(JSON.parse(await fs.readFile(shared.importMarker(provider), 'utf8')),
        { clientId: record.clientId, documentId: record.documentId });
    await assert.rejects(fs.access(shared.localFile(provider)), { code: 'ENOENT' });
    await assert.rejects(reopened.projectDocumentConnection(a, provider, 'connect', {
        clientId: record.clientId, clientSecret: '', clientIdSource: 'override', documentId: record.documentId
    }), /填写 OAuth 客户端 ID 和密钥/);
    assert.equal((await standalone.standaloneVault.read(credential)).accessToken, record.accessToken);
    assert.equal((await standalone.read(provider)).verifiedAt, verifiedAt);
});

test('尚未迁移的单宿主 OAuth 配置在解除项目连接时保留非密字段', async t => {
    const { a, scopes } = await fixture(t);
    const provider = 'feishu';
    const record = { version: 1, provider, clientId: 'legacy-custom-client', clientSecret: 'legacy-secret',
        accessToken: 'legacy-token', documentId: 'LegacyDocument123' };
    const old = scopes.get(a).documentConnections;
    await old.write(provider, record);
    const status = () => scopes.projectDocumentConnection(a, provider, 'status');
    const disconnect = () => scopes.projectDocumentConnection(a, provider, 'disconnect');
    assert.equal((await status()).connected, true);
    await disconnect();
    assert.deepEqual((await disconnect()).oauthSettings, (await status()).oauthSettings);
    const detached = await status();
    assert.equal(detached.connected, false);
    assert.equal(detached.oauthSettings.clientId, record.clientId);
    assert.equal(detached.oauthSettings.documentId, record.documentId);
    assert.equal(detached.oauthSettings.clientIdWithSavedSecret, '');
    assert.equal((await old.read(provider)).accessToken, record.accessToken);
});

test('项目存在来源不同的旧文档授权时须明确重新授权才可接入新宿主', async t => {
    const { a, scopes } = await fixture(t);
    const provider = 'google-drive';
    const scopesList = ['https://www.googleapis.com/auth/drive.metadata.readonly'];
    const record = { version: 1, provider, clientId: 'fixture', clientSecret: 'fixture-secret',
        accessToken: 'fixture-token', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 60_000,
        grantedScopes: scopesList, verifiedAt: '2026-11-26T05:00:00.000Z' };
    await scopes.get(a).documentConnections.write(provider, { ...record, authorizationId: 'first' });
    await scopes.get({ ...a, host: 'claude' }).documentConnections.write(provider, { ...record, authorizationId: 'second' });
    const result = await scopes.projectDocumentConnection(a, provider, 'status');
    assert.equal(result.connected, false);
    assert.match(result.message, /重新授权一次/);
    await assert.rejects(scopes.projectDocumentConnection(a, provider, 'verify'), /重新授权一次/);
    for (const host of ['codex', 'claude']) {
        const previous = await scopes.get({ ...a, host }).documentConnections.status(provider);
        assert.equal(previous.state, 'verified');
    }
});

test('项目的授权引用失效时保留重新授权入口，并可用新凭据替换', async t => {
    const { a, scopes } = await fixture(t);
    const provider = 'google-drive';
    const shared = scopes.get({ ...a, host: 'shared' }).documentConnections;
    await shared.reference(provider, { account: '7a4d9c10-83ec-4afe-931a-512f40c0554f' });
    await fs.rm(shared.accountDirectory('7a4d9c10-83ec-4afe-931a-512f40c0554f'), { recursive: true });
    const status = () => scopes.projectDocumentConnection(a, provider, 'status');
    assert.match((await status()).message, /引用已失效/);
    assert.equal((await status()).state, 'disconnected');
    await shared.write(provider, { version: 1, provider, accessToken: 'fixture-token' });
    assert.equal((await status()).connected, true);
});

test('项目补充 Google Drive 读写授权时复用已保存的客户端，失败和取消保留旧接入', async t => {
    const provider = 'google-drive';
    const metadataScope = 'https://www.googleapis.com/auth/drive.metadata.readonly';
    let tokenScope = metadataScope;
    let deferCallback;
    let now = Date.now();
    let deliveredRefreshToken = 'next-refresh';
    const { a, b, scopes } = await fixture(t, {
        now: () => now,
        openExternal: async input => {
            const consent = new URL(input);
            assert.equal(consent.searchParams.get('client_id'), 'fixture-client');
            assert.equal(consent.searchParams.get('scope'), GOOGLE_DRIVE_SCOPE);
            assert.equal(consent.searchParams.get('access_type'), 'offline');
            if (deferCallback) { deferCallback.resolve(); return; }
            const redirect = new URL(consent.searchParams.get('redirect_uri'));
            redirect.searchParams.set('state', consent.searchParams.get('state'));
            redirect.searchParams.set('code', 'test-code');
            const result = await fetch(redirect);
            await result.text();
        },
        fetch: async (url, { body, headers }) => {
            if (url === 'https://oauth2.googleapis.com/token') {
                const form = new URLSearchParams(body);
                assert.equal(form.get('client_secret'), 'fixture-secret');
                if (form.get('grant_type') === 'refresh_token') {
                    assert.equal(form.get('refresh_token'), 'next-refresh');
                    return Response.json({ access_token: 'refreshed-token', expires_in: 3600, token_type: 'Bearer' });
                }
                return Response.json({ access_token: 'full-token', refresh_token: deliveredRefreshToken,
                    expires_in: 3600, token_type: 'Bearer', scope: tokenScope });
            }
            assert.match(url, /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\?/);
            assert.match(headers.Authorization, /^Bearer (full-token|refreshed-token)$/);
            return Response.json({ files: [] });
        }
    });
    const shared = scopes.get({ ...a, host: 'shared' }).documentConnections;
    shared.vault.key = async () => Buffer.alloc(32, 3);
    const original = { version: 1, provider, clientId: 'fixture-client', clientSecret: 'fixture-secret',
        authorizationId: 'before-upgrade', accessToken: 'metadata-token', refreshToken: 'metadata-refresh',
        expiresAt: now + 120_000, verifiedAt: new Date(now).toISOString(), grantedScopes: [metadataScope] };
    await shared.write(provider, original);
    const originalReference = documentCredentialReference(original);
    await shared.persistInstalledCredential(provider, originalReference);
    const run = op => scopes.projectDocumentConnection(a, provider, op);

    assert.match((await run('status')).message, /补充 Drive 读写权限/);
    await assert.rejects(run('authorizeGoogleDriveContent'), /授权范围/);
    assert.deepEqual((await run('status')).scopes, [metadataScope]);
    tokenScope = [GOOGLE_DRIVE_SCOPE, metadataScope].join(' ');
    deliveredRefreshToken = undefined;
    await assert.rejects(run('authorizeGoogleDriveContent'), /离线续期/);
    assert.deepEqual((await run('status')).scopes, [metadataScope]);
    deliveredRefreshToken = 'next-refresh';
    deferCallback = Promise.withResolvers();
    const interrupted = assert.rejects(run('authorizeGoogleDriveContent'), /取消/);
    await deferCallback.promise;
    assert.equal((await run('status')).state, 'authorizing');
    assert.deepEqual((await run('status')).scopes, [metadataScope]);
    assert.equal((await run('cancelAuthorization')).state, 'verified');
    await interrupted;
    deferCallback = null;

    const upgraded = await run('authorizeGoogleDriveContent');
    assert.equal(upgraded.state, 'verified');
    assert.deepEqual(upgraded.scopes, [GOOGLE_DRIVE_SCOPE, metadataScope]);
    assert.deepEqual(missingToolScopes(provider, await shared.read(provider)), []);
    assert.notEqual(documentCredentialReference(await shared.read(provider)), originalReference);
    assert.deepEqual((await shared.vault.read(originalReference)).grantedScopes, [metadataScope]);
    assert.equal((await scopes.projectDocumentConnection(b, provider, 'status')).connected, false);
    now += 4_000_000;
    assert.deepEqual((await run('verify')).scopes, upgraded.scopes);
    assert.equal((await shared.read(provider)).accessToken, 'refreshed-token');
});

test('飞书 Wiki 沿用现有应用补充授权，核验并保存每个项目独立的根节点', async t => {
    const provider = 'feishu';
    const rootToken = 'RootNodeToken123';
    const nextToken = 'OtherNodeToken123';
    const rootUrl = 'https://team.feishu.cn/wiki/' + rootToken;
    const documentId = 'A'.repeat(16);
    const base = ['docx:document', 'wiki:node:read', 'docs:document.comment:create'];
    const wikiScopes = [...base, 'wiki:node:retrieve', 'wiki:node:create', 'offline_access'];
    let consent;
    let now = Date.now();
    const { a, b, scopes } = await fixture(t, {
        feishuPort: 0,
        now: () => now,
        openExternal: async input => {
            consent = new URL(input);
            assert.equal(consent.searchParams.get('client_id'), 'fixture-client');
            assert.equal(consent.searchParams.get('scope'), wikiScopes.join(' '));
            const redirect = new URL(consent.searchParams.get('redirect_uri'));
            redirect.searchParams.set('state', consent.searchParams.get('state'));
            redirect.searchParams.set('code', 'test-code');
            const result = await fetch(redirect);
            assert.equal(result.status, 200, await result.text());
        },
        fetch: async (url, { body, headers }) => {
            const request = new URL(url);
            if (request.pathname.endsWith('/oauth/token')) {
                assert.equal(JSON.parse(body).client_secret, 'fixture-secret');
                return Response.json({ access_token: 'wiki-token', refresh_token: 'wiki-refresh', expires_in: 3600,
                    token_type: 'Bearer', scope: wikiScopes.filter(scope => scope !== 'wiki:node:create').join(' ') });
            }
            if (request.pathname === '/oauth/v3/token') {
                assert.ok(new URLSearchParams(body).get('scope').includes('wiki:node:retrieve'));
                return Response.json({ access_token: 'wiki-token', refresh_token: 'wiki-refresh', expires_in: 3600,
                    token_type: 'Bearer', scope: [...base, 'offline_access'].join(' ') });
            }
            assert.equal(headers.Authorization, 'Bearer wiki-token');
            if (request.pathname.endsWith('/documents/' + documentId)) {
                return Response.json({ code: 0, data: { document: { document_id: documentId } } });
            }
            if (request.pathname.endsWith('/get_node')) {
                const nodeToken = request.searchParams.get('token');
                const title = nodeToken === rootToken ? '项目知识库' : '其他知识库';
                return Response.json({ code: 0, data: { node: { node_token: nodeToken, space_id: '1234', title, node_type: 'origin' } } });
            }
            assert.equal(request.pathname, '/open-apis/wiki/v2/spaces/1234/nodes');
            assert.equal(request.searchParams.get('page_size'), '1');
            return Response.json({ code: 0, data: { items: [], has_more: false } });
        }
    });
    const status = ctx => scopes.projectDocumentConnection(ctx, provider, 'status');
    const shared = scopes.get({ ...a, host: 'shared' }).documentConnections;
    await shared.write(provider, { version: 1, provider, clientId: 'fixture-client', clientSecret: 'fixture-secret',
        accessToken: 'original-token', expiresAt: Date.now() + 120_000, documentId, verifiedAt: '2026-01-01T00:00:00.000Z', grantedScopes: base });
    await assert.rejects(scopes.projectWiki(a, 'bindWikiRoot', rootUrl), /请先完成飞书 Wiki 授权/);
    const grant = await scopes.projectWiki(a, 'authorizeWiki');
    assert.equal(grant.state, 'verified');
    assert.equal(grant.scopes.includes('wiki:node:create'), false);
    assert.ok(consent);
    const bound = await scopes.projectWiki(a, 'bindWikiRoot', rootUrl + '?from=share#tracking');
    assert.deepEqual(bound.wikiRoot, { url: rootUrl, spaceId: '1234', nodeToken: rootToken, title: '项目知识库' });
    assert.deepEqual((await status({ ...a, host: 'dsh' })).wikiRoot, bound.wikiRoot);
    await assert.rejects(scopes.projectWiki(a, 'bindWikiRoot', rootUrl.replace(rootToken, nextToken), () => {
        throw new Error('当前项目已变化');
    }), /当前项目已变化/);
    assert.deepEqual((await status(a)).wikiRoot, bound.wikiRoot);
    const other = scopes.get({ ...b, host: 'shared' }).documentConnections;
    await other.reuseFrom(provider, shared, { documentId });
    assert.equal((await status(b)).wikiRoot, null);
    assert.deepEqual((await status(a)).wikiRoot, bound.wikiRoot);
    now += 3_600_000;
    const verified = await scopes.projectDocumentConnection(a, provider, 'verify');
    assert.equal(verified.state, 'verified');
    assert.equal(verified.scopes.includes('wiki:node:retrieve'), false);
    assert.deepEqual(verified.wikiRoot, bound.wikiRoot);
    assert.equal((await scopes.projectWiki(a, 'unbindWikiRoot')).wikiRoot, null);
    assert.equal((await status(a)).connected, true);
    assert.equal((await status(b)).connected, true);
});

test('明确迁移的两宿主各自拥有设置副本并保留相对路径语义', async t => {
    const { a, options, scopes } = await fixture(t);
    const old = new FeishuDefectBinding(options);
    const empty = await old.readSettings(a.projectId);
    const original = await old.saveSettings(a.projectId, empty.revision, {
        ...empty.values, projectKey: 'test-project', projectSpace: 'verified-space', workItemType: 'issue',
        sources: [{ link: 'https://project.feishu.cn/verified-space/issueView/test-view' }], branch: 'shared-branch'
    });
    const legacy = JSON.parse(await fs.readFile(original.path));
    legacy.repositories[0].path = path.relative(path.dirname(original.path), a.root);
    await fs.writeFile(original.path, JSON.stringify(legacy));
    const ctx = { ...a, migratedProject:true };
    const other = { ...a, host:'claude', migratedProject:true };
    const before = await (await scopes.defect({...other,migratedProject:false})).defectBinding.status(a.projectId);
    assert.equal(before.configured,false);
    const [codex,claude] = await Promise.all([scopes.defect(ctx),scopes.defect(other)]);
    const codexForm = await codex.defectBinding.readSettings(a.projectId);
    const claudeForm = await claude.defectBinding.readSettings(a.projectId);
    assert.equal(new Set([original.path,codexForm.path,claudeForm.path]).size,3);
    for (const form of [codexForm, claudeForm]) {
        assert.equal(JSON.parse(await fs.readFile(form.path)).repositories[0].path, a.root);
        assert.deepEqual(form.values.sources, original.values.sources);
    }
    const saved = await codex.defectBinding.saveSettings(a.projectId, codexForm.revision, { branch: 'codex-only' });
    assert.equal(saved.values.branch, 'codex-only');
    assert.equal((await claude.defectBinding.readSettings(a.projectId)).values.branch, 'shared-branch');
    assert.equal((await old.readSettings(a.projectId)).values.branch, 'shared-branch');
});

async function saveProject(binding, projectId, projectKey) {
    const mode = { bindingVersion: PROJECT_SKILL_VERSION };
    const form = await binding.readSettings(projectId, mode);
    return binding.saveSettings(projectId, form.revision, {
        host: 'project.feishu.cn', projectKey, projectSpace: projectKey, workItemType: 'issue'
    }, mode);
}

test('同一工作树各宿主共享项目设置，沿用旧配置并保留原宿主文件', async t => {
    const { a, b, options, scopes } = await fixture(t);
    const mode = { bindingVersion: PROJECT_SKILL_VERSION };
    const codex = { ...a, ...mode };
    const dsh = { ...codex, host: 'dsh' };
    const legacy = scopes.get(codex).defectBinding;
    await saveProject(legacy, a.projectId, 'original');
    await saveProject(scopes.get({ ...codex, host: 'claude' }).defectBinding, a.projectId, 'original');
    const [first, second] = await Promise.all([scopes.defect(dsh), scopes.defect(codex)]);
    assert.deepEqual(first.migration, { project: [], notifications: [] });
    assert.equal(first.defectBinding, second.defectBinding);
    assert.equal(first.defectAuth, second.defectAuth);
    const before = await first.defectBinding.readSettings(a.projectId, mode);
    assert.equal(before.values.projectKey, 'original');
    await saveProject(first.defectBinding, a.projectId, 'updated');
    assert.equal((await second.defectBinding.readSettings(a.projectId, mode)).values.projectKey, 'updated');
    assert.equal((await legacy.readSettings(a.projectId, mode)).values.projectKey, 'original');
    await assert.rejects(second.defectBinding.saveSettings(a.projectId, before.revision, { projectKey: 'stale' }, mode), /已变化/);
    const other = new CapabilityProjectServices({ ...options, getActive: () => ({ id: b.projectId, rootPath: b.root }) });
    const otherScope = await other.defect({ ...b, ...mode });
    assert.equal((await otherScope.defectBinding.readSettings(b.projectId, mode)).configured, false);
});

test('从宿主迁移飞书团队项目预设时保留来源，解析新版链接后才可生成新接入配置', async t => {
    const oldLink = 'https://project.feishu.cn/old-space/overview';
    const newLink = 'https://project.feishu.cn/new-space/overview';
    const { a, options, scopes } = await fixture(t, { projectLinkPreset: async () => oldLink });
    const mode = { bindingVersion: PROJECT_SKILL_VERSION };
    const oldHost = scopes.get(a).defectBinding;
    const before = await oldHost.readSettings(a.projectId, mode);
    await oldHost.saveSettings(a.projectId, before.revision, {
        host: 'project.feishu.cn', projectKey: 'old-key', projectSpace: 'old-space', workItemType: 'issue'
    }, { ...mode, projectLink: oldLink });
    const formerCopy = await oldHost.projectCandidate(await oldHost.context(a.projectId));

    const newApp = new CapabilityProjectServices({ ...options, projectLinkPreset: async () => newLink });
    const dsh = { ...a, ...mode, host: 'dsh' };
    const shared = newApp.get({ ...a, host: 'shared' });
    await assert.rejects(newApp.defectInstallationCandidate(shared, dsh, 'project'), /查询并保存更新后的团队飞书项目链接/);
    const migrated = (await newApp.defect(dsh)).defectBinding;
    const latest = await migrated.readSettings(a.projectId, mode);
    assert.equal(latest.projectLink, newLink);
    assert.equal(latest.projectLinkOverridden, false);
    assert.equal(latest.projectLinkNeedsLookup, true);
    const currentScope = await migrated.context(a.projectId);
    await assert.rejects(migrated.projectCandidate(currentScope), /查询并保存更新后的团队飞书项目链接/);
    assert.equal(formerCopy.data.project_key, 'old-key');

    await migrated.saveSettings(a.projectId, latest.revision, {
        ...latest.values, projectKey: 'new-key', projectSpace: 'new-space'
    }, { ...mode, projectLink: newLink });
    const currentCopy = await migrated.projectCandidate(currentScope);
    assert.equal(currentCopy.data.project_key, 'new-key');
    assert.equal(Object.hasOwn(currentCopy.data, 'workbench_project_link'), false);
});

test('旧项目设置冲突时保留原记录，仅迁移成员明确选用的来源', async t => {
    const { a, scopes } = await fixture(t);
    const mode = { bindingVersion: PROJECT_SKILL_VERSION };
    const codex = { ...a, ...mode };
    const claude = { ...codex, host: 'claude' };
    const dsh = { ...codex, host: 'dsh' };
    await saveProject(scopes.get(codex).defectBinding, a.projectId, 'codex-space');
    await saveProject(scopes.get(claude).defectBinding, a.projectId, 'claude-space');
    const current = await scopes.defect(dsh);
    assert.deepEqual(current.migration.project, ['codex', 'claude']);
    assert.equal((await current.defectBinding.readSettings(a.projectId, mode)).configured, false);
    const sharedScope = scopes.get({ ...a, host: 'shared' });
    await assert.rejects(scopes.defectInstallationCandidate(sharedScope, dsh, 'project'), /项目配置.*选择要沿用的宿主配置/);
    await assert.rejects(scopes.adoptDefectSettings(dsh, 'project', 'dsh', () => {}), /原配置已变化/);
    let checks = 0;
    await scopes.adoptDefectSettings(dsh, 'project', 'claude', () => { checks++; });
    assert.equal(checks, 2);
    const shared = await scopes.defect(codex);
    assert.deepEqual(shared.migration.project, []);
    assert.equal((await shared.defectBinding.readSettings(a.projectId, mode)).values.projectKey, 'claude-space');
    assert.equal((await scopes.get(codex).defectBinding.readSettings(a.projectId, mode)).values.projectKey, 'codex-space');
    await assert.rejects(scopes.adoptDefectSettings(dsh, 'project', 'codex', () => {}), /原配置已变化/);
});

test('旧消息应用设置冲突时，接入提示先在账号与授权选择沿用配置', async t => {
    const { a, scopes } = await fixture(t);
    const ctx = { ...a, bindingVersion: PROJECT_SKILL_VERSION };
    const codex = scopes.get(ctx).defectNotifications;
    const claude = scopes.get({ ...a, host: 'claude' }).defectNotifications;
    const shared = scopes.get({ ...a, host: 'shared' });
    await codex.saveApp({ revision: 'initial', appId: 'cli_fixtureA', appSecret: 'fixture-a' }, ctx);
    await claude.saveApp({ revision: 'initial', appId: 'cli_fixtureB', appSecret: 'fixture-b' }, ctx);
    await assert.rejects(scopes.defectInstallationCandidate(shared, ctx, 'notifications'), /账号与授权.*选择要沿用的消息配置/);
    assert.deepEqual((await scopes.defect(ctx)).migration.notifications, ['codex', 'claude']);
    assert.equal(await shared.defectNotifications.storedRecord(), null);
});
