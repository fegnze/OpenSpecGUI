'use strict';

var assert = require('node:assert/strict');
var execFileSync = require('node:child_process').execFileSync;
var createHash = require('node:crypto').createHash;
var fs = require('node:fs/promises');
var path = require('node:path');
var test = require('node:test');
var ui = require('./ui-test-helpers');
var createUiFixture = require('./ui-fixture').createUiFixture;

test('Electron 在基础规范详情内检查并安装团队基线 OpenSpec 与全局 Skills', { timeout: 45000 }, async function () {
    var fixture = await createUiFixture();
    var launched;
    var bin = path.join(fixture.root, '.local', 'bin');
    var release = path.join(bin, 'release-install');
    try {
        var version = require('../src/core/openspec-baseline').version;
        var project = fixture.primaryProject;
        var manifestFile = path.join(project, 'package.json');
        var manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
        await fs.mkdir(bin, { recursive: true });
        await fs.writeFile(path.join(bin, 'node'), '#!/bin/sh\nprintf "v22.23.5\\n"\n', { mode: 0o700 });
        var executable = path.join(bin, 'openspec');
        await fs.writeFile(executable, '#!/bin/sh\nprintf "1.8.0\\n"\n', { mode: 0o700 });
        // 安装后的 CLI 模拟官方 init --scope global：把 Skills 写到 HOME 并为 Claude Code 建立链接。
        var installedCli = [
            '#!/bin/sh',
            'case "$1" in',
            '  --version) printf "' + version + '\\n" ;;',
            '  init)',
            '    case "$*" in "init --scope global --tools claude,codex,dsh --no-animation"*) ;; *) exit 3 ;; esac',
            '    lock=""',
            '    for name in openspec openspec-propose openspec-explore openspec-apply-change openspec-update-change openspec-sync-specs openspec-archive-change; do',
            '      mkdir -p "$HOME/.agents/skills/$name" && printf "name: %s\\n" "$name" > "$HOME/.agents/skills/$name/SKILL.md"',
            '      lock="$lock${lock:+,}\\"$name\\":{\\"ref\\":\\"v' + version + '\\"}"',
            '    done',
            '    printf "{\\"skills\\":{%s}}" "$lock" > "$HOME/.agents/.skill-lock.json"',
            '    if [ -d "$HOME/.claude" ]; then mkdir -p "$HOME/.claude/skills" && ln -sfn "$HOME/.agents/skills/openspec" "$HOME/.claude/skills/openspec"; fi',
            '    ;;',
            '  *) exit 2 ;;',
            'esac'
        ].join('\n');
        await fs.writeFile(path.join(fixture.root, 'installed-openspec'), installedCli, { mode: 0o700 });
        await fs.writeFile(path.join(bin, 'npm'), [
            '#!/bin/sh',
            'bin=${0%/npm}',
            'case "$1" in',
            '  --version) printf "10.0.0\\n" ;;',
            '  prefix) printf "%s\\n" "${bin%/bin}" ;;',
            '  install)',
            '    for package in "$@"; do :; done',
            '    [ "$package" = "@fission-ai/openspec@' + version + '" ] || exit 2',
            '    if mkdir "$bin/first-attempt" 2>/dev/null; then exit 1; fi',
            '    until [ -e "$bin/release-install" ]; do sleep 0.05; done',
            '    cp "$HOME/installed-openspec" "$bin/openspec"',
            '    ;;',
            '  *) exit 2 ;;',
            'esac'
        ].join('\n'), { mode: 0o700 });

        launched = await ui.launchWorkbench(fixture, { path: [bin, '/usr/bin', '/bin'].join(path.delimiter) });
        var page = launched.page;
        await ui.addFixtureProjects(page, fixture);
        await page.locator('.sidebar [data-route="binding"]').click();
        var capability = page.locator('.cap-page');
        await capability.getByRole('tab', { name: '基础规范', exact: true }).click();
        await capability.getByRole('button', { name: '使用 OpenSpec 进行规范驱动开发', exact: true }).click();
        var dependencies = capability.getByRole('region', { name: 'OpenSpec 依赖', exact: true });
        var check = dependencies.getByRole('button', { name: '一键检查', exact: true });
        var install = dependencies.locator('.cap-opsx-install');
        await dependencies.getByText('团队基线 ' + version, { exact: true }).waitFor();
        await dependencies.getByText(/OpenSpec CLI 1\.8\.0 版本不匹配/).waitFor();
        assert.match(await dependencies.textContent(), /全局 Skills 未安装/);
        assert.doesNotMatch(await dependencies.textContent(), /项目内 CLI|需迁移/);
        assert.equal(await install.textContent(), '一键升级');
        var copyPrompt = dependencies.getByRole('button', { name: '复制 Agent 提示词', exact: true });
        assert.equal(await copyPrompt.isVisible(), true);
        assert.equal(await install.isEnabled(), true);

        await page.setViewportSize({ width: 820, height: 640 });
        var dependencyBox = await dependencies.boundingBox();
        var bindingsBox = await capability.locator('.cap-binding').boundingBox();
        assert.ok(dependencyBox.y + dependencyBox.height <= bindingsBox.y);
        await ui.assertNoPageOverflow(page, '窄窗口 OpenSpec 依赖详情');
        await check.focus();
        await page.keyboard.press('Tab');
        assert.equal(await install.evaluate(node => node === document.activeElement), true);

        await fs.writeFile(executable, '#!/bin/sh\nprintf "1.6.0\\n"\n');
        await check.click();
        await dependencies.getByText(/OpenSpec CLI 1\.6\.0 版本不匹配/).waitFor();
        await install.click();
        await dependencies.getByText('安装失败', { exact: true }).waitFor();
        assert.equal(await install.isEnabled(), true);
        await install.click();
        await dependencies.getByText('正在安装', { exact: true }).waitFor();
        assert.equal(await check.isEnabled(), false);
        assert.equal(await install.isEnabled(), false);
        await fs.writeFile(release, '');
        await dependencies.getByText('依赖已就绪', { exact: true }).waitFor();
        assert.match(await dependencies.textContent(), new RegExp('OpenSpec CLI ' + version.replace(/\./g, '\\.') + ' 可用'));
        assert.match(await dependencies.textContent(), new RegExp('全局 Skills ' + version.replace(/\./g, '\\.') + ' 可用'));
        assert.equal(await check.isEnabled(), true);
        assert.equal(await install.isEnabled(), false);
        await fs.stat(path.join(fixture.root, '.agents', 'skills', 'openspec', 'SKILL.md'));

        // 项目仍锁定旧版时提供一键迁移：先列出仓库改动，确认后移除项目依赖并改用全局接入。
        manifest.devDependencies = { '@fission-ai/openspec': '1.8.0' };
        await fs.writeFile(manifestFile, JSON.stringify(manifest));
        await capability.getByRole('button', { name: '刷新状态', exact: true }).click();
        await dependencies.getByText('项目自带接入 1.8.0 · 需迁移', { exact: true }).waitFor();
        var migrate = dependencies.getByRole('button', { name: '一键迁移', exact: true });
        await migrate.waitFor();
        assert.equal(await migrate.getAttribute('class'), await install.getAttribute('class'));
        assert.equal(await migrate.isEnabled(), true);
        await migrate.click();
        await dependencies.getByText(/从 package\.json 移除 @fission-ai\/openspec/).waitFor();
        await dependencies.getByRole('button', { name: '取消', exact: true }).click();
        assert.equal(await migrate.isVisible(), true);
        await migrate.click();
        await dependencies.getByRole('button', { name: '确认迁移', exact: true }).click();
        await dependencies.getByText('依赖已就绪', { exact: true }).waitFor();
        assert.match(await dependencies.textContent(), /已迁移到工作台接入/);
        assert.equal(await copyPrompt.isVisible(), true, '迁移后仍可复制提示词处理项目特有残留');
        await copyPrompt.click();
        await dependencies.getByText(/已复制。粘贴到/).waitFor();
        assert.equal(JSON.parse(await fs.readFile(manifestFile, 'utf8')).devDependencies['@fission-ai/openspec'], undefined);
        assert.equal(await install.isEnabled(), false);
        assert.equal(await install.textContent(), '一键安装');

        await page.setViewportSize({ width: 1280, height: 800 });
        await page.locator('#project-picker-button').click();
        await page.getByRole('option', { name: /empty-specs/ }).click();
        await page.locator('#openspec-nav [data-route="overview"][aria-current="page"]').waitFor();
        await page.locator('.sidebar [data-route="binding"]').click();
        await capability.getByRole('tab', { name: '基础规范', exact: true }).click();
        await capability.getByRole('button', { name: '使用 OpenSpec 进行规范驱动开发', exact: true }).click();
        await dependencies.getByText('依赖已就绪', { exact: true }).waitFor();
        assert.doesNotMatch(await dependencies.textContent(), /需迁移/);
        assert.equal(await check.isEnabled(), true);
        assert.equal(await install.isEnabled(), false);
        await ui.assertBackgroundState(launched.electronApp);
    } finally {
        if (launched) {
            await fs.writeFile(release, '');
            await launched.electronApp.close();
        }
        await fixture.cleanup();
    }
});

