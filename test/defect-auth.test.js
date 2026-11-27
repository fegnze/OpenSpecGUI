'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DefectAuth, findCli } = require('../src/main/defect-auth');

const values = { host: 'project.feishu.cn', profile: 'team-a', notificationProvider: 'feishu-app',
    appId: 'cli_fixture', appSecretEnv: 'TEST_FIXTURE_SECRET' };
const personal = { appId: values.appId, identities: { user: { available: false, status: 'missing' }, bot: { available: true, verified: true } } };
const reply = data => ({ code: 0, data });
const projectDevice = { device_code: 'private-fixture-device', client_id: 'client-fixture', user_code: 'ABCD-EFGH',
    verification_uri_complete: 'https://project.feishu.cn/oauth/verify?usercode=ABCD-EFGH', interval: 5, expires_in: 300 };

function setup(extra = {}) {
    const view = { projectId: 'p', configured: true, revision: 'one', values: { ...values, ...extra.values } };
    const calls = [];
    const opened = [];
    const service = new DefectAuth({
        binding: { readSettings: async id => { assert.equal(id, 'p'); return structuredClone(view); } },
        notifications: extra.notifications,
        find: extra.find || (async name => ({ file: name, dirs: [] })),
        env: { TEST_FIXTURE_SECRET: 'fake-secret-never-return' },
        openExternal: async url => { opened.push(url); },
        run: async (cli, args, options) => {
            calls.push({ cli: cli.file, args, options });
            const result = extra.respond?.(cli.file, args, options, view);
            if (result !== undefined) { return result; }
            if (cli.file === 'meegle' && args.includes('config')) { return reply(values.host); }
            if (cli.file === 'lark-cli' && args.includes('status')) { return reply(personal); }
            if (cli.file === 'meegle' && args.includes('status')) { return { code: 1, data: { host: values.host, authenticated: false, reason: 'no local token' } }; }
            throw new Error('Unexpected fixture operation');
        }
    });
    return { service, view, calls, opened };
}

test('Finder locates an executable nvm installation without shell initialization', async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'defect-discovery-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    for (const version of ['v9.0.0', 'v22.1.0', 'project-local']) {
        const dir = path.join(home, '.nvm', 'versions', 'node', version, 'bin');
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'meegle'), '#!/usr/bin/env node\n', { mode: 0o700 });
    }
    const result = await findCli('meegle', { home, baseDirs: [] });
    assert.ok(result.file.endsWith('/v22.1.0/bin/meegle'));
    assert.equal(result.dirs[0], path.dirname(result.file));
    assert.equal(await findCli('lark-cli', { home, baseDirs: [] }), null);
    await assert.rejects(findCli('untrusted'));
});

test('unsaved settings show local CLI detection, no processes or authorization', async () => {
    const f = setup({ find: async name => name === 'meegle' ? { file: name } : null });
    f.view.configured = false;
    const result = await f.service.authorize('p', 'meegle');
    assert.match(result.meegle.message, /已找到.*先保存/);
    assert.equal(result.feishu.state, 'missing');
    assert.equal(result.feishu.action, 'install');
    assert.equal(result.feishu.command, undefined);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.opened, []);
});

const draftAccount = { projectHost: 'project.feishu.cn', profile: 'draft-project' };
const slotsProject = { project_key: 'example-authoritative-key', name: 'Slots项目管理', simple_name: 'lots' };

const defaultTypes = [{ type_key: 'story', name: '需求' }, { type_key: 'issue', name: '缺陷' }];

function allowProjectSearch(lookup, types = defaultTypes) {
    return (cli, args) => {
        if (cli !== 'meegle') { return; }
        if (args.includes('status')) { return reply({ authenticated: true, host: values.host }); }
        if (args.includes('search')) { return lookup(args); }
        if (args.includes('meta-types')) { return reply({ list: types }); }
    };
}

