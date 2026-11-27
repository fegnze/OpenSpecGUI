'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { on, once } = require('node:events');
const { createInterface } = require('node:readline');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { execute, serveMcp } = require('../src/main/installed-capability-runtime.cjs');
const { prepareInstalledRuntime, verifiedMapping, recipientMapping } = require('../src/main/installed-capability-runtime-plan');
const { InstalledCredentialVault } = require('../src/main/installed-credential-vault.cjs');
const { guideStartup } = require('../src/main/installed-defect-startup.cjs');
const { WIKI_LIST, WIKI_CREATE, WIKI_LIST_SCOPE, WIKI_CREATE_SCOPE } = require('../src/main/feishu-wiki-tools');
const { GOOGLE_DRIVE_SCOPE } = require('../src/main/document-connections');
const { DefectNotifications, DEFAULT_CALLBACK } = require('../src/main/defect-notifications');
const driveScope = 'https://www.googleapis.com/auth/drive.metadata.readonly';

async function fixture(t) {
    const parent = await fs.realpath(os.tmpdir());
    const base = await fs.mkdtemp(path.join(parent, 'aw-installed-runtime-'));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const root = path.join(base, 'project');
    const directory = path.join(base, 'runtime');
    await Promise.all([fs.mkdir(root), fs.mkdir(directory)]);
    const activeFile = path.join(base, 'active.json');
    const snapshotFile = path.join(directory, 'snapshot.json');
    const userDataPath = path.join(base, 'user-data');
    const installDataPath = path.join(base, 'agent-capabilities');
    const write = (file, data) => fs.writeFile(file, JSON.stringify(data), { mode: 0o600 });
    const activate = async ({ id, host, version, config }) => {
        await write(snapshotFile, { schema: 1, id, host, version, root, activeFile, config });
        await write(activeFile, { id, host, root, snapshotFile });
    };
    return { root, directory, activeFile, snapshotFile, userDataPath, installDataPath, activate };
}

test('Codex 更新飞书缺陷后用新入口处理原任务，并保留原任务绑定', async t => {
    const { root, directory, activeFile, snapshotFile, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const priorDirectory = path.join(path.dirname(directory), 'prior-runtime');
    const priorSnapshot = path.join(priorDirectory, 'snapshot.json');
    const stateDir = path.join(path.dirname(directory), 'defect-state');
    const runId = 'prior-run-fixture';
    const currentConfig = { stateDir, cli: 'current-cli', binding: { mark: 'current' } };
    const priorConfig = { ...currentConfig, cli: 'prior-cli', binding: { mark: 'prior' } };
    const skillScript = path.join('skill', 'scripts', 'defects.mjs');
    for (const slot of [directory, priorDirectory]) {
        await fs.mkdir(path.dirname(path.join(slot, skillScript)), { recursive: true });
    }
    await fs.writeFile(path.join(priorDirectory, skillScript), 'export const main = () => { throw Error("old runtime"); };');
    await fs.writeFile(path.join(directory, skillScript), `export async function main(args, { installed, meegleCommand }) {
        const active = await installed.assertActive();
        return { command: args[0], config: installed.location.binding.mark, file: installed.file,
            cli: meegleCommand[0], activeVersion: active.version };
    }`);
    await fs.mkdir(path.join(stateDir, runId), { recursive: true });
    const write = (file, data) => fs.writeFile(file, JSON.stringify(data), { mode: 0o600 });
    await write(path.join(stateDir, runId, 'run.json'), { workbench_installation: priorSnapshot });
    await write(priorSnapshot, { schema: 1, id: 'feishu-defect-agent', root, host: 'codex', version: '1.6.5',
        activeFile, config: priorConfig });
    await activate({ id: 'feishu-defect-agent', host: 'codex', version: '1.6.6', config: currentConfig });
    const args = ['refresh', '--run', runId];
    const options = { cwd: root, vault: {} };
    assert.deepEqual(await execute(snapshotFile, '--defect', args, options), {
        command: 'refresh', config: 'prior', file: priorSnapshot, cli: 'prior-cli', activeVersion: '1.6.6'
    });
    await assert.rejects(execute(priorSnapshot, '--defect', args, options), /接入已更新或解除/);
});

test('独立文档 MCP 能从部署目录启动，校验工作树及当前安装并列出工具', async t => {
    const location = await fixture(t);
    const { root, directory, activeFile, snapshotFile, userDataPath, installDataPath, activate } = location;
    await fs.mkdir(userDataPath);
    let adopted = false;
    const authorization = { provider: 'google-drive', accessToken: 'fixture-only', authorizationId: 'fixture-account', grantedScopes: [driveScope] };
    const runtime = await prepareInstalledRuntime({
        id: 'google-drive', ctx: { root, host: 'codex' }, userDataPath, installDataPath,
        services: { projectDocuments: async () => ({ record: authorization, documents: {
            persistInstalledCredential: async (_id, _reference, vault) => {
                assert.equal(vault.root, path.join(installDataPath, 'installed-capability-credentials'));
                assert.equal(vault.service, 'Agent Capabilities installed credentials');
                adopted = true;
            }
        } }) }
    });
    await activate({ id: 'google-drive', host: 'codex', version: '1.0.0', config: runtime.config });
    assert.equal(JSON.stringify(runtime.config).includes('fixture-only'), false);
    assert.equal(JSON.stringify(runtime.config).includes(userDataPath), false);
    await runtime.stage({ directory, snapshotFile });
    assert.equal(adopted, true);
    await fs.rmdir(userDataPath);
    const runner = path.join(directory, 'installed-capability-runtime.cjs');
    const child = spawn(process.execPath, [runner, snapshotFile, '--mcp'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ].map(request => JSON.stringify(request)).join('\n') + '\n');
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    assert.equal((await once(child, 'close'))[0], 0);
    const [initialized, listing] = stdout.trim().split('\n').map(JSON.parse);
    assert.equal(initialized.result.protocolVersion, '2025-11-25');
    assert.ok(listing.result.tools.find(tool => tool.name === 'google_drive_list_files'));
    await assert.rejects(execute(snapshotFile, '--tools', [], { cwd: directory }), /不属于安装此能力的工作树/);
    await fs.unlink(activeFile);
    await assert.rejects(execute(snapshotFile, '--tools', [], { cwd: root }), { code: 'ENOENT' });
});

test('已过期且不可续期的文档授权应先重新连接', async t => {
    const { root, userDataPath } = await fixture(t);
    const authorization = { accessToken: 'fixture', expiresAt: 1, provider: 'google-drive', grantedScopes: [driveScope] };
    const options = { id: 'google-drive', ctx: { root, host: 'codex' }, userDataPath,
        services: { projectDocuments: async () => ({ record: authorization }) } };
    await assert.rejects(prepareInstalledRuntime(options), /授权已过期/);
    authorization.refreshToken = 'fixture-refresh';
    assert.match((await prepareInstalledRuntime(options)).config.credential, /^document-/);
});

test('Google Drive 读写能力同时核对安装版本和实际凭据范围', async t => {
    const { root, snapshotFile, installDataPath, activate } = await fixture(t);
    const id = 'google-drive';
    const authorization = { accessToken: 'fixture-drive', expiresAt: Date.now() + 3600000, provider: id, grantedScopes: [driveScope] };
    const options = { id, ctx: { root, host: 'codex', bindingVersion: '2.0.0' }, installDataPath,
        services: { projectDocuments: async () => ({ record: authorization }) } };
    await assert.rejects(prepareInstalledRuntime(options), /授权 Google Drive 读写/);
    const { config } = await prepareInstalledRuntime({ ...options, ctx: { ...options.ctx, bindingVersion: '1.0.0' } });
    const vault = { lock: (_reference, operation) => operation(), read: async () => authorization };
    const call = (input, fetch) => execute(snapshotFile, '--tools', [], { cwd: root, vault, input, fetch });
    const contents = { action: 'call', name: 'google_docs_read_document', arguments: { document: 'fixture-doc' } };
    const installed = (version, scopes) => activate({ id, host: 'codex', version, config: { ...config, scopes } });
    await installed('1.0.0', [GOOGLE_DRIVE_SCOPE]);
    assert.deepEqual((await call({ action: 'list' })).tools.map(tool => tool.name), ['google_drive_list_files', 'google_drive_get_file']);
    await assert.rejects(call(contents), /当前安装不支持/);
    await installed('2.0.0', [GOOGLE_DRIVE_SCOPE]);
    assert.ok((await call({ action: 'list' })).tools.some(tool => tool.name === 'google_drive_download_file'));
    await assert.rejects(call({ ...contents, arguments: { documentId: 'fixture-doc' } }), /必填字段：document。/);
    await assert.rejects(call({ ...contents, name: 'google_drive_download_file', arguments: { fileId: 'file', exportFormat: 'txt' } }),
        /必填字段：fileId、localPath。可用字段：fileId、localPath、format/);
    await assert.rejects(call(contents), /缺少读写权限/);
    authorization.grantedScopes = [GOOGLE_DRIVE_SCOPE];
    const { result } = await call(contents, async (url, request) => {
        assert.match(url, /^https:\/\/docs\.googleapis\.com\/v1\/documents\/fixture-doc\?/);
        assert.equal(request.headers.Authorization, 'Bearer fixture-drive');
        return Response.json({ documentId: 'fixture-doc', title: '项目文档', body: { content: [
            { paragraph: { elements: [{ textRun: { content: '正文\n' } }] } }
        ] } });
    });
    assert.equal(result.text, '正文\n');
});

test('Google Drive MCP 接收宿主取消并中止正在传输的文件', { timeout: 5000 }, async t => {
    const { root, snapshotFile, installDataPath, activate } = await fixture(t);
    await activate({ id: 'google-drive', host: 'codex', version: '2.0.0', config: {
        installDataPath, credential: 'document-fixture', scopes: [GOOGLE_DRIVE_SCOPE]
    } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const transferStarted = Promise.withResolvers();
    const transferAborted = Promise.withResolvers();
    const metadataQueued = Promise.withResolvers();
    let connectionAvailable = Promise.resolve();
    let requestCount = 0;
    const vault = {
        lock(_reference, operation) {
            const release = Promise.withResolvers();
            const previous = connectionAvailable;
            connectionAvailable = release.promise;
            if (++requestCount === 2) { metadataQueued.resolve(); }
            return previous.then(operation).finally(release.resolve);
        },
        read: async () => ({ provider: 'google-drive', accessToken: 'fixture', expiresAt: Date.now() + 3600000,
            grantedScopes: [GOOGLE_DRIVE_SCOPE] })
    };
    const server = serveMcp(snapshotFile, input, output, { cwd: root, vault, fetch(url, { signal }) {
        if (!new URL(url).searchParams.has('alt')) {
            return Response.json({ id: 'file', name: '报告.txt', mimeType: 'text/plain', size: '12' });
        }
        transferStarted.resolve();
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
            transferAborted.resolve();
            reject(signal.reason);
        }, { once: true }));
    } });
    t.after(async () => { input.end(); await server; lines.close(); });
    const send = message => input.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const next = async () => JSON.parse((await messages.next()).value[0]);
    send({ id: 1, method: 'initialize' });
    assert.equal((await next()).id, 1);
    send({ id: 2, method: 'tools/call', params: { name: 'google_drive_download_file',
        arguments: { fileId: 'file', localPath: '报告.txt' } } });
    await transferStarted.promise;
    send({ id: 3, method: 'tools/call', params: { name: 'google_drive_get_file', arguments: { fileId: 'file' } } });
    await metadataQueued.promise;
    send({ method: 'notifications/cancelled', params: { requestId: 2 } });
    await transferAborted.promise;
    const metadata = await next();
    assert.equal(metadata.id, 3);
    assert.equal(metadata.result.structuredContent.name, '报告.txt');
    input.end();
    await server;
    assert.deepEqual(await fs.readdir(root), []);
});

