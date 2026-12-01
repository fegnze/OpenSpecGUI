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
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { CapabilityProjectServices } = require('../src/main/capability-project-services');
const { CapabilityRegistry } = require('../src/main/capability-registry');
const skill = path.resolve(__dirname, '../src/capabilities/skills/feishu-defect-agent');

async function fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-discovery-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataPath = path.join(root, 'installed');
    const a = { id: 'first', rootPath: path.join(root, 'a/project') };
    const b = { id: 'second', rootPath: path.join(root, 'b/project') };
    await fs.mkdir(path.dirname(b.rootPath), { recursive: true });
    await execFile('git', ['init', '--quiet', a.rootPath]);
    await execFile('git', ['-C', a.rootPath, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'fixture']);
    await execFile('git', ['-C', a.rootPath, 'worktree', 'add', '--quiet', '--detach', b.rootPath]);
    const active = { current: a };
    const options = { userDataPath, getActive: () => active.current };
    const scopes = new CapabilityProjectServices(options);
    const settings = new Proxy({}, { get: (_obj, method) => (...args) => {
        const ctx = { root: active.current.rootPath, host: 'codex' };
        return scopes.get(ctx).defectBinding[method](...args);
    } });
    const registry = new CapabilityRegistry(options);
    for (const project of [b, a]) {
        active.current = project;
        const { planId } = await registry.preview({ operation: 'bind', id: 'feishu-defect-agent', projectId: project.id, host: 'codex', scope: 'project', version: '1.2.0' }, { historical: true });
        await registry.apply({ planId, projectId: project.id });
    }
    const entry = (await registry.list({ host: 'codex', projectId: a.id })).items.find(item => item.id === 'feishu-defect-agent').pinnedVersion.localEntry;
    const cli = path.join(path.dirname(entry), 'scripts/defects.mjs');
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, 'meegle'), [
        '#!/usr/bin/env node',
        "const command = process.argv.slice(2, 4).join(' ');",
        'const replies = {',
        "  'user me': { user_key: 'fixture' },",
        "  'auth status': { authenticated: true },",
        "  'workitem meta-fields': { has_more: false, list: ['name', 'work_item_status', 'priority', 'current_status_operator', 'description'].map(field_key => ({ field_key })) },",
        "  'workitem meta-roles': { has_more: false, list: [] }",
        '};',
        'if (!Object.hasOwn(replies, command)) process.exit(2);',
        'console.log(JSON.stringify(replies[command]));',
        ''
    ].join('\n'), { mode: 0o700 });
    async function run(file, checkout, extra = [], command = 'choices') {
        const cwd = path.join(checkout.rootPath, 'src/nested');
        await fs.mkdir(cwd, { recursive: true });
        const args = [file, command, '--state-dir', path.join(root, 'state', checkout.id), ...extra];
        const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH };
        const result = await execFile(process.execPath, args, { cwd, env }).catch(error => {
            if (error.stdout) return error;
            throw error;
        });
        return JSON.parse(result.stdout);
    }
    async function configure(project, branch) {
        active.current = project;
        const form = await settings.readSettings(project.id);
        const projectSpace = 'team-' + project.id;
        return settings.saveSettings(project.id, form.revision, {
            ...form.values, projectKey: projectSpace, projectSpace, workItemType: 'issue',
            sources: [{ link: 'https://project.feishu.cn/' + projectSpace + '/issueView/bugs' }], branch
        });
    }
    return { root, a, b, active, settings, configure, run, cli, registry, scopes, userDataPath };
}

test('实际 CLI 从同名 worktree 的子目录选择当前项目，显式 --binding 优先', async t => {
    const f = await fixture(t);
    const doctor = (project, flags) => f.run(f.cli, project, flags, 'doctor');
    const first = await f.configure(f.a, 'alpha');
    assert.deepEqual((await doctor(f.a)).repositories, [{ id: 'current', branch: 'alpha', phases: [] }]);
    assert.equal((await doctor(f.b)).error.code, 'BINDING_REQUIRED');
    await f.configure(f.b, 'beta');
    assert.deepEqual((await doctor(f.b)).repositories, [{ id: 'current', branch: 'beta', phases: [] }]);
    assert.deepEqual((await doctor(f.a)).repositories, [{ id: 'current', branch: 'alpha', phases: [] }]);
    assert.deepEqual((await doctor(f.b, ['--binding', first.path])).repositories, [{ id: 'current', branch: 'alpha', phases: [] }]);
    f.active.current = f.b;
    await f.settings.template(f.b.id);
    assert.equal((await doctor(f.b)).error.code, 'BINDING_REQUIRED');
    for (const project of [f.a, f.b]) {
        assert.equal((await execFile('git', ['-C', project.rootPath, 'status', '--porcelain'])).stdout, '');
    }
});

