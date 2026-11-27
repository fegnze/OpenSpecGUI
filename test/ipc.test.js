'use strict';

var assert = require('node:assert/strict');
var fsPromises = require('node:fs/promises');
var os = require('node:os');
var path = require('node:path');
var test = require('node:test');
var fixtures = require('./fixtures');
var registerIpc = require('../src/main/ipc').registerIpc;
var ProjectRegistry = require('../src/main/project-registry').ProjectRegistry;
var WorkbenchService = require('../src/main/workbench-service').WorkbenchService;

test('IPC 只注册白名单操作并校验项目和文档输入', async function () {
    var fixture = await fixtures.createFixtureProject();
    var dataRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'openspec-gui-ipc-'));
    var handlers = new Map();
    var clipboardValue = '';
    var service = new WorkbenchService(new ProjectRegistry(path.join(dataRoot, 'projects.json')), {
        statusProvider: fixtures.inferredStatusProvider
    });
    var ipcMain = { handle: function (name, handler) { handlers.set(name, handler); } };
    try {
        await service.initialize();
        registerIpc({
            ipcMain: ipcMain,
            dialog: { showOpenDialog: function () { return Promise.resolve({ canceled: true, filePaths: [] }); } },
            clipboard: { writeText: function (value) { clipboardValue = value; } },
            service: service,
            windowProvider: function () { return null; }
        });

        assert.deepEqual(Array.from(handlers.keys()).sort(), [
            'attachments:list', 'attachments:read', 'changes:commit-archive', 'changes:discard-archive', 'changes:prepare-archive',
            'clipboard:write', 'documents:read', 'initiatives:load', 'initiatives:read-artifact',
            'projects:add', 'projects:list', 'projects:relink',
            'projects:remove', 'projects:scan', 'projects:select', 'workspace:check-updates',
            'workspace:load', 'workspace:refresh'
        ]);

        var addResult = await handlers.get('projects:add')({}, { path: fixture.root });
        assert.equal(addResult.canceled, false);
        var workspace = await handlers.get('workspace:load')({});
        assert.equal(workspace.snapshot.stats.specs, 1);
        assert.throws(function () {
            handlers.get('documents:read')({}, {
                projectId: workspace.projectId,
                revision: workspace.revision,
                documentId: '../../outside-secret.md'
            });
        }, /文档 ID 格式无效/);

        assert.throws(function () {
            handlers.get('projects:select')({}, { projectId: 'x'.repeat(2 * 1024 * 1024) });
        }, /payload 限制/);
        assert.throws(function () {
            handlers.get('initiatives:load')({}, {
                projectId: workspace.projectId,
                revision: workspace.revision,
                providerId: 'Provider_With_Invalid_Format',
                initiativeId: 'release-readiness'
            });
        }, /Provider ID格式无效/);
        assert.throws(function () {
            handlers.get('clipboard:write')({}, { text: 'x'.repeat(8193) });
        }, /剪贴板文本超过限制/);

        await handlers.get('clipboard:write')({}, { text: 'openspec/specs/core/spec.md' });
        assert.equal(clipboardValue, 'openspec/specs/core/spec.md');
        assert.throws(function () { handlers.get('projects:select')({}, { projectId: '' }); }, /项目 ID无效/);
    } finally {
        await fixture.cleanup();
        await fsPromises.rm(dataRoot, { recursive: true, force: true });
    }
});

