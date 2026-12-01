'use strict';

var path = require('node:path');
var playwright = require('@playwright/test');
var uiFixture = require('./ui-fixture');
var uiHelpers = require('./ui-test-helpers');

var expect = playwright.expect;
var test = playwright.test;
var screenshotStyle = path.join(__dirname, 'visual-test.css');
var fixture;
var electronApp;
var page;

async function screenshot(name, options) {
    await expect(page).toHaveScreenshot(name, Object.assign({
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
        stylePath: screenshotStyle
    }, options || {}));
}

test.beforeEach(async function () {
    fixture = await uiFixture.createUiFixture();
    var launched = await uiHelpers.launchWorkbench(fixture, { theme: 'light', userDataName: 'visual-user-data', legacyCatalog: true });
    electronApp = launched.electronApp;
    page = launched.page;
    await uiHelpers.addFixtureProjects(page, fixture);
});

test.afterEach(async function () {
    if (electronApp) {
        await electronApp.close();
    }
    electronApp = null;
    if (fixture) {
        await fixture.cleanup();
    }
    fixture = null;
});

test('关键工作台界面视觉基线', async function () {
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.waitForSelector('.control-header');
    await screenshot('overview-wide-light.png');

    await uiHelpers.setTheme(page, 'dark');
    await screenshot('overview-wide-dark.png');
    await uiHelpers.setTheme(page, 'light');

    await page.locator('.primary-nav [data-route="initiatives"]').click();
    await page.waitForSelector('.initiative-list');
    await screenshot('initiative-list-wide-light.png');
    await page.locator('.initiative-row[data-provider-id="openspec-generic-initiative-v1"]').click();
    await page.waitForSelector('.initiative-detail-grid');
    await page.waitForSelector('[data-initiative-artifact="release-summary"]');
    await uiHelpers.setTheme(page, 'dark');
    await screenshot('initiative-detail-wide-dark.png');
    await uiHelpers.setTheme(page, 'light');
    await page.setViewportSize({ width: 820, height: 640 });
    await screenshot('initiative-detail-minimum-light.png');
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.locator('.primary-nav [data-route="overview"]').click();
    await page.waitForSelector('.control-header');

    await page.locator('#project-picker-button').click();
    await page.waitForSelector('#project-options:not([hidden])');
    await screenshot('project-picker-open-light.png');
    await page.keyboard.press('Escape');

    await page.locator('.metric-block[data-status-filter="ready-to-archive"]').click();
    await page.waitForSelector('.control-table-row[data-entity-id="archive-ready-theme"]');
    await screenshot('overview-ready-filtered-wide-light.png');
    await page.locator('.status-segments [data-status-filter="all"]').click();
    await page.waitForSelector('.execution-lanes');

    await page.locator('.proposal-lane-card[data-entity-id="modern-console"]').click();
    await page.waitForSelector('.task-execution');
    await screenshot('change-detail-wide-light.png');

    await page.setViewportSize({ width: 1180, height: 760 });
    await screenshot('change-detail-compact-light.png');

    await page.setViewportSize({ width: 820, height: 640 });
    await screenshot('change-detail-minimum-light.png');

    await page.locator('.back-button[data-route="overview"]').click();
    await screenshot('overview-minimum-light.png');

    await page.setViewportSize({ width: 1440, height: 930 });
    await page.locator('.primary-nav [data-route="archives"]').click();
    await page.waitForSelector('.document-row-shell');
    await screenshot('archives-wide-light.png');

    await page.locator('.primary-nav [data-route="overview"]').click();
    await page.locator('.proposal-lane-card[data-entity-id="modern-console"]').click();
    await page.locator('[data-panel="documents"]').click();
    await page.waitForSelector('.markdown-body');
    await uiHelpers.setTheme(page, 'dark');
    await screenshot('document-wide-dark.png');

    await uiHelpers.setTheme(page, 'light');
    await page.locator('#project-manage-button').click();
    await page.waitForSelector('#project-dialog[open]');
    await screenshot('project-manager-light.png', {
        mask: [page.locator('.project-registry-copy small')],
        maskColor: '#6b7280'
    });

    await page.keyboard.press('Escape');
});