test('Electron 在详情页配置未接入能力，并共用工作树的飞书缺陷设置', { timeout: 60000 }, async function () {
    var fixture = await createUiFixture();
    var launched;
    try {
        execFileSync('/usr/bin/git', ['init', '-q', fixture.primaryProject]);
        execFileSync('/usr/bin/git', ['-C', fixture.primaryProject, 'remote', 'add', 'origin', 'git@github.com:LuckyZen/WorldTourCasino.git']);
        var worktree = await fs.realpath(fixture.primaryProject);
        var worktreeKey = createHash('sha256').update(worktree).digest('hex');
        var priorSkillRoot = path.join(fixture.root, 'user-data', 'agent-installations', worktreeKey, 'codex', 'git-commit');
        var priorRevision = 'a'.repeat(64);
        var priorDirectory = path.join(priorSkillRoot, priorRevision);
        var configRevision = createHash('sha256').update('{}').digest('hex');
        var priorRecord = JSON.stringify({
            id: 'git-commit', kind: 'skill', name: 'WTC 提交与推送', version: '1.0.0',
            root: worktree, host: 'codex', revision: priorRevision, directory: priorDirectory, configRevision, files: []
        });
        await fs.mkdir(priorDirectory, { recursive: true });
        await fs.writeFile(path.join(priorDirectory, 'snapshot.json'), JSON.stringify({ revision: priorRevision, configRevision, config: {} }));
        await fs.writeFile(path.join(priorSkillRoot, 'active.json'), priorRecord);
        var oldRoot = path.join(fixture.root, 'user-data/capabilities');
        var releasedSkillDigest = 'ceb42cbe50eb8f9b4a6154b489a4c1a4cdb606791756ddc299d42a0d0970d5ba';
        var legacy = { schema: 1, revision: 7, items: [
            { id: 'personal-rule', kind: 'rule', versions: [] },
            { id: 'feishu-defect-agent', kind: 'skill', name: '飞书缺陷 Agent', versions: [{
                version: '1.2.0', builtin: true, source: 'skills/feishu-defect-agent/SKILL.md', digest: releasedSkillDigest
            }] }
        ], bindings: [{ root: null, host: 'codex', id: 'cv-test1', version: '1.0.0' }] };
        await fs.mkdir(oldRoot, { recursive: true });
        await fs.writeFile(path.join(oldRoot, 'registry.json'), JSON.stringify(legacy));
        var cliDirectory = path.join(fixture.root, '.local', 'bin');
        var resolvedProjectKey = '0123456789abcdef01234567';
        var resolvedWorkItemType = 'custom-defect';
        var standardProjectKey = 'abcdef0123456789abcdef01';
        await fs.mkdir(cliDirectory, { recursive: true });
        await fs.symlink(process.execPath, path.join(cliDirectory, 'node'));
        await fs.writeFile(path.join(cliDirectory, 'npm'), [
            '#!/usr/bin/env node',
            'const fs = require("node:fs");',
            'const path = require("node:path");',
            'const args = process.argv.slice(2);',
            'const prefix = path.dirname(__dirname);',
            'if (args[0] === "prefix" && args.includes("--global")) { console.log(prefix); process.exit(0); }',
            'if (args[0] === "--version") { console.log("10.0.0"); process.exit(0); }',
            'if (args[0] !== "install" || !args.includes("--global") || args.at(-1) !== "@larksuite/cli") process.exit(2);',
            'const attempts = path.join(__dirname, "install-attempts");',
            'const firstAttempt = !fs.existsSync(attempts);',
            'fs.appendFileSync(attempts, "attempt\\n");',
            'if (firstAttempt) process.exit(1);',
            'fs.writeFileSync(path.join(__dirname, "lark-cli"), "#!/bin/sh\\nprintf \'lark-cli 1.0.0\\\\n\'\\n", { mode: 0o700 });'
        ].join('\n'), { mode: 0o700 });
        var fixtureProjects = [
            { name: '夹具缺陷空间', simple_name: 'fixture-space', project_key: resolvedProjectKey },
            { name: '标准缺陷空间', simple_name: 'standard-space', project_key: standardProjectKey },
            { name: '团队缺陷空间', simple_name: 'lots', project_key: '0123abcd0123abcd0123abcd' }
        ];
        var projectTypes = {};
        projectTypes[resolvedProjectKey] = [
            { type_key: resolvedWorkItemType, api_name: 'custom_bug', name: '缺陷', is_disable: 2 },
            { type_key: 'story', api_name: 'story', name: '需求', is_disable: 2 }
        ];
        projectTypes[standardProjectKey] = [{ type_key: 'issue', api_name: 'issue', name: '缺陷', is_disable: 2 }];
        projectTypes[fixtureProjects[2].project_key] = projectTypes[standardProjectKey];
        await fs.writeFile(path.join(cliDirectory, 'meegle'), [
            '#!/usr/bin/env node',
            'const args = process.argv.slice(2);',
            'const flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;',
            'const host = "project.feishu.cn";',
            'if (flag("--profile") !== "feishu-defect-agent") process.exit(2);',
            'if (args[0] === "config" && args[1] === "get") console.log(host);',
            'else if (args[0] === "auth" && args[1] === "status") {',
            '    const authenticated = require("node:fs").existsSync(require("node:path").join(__dirname, "signed-in"));',
            '    console.log(JSON.stringify({ authenticated, host }));',
            '} else if (args[0] === "user" && args[1] === "me" && process.env.MEEGLE_HOST === host) {',
            '    console.log(JSON.stringify({ user_key: "fixture-user" }));',
            '}',
            'else if (args[0] === "project" && args[1] === "search" && process.env.MEEGLE_HOST === host) {',
            '    const projects = ' + JSON.stringify(fixtureProjects) + ';',
            '    console.log(JSON.stringify({ pagination: { has_more: false }, projects: projects.filter(project => project.simple_name === flag("--project-key")) }));',
            '} else if (args[0] === "workitem" && args[1] === "meta-types" && process.env.MEEGLE_HOST === host) {',
            '    const projectTypes = ' + JSON.stringify(projectTypes) + ';',
            '    const list = projectTypes[flag("--project-key")];',
            '    if (!Array.isArray(list)) process.exit(2);',
            '    console.log(JSON.stringify({ list }));',
            '} else process.exit(2);'
        ].join('\n'), { mode: 0o700 });
        launched = await ui.launchWorkbench(fixture, {});
        await launched.electronApp.evaluate(function (electron, directory) {
            // 只使用夹具 CLI，即使运行测试的电脑已有系统级安装。
            var files = process.getBuiltinModule('node:fs/promises');
            var path = process.getBuiltinModule('node:path');
            var stat = files.stat;
            var isolatedTools = new Set(['npm', 'meegle', 'lark-cli']);
            files.stat = function (file, ...options) {
                if (typeof file === 'string' && isolatedTools.has(path.basename(file)) && path.dirname(file) !== directory) {
                    return Promise.reject(Object.assign(new Error('Fixture executable does not exist'), { code: 'ENOENT' }));
                }
                return stat(file, ...options);
            };
            delete process.env.FEISHU_APP_ID;
            delete process.env.FEISHU_APP_SECRET;
            var requireApp = process.getBuiltinModule('node:module').createRequire(path.join(electron.app.getAppPath(), 'package.json'));
            var DocumentConnections = requireApp('./src/main/document-connections').DocumentConnections;
            DocumentConnections.prototype.checkStorage = function () {
                this.storage = {
                    encryptString: value => Buffer.from(Buffer.from(value).toString('base64')),
                    decryptString: value => Buffer.from(value.toString(), 'base64').toString()
                };
            };
            var DefectNotifications = requireApp('./src/main/defect-notifications').DefectNotifications;
            DefectNotifications.prototype.appToken = async function () { return 'fixture-notification-token'; };
        }, cliDirectory);
        var page = launched.page;
        await ui.addFixtureProjects(page, fixture);
        await page.locator('.sidebar [data-route="binding"]').click();
        var area = page.locator('.cap-page');
        var panel = area.locator('.cap-panel');
        var categoryTabs = area.getByRole('tablist', { name: '能力类别' });
        var categoryTab = function (name) { return categoryTabs.getByRole('tab', { name: name, exact: true }); };
        var entry = area.locator('[data-capability-id="cv-test1"]');
        var userData = await fs.realpath(path.join(fixture.root, 'user-data'));
        var bindingDirectory = function (host) {
            return path.join(userData, 'capability-projects', worktreeKey, host, 'feishu-defect-bindings', worktreeKey);
        };
        var byLabel = function (label) { return panel.getByLabel(label, { exact: true }); };
        var hostRow = function (host) { return panel.locator('.cap-host-row[data-host="' + host + '"]'); };
        async function selectCategory(name) {
            if (await panel.isVisible()) { await panel.getByRole('button', { name: '返回能力列表' }).click(); }
            await categoryTab(name).click();
        }

        assert.deepEqual(await categoryTabs.getByRole('tab').allTextContents(), ['Skills', 'MCP', 'Tools', '基础规范']);
        assert.equal(await categoryTabs.getByRole('tab', { selected: true }).textContent(), 'Skills');
        var table = area.getByRole('table', { name: '项目能力清单' });
        await table.locator('[data-capability-id="feishu-defect-agent"]').waitFor();
        assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['名称', '目标宿主', '来源', '选项']);
        assert.equal(await area.getByLabel('宿主', { exact: true }).count(), 0);
        assert.deepEqual(await table.locator('tbody tr').evaluateAll(function (rows) {
            return rows.map(function (row) { return row.dataset.capabilityId; }).sort();
        }), ['feishu-defect-agent']);
        assert.match(await area.locator('.cap-counts').textContent(), /共 1 项/);
        var installationEntries = await page.evaluate(async function () {
            var projects = await window.openSpecGUI.projects.list();
            return (await window.openSpecGUI.agentInstall.inspect({ projectId: projects.activeProjectId, host: 'codex' })).entries;
        });
        assert.ok(!installationEntries.some(function (item) { return item.id === 'git-commit'; }));
        assert.equal(await fs.readFile(path.join(priorSkillRoot, 'active.json'), 'utf8'), priorRecord);
        await categoryTab('Skills').press('ArrowLeft');
        assert.equal(await categoryTab('基础规范').getAttribute('aria-selected'), 'true');
        assert.equal(await categoryTab('基础规范').evaluate(function (node) { return node === document.activeElement; }), true);
        var ruleTab = area.getByRole('tabpanel', { name: '基础规范' });
        var opsxRule = ruleTab.locator('[data-capability-id="openspec-driven-development"]');
        await opsxRule.getByRole('button', { name: '使用 OpenSpec 进行规范驱动开发', exact: true }).click();
        var guide = panel.locator('details').filter({ has: page.getByText('团队 OPSX 使用手册', { exact: true }) });
        await guide.waitFor();
        assert.equal(await guide.getAttribute('open'), null);
        await guide.getByText('团队 OPSX 使用手册', { exact: true }).click();
        await guide.getByText(/哪些任务必须走 OPSX/).waitFor();
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        assert.equal(await ruleTab.locator('[data-capability-id="task-scope"], [data-capability-id="verify-changes"]').count(), 0);
        assert.equal(await table.locator('[data-capability-id="personal-rule"]').count(), 0);
        assert.equal(await area.locator('.cap-recovery').getAttribute('open'), null);
        await area.getByText('旧版记录', { exact: true }).click();
        var backup = await area.getByLabel('原始备份路径').inputValue();
        assert.deepEqual(JSON.parse(await fs.readFile(backup, 'utf8')), legacy);
        await area.getByText('旧版记录', { exact: true }).click();
        await table.locator('.cap-item-link').first().focus();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await panel.getByRole('button', { name: '返回能力列表' }).waitFor();
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await table.locator('.cap-item-link').nth(1).evaluate(function (node) { return node === document.activeElement; }), true);
        var search = area.getByLabel('筛选能力', { exact: true });
        await search.fill('cv-test1');
        assert.equal(await table.locator('tbody tr').count(), 0);
        await selectCategory('MCP');
        assert.equal(await table.locator('tbody tr').count(), 1);
        var cvRow = entry.getByRole('button', { name: 'CV 测试一服 MCP', exact: true });
        await cvRow.click();
        assert.equal(await table.isVisible(), false);
        assert.equal(await categoryTabs.isVisible(), false);
        await panel.getByRole('heading', { name: '连接设置', exact: true }).waitFor();
        assert.equal(await panel.getByRole('button', { name: '项目绑定', exact: true }).count(), 0);
        assert.equal(await byLabel('采用版本').count(), 0);
        await byLabel('访问令牌').waitFor();
        assert.equal(await byLabel('访问令牌').getAttribute('type'), 'password');
        await panel.getByRole('heading', { name: 'CV 测试一服 MCP', exact: true }).waitFor();
        await panel.getByRole('button', { name: '保存令牌', exact: true }).waitFor();
        assert.doesNotMatch(await panel.textContent(), /Claude Code 命令模板|复制命令模板|claude mcp add/);
        assert.equal(await hostRow('codex').getByRole('button', { name: '接入 Codex', exact: true }).isEnabled(), false);
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        assert.equal(await search.inputValue(), 'cv-test1');
        assert.equal(await categoryTab('MCP').getAttribute('aria-selected'), 'true');
        assert.equal(await cvRow.evaluate(node => node === document.activeElement), true);
        await search.fill('');
        await selectCategory('Tools');
        await area.locator('[data-capability-id="feishu"] .cap-item-link').click();
        await byLabel('验证用飞书文档').waitFor();
        assert.match(await panel.textContent(), /127\.0\.0\.1:47921\/oauth\/callback/);
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        await area.locator('[data-capability-id="google-drive"] .cap-item-link').click();
        await byLabel('OAuth Client Secret').waitFor();
        assert.equal(await byLabel('验证用飞书文档').count(), 0);
        await selectCategory('Skills');
        var skill = area.locator('[data-capability-id="feishu-defect-agent"]');
        await skill.locator('.cap-item-link').click();
        await panel.getByRole('heading', { name: '接入状态', exact: true }).waitFor();
        assert.equal(await panel.evaluate(function (node) {
            var settings = node.querySelector('.cap-settings-mount');
            return Boolean(settings.compareDocumentPosition(node.querySelector('.cap-binding')) & Node.DOCUMENT_POSITION_FOLLOWING);
        }), true);
        assert.equal(await hostRow('codex').getByRole('button', { name: '接入 Codex', exact: true }).isEnabled(), false);
        await panel.getByText('来源与依赖', { exact: true }).click();
        assert.equal(await byLabel('本机入口路径').count(), 0);
        assert.equal(await panel.getByRole('button', { name: '复制入口路径', exact: true }).count(), 0);
        assert.doesNotMatch(await panel.textContent(), /SKILL\.md|--binding/);
        assert.equal(await panel.getByRole('button', { name: '项目设置', exact: true }).count(), 0);
        await panel.getByRole('heading', { name: '项目配置', exact: true }).waitFor();
        await panel.getByRole('heading', { name: '账号与授权', exact: true }).waitFor();
        var settingsPath = path.join(bindingDirectory('shared'), 'project.json');
        var exampleSettings = require('../src/capabilities/skills/feishu-defect-agent/assets/binding.example.json');
        var linkInput = byLabel('飞书项目链接');
        assert.equal(await panel.getByRole('button', { name: '项目配置', exact: true }).count(), 0);
        assert.equal(await panel.getByRole('button', { name: '账号与授权', exact: true }).count(), 0);
        assert.equal(await panel.getByText('高级设置', { exact: true }).count(), 0);
        assert.equal(await panel.getByText('字段映射', { exact: true }).count(), 0);
        assert.equal(await panel.getByText('消息应用与身份映射', { exact: true }).count(), 0);
        assert.equal(await panel.getByText('默认缺陷来源', { exact: true }).count(), 0);
        for (var label of ['飞书项目键', '工作项类型键', '项目服务域名', 'Meegle 凭证档案', '来源 ID', '缺陷链接模板',
            '仓库标识', '检出目录', 'Git 远端', '交接文档目录', '默认发布平台', '消息应用 App ID', 'App Secret 环境变量名',
            '身份映射 SSH 主机', '缺陷来源链接', '候选分支', '本机配置路径']) {
            assert.equal(await byLabel(label).count(), 0, label);
        }
        var lookup = panel.getByRole('button', { name: '查询项目', exact: true });
        var projectLink = 'https://project.feishu.cn/fixture-space/overview';
        var teamProjectLink = 'https://project.feishu.cn/lots/overview';
        var teamAppId = require('../src/main/feishu-defect-team-defaults').teamDefaults.appId;
        var teamCallback = require('../src/main/feishu-defect-team-defaults').teamDefaults.callbackUrl;
        assert.equal(await linkInput.inputValue(), teamProjectLink);
        assert.equal(await panel.locator('.df-preset-field').filter({ has: page.getByLabel('飞书项目链接', { exact: true }) })
            .getByText('团队预设', { exact: true }).isVisible(), true);
        await linkInput.fill(projectLink);
        await lookup.click();
        var project = panel.getByRole('region', { name: '项目配置', exact: true });
        await project.getByText(/请先.*登录 Meegle 项目账号/).waitFor();
        var appId = byLabel('App ID');
        var appSecret = byLabel('App Secret');
        var callback = byLabel('OAuth 回调地址');
        await appId.waitFor();
        assert.equal(await appSecret.getAttribute('type'), 'password');
        await panel.locator('.df-preset-field').filter({ has: page.getByLabel('App ID', { exact: true }) })
            .getByText('团队预设', { exact: true }).waitFor();
        assert.equal(await appId.inputValue(), teamAppId);
        await appId.fill('cli_fixture');
        await appSecret.fill('fixture-typed-secret');
        assert.equal(await callback.inputValue(), teamCallback);
        await project.getByRole('button', { name: '检查项目账号', exact: true }).click();
        await project.getByRole('button', { name: '授权Meegle 项目账号', exact: true }).waitFor();
        assert.equal(await appId.inputValue(), 'cli_fixture');
        assert.equal(await appSecret.inputValue(), 'fixture-typed-secret');
        assert.equal(await linkInput.inputValue(), projectLink);
        await fs.writeFile(path.join(cliDirectory, 'signed-in'), '');
        var missingProjectLink = 'https://project.feishu.cn/missing-space/overview';
        await linkInput.fill(missingProjectLink);
        await lookup.click();
        await panel.locator('.df-feedback[data-status-tone="danger"]').waitFor();
        assert.equal(await linkInput.inputValue(), missingProjectLink);
        await linkInput.fill(projectLink);
        await lookup.click();
        await panel.getByText(/已找到.*夹具缺陷空间/).waitFor();
        assert.equal(await linkInput.inputValue(), projectLink);
        await assert.rejects(fs.access(settingsPath), { code: 'ENOENT' });
        var saveSettings = panel.getByRole('button', { name: '保存项目配置' });
        await saveSettings.click();
        await panel.getByText('项目配置已保存到本机').waitFor();
        var savedSettings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
        assert.equal(savedSettings.host, 'project.feishu.cn');
        assert.equal(savedSettings.project_key, resolvedProjectKey);
        assert.equal(savedSettings.project_space, 'fixture-space');
        assert.deepEqual(savedSettings.workbench_project_link, { url: projectLink, overridden: true });
        assert.equal(savedSettings.work_item_type, resolvedWorkItemType);
        assert.equal(savedSettings.cli.profile, 'feishu-defect-agent');
        assert.deepEqual(savedSettings.sources, []);
        assert.equal(savedSettings.repositories.length, 1);
        assert.equal(savedSettings.repositories[0].path, worktree);
        assert.equal(Object.hasOwn(savedSettings.repositories[0], 'branch'), false);
        assert.equal(savedSettings.handoff.directory, exampleSettings.handoff.directory);
        assert.equal(savedSettings.release_provider, exampleSettings.release_provider);
        assert.equal(savedSettings.notifications.provider, 'feishu-app');
        assert.deepEqual(savedSettings.fields, exampleSettings.fields);
        assert.equal(savedSettings.owners_semantics, 'current_state_operator');
        assert.equal(Object.hasOwn(savedSettings, 'issue_url_template'), false);
        assert.equal(await linkInput.inputValue(), projectLink);
        await linkInput.fill('https://project.feishu.cn/standard-space/overview');
        await lookup.click();
        await panel.getByText(/已找到.*标准缺陷空间/).waitFor();
        await saveSettings.click();
        await panel.getByText('项目配置已保存到本机').waitFor();
        var standardSettings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
        assert.equal(standardSettings.project_key, standardProjectKey);
        assert.equal(standardSettings.project_space, 'standard-space');
        assert.deepEqual(standardSettings.sources, []);
        assert.equal(standardSettings.issue_url_template, 'https://project.feishu.cn/standard-space/issue/detail/{issue_id}');
        var installFeishu = panel.getByRole('button', { name: '安装飞书 CLI', exact: true });
        var accounts = panel.getByRole('region', { name: '账号与授权' });
        var meegle = project.locator('.df-auth-heading').filter({ hasText: 'Meegle 项目账号' });
        var feishu = accounts.locator('.df-auth-heading').filter({ hasText: '飞书个人身份' });
        await meegle.locator('.wb-status[data-status-tone="success"]').getByText('已核验', { exact: true }).waitFor();
        await feishu.locator('.wb-status[data-status-tone="pending"]').getByText('缺少工具', { exact: true }).waitFor();
        assert.equal(await panel.getByRole('button', { name: '复制命令', exact: true }).count(), 0);
        await installFeishu.click();
        await panel.locator('.df-feedback[data-status-tone="danger"]').filter({ hasText: '安装' }).waitFor();
        assert.equal(await fs.readFile(path.join(cliDirectory, 'install-attempts'), 'utf8'), 'attempt\n');
        await installFeishu.click();
        await feishu.locator('.wb-status[data-status-tone="pending"]').getByText('待配置', { exact: true }).waitFor();
        assert.equal(await installFeishu.count(), 0);
        assert.equal(await fs.readFile(path.join(cliDirectory, 'install-attempts'), 'utf8'), 'attempt\nattempt\n');

        // 模拟飞书授权结果，通过真实能力绑定和 IPC 验证一键入口、轮询与重试。
        await launched.electronApp.evaluate(function (electron) {
            var path = process.getBuiltinModule('node:path');
            var requireApp = process.getBuiltinModule('node:module').createRequire(path.join(electron.app.getAppPath(), 'package.json'));
            var DefectAuth = requireApp('./src/main/defect-auth').DefectAuth;
            var check = DefectAuth.prototype.check;
            var authorize = DefectAuth.prototype.authorize;
            var attempts = 0;
            var canceled = false;
            var pending = { state: 'pending', message: '已打开飞书授权页面。', canCancel: true };
            var ready = { state: 'configure', message: '可使用已保存的飞书应用授权。', action: 'authorize' };
            DefectAuth.prototype.check = async function (projectId, version) {
                var report = await check.call(this, projectId, version);
                var states = [
                    ready,
                    { state: 'error', message: '授权未完成，可以重试。', action: 'authorize' },
                    canceled ? ready : pending,
                    { state: 'verified', message: '飞书个人身份已核验。' }
                ];
                return { ...report, feishu: states[attempts] };
            };
            DefectAuth.prototype.authorize = async function (projectId, provider, version) {
                if (provider !== 'feishu') { return authorize.call(this, projectId, provider, version); }
                attempts++;
                var report = await check.call(this, projectId, version);
                return { ...report, feishu: pending };
            };
            DefectAuth.prototype.cancelFeishuAuthorization = async function (projectId, version) {
                canceled = true;
                var report = await check.call(this, projectId, version);
                return { ...report, feishu: { state: 'login', message: '已取消飞书授权，可以重新发起。', action: 'authorize' } };
            };
        });
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        await skill.locator('.cap-item-link').click();
        var authorizeFeishu = panel.getByRole('button', { name: '授权飞书个人身份', exact: true });
        var waitingForFeishu = feishu.locator('.wb-status[data-status-tone="pending"]').getByText('等待授权', { exact: true });
        await authorizeFeishu.waitFor();
        assert.equal(await panel.getByRole('button', { name: '复制命令', exact: true }).count(), 0);
        assert.doesNotMatch(await panel.textContent(), /lark-cli config init|lark-cli --profile/);
        await authorizeFeishu.click();
        await waitingForFeishu.waitFor();
        await panel.getByText('授权未完成，可以重试。', { exact: true }).waitFor();
        await feishu.locator('.wb-status[data-status-tone="danger"]').getByText('检查失败', { exact: true }).waitFor();
        await authorizeFeishu.click();
        await waitingForFeishu.waitFor();
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        await skill.locator('.cap-item-link').click();
        await panel.getByRole('button', { name: '取消本次授权', exact: true }).click();
        await panel.getByText('已取消飞书授权，可以重新发起。', { exact: true }).waitFor();
        await authorizeFeishu.click();
        await waitingForFeishu.waitFor();
        await feishu.locator('.wb-status[data-status-tone="success"]').getByText('已核验', { exact: true }).waitFor();
        assert.equal(await authorizeFeishu.count(), 0);
        await appId.fill('cli_fixture');
        await appSecret.fill('fixture-shared-secret');
        await panel.getByRole('button', { name: '保存飞书应用', exact: true }).click();
        await panel.getByText('飞书应用已保存。', { exact: true }).waitFor();
        var sharedCallback = 'https://example.com/fixture/oauth/feishu/callback';
        await callback.fill(sharedCallback);
        await panel.getByRole('button', { name: '保存回调地址', exact: true }).click();
        await panel.getByText('OAuth 回调地址已保存。', { exact: true }).waitFor();

        // 保留旧宿主的配置引用以继续原有任务。
        var legacyBindingPath = path.join(fixture.root, 'legacy-defect-binding.json');
        var legacyBinding = JSON.stringify({ ...savedSettings,
            sources: [{ kind: 'view', id: 'fixture-view' }],
            repositories: [{ ...savedSettings.repositories[0], branch: 'release/fixture-candidate' }],
            handoff: { directory: 'fixtures/handovers' }
        });
        await fs.writeFile(legacyBindingPath, legacyBinding, { mode: 0o600 });
        await fs.mkdir(bindingDirectory('dsh'), { recursive: true, mode: 0o700 });
        var legacyReference = path.join(bindingDirectory('dsh'), 'reference.json');
        await fs.writeFile(legacyReference, JSON.stringify({ path: legacyBindingPath }), { mode: 0o600 });
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        await skill.locator('.cap-item-link').click();
        await linkInput.waitFor();
        await panel.locator('input[placeholder="已保存，留空沿用"]').waitFor();
        assert.doesNotMatch(await panel.textContent(), /--binding/);
        assert.equal(await linkInput.inputValue(), 'https://project.feishu.cn/standard-space/overview');
        assert.equal(await appId.inputValue(), 'cli_fixture');
        assert.equal(await appSecret.inputValue(), '');
        assert.equal(await appSecret.getAttribute('placeholder'), '已保存，留空沿用');
        assert.equal(await callback.inputValue(), sharedCallback);
        var callbackPreset = panel.locator('.df-preset-field').filter({ has: page.getByLabel('OAuth 回调地址', { exact: true }) });
        await callbackPreset.getByText('本机覆盖', { exact: true }).waitFor();
        await callbackPreset.getByRole('button', { name: '恢复 OAuth 回调地址的团队预设', exact: true }).click();
        assert.equal(await callback.inputValue(), teamCallback);
        assert.equal(await callbackPreset.getByText('待保存', { exact: true }).isVisible(), true);
        await panel.getByRole('button', { name: '保存回调地址', exact: true }).click();
        await callbackPreset.getByText('团队预设', { exact: true }).waitFor();
        var appPreset = panel.locator('.df-preset-field').filter({ has: page.getByLabel('App ID', { exact: true }) });
        await appPreset.getByText('本机覆盖', { exact: true }).waitFor();
        await appPreset.getByRole('button', { name: '恢复飞书 App ID 的团队预设', exact: true }).click();
        assert.equal(await appId.inputValue(), teamAppId);
        assert.equal(await appSecret.getAttribute('required'), '');
        await appSecret.fill('fixture-team-app-secret');
        await panel.getByRole('button', { name: '保存飞书应用', exact: true }).click();
        await appPreset.getByText('团队预设', { exact: true }).waitFor();
        await linkInput.fill(projectLink);
        await saveSettings.click();
        await panel.getByText('项目配置已保存到本机').waitFor();
        assert.equal(JSON.parse(await fs.readFile(settingsPath, 'utf8')).project_key, resolvedProjectKey);
        assert.equal(await fs.readFile(legacyBindingPath, 'utf8'), legacyBinding);
        assert.equal(JSON.parse(await fs.readFile(legacyReference, 'utf8')).path, legacyBindingPath);
        await assert.rejects(fs.access(path.join(bindingDirectory('dsh'), 'project.json')), { code: 'ENOENT' });
        var projectPreset = panel.locator('.df-preset-field').filter({ has: page.getByLabel('飞书项目链接', { exact: true }) });
        await projectPreset.getByRole('button', { name: '恢复飞书项目链接的团队预设', exact: true }).click();
        assert.equal(await linkInput.inputValue(), teamProjectLink);
        await saveSettings.click();
        await projectPreset.getByText('团队预设', { exact: true }).waitFor();
        var restoredProject = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
        assert.equal(restoredProject.project_key, fixtureProjects[2].project_key);
        assert.deepEqual(restoredProject.workbench_project_link, { url: teamProjectLink, overridden: false });
        await page.locator('#project-picker-button').click();
        await page.getByRole('option', { name: /empty-specs/ }).click();
        await page.locator('#openspec-nav [data-route="overview"][aria-current="page"]').waitFor();
        await page.locator('.sidebar [data-route="binding"]').click();
        await area.locator('[data-capability-id="feishu-defect-agent"] .cap-item-link').click();
        await linkInput.waitFor();
        assert.equal(await linkInput.inputValue(), '');
    } finally {
        if (launched) { await launched.electronApp.close(); }
        await fixture.cleanup();
    }
});

