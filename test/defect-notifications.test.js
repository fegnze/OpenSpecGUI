'use strict';

const test = require('node:test');
const os_ = require('node:os');
const { createLegacyCatalogCopy: legacyCopy } = require('./fixtures');
// 旧接入方式的回归测试：用恢复了旧条目的目录副本作为默认能力目录。
test.before(async () => {
    const dir = await require('node:fs/promises').mkdtemp(require('node:path').join(os_.tmpdir(), 'legacy-catalog-'));
    process.env.OPENSPEC_GUI_LEGACY_CATALOG = await legacyCopy(dir);
});
test.after(() => { delete process.env.OPENSPEC_GUI_LEGACY_CATALOG; });
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CapabilityProjectServices } = require('../src/main/capability-project-services');
const { CapabilityRegistry } = require('../src/main/capability-registry');
const { execute } = require('../src/main/agent-defect-notifications');
const { DefectNotifications, DEFAULT_CALLBACK, MANAGED_VERSION } = require('../src/main/defect-notifications');
const { teamDefaults } = require('../src/main/feishu-defect-team-defaults');

async function fixture(t, extra = {}) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-app-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const userDataPath = path.join(dir, 'data');
    const root = path.join(dir, 'worktree');
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    await fs.mkdir(userDataPath);
    const projectId = 'fixture';
    await fs.writeFile(path.join(userDataPath, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: projectId, rootPath: root }] }));
    const getActive = () => ({ id: projectId, rootPath: root });
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(Buffer.from(value).toString('base64')),
        decryptString: bytes => Buffer.from(bytes.toString(), 'base64').toString()
    };
    const services = new CapabilityProjectServices({ userDataPath, getActive, safeStorage, ...extra });
    t.after(() => services.dispose());
    const host = 'codex';
    const settings = services.get({ root, projectId, host }).defectNotifications;
    const ctx = { check: () => {}, bindingVersion: MANAGED_VERSION };
    return { userDataPath, getActive, projectId, root, host, settings, services, ctx };
}

test('应用密钥本机保存且不回显，映射回调独立可改并打开绑定首页', async t => {
    const opened = [];
    const { settings, ctx, services, root, projectId } = await fixture(t, { openExternal: async url => { opened.push(url); } });
    const initial = await settings.settings(ctx.bindingVersion);
    assert.equal(initial.appId, teamDefaults.appId);
    assert.equal(initial.callbackUrl, DEFAULT_CALLBACK);
    assert.equal(initial.hasSecret, false);
    assert.deepEqual(initial.overrides, { appId: false, callbackUrl: false });
    const secret = 'only-in-credential-storage';
    const appId = 'cli_fixture';
    const saved = await settings.saveApp({ revision: initial.revision, appId, appSecret: secret }, ctx);
    assert.deepEqual(saved, { appId, hasSecret: true, callbackUrl: DEFAULT_CALLBACK, revision: saved.revision,
        runtimeSupported: true, teamDefaults, overrides: { appId: true, callbackUrl: false } });
    assert.ok(!(await fs.readFile(settings.file, 'utf8')).includes(secret));
    await settings.openMapping(saved.revision, ctx.check);
    assert.deepEqual(opened, ['https://ali-slots-res.me2zengame.com:1771/']);
    await assert.rejects(settings.saveApp({ revision: initial.revision, appId, appSecret: secret }, ctx), /已变化/);
    await assert.rejects(settings.saveCallback({ revision: saved.revision, callbackUrl: 'http://example.com/' }, ctx), /HTTPS/);
    const callbackUrl = 'https://notify.example.com:8443/team/oauth/feishu/callback';
    const mapped = await settings.saveCallback({ revision: saved.revision, callbackUrl }, ctx);
    assert.equal(mapped.callbackUrl, callbackUrl);
    assert.equal(mapped.hasSecret, true);
    assert.deepEqual(mapped.overrides, { appId: true, callbackUrl: true });
    await settings.openMapping(mapped.revision, ctx.check);
    assert.equal(opened.at(-1), 'https://notify.example.com:8443/team/');
    assert.equal((await services.get({ root, projectId, host: 'claude' }).defectNotifications.settings(MANAGED_VERSION)).hasSecret, false);
    assert.equal((await settings.settings('1.2.0')).runtimeSupported, false);
    const stale = { ...ctx, check() { throw new Error('项目已切换'); } };
    await assert.rejects(settings.saveApp({ revision: mapped.revision, appId: 'cli_other', appSecret: secret }, stale), /项目已切换/);
    assert.deepEqual(await settings.settings(ctx.bindingVersion), mapped);
});