test('独立安装沿用原项目映射，工作台只从真实登记的安装位置读取项目绑定', async t => {
    const f = await fixture(t);
    const configured = await f.configure(f.a, 'workbench');
    const standalone = path.join(f.root, 'standalone');
    await fs.cp(skill, standalone, { recursive: true });
    const data = JSON.parse(await fs.readFile(configured.path));
    data.release_provider = 'Standalone';
    await fs.writeFile(path.join(standalone, 'projects.local.json'), JSON.stringify({ project: data }));
    assert.equal((await f.run(path.join(standalone, 'scripts/defects.mjs'), f.a)).project_defaults.release_provider, 'Standalone');
    const falseInstall = path.join(f.a.rootPath, 'capabilities', 'versions', 'a'.repeat(64));
    await fs.cp(standalone, falseInstall, { recursive: true });
    assert.equal((await f.run(path.join(falseInstall, 'scripts/defects.mjs'), f.a)).error.code, 'WORKBENCH_INSTALL_INVALID');
});

test('应用升级自动启用随包能力，并保留原安装快照供兼容核对', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-upgrade-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const legacy = path.join(dir, 'old-catalog');
    await fs.mkdir(path.join(legacy, 'skill'), { recursive: true });
    const oldSkill = '---\nname: feishu-defect-agent\ndescription: 旧版夹具\n---\n调用时指定 --binding。\n';
    await fs.writeFile(path.join(legacy, 'skill/SKILL.md'), oldSkill);
    await fs.writeFile(path.join(legacy, 'catalog.json'), JSON.stringify([{ id: 'feishu-defect-agent', kind: 'skill',
        name: '飞书缺陷', version: '1.0.0', source: 'skill/SKILL.md', origin: 'fixture' }]));
    const options = { userDataPath: path.join(dir, 'data'), getActive: () => ({id: 'fixture', rootPath: dir}) };
    const old = new CapabilityRegistry({ ...options, catalogRoot: legacy });
    const request = { operation: 'bind', id: 'feishu-defect-agent', host: 'codex', projectId: 'fixture', scope: 'project', version: '1.0.0' };
    await old.apply({ ...await old.preview(request), projectId: 'fixture' });
    const entry = (await old.list(request)).items.find(i => i.id === request.id).pinnedVersion.localEntry;
    const upgraded = new CapabilityRegistry(options);
    await upgraded.upgradeBundledBindings();
    const item = (await upgraded.list(request)).items.find(i => i.id === request.id);
    assert.equal(item.effectiveVersion, '1.6.13');
    assert.notEqual(item.pinnedVersion.localEntry, entry);
    const { bindings } = JSON.parse(await fs.readFile(upgraded.file));
    assert.deepEqual(bindings[0].legacyVersions, [request.version]);
    assert.equal(await fs.readFile(entry, 'utf8'), oldSkill);
});