test('飞书文档接入前要求已授权文档读写、知识库读取和评论', async t => {
    const { root, directory, userDataPath } = await fixture(t);
    const authorization = { provider: 'feishu', accessToken: 'fixture',
        grantedScopes: ['docx:document:readonly'] };
    const options = { id: 'feishu', ctx: { root, host: 'codex' }, userDataPath,
        services: { projectDocuments: async () => ({ record: authorization }) } };
    await assert.rejects(prepareInstalledRuntime(options), /文档读写、知识库和评论权限/);
    authorization.grantedScopes = ['docx:document', 'wiki:node:read'];
    await assert.rejects(prepareInstalledRuntime(options), /文档读写、知识库和评论权限/);
    authorization.grantedScopes.push('docs:document.comment:create');
    const prepared = await prepareInstalledRuntime(options);
    assert.deepEqual(prepared.config.scopes, [...authorization.grantedScopes].sort());
    authorization.documentId = 'changed';
    await assert.rejects(prepared.stage({ directory }), /重新预览接入/);
});

test('飞书 MCP 用当前接入保存的文档，按名称读取时先核对标题', { timeout: 5000 }, async t => {
    const { root, snapshotFile, installDataPath, activate } = await fixture(t);
    const name = 'workbench_feishu_read_configured_document';
    const documentId = 'docxFixtureNotebook1234567';
    const wikiId = 'wikiFixtureNotebook1234567';
    const config = { installDataPath, credential: 'document-fixture', documentId: 'https://example.feishu.cn/wiki/' + wikiId };
    const activateFeishu = (version, documentId = config.documentId) => activate({ id: 'feishu', host: 'codex', version,
        config: { ...config, documentId } });
    const listTools = async () => (await execute(snapshotFile, '--tools', [], { cwd: root, vault: {}, input: { action: 'list' } }))
        .tools.map(tool => tool.name);
    await activateFeishu('2.0.0');
    assert.deepEqual(await listTools(), ['workbench_feishu_read_document']);
    await activateFeishu('3.0.0');
    assert.deepEqual(await listTools(), ['workbench_feishu_read_document', 'workbench_feishu_add_comment']);
    await activateFeishu('3.1.0', null);
    assert.deepEqual(await listTools(), ['workbench_feishu_read_document', 'workbench_feishu_add_comment']);
    await activateFeishu('3.1.0');

    const calls = [];
    const vault = {
        lock: async (reference, operation) => { assert.equal(reference, config.credential); return operation(); },
        read: async () => ({ provider: 'feishu', accessToken: 'fixture', expiresAt: Date.now() + 7200000,
            grantedScopes: ['docx:document', 'wiki:node:read', 'docs:document.comment:create'], documentId: 'staleCredentialDocument' })
    };
    const metadata = '/open-apis/docx/v1/documents/' + documentId;
    const rawContent = metadata + '/raw_content';
    const wiki = '/open-apis/wiki/v2/spaces/get_node?token=' + wikiId;
    const fetch = async (url, options) => {
        assert.equal(options.headers.Authorization, 'Bearer fixture');
        assert.ok(!options.method || options.method === 'GET');
        const target = new URL(url);
        assert.equal(target.origin, 'https://open.feishu.cn');
        calls.push(target.pathname + target.search);
        if (calls.at(-1) === wiki) { return Response.json({ code: 0, data: { node: { obj_type: 'docx', obj_token: documentId } } }); }
        if (calls.at(-1) === metadata) { return Response.json({ code: 0, data: { document: { document_id: documentId, title: ' Notebook ' } } }); }
        assert.equal(calls.at(-1), rawContent);
        return Response.json({ code: 0, data: { content: '周报正文' } });
    };
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root, vault, fetch });
    t.after(async () => { input.end(); await server; lines.close(); });
    let id = 0;
    async function request(method, params) {
        input.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
        const response = JSON.parse((await messages.next()).value[0]);
        assert.equal(response.id, id);
        return response.result;
    }
    await request('initialize', { protocolVersion: '2025-11-25' });
    const { tools } = await request('tools/list');
    assert.ok(tools.some(tool => tool.name === name));
    assert.deepEqual(tools.find(tool => tool.name === 'workbench_feishu_add_comment').inputSchema.required, ['document', 'text', 'placement']);
    const call = args => request('tools/call', { name, arguments: args });
    const noMatch = await call({ title: '另一本 Notebook' });
    assert.equal(noMatch.isError, true);
    assert.match(noMatch.content[0].text, /标题不匹配/);
    assert.deepEqual(calls.splice(0), [wiki, metadata]);
    const match = await call({ title: '  notebook ', limit: 2 });
    assert.deepEqual(match.structuredContent, { documentId, content: '周报', offset: 0, nextOffset: 2, totalLength: 4 });
    assert.deepEqual(calls.splice(0), [wiki, metadata, rawContent]);
    const configured = await call({});
    assert.equal(configured.structuredContent.content, '周报正文');
    assert.deepEqual(calls.splice(0), [wiki, rawContent]);
    const invalid = await call({ document: 'alternate-document' });
    assert.equal(invalid.isError, true);
    assert.deepEqual(calls, []);
});

