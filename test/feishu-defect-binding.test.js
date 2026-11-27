'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { FeishuDefectBinding, PROJECT_SKILL_VERSION } = require('../src/main/feishu-defect-binding');
const { teamProjectLink } = require('../src/main/feishu-defect-team-defaults');
const { validateBinding } = require('../src/capabilities/skills/feishu-defect-agent/scripts/lib/io.mjs');
const example = require('../src/capabilities/skills/feishu-defect-agent/assets/binding.example.json');

async function setup(t) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'defect-workbench-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    for (const sub of ['tree-a', 'tree-b', 'outside']) { await fs.mkdir(path.join(dir, sub)); }
    const first = { id: 'a', rootPath: path.join(dir, 'tree-a') };
    const second = { id: 'b', rootPath: path.join(dir, 'tree-b') };
    const active = { current: first };
    const data = path.join(dir, 'settings');
    const open = () => new FeishuDefectBinding({ userDataPath: data, getActive: () => active.current });
    return { dir, data, first, second, active, open, service: open() };
}

function validBinding() {
    return { version: 1, host: 'project.feishu.cn', project_key: 'fixture', work_item_type: 'issue',
        fields: { title: 'title', state: 'state', priority: 'priority', owners: 'owners', description: 'description' },
        sources: [{ kind: 'view', id: 'fixture-view' }], owners_semantics: 'current_state_operator',
        notifications: { provider: 'feishu-app', app_id: 'fixture-app', app_secret_env: 'FIXTURE_APP_SECRET' },
        repositories: [{ id: 'current', path: '../tree-a' }]
    };
}

test('保留外部单项目 JSON 的位置并在重启、切换和外部修改后重新检查', async t => {
    const { dir, data, first, second, active, open, service } = await setup(t);
    const file = path.join(dir, 'outside', 'binding.json');
    await fs.writeFile(file, JSON.stringify(validBinding()));
    const linked = await service.link(first.id, file);
    assert.equal(linked.configured, true);
    assert.equal(linked.path, file);
    assert.equal(path.resolve(path.dirname(linked.path), JSON.parse(await fs.readFile(file)).repositories[0].path), first.rootPath);
    const savedFiles = await fs.readdir(data, { recursive: true });
    assert.deepEqual(savedFiles.filter(f => f.endsWith('.json')).map(f => path.basename(f)), ['reference.json']);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(data, savedFiles.find(f => f.endsWith('.json'))))), { path: file });
    assert.deepEqual(await fs.readdir(first.rootPath), []);
    assert.equal((await open().status(first.id)).configured, true);
    active.current = second;
    assert.equal((await service.status(second.id)).path, null);
    await assert.rejects(service.link(first.id, file), /工作树/);
    active.current = first;
    await fs.writeFile(file, '{}');
    assert.equal((await service.status(first.id)).configured, false);
    await fs.rm(file);
    assert.match((await service.status(first.id)).message, /无法读取/);
});

test('模板只在用户目录创建，重复创建保留已填内容；多个工作树互相隔离', async t => {
    const { data, first, second, active, service } = await setup(t);
    const sample = await service.template(first.id);
    assert.equal(sample.configured, false);
    assert.ok(sample.path.startsWith(data + path.sep));
    assert.match(sample.message, /EXAMPLE/);
    const template = JSON.parse(await fs.readFile(sample.path));
    assert.equal(template.repositories[0].path, first.rootPath);
    assert.doesNotThrow(() => validateBinding(template));
    const content = JSON.stringify(validBinding(), null, 3);
    await fs.writeFile(sample.path, content);
    assert.equal((await service.status(first.id)).configured, true);
    assert.equal((await service.template(first.id)).path, sample.path);
    assert.equal(await fs.readFile(sample.path, 'utf8'), content);
    active.current = second;
    const other = await service.template(second.id);
    assert.notEqual(other.path, sample.path);
    assert.equal(other.configured, false);
    assert.deepEqual(await fs.readdir(first.rootPath), []);
    assert.deepEqual(await fs.readdir(second.rootPath), []);
});