test('从官方空间链接提取短名，并用当前档案查询返回的真实项目键', async () => {
    const f = setup({ respond: allowProjectSearch(() => reply({ data: { projects: [slotsProject], pagination: { total: 1 } }, meta: {}, error: null })) });
    f.view.configured = false;
    const saved = structuredClone(f.view);
    const query = 'https://project.feishu.cn/lots/overview?tab=custom#section';
    const result = await f.service.lookupProject('p', { ...draftAccount, projectHost: 'meegle.com', query });
    assert.deepEqual(result, { projectKey: slotsProject.project_key, name: slotsProject.name, projectHost: draftAccount.projectHost, projectSpace: 'lots',
        workItemType: 'issue', workItemTypes: [{ key: 'story', name: '需求' }, { key: 'issue', name: '缺陷' }] });
    assert.deepEqual(f.calls.map(c => c.args.slice(0, 2)), [['config', 'get'], ['auth', 'status'], ['project', 'search'], ['workitem', 'meta-types']]);
    assert.equal(f.calls[0].options.host, undefined);
    assert.equal(f.calls[2].options.host, draftAccount.projectHost);
    assert.ok(f.calls.every(c => c.args.includes(draftAccount.profile)));
    assert.deepEqual(f.calls[2].args.slice(2, 4), ['--project-key', 'lots']);
    assert.deepEqual(f.calls[3].args.slice(2, 4), ['--project-key', slotsProject.project_key]);
    assert.deepEqual(f.view, saved);
    assert.deepEqual(f.opened, []);
});

test('项目查询拒绝其他域名、无登录和含糊结果，并丢弃已过期的响应', async () => {
    const noLogin = setup();
    for (const query of ['https://example.invalid/lots/overview', 'http://project.feishu.cn/lots', 'https://user@project.feishu.cn/lots', 'https://project.feishu.cn/']) {
        await assert.rejects(noLogin.service.lookupProject('p', { ...draftAccount, query }), /域名|空间短名/);
    }
    assert.deepEqual(noLogin.calls, []);
    await assert.rejects(noLogin.service.lookupProject('p', { ...draftAccount, query: 'lots' }), /项目配置.*登录 Meegle 项目账号/);
    assert.ok(!noLogin.calls.some(c => c.args.includes('search')));

    const wrongHost = setup({ respond: (_cli, args) => args.includes('config') ? reply('meegle.com') : undefined });
    await assert.rejects(wrongHost.service.lookupProject('p', { ...draftAccount, query: 'lots' }), /属于其他站点/);
    assert.equal(wrongHost.calls.length, 1);

    const outcomes = [
        [{ projects: [] }, /未找到/],
        [{ projects: [slotsProject, slotsProject] }, /查到多个/],
        [{ projects: [slotsProject], pagination: { total: 2, has_more: true } }, /查到多个/],
        [{ projects: [{ ...slotsProject, project_key: null }] }, /数据无效/]
    ];
    for (const [data, error] of outcomes) {
        const f = setup({ respond: allowProjectSearch(() => reply(data)) });
        await assert.rejects(f.service.lookupProject('p', { ...draftAccount, query: slotsProject.name }), error);
    }
    const differentSpace = setup({ respond: allowProjectSearch(() => reply({ projects: [{ ...slotsProject, simple_name: 'different' }] })) });
    await assert.rejects(differentSpace.service.lookupProject('p', { ...draftAccount, query: 'https://project.feishu.cn/lots/overview' }), /空间短名不一致/);
    const stale = setup({ respond: (cli, args, _options, view) => allowProjectSearch(() => {
        view.revision = 'replaced';
        return reply({ projects: [slotsProject] });
    })(cli, args) });
    await assert.rejects(stale.service.lookupProject('p', { ...draftAccount, query: 'lots' }), /项目配置已变化/);
});