test('飞书 Wiki 根节点随宿主副本独立部署，发现和请求使用同一接入配置', async t => {
    const { root, snapshotFile, directory, installDataPath, activate } = await fixture(t);
    const nodeToken = 'wikiFixtureRoot1234567';
    const wikiRoot = { url: 'https://example.feishu.cn/wiki/' + nodeToken, spaceId: '123456', nodeToken, title: 'Wiki 根节点' };
    const documentId = 'docxFixtureNotebook1234567';
    const expiresAt = Date.now() + 7200000;
    let record = { provider: 'feishu', accessToken: 'fixture', authorizationId: 'fixture-account', expiresAt, documentId,
        grantedScopes: ['docx:document', 'wiki:node:read', 'docs:document.comment:create', WIKI_LIST_SCOPE] };
    const options = { id: 'feishu', ctx: { root, host: 'dsh', bindingVersion: '3.2.0' }, installDataPath,
        services: { projectDocuments: async () => ({ record, documents: { persistInstalledCredential: async () => {} } }) } };
    const unbound = await prepareInstalledRuntime(options);
    assert.equal(Object.hasOwn(unbound.config, 'wikiRoot'), false);
    record = { ...record, wikiRoot };
    const prepared = await prepareInstalledRuntime(options);
    assert.deepEqual(prepared.config.wikiRoot, wikiRoot);
    await prepareInstalledRuntime({ ...options, ctx: { ...options.ctx, bindingVersion: '3.1.0' } })
        .then(legacy => assert.deepEqual(legacy.config, unbound.config));
    await prepared.stage({ directory });
    assert.ok(prepared.files.some(file => file.path === 'feishu-wiki-tools.js'));
    const config = prepared.config;
    const emptyArgs = { action: 'list' };
    const runInstalled = () => JSON.parse(execFileSync(process.execPath,
        [path.join(directory, 'installed-capability-runtime.cjs'), snapshotFile, '--tools'],
        { cwd: root, input: JSON.stringify(emptyArgs), encoding: 'utf8' })).tools.map(tool => tool.name);
    await activate({ id: 'feishu', host: 'dsh', version: '3.2.0', config });
    assert.deepEqual(runInstalled(), ['workbench_feishu_read_document', 'workbench_feishu_add_comment',
        'workbench_feishu_read_configured_document', WIKI_LIST]);

    const calls = [];
    const vault = { lock: async (_credential, operation) => operation(), read: async () => record };
    const fetch = async (url, request) => {
        assert.equal(request.headers.Authorization, 'Bearer fixture');
        calls.push(url);
        return Response.json({ code: 0, data: url.includes('get_node') ?
            { node: { node_token: nodeToken, space_id: wikiRoot.spaceId, node_type: 'origin' } } :
            { items: [], has_more: false } });
    };
    const call = (name, args) => execute(snapshotFile, '--tools', [], { cwd: root, vault, fetch,
        input: { action: 'call', name, arguments: args } });
    assert.deepEqual(await call(WIKI_LIST, {}), { result: {
        rootNodeToken: nodeToken, parentNodeToken: nodeToken, nodes: [], nextPageToken: null
    } });
    const api = 'https://open.feishu.cn/open-apis/wiki/v2/spaces/';
    assert.deepEqual(calls, [api + 'get_node?token=' + nodeToken,
        api + wikiRoot.spaceId + '/nodes?parent_node_token=' + nodeToken + '&page_size=20']);
    await assert.rejects(call(WIKI_CREATE, { title: '新文档' }), /当前安装不支持此工具/);

    await activate({ id: 'feishu', host: 'claude', version: '3.2.0', config: { ...config, scopes: [...config.scopes, WIKI_CREATE_SCOPE] } });
    assert.ok(runInstalled().includes(WIKI_CREATE));
    record = { ...record, wikiRoot: null };
    const removed = await prepareInstalledRuntime(options);
    assert.deepEqual(removed.config, unbound.config);
    await activate({ id: 'feishu', host: 'codex', version: '3.2.0', config: removed.config });
    assert.equal(runInstalled().includes(WIKI_LIST), false);
    await assert.rejects(prepared.stage({ directory: await fs.mkdtemp(path.join(directory, 'stale-')) }), /重新预览接入/);
});

test('飞书缺陷接入按已核验账号选取包内映射并写入独立配置', async t => {
    const { root, userDataPath } = await fixture(t);
    const home = path.dirname(root);
    const local = path.join(home, '.local', 'bin');
    const catalogRoot = path.join(home, 'catalog');
    const mappingFile = path.join(catalogRoot, 'feishu-recipient-mapping.json');
    await fs.mkdir(local, { recursive: true });
    await fs.mkdir(catalogRoot);
    await fs.writeFile(path.join(local, 'meegle'), '#!/bin/sh\nprintf \'{"user_key":"fixture"}\\n\'\n', { mode: 0o700 });
    t.mock.method(os, 'homedir', () => home);
    let passes = false;
    let record = { appId: 'cli_fixture', appSecret: 'fixture-secret', revision: 'fixture' };
    const notifications = new DefectNotifications({ userDataPath, encryptedStorage: { readEncrypted: async () => record } });
    t.mock.method(notifications, 'appToken', async saved => {
        assert.equal(saved.appId, record.appId);
        assert.equal(saved.appSecret, record.appSecret);
        if (!passes) { throw new Error('fixture denial'); }
        return 'fixture-app-token';
    });
    const scope = {
        defectBinding: { context: async () => ({ dir: userDataPath }),
            projectCandidate: async () => ({ data: { host: 'project.feishu.cn' }, check() {} }) },
        defectNotifications: notifications
    };
    const options = { id: 'feishu-defect-agent', ctx: { root, host: 'codex', bindingVersion: '1.5.1' }, userDataPath, catalogRoot,
        skillSource: path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.5.0/SKILL.md'),
        services: { get: () => scope } };
    await assert.rejects(prepareInstalledRuntime(options), /消息应用鉴权未通过/);
    passes = true;
    const ready = await prepareInstalledRuntime(options);
    assert.equal(ready.config.actor, 'fixture');
    assert.equal(ready.config.mapping, null);
    assert.equal(ready.config.callbackUrl, DEFAULT_CALLBACK);
    const mapping = { version: 1, app_id: 'cli_fixture', actors: { fixture: { receive_id_type: 'open_id', receive_id: 'ou_imported' } } };
    record = { ...record, recipientMapping: mapping };
    const latest = { ...mapping, actors: {
        fixture: { receive_id_type: 'open_id', receive_id: 'ou_bundled' },
        colleague: { receive_id_type: 'open_id', receive_id: 'ou_colleague' }
    } };
    await fs.writeFile(mappingFile, JSON.stringify(latest));
    for (const host of ['codex', 'claude', 'dsh']) {
        const prepared = await prepareInstalledRuntime({ ...options, ctx: { ...options.ctx, host } });
        assert.deepEqual(prepared.config.mapping, { ...mapping, actors: { fixture: latest.actors.fixture } });
    }
    await fs.writeFile(mappingFile, JSON.stringify({ ...latest, actors: { colleague: latest.actors.colleague } }));
    assert.equal((await prepareInstalledRuntime(options)).config.mapping, null);
    await fs.writeFile(mappingFile, JSON.stringify({ ...latest, app_id: 'cli_other' }));
    assert.deepEqual((await prepareInstalledRuntime(options)).config.mapping, mapping);
    await fs.writeFile(mappingFile, JSON.stringify(latest));
    record = { ...record, callbackUrl: 'https://another.example/oauth/feishu/callback' };
    assert.deepEqual((await prepareInstalledRuntime(options)).config.mapping, mapping);
    await assert.rejects(ready.stage({ directory: await fs.mkdtemp(path.join(path.dirname(root), 'stale-')) }), /消息设置已变化/);
});

test('1.6.13 接入前核验收件人映射、工作树绑定和修复交付，缺项时说明配置位置', async t => {
    const { root, userDataPath } = await fixture(t);
    const home = path.dirname(root);
    const local = path.join(home, '.local', 'bin');
    const catalogRoot = path.join(home, 'catalog');
    await fs.mkdir(local, { recursive: true });
    await fs.mkdir(catalogRoot);
    await fs.writeFile(path.join(local, 'meegle'), '#!/bin/sh\nprintf \'{"user_key":"fixture"}\\n\'\n', { mode: 0o700 });
    t.mock.method(os, 'homedir', () => home);
    execFileSync('/usr/bin/git', ['init', '--quiet', '-b', 'work', root]);
    execFileSync('/usr/bin/git', ['-C', root, 'remote', 'add', 'origin', 'https://example.invalid/team/project.git']);
    await fs.mkdir(path.join(root, 'docs', 'defect-handoffs'), { recursive: true });
    let record = { appId: 'cli_fixture', appSecret: 'fixture-secret', revision: 'fixture' };
    const notifications = new DefectNotifications({ userDataPath, encryptedStorage: { readEncrypted: async () => record } });
    t.mock.method(notifications, 'appToken', async () => 'fixture-app-token');
    let binding = { host: 'project.feishu.cn', project_space: 'space', project_key: 'fixture', work_item_type: 'issue',
        repositories: [{ id: 'current', path: root }] };
    const scope = {
        defectBinding: { context: async () => ({ dir: userDataPath }),
            projectCandidate: async () => ({ data: binding, check() {} }) },
        defectNotifications: notifications
    };
    const options = { id: 'feishu-defect-agent', ctx: { root, host: 'codex', bindingVersion: '1.6.13' }, userDataPath, catalogRoot,
        skillSource: path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent-1.6.13/SKILL.md'),
        services: { get: () => scope } };
    await assert.rejects(prepareInstalledRuntime(options), /收件人映射/);
    const legacy = await prepareInstalledRuntime({ ...options, ctx: { ...options.ctx, bindingVersion: '1.6.12' } });
    assert.equal(legacy.config.mapping, null);

    record = { ...record, recipientMapping: { version: 1, app_id: 'cli_fixture',
        actors: { fixture: { receive_id_type: 'open_id', receive_id: 'ou_fixture' } } } };
    assert.equal((await prepareInstalledRuntime(options)).config.mapping.actors.fixture.receive_id, 'ou_fixture');

    const delivery = Object.fromEntries(['validate', 'commit', 'push', 'publish', 'verify'].map(phase => [phase, [process.execPath]]));
    const { commit, ...partial } = delivery;
    binding = { ...binding, repositories: [{ id: 'current', path: root, delivery: partial }] };
    assert.ok(await prepareInstalledRuntime(options));
    binding = { ...binding, repositories: [{ id: 'current', path: root, delivery: { ...partial, commit: [] } }] };
    await assert.rejects(prepareInstalledRuntime(options), /修复交付的提交阶段命令格式无效/);
    binding = { ...binding, repositories: [{ id: 'current', path: root, delivery: { ...delivery, publish: [path.join(home, 'missing-publish')] } }] };
    await assert.rejects(prepareInstalledRuntime(options), /修复交付的发布阶段程序不可用/);
    binding = { ...binding, repositories: [{ id: 'current', path: root, delivery: { ...delivery, publish: ['missing-on-host-path'] } }] };
    assert.ok(await prepareInstalledRuntime(options));
    binding = { ...binding, repositories: [{ id: 'current', path: path.join(home, 'elsewhere') }] };
    await assert.rejects(prepareInstalledRuntime(options), /工作树与「项目配置」的仓库绑定不匹配/);
});