test('嵌套凭据、错误类型或示例配置不能替换原绑定，不将输入内容回显给调用方', async t => {
    const { dir, first, service } = await setup(t);
    const file = path.join(dir, 'valid.json'), invalid = path.join(dir, 'invalid.json');
    await fs.writeFile(file, JSON.stringify(validBinding()));
    await service.link(first.id, file);
    const secret = 'fixture-private-literal';
    for (const change of [
        b => { b.notifications.app_secret = secret; },
        b => { b.client = { refreshToken: secret }; },
        b => { b.repositories[0].remote = 'https://' + secret + '@example.invalid/repo'; },
        b => { b.issue_url_template = 'https://example.invalid/item?access_token=' + secret; },
        b => { b.headers = { authorization: 'Bearer ' + secret }; },
        b => { b.project_key = 'EXAMPLE_PROJECT_KEY'; },
        b => { b.sources = []; },
        b => { b.fields.owners = null; },
        b => { b.fields.owners = ' '; }
    ]) {
        const input = validBinding();
        change(input);
        await fs.writeFile(invalid, JSON.stringify(input));
        await assert.rejects(service.link(first.id, invalid), error => !error.message.includes(secret));
        const current = await service.status(first.id);
        assert.equal(current.path, file);
        assert.equal(current.configured, true);
    }
});

test('用户数据位置落在工作树内时不创建本机配置', async t => {
    const { first } = await setup(t);
    const service = new FeishuDefectBinding({ userDataPath: path.join(first.rootPath, '.personal'), getActive: () => first });
    await assert.rejects(service.template(first.id), /业务工程之外/);
    assert.deepEqual(await fs.readdir(first.rootPath), []);
});

test('无需 JSON 即可从表单建立本机配置，保存后按真实 Skill 契约回读', async t => {
    const { first, data, open, service } = await setup(t);
    const fresh = await service.readSettings(first.id);
    assert.equal(fresh.configured, false);
    for (const key of ['fields', 'ownerSemantics', 'issueUrlTemplate', 'repositories', 'releaseProvider', 'profile', 'notificationProvider', 'appId', 'appSecretEnv', 'identityHost']) {
        assert.equal(Object.hasOwn(fresh.values, key), false, key);
        await assert.rejects(service.saveSettings(first.id, fresh.revision, { ...fresh.values, [key]: 'unexpected' }), /不支持的字段/);
    }
    assert.deepEqual(fresh.values.sources, [{ link: '' }]);
    const values = { ...fresh.values, projectKey: 'work-items', projectSpace: 'work-space', workItemType: 'issue', branch: 'feature/defects',
        sources: [{ link: 'https://project.feishu.cn/work-space/issueView/bugs' }, { link: 'https://project.feishu.cn/work-space/issue/detail/7' }] };
    const saved = await service.saveSettings(first.id, fresh.revision, values);
    assert.ok(saved.configured);
    assert.ok(saved.path.startsWith(data + path.sep));
    assert.notEqual(saved.revision, fresh.revision);
    assert.deepEqual(saved.values, values);
    const json = JSON.parse(await fs.readFile(saved.path));
    assert.doesNotThrow(() => validateBinding(json));
    assert.deepEqual(json.fields, {
        title: 'name', state: 'work_item_status', priority: 'priority', owners: 'current_status_operator', description: 'description'
    });
    assert.equal(json.owners_semantics, 'current_state_operator');
    assert.deepEqual(json.sources, [{ kind: 'view', id: 'bugs' }, { kind: 'issue', id: '7' }]);
    assert.deepEqual(json.repositories, [{ id: 'current', path: first.rootPath, branch: 'feature/defects' }]);
    assert.deepEqual(json.handoff, example.handoff);
    assert.equal(json.release_provider, example.release_provider);
    assert.deepEqual(json.notifications, { provider: 'feishu-app', app_id_env: 'FEISHU_APP_ID', app_secret_env: 'FEISHU_APP_SECRET' });
    assert.equal(json.cli.profile, 'feishu-defect-agent');
    assert.deepEqual(await open().readSettings(first.id), saved);
    assert.equal((await open().readSettings(first.id, { forAuthorization: true })).values.appSecretEnv, 'FEISHU_APP_SECRET');
    const again = await service.saveSettings(first.id, saved.revision, { branch: '' });
    assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(again.path)).repositories[0], 'branch'), false);
    assert.equal(again.path, saved.path, '保持 CLI 按绑定路径定位的运行历史');
    assert.deepEqual(await fs.readdir(first.rootPath), []);
});