test('新版逐字段使用团队值或本机覆盖，换应用时仅使用当前应用的密钥', async t => {
    const { settings, ctx } = await fixture(t);
    const current = await settings.saveApp({ revision: 'initial', appId: teamDefaults.appId, appSecret: 'fixture-old-secret' }, ctx);
    assert.deepEqual(current.overrides, { appId: false, callbackUrl: false });
    const localCallback = 'https://local.example/oauth/feishu/callback';
    const overridden = await settings.saveCallback({ revision: current.revision, callbackUrl: localCallback }, ctx);
    assert.deepEqual(overridden.overrides, { appId: false, callbackUrl: true });

    const nextDefaults = { appId: 'cli_newteam', callbackUrl: 'https://team.example/oauth/feishu/callback' };
    const updated = new DefectNotifications({ userDataPath: path.dirname(settings.file), encryptedStorage: settings.storage,
        teamDefaults: nextDefaults });
    const upgraded = await updated.settings(ctx.bindingVersion);
    assert.equal(upgraded.appId, nextDefaults.appId);
    assert.equal(upgraded.callbackUrl, localCallback);
    assert.equal(upgraded.hasSecret, false);
    assert.equal((await updated.read()).appSecret, undefined);
    assert.equal((await updated.storedRecord()).appSecret, 'fixture-old-secret');
    await assert.rejects(updated.saveApp({ revision: upgraded.revision, appId: nextDefaults.appId, appSecret: '' }, ctx), /App Secret/);

    const reset = await updated.saveCallback({ revision: upgraded.revision, callbackUrl: '' }, ctx);
    assert.deepEqual(reset.overrides, { appId: false, callbackUrl: false });
    assert.equal(reset.callbackUrl, nextDefaults.callbackUrl);
    const configured = await updated.saveApp({ revision: reset.revision, appId: nextDefaults.appId, appSecret: 'fixture-new-secret' }, ctx);
    assert.equal(configured.hasSecret, true);
    assert.equal((await updated.read()).appSecret, 'fixture-new-secret');
});

test('旧版已存字段在首次升级时保守保留，可逐字段恢复跟随团队预填', async t => {
    const { settings, ctx } = await fixture(t);
    const legacy = { revision: 'old', appId: teamDefaults.appId, appSecret: 'fixture-legacy', callbackUrl: DEFAULT_CALLBACK };
    await settings.storage.writeEncrypted(settings.file, legacy, ctx.check);
    const nextDefaults = { appId: 'cli_newteam', callbackUrl: 'https://team.example/oauth/feishu/callback' };
    const updated = new DefectNotifications({ userDataPath: path.dirname(settings.file), encryptedStorage: settings.storage,
        teamDefaults: nextDefaults });
    const effective = await updated.settings(ctx.bindingVersion);
    assert.deepEqual(effective.overrides, { appId: true, callbackUrl: true });
    assert.equal(effective.appId, legacy.appId);
    assert.equal(effective.callbackUrl, legacy.callbackUrl);
    assert.equal(effective.hasSecret, true);
    const reset = await updated.saveCallback({ revision: effective.revision, callbackUrl: nextDefaults.callbackUrl }, ctx);
    assert.deepEqual(reset.overrides, { appId: true, callbackUrl: false });
    assert.equal(reset.callbackUrl, nextDefaults.callbackUrl);
    assert.equal((await updated.read()).appSecret, legacy.appSecret);
    const newApp = await updated.saveApp({ revision: reset.revision, appId: nextDefaults.appId, appSecret: 'fixture-new-secret' }, ctx);
    assert.deepEqual(newApp.overrides, { appId: false, callbackUrl: false });
});