test('归档 IPC 校验宿主主框架、计划身份和警告，拒绝任意路径及命令', async function () {
    var handlers = new Map();
    var sender = { mainFrame: {} };
    var event = { sender: sender, senderFrame: sender.mainFrame };
    var calls = [];
    var request = { projectId: '12345678-1234-4123-8123-123456789abc', revision: 3, changeId: 'add-example' };
    registerIpc({
        ipcMain: { handle: function (name, handler) { handlers.set(name, handler); } },
        dialog: {}, clipboard: {},
        windowProvider: function () { return { webContents: sender }; },
        service: {
            prepareArchive: function (value) { calls.push(value); return value; },
            commitArchive: function (value) { calls.push(value); return value; },
            discardArchive: function (value) { return value; }
        }
    });
    assert.throws(function () { handlers.get('changes:prepare-archive')({ sender: {} }, request); }, /来源无效/);
    assert.throws(function () { handlers.get('changes:prepare-archive')({ sender: sender, senderFrame: {} }, request); }, /来源无效/);
    assert.throws(function () { handlers.get('changes:prepare-archive')(event, Object.assign({}, request, { path: '/outside' })); }, /未支持字段/);
    assert.throws(function () { handlers.get('changes:prepare-archive')(event, Object.assign({}, request, { command: 'anything' })); }, /未支持字段/);
    assert.throws(function () { handlers.get('changes:prepare-archive')(event, Object.assign({}, request, { changeId: '../other' })); }, /格式无效/);
    assert.throws(function () { handlers.get('changes:prepare-archive')(event, Object.assign({}, request, { revision: -1 })); }, /revision/);
    handlers.get('changes:prepare-archive')(event, request);
    var commit = { projectId: request.projectId, revision: 3, planId: 'a'.repeat(48), acceptedWarnings: ['tasks:incomplete'] };
    assert.deepEqual(handlers.get('changes:commit-archive')(event, commit), commit);
    assert.throws(function () { handlers.get('changes:commit-archive')(event, Object.assign({}, commit, { content: 'injected' })); }, /未支持字段/);
    assert.throws(function () { handlers.get('changes:commit-archive')(event, Object.assign({}, commit, { acceptedWarnings: ['x'.repeat(70000)] })); }, /payload 限制/);
    assert.throws(function () { handlers.get('changes:commit-archive')(event, Object.assign({}, commit, { planId: '../../plan' })); }, /格式无效/);
    assert.equal(calls.length, 2);
});

test('OpenSpec 依赖 IPC 仅使用当前仍有效的项目根目录', async function () {
    var handlers = new Map();
    var sender = { mainFrame: {} };
    var event = { sender: sender, senderFrame: sender.mainFrame };
    var projectId = '12345678-1234-4123-8123-123456789abc';
    var active = { id: projectId, rootPath: '/registered-project' };
    var calls = [];
    var inspect = async function () { return { valid: true }; };
    registerIpc({
        ipcMain: { handle: function (name, handler) { handlers.set(name, handler); } },
        windowProvider: function () { return { webContents: sender }; },
        service: { registry: { getActive: function () { return active; }, inspect: function (project) { return inspect(project); } } },
        openspecDependencies: {
            check: function (value) { calls.push(['check', value]); return { ready: true }; },
            install: function (value) { calls.push(['install', value]); return { ready: true }; }
        }
    });
    var check = handlers.get('openspec-dependencies:check');
    var install = handlers.get('openspec-dependencies:install');
    await assert.rejects(check({ sender: sender, senderFrame: {} }, { projectId }), /来源无效/);
    await assert.rejects(install(event, { projectId, version: '1.0.0' }), /未支持字段/);
    await assert.rejects(install(event, { projectId, root: '/another-repo' }), /未支持字段/);
    await assert.rejects(install(event, { projectId: '87654321-4321-4123-8123-123456789abc' }), /当前项目已变化/);
    assert.deepEqual(await check(event, { projectId }), { ready: true });
    assert.deepEqual(await install(event, { projectId }), { ready: true });
    var plan = 'a'.repeat(64);
    await assert.rejects(install(event, { projectId, plan: 'not-a-plan' }), /改动确认/);
    await assert.rejects(check(event, { projectId, plan }), /未支持字段/);
    assert.deepEqual(await install(event, { projectId, plan }), { ready: true });
    inspect = async function () { return { valid: false, error: '项目已移除' }; };
    await assert.rejects(install(event, { projectId }), /项目已移除/);
    inspect = async function () {
        active.rootPath = '/relinked-project';
        return { valid: true };
    };
    await assert.rejects(install(event, { projectId }), /当前项目已变化/);
    assert.deepEqual(calls, [['check', { root: '/registered-project' }], ['install', { root: '/registered-project', plan: null }],
        ['install', { root: '/registered-project', plan }]]);
});