test('飞书缺陷旧宿主配置不同时可分别选择项目和消息设置', { timeout: 30000 }, async function (t) {
    var fixture = await createUiFixture();
    t.after(fixture.cleanup);
    var launched = await ui.launchWorkbench(fixture);
    t.after(function () { return launched.electronApp.close(); });
    var page = launched.page;
    await ui.addFixtureProjects(page, fixture);
    await launched.electronApp.evaluate(function (electron) {
        var channel = 'capabilities:defect-config';
        var projects = ['codex', 'claude'];
        var notifications = ['codex', 'dsh'];
        var projectSettings = { configured: false, migrationHosts: projects };
        var notificationSettings = { migrationHosts: notifications };
        electron.ipcMain.removeHandler(channel);
        electron.ipcMain.handle(channel, function (_event, request) {
            switch (request.action) {
                case 'read-settings': return projectSettings;
                case 'read-notification-settings': return notificationSettings;
                case 'check-auth': return { feishu: { state: 'configure', action: 'authorize' } };
                case 'adopt-project-settings':
                    if (!projects.includes(request.sourceHost)) { throw new Error('Unexpected project source'); }
                    projectSettings = { configured: true, values: { host: 'project.feishu.cn', projectSpace: request.sourceHost } };
                    return projectSettings;
                case 'adopt-notification-settings':
                    if (!notifications.includes(request.sourceHost)) { throw new Error('Unexpected notification source'); }
                    notificationSettings = { appId: 'cli_' + request.sourceHost, hasSecret: true, callbackUrl: 'https://example.com/' };
                    return notificationSettings;
                default: throw new Error('Unexpected defect configuration action: ' + request.action);
            }
        });
    });
    await page.locator('.sidebar [data-route="binding"]').click();
    await page.locator('[data-capability-id="feishu-defect-agent"] .cap-item-link').click();
    var panel = page.locator('.cap-panel');
    var projectChoice = panel.getByRole('group', { name: '选择已有项目配置' });
    var notificationChoice = panel.getByRole('group', { name: '选择已有消息设置' });
    await projectChoice.waitFor();
    await notificationChoice.waitFor();
    var link = panel.getByRole('textbox', { name: '飞书项目链接', exact: true });
    var appId = panel.getByRole('textbox', { name: 'App ID', exact: true });
    var authorize = panel.getByRole('button', { name: '授权飞书个人身份', exact: true });
    assert.equal(await link.isVisible(), false);
    assert.equal(await appId.isVisible(), false);
    assert.equal(await authorize.isVisible(), false);
    assert.equal(await panel.getByRole('button', { name: '检查账号与权限', exact: true }).isEnabled(), true);
    await projectChoice.getByRole('button', { name: '使用 Claude Code 的配置', exact: true }).click();
    await link.waitFor();
    assert.equal(await link.inputValue(), 'https://project.feishu.cn/claude/overview');
    assert.equal(await appId.isVisible(), false);
    await notificationChoice.getByRole('button', { name: '使用 DeepSeek Harness 的配置', exact: true }).click();
    await appId.waitFor();
    await authorize.waitFor();
    assert.equal(await appId.inputValue(), 'cli_dsh');
    assert.equal(await panel.getByLabel('App Secret', { exact: true }).inputValue(), '');
    assert.equal(await link.inputValue(), 'https://project.feishu.cn/claude/overview');
});