test('本机覆盖与新版团队值相同时仍保持标记，直到用户明确恢复团队预填', async t => {
    const { settings, ctx } = await fixture(t);
    const sharedValues = { appId: 'cli_local', callbackUrl: 'https://local.example/oauth/feishu/callback' };
    const saved = await settings.saveApp({ revision: 'initial', appId: sharedValues.appId, appSecret: 'fixture-old-secret' }, ctx);
    await settings.saveCallback({ revision: saved.revision, callbackUrl: sharedValues.callbackUrl }, ctx);

    const updated = new DefectNotifications({ userDataPath: path.dirname(settings.file), encryptedStorage: settings.storage,
        teamDefaults: sharedValues });
    const initial = await updated.settings(ctx.bindingVersion);
    const rotated = await updated.saveApp({ revision: initial.revision, appId: sharedValues.appId, appSecret: 'fixture-rotated' }, ctx);
    const resaved = await updated.saveCallback({ revision: rotated.revision, callbackUrl: sharedValues.callbackUrl }, ctx);
    assert.deepEqual(resaved.overrides, { appId: true, callbackUrl: true });

    const resetApp = await updated.saveApp({ revision: resaved.revision, useTeamDefault: true }, ctx);
    assert.deepEqual(resetApp.overrides, { appId: false, callbackUrl: true });
    assert.equal(resetApp.hasSecret, true);
    const resetCallback = await updated.saveCallback({ revision: resetApp.revision, useTeamDefault: true }, ctx);
    assert.deepEqual(resetCallback.overrides, { appId: false, callbackUrl: false });
});

test('消息桥接仅使用匹配工作树、宿主和应用的凭据，交回厂商回执', async t => {
    const calls = [];
    const { settings, ctx, getActive, services, root, projectId, host, userDataPath } = await fixture(t, {
        async fetch(url, request) {
            calls.push({ url, ...request });
            if (url.includes('/oauth/')) { return Response.json({ code: 0, access_token: 'fixture-token', expires_in: 3600 }); }
            return Response.json({ code: 0, data: { is_in_chat: true } });
        }
    });
    const registry = new CapabilityRegistry({ userDataPath, getActive });
    await registry.apply({ ...await registry.preview({
        id: 'feishu-defect-agent', version: MANAGED_VERSION, projectId, host, scope: 'project', operation: 'bind'
    }), projectId });
    const store = await registry.load();
    const versionDigest = store.records.find(x => x.id === 'feishu-defect-agent').versions.find(x => x.version === MANAGED_VERSION).digest;
    const call = (input, runtimeHost = host) => execute(userDataPath, services, runtimeHost, { cwd: root, versionDigest, ...input }, new AbortController().signal);
    assert.deepEqual(await call({ action: 'status' }), { configured: false });
    await settings.saveApp({ revision: 'initial', appId: 'cli_fixture', appSecret: 'fixture-secret' }, ctx);
    assert.deepEqual(await call({ action: 'status' }), { configured: true, appId: 'cli_fixture' });
    await assert.rejects(call({ action: 'status' }, 'dsh'), /未选用/);
    await assert.rejects(call({ action: 'status', versionDigest: '0'.repeat(64) }), /未选用/);
    const request = { action: 'request', appId: 'cli_fixture', method: 'GET',
        url: 'https://open.feishu.cn/open-apis/im/v1/chats/oc_group/members/is_in_chat' };
    await assert.rejects(call({ ...request, url: 'https://open.feishu.cn.invalid/open-apis/im/v1/chats/oc_group' }), /不支持/);
    await assert.rejects(call({ ...request, appId: 'cli_other' }), /已变化/);
    assert.deepEqual(await call(request), { status: 200, body: { code: 0, data: { is_in_chat: true } } });
    assert.equal(calls.length, 2);
    assert.equal(JSON.parse(calls[0].body).client_secret, 'fixture-secret');
    assert.equal(calls[1].headers.Authorization, 'Bearer fixture-token');
    assert.equal(calls[1].redirect, 'error');
});