test('能力和凭据 IPC 只允许工作台主框架执行显式操作', async function () {
    var handlers = new Map();
    var sender = { mainFrame: {} };
    var event = { sender: sender, senderFrame: sender.mainFrame };
    var calls = [];
    registerIpc({
        ipcMain: { handle: function (name, handler) { handlers.set(name, handler); } },
        windowProvider: function () { return { webContents: sender }; },
        capabilities: { configurationScope: async (r,id) => { calls.push([r.projectId,r.host,id]); return r; } },
        projectServices: { connection: async () => 'disconnected' }
    });
    const ctx = { projectId:'12345678-1234-4123-8123-123456789abc',host:'codex' };
    await assert.rejects(handlers.get('connections:connect')({ sender: sender, senderFrame: {} }, { ...ctx,provider:'cv-test1', settings:{ token:'test' } }), /来源无效/);
    await assert.rejects(handlers.get('connections:connect')(event, { ...ctx,provider:'cv-test1', settings:{ token:'test', url:'https:\/\/example.test' } }), /未支持字段/);
    assert.ok(!handlers.has('capabilities:choose-source'));
    assert.throws(function () { handlers.get('capabilities:apply')(event, { projectId:null, planId:'0123', path:'/tmp' }); }, /未支持字段/);
    assert.throws(function () { handlers.get('capabilities:rename')({ sender: sender, senderFrame: {} }, {}); }, /来源无效/);
    assert.throws(function () { handlers.get('capabilities:rename')(event, { id: 'cv-test1', name: '新名称', source: '/tmp' }); }, /未支持字段/);
    await assert.rejects(handlers.get('capabilities:defect-config')(event, { projectId:'12345678-1234-4123-8123-123456789abc', action:'reveal', path:'/tmp' }), /未支持字段/);
    await assert.rejects(handlers.get('capabilities:defect-config')(event, { ...ctx, action: 'install-cli', provider: 'unknown' }), /不支持安装/);
    await assert.rejects(handlers.get('capabilities:defect-config')(event, { ...ctx, action: 'install-cli', provider: 'feishu', command: 'override' }), /未支持字段/);
    await assert.rejects(handlers.get('connections:status')(event, { provider:'cv-test1' }), /项目 ID无效/);
    assert.equal(await handlers.get('connections:status')(event, { ...ctx,provider:'cv-test1' }), 'disconnected');
    assert.deepEqual(calls, [[ctx.projectId, ctx.host, 'cv-test1'], [ctx.projectId, ctx.host, 'cv-test1']]);
});

test('工作树 CV MCP 连接仅接受一个受支持的令牌来源', async function () {
    const handlers = new Map();
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const target = { projectId: '12345678-1234-4123-8123-123456789abc', provider: 'cv-test1' };
    const installQueue = { pending: Promise.resolve(), enqueue: require('../src/main/agent-installation').AgentInstallation.prototype.enqueue };
    let root = '/first-worktree';
    let started = false;
    registerIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        windowProvider: () => ({ webContents: sender }),
        agentInstallation: installQueue,
        capabilities: { configurationScope: async request => {
            assert.equal(request.host, 'codex');
            return { root };
        } },
        projectServices: { projectCvConnection: async (_ctx, operation, settings, check) => {
            started = true;
            if (operation === 'verify') { root = '/second-worktree'; }
            await check();
            return { operation, settings };
        } }
    });
    const connect = handlers.get('connections:connect');
    await assert.rejects(connect(event, { ...target, settings: { useTeamDefault: true, token: 'old' } }), /令牌设置无效/);
    await assert.rejects(connect(event, { ...target, settings: { sourceHost: '../other' } }), /令牌设置无效/);
    const settings = { useTeamDefault: true };
    const installation = Promise.withResolvers();
    installQueue.enqueue(() => installation.promise);
    const saved = connect(event, { ...target, settings });
    await new Promise(setImmediate);
    assert.equal(started, false);
    installation.resolve();
    assert.deepEqual(await saved, { operation: 'connect', settings });
    await assert.rejects(handlers.get('connections:verify')(event, target), /当前项目已变化/);
});