test('1.3.0 从真实工作树和三个宿主调用本机消息入口，旧版本和显式绑定保持独立', async t => {
    const f = await fixture(t);
    const bridge = path.join(f.userDataPath, 'host-integration', 'bin', 'workbench-hook');
    const log = path.join(f.root, 'requests.jsonl');
    await fs.mkdir(path.dirname(bridge), { recursive: true });
    await fs.writeFile(bridge, [
        '#!/usr/bin/env node',
        "const fs = require('node:fs');",
        "const input = JSON.parse(fs.readFileSync(0, 'utf8'));",
        'const host = process.argv[3];',
        'fs.appendFileSync(' + JSON.stringify(log) + ', JSON.stringify({cwd:process.cwd(),host,input})+"\\n");',
        "if (process.argv[2] !== '--defect-app') process.exit(2);",
        "if (input.action === 'status') console.log(JSON.stringify({configured:true,appId:'cli_fixture'}));",
        "else if (input.action === 'request' && input.appId === 'cli_fixture') console.log(JSON.stringify({status:200,body:{code:0,data:{is_in_chat:true,chat_mode:'group'}}}));",
        "else process.exit(2);",
        '',
    ].join('\n'), { mode: 0o700 });

    const old = await f.configure(f.a, 'legacy');
    let managedEntry;
    for (const [project, host] of [[f.a,'claude'],[f.a,'dsh'],[f.b,'codex']]) {
        f.active.current = project;
        const req = { operation:'bind',id:'feishu-defect-agent',projectId:project.id,host,scope:'project',version:'1.3.0' };
        const plan = await f.registry.preview(req, { historical: true });
        await f.registry.apply({planId:plan.planId,projectId:project.id});
        const item = (await f.registry.list({projectId:project.id,host})).items.find(row => row.id === req.id);
        managedEntry = item.pinnedVersion.localEntry;
        const target = f.scopes.get({root:project.rootPath,host}).defectBinding;
        const form = await target.readSettings(project.id);
        const projectSpace = 'fixture-' + project.id;
        await target.saveSettings(project.id,form.revision,{ ...form.values, projectKey:projectSpace,projectSpace,workItemType:'issue',
            sources:[{link:'https://project.feishu.cn/' + projectSpace + '/issueView/bugs'}],branch:host });
    }
    const modern = path.join(path.dirname(managedEntry), 'scripts/defects.mjs');
    const doctor = (project, flags) => f.run(modern, project, flags, 'doctor');
    const dsh = f.scopes.get({root:f.a.rootPath,host:'dsh'}).defectBinding;
    f.active.current = f.a;
    const dshSetting = await dsh.status(f.a.id);
    const dshBinding = JSON.parse(await fs.readFile(dshSetting.path));
    dshBinding.notifications = { provider: 'command', argv: ['never-run-old-command'] };
    await fs.writeFile(dshSetting.path, JSON.stringify(dshBinding));
    for (const [project, host] of [[f.a,'claude'],[f.a,'dsh'],[f.b,'codex']]) {
        const result = await doctor(project, ['--workbench-host', host]);
        assert.equal(result.repositories[0].branch, host);
    }
    assert.equal((await doctor(f.a, ['--workbench-host','codex'])).error.code, 'BINDING_REQUIRED');
    assert.equal((await doctor(f.b, ['--workbench-host','dsh'])).error.code, 'BINDING_REQUIRED');
    assert.equal((await doctor(f.a, ['--binding',old.path])).repositories[0].branch, 'legacy');
    assert.equal((await f.run(f.cli,f.a,[],'doctor')).repositories[0].branch, 'legacy');
    const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const inputs = calls.map(({cwd, host, input}) => [cwd, host, input.action]);
    assert.deepEqual(inputs,[[f.a.rootPath,'claude','status'],[f.a.rootPath,'dsh','status'],[f.b.rootPath,'codex','status']]);
    assert.ok(calls.every(call => call.input.versionDigest === path.basename(path.dirname(managedEntry))));

    await execFile('git', ['-C', f.a.rootPath, 'checkout', '--quiet', '-b', 'dsh']);
    await execFile('git', ['-C', f.a.rootPath, 'remote', 'add', 'origin', 'https://example.invalid/fixture.git']);
    const inputFile = path.join(f.root, 'prepare.json');
    await fs.writeFile(inputFile, JSON.stringify({ mode:'triage', qa:{chat_id:'oc_fixture'},
        actor_target:{receive_id_type:'user_id',receive_id:'test-user'} }));
    const options = ['--workbench-host','dsh','--input',inputFile];
    const prepared = await f.run(modern, f.a, options, 'prepare');
    assert.equal(prepared.ready, true, JSON.stringify(prepared.diagnostics));
    await fs.writeFile(inputFile, JSON.stringify({ preparation_id:prepared.preparation_id, confirmed:true }));
    const started = await f.run(modern, f.a, options, 'start');
    assert.ok(started.run_id, JSON.stringify(started.error));
});