test('编辑外部绑定生成可用本机副本，保留相对仓库、路由、字段和高级适配器', async t => {
    const { first, dir, service } = await setup(t);
    const file = path.join(dir, 'outside', 'external.json');
    const original = validBinding();
    original.repositories[0].match = { field: 'module', equals: 'client' };
    original.repositories[0].delivery = { publish: { argv: ['fixture-release', 'deploy'] } };
    original.fields.product = 'flavour';
    original.fields.attachments = 'evidence';
    original.issue_url_template = 'https://project.feishu.cn/fixture/issue/detail/{issue_id}';
    original.cli = { profile: 'old', executable: 'private-adapter' };
    original.notifications = { provider: 'command', argv: ['private-adapter'], qa: { receive_id_type: 'chat_id', receive_id: 'qa' } };
    original.budgets = { candidate_limit: 6 };
    original.identity_source = { host: 'team-identity', file: '/data/project-identities.json' };
    original.sources[0].note = 'existing source extension';
    original.handoff = { directory: 'docs/handoff' };
    const contents = JSON.stringify(original, null, 4);
    await fs.writeFile(file, contents);
    await service.link(first.id, file);
    const view = await service.readSettings(first.id);
    assert.deepEqual(view.values.sources, [{ link: 'https://project.feishu.cn/fixture/issueView/fixture-view' }]);
    assert.ok(!JSON.stringify(view).includes('private-adapter'));
    assert.ok(!JSON.stringify(view).includes('fixture-release'));
    for (const key of ['fields', 'ownerSemantics', 'issueUrlTemplate', 'repositories', 'releaseProvider', 'profile', 'notificationProvider', 'appId', 'appSecretEnv', 'identityHost']) {
        assert.equal(Object.hasOwn(view.values, key), false, key);
    }
    await assert.rejects(service.saveSettings(first.id, view.revision, { ...view.values, cli: { executable: 'unlisted' } }), /不支持的字段/);
    const changed = await service.saveSettings(first.id, view.revision, { ...view.values, branch: 'next-branch' });
    assert.notEqual(changed.path, file);
    const copy = JSON.parse(await fs.readFile(changed.path));
    assert.equal(copy.repositories[0].path, first.rootPath);
    assert.deepEqual(copy.repositories[0].delivery, original.repositories[0].delivery);
    assert.deepEqual(copy.repositories[0].match, original.repositories[0].match);
    assert.deepEqual(copy.notifications, original.notifications);
    assert.deepEqual(copy.budgets, original.budgets);
    assert.deepEqual(copy.fields, original.fields);
    assert.equal(copy.owners_semantics, original.owners_semantics);
    assert.equal(copy.issue_url_template, original.issue_url_template);
    assert.deepEqual(copy.cli, original.cli);
    assert.deepEqual(copy.identity_source, original.identity_source);
    assert.deepEqual(copy.sources, original.sources);
    assert.equal(copy.repositories[0].branch, 'next-branch');
    await assert.rejects(service.saveSettings(first.id, changed.revision, {
        ...changed.values, projectKey: 'abcdef0123456789abcdef01', projectSpace: 'next-space'
    }), /缺陷来源链接必须属于当前飞书项目/);
    const switched = await service.saveSettings(first.id, changed.revision, {
        ...changed.values, projectKey: 'abcdef0123456789abcdef01', projectSpace: 'next-space',
        sources: [{ link: 'https://project.feishu.cn/next-space/issueView/new-view' }]
    });
    assert.equal(switched.values.projectSpace, 'next-space');
    const switchedConfig = JSON.parse(await fs.readFile(switched.path));
    assert.deepEqual(switchedConfig.fields, example.fields);
    assert.equal(switchedConfig.owners_semantics, example.owners_semantics);
    assert.equal(switchedConfig.issue_url_template, 'https://project.feishu.cn/next-space/issue/detail/{issue_id}');
    assert.equal(await fs.readFile(file, 'utf8'), contents);
    assert.deepEqual(await fs.readdir(first.rootPath), []);
});