test('飞书个人身份授权只接受当前项目和固定操作', async function () {
    const handlers = new Map();
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const projectId = '12345678-1234-4123-8123-123456789abc';
    const request = { projectId, host: 'codex', action: 'authorize', provider: 'feishu' };
    let root = '/first-worktree';
    let authorizeCalls = 0;
    registerIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        windowProvider: () => ({ webContents: sender }),
        capabilities: { configurationScope: async () => ({ root, bindingVersion: '1.4.0' }) },
        projectServices: { defect: async () => ({ defectAuth: { async authorize(id, provider, version, checkBinding) {
            authorizeCalls++;
            assert.deepEqual([id, provider, version], [projectId, 'feishu', '1.4.0']);
            await checkBinding();
            root = '/second-worktree';
            await checkBinding();
        } } }) }
    });
    const invoke = handlers.get('capabilities:defect-config');
    await assert.rejects(invoke(event, { ...request, appSecret: 'fixture-secret' }), /未支持字段/);
    assert.equal(authorizeCalls, 0);
    await assert.rejects(invoke(event, request), /项目或能力版本已变化/);
    assert.equal(authorizeCalls, 1);
});

test('收件人绑定的 IPC 打开浏览器并拒绝旧的文件导入操作', async function () {
    const handlers = new Map();
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const projectId = '12345678-1234-4123-8123-123456789abc';
    const request = { projectId, host: 'dsh', action: 'open-recipient-mapping', revision: 'current' };
    let calls = 0;
    registerIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        windowProvider: () => ({ webContents: sender }),
        dialog: { showOpenDialog: assert.fail },
        capabilities: { configurationScope: async () => ({ root: '/fixture/worktree', bindingVersion: '1.5.0' }) },
        projectServices: { defect: async () => ({
            defectNotifications: { async openMapping(revision, check) {
                assert.equal(revision, 'current');
                await check();
                calls++;
                return { opened: true };
            } }
        }) }
    });
    const invoke = handlers.get('capabilities:defect-config');
    await assert.rejects(invoke(event, { projectId, host: 'dsh', action: 'import-recipient-mapping' }), /未知的飞书缺陷项目设置操作/);
    await assert.rejects(invoke(event, { ...request, file: '/fixture/identities.json' }), /未支持字段/);
    assert.equal(calls, 0);
    assert.deepEqual(await invoke(event, request), { opened: true });
    assert.equal(calls, 1);
});

test('沿用飞书旧配置只接受宿主标识，并在保存前重验当前项目', async function () {
    const handlers = new Map();
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const request = { projectId: '12345678-1234-4123-8123-123456789abc', host: 'dsh' };
    const form = { configured: false, values: {}, revision: 'initial' };
    let root = '/first-worktree';
    let migrated = false;
    let simulateProjectChange = true;
    registerIpc({
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        windowProvider: () => ({ webContents: sender }),
        capabilities: { configurationScope: async () => ({ ...request, root, bindingVersion: '1.4.0' }), enqueue: task => task() },
        projectServices: {
            defect: async () => ({
                defectBinding: { readSettings: async () => migrated ? { ...form, configured: true } : form },
                migration: { project: migrated ? [] : ['codex', 'claude'] }
            }),
            async adoptDefectSettings(ctx, area, sourceHost, checkBinding) {
                assert.deepEqual([ctx.root, area, sourceHost], ['/first-worktree', 'project', 'codex']);
                if (simulateProjectChange) { root = '/second-worktree'; }
                await checkBinding();
                migrated = true;
            }
        }
    });
    const invoke = handlers.get('capabilities:defect-config');
    assert.deepEqual((await invoke(event, { ...request, action: 'read-settings' })).migrationHosts, ['codex', 'claude']);
    await assert.rejects(invoke(event, { ...request, action: 'save-settings', revision: 'initial', values: {} }), /沿用的宿主配置/);
    const adopt = { ...request, action: 'adopt-project-settings', sourceHost: 'codex' };
    await assert.rejects(invoke(event, { ...adopt, sourceHost: '../codex' }), /配置来源宿主/);
    await assert.rejects(invoke(event, adopt), /项目或能力版本已变化/);
    assert.equal(migrated, false);
    root = '/first-worktree';
    simulateProjectChange = false;
    assert.deepEqual(await invoke(event, adopt), { ...form, configured: true });
});