test('飞书缺陷 MCP 串行提问，取消后按回执恢复，完成前不向 Agent 返回问题', { timeout: 5000 }, async t => {
    const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.writeFile(script, `let stage = 0;
        export function main(args, { runtimeInput: input }) {
            if (args[0] === 'start') return { ready: false, status: 'awaiting_input', preparation_id: 'draft', next_question: { question: 'branch' } };
            if (Object.hasOwn(input, 'answer')) {
                const expected = stage === 0 ? ['sources', 'first', ['https://example.test/link']] : ['mode', 'second', 'triage'];
                if (JSON.stringify([input.answer.field, input.answer.question_id, input.answer.value]) !== JSON.stringify(expected)) throw Error('unexpected answer');
                stage++;
            }
            if (stage === 2) return { ready: true, preparation_id: 'draft' };
            const next_question = stage === 0 ? { field: 'sources', question_id: 'first', question: '链接？' }
                : { field: 'mode', question_id: 'second', question: '模式？', options: [{ label: '仅排查', value: 'triage' }] };
            return { ready: false, preparation_id: 'draft', next_question };
        }`);
    await activate({ id: 'feishu-defect-agent', version: '1.5.0', host: 'codex', config: { installDataPath, cli: 'fixture' } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root });
    t.after(async () => { input.end(); await server; lines.close(); });
    const next = async () => JSON.parse((await messages.next()).value[0]);
    const request = data => input.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
    const initialize = (id, capabilities) => request({ id, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities } });
    const tool = (id, args = {}) => request({ id, method: 'tools/call', params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
    initialize(1, {});
    assert.equal((await next()).id, 1);
    tool(2);
    assert.deepEqual((await next()).result.structuredContent, { ready: false, status: 'paused', preparation_id: 'draft', reason: 'unavailable' });
    initialize(3, { elicitation: { form: {} } });
    assert.equal((await next()).id, 3);
    request({ id: 4, method: 'tools/list' });
    assert.equal((await next()).result.tools[0].name, 'workbench_feishu_defect_prepare');
    tool(5, { preparation_id: 'draft' });
    const first = await next();
    assert.equal(first.method, 'elicitation/create');
    assert.equal(first.params.message, '链接？');
    assert.deepEqual(Object.keys(first.params.requestedSchema.properties), ['answer']);
    tool(6);
    assert.equal((await next()).result.isError, true);
    request({ id: first.id, result: { action: 'accept', content: { answer: 'https://example.test/link' } } });
    const second = await next();
    assert.equal(second.params.message, '模式？');
    request({ id: second.id, result: { action: 'cancel' } });
    assert.deepEqual((await next()).result.structuredContent, { ready: false, status: 'paused', preparation_id: 'draft', reason: 'cancelled' });
    tool(7, { preparation_id: 'draft' });
    const resumed = await next();
    assert.equal(resumed.params.message, '模式？');
    request({ id: resumed.id, result: { action: 'accept', content: { answer: '仅排查' } } });
    assert.deepEqual((await next()).result.structuredContent, { ready: true, preparation_id: 'draft' });
    tool(8, { resume: true });
    const unsupported = await next();
    assert.equal(unsupported.result.isError, true);
    assert.match(unsupported.result.content[0].text, /需要原准备编号/);
    await assert.rejects(execute(snapshotFile, '--defect', ['prepare'], { cwd: root }), /通过当前宿主/);
    assert.deepEqual(JSON.parse(JSON.stringify(await execute(snapshotFile, '--defect', ['start'], { cwd: root }))),
        { ready: false, status: 'awaiting_input', preparation_id: 'draft' });
});

test('飞书缺陷 MCP 可按已有答复选择或改填，从超时准备直接续接', { timeout: 5000 }, async t => {
    const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.writeFile(script, `export function main(_args, { runtimeInput: input }) {
        const preparation_id = 'saved-draft';
        if (!Object.keys(input).length) return { ready: false, status: 'resume_available', preparation_id };
        if (input.answer) return { ready: true, preparation_id, answer: input.answer.value };
        if (input.resume !== true && input.preparation_id !== preparation_id) throw Error('unexpected input');
        return { ready: false, preparation_id, next_question: { field: 'qa', question_id: 'qa-id', question: '通知群？',
            options: [{ label: '沿用已填写的 oc_saved', value: 'oc_saved' }] } };
    }`);
    await activate({ id: 'feishu-defect-agent', version: '1.6.0', host: 'claude', config: { installDataPath, cli: 'fixture' } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root, questionTimeoutMs: 150 });
    t.after(async () => { input.end(); await server; lines.close(); });
    const next = async () => JSON.parse((await messages.next()).value[0]);
    const request = item => input.write(JSON.stringify({ jsonrpc: '2.0', ...item }) + '\n');
    const tool = (id, args) => request({ id, method: 'tools/call', params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
    const respond = (ask, answer) => request({ id: ask.id, result: { action: 'accept', content: { answer } } });
    request({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } } } });
    await next();

    tool(2, {});
    const continueQuestion = await next();
    assert.deepEqual(continueQuestion.params.requestedSchema.properties.answer.enum, ['继续上次准备', '开始新任务']);
    respond(continueQuestion, '继续上次准备');
    const timedOut = await next();
    assert.equal(timedOut.params.message, '通知群？');
    assert.equal((await next()).method, 'notifications/cancelled');
    assert.equal((await next()).result.structuredContent.reason, 'timeout');

    tool(3, { resume: true });
    const useSaved = await next();
    const labels = ['沿用已填写的 oc_saved', '手动填写新值'];
    assert.deepEqual(useSaved.params.requestedSchema.properties.answer.enum, labels);
    respond(useSaved, labels[0]);
    assert.equal((await next()).result.structuredContent.answer, 'oc_saved');

    tool(4, { resume: true });
    respond(await next(), labels[1]);
    const custom = await next();
    assert.equal(custom.params.message, '通知群？');
    assert.equal(custom.params.requestedSchema.properties.answer.enum, undefined);
    respond(custom, 'oc_new');
    assert.equal((await next()).result.structuredContent.answer, 'oc_new');
});