test('缺陷类型优先采用官方 issue，推断不唯一时交给用户确认', async () => {
    const custom = { type_key: 'custom-defect', name: '缺陷' };
    const options = [
        [[...defaultTypes, custom], 'issue', ['story', 'issue', 'custom-defect']],
        [[{ ...defaultTypes[1], is_disable: 1 }, custom], 'custom-defect', ['custom-defect']],
        [[defaultTypes[0], custom, { type_key: 'custom-bug', name: 'Bug' }], '', ['story', 'custom-defect', 'custom-bug']],
        [[defaultTypes[0]], '', ['story']]
    ];
    for (const [types, workItemType, keys] of options) {
        const f = setup({ respond: allowProjectSearch(() => reply({ projects: [slotsProject] }), types) });
        const result = await f.service.lookupProject('p', { ...draftAccount, query: 'lots' });
        assert.equal(result.workItemType, workItemType);
        assert.deepEqual(result.workItemTypes.map(type => type.key), keys);
    }
});

test('首次配置可先授权表单中的 Meegle 账号，再查询项目键', async () => {
    let finish;
    let logged = false;
    const f = setup({ respond: (_cli, args) => {
        if (args.includes('config') && !logged) { return reply('(not set)'); }
        if (args.includes('init')) { return reply(projectDevice); }
        if (args.includes('poll')) { return new Promise(resolve => { finish = () => { logged = true; resolve(reply({})); }; }); }
        if (args.includes('status') && logged) { return reply({ authenticated: true, host: values.host }); }
        if (args.includes('me')) { return reply({ user_key: 'fake-account-id' }); }
        if (args.includes('search')) { return reply({ projects: [slotsProject] }); }
        if (args.includes('meta-types')) { return reply({ list: defaultTypes }); }
    } });
    f.view.configured = false;
    const saved = structuredClone(f.view);
    const before = await f.service.checkProjectAccount('p', draftAccount);
    assert.equal(before.meegle.state, 'login');
    assert.equal(before.feishu, undefined);
    const pending = await f.service.authorizeProjectAccount('p', draftAccount);
    assert.equal(pending.meegle.state, 'pending');
    assert.deepEqual(f.opened, [projectDevice.verification_uri_complete]);
    assert.doesNotMatch(JSON.stringify(pending), /private-fixture-device|client-fixture/);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    const verified = await f.service.checkProjectAccount('p', draftAccount);
    assert.equal(verified.meegle.state, 'verified');
    assert.doesNotMatch(JSON.stringify(verified), /fake-account-id/);
    assert.equal((await f.service.lookupProject('p', { ...draftAccount, query: 'lots' })).projectKey, slotsProject.project_key);
    assert.ok(f.calls.every(c => c.args.includes(draftAccount.profile)));
    assert.deepEqual(f.view, saved);
    f.service.dispose();
});

test('Meegle device login opens once, keeps private codes internal and verifies user me after completion', async () => {
    let complete;
    let logged = false;
    const f = setup({ respond: (cli, args) => {
        if (cli !== 'meegle') { return; }
        if (args.includes('init')) { return reply(projectDevice); }
        if (args.includes('poll')) {
            return new Promise(resolve => { complete = () => { logged = true; resolve(reply({})); }; });
        }
        if (args.includes('status') && logged) { return reply({ authenticated: true, host: values.host }); }
        if (args.includes('me')) { return reply({ data: { code: 0, data: { user_key: 'project-actor', name: 'private fixture' } }, meta: {}, error: null }); }
    } });
    const [one, two] = await Promise.all([f.service.authorize('p', 'meegle'), f.service.authorize('p', 'meegle')]);
    assert.equal(one.meegle.state, 'pending');
    assert.equal(two.meegle.state, 'pending');
    assert.equal(f.opened.length, 1);
    const waiting = await f.service.check('p');
    assert.equal(waiting.meegle.userCode, projectDevice.user_code);
    assert.equal(JSON.stringify(waiting).includes(projectDevice.device_code), false);
    assert.equal(f.calls.filter(x => x.args.includes('poll')).length, 1);
    assert.ok(f.calls.filter(x => x.cli === 'meegle').every(x => x.args.includes(values.profile) && (x.args.includes('config') ? !x.options.host : x.options.host === values.host)));
    complete();
    await new Promise(resolve => setImmediate(resolve));
    const done = await f.service.check('p');
    assert.equal(done.meegle.state, 'verified');
    assert.equal(done.feishu.state, 'login');
    assert.equal(done.notifications.state, 'unverified');
    assert.equal(Object.hasOwn(done, 'identityMapping'), false);
    assert.doesNotMatch(JSON.stringify(done), /private fixture|project-actor|fake-secret-never-return|ABCD-EFGH/);
});