test('工作台消息传输覆盖 QA 预检、发卡、更新及回读，保留 App ID 并只转发必要参数', async () => {
    const url = require('node:url').pathToFileURL(path.resolve(skill, '../feishu-defect-agent-1.3.0/scripts/lib') + path.sep);
    const { managedNotifications } = await import(new URL('workbench-notifications.mjs',url));
    const { notificationPreflight, notify, updateNotification, verifyNotificationMention } = await import(new URL('notifications.mjs',url));
    const calls = [];
    let lastCard;
    const runCommand = async (argv, { cwd, input }) => {
        assert.equal(argv[2], 'dsh');
        assert.equal(cwd, '/fixture/worktree');
        assert.equal(input.versionDigest, 'd'.repeat(64));
        calls.push(input);
        const reply = data => ({ code:0, stdout:JSON.stringify(data) });
        if (input.action === 'status') return reply({configured:true,appId:'cli_fixture'});
        assert.equal(input.appId,'cli_fixture');
        const route = new URL(input.url);
        assert.equal(route.origin,'https://open.feishu.cn');
        assert.equal(input.headers, undefined);
        const method = input.method;
        let data;
        if (route.pathname.endsWith('/members/is_in_chat')) data = {is_in_chat:true};
        else if (route.pathname.includes('/chats/')) data = {chat_mode:'group',name:'Fixture'};
        else if (method === 'POST') {
            lastCard = JSON.parse(input.body).content;
            data = {message_id:'om_fixture',chat_id:'oc_fixture'};
        } else if (method === 'PATCH') {
            lastCard = JSON.parse(input.body).content;
            data = {};
        } else {
            data = {items:[{message_id:'om_fixture',chat_id:'oc_fixture',msg_type:'interactive',body:{content:lastCard}}]};
        }
        return reply({status:200,body:{code:0,data}});
    };
    const options = { managed:await managedNotifications({ checkoutRoot:'/fixture/worktree', dataDir:'/fixture/user-data',
        host:'dsh',versionDigest:'d'.repeat(64) },runCommand), env:{}, fetch:() => assert.fail('Worktree must use the broker') };
    const binding = {host:'project.feishu.cn', project_key:'fixture', work_item_type:'defect',
        issue_url_template:'https://project.feishu.cn/fixture/defect/detail/{issue_id}',
        notifications:{provider:'feishu-app',qa:{chat_id:'oc_fixture',receive_id_type:'chat_id',receive_id:'oc_fixture'},
            actors:{creator:{receive_id_type:'open_id',receive_id:'ou_fixture'}}}};
    const actor = {id:'fixture'};
    assert.equal((await notificationPreflight(binding,actor,options)).ready,true);
    const request = { kind:'wait_qa', request_key:'fixture', issue:{ project_key:'fixture',work_item_type:'defect',id:'12',creator:{id:'creator'} }, summary:'fixture' };
    const sent = await notify(binding, actor, request, options);
    assert.equal(sent.status, 'confirmed');
    const updated = await updateNotification(binding, actor, request, sent, options);
    assert.equal(updated.status, 'confirmed');
    const receipt = await verifyNotificationMention(binding,sent,sent.creator_mention.status === 'included'
        ? { ...sent.creator_mention,status:'resolved' } : sent.creator_mention,options);
    assert.equal(receipt.status, 'confirmed');
    assert.deepEqual(calls.map(call => call.method).filter(Boolean),['GET','GET','POST','PATCH','GET','GET']);
});


test('启动器缺失时仅在没有本机消息应用记录的情况下保留独立配置', async t => {
    const { managedNotifications } = await import('../src/capabilities/skills/feishu-defect-agent-1.3.0/scripts/lib/workbench-notifications.mjs');
    const { digest } = await import('../src/capabilities/skills/feishu-defect-agent-1.3.0/scripts/lib/io.mjs');
    const checkoutRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'notification-launcher-'));
    t.after(() => fs.rm(checkoutRoot,{recursive:true,force:true}));
    const dataDir = path.join(checkoutRoot,'data');
    const scope = { checkoutRoot, dataDir, host:'dsh',versionDigest:'c'.repeat(64) };
    assert.equal(await managedNotifications(scope), null);
    const directory = path.join(dataDir,'capability-projects',digest(checkoutRoot),'dsh');
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,'feishu-defect-notifications.enc'),'encrypted-fixture');
    await assert.rejects(managedNotifications(scope),{code:'NOTIFICATION_WORKBENCH_UNAVAILABLE'});
});