test('工作台重启后运行入口复用同一工作树的原消息应用，历史版本仍使用原宿主', async t => {
    const { userDataPath, settings, ctx, root, projectId, host, services } = await fixture(t);
    const original = await settings.saveApp({ revision: 'initial', appId: 'cli_fixture', appSecret: 'fixture-secret' }, ctx);
    const legacy = await fs.readFile(settings.file);
    const restarted = new CapabilityProjectServices({ ...services.options, userDataPath, getActive: () => null });
    t.after(() => restarted.dispose());
    const dsh = { root, projectId, host: 'dsh', bindingVersion: MANAGED_VERSION };
    const current = await restarted.defectNotificationsForRuntime(dsh);
    const shared = await current.settings(MANAGED_VERSION);
    assert.equal(shared.appId, original.appId);
    assert.equal(shared.hasSecret, true);
    assert.notEqual(current.file, settings.file);
    assert.deepEqual(await fs.readFile(settings.file), legacy);
    assert.equal(await restarted.defectNotificationsForRuntime({ ...dsh, host }), current);
    const old = await restarted.defectNotificationsForRuntime({ ...dsh, bindingVersion: '1.3.0' });
    assert.equal((await old.settings('1.3.0')).hasSecret, false);
});

test('消息应用旧配置不同，保存共享设置前只使用当前宿主自己的应用', async t => {
    const { settings, ctx, root, projectId, services, getActive } = await fixture(t);
    const dsh = { root, projectId, host: 'dsh', bindingVersion: MANAGED_VERSION };
    const claude = { ...dsh, host: 'claude' };
    const other = services.get(claude).defectNotifications;
    await settings.saveApp({ revision: 'initial', appId: 'cli_codex', appSecret: 'fixture-secret' }, ctx);
    await other.saveApp({ revision: 'initial', appId: 'cli_claude', appSecret: 'fixture-secret' }, ctx);
    const locked = new CapabilityProjectServices({ ...services.options, getActive, safeStorage: { isEncryptionAvailable: () => false } });
    t.after(() => locked.dispose());
    const projectOnly = await locked.defect(dsh, { migrateNotifications: false });
    assert.equal((await projectOnly.defectBinding.readSettings(projectId, ctx)).configured, false);
    await assert.rejects(locked.defect(dsh), /钥匙串/);
    const accountCheck = await locked.defect(dsh, { allowUnavailableNotifications: true });
    accountCheck.defectAuth.find = async () => null;
    const checked = await accountCheck.defectAuth.check(projectId, MANAGED_VERSION, { notificationsUnavailable: accountCheck.notificationsUnavailable });
    assert.equal(checked.meegle.state, 'missing');
    assert.equal(checked.notifications.state, 'error');
    const scope = await services.defect(dsh);
    assert.deepEqual(scope.migration.notifications, ['codex', 'claude']);
    assert.equal((await (await services.defectNotificationsForRuntime(dsh)).settings(MANAGED_VERSION)).hasSecret, false);
    assert.equal(await services.defectNotificationsForRuntime(claude), other);
    await assert.rejects(services.adoptDefectSettings(dsh, 'notifications', 'codex', () => { throw new Error('已解绑'); }), /已解绑/);
    const check = () => {};
    await services.adoptDefectSettings(dsh, 'notifications', 'codex', check);
    assert.equal((await scope.defectNotifications.settings(MANAGED_VERSION)).appId, 'cli_codex');
    assert.equal(await services.defectNotificationsForRuntime(claude), scope.defectNotifications);
    assert.equal((await other.settings(MANAGED_VERSION)).appId, 'cli_claude');
    await assert.rejects(services.adoptDefectSettings(dsh, 'notifications', 'claude', check), /原配置已变化/);
});