test('浏览器授权、立即重试与取消按发送顺序交给同一文档连接', async function () {
    const handlers = new Map();
    const sender = { mainFrame: {} };
    const event = { sender, senderFrame: sender.mainFrame };
    const ctx = { projectId: '12345678-1234-4123-8123-123456789abc', provider: 'google-drive' };
    const binding = Promise.withResolvers();
    const finished = Promise.withResolvers();
    let checks = 0;
    const operations = [];
    registerIpc({
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
        windowProvider: () => ({ webContents: sender }),
        capabilities: { configurationScope: async request => {
            assert.equal(request.projectId, ctx.projectId);
            checks++;
            return binding.promise;
        } },
        projectServices: { projectDocumentConnection: async (context, provider, operation, settings) => {
            operations.push([operation, settings && Object.keys(settings)]);
            if (operation === 'cancelAuthorization') { finished.resolve(); }
            await finished.promise;
        } }
    });
    const connect = handlers.get('connections:connect');
    const cancel = handlers.get('connections:cancelAuthorization');
    const upgrade = handlers.get('connections:authorizeGoogleDriveContent');
    await assert.rejects(cancel(event, { ...ctx, host: 'codex', provider: 'cv-test1' }), /文档服务/);
    await assert.rejects(cancel(event, { ...ctx, settings: {} }), /未支持字段/);
    await assert.rejects(connect(event, ctx), /认证参数/);
    await assert.rejects(connect(event, { ...ctx, settings: { clientId: 'fixture' } }), /认证参数/);
    await assert.rejects(upgrade({ sender, senderFrame: {} }, { projectId: ctx.projectId }), /来源无效/);
    await assert.rejects(upgrade(event, ctx), /未支持字段/);
    const first = connect(event, { ...ctx, settings: { clientId: 'fixture', clientSecret: 'fixture' } });
    const restart = connect(event, { ...ctx, settings: {} });
    const upgradeRequest = upgrade(event, { projectId: ctx.projectId });
    const stop = cancel(event, ctx);
    assert.equal(checks, 1);
    binding.resolve(ctx);
    await Promise.all([first, restart, upgradeRequest, stop]);
    assert.deepEqual(operations, [
        ['connect', ['clientId', 'clientSecret']], ['connect', []],
        ['authorizeGoogleDriveContent', null], ['cancelAuthorization', undefined]
    ]);
    assert.equal(checks, 4);
});

test('附件 IPC 仅向宿主主框架开放，拒绝路径、提案类型与越界的分页参数', function () {
    var handlers = new Map();
    var sender = { mainFrame: {} };
    var event = { sender: sender, senderFrame: sender.mainFrame };
    var req = { projectId: '12345678-1234-4123-8123-123456789abc', revision: 2, entityType: 'active', changeId: 'example' };
    var read = { ...req, id: '12345678-1234-4123-8123-123456789abd', offset: 0 };
    registerIpc({ ipcMain: { handle: function (name, handler) { handlers.set(name, handler); } },
        dialog: {}, clipboard: {}, windowProvider: function () { return { webContents: sender }; },
        service: { listAttachments: function (r) { return r; }, readAttachment: function (r) { return r; } } });
    var list = handlers.get('attachments:list');
    var open = handlers.get('attachments:read');
    assert.throws(function () { list({ sender: sender, senderFrame: {} }, req); }, /来源无效/);
    assert.throws(function () { open({ sender: {} }, read); }, /来源无效/);
    assert.throws(function () { list(event, { ...req, changeId: '../other' }); }, /格式无效/);
    assert.throws(function () { list(event, { ...req, entityType: 'spec' }); }, /类型无效/);
    assert.throws(function () { open(event, { ...read, id: '/tmp/report.json' }); }, /格式无效/);
    assert.throws(function () { open(event, { ...read, path: '../report.json' }); }, /未支持字段/);
    assert.throws(function () { open(event, { ...read, offset: -1 }); }, /位置无效/);
    assert.deepEqual(list(event, req), req);
    assert.deepEqual(open(event, read), read);
});