test('能力详情使用主内容区并在配置下一并显示接入状态', async function () {
    await electronApp.evaluate(function (electron) {
        electron.ipcMain.removeHandler('agent-install:inspect');
        electron.ipcMain.handle('agent-install:inspect', function (_event, request) {
            return { ...request, branch: 'main', entries: [
                { id: 'cv-test1', ready: false, state: 'not-ready', readinessReason: '请先验证 CV 测试一服 MCP 连接' },
                { id: 'feishu', ready: true, state: 'not-installed' }
            ] };
        });
        electron.ipcMain.removeHandler('connections:status');
        electron.ipcMain.handle('connections:status', function (_event, request) {
            if (request.provider === 'cv-test1') {
                if ('host' in request) { throw new Error('预期项目级 CV MCP 请求'); }
                return { state: 'connected', connected: true, tokenSource: 'team', teamTokenAvailable: true, message: '团队访问令牌待验证' };
            }
            if ('host' in request) { throw new Error('预期项目级飞书文档请求'); }
            return {
                state: 'verified', connected: true, verifiedAt: '2026-11-26T04:10:00.000Z',
                scopes: ['docx:document', 'wiki:node:read', 'docs:document.comment:create'],
                redirectUri: 'http://127.0.0.1:47921/oauth/callback',
                message: '已成功读取指定飞书文档的基本信息。',
                oauthSettings: {
                    clientId: 'cli_localdocs', teamClientId: 'cli_teamdocs', clientIdSource: 'override',
                    clientIdWithSavedSecret: 'cli_localdocs', documentId: 'fixture-document'
                }
            };
        });
    });
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.locator('.primary-nav [data-route="binding"]').click();
    await page.getByRole('tab', { name: 'MCP', exact: true }).click();
    var capability = page.locator('[data-capability-id="cv-test1"]');
    await capability.locator('.cap-item-link').click();
    var detail = page.locator('.cap-panel');
    await expect(detail.getByRole('heading', { name: '连接设置' })).toBeVisible();
    var token = detail.getByLabel('访问令牌', { exact: true });
    await expect(token).toHaveAttribute('type', 'password');
    await expect(token).toHaveValue('');
    await expect(detail.getByText('团队预填', { exact: true })).toBeVisible();
    await expect(detail.getByRole('group', { name: '配置宿主', exact: true })).toHaveCount(0);
    await expect(detail.getByRole('button', { name: '验证连接', exact: true })).toBeEnabled();
    await expect(detail.getByRole('button', { name: '接入 Codex', exact: true })).toBeDisabled();
    await expect(page.getByRole('table', { name: '项目能力清单' })).toBeHidden();
    var geometry = await detail.evaluate(function (element) {
        var bounds = element.getBoundingClientRect();
        var pageWidth = element.closest('.cap-page').getBoundingClientRect().width;
        var setup = element.querySelector('.cap-settings-mount').getBoundingClientRect();
        var installation = element.querySelector('.cap-binding').getBoundingClientRect();
        return { widthRatio: bounds.width / pageWidth, setupBottom: setup.bottom, installationTop: installation.top };
    });
    expect(geometry.widthRatio).toBeGreaterThan(0.95);
    expect(geometry.installationTop).toBeGreaterThanOrEqual(geometry.setupBottom);
    await screenshot('project-capabilities-wide-light.png');

    await detail.getByRole('button', { name: '返回能力列表' }).click();
    await page.getByRole('tab', { name: 'Tools', exact: true }).click();
    await page.locator('[data-capability-id="feishu"] .cap-item-link').click();
    var settings = detail.getByRole('region', { name: '连接设置', exact: true });
    await expect(settings.getByText('已验证', { exact: true })).toBeVisible();
    await expect(settings.getByRole('textbox', { name: 'App ID', exact: true })).toHaveValue('cli_localdocs');
    await expect(settings.getByText('本机覆盖', { exact: true })).toBeVisible();
    var restoreClient = settings.getByRole('button', { name: '恢复 OAuth 客户端 ID 的团队预设' });
    await expect(restoreClient).toBeVisible();
    await expect(settings.getByRole('group', { name: '配置宿主', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: '验证文档访问', exact: true })).toHaveCount(1);
    await expect(detail.locator('.cap-host-row .primary-command')).toHaveCount(3);
    await expect(settings.getByText(/^已授权范围/)).toBeHidden();
    var wiki = detail.getByRole('region', { name: '飞书 Wiki', exact: true });
    await expect(wiki.getByRole('button', { name: '补充 Wiki 授权', exact: true })).toBeVisible();
    await expect(wiki.getByRole('button', { name: '验证并绑定', exact: true })).toBeDisabled();
    async function wikiLayoutFits() {
        return wiki.evaluate(function (section) {
            var connection = section.previousElementSibling.getBoundingClientRect();
            var setup = section.getBoundingClientRect();
            var hosts = section.closest('.cap-panel').querySelector('.cap-binding').getBoundingClientRect();
            var row = section.querySelector('.cap-wiki-form-row').getBoundingClientRect();
            var save = section.querySelector('button[type="submit"]').getBoundingClientRect();
            return section.scrollWidth <= section.clientWidth && connection.bottom < setup.top &&
                setup.bottom < hosts.top && save.right === row.right;
        });
    }
    async function connectionGeometry() {
        return settings.evaluate(function (element) {
            var fields = Array.from(element.querySelectorAll('.cap-connection-fields input'));
            var controls = Array.from(element.querySelectorAll('.cap-connection-actions button:not([hidden])'));
            var actions = element.querySelector('.cap-connection-actions');
            var row = controls.at(-1).getBoundingClientRect();
            return {
                rows: new Set(fields.map(function (input) { return input.getBoundingClientRect().top; })).size,
                rightGap: actions.getBoundingClientRect().right - row.right,
                noOverflow: element.scrollWidth <= element.clientWidth
            };
        });
    }
    expect(await connectionGeometry()).toEqual({ rows: 1, rightGap: 0, noOverflow: true });
    expect(await wikiLayoutFits()).toBe(true);
    await screenshot('feishu-connection-wide-light.png');
    await page.setViewportSize({ width: 820, height: 640 });
    await uiHelpers.setTheme(page, 'dark');
    expect(await connectionGeometry()).toEqual({ rows: 2, rightGap: 0, noOverflow: true });
    expect(await wikiLayoutFits()).toBe(true);
    await screenshot('feishu-connection-minimum-dark.png');
    await uiHelpers.assertNoPageOverflow(page, '窄窗口飞书文档 OAuth 客户端预设');
    await restoreClient.click();
    await expect(settings.getByRole('textbox', { name: 'App ID', exact: true })).toHaveValue('cli_teamdocs');
    await expect(settings.getByLabel('App Secret', { exact: true })).toHaveAttribute('required', '');
    await expect(settings.getByText('待保存', { exact: true })).toBeVisible();
});