test('飞书旧绑定跟随应用更新，按已授权范围展示飞书及 Google Drive 的验证入口', { timeout: 30000 }, async function (t) {
    var fixture = await createUiFixture();
    t.after(fixture.cleanup);
    var legacyCatalog = path.join(fixture.root, 'legacy-catalog');
    var legacySource = 'tools/feishu.json';
    await fs.mkdir(path.join(legacyCatalog, 'tools'), { recursive: true });
    await fs.writeFile(path.join(legacyCatalog, legacySource), JSON.stringify({ provider: 'feishu', access: 'read-only' }));
    await fs.writeFile(path.join(legacyCatalog, 'catalog.json'), JSON.stringify([{
        id: 'feishu', provider: 'feishu', name: '飞书文档连接认证', kind: 'tool', version: '1.0.0', source: legacySource
    }]));
    var legacyProject = { id: 'old-project', rootPath: await fs.realpath(fixture.primaryProject) };
    var CapabilityRegistry = require('../src/main/capability-registry').CapabilityRegistry;
    var legacy = new CapabilityRegistry({ userDataPath: path.join(fixture.root, 'user-data'), catalogRoot: legacyCatalog,
        getActive: function () { return legacyProject; } });
    var oldPlan = await legacy.preview({ projectId: legacyProject.id, host: 'codex', scope: 'project',
        operation: 'bind', id: 'feishu' });
    await legacy.apply({ projectId: legacyProject.id, planId: oldPlan.planId });
    var launched = await ui.launchWorkbench(fixture);
    t.after(function () { return launched.electronApp.close(); });
    var page = launched.page;
    await ui.addFixtureProjects(page, fixture);
    await page.evaluate(async function () {
        var api = window.openSpecGUI.capabilities;
        var projectId = (await window.openSpecGUI.projects.list()).activeProjectId;
        var plan = await api.preview({ projectId, host: 'codex', scope: 'project', operation: 'bind', id: 'google-drive' });
        await api.apply({ projectId: projectId, planId: plan.planId });
    });
    // 在临时实例模拟厂商授权范围，经过真实的项目面板展示旧凭据及重新授权结果。
    async function scopes(...feishuScopes) {
        await launched.electronApp.evaluate(function (electron, scope) {
            electron.ipcMain.removeHandler('connections:status');
            electron.ipcMain.handle('connections:status', function (_event, request) {
                if ('host' in request) { throw new Error('预期项目级文档连接请求'); }
                return { connected: true, state: 'verified', scopes: request.provider === 'feishu' ?
                    scope.concat('offline_access') : ['https://www.googleapis.com/auth/drive.metadata.readonly'] };
            });
        }, feishuScopes);
    }
    var panel = page.locator('.cap-panel');
    async function showConnection(provider) {
        if (await panel.isVisible()) { await panel.getByRole('button', { name: '返回能力列表' }).click(); }
        await page.locator('[data-capability-id="' + provider + '"] .cap-item-link').click();
        await panel.getByRole('heading', { name: '连接设置', exact: true }).waitFor();
    }
    await scopes('docx:document:readonly');
    await page.locator('.sidebar [data-route="binding"]').click();
    await page.getByRole('tab', { name: 'Tools', exact: true }).click();
    await showConnection('feishu');
    await panel.locator('.cap-host-row[data-host="codex"]').getByRole('button', { name: '解除', exact: true }).waitFor();
    var stored = JSON.parse(await fs.readFile(path.join(fixture.root, 'user-data/capabilities/registry.json'), 'utf8'));
    var bundledFeishu = require('../src/capabilities/catalog.json').find(entry => entry.id === 'feishu');
    assert.equal(stored.bindings.find(entry => entry.id === 'feishu' && entry.root === legacyProject.rootPath && entry.host === 'codex').version, bundledFeishu.version);
    assert.equal(await panel.getByLabel('采用版本', { exact: true }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: '切换版本', exact: true }).count(), 0);
    await panel.getByRole('button', { name: '重新授权以启用读写', exact: true }).waitFor();
    await panel.getByRole('button', { name: '验证文档访问', exact: true }).waitFor();
    assert.equal(await panel.getByRole('group', { name: '配置宿主', exact: true }).count(), 0);
    var appId = panel.getByLabel('App ID', { exact: true });
    var appSecret = panel.getByLabel('App Secret', { exact: true });
    var documentLink = panel.getByLabel('验证用飞书文档', { exact: true });
    await appId.fill('fixture-app');
    await appSecret.fill('fixture-secret');
    await documentLink.fill('https://example.feishu.cn/wiki/fixture-doc');
    await panel.getByRole('button', { name: '刷新状态', exact: true }).click();
    assert.equal(await appId.inputValue(), 'fixture-app');
    assert.equal(await appSecret.inputValue(), 'fixture-secret');
    assert.equal(await documentLink.inputValue(), 'https://example.feishu.cn/wiki/fixture-doc');
    await appId.fill('');
    await appSecret.fill('');
    await documentLink.fill('');
    var feishu = page.locator('[data-capability-id="feishu"]');
    await panel.getByText('待授权读写', { exact: true }).waitFor();
    await panel.getByText('宿主调用示例', { exact: true }).click();
    await panel.getByRole('button', { name: '复制读取提示词', exact: true }).click();
    assert.match(await launched.electronApp.evaluate(electron => electron.clipboard.readText()), /当前项目配置的验证用飞书文档.*正文开头/);
    await scopes('docx:document');
    await showConnection('feishu');
    await panel.getByText('连接详情', { exact: true }).click();
    await panel.getByText('已授权范围 docx:document · offline_access', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '重新授权以启用读写' }).count(), 0);
    await panel.getByRole('button', { name: '补充知识库和评论授权', exact: true }).waitFor();
    await panel.getByText('待补充授权', { exact: true }).waitFor();
    await scopes('docx:document', 'wiki:node:read', 'docs:document.comment:create');
    await showConnection('feishu');
    await panel.getByText('连接详情', { exact: true }).click();
    await panel.getByText(/已授权范围.*docs:document.comment:create/).waitFor();
    assert.equal(await panel.getByRole('button', { name: '补充知识库和评论授权' }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: '重新授权以启用读写' }).count(), 0);
    assert.equal(await feishu.locator('.cap-item-link').getAttribute('aria-pressed'), 'true');
    await panel.getByText('宿主调用示例', { exact: true }).click();
    await panel.getByRole('button', { name: '复制批注提示词', exact: true }).click();
    assert.match(await launched.electronApp.evaluate(electron => electron.clipboard.readText()), /文末.*测试.*评论 ID/);
    await showConnection('google-drive');
    await panel.getByRole('button', { name: '验证连接', exact: true }).waitFor();
    await panel.getByText('仅元数据', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '验证文档访问' }).count(), 0);
    await panel.getByText('宿主调用示例', { exact: true }).click();
    await panel.getByRole('button', { name: '复制文件查询提示词', exact: true }).click();
    assert.match(await launched.electronApp.evaluate(electron => electron.clipboard.readText()), /Google Drive.*名称、ID 和类型/);
    await panel.getByRole('button', { name: '复制正文读取提示词', exact: true }).click();
    assert.match(await launched.electronApp.evaluate(electron => electron.clipboard.readText()), /Google Docs.*正文/);
    await launched.electronApp.evaluate(function (electron) {
        electron.ipcMain.removeHandler('connections:authorizeGoogleDriveContent');
        electron.ipcMain.handle('connections:authorizeGoogleDriveContent', function (_event, request) {
            if (Object.keys(request).length !== 1 || !request.projectId) { throw new Error('预期复用工作树的已保存凭据'); }
            return { state: 'verified', connected: true, scopes: ['https://www.googleapis.com/auth/drive'] };
        });
    });
    await panel.getByRole('button', { name: '授权 Google Drive 读写', exact: true }).click();
    await panel.getByText('已验证', { exact: true }).waitFor();
});