test('飞书缺陷 MCP 原生提问取消后可在会话逐项回答，保留原准备和已确认选择', { timeout: 5000 }, async t => {
    const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.writeFile(script, `let stage = 0;
        export function main(_args, { runtimeInput: input }) {
            const preparation_id = 'saved-draft';
            if (!Object.keys(input).length) return { ready: false, status: 'resume_available', preparation_id };
            if (input.new_preparation) stage = 0;
            let feedback;
            if (input.answer) {
                if (input.preparation_id !== preparation_id) throw Error('wrong draft');
                const expected = stage === 0 ? ['sources', 'source-id', ['https://example.test/issue']] : ['mode', 'mode-id', 'triage'];
                if (JSON.stringify([input.answer.field, input.answer.question_id, input.answer.value]) === JSON.stringify(expected)) stage++;
                else feedback = '请只回答当前这一项。';
            }
            const base = { preparation_id, ready: stage === 2 };
            if (stage === 2) return base;
            const next_question = stage === 0 ? { field: 'sources', question_id: 'source-id', question: '缺陷链接？' }
                : { field: 'mode', question_id: 'mode-id', question: '任务模式？', options: [{ label: '仅排查', value: 'triage' }] };
            return { ...base, next_question, feedback };
        }`);
    await activate({ id: 'feishu-defect-agent', version: '1.6.1', host: 'codex', config: { installDataPath, cli: 'fixture' } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root });
    t.after(async () => { input.end(); await server; lines.close(); });
    const next = async () => JSON.parse((await messages.next()).value[0]);
    const request = data => input.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
    const tool = (id, args = {}) => request({ id, method: 'tools/call', params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
    const reply = (id, value) => tool(id, { preparation_id: 'saved-draft', answer: value });
    const initialize = (id, capabilities) => request({ id, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities } });
    initialize(1, { elicitation: { form: {} } });
    assert.equal((await next()).id, 1);
    request({ id: 2, method: 'tools/list' });
    assert.ok((await next()).result.tools[0].inputSchema.properties.answer);

    tool(3, { resume: true });
    const prompt = await next();
    assert.equal(prompt.method, 'elicitation/create');
    assert.equal(prompt.params.message, '缺陷链接？');
    request({ id: prompt.id, result: { action: 'cancel' } });
    const cancelled = (await next()).result.structuredContent;
    assert.deepEqual(cancelled, { ready: false, status: 'paused', preparation_id: 'saved-draft', reason: 'cancelled',
        next_question: { field: 'sources', question_id: 'source-id', question: '缺陷链接？' } });

    reply(4, { field: 'sources', question_id: 'stale', value: ['https://example.test/issue'] });
    const stale = (await next()).result.structuredContent;
    assert.equal(stale.feedback, '请只回答当前这一项。');
    assert.deepEqual(stale.next_question, cancelled.next_question);
    reply(5, { field: 'sources', question_id: 'source-id', value: ['https://example.test/issue'] });
    const nextQuestion = (await next()).result.structuredContent;
    assert.equal(nextQuestion.preparation_id, cancelled.preparation_id);
    assert.equal(nextQuestion.reason, 'conversation_input_required');
    assert.deepEqual(nextQuestion.next_question, { field: 'mode', question_id: 'mode-id', question: '任务模式？',
        options: [{ label: '仅排查', value: 'triage' }] });
    reply(6, { field: 'mode', question_id: 'mode-id', value: 'triage' });
    assert.deepEqual((await next()).result.structuredContent, { ready: true, preparation_id: 'saved-draft' });

    tool(7, { new_preparation: true });
    assert.equal((await next()).method, 'elicitation/create');
    request({ method: 'notifications/cancelled', params: { requestId: 7 } });
    assert.equal((await next()).method, 'notifications/cancelled');
    assert.deepEqual((await next()).result.structuredContent, {
        ready: false, status: 'paused', preparation_id: 'saved-draft', reason: 'cancelled'
    });

    initialize(8, {});
    assert.equal((await next()).id, 8);
    tool(9);
    const unavailable = (await next()).result.structuredContent;
    assert.equal(unavailable.reason, 'unavailable');
    assert.equal(unavailable.next_question.field, 'continuation');
    reply(10, { field: 'continuation', question_id: unavailable.next_question.question_id, value: 'resume' });
    assert.deepEqual((await next()).result.structuredContent.next_question, cancelled.next_question);
});

test('Codex 飞书缺陷 MCP 从第一次调用起在对话逐项收集，保留同一准备记录', { timeout: 5000 }, async t => {
    const source = 'https://project.feishu.cn/space/issueView/view1';
    const modeQuestion = { field: 'mode', question_id: 'mode-id', question: '任务模式？',
        options: [{ label: '仅排查', value: 'triage' }, { label: '直接修复', value: 'repair' }] };
    const blocked = { ready: false, status: 'blocked', reason: 'delivery_adapter_required',
        preparation_id: 'fresh-draft', next_question: { ...modeQuestion, question_id: 'blocked-mode-id' } };
    for (const capabilities of [{}, { elicitation: { form: {} } }]) {
        await t.test(capabilities.elicitation ? '客户端声明支持原生提问' : '客户端未声明原生提问', async t => {
            const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
            execFileSync('/usr/bin/git', ['init', '--quiet', root]);
            const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
            await fs.mkdir(path.dirname(script), { recursive: true });
            await fs.writeFile(script, `let draft = 'old-draft';
                export function main(_args, { runtimeInput: input }) {
                    if (!Object.keys(input).length) return { ready: false, status: 'resume_available', preparation_id: draft };
                    if (input.new_preparation) {
                        if (Object.hasOwn(input, 'skip_prior_choices')) {
                            if (input.skip_prior_choices !== true) throw Error('wrong history selection');
                            draft = input.sources?.[0] === ${JSON.stringify(source)} ? 'no-history-with-source' : 'no-history';
                            return { ready: false, preparation_id: draft, next_question: ${JSON.stringify(modeQuestion)} };
                        }
                        if (input.sources?.[0] !== ${JSON.stringify(source)}) throw Error('missing confirmed choice');
                        draft = 'fresh-draft';
                    } else if (input.preparation_id !== draft && !input.resume) throw Error('wrong draft');
                    if (input.answer?.field === 'mode' && input.answer.question_id === 'mode-id') {
                        if (input.answer.value === 'repair') return ${JSON.stringify(blocked)};
                        if (input.answer.value === 'triage') return { ready: true, preparation_id: draft };
                    }
                    const feedback = input.answer ? '请只回答当前这一项。' : undefined;
                    return { ready: false, preparation_id: draft, feedback, next_question: ${JSON.stringify(modeQuestion)} };
                }`);
            await activate({ id: 'feishu-defect-agent', version: '1.6.2', host: 'codex', config: { installDataPath, cli: 'fixture' } });
            const input = new PassThrough();
            const output = new PassThrough();
            const lines = createInterface({ input: output });
            const messages = on(lines, 'line');
            const server = serveMcp(snapshotFile, input, output, { cwd: root });
            t.after(async () => { input.end(); await server; lines.close(); });
            let lastId = 0;
            const call = async (method, params) => {
                const id = ++lastId;
                input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
                const response = JSON.parse((await messages.next()).value[0]);
                assert.equal(response.id, id, '应直接响应请求，无原生提问消息');
                return response.result;
            };
            const tool = args => call('tools/call', { name: 'workbench_feishu_defect_prepare', arguments: args });
            const reply = (question_id, value) => tool({ preparation_id: 'fresh-draft', answer: { field: 'mode', question_id, value } });
            await call('initialize', { protocolVersion: '2025-11-25', capabilities });
            const { tools } = await call('tools/list');
            assert.ok(tools[0].inputSchema.properties.answer);
            assert.ok(tools[0].inputSchema.properties.skip_prior_choices);

            const continuation = (await tool({})).structuredContent;
            assert.equal(continuation.reason, 'conversation_input_required');
            assert.equal(continuation.preparation_id, 'old-draft');
            assert.equal(continuation.next_question.field, 'continuation');
            const started = (await tool({ new_preparation: true, choices: { sources: [source] } })).structuredContent;
            assert.deepEqual(started, { ready: false, status: 'paused', reason: 'conversation_input_required',
                preparation_id: 'fresh-draft', next_question: modeQuestion });
            assert.deepEqual((await tool({ resume: true })).structuredContent, started);
            assert.deepEqual((await reply('stale-id', 'repair')).structuredContent, { ...started, feedback: '请只回答当前这一项。' });
            assert.equal((await reply('mode-id', { mode: 'repair' })).isError, true);
            assert.deepEqual((await reply('mode-id', 'repair')).structuredContent, blocked);
            assert.deepEqual((await reply('mode-id', 'triage')).structuredContent, { ready: true, preparation_id: 'fresh-draft' });

            for (const args of [
                { skip_prior_choices: true },
                { new_preparation: true, skip_prior_choices: false },
                { new_preparation: false, skip_prior_choices: true },
                { preparation_id: 'fresh-draft', skip_prior_choices: true },
                { new_preparation: true, resume: true, skip_prior_choices: true }
            ]) {
                assert.equal((await tool(args)).isError, true);
            }
            assert.equal((await tool({ new_preparation: true, skip_prior_choices: true })).structuredContent.preparation_id, 'no-history');
            assert.equal((await tool({ new_preparation: true, skip_prior_choices: true, choices: { sources: [source] } }))
                .structuredContent.preparation_id, 'no-history-with-source');
        });
    }
});

test('Claude 飞书缺陷预检就绪后直接启动，复查缺项时沿用准备编号逐项提问', { timeout: 5000 }, async t => {
    const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.writeFile(script, `
        let starts = 0;
        let changed = false;
        export function main([command], { runtimeInput: input }) {
            const id = input.preparation_id ?? 'original';
            if (!['original', 'recheck'].includes(id)) throw Error('wrong preparation');
            const ready = { ready: true, status: 'ready', preparation_id: id };
            const pending = { ready: false, status: 'awaiting_input', preparation_id: id,
                next_question: { field: 'qa', question_id: 'qa-id', question: '请选择通知群。',
                    options: [{ label: '沿用上次通知群', value: 'oc_group' }] } };
            if (command === 'prepare') {
                if (changed && input.answer?.value === 'oc_group' && input.answer.question_id === 'qa-id') changed = false;
                return changed ? pending : ready;
            }
            if (command !== 'start' || input.confirmed !== true || !input.preparation_id) throw Error('wrong startup call');
            starts++;
            if (id === 'recheck' && starts === 2) {
                changed = true;
                return pending;
            }
            return { status: 'awaiting_target', run_id: id + '-run', goal_objective: 'fixture objective', starts };
        }`);
    await activate({ id: 'feishu-defect-agent', version: '1.6.9', host: 'claude', config: { installDataPath, cli: 'fixture' } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root });
    t.after(async () => { input.end(); await server; lines.close(); });
    const send = body => input.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n');
    const next = async () => JSON.parse((await messages.next()).value[0]);
    const tool = (id, args) => send({ id, method: 'tools/call', params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } } } });
    assert.equal((await next()).result.serverInfo.version, '1.6.9');
    tool(2, {});
    const started = await next();
    assert.equal(started.id, 2);
    assert.deepEqual(started.result.structuredContent, { status: 'awaiting_target', run_id: 'original-run', goal_objective: 'fixture objective', starts: 1 });

    tool(3, { preparation_id: 'recheck' });
    const question = await next();
    assert.equal(question.method, 'elicitation/create');
    assert.equal(question.params.message, '请选择通知群。');
    send({ id: question.id, result: { action: 'accept', content: { answer: '沿用上次通知群' } } });
    const resumed = await next();
    assert.equal(resumed.id, 3);
    assert.equal(resumed.result.structuredContent.run_id, 'recheck-run');
    assert.equal(resumed.result.structuredContent.starts, 3);
});