test('飞书缺陷多宿主绑定及账号状态在明暗主题及窄窗口下可辨识', async function () {
    var catalog = await page.evaluate(async function () {
        var registry = await window.openSpecGUI.projects.list();
        return window.openSpecGUI.capabilities.list({ projectId: registry.activeProjectId, host: 'codex' });
    });
    await electronApp.evaluate(function (electron, catalog) {
        electron.ipcMain.removeHandler('capabilities:list');
        electron.ipcMain.handle('capabilities:list', function (_event, request) {
            var items = catalog.items.map(function (item) {
                var bound = item.id === 'feishu-defect-agent';
                return { ...item, effectiveVersion: bound ? item.latest : null };
            });
            return { ...catalog, items: items };
        });
        var defect = catalog.items.find(function (item) { return item.id === 'feishu-defect-agent'; });
        var fixtureVersion = '1.5.0';
        electron.ipcMain.removeHandler('agent-install:inspect');
        electron.ipcMain.handle('agent-install:inspect', function (_event, request) {
            var states = {
                codex: { state: 'verified', installedVersion: fixtureVersion },
                claude: { state: 'installed', installedVersion: '1.4.0', updateReasons: ['capability', 'configuration'] },
                dsh: { state: 'legacy', legacy: true }
            };
            return {
                ...request, branch: 'main',
                entries: [{ id: defect.id, name: defect.name, availableVersion: fixtureVersion, ready: true, ...states[request.host] }]
            };
        });
        var channel = 'capabilities:defect-config';
        var callbackUrl = 'https://example.com/oauth/feishu/callback';
        var projectLink = 'https://project.feishu.cn/fixture-space/overview';
        var accountChecks = 0;
        var responses = {
            'read-settings': {
                configured: true,
                projectLink: projectLink, teamProjectLink: projectLink, projectLinkOverridden: false,
                values: { host: 'project.feishu.cn', projectSpace: 'fixture-space', projectKey: 'fixture-project', workItemType: 'issue' }
            },
            'read-notification-settings': {
                appId: 'cli_fixture', hasSecret: true, callbackUrl: callbackUrl,
                teamDefaults: { appId: 'cli_fixture', callbackUrl: 'https://team.example.com/oauth/feishu/callback' },
                overrides: { appId: false, callbackUrl: true }
            },
            'check-project-account': {
                meegle: { state: 'login', message: '此站点需要本人登录。', action: 'authorize' }
            },
            'check-auth': {
                meegle: { state: 'verified', message: '已核验此站点的项目账号。缺陷空间权限在启动任务时核对。' },
                feishu: { state: 'verified', message: '已核验当前消息应用的飞书个人身份。' },
                notifications: { state: 'verified', message: '已通过飞书应用鉴权。' }
            }
        };
        electron.ipcMain.removeHandler(channel);
        electron.ipcMain.handle(channel, function (_event, request) {
            if (!Object.hasOwn(responses, request.action)) { throw new Error('Unexpected defect configuration action: ' + request.action); }
            if (request.action === 'check-auth' && ++accountChecks === 2) {
                return new Promise(function (resolve) {
                    globalThis.finishFixtureAccountCheck = function () { resolve(responses['check-auth']); };
                });
            }
            return responses[request.action];
        });
    }, catalog);

    await page.setViewportSize({ width: 1440, height: 930 });
    await page.locator('.primary-nav [data-route="binding"]').click();
    await page.locator('[data-capability-id="feishu-defect-agent"] .cap-item-link').click();
    var panel = page.locator('.cap-panel');
    var hosts = panel.locator('.cap-host-list');
    await expect(hosts.getByText('待接入', { exact: true })).toHaveCount(1);
    await expect(hosts.locator('.wb-status[data-status-tone="success"]')).toHaveText(['已接入', '已接入']);
    await expect(hosts.locator('.cap-installation-reminder')).toHaveText(['待验证']);
    await expect(hosts.getByRole('button', { name: /^接入 / })).toHaveCount(1);
    await expect(hosts.getByRole('button', { name: '更新', exact: true })).toHaveCount(1);
    await expect(hosts.getByRole('button', { name: '解除', exact: true })).toHaveCount(3);
    var hostColumns = await hosts.locator('.cap-binding-summary').evaluateAll(function (rows) {
        return rows.map(function (row) {
            var primary = row.querySelector('.cap-binding-actions .primary-command');
            return { columns: [
                row.querySelector('.cap-host-identity').getBoundingClientRect().left,
                row.querySelector('.cap-binding-install-state').getBoundingClientRect().left,
                row.querySelector('.cap-binding-version').getBoundingClientRect().left,
                row.querySelector('.cap-binding-actions .secondary-command').getBoundingClientRect().left
            ].map(Math.round), primary: primary && Math.round(primary.getBoundingClientRect().right) };
        });
    });
    expect(hostColumns.map(function (entry) { return entry.columns; })).toEqual(Array(3).fill(hostColumns[0].columns));
    expect(hostColumns[0].primary).toBeNull();
    expect(hostColumns[1].primary).toEqual(hostColumns[2].primary);
    await uiHelpers.assertTextFits(page, ['.cap-host-row strong', '.cap-host-row button'], '宽窗口宿主名称与操作');
    await expect(hosts.getByText('Codex', { exact: true })).toBeVisible();
    await expect(hosts.getByText('Claude Code', { exact: true })).toBeVisible();
    await expect(hosts.getByText('DeepSeek Harness', { exact: true })).toBeVisible();
    var accounts = panel.getByRole('region', { name: '账号与授权', exact: true });
    var project = panel.getByRole('region', { name: '项目配置', exact: true });
    var recipient = accounts.getByRole('region', { name: '收件人映射', exact: true });
    var projectControls = project.getByRole('textbox', { name: '飞书项目链接', exact: true })
        .or(project.getByRole('button', { name: /^(检查项目账号|查询项目|保存项目配置)$/ }));
    var accountControls = accounts.getByRole('textbox', { name: 'App ID', exact: true })
        .or(accounts.getByRole('button', { name: '保存飞书应用', exact: true }))
        .or(accounts.getByText('飞书个人身份', { exact: true }))
        .or(recipient.getByRole('textbox', { name: 'OAuth 回调地址', exact: true }));

    async function expectDependencyOrder(controls, labels) {
        var sequence = await controls.evaluateAll(function (elements) {
            return elements.map(function (element) {
                var bounds = element.getBoundingClientRect();
                var label = element.labels?.[0]?.textContent || element.textContent;
                return { label: label.trim(), top: bounds.top, right: bounds.right, bottom: bounds.bottom, left: bounds.left };
            });
        });
        expect(sequence.map(function (item) { return item.label; })).toEqual(labels);
        for (var index = 1; index < sequence.length; index++) {
            var previous = sequence[index - 1];
            var current = sequence[index];
            var followsVisually = current.top >= previous.bottom - 1 ||
                (current.left >= previous.right - 1 && current.bottom > previous.top && current.top < previous.bottom);
            expect(followsVisually, current.label + ' 排在 ' + previous.label + ' 之后').toBe(true);
        }
    }

    await expect(project.locator('.wb-status')).toHaveText('已核验');
    await expect(project.getByRole('textbox', { name: '飞书项目链接', exact: true })).toHaveValue('https://project.feishu.cn/fixture-space/overview');
    await expect(project.getByText('团队预设', { exact: true })).toBeVisible();
    await expect(accounts.locator('.wb-status')).toHaveText(['已核验', '已核验']);
    await expect(accounts.getByText('团队预设', { exact: true })).toBeVisible();
    await expect(recipient.getByText('本机覆盖', { exact: true })).toBeVisible();
    await expect(recipient.getByRole('textbox', { name: 'OAuth 回调地址', exact: true })).toHaveValue('https://example.com/oauth/feishu/callback');
    await expect(recipient.getByRole('button', { name: '恢复 OAuth 回调地址的团队预设' })).toBeVisible();
    await expect(recipient.getByText('待核验', { exact: true })).toHaveCount(0);
    await expect(recipient.getByRole('button', { name: '打开收件人绑定', exact: true })).toBeVisible();
    await expect(recipient.getByRole('button', { name: '导入已有绑定', exact: true })).toHaveCount(0);
    await expect(accounts.getByRole('textbox', { name: 'App ID', exact: true })).toHaveValue('cli_fixture');
    var projectOrder = ['飞书项目链接', '检查项目账号', '查询项目', '保存项目配置'];
    var accountOrder = ['App ID', '保存飞书应用', '飞书个人身份', 'OAuth 回调地址'];
    await expectDependencyOrder(projectControls, projectOrder);
    await expectDependencyOrder(accountControls, accountOrder);
    var credentials = accounts.locator('.df-credentials input');
    var credentialRows = await credentials.evaluateAll(function (inputs) {
        return inputs.map(function (input) {
            var rect = input.getBoundingClientRect();
            return { top: rect.top, height: rect.height };
        });
    });
    expect(credentialRows[1]).toEqual(credentialRows[0]);
    var wideProject = await project.boundingBox();
    var wideAccounts = await accounts.boundingBox();
    expect(wideAccounts.x).toBeGreaterThan(wideProject.x + wideProject.width);
    expect(Math.abs(wideAccounts.y - wideProject.y)).toBeLessThan(2);
    expect(Math.abs(wideAccounts.width - wideProject.width)).toBeLessThan(2);
    expect(Math.abs(wideAccounts.height - wideProject.height)).toBeLessThan(2);
    var accountStatusEdges = await accounts.locator('.wb-status').evaluateAll(function (statuses) {
        return statuses.map(function (status) { return Math.round(status.getBoundingClientRect().right); });
    });
    expect(accountStatusEdges).toEqual([accountStatusEdges[0], accountStatusEdges[0]]);
    var options = { stylePath: screenshotStyle };
    await screenshot('project-capability-three-hosts-wide-light.png');
    await expect(accounts).toHaveScreenshot('defect-account-status-wide-light.png', options);

    await uiHelpers.setTheme(page, 'dark');
    await expect(accounts).toHaveScreenshot('defect-account-status-wide-dark.png', options);

    await page.setViewportSize({ width: 820, height: 640 });
    var narrowProject = await project.boundingBox();
    var narrowAccounts = await accounts.boundingBox();
    expect(Math.abs(narrowAccounts.x - narrowProject.x)).toBeLessThan(2);
    expect(narrowAccounts.y).toBeGreaterThanOrEqual(narrowProject.y + narrowProject.height);
    await expectDependencyOrder(projectControls, projectOrder);
    await expectDependencyOrder(accountControls, accountOrder);
    await hosts.evaluate(function (element) { element.scrollIntoView({ block: 'center' }); });
    await page.mouse.move(0, 0);
    await expect(hosts).toHaveScreenshot('project-capability-three-hosts-minimum-dark.png', options);
    await uiHelpers.assertNoPageOverflow(page, '窄窗口飞书缺陷账号状态');
    await uiHelpers.assertTextFits(page, ['.cap-categories', '.cap-host-list', '.df-auth-heading', '.wb-status'], '窄窗口能力页签与宿主和账号状态');
    await uiHelpers.setTheme(page, 'light');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await accounts.getByRole('button', { name: '检查账号与权限' }).click();
    var pending = accounts.getByText('正在检查账号和本机设置…', { exact: true });
    await expect(pending).toBeVisible();
    await expect(pending).toHaveAttribute('data-status-tone', 'busy');
    var indicator = function (element) { return getComputedStyle(element, '::before').animationName; };
    expect(await pending.evaluate(indicator)).toBe('wb-status-spin');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await pending.evaluate(indicator)).toBe('none');
    await expect(pending).toBeVisible();
    await electronApp.evaluate(function () { globalThis.finishFixtureAccountCheck(); });
    await expect(pending).toBeHidden();

    await project.getByRole('textbox', { name: '飞书项目链接', exact: true }).focus();
    for (var label of projectOrder.slice(1)) {
        await page.keyboard.press('Tab');
        await expect(project.getByRole('button', { name: label, exact: true })).toBeFocused();
    }
    await accounts.getByRole('textbox', { name: 'App ID', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(accounts.getByLabel('App Secret', { exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(accounts.getByRole('button', { name: '保存飞书应用', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(recipient.getByRole('textbox', { name: 'OAuth 回调地址', exact: true })).toBeFocused();

    var projectLink = project.getByRole('textbox', { name: '飞书项目链接', exact: true });
    await projectLink.fill('https://meegle.com/fixture-space/overview');
    await accounts.getByRole('button', { name: '检查账号与权限', exact: true }).click();
    await expect(project.locator('.wb-status')).toHaveText('待登录');
    await expect(accounts.locator('.wb-status')).toHaveText(['已核验', '已核验']);
    await projectLink.focus();
    await page.keyboard.press('Tab');
    await expect(project.getByRole('button', { name: '恢复飞书项目链接的团队预设' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(project.getByRole('button', { name: '检查项目账号', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(project.getByRole('button', { name: '授权Meegle 项目账号', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(project.getByRole('button', { name: '查询项目', exact: true })).toBeFocused();
});