test('保存旧配置时只为标准当前状态负责人补齐语义', async t => {
    const { first, dir, service } = await setup(t);
    const file = path.join(dir, 'outside', 'binding.json');
    for (const [owner, semantics] of [['current_status_operator', 'current_state_operator'], ['custom-operator', undefined]]) {
        const original = validBinding();
        original.fields.owners = owner;
        delete original.owners_semantics;
        await fs.writeFile(file, JSON.stringify(original));
        await service.link(first.id, file);
        const view = await service.readSettings(first.id);
        assert.deepEqual(view.values.sources, [{ link: '', kind: 'view', savedIndex: 0 }]);
        const saved = await service.saveSettings(first.id, view.revision, view.values);
        const copy = JSON.parse(await fs.readFile(saved.path));
        assert.deepEqual(copy.fields, original.fields);
        assert.deepEqual(copy.sources, original.sources);
        assert.equal(copy.owners_semantics, semantics, owner);
    }
});

test('旧配置指向另一检出目录时保留单路由，不为候选分支追加仓库', async t => {
    const { first, second, dir, service } = await setup(t);
    const file = path.join(dir, 'outside', 'binding.json');
    const original = validBinding();
    original.repositories[0].path = '../tree-b';
    await fs.writeFile(file, JSON.stringify(original));
    await service.link(first.id, file);
    const view = await service.readSettings(first.id);
    await assert.rejects(service.saveSettings(first.id, view.revision, { branch: 'candidate' }), /仓库路由未指向当前工作树/);
    const saved = await service.saveSettings(first.id, view.revision, view.values);
    const copy = JSON.parse(await fs.readFile(saved.path));
    assert.deepEqual(copy.repositories, [{ id: 'current', path: second.rootPath }]);
});