test('文档授权失败、取消、切页及刷新后均可在当前窗口重试', { timeout: 45000 }, async function (t) {
    var fixture = await createUiFixture();
    t.after(fixture.cleanup);
    var launched = await ui.launchWorkbench(fixture);
    t.after(function () { return launched.electronApp.close(); });
    var page = launched.page;
    await ui.addFixtureProjects(page, fixture);
    await page.evaluate(async function () {
        var gui = window.openSpecGUI;
        var projectId = (await gui.projects.list()).activeProjectId;
        var plan = await gui.capabilities.preview({ projectId, host: 'codex', id: 'google-drive',
            scope: 'project', operation: 'bind' });
        await gui.capabilities.apply({ projectId, planId: plan.planId });
    });
    await launched.electronApp.evaluate(function (electron) {
        var attempt = null;
        var state = 'disconnected';
        var message = '尚未连接。';
        var requests = [];
        var completeOnCancel = false;
        function checkScope(request) {
            if (request.provider !== 'google-drive' || 'host' in request) { throw new Error('预期项目级 Google Drive 请求'); }
        }
        var current = function () { return { state, message, connected: state === 'connected', scopes: ['https://www.googleapis.com/auth/drive'] }; };
        var complete = function (succeed, reason) {
            state = succeed ? 'connected' : 'disconnected';
            message = reason;
            var previous = attempt;
            attempt = null;
            if (succeed) { previous.resolve(current()); }
            else { previous.reject(new Error(reason)); }
        };
        globalThis.fixtureOAuth = { requests, complete, completeOnCancel: () => { completeOnCancel = true; } };
        for (var key of ['status', 'cancelAuthorization', 'connect']) { electron.ipcMain.removeHandler('connections:' + key); }
        electron.ipcMain.handle('connections:status', function (_event, request) {
            checkScope(request);
            return current();
        });
        electron.ipcMain.handle('connections:cancelAuthorization', function (_event, request) {
            checkScope(request);
            complete(completeOnCancel, completeOnCancel ? '授权已保存。' : '本次授权已取消。');
            return Object.assign({ canceled: !completeOnCancel }, current());
        });
        electron.ipcMain.handle('connections:connect', function (_event, request) {
            checkScope(request);
            var keys = Object.keys(request.settings);
            if (attempt) { complete(false, '旧的授权已结束。'); }
            else if (!keys.length) { throw new Error('未找到进行中的授权'); }
            requests.push(keys.sort());
            state = 'authorizing';
            message = '请在系统浏览器完成授权。';
            attempt = Promise.withResolvers();
            return attempt.promise;
        });
    });
    var area = page.locator('.cap-page');
    var panel = area.locator('.cap-panel');
    var toolsTab = area.getByRole('tab', { name: 'Tools', exact: true });
    var mcpTab = area.getByRole('tab', { name: 'MCP', exact: true });
    var showDrive = async function () {
        await area.locator('[data-capability-id="google-drive"] .cap-item-link').click();
        await panel.getByRole('heading', { name: '连接设置', exact: true }).waitFor();
    };
    var client = panel.getByLabel('OAuth Client ID', {exact:true});
    var secret = panel.getByLabel('OAuth Client Secret', {exact:true});
    var auth = panel.getByRole('button', {name:'在浏览器中授权', exact:true});
    var restart = panel.getByRole('button', {name:'重新授权', exact:true});
    var cancel = panel.getByRole('button', {name:'取消本次授权', exact:true});
    async function finish(ok, message) {
        await launched.electronApp.evaluate(function (_electron, args) { globalThis.fixtureOAuth.complete(...args); }, [ok, message]);
    }
    await page.locator('.sidebar [data-route="binding"]').click();
    await toolsTab.click();
    await showDrive();
    await client.fill('fixture-client');
    await secret.fill('fixture-secret');
    await auth.click();
    await cancel.waitFor();
    await finish(false, '浏览器授权失败。');
    await auth.waitFor();
    assert.equal(await secret.inputValue(), 'fixture-secret');
    await auth.click();
    await cancel.click();
    await auth.waitFor();
    assert.equal(await client.inputValue(), 'fixture-client');
    assert.equal(await secret.inputValue(), 'fixture-secret');
    await auth.click();
    await restart.click();

    await panel.getByRole('button', { name: '返回能力列表' }).click();
    await mcpTab.click();
    await toolsTab.click();
    await showDrive();
    await restart.waitFor();
    assert.equal(await client.inputValue(), 'fixture-client');
    assert.equal(await secret.inputValue(), 'fixture-secret');
    await restart.click();
    await page.reload();
    await page.locator('.sidebar [data-route="binding"]').click();
    await toolsTab.click();
    await showDrive();
    await restart.waitFor();
    assert.equal(await secret.inputValue(), '');
    await restart.click();
    await panel.getByRole('button', { name: '返回能力列表' }).click();
    await mcpTab.click();
    await toolsTab.click();
    await showDrive();
    await restart.waitFor();
    await client.fill('edited-client');
    await restart.click();
    assert.equal(await secret.evaluate(function (node) { return node.validity.valueMissing; }), true);
    await finish(true, '授权已保存。');
    await panel.getByRole('button', {name:'验证连接',exact:true}).waitFor();
    assert.equal(await client.inputValue(), 'edited-client');
    assert.equal(await area.locator('.cap-message.is-error').count(), 0);
    await secret.fill('replacement-secret');
    await restart.click();
    await cancel.waitFor();
    await launched.electronApp.evaluate(function () { globalThis.fixtureOAuth.completeOnCancel(); });
    await cancel.click();
    await cancel.waitFor({ state: 'hidden' });
    assert.equal(await client.inputValue(), 'edited-client');
    assert.equal(await secret.inputValue(), '');
    var requests = await launched.electronApp.evaluate(function () { return globalThis.fixtureOAuth.requests; });
    var oauthSettings = ['clientId', 'clientSecret'];
    assert.deepEqual(requests, [oauthSettings, oauthSettings, oauthSettings, oauthSettings, oauthSettings, [], oauthSettings]);
});