test('Codex 飞书缺陷 1.6.3 按原生提问结果续接同一准备记录', { timeout: 5000 }, async t => {
    const branch = { field: 'repository.branch', question_id: 'branch-id', question: '工作分支？',
        options: [{ label: '使用当前分支 main', value: 'main' }] };
    const qa = { field: 'qa', question_id: 'qa-id', question: '通知群？' };
    const prepared = { ready: true, status: 'ready', preparation_id: 'resume-draft' };
    const outcomes = [
        { name: '原生提问成功' },
        { name: '客户端未声明提问能力', fallback: 'unavailable', noCapability: true },
        { name: '宿主拒绝提问请求', fallback: 'unavailable', error: { code: -32601, message: 'blocked' } },
        { name: '原生提问超时', fallback: 'timeout' },
        { name: '来源未区分的提问取消', fallback: 'elicitation_interrupted', action: 'cancel' },
        { name: '宿主仅取消原生提问', fallback: 'elicitation_interrupted', cancelQuestion: true },
        { name: '宿主拒绝提问且未标明原因', fallback: 'elicitation_interrupted', action: 'decline' },
        { name: '取消工具调用', fallback: 'cancelled', cancelCall: true }
    ];
    for (const outcome of outcomes) {
        await t.test(outcome.name, async t => {
            const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
            execFileSync('/usr/bin/git', ['init', '--quiet', root]);
            const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
            await fs.mkdir(path.dirname(script), { recursive: true });
            await fs.writeFile(script, `let confirmedBranch;
                const pending = next_question => ({ ready: false, status: 'awaiting_input', preparation_id: 'resume-draft', next_question });
                export function main(_args, { runtimeInput: input }) {
                    if (input.new_preparation) {
                        if (input.mode !== 'repair' || input.skip_prior_choices !== true) throw Error('missing confirmed choices');
                        return pending(${JSON.stringify(branch)});
                    }
                    if (input.preparation_id !== 'resume-draft') throw Error('wrong draft');
                    const { field, question_id, value } = input.answer;
                    if (field === 'repository.branch' && question_id === 'branch-id' && value === 'main') {
                        confirmedBranch = value;
                        return pending(${JSON.stringify(qa)});
                    }
                    if (field === 'qa' && question_id === 'qa-id' && value === 'oc_qa' && confirmedBranch === 'main') {
                        return ${JSON.stringify(prepared)};
                    }
                    throw Error('wrong answer');
                }`);
            await activate({ id: 'feishu-defect-agent', version: '1.6.3', host: 'codex', config: { installDataPath, cli: 'fixture' } });
            const input = new PassThrough();
            const output = new PassThrough();
            const lines = createInterface({ input: output });
            const messages = on(lines, 'line');
            const questionTimeoutMs = outcome.fallback === 'timeout' ? 30 : 2000;
            const server = serveMcp(snapshotFile, input, output, { cwd: root, questionTimeoutMs });
            t.after(async () => { input.end(); await server; lines.close(); });
            const next = async () => JSON.parse((await messages.next()).value[0]);
            const request = data => input.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
            const tool = (id, args) => request({ id, method: 'tools/call',
                params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
            const reply = async id => {
                const message = await next();
                assert.equal(message.id, id, '应直接返回当前工具调用的回执');
                return message.result.structuredContent;
            };
            const capabilities = outcome.noCapability ? {} : { elicitation: { form: {} } };
            request({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities } });
            assert.equal((await next()).id, 1);
            request({ id: 2, method: 'tools/list' });
            const [definition] = (await next()).result.tools;
            assert.ok(definition.inputSchema.properties.answer);
            assert.ok(definition.inputSchema.properties.skip_prior_choices);

            tool(3, { new_preparation: true, skip_prior_choices: true, choices: { mode: 'repair' } });
            let pending = branch;
            if (!outcome.noCapability) {
                const firstPrompt = await next();
                assert.equal(firstPrompt.method, 'elicitation/create');
                assert.equal(firstPrompt.params.message, branch.question);
                request({ id: firstPrompt.id, result: { action: 'accept', content: { answer: branch.options[0].label } } });
                const secondPrompt = await next();
                assert.equal(secondPrompt.method, 'elicitation/create');
                assert.equal(secondPrompt.params.message, qa.question);
                pending = qa;
                if (!outcome.fallback) {
                    request({ id: secondPrompt.id, result: { action: 'accept', content: { answer: 'oc_qa' } } });
                    assert.deepEqual(await reply(3), prepared);
                    return;
                }
                if (outcome.error) {
                    request({ id: secondPrompt.id, error: outcome.error });
                } else if (outcome.action) {
                    request({ id: secondPrompt.id, result: { action: outcome.action } });
                } else if (outcome.cancelQuestion) {
                    request({ method: 'notifications/cancelled', params: { requestId: secondPrompt.id } });
                } else {
                    if (outcome.cancelCall) { request({ method: 'notifications/cancelled', params: { requestId: 3 } }); }
                    const cancellation = await next();
                    assert.equal(cancellation.method, 'notifications/cancelled');
                    assert.equal(cancellation.params.requestId, secondPrompt.id);
                    assert.equal(cancellation.params.reason, outcome.fallback);
                }
            }
            const paused = { ready: false, status: 'paused', preparation_id: 'resume-draft', reason: outcome.fallback };
            if (outcome.fallback === 'cancelled') {
                assert.deepEqual(await reply(3), paused);
                return;
            }
            assert.deepEqual(await reply(3), { ...paused, next_question: pending });
            const answer = (id, question, value) => tool(id, { preparation_id: paused.preparation_id,
                answer: { field: question.field, question_id: question.question_id, value } });
            let id = 4;
            if (pending === branch) {
                answer(id, branch, 'main');
                assert.deepEqual(await reply(id++), { ...paused, reason: 'conversation_input_required', next_question: qa });
            }
            answer(id, qa, 'oc_qa');
            assert.deepEqual(await reply(id), prepared);
        });
    }
});

test('Codex 飞书缺陷 1.6.4 可在宿主逐项提问，默认仍通过 MCP 提问', { timeout: 5000 }, async t => {
    const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
    execFileSync('/usr/bin/git', ['init', '--quiet', root]);
    const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
    await fs.mkdir(path.dirname(script), { recursive: true });
    const sources = { field: 'sources', question_id: 'source-id', question: '缺陷链接？' };
    const qa = { field: 'qa', question_id: 'qa-id', question: '通知群？' };
    await fs.writeFile(script, `export function main(_args, { runtimeInput: input }) {
        if (Object.hasOwn(input, 'ask_in_host')) throw Error('unexpected transport-only option');
        if (!Object.keys(input).length) return { status: 'resume_available', preparation_id: 'old-draft' };
        if (input.new_preparation && (input.mode !== 'repair' || input.skip_prior_choices !== true)) throw Error('missing new choices');
        const preparation_id = input.new_preparation ? 'new-draft' : input.preparation_id;
        const next_question = input.answer ? ${JSON.stringify(qa)} : ${JSON.stringify(sources)};
        return { ready: false, preparation_id, next_question };
    }`);
    await activate({ id: 'feishu-defect-agent', version: '1.6.4', host: 'codex', config: { installDataPath, cli: 'fixture' } });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const messages = on(lines, 'line');
    const server = serveMcp(snapshotFile, input, output, { cwd: root });
    t.after(async () => { input.end(); await server; lines.close(); });
    const next = async () => JSON.parse((await messages.next()).value[0]);
    const request = data => input.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
    const tool = (id, args) => request({ id, method: 'tools/call',
        params: { name: 'workbench_feishu_defect_prepare', arguments: args } });
    const reply = async id => {
        const message = await next();
        assert.equal(message.id, id, '应直接返回当前工具调用的回执');
        return message.result;
    };
    const prompt = (preparation_id, next_question) => ({
        ready: false, status: 'paused', reason: 'conversation_input_required', preparation_id, next_question
    });
    request({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } } } });
    assert.equal((await next()).id, 1);
    request({ id: 2, method: 'tools/list' });
    assert.deepEqual((await reply(2)).tools[0].inputSchema.properties.ask_in_host.enum, [true]);

    tool(3, { ask_in_host: true });
    const continuation = (await reply(3)).structuredContent;
    assert.equal(continuation.preparation_id, 'old-draft');
    assert.equal(continuation.next_question.field, 'continuation');
    tool(4, { preparation_id: continuation.preparation_id,
        answer: { field: 'continuation', question_id: continuation.next_question.question_id, value: 'resume' } });
    assert.deepEqual((await reply(4)).structuredContent, prompt('old-draft', sources));
    tool(5, { preparation_id: 'old-draft', ask_in_host: true });
    assert.deepEqual((await reply(5)).structuredContent, prompt('old-draft', sources));
    tool(6, { ask_in_host: true, new_preparation: true, skip_prior_choices: true, choices: { mode: 'repair' } });
    assert.deepEqual((await reply(6)).structuredContent, prompt('new-draft', sources));
    tool(7, { preparation_id: 'new-draft', ask_in_host: true,
        answer: { field: 'sources', question_id: 'source-id', value: ['https://example.test/issue'] } });
    assert.deepEqual((await reply(7)).structuredContent, prompt('new-draft', qa));
    tool(8, { ask_in_host: false });
    assert.equal((await reply(8)).isError, true);

    tool(9, { preparation_id: 'old-draft' });
    const mcpPrompt = await next();
    assert.equal(mcpPrompt.method, 'elicitation/create');
    assert.equal(mcpPrompt.params.message, sources.question);
    request({ id: mcpPrompt.id, error: { code: -32601, message: 'unavailable' } });
    assert.deepEqual((await reply(9)).structuredContent, { ...prompt('old-draft', sources), reason: 'unavailable' });
});