test('并发编辑、外部修改及项目切换后拒绝旧表单，保留最后一次有效配置', async t => {
    const { first, second, active, dir, service } = await setup(t);
    const file = path.join(dir, 'outside', 'bound.json');
    await fs.writeFile(file, JSON.stringify(validBinding()));
    await service.link(first.id, file);
    const initial = await service.readSettings(first.id);
    active.current = second;
    await assert.rejects(service.saveSettings(first.id, initial.revision, initial.values), /工作树/);
    await assert.rejects(service.saveSettings(second.id, initial.revision, initial.values), /重新打开/);
    active.current = first;
    await fs.writeFile(file, JSON.stringify({ ...validBinding(), release_provider: 'External' }));
    await assert.rejects(service.saveSettings(first.id, initial.revision, initial.values), /重新打开/);
    const fresh = await service.readSettings(first.id);
    const replies = await Promise.allSettled(['first', 'second'].map(branch =>
        service.saveSettings(first.id, fresh.revision, { ...fresh.values, branch })));
    assert.equal(replies.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(replies.find(result => result.status === 'rejected').reason.message, /重新打开/);
    const saved = replies.find(result => result.status === 'fulfilled').value;
    assert.deepEqual((await service.readSettings(first.id)).values, saved.values);
    assert.equal(JSON.parse(await fs.readFile(file)).release_provider, 'External');
});

const projectOptions = { bindingVersion: PROJECT_SKILL_VERSION, projectForm: true };

test('团队项目链接依据 Git 仓库身份预填，匹配 Git worktree 且不依赖目录名', async t => {
    const { dir, first, second } = await setup(t);
    const git = async (root, ...args) => promisify(execFile)('/usr/bin/git', args, { cwd: root });
    await git(first.rootPath, 'init', '--quiet', '--template=');
    await git(first.rootPath, 'config', 'remote.origin.url', 'git@github.com:LuckyZen/WorldTourCasino.git');
    await git(first.rootPath, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false',
        'commit', '--quiet', '--allow-empty', '-m', 'fixture');
    const linked = path.join(dir, 'linked-worktree');
    await git(first.rootPath, 'worktree', 'add', '--quiet', '--detach', linked, 'HEAD');
    await git(second.rootPath, 'init', '--quiet', '--template=');
    await git(second.rootPath, 'config', 'remote.origin.url', 'https://github.com/Unrelated/WorldTourCasino.git');
    const nested = path.join(first.rootPath, 'nonproject');
    await fs.mkdir(nested);
    const link = 'https://project.feishu.cn/lots/overview';
    assert.equal(await teamProjectLink(first.rootPath), link);
    assert.equal(await teamProjectLink(linked), link);
    assert.equal(await teamProjectLink(second.rootPath), '');
    assert.equal(await teamProjectLink(nested), '');
});

test('团队项目链接随发布版本更新，保留用户覆盖且须解析新项目才能写入宿主', async t => {
    const { data, first, second, active } = await setup(t);
    const oldPreset = 'https://project.feishu.cn/first-space/overview';
    const newPreset = 'https://project.feishu.cn/second-space/overview';
    const localLink = 'https://project.feishu.cn/local-space/overview';
    const opens = preset => new FeishuDefectBinding({
        userDataPath: data, getActive: () => active.current,
        projectLinkPreset: async root => root === first.rootPath ? preset : ''
    });
    const oldApp = opens(oldPreset);
    const newApp = opens(newPreset);
    const initial = await oldApp.readSettings(first.id, projectOptions);
    assert.equal(initial.projectLink, oldPreset);
    assert.equal(initial.projectLinkOverridden, false);
    assert.equal(initial.projectLinkNeedsLookup, true);
    assert.equal(initial.configured, false);
    assert.equal(await oldApp.hasProject(first.id), false);

    const values = { ...initial.values, projectKey: 'first-key', projectSpace: 'first-space', workItemType: 'issue' };
    const firstSave = await oldApp.saveSettings(first.id, initial.revision, values, { ...projectOptions, projectLink: oldPreset });
    assert.equal(firstSave.configured, true);
    assert.equal(firstSave.projectLinkNeedsLookup, false);
    assert.equal(firstSave.projectLinkOverridden, false);
    const beforeUpdate = await oldApp.projectCandidate(await oldApp.context(first.id));
    assert.equal(beforeUpdate.data.project_key, 'first-key');
    assert.equal(Object.hasOwn(beforeUpdate.data, 'workbench_project_link'), false);

    const afterUpdate = await newApp.readSettings(first.id, projectOptions);
    assert.equal(afterUpdate.projectLink, newPreset);
    assert.equal(afterUpdate.configured, false);
    assert.equal(afterUpdate.projectLinkNeedsLookup, true);
    await assert.rejects(newApp.projectCandidate(await newApp.context(first.id)), /查询并保存更新后的团队飞书项目链接/);
    await assert.rejects(newApp.saveSettings(first.id, firstSave.revision, values, { ...projectOptions, projectLink: oldPreset }), /已变化/);
    await assert.rejects(newApp.saveSettings(first.id, afterUpdate.revision, values, { ...projectOptions, projectLink: newPreset }), /查询结果不一致/);

    const local = await newApp.saveSettings(first.id, afterUpdate.revision, {
        ...values, projectKey: 'local-key', projectSpace: 'local-space'
    }, { ...projectOptions, projectLink: localLink });
    assert.equal(local.projectLink, localLink);
    assert.equal(local.projectLinkOverridden, true);
    const reopened = await oldApp.readSettings(first.id, projectOptions);
    assert.equal(reopened.projectLink, localLink);
    assert.equal(reopened.projectLinkNeedsLookup, false);
    const matchingApp = opens(localLink);
    const matching = await matchingApp.readSettings(first.id, projectOptions);
    assert.equal(matching.teamProjectLink, matching.projectLink);
    assert.equal(matching.projectLinkOverridden, true);
    const savedAgain = await matchingApp.saveSettings(first.id, matching.revision, matching.values, { ...projectOptions, projectLink: localLink });
    assert.equal(savedAgain.projectLinkOverridden, true);
    assert.equal((await newApp.readSettings(first.id, projectOptions)).projectLink, localLink);
    const refreshed = await newApp.readSettings(first.id, projectOptions);
    const restored = await newApp.saveSettings(first.id, refreshed.revision, {
        ...values, projectKey: 'second-key', projectSpace: 'second-space'
    }, { ...projectOptions, projectLink: newPreset, useTeamProjectLink: true });
    assert.equal(restored.projectLinkOverridden, false);
    assert.equal(restored.projectLinkNeedsLookup, false);
    assert.equal((await newApp.projectCandidate(await newApp.context(first.id))).data.project_key, 'second-key');
    active.current = second;
    assert.equal((await newApp.readSettings(second.id, projectOptions)).projectLink, '');
    assert.equal(await newApp.hasProject(second.id), false);
});

test('新版项目表单只保存固定项目设置，拒绝在工作台确定本轮缺陷和分支', async t => {
    const { first, open, service } = await setup(t);
    const empty = await service.readSettings(first.id, projectOptions);
    assert.deepEqual(Object.keys(empty.values).sort(), ['host', 'projectKey', 'projectSpace', 'workItemType']);
    assert.equal(empty.configured, false);
    assert.equal(Object.hasOwn(empty, 'path'), false);
    const values = { ...empty.values, projectKey: 'some-key', projectSpace: 'project-space', workItemType: 'issue' };
    for (const taskSetting of [{ sources: [] }, { branch: 'task/defects' }]) {
        await assert.rejects(service.saveSettings(first.id, empty.revision, { ...values, ...taskSetting }, projectOptions), /不支持的字段/);
    }
    const saved = await service.saveSettings(first.id, empty.revision, values, projectOptions);
    const scoped = await service.context(first.id);
    assert.equal(saved.configured, true);
    assert.equal(Object.hasOwn(saved, 'path'), false);
    assert.deepEqual(await open().readSettings(first.id, projectOptions), saved);
    const stored = JSON.parse(await fs.readFile(scoped.projectFile));
    assert.deepEqual(stored.sources, []);
    assert.deepEqual(stored.repositories, [{ id: 'current', path: first.rootPath }]);
    assert.equal((await fs.stat(scoped.projectFile)).mode & 0o777, 0o600);
    await assert.rejects(fs.access(scoped.reference), { code: 'ENOENT' });
    assert.deepEqual(await fs.readdir(first.rootPath), []);
});

test('旧版绑定把固定设置迁入工作台，新版独立于旧文件及任务参数', async t => {
    const { dir, first, second, active, service } = await setup(t);
    const external = path.join(dir, 'outside', 'binding.json');
    const original = validBinding();
    original.repositories[0].branch = 'previous-branch';
    original.repositories[0].delivery = { publish: { argv: ['fixture-release', 'deploy'] } };
    original.identity_source = { host: 'team-identity', file: '/data/project-identities.json' };
    await fs.writeFile(external, JSON.stringify(original));
    await service.link(first.id, external);
    await Promise.all([service.ensureOwned(first.id), service.ensureOwned(first.id)]);
    const migrated = await service.readSettings(first.id, projectOptions);
    const scoped = await service.context(first.id);
    const owned = JSON.parse(await fs.readFile(scoped.projectFile));
    assert.equal(migrated.configured, true);
    assert.equal(migrated.projectLink, '');
    assert.deepEqual(owned.repositories, [{ id: 'current', path: first.rootPath, delivery: original.repositories[0].delivery }]);
    assert.deepEqual(owned.sources, []);
    assert.deepEqual(owned.notifications, original.notifications);
    assert.deepEqual(owned.identity_source, original.identity_source);
    assert.deepEqual(JSON.parse(await fs.readFile(scoped.reference)), { path: external });
    assert.deepEqual(JSON.parse(await fs.readFile(external)), original);
    await fs.writeFile(external, '{}');
    assert.deepEqual(await service.readSettings(first.id, projectOptions), migrated);
    const saved = await service.saveSettings(first.id, migrated.revision, migrated.values, { ...projectOptions, projectLink: '' });
    assert.equal(saved.configured, true);
    assert.equal(saved.values.projectKey, original.project_key);
    assert.equal((await service.status(first.id)).configured, false);
    active.current = second;
    assert.equal((await service.readSettings(second.id, projectOptions)).configured, false);
    await assert.rejects(service.saveSettings(first.id, migrated.revision, migrated.values, projectOptions), /工作树/);
});

test('旧文件失效时新版项目仍可从工作台完成首次设置', async t => {
    const { dir, first, service } = await setup(t);
    const external = path.join(dir, 'outside', 'lost.json');
    await fs.writeFile(external, JSON.stringify(validBinding()));
    await service.link(first.id, external);
    await fs.rm(external);
    const empty = await service.readSettings(first.id, projectOptions);
    assert.equal(empty.configured, false);
    const result = await service.saveSettings(first.id, empty.revision, {
        ...empty.values, projectKey: 'reconfigured', projectSpace: 'space', workItemType: 'issue'
    }, projectOptions);
    assert.equal(result.configured, true);
    assert.equal(result.values.projectKey, 'reconfigured');
});
