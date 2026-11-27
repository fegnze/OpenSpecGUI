'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createUiFixture } = require('./ui-fixture');
const { launchWorkbench, addFixtureProjects, assertNoPageOverflow } = require('./ui-test-helpers');

test('能力详情共用一次完整更新，并在分支切换后重新核对状态', { timeout: 30000 }, async t => {
    const fixture = await createUiFixture();
    t.after(fixture.cleanup);
    const { page, electronApp } = await launchWorkbench(fixture);
    t.after(() => electronApp.close());
    await addFixtureProjects(page, fixture);
    const project = await page.evaluate(async () => {
        const registry = await window.openSpecGUI.projects.list();
        return registry.projects.find(project => project.id === registry.activeProjectId);
    });
    await electronApp.evaluate(({ ipcMain }) => {
        const item = { id: 'fixture-rule', name: '夹具规则', kind: 'rule', versions: [] };
        const fixtureState = { branch: 'main', applied: false, removed: false, recovery: false, claudeBound: false, claudeLegacy: false,
            claudeReused: false, retiredHosts: new Set(), writes: [] };
        globalThis.installationUiFixture = fixtureState;
        for (const channel of ['capabilities:list', 'agent-install:inspect', 'agent-install:preview', 'agent-install:apply']) {
            ipcMain.removeHandler(channel);
        }
        ipcMain.handle('capabilities:list', (_event, request) => {
            const bound = request.host === 'codex' || (request.host === 'claude' && fixtureState.claudeBound);
            return { items: [{ ...item, effectiveVersion: bound ? '2.0.0' : null }], appVersion: '0.8.1' };
        });
        ipcMain.handle('agent-install:inspect', (_event, request) => ({
            ...request, branch: fixtureState.branch,
            entries: (request.host === 'codex' ? [{
                ...item, installedVersion: fixtureState.removed ? undefined : (fixtureState.applied ? '2.0.0' : '1.0.0'),
                availableVersion: '2.0.0', ready: !fixtureState.recovery,
                recovery: fixtureState.recovery,
                state: fixtureState.removed ? 'available' : (fixtureState.branch === 'main' && !fixtureState.recovery ? 'installed' : 'drifted'),
                reason: fixtureState.branch === 'main' ? '' : '当前分支未包含已安装的规则区段。',
                updateReasons: fixtureState.applied ? [] : ['capability', 'configuration']
            }] : request.host === 'claude' ? [{
                ...item, availableVersion: '2.0.0', ready: !fixtureState.claudeReused,
                state: fixtureState.claudeReused ? 'reused' : 'available', legacy: fixtureState.claudeLegacy,
                reason: fixtureState.claudeReused ? '沿用当前工作树的项目 Skill。' : ''
            }] : [{ ...item, state: 'not-ready', ready: false }]).concat(fixtureState.retiredHosts.has(request.host) ? [{
                id: 'retired-rule', name: '旧版规则', type: 'rule', retired: true,
                installedVersion: '1.0.0', state: 'drifted', ready: false
            }] : [])
        }));
        ipcMain.handle('agent-install:preview', (_event, request) => {
            fixtureState.writes.push(request);
            if (request.action === 'recover') {
                return { id: 'recover-preview', recovery: true, files: [{ path: '/fixture/project/AGENTS.md', kind: '恢复原内容' }] };
            }
            if (request.action === 'remove') {
                if (request.capabilityId === 'retired-rule') {
                    return { id: 'retired-' + request.host, files: [{ path: '/fixture/project/AGENTS.md', kind: '移除' }] };
                }
                return { id: 'remove-preview', files: [{ path: '/fixture/project/AGENTS.md', kind: '移除' }] };
            }
            if (request.host === 'claude' && fixtureState.claudeReused) {
                return { id: 'reuse-preview', reused: true, files: [] };
            }
            return { id: 'update-preview', files: [{ path: '/fixture/project/AGENTS.md', kind: '覆盖', section: '工作树规则' }] };
        });
        ipcMain.handle('agent-install:apply', (_event, request) => {
            fixtureState.writes.push(request);
            if (request.planId === 'recover-preview') {
                fixtureState.recovery = false;
                return { recovered: true };
            }
            if (request.planId === 'reuse-preview') { return { ok: true, reused: true }; }
            if (request.planId === 'remove-preview') {
                fixtureState.removed = true;
                return { ok: true };
            }
            if (request.planId.startsWith('retired-')) {
                fixtureState.retiredHosts.delete(request.planId.slice('retired-'.length));
                return { ok: true };
            }
            fixtureState.applied = true;
        });
    });

    await page.locator('.sidebar [data-route="binding"]').click();
    await page.getByRole('tab', { name: '基础规范' }).click();
    await page.getByRole('button', { name: '夹具规则', exact: true }).click();
    const inspector = page.locator('.cap-panel .cap-host-row[data-host="codex"] [data-install-capability="fixture-rule"]');
    await page.locator('.cap-panel').getByRole('heading', { name: '接入状态', exact: true }).waitFor();
    await inspector.getByText('能力更新', { exact: true }).waitFor();
    await inspector.getByText('配置更新', { exact: true }).waitFor();
    assert.equal(await inspector.getByRole('button', { name: '更新', exact: true }).count(), 1);
    const dshInstall = page.getByRole('button', { name: '接入 DeepSeek Harness', exact: true });
    await dshInstall.waitFor();
    assert.equal(await dshInstall.isEnabled(), false);
    for (const width of [1440, 820]) {
        await page.setViewportSize({ width, height: 640 });
        const controls = await page.locator('.cap-host-row .cap-binding-actions').evaluateAll(rows => rows.map(row =>
            Array.from(row.querySelectorAll('button'), button => ({
                label: button.textContent,
                left: Math.round(button.getBoundingClientRect().left),
                right: Math.round(button.getBoundingClientRect().right)
            }))));
        assert.deepEqual(controls.map(row => row.map(button => button.label)), [['解除', '更新'], ['接入'], ['接入']]);
        assert.ok(controls[0][0].right < controls[0][1].left);
        const primary = controls.map(row => row.at(-1));
        assert.deepEqual(primary.map(button => button.left), primary.map(() => primary[0].left));
        assert.deepEqual(primary.map(button => button.right), primary.map(() => primary[0].right));
    }
    await page.setViewportSize({ width: 1440, height: 640 });
    await inspector.getByRole('button', { name: '更新', exact: true }).click();
    await inspector.getByText('/fixture/project/AGENTS.md', { exact: true }).waitFor();
    await inspector.getByText('· 工作树规则', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: '确认更新', exact: true }).click();
    await inspector.getByText('接入版本 2.0.0', { exact: true }).waitFor();
    assert.deepEqual(await electronApp.evaluate(() => globalThis.installationUiFixture.writes), [
        { projectId: project.id, host: 'codex', capabilityId: 'fixture-rule', action: 'update' },
        { projectId: project.id, planId: 'update-preview' }
    ]);

    await electronApp.evaluate(() => { globalThis.installationUiFixture.branch = 'topic'; });
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    await page.locator('.cap-checked-branch').getByText('topic', { exact: true }).waitFor({ state: 'attached' });
    await inspector.getByText('接入有变更', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: '更新', exact: true }).waitFor();
    await inspector.getByText('当前分支未包含已安装的规则区段。').waitFor();
    const capability = page.locator('.cap-table [data-capability-id="fixture-rule"]');
    assert.equal(await capability.getByText('Claude Code', { exact: true }).count(), 0);
    await electronApp.evaluate(() => {
        globalThis.installationUiFixture.branch = 'main';
        globalThis.installationUiFixture.claudeBound = true;
    });
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    await page.locator('.cap-checked-branch').getByText('main', { exact: true }).waitFor({ state: 'attached' });
    await inspector.locator('.wb-status[data-status-tone="success"]').getByText('已接入', { exact: true }).waitFor();
    await inspector.locator('.cap-installation-reminder').getByText('待验证', { exact: true }).waitFor();
    await capability.getByText('Claude Code', { exact: true }).waitFor({ state: 'attached' });
    assert.equal(await inspector.getByRole('button', { name: '更新', exact: true }).count(), 0);
    assert.equal((await electronApp.evaluate(() => globalThis.installationUiFixture.writes)).length, 2);

    await electronApp.evaluate(() => { globalThis.installationUiFixture.recovery = true; });
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    await inspector.getByRole('button', { name: '更新', exact: true }).click();
    await inspector.getByText('恢复原内容', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: '确认恢复', exact: true }).click();
    await inspector.getByText('已接入', { exact: true }).waitFor();
    assert.deepEqual((await electronApp.evaluate(() => globalThis.installationUiFixture.writes)).slice(2), [
        { projectId: project.id, host: 'codex', capabilityId: 'fixture-rule', action: 'recover' },
        { projectId: project.id, planId: 'recover-preview' }
    ]);
    const claude = page.locator('.cap-panel .cap-host-row[data-host="claude"]');
    const removeBinding = claude.getByRole('button', { name: '解除', exact: true });
    const install = claude.getByRole('button', { name: '接入 Claude Code', exact: true });
    await install.click();
    await claude.getByRole('button', { name: '确认接入', exact: true }).waitFor();
    await removeBinding.waitFor({ state: 'hidden' });
    await claude.getByRole('button', { name: '取消', exact: true }).click();
    await removeBinding.click();
    await claude.getByRole('button', { name: '确认解除', exact: true }).waitFor();
    await install.waitFor({ state: 'hidden' });
    await claude.getByRole('button', { name: '取消', exact: true }).click();
    await install.waitFor();
    await electronApp.evaluate(() => { globalThis.installationUiFixture.claudeLegacy = true; });
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    await claude.getByText('待接入', { exact: true }).waitFor();
    assert.equal(await install.count(), 1);
    assert.equal(await removeBinding.count(), 1);
    assert.equal(await claude.getByText('已绑定', { exact: true }).count(), 0);
    await claude.getByRole('button', { name: '接入 Claude Code', exact: true }).click();
    await claude.locator('.cap-installation-review').getByText('接入后，宿主可在工作台关闭时加载此能力。', { exact: false }).waitFor();
    await claude.getByRole('button', { name: '确认接入', exact: true }).waitFor();
    assert.deepEqual((await electronApp.evaluate(() => globalThis.installationUiFixture.writes)).at(-1), {
        projectId: project.id, host: 'claude', capabilityId: 'fixture-rule', action: 'install'
    });
    await claude.getByRole('button', { name: '取消', exact: true }).click();
    await electronApp.evaluate(() => { globalThis.installationUiFixture.claudeReused = true; });
    await claude.getByRole('button', { name: '接入 Claude Code', exact: true }).click();
    await claude.getByText('项目自带', { exact: true }).waitFor();
    await claude.getByRole('button', { name: '接入 Claude Code', exact: true }).waitFor({ state: 'hidden' });
    await claude.getByRole('button', { name: '解除', exact: true }).waitFor();
    assert.equal(await claude.getByRole('button', { name: '确认接入', exact: true }).count(), 0);
    await inspector.getByRole('button', { name: '解除', exact: true }).click();
    await inspector.getByText('/fixture/project/AGENTS.md', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: '确认解除', exact: true }).click();
    await inspector.getByText('未接入', { exact: true }).waitFor();
    await page.locator('.cap-host-row[data-host="codex"]').getByRole('button', { name: '解除', exact: true }).waitFor();
    assert.deepEqual((await electronApp.evaluate(() => globalThis.installationUiFixture.writes)).slice(-2), [
        { projectId: project.id, host: 'codex', capabilityId: 'fixture-rule', action: 'remove' },
        { projectId: project.id, planId: 'remove-preview' }
    ]);
    await page.setViewportSize({ width: 820, height: 640 });
    await assertNoPageOverflow(page, '项目宿主接入详情');
    await electronApp.evaluate(() => {
        globalThis.installationUiFixture.retiredHosts = new Set(['codex', 'dsh']);
    });
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    const retired = page.locator('.cap-table [data-capability-id="retired-rule"]');
    await retired.getByText('已下架', { exact: true }).waitFor({ state: 'attached' });
    await page.getByRole('button', { name: '返回能力列表' }).click();
    await retired.getByRole('button', { name: '旧版规则', exact: true }).click();
    const retiredPanel = page.locator('.cap-panel');
    await retiredPanel.getByRole('heading', { name: '已接入宿主', exact: true }).waitFor();
    assert.equal(await retiredPanel.locator('.cap-host-row').count(), 2);
    assert.deepEqual(await retiredPanel.locator('.cap-host-row button').allTextContents(), ['解除', '解除']);
    for (const host of ['codex', 'dsh']) {
        const row = retiredPanel.locator('.cap-host-row[data-host="' + host + '"]');
        await row.getByRole('button', { name: '解除', exact: true }).click();
        await row.getByRole('button', { name: '确认解除', exact: true }).click();
        await row.waitFor({ state: 'hidden' });
        if (host === 'codex') { await retired.getByText('DeepSeek Harness（已接入）', { exact: true }).waitFor({ state: 'attached' }); }
    }
    await retired.waitFor({ state: 'hidden' });
    await retiredPanel.waitFor({ state: 'hidden' });
    assert.deepEqual((await electronApp.evaluate(() => globalThis.installationUiFixture.writes)).slice(-4), [
        { projectId: project.id, host: 'codex', capabilityId: 'retired-rule', action: 'remove' },
        { projectId: project.id, planId: 'retired-codex' },
        { projectId: project.id, host: 'dsh', capabilityId: 'retired-rule', action: 'remove' },
        { projectId: project.id, planId: 'retired-dsh' }
    ]);
});