test('Feishu uses the notification app, asks for no business scopes, and verifies the personal identity separately', async () => {
    let finish;
    let ready = false;
    const url = 'https://accounts.feishu.cn/oauth/device?user_code=ABC';
    const f = setup({ respond: (cli, args) => {
        if (cli !== 'lark-cli') { return; }
        assert.equal(args[0], '--profile=' + values.appId);
        if (args.includes('--no-wait')) {
            assert.ok(args.includes('offline_access'));
            assert.ok(!args.includes('--recommend'));
            return reply({ device_code: 'sensitive-fixture', expires_in: 360, verification_url: url });
        }
        if (args.includes('--device-code')) { return new Promise(resolve => { finish = () => { ready = true; resolve(reply({})); }; }); }
        if (ready) { return reply({ appId: values.appId, identities: { user: { verified: true, available: true } } }); }
    } });
    const waiting = await f.service.authorize('p', 'feishu');
    assert.equal(waiting.feishu.state, 'pending');
    assert.deepEqual(f.opened, [url]);
    assert.doesNotMatch(JSON.stringify(waiting), /sensitive-fixture|user_code/);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    const done = await f.service.check('p');
    assert.equal(done.feishu.state, 'verified');
});

test('飞书首次授权通过 stdin 注册当前飞书应用，并直接打开授权页', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'defect-feishu-cli-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'lark-cli');
    const configured = { appId: 'cli_workbenchfixture', appSecret: 'fixture-secret-through-stdin', revision: 'saved-app' };
    const verified = 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=WORK-BENCH';
    await fs.writeFile(file, [
        '#!/usr/bin/env node',
        "const assert = require('node:assert/strict');",
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "const state = path.join(__dirname, 'profile.json');",
        "const [first, second, ...rest] = process.argv.slice(2);",
        `const appId = ${JSON.stringify(configured.appId)};`,
        `const secret = ${JSON.stringify(configured.appSecret)};`,
        `const url = ${JSON.stringify(verified)};`,
        "const profile = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state)) : null;",
        "assert.ok(!process.argv.some(arg => arg.includes(secret)));",
        "assert.ok(!Object.values(process.env).some(value => value.includes(secret)));",
        "if (first === 'profile' && second === 'list') {",
        "  process.stdout.write(JSON.stringify([{name: 'another', appId: 'cli_other', brand: 'feishu', active: true}, ...(profile ? [profile] : [])]));",
        "} else if (first === 'profile' && second === 'add') {",
        "  assert.equal(profile, null);",
        "  assert.deepEqual(rest, ['--name', rest[1], '--app-id', appId, '--app-secret-stdin', '--brand', 'feishu']);",
        "  assert.match(rest[1], /^workbench-defect-[a-f0-9]{24}$/);",
        "  assert.equal(fs.readFileSync(0, 'utf8'), secret + '\\n');",
        "  fs.writeFileSync(state, JSON.stringify({name: rest[1], appId, brand: 'feishu'}));",
        "} else if (first === '--profile=' + appId && second === 'auth' && rest[0] === 'status') {",
        "  if (!profile) process.exitCode = 1;",
        "  else process.stdout.write(JSON.stringify({appId, brand: 'feishu', identities: {user: {status: 'missing'}}}));",
        "} else if (first === '--profile=' + appId && second === 'auth' && rest.includes('--no-wait')) {",
        "  assert.ok(profile);",
        "  assert.deepEqual(rest, ['login', '--scope', 'offline_access', '--no-wait', '--json']);",
        "  process.stdout.write(JSON.stringify({device_code: 'hidden-device-code', expires_in: 300, verification_url: url}));",
        "} else if (!(first === '--profile=' + appId && second === 'auth' && rest.includes('--device-code'))) {",
        "  process.exitCode = 2;",
        "}"
    ].join('\n'), { mode: 0o700 });
    const opened = [];
    let checks = 0;
    const service = new DefectAuth({
        binding: { readSettings: async () => ({ configured: true, projectId: 'p', revision: 'one', values }) },
        notifications: { read: async () => ({ ...configured }), appToken: async () => {} },
        find: async name => name === 'lark-cli' ? { file, dirs: [path.dirname(process.execPath), '/usr/bin'] } : null,
        openExternal: async url => opened.push(url)
    });
    t.after(() => service.dispose());
    const before = await service.check('p', '1.4.0');
    assert.equal(before.feishu.state, 'configure');
    assert.equal(before.feishu.action, 'authorize');
    assert.deepEqual(await fs.readdir(dir), ['lark-cli']);
    const report = await service.authorize('p', 'feishu', '1.4.0', async () => { checks += 1; });
    assert.equal(report.feishu.state, 'pending');
    assert.equal(report.feishu.canCancel, true);
    assert.deepEqual(opened, [verified]);
    assert.ok(checks >= 3);
    assert.doesNotMatch(JSON.stringify(report), /command|fixture-secret|hidden-device-code/);
});