test('飞书文档和 Google Drive 在项目内各授权验证一次，宿主仍需显式接入', { timeout: 60000 }, async function (t) {
    var fixture = await createUiFixture();
    t.after(fixture.cleanup);
    fixture.root = await fs.realpath(fixture.root);
    var bin = path.join(fixture.root, '.local', 'bin');
    await fs.mkdir(bin, { recursive: true });
    await fs.symlink(process.execPath, path.join(bin, 'node'));
    var launched = await ui.launchWorkbench(fixture);
    t.after(function () { return launched.electronApp.close(); });
    await launched.electronApp.evaluate(function (electron) {
        var appRequire = process.getBuiltinModule('node:module').createRequire(electron.app.getAppPath() + '/package.json');
        var HostIntegration = appRequire('./src/main/host-integration').HostIntegration;
        HostIntegration.prototype.inspectCapabilityHost = async function () { return { status: 'ready', version: '2.1.327' }; };
        var InstalledCredentialVault = appRequire('./src/main/installed-credential-vault.cjs').InstalledCredentialVault;
        InstalledCredentialVault.prototype.key = async function () { return Buffer.alloc(32, 1); };
        var DocumentConnections = appRequire('./src/main/document-connections').DocumentConnections;
        DocumentConnections.prototype.checkStorage = function () {
            this.storage = { encryptString: value => Buffer.from(value), decryptString: value => value.toString() };
        };
        var authorizations = [];
        var verifications = [];
        var wikiRequests = [];
        globalThis.projectOAuthCalls = { authorizations, verifications };
        globalThis.projectWikiCalls = wikiRequests;
        globalThis.fixtureDocsApiEnabled = false;
        var loopback = appRequire('./src/main/document-oauth-loopback');
        loopback.authorize = async function ({ params, signal, complete }) {
            authorizations.push(params.scope.split(' '));
            return complete({ code: 'fixture-code', verifier: 'fixture-proof', redirectUri: 'http://127.0.0.1:47921/oauth/callback' }, signal);
        };
        DocumentConnections.prototype.request = async function (url, options) {
            var token = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 7200, token_type: 'Bearer' };
            if (url === 'https://open.feishu.cn/open-apis/authen/v2/oauth/token') {
                return { ...token, scope: JSON.parse(options.body).scope };
            }
            if (url === 'https://oauth2.googleapis.com/token') {
                return { ...token, scope: 'https://www.googleapis.com/auth/drive' };
            }
            if (url === 'https://open.feishu.cn/open-apis/docx/v1/documents/FixtureDoc') {
                verifications.push('feishu');
                return { data: { document: { document_id: 'FixtureDoc' } } };
            }
            var target = new URL(url);
            if (target.pathname === '/open-apis/wiki/v2/spaces/get_node') {
                var token = target.searchParams.get('token');
                wikiRequests.push(['node', token]);
                if (token !== 'FixtureWiki') { return { code: 131006, msg: '节点不可访问' }; }
                return { code: 0, data: { node: { node_token: token, space_id: '1234567890', title: '项目知识库', node_type: 'origin' } } };
            }
            if (target.pathname === '/open-apis/wiki/v2/spaces/1234567890/nodes') {
                wikiRequests.push(['children', target.searchParams.get('parent_node_token')]);
                return { code: 0, data: { items: [], has_more: false } };
            }
            if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
                verifications.push('google-drive');
                return { files: [] };
            }
            if (target.origin === 'https://docs.googleapis.com') {
                verifications.push('google-docs');
                if (globalThis.fixtureDocsApiEnabled) { throw Object.assign(new Error('文档不存在'), { httpStatus: 404 }); }
                throw Object.assign(new Error('Google Docs API 未启用'), { httpStatus: 403, code: 'GOOGLE_DOCS_API_DISABLED' });
            }
            throw new Error('收到非预期的文档服务请求');
        };
    });
    var page = launched.page;
    page.setDefaultTimeout(8000);
    await ui.addFixtureProjects(page, fixture);
    var panel = page.locator('.cap-panel');
    var project = await fs.realpath(fixture.primaryProject);
    var codexConfig = path.join(project, '.codex', 'config.toml');
    var hosts = ['Codex', 'Claude Code', 'DeepSeek Harness'];
    async function showProvider(provider) {
        if (await panel.isVisible()) { await panel.getByRole('button', { name: '返回能力列表' }).click(); }
        await page.getByRole('tab', { name: 'Tools', exact: true }).click();
        await page.locator('[data-capability-id="' + provider + '"] .cap-item-link').click();
        return panel.getByRole('region', { name: '连接设置', exact: true });
    }
    await page.locator('.sidebar [data-route="binding"]').click();
    var providers = [
        ['feishu', 'App ID', 'App Secret', '验证文档访问'],
        ['google-drive', 'OAuth Client ID', 'OAuth Client Secret', '验证连接']
    ];
    var { documentDefaults } = require('../src/main/team-capability-defaults');
    for (var [provider, idLabel, secretLabel, verifyLabel] of providers) {
        var settings = await showProvider(provider);
        var authorize = settings.getByRole('button', { name: '在浏览器中授权', exact: true });
        await authorize.waitFor();
        assert.equal(await settings.getByRole('group', { name: '配置宿主', exact: true }).count(), 0);
        assert.equal(await settings.getByRole('button', { name: '使用已有个人授权', exact: true }).count(), 0);
        for (var beforeHost of hosts) {
            var blocked = panel.getByRole('button', { name: '接入 ' + beforeHost, exact: true });
            await blocked.waitFor();
            assert.equal(await blocked.isEnabled(), false, beforeHost);
        }
        var client = settings.getByLabel(idLabel, { exact: true });
        var secret = settings.getByLabel(secretLabel, { exact: true });
        var resetClient = settings.getByRole('button', { name: '恢复 OAuth 客户端 ID 的团队预设' });
        assert.equal(await client.inputValue(), documentDefaults[provider].clientId);
        await settings.getByText('团队预设', { exact: true }).waitFor();
        await client.fill('discarded-client');
        await secret.fill('discarded-secret');
        await client.fill('second-discarded-client');
        assert.equal(await secret.inputValue(), '');
        await secret.fill('second-discarded-secret');
        await settings.getByText('待保存', { exact: true }).waitFor();
        await resetClient.click();
        assert.equal(await client.inputValue(), documentDefaults[provider].clientId);
        assert.equal(await secret.inputValue(), '');
        assert.equal(await resetClient.isVisible(), false);
        await client.fill('fixture-client');
        await secret.fill('fixture-secret');
        if (provider === 'feishu') {
            await settings.getByLabel('验证用飞书文档', { exact: true }).fill('https://example.feishu.cn/docx/FixtureDoc');
        }
        await authorize.click();
        var verify = settings.getByRole('button', { name: verifyLabel, exact: true });
        await verify.click();
        await settings.getByText('已验证', { exact: true }).waitFor();
        await settings.getByText('本机覆盖', { exact: true }).waitFor();
        assert.equal(await client.inputValue(), 'fixture-client');
        assert.equal(await secret.getAttribute('placeholder'), '已保存，留空沿用');
        if (provider === 'feishu') {
            assert.equal(await settings.getByLabel('验证用飞书文档', { exact: true }).inputValue(), 'FixtureDoc');
        }
        if (provider === 'google-drive') {
            await settings.getByText(/尚未启用 Google Docs API/).waitFor();
        }
        assert.equal(await settings.getByLabel(secretLabel, { exact: true }).inputValue(), '');
        for (var afterHost of hosts) {
            var ready = panel.getByRole('button', { name: '接入 ' + afterHost, exact: true });
            await panel.locator('button:enabled').and(ready).waitFor();
        }
        assert.equal(await panel.getByRole('button', { name: '解除', exact: true }).count(), 0);
        await assert.rejects(fs.access(codexConfig), { code: 'ENOENT' });
    }

    await showProvider('feishu');
    var codex = panel.locator('.cap-host-row[data-host="codex"]');
    await codex.getByRole('button', { name: '接入 Codex', exact: true }).click();
    await codex.getByRole('button', { name: '确认接入', exact: true }).click();
    var installed = codex.getByText('已接入', { exact: true });
    var installError = codex.locator('.cap-installation-feedback[data-status-tone="danger"]');
    await installed.or(installError).waitFor();
    if (await installError.isVisible()) { assert.fail(await installError.textContent()); }
    assert.match(await fs.readFile(codexConfig, 'utf8'), /workbench-feishu/);
    for (var host of hosts.slice(1)) {
        assert.equal(await panel.getByRole('button', { name: '接入 ' + host, exact: true }).isEnabled(), true, host);
    }
    var calls = await launched.electronApp.evaluate(function () { return globalThis.projectOAuthCalls; });
    assert.deepEqual(calls, {
        authorizations: [
            ['docx:document', 'wiki:node:read', 'docs:document.comment:create', 'offline_access'],
            ['https://www.googleapis.com/auth/drive']
        ],
        verifications: ['feishu', 'google-drive', 'google-docs']
    });

    var wiki = panel.getByRole('region', { name: '飞书 Wiki', exact: true });
    var wikiLink = wiki.getByLabel('Wiki 根节点链接', { exact: true });
    var bindWiki = wiki.getByRole('button', { name: '验证并绑定', exact: true });
    var wikiAuthorize = wiki.getByRole('button', { name: '补充 Wiki 授权', exact: true });
    var wikiUrl = 'https://example.feishu.cn/wiki/FixtureWiki';
    await wiki.getByText('待授权浏览节点', { exact: true }).waitFor();
    await wikiLink.fill(wikiUrl);
    assert.equal(await bindWiki.isEnabled(), false);
    await wikiAuthorize.click();
    await wikiAuthorize.waitFor({ state: 'hidden' });
    await panel.getByRole('button', { name: '刷新状态', exact: true }).click();
    await panel.locator('button:enabled').and(bindWiki).waitFor();
    assert.equal(await wikiLink.inputValue(), wikiUrl);
    await bindWiki.click();
    await wiki.getByText('项目知识库', { exact: true }).waitFor();
    await codex.getByText('配置更新', { exact: true }).waitFor();
    var inaccessible = 'https://example.feishu.cn/wiki/MissingWiki';
    await wikiLink.fill(inaccessible);
    await bindWiki.click();
    await page.locator('.cap-message[data-status-tone="danger"]').waitFor();
    assert.equal(await wikiLink.inputValue(), inaccessible);
    assert.equal(await wiki.getByText('项目知识库', { exact: true }).isVisible(), true);
    assert.deepEqual(await launched.electronApp.evaluate(() => globalThis.projectWikiCalls), [
        ['node', 'FixtureWiki'], ['children', 'FixtureWiki'], ['node', 'MissingWiki']
    ]);
    var wikiScopes = await launched.electronApp.evaluate(() => globalThis.projectOAuthCalls.authorizations.at(-1));
    assert.deepEqual(wikiScopes.sort(), [
        'docx:document', 'wiki:node:read', 'docs:document.comment:create', 'offline_access', 'wiki:node:retrieve', 'wiki:node:create'
    ].sort());

    assert.deepEqual(await panel.locator('h2').allTextContents(), ['连接设置', '飞书 Wiki', '接入状态']);

    await page.locator('#project-picker-button').click();
    await page.getByRole('option', { name: /empty-specs/ }).click();
    await page.locator('.sidebar [data-route="binding"]').click();
    var other = await showProvider('feishu');
    await other.getByText('待授权', { exact: true }).waitFor();
    await wiki.getByText('待连接', { exact: true }).waitFor();
    assert.equal(await wikiLink.isVisible(), false);
    await panel.getByRole('button', { name: '接入 Codex', exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '接入 Codex', exact: true }).isEnabled(), false);
    await page.locator('#project-picker-button').click();
    await page.getByRole('option', { name: /atlas-workbench/ }).click();
    await page.locator('.sidebar [data-route="binding"]').click();
    await showProvider('feishu');
    await wiki.getByText('项目知识库', { exact: true }).waitFor();
    assert.equal(await wikiLink.inputValue(), wikiUrl);
    await wiki.getByRole('button', { name: '解除根节点', exact: true }).click();
    await wiki.getByText('未绑定', { exact: true }).waitFor();
    assert.equal(await wikiLink.inputValue(), '');

    var driveSettings = await showProvider('google-drive');
    await driveSettings.getByText(/尚未启用 Google Docs API/).waitFor();
    await codex.getByRole('button', { name: '接入 Codex', exact: true }).click();
    await codex.getByRole('button', { name: '确认接入', exact: true }).click();
    await installed.or(installError).waitFor();
    if (await installError.isVisible()) { assert.fail(await installError.textContent()); }
    assert.match(await fs.readFile(codexConfig, 'utf8'), /workbench-google-drive/);
    assert.equal((await launched.electronApp.evaluate(() => globalThis.projectOAuthCalls)).authorizations.length, 3);
    await launched.electronApp.evaluate(() => { globalThis.fixtureDocsApiEnabled = true; });
    await driveSettings.getByRole('button', { name: '验证连接', exact: true }).click();
    await driveSettings.getByText(/尚未启用 Google Docs API/).waitFor({ state: 'hidden' });
    await driveSettings.getByText('已验证', { exact: true }).waitFor();

    var feishuSettings = await showProvider('feishu');
    await feishuSettings.getByRole('button', { name: '解除连接', exact: true }).click();
    await feishuSettings.getByRole('button', { name: '确认解除', exact: true }).click();
    await feishuSettings.getByText('待授权', { exact: true }).waitFor();
    await showProvider('google-drive');
    feishuSettings = await showProvider('feishu');
    await feishuSettings.getByText('本机覆盖', { exact: true }).waitFor();
    assert.equal(await feishuSettings.getByLabel('App ID', { exact: true }).inputValue(), 'fixture-client');
    assert.equal(await feishuSettings.getByLabel('验证用飞书文档', { exact: true }).inputValue(), 'FixtureDoc');
    assert.equal(await feishuSettings.getByLabel('App Secret', { exact: true }).getAttribute('required'), '');
    await codex.getByText('已接入', { exact: true }).waitFor();
});

