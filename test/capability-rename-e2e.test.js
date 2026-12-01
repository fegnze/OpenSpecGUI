'use strict';

var assert = require('node:assert/strict');
var test = require('node:test');
var electron = require('playwright-core')._electron;
var ui = require('./ui-test-helpers');
var createUiFixture = require('./ui-fixture').createUiFixture;

test('项目连接面板与项目详情重命名，保留表单、机器 ID 和跨重启的本机名称', { timeout: 60000 }, async function () {
    var fixture = await createUiFixture();
    var launched;
    var app;
    try {
        launched = await ui.launchWorkbench(fixture, { legacyCatalog: true });
        app = launched.electronApp;
        var page = launched.page;
        page.setDefaultTimeout(8000);
        await ui.addFixtureProjects(page, fixture);
        function nav(view) { return page.locator('.sidebar [data-route="' + view + '"]').click(); }
        async function selectCategory(name) {
            if (await panel().isVisible()) { await panel().getByRole('button', { name: '返回能力列表' }).click(); }
            await page.getByRole('tab', { name: name, exact: true }).click();
        }
        function row(id) { return page.locator('[data-capability-id="' + id + '"] .cap-item-link'); }
        function panel() { return page.locator('.cap-panel'); }
        function rename() { return panel().getByRole('button', { name: '重命名', exact: true }).click(); }
        function nameField() { return panel().getByLabel('显示名称', { exact: true }); }
        async function startDeferredRename(name) {
            await app.evaluate(function (api) {
                var appRequire = process.getBuiltinModule('module').createRequire(api.app.getAppPath() + '/package.json');
                var prototype = appRequire('./src/main/capability-registry').CapabilityRegistry.prototype;
                var original = prototype.rename;
                globalThis.renameStarted = new Promise(function (resolve) {
                    prototype.rename = async function (request) {
                        prototype.rename = original;
                        var result = await original.call(this, request);
                        await new Promise(function (release) { globalThis.releaseRename = release; resolve(); });
                        return result;
                    };
                });
            });
            await rename();
            await nameField().fill(name);
            await nameField().press('Enter');
            await app.evaluate(function () { return globalThis.renameStarted; });
        }
        await nav('binding');
        await selectCategory('MCP');
        await row('cv-test1').click();
        var token = panel().getByLabel('访问令牌');
        await token.fill('unsaved-fixture-value');
        await panel().getByRole('button', { name: '保存令牌', exact: true }).waitFor();
        await rename();
        await panel().getByText('本机所有项目共用此名称。').waitFor();
        await nameField().fill('不要保存');
        await nameField().press('Escape');
        await panel().getByRole('heading', { name: 'CV 测试一服 MCP', exact: true }).waitFor();
        assert.equal(await token.inputValue(), 'unsaved-fixture-value');
        await rename();
        await nameField().fill('CV 测试环境');
        var previousName = 'CV 测试一服 MCP';
        for (var actualName of ['CV 第一处改名', 'CV 第二处改名']) {
            await page.evaluate(async function (names) {
                var registry = await window.openSpecGUI.projects.list();
                return window.openSpecGUI.capabilities.rename({
                    id: 'cv-test1', expectedName: names.previous, name: names.next, projectId: registry.activeProjectId, host: 'codex'
                });
            }, { previous: previousName, next: actualName });
            await nameField().press('Enter');
            await panel().getByRole('alert').filter({ hasText: actualName }).waitFor();
            await panel().getByRole('heading', { name: actualName, exact: true }).waitFor();
            assert.equal(await nameField().inputValue(), 'CV 测试环境');
            assert.equal(await token.inputValue(), 'unsaved-fixture-value');
            var stored = await page.evaluate(async function () {
                var registry = await window.openSpecGUI.projects.list();
                var result = await window.openSpecGUI.capabilities.list({ projectId: registry.activeProjectId, host: 'codex' });
                return result.items.find(function (item) { return item.id === 'cv-test1'; }).name;
            });
            assert.equal(stored, actualName);
            previousName = actualName;
        }
        await panel().getByRole('button', { name: '覆盖保存' }).click();
        await panel().getByRole('heading', { name: 'CV 测试环境', exact: true }).waitFor();
        await row('cv-test1').getByText('CV 测试环境', { exact: true }).waitFor({ state: 'attached' });
        assert.equal(await token.inputValue(), 'unsaved-fixture-value');

        await nav('binding');
        await selectCategory('MCP');
        var filter = page.getByLabel('筛选能力');
        for (var query of ['CV 测试环境', 'cv-test1']) {
            await filter.fill(query);
            await row('cv-test1').waitFor();
            assert.equal(await page.locator('.cap-table tbody tr').count(), 1);
        }
        await filter.fill('');
        for (var [category, id] of [['Skills', 'feishu-defect-agent'], ['Tools', 'feishu'], ['Tools', 'google-drive']]) {
            await selectCategory(category);
            await row(id).click();
            await rename();
            await nameField().press('Escape');
        }
        await selectCategory('MCP');
        await row('cv-test1').click();
        await token.waitFor();
        await startDeferredRename('CV 多宿主环境');
        await panel().getByRole('button', { name: '刷新状态', exact: true }).click();
        assert.equal(await token.inputValue(), 'unsaved-fixture-value');
        await app.evaluate(function () { globalThis.releaseRename(); });
        await nameField().waitFor({ state: 'hidden' });
        await panel().getByRole('heading', { name: 'CV 多宿主环境', exact: true }).waitFor();
        await row('cv-test1').getByText('CV 多宿主环境', { exact: true }).waitFor({ state: 'attached' });

        // 暂缓下次保存的回执，再打开另一个项目页面的条目。
        await startDeferredRename('CV 联调环境');
        await page.locator('#project-picker-button').click();
        await page.getByRole('option', { name: /empty-specs/ }).click();
        await nav('binding');
        await selectCategory('Tools');
        await row('google-drive').click();
        await app.evaluate(function () { globalThis.releaseRename(); });
        await panel().getByRole('heading', { name: 'Google Drive 连接认证', exact: true }).waitFor();
        await selectCategory('MCP');
        await page.getByRole('button', { name: 'CV 联调环境', exact: true }).waitFor();

        await app.close();
        app = await electron.launch({ executablePath: launched.electronExecutable, args: launched.applicationArguments, env: launched.environment });
        page = await app.firstWindow();
        page.setDefaultTimeout(8000);
        await nav('binding');
        await selectCategory('MCP');
        await row('cv-test1').click();
        await panel().getByRole('heading', { name: 'CV 联调环境', exact: true }).waitFor();
        assert.match(await panel().locator('.cap-identity').textContent(), /cv-test1$/);
    } finally {
        if (app) { await app.close(); }
        await fixture.cleanup();
    }
});