test('飞书授权只能从原工作树和宿主取消，旧轮次退出不影响重试', async t => {
    const poll = [];
    const respond = (cli, args, { signal }) => {
        if (cli !== 'lark-cli') { return; }
        if (args.includes('--no-wait')) { return reply({ device_code: 'fixture-device-code', expires_in: 300,
            verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD' }); }
        if (args.includes('--device-code')) { return new Promise(resolve => poll.push({ resolve, signal })); }
    };
    const first = setup({ respond });
    const other = setup({ respond });
    t.after(() => { first.service.dispose(); other.service.dispose(); });
    assert.equal((await first.service.authorize('p', 'feishu')).feishu.canCancel, true);
    assert.equal((await other.service.check('p')).feishu.canCancel, undefined);
    assert.equal((await other.service.cancelFeishuAuthorization('p')).feishu.state, 'pending');
    assert.equal(poll[0].signal.aborted, false);
    assert.equal((await first.service.cancelFeishuAuthorization('p')).feishu.action, 'authorize');
    assert.equal(poll[0].signal.aborted, true);
    assert.equal((await first.service.authorize('p', 'feishu')).feishu.state, 'pending');
    poll[0].resolve({ code: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await first.service.check('p')).feishu.state, 'pending');
    poll[1].resolve({ code: 1 });
    await new Promise(resolve => setImmediate(resolve));
    const failed = await first.service.check('p');
    assert.equal(failed.feishu.state, 'error');
    assert.equal(failed.feishu.action, 'authorize');
    assert.equal(failed.feishu.command, undefined);
    assert.equal((await first.service.authorize('p', 'feishu')).feishu.state, 'pending');
});

test('已保存的飞书应用鉴权失败时不创建 CLI 配置，修正后可重试', async t => {
    const config = { appId: 'cli_invalidfixture', appSecret: 'fixture-secret', revision: 'invalid' };
    const f = setup({
        notifications: { read: async () => ({ ...config }), appToken: async record => {
            if (record.revision === 'invalid') { throw new Error('敏感的底层错误'); }
        } },
        respond: (cli, args) => {
            if (cli !== 'lark-cli') { return; }
            if (args.includes('list')) { return reply([]); }
            if (args.includes('status')) { return { code: 1 }; }
            if (args.includes('add')) { return { code: 1 }; }
        }
    });
    t.after(() => f.service.dispose());
    const failed = await f.service.authorize('p', 'feishu', '1.4.0');
    assert.match(failed.feishu.message, /飞书应用鉴权未通过/);
    assert.equal(failed.feishu.action, 'authorize');
    assert.doesNotMatch(JSON.stringify(failed), /敏感的底层错误|fixture-secret/);
    assert.ok(!f.calls.some(call => call.args.includes('add')));
    assert.deepEqual(f.opened, []);
    config.revision = 'corrected';
    await f.service.authorize('p', 'feishu', '1.4.0');
    assert.equal(f.calls.filter(call => call.args.includes('add')).length, 1);
});

test('rejects unexpected hosts, mismatched applications, raw errors and unsafe verification URLs', async () => {
    const invalid = setup({ values: { host: 'example.invalid', notificationProvider: 'command' } });
    assert.equal((await invalid.service.authorize('p', 'meegle')).meegle.state, 'configure');
    assert.deepEqual(invalid.calls, []);
    for (const url of ['http://project.feishu.cn/x', 'https://project.feishu.cn.untrusted.invalid/x', 'https://project.feishu.cn:4200/x',
        'https://who@project.feishu.cn/x', 'https://project.feishu.cn/x?device_code=secret']) {
        const bad = setup({ respond: (cli, args) => {
            if (args.includes('init')) { return reply({ ...projectDevice, verification_uri_complete: url }); }
            if (cli === 'lark-cli' && args.includes('list')) { return reply([]); }
            if (cli === 'lark-cli') { return reply({ appId: 'cli_another', identities: { user: { verified: true } } }); }
        } });
        const response = await bad.service.authorize('p', 'meegle');
        assert.equal(response.meegle.state, 'error');
        assert.equal(response.feishu.state, 'configure');
        assert.deepEqual(bad.opened, []);
        assert.ok(!bad.calls.some(c => c.args.includes('poll')));
        assert.doesNotMatch(JSON.stringify(response), /another|untrusted|device_code/);
    }
    const network = setup({ respond: (cli, args) => cli === 'meegle' && args.includes('status') ?
        { code: 2, data: { host: values.host, authenticated: false, reason: 'server unreachable: fixture-diagnostic' } } : undefined });
    const status = await network.service.authorize('p', 'meegle');
    assert.equal(status.meegle.state, 'error');
    assert.equal(status.meegle.action, undefined);
    assert.doesNotMatch(JSON.stringify(status), /fixture-diagnostic/);
    assert.deepEqual(network.opened, []);
});

test('a changed project cannot open an authorization page after device initiation', async () => {
    const f = setup({ respond: (_cli, args, _options, view) => {
        if (args.includes('init')) { view.revision = 'replaced'; return reply(projectDevice); }
    } });
    assert.equal((await f.service.authorize('p', 'meegle')).meegle.state, 'error');
    assert.deepEqual(f.opened, []);
    assert.ok(!f.calls.some(call => call.args.includes('poll')));
    f.service.dispose();
});

test('a profile belonging to another host is diagnosed before contacting any project server', async () => {
    const f = setup({ respond: (cli, args) => cli === 'meegle' && args.includes('config') ? reply('meegle.com') : undefined });
    const result = await f.service.authorize('p', 'meegle');
    assert.equal(result.meegle.state, 'configure');
    assert.ok(f.calls.filter(c => c.cli === 'meegle').every(c => c.args.includes('config') && !c.options.host));
    assert.deepEqual(f.opened, []);
});

test('a Finder-style process runs the fixed CLI in a temporary fixture and returns only sanitized state', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'defect-cli-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'meegle');
    const stub = [
        '#!/usr/bin/env node',
        "const args = process.argv.slice(2);",
        "if (args.includes('config')) process.stdout.write('project.feishu.cn\\n');",
        "else if (args.includes('status')) process.stdout.write(JSON.stringify({ authenticated: true, host: process.env.MEEGLE_HOST }));",
        "else if (args.includes('me')) process.stdout.write(JSON.stringify({data: {user_key: 'actor', marker: 'private example'}, meta: {}}));",
        "else process.exitCode = 2;"
    ].join('\n');
    await fs.writeFile(file, stub, { mode: 0o700 });
    const service = new DefectAuth({
        binding: { readSettings: async () => ({ configured: true, projectId: 'p', revision: 'one', values }) },
        find: async name => name === 'meegle' ? { file, dirs: [path.dirname(process.execPath), '/usr/bin'] } : null,
        env: {}
    });
    t.after(() => service.dispose());
    const result = await service.check('p');
    assert.equal(result.meegle.state, 'verified');
    assert.equal(result.feishu.state, 'missing');
    assert.doesNotMatch(JSON.stringify(result), /private example/);
});