test('CV MCP 使用工作树的团队预填和本机覆盖，验证一次即可分别接入宿主', { timeout: 60000 }, async function () {
    var fixture = await createUiFixture();
    fixture.root = await fs.realpath(fixture.root);
    var launched;
    try {
        var bin = path.join(fixture.root, '.local', 'bin');
        var dshBin = path.join(fixture.root, 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin');
        var config = path.join(fixture.root, 'claude-config');
        var project = await fs.realpath(fixture.primaryProject);
        var configFile = path.join(config, '.claude.json');
        await fs.mkdir(bin, { recursive: true });
        await fs.mkdir(dshBin, { recursive: true });
        await fs.mkdir(config);
        await fs.symlink(process.execPath, path.join(bin, 'node'));
        await fs.writeFile(path.join(dshBin, 'dsh'), '#!/bin/sh\nprintf "0.2.2-rc.5\\n"\n', { mode: 0o700 });
        await fs.writeFile(path.join(bin, 'claude'), [
            '#!' + process.execPath,
            'const fs = require("node:fs");',
            'const path = require("node:path");',
            'const assert = require("node:assert/strict");',
            'if (process.argv[2] === "--version") { console.log("2.1.327 (Claude Code)"); process.exit(0); }',
            'assert.deepEqual(process.argv.slice(2), ["mcp", "add-json", "--scope", "local", "cv-test1", "-"]);',
            'const config = process.env.CLAUDE_CONFIG_DIR;',
            'const firstAttempt = path.join(config, "first-attempt");',
            'if (!fs.existsSync(firstAttempt)) { fs.writeFileSync(firstAttempt, ""); process.exit(1); }',
            'const entry = JSON.parse(fs.readFileSync(0, "utf8"));',
            'fs.writeFileSync(path.join(config, ".claude.json"), JSON.stringify({ projects: { [process.cwd()]: { mcpServers: { "cv-test1": entry } } } }));'
        ].join('\n'), { mode: 0o700 });
        launched = await ui.launchWorkbench(fixture);
        await launched.electronApp.evaluate(function (electron, paths) {
            process.env.CLAUDE_CONFIG_DIR = paths.config;
            process.env.DSH_HOME = paths.dshHome;
            var files = process.getBuiltinModule('node:fs/promises');
            var path = process.getBuiltinModule('node:path');
            var stat = files.stat;
            files.stat = function (file, ...options) {
                if (typeof file === 'string' && ((path.basename(file) === 'claude' && path.dirname(file) !== paths.bin) ||
                    (path.basename(file) === 'dsh' && path.dirname(file) !== paths.dshBin))) {
                    return Promise.reject(Object.assign(new Error('Fixture executable does not exist'), { code: 'ENOENT' }));
                }
                return stat(file, ...options);
            };
            var requireApp = process.getBuiltinModule('node:module').createRequire(path.join(electron.app.getAppPath(), 'package.json'));
            var cvMcp = requireApp('./src/main/cv-mcp-connection');
            var prototype = cvMcp.CvMcpConnection.prototype;
            var connect = prototype.projectConnect;
            var readToken = prototype.readToken;
            var encryptToken = prototype.encryptToken;
            var verify = prototype.projectVerify;
            var attempts = [];
            var deferredConnect;
            var connectStarted;
            globalThis.fixtureMcp = {
                deferConnect: () => {
                    deferredConnect = Promise.withResolvers();
                    connectStarted = Promise.withResolvers();
                },
                waitForConnect: () => connectStarted.promise,
                resumeConnect: () => deferredConnect.resolve(),
                attempts: () => attempts.slice()
            };
            var storage = {
                isEncryptionAvailable: () => true,
                encryptString: value => Buffer.from('fixture-encrypted:' + value, 'utf8'),
                decryptString: value => value.toString('utf8').slice('fixture-encrypted:'.length)
            };
            prototype.getTeamToken = async () => ({ token: 'atk_team_fixture' });
            prototype.projectConnect = async function (...args) {
                if (deferredConnect) {
                    connectStarted.resolve();
                    await deferredConnect.promise;
                    deferredConnect = null;
                }
                return connect.apply(this, args);
            };
            prototype.readToken = function (record) {
                this.storage = storage;
                return readToken.call(this, record);
            };
            prototype.encryptToken = function (token) {
                this.storage = storage;
                return encryptToken.call(this, token);
            };
            prototype.projectVerify = function (...args) {
                this.request = async function (url, options) {
                    var header = options.headers.Authorization;
                    if (url !== cvMcp.ENDPOINT || !['Bearer atk_team_fixture', 'Bearer atk_override_fixture'].includes(header)) {
                        throw new Error('Unexpected CV MCP connection');
                    }
                    var call = JSON.parse(options.body);
                    if (call.method === 'initialize') {
                        attempts.push(header);
                        if (attempts.length === 1) { return new Response(null, { status: 401 }); }
                        return Response.json({ jsonrpc: '2.0', id: call.id, result: {
                            protocolVersion: '2025-11-25', serverInfo: { name: 'fixture-mcp' }, capabilities: {}
                        } });
                    }
                    if (call.method === 'notifications/initialized') { return new Response(null, { status: 202 }); }
                    throw new Error('Unexpected CV MCP method');
                };
                return verify.apply(this, args);
            };
            var vault = requireApp('./src/main/installed-credential-vault.cjs').InstalledCredentialVault;
            vault.prototype.key = async () => Buffer.alloc(32, 1);
        }, { bin: bin, config: config, dshBin: dshBin, dshHome: path.join(fixture.root, '.dsh') });
        var page = launched.page;
        page.setDefaultTimeout(8000);
        await ui.addFixtureProjects(page, fixture);
        await page.locator('.sidebar [data-route="binding"]').click();
        var area = page.locator('.cap-page');
        var panel = area.locator('.cap-panel');
        var row = area.locator('[data-capability-id="cv-test1"] .cap-item-link');
        await area.getByRole('tab', { name: 'MCP', exact: true }).click();
        await row.click();
        var connection = panel.getByRole('region', { name: '连接设置', exact: true });
        var token = connection.getByLabel('访问令牌', { exact: true });
        var verifyButton = connection.getByRole('button', { name: '验证连接', exact: true });
        var updateToken = connection.getByRole('button', { name: '更新令牌', exact: true });
        var claude = panel.locator('.cap-host-row[data-host="claude"]');
        var dsh = panel.locator('.cap-host-row[data-host="dsh"]');
        var installClaude = claude.getByRole('button', { name: '接入 Claude Code', exact: true });
        var installDsh = dsh.getByRole('button', { name: '接入 DeepSeek Harness', exact: true });
        await connection.getByText('团队预填', { exact: true }).waitFor();
        assert.equal(await connection.getByRole('group', { name: '配置宿主', exact: true }).count(), 0);
        assert.equal(await token.count(), 1);
        assert.equal(await token.getAttribute('type'), 'password');
        assert.equal(await token.inputValue(), '');
        assert.equal(await installClaude.isEnabled(), false);
        assert.equal(await installDsh.isEnabled(), false);
        assert.doesNotMatch(await panel.textContent(), /Claude Code 命令模板|复制命令模板|claude mcp add|atk_team_fixture/);

        await verifyButton.click();
        await area.getByText('MCP 连接验证失败（HTTP 401）', { exact: true }).waitFor();
        assert.equal(await installClaude.isEnabled(), false);
        await verifyButton.click();
        await connection.getByText('已完成 MCP 握手', { exact: true }).waitFor();
        await claude.locator('button:enabled').filter({ hasText: /^接入$/ }).waitFor();
        await dsh.locator('button:enabled').filter({ hasText: /^接入$/ }).waitFor();
        assert.deepEqual(await launched.electronApp.evaluate(() => globalThis.fixtureMcp.attempts()), [
            'Bearer atk_team_fixture', 'Bearer atk_team_fixture'
        ]);
        await assert.rejects(fs.access(configFile), { code: 'ENOENT' });
        await assert.rejects(fs.access(path.join(config, 'first-attempt')), { code: 'ENOENT' });

        await installClaude.click();
        await claude.getByRole('button', { name: '确认接入', exact: true }).click();
        var claudeError = claude.locator('.cap-installation-feedback[data-status-tone="danger"]');
        await claude.getByRole('button', { name: '解除', exact: true }).or(claudeError).waitFor();
        if (await claudeError.isVisible()) { assert.fail(await claudeError.textContent()); }
        var claudeConfig = await fs.readFile(configFile, 'utf8');
        assert.equal(JSON.parse(claudeConfig).projects[project].mcpServers['cv-test1'].type, 'http');
        assert.doesNotMatch(claudeConfig, /atk_team_fixture/);

        await installDsh.click();
        var dshPreview = dsh.locator('.cap-installation-review');
        await dshPreview.waitFor();
        assert.doesNotMatch(await dshPreview.textContent(), /atk_team_fixture/);
        await dshPreview.getByRole('button', { name: '确认接入', exact: true }).click();
        var dshError = dsh.locator('.cap-installation-feedback[data-status-tone="danger"]');
        await dsh.getByRole('button', { name: '解除', exact: true }).or(dshError).waitFor();
        if (await dshError.isVisible()) { assert.fail(await dshError.textContent()); }
        await dsh.getByText('已接入', { exact: true }).waitFor();
        assert.equal((await launched.electronApp.evaluate(() => globalThis.fixtureMcp.attempts())).length, 2);
        await assert.rejects(fs.access(path.join(config, 'first-attempt')), { code: 'ENOENT' });

        await token.fill('invalid token');
        await updateToken.click();
        await area.getByText('请填写有效的个人 Bearer Token', { exact: true }).waitFor();
        assert.equal(await token.inputValue(), 'invalid token');
        await token.fill('atk_override_fixture');
        await launched.electronApp.evaluate(() => globalThis.fixtureMcp.deferConnect());
        await updateToken.click();
        await launched.electronApp.evaluate(() => globalThis.fixtureMcp.waitForConnect());
        await panel.getByRole('button', { name: '返回能力列表' }).click();
        await row.click();
        assert.equal(await token.inputValue(), 'atk_override_fixture');
        assert.equal(await token.isEnabled(), false);
        await launched.electronApp.evaluate(() => globalThis.fixtureMcp.resumeConnect());
        await connection.getByText('本机覆盖', { exact: true }).waitFor();
        assert.equal(await token.inputValue(), '');
        assert.equal(await fs.readFile(configFile, 'utf8'), claudeConfig);
        await claude.getByRole('button', { name: '更新', exact: true }).waitFor();
        await dsh.getByRole('button', { name: '更新', exact: true }).waitFor();
        assert.equal((await launched.electronApp.evaluate(() => globalThis.fixtureMcp.attempts())).at(-1), 'Bearer atk_override_fixture');

        await connection.getByRole('button', { name: '恢复团队预设', exact: true }).click();
        await connection.getByText('团队预填', { exact: true }).waitFor();
        assert.equal(await token.inputValue(), '');
        assert.equal((await launched.electronApp.evaluate(() => globalThis.fixtureMcp.attempts())).at(-1), 'Bearer atk_team_fixture');
        await connection.getByRole('button', { name: '解除连接', exact: true }).click();
        await connection.getByRole('button', { name: '确认解除', exact: true }).click();
        await connection.getByRole('button', { name: '使用团队预设', exact: true }).waitFor();
        await claude.getByText('已接入', { exact: true }).waitFor();
        await dsh.getByText('已接入', { exact: true }).waitFor();
        assert.equal(await fs.readFile(configFile, 'utf8'), claudeConfig);

        var secondProject = await fs.realpath(fixture.secondaryProject);
        var legacyRoot = path.join(fixture.root, 'user-data', 'capability-projects', createHash('sha256').update(secondProject).digest('hex'));
        for (var [host, legacyToken] of [['codex', 'atk_team_fixture'], ['claude', 'atk_override_fixture']]) {
            var legacyDirectory = path.join(legacyRoot, host, 'connections');
            await fs.mkdir(legacyDirectory, { recursive: true });
            await fs.writeFile(path.join(legacyDirectory, 'cv-test1.json'), JSON.stringify({
                secret: Buffer.from('fixture-encrypted:' + legacyToken, 'utf8').toString('base64')
            }));
        }
        await page.locator('#project-picker-button').click();
        await page.getByRole('option', { name: /empty-specs/ }).click();
        await page.locator('#openspec-nav [data-route="overview"][aria-current="page"]').waitFor();
        await page.locator('.sidebar [data-route="binding"]').click();
        await area.getByRole('tab', { name: 'MCP', exact: true }).click();
        await row.click();
        var choices = connection.getByRole('group', { name: '选择旧令牌' });
        await choices.waitFor();
        assert.deepEqual(await choices.getByRole('button').allTextContents(), ['沿用 Codex 的令牌', '沿用 Claude Code 的令牌']);
        assert.equal(await verifyButton.isVisible(), false);
        assert.equal(await installClaude.isEnabled(), false);
        assert.equal(await token.inputValue(), '');
        await choices.getByRole('button', { name: '沿用 Claude Code 的令牌' }).click();
        await connection.getByText('已完成 MCP 握手', { exact: true }).waitFor();
        await connection.getByText('本机覆盖', { exact: true }).waitFor();
        assert.equal(await choices.isVisible(), false);
        assert.equal((await launched.electronApp.evaluate(() => globalThis.fixtureMcp.attempts())).at(-1), 'Bearer atk_override_fixture');
    } finally {
        if (launched) { await launched.electronApp.close(); }
        await fixture.cleanup();
    }
});