test('Codex 飞书缺陷 1.6.11 逐项交接 Ask，提问中断后保留原准备', { timeout: 5000 }, async t => {
    const preparationId = 'delivery-draft';
    const branch = { field: 'repository.branch', question_id: 'branch-id', question: '本轮使用哪个工作分支？',
        options: [{ label: '使用当前分支 main', value: 'main' }] };
    const delivery = { field: 'delivery', question_id: 'delivery-id', question: '当前项目缺少可用的修复交付入口，本轮怎么处理？',
        options: [{ label: '暂存本轮，交付可用后继续', value: 'pause' }, { label: '本轮改为仅排查', value: 'triage' }] };
    const cases = [
        { name: '明确由 Codex 原生 Ask 提问', native: true, reason: 'conversation_input_required' },
        { name: 'MCP 客户端无法提问', noCapability: true, reason: 'unavailable' },
        { name: 'MCP 提问超时', reason: 'timeout' },
        { name: 'MCP 用户拒绝或宿主拦截', action: 'decline', reason: 'elicitation_interrupted' },
        { name: 'MCP 表单取消', action: 'cancel', reason: 'elicitation_interrupted' }
    ];
    for (const outcome of cases) {
        await t.test(outcome.name, async t => {
            const { root, directory, snapshotFile, installDataPath, activate } = await fixture(t);
            execFileSync('/usr/bin/git', ['init', '--quiet', root]);
            const script = path.join(directory, 'skill', 'scripts', 'defects.mjs');
            await fs.mkdir(path.dirname(script), { recursive: true });
            await fs.writeFile(script, `const preparation_id = ${JSON.stringify(preparationId)};
                const branch = ${JSON.stringify(branch)};
                const delivery = ${JSON.stringify(delivery)};
                let next_question = branch;
                export function main([command], { runtimeInput: input }) {
                    if (command !== 'prepare' || input.preparation_id !== preparation_id || Object.hasOwn(input, 'ask_in_host')) {
                        throw Error('wrong preparation request');
                    }
                    if (input.answer) {
                        const { field, question_id, value } = input.answer;
                        if (field !== next_question.field || question_id !== next_question.question_id ||
                            !next_question.options.some(option => option.value === value)) throw Error('wrong answer');
                        if (field === 'repository.branch') next_question = delivery;
                        else if (value === 'pause') return { ready: false, status: 'paused', reason: 'delivery_unavailable', preparation_id };
                        else return { ready: true, status: 'ready', preparation_id, selection: { mode: 'triage' } };
                    }
                    return { ready: false, status: 'awaiting_input', preparation_id, next_question };
                }`);
            await activate({ id: 'feishu-defect-agent', version: '1.6.11', host: 'codex', config: { installDataPath, cli: 'fixture' } });
            const input = new PassThrough();
            const output = new PassThrough();
            const lines = createInterface({ input: output });
            const messages = on(lines, 'line');
            const questionTimeoutMs = outcome.reason === 'timeout' ? 100 : 2000;
            const server = serveMcp(snapshotFile, input, output, { cwd: root, questionTimeoutMs });
            t.after(async () => { input.end(); await server; lines.close(); });
            const next = async () => JSON.parse((await messages.next()).value[0]);
            const send = request => input.write(JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n');
            const tool = (id, args) => send({ id, method: 'tools/call',
                params: { name: 'workbench_feishu_defect_prepare', arguments: { preparation_id: preparationId, ...args } } });
            const reply = async id => {
                const response = await next();
                assert.equal(response.id, id);
                return response.result;
            };
            const assertQuestion = async (id, question, reason = 'conversation_input_required') => {
                const result = (await reply(id)).structuredContent;
                assert.equal(result.ready, false);
                assert.equal(result.status, 'awaiting_input');
                assert.equal(result.reason, reason);
                assert.equal(result.next_action, 'ask_user');
                assert.match(result.instruction, /原生 Ask.*原样.*等待答复/);
                assert.equal(result.preparation_id, preparationId);
                assert.deepEqual(result.next_question, question);
            };
            const answer = (question, value) => ({ field: question.field, question_id: question.question_id, value });
            send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25',
                capabilities: outcome.noCapability ? {} : { elicitation: { form: {} } } } });
            assert.equal((await reply(1)).serverInfo.version, '1.6.11');

            tool(2, outcome.native ? { ask_in_host: true } : {});
            if (!outcome.native && !outcome.noCapability) {
                const prompt = await next();
                assert.equal(prompt.method, 'elicitation/create');
                assert.equal(prompt.params.message, branch.question);
                if (outcome.action) send({ id: prompt.id, result: { action: outcome.action } });
                else {
                    const cancellation = await next();
                    assert.equal(cancellation.method, 'notifications/cancelled');
                    assert.deepEqual(cancellation.params, { requestId: prompt.id, reason: 'timeout' });
                }
            }
            if (outcome.action) {
                const result = (await reply(2)).structuredContent;
                assert.equal(result.status, 'paused');
                assert.equal(result.reason, 'elicitation_interrupted');
                assert.equal(result.next_action, 'wait_for_user');
                assert.equal(result.preparation_id, preparationId);
                assert.equal(result.next_question, undefined);
                tool(3, { ask_in_host: true });
                await assertQuestion(3, branch);
            } else await assertQuestion(2, branch, outcome.reason);

            tool(4, { ask_in_host: true, answer: answer(branch, 'main') });
            await assertQuestion(4, delivery);
            tool(5, { ask_in_host: true, answer: { ...answer(delivery, 'triage'), question_id: branch.question_id } });
            assert.equal((await reply(5)).isError, true);
            tool(6, { ask_in_host: true, answer: answer(delivery, 'triage'), choices: { mode: 'repair' } });
            assert.equal((await reply(6)).isError, true);
            tool(7, { ask_in_host: true, answer: answer(delivery, 'pause') });
            const paused = (await reply(7)).structuredContent;
            assert.equal(paused.status, 'paused');
            assert.equal(paused.reason, 'delivery_unavailable');
            assert.equal(paused.preparation_id, preparationId);
            assert.equal(paused.next_question, undefined);

            tool(8, { ask_in_host: true });
            await assertQuestion(8, delivery);
            tool(9, { ask_in_host: true, answer: answer(delivery, 'triage') });
            const triage = (await reply(9)).structuredContent;
            assert.equal(triage.status, 'ready');
            assert.equal(triage.preparation_id, preparationId);
            assert.equal(triage.selection.mode, 'triage');
        });
    }
});

test('取消最后一项的预检时保留准备编号并暂缓启动', async () => {
    const abort = new AbortController();
    const answer = { field: 'sources', question_id: 'current', value: ['https://project.feishu.cn/space/issueView/view1'] };
    const pending = guideStartup({ preparation_id: 'draft', answer }, async input => {
        assert.deepEqual(input, { preparation_id: 'draft', answer });
        abort.abort();
        return { ready: true, preparation_id: 'draft' };
    }, () => assert.fail('对话续接不应重新打开原生提问'), abort.signal, { conversationFallback: true });
    assert.deepEqual(await pending, { ready: false, status: 'paused', preparation_id: 'draft', reason: 'cancelled' });
});

test('收件人映射重复核验失败时暂停并可续接同一准备记录', async () => {
    const { nextStartupQuestion } = await import('../src/capabilities/skills/feishu-defect-agent-1.5.0/scripts/lib/startup-questions.mjs');
    const mappingQuestion = nextStartupQuestion([{ code: 'ACTOR_NOTIFICATION_REQUIRED' }]);
    const preparationId = 'draft-recipient';
    const blocked = questionId => ({
        ready: false, status: 'awaiting_input', preparation_id: preparationId,
        next_question: { ...mappingQuestion, question_id: questionId }
    });
    const requests = [];
    const paused = await guideStartup({}, input => {
        requests.push(input);
        return blocked(input.answer ? 'new-question-id' : 'first-question-id');
    }, question => {
        assert.equal(question.question_id, 'first-question-id');
        return { value: true };
    });
    assert.deepEqual(requests, [{}, {
        preparation_id: preparationId, answer: { field: 'retry', question_id: 'first-question-id', value: true }
    }]);
    assert.equal(paused.ready, false);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.reason, 'recipient_mapping_unresolved');
    assert.equal(paused.preparation_id, preparationId);
    assert.match(paused.message, /随工作台版本同步/);

    const ready = { ready: true, status: 'ready', preparation_id: preparationId };
    const resumed = await guideStartup({ preparation_id: paused.preparation_id }, input => {
        assert.equal(input.preparation_id, preparationId);
        if (!input.answer) { return blocked('new-question-id'); }
        assert.deepEqual(input.answer, { field: 'retry', question_id: 'new-question-id', value: true });
        return ready;
    }, () => ({ value: true }));
    assert.deepEqual(resumed, ready);
});

test('独立工具调用按安装引用轮换文档授权，CV MCP 仅返回对应目标的动态请求头', async t => {
    const { root, snapshotFile, userDataPath, activate } = await fixture(t);
    const docs = 'document-test';
    const cv = 'cv-fixture';
    const records = new Map([[docs, {
        provider: 'google-drive', version: 1, expiresAt: 1, clientId: 'fixture-client',
        clientSecret: 'fixture-secret', accessToken: 'expired-fixture', refreshToken: 'refresh-fixture',
        grantedScopes: ['https://www.googleapis.com/auth/drive.metadata.readonly']
    }], [cv, { authorization: 'Bearer sample_cv_fixture' }]]);
    const vault = {
        read: async reference => structuredClone(records.get(reference)),
        write: async (reference, value) => { records.set(reference, structuredClone(value)); },
        lock: async (_reference, action) => action()
    };
    const requests = [];
    const fetch = async (url, options) => {
        requests.push({ url, options });
        if (url === 'https://oauth2.googleapis.com/token') {
            return Response.json({ access_token: 'fresh-fixture', expires_in: 3600, token_type: 'Bearer' });
        }
        return Response.json({ files: [{ id: 'filefixture', name: 'fixture', mimeType: 'text/plain' }] });
    };
    await activate({ id: 'google-drive', host: 'claude', version: '1.0.0', config: { userDataPath, credential: docs } });
    const result = await execute(snapshotFile, '--tools', [], { cwd: root, vault, fetch,
        input: { action: 'call', name: 'google_drive_list_files', arguments: {} } });
    assert.equal(result.result.files[0].id, 'filefixture');
    assert.equal(records.get(docs).accessToken, 'fresh-fixture');
    assert.equal(requests[1].options.headers.Authorization, 'Bearer fresh-fixture');
    await activate({ id: 'cv-test1', host: 'codex', version: '1.0.0', config: { userDataPath, credential: cv } });
    assert.deepEqual(await execute(snapshotFile, '--cv-headers', [], { cwd: root, vault }),
        { Authorization: 'Bearer sample_cv_fixture' });
    await activate({ id: 'cv-test1', host: 'dsh', version: '1.0.0', config: { userDataPath, credential: cv } });
    assert.deepEqual(await execute(snapshotFile, '--cv-headers', [], { cwd: root, vault }),
        { Authorization: 'Bearer sample_cv_fixture' });
    await assert.rejects(execute(snapshotFile, '--cv-headers', [], { cwd: path.dirname(root), vault }), /不属于安装此能力的工作树/);
});

test('本机独立凭据由系统钥匙串密钥加密，并绑定到记录引用', async t => {
    const { userDataPath } = await fixture(t);
    const vault = new InstalledCredentialVault(userDataPath);
    vault.key = async () => Buffer.alloc(32, 7);
    await vault.write('document-one', { secret: 'fixture-secret' });
    const encrypted = path.join(vault.root, 'document-one.enc.json');
    assert.equal((await fs.readFile(encrypted, 'utf8')).includes('fixture-secret'), false);
    assert.deepEqual(await vault.read('document-one'), { secret: 'fixture-secret' });
    await fs.copyFile(encrypted, path.join(vault.root, 'document-two.enc.json'));
    await assert.rejects(vault.read('document-two'), /凭据无法解锁/);
});

test('CV MCP 原生请求头可在移除工作台数据后从独立凭据库获取', async t => {
    const { root, directory, snapshotFile, userDataPath, installDataPath, activate } = await fixture(t);
    await fs.mkdir(userDataPath);
    const grant = 'Bearer cv_sample_install_fixture';
    await fs.writeFile(path.join(userDataPath, 'fixture-source'), grant, { mode: 0o600 });
    t.mock.method(InstalledCredentialVault.prototype, 'key', async function () {
        assert.equal(this.root, path.join(installDataPath, 'installed-capability-credentials'));
        assert.equal(this.service, 'Agent Capabilities installed credentials');
        return Buffer.alloc(32, 5);
    });
    const runtime = await prepareInstalledRuntime({ id: 'cv-test1', ctx: { root, host: 'codex' }, userDataPath, installDataPath,
        services: { projectCvAuthorization: async ({ root: actualRoot }) => {
            assert.equal(actualRoot, root);
            return { Authorization: await fs.readFile(path.join(userDataPath, 'fixture-source'), 'utf8') };
        } } });
    await activate({ id: 'cv-test1', host: 'codex', version: '1.0.0', config: runtime.config });
    await runtime.stage({ directory });
    assert.doesNotMatch(await fs.readFile(snapshotFile, 'utf8'), /cv_sample_install_fixture|user-data/);
    await fs.rm(userDataPath, { recursive: true });
    assert.deepEqual(await execute(snapshotFile, '--cv-headers', [], { cwd: root }), { Authorization: grant });
});

test('只接收与已经核验的飞书消息应用及项目身份相符的收件人映射', () => {
    const mapping = { version: 1, app_id: 'cli_fixture',
        actors: { actor: { receive_id_type: 'open_id', receive_id: 'ou_fixture' },
            another: { receive_id_type: 'open_id', receive_id: 'ou_other' } } };
    assert.deepEqual(verifiedMapping(mapping, 'cli_fixture', 'actor'),
        { version: 1, app_id: 'cli_fixture', actors: { actor: mapping.actors.actor } });
    assert.equal(verifiedMapping(mapping, 'cli_other', 'actor'), null);
    assert.equal(verifiedMapping(mapping, 'cli_fixture', 'unmatched'), null);
});

test('刷新接入时读取当前收件人映射，缺失或核验失败时不以历史缓存代替', async t => {
    const { directory: stateDir } = await fixture(t);
    const appId = 'cli_fixture';
    const actor = 'actor';
    const first = { receive_id_type: 'open_id', receive_id: 'ou_first' };
    const second = { receive_id_type: 'open_id', receive_id: 'ou_second' };
    const write = (file, data) => fs.writeFile(path.join(stateDir, file), JSON.stringify(data), { mode: 0o600 });
    await write('verified-recipient-map.json', { version: 1, app_id: appId, actors: { actor: first } });
    const local = { stateDir, binding: {}, appId, actor };
    assert.equal(await recipientMapping(local), null);
    await write('identities.json', { version: 1, actors: { actor: second } });
    assert.deepEqual(await recipientMapping(local), { version: 1, app_id: appId, actors: { actor: second } });
    const source = { host: 'test-mapping', file: '/private/identities.json' };
    const remote = { ...local, binding: { identity_source: source } };
    assert.deepEqual(await recipientMapping({ ...remote, readRemoteMap: async (config, owner) => {
        assert.deepEqual(config, source);
        assert.equal(owner, appId);
        return { version: 1, app_id: appId, actors: { actor: first } };
    } }), { version: 1, app_id: appId, actors: { actor: first } });
    assert.equal(await recipientMapping({ ...remote, readRemoteMap: async () => ({ version: 1, app_id: appId, actors: {} }) }), null);
    await assert.rejects(recipientMapping({ ...remote, readRemoteMap: async () => { throw new Error('fixture offline'); } }), /无法核验/);
});
