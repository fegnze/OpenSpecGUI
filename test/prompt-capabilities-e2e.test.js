'use strict';

var assert = require('node:assert/strict');
var fs = require('node:fs/promises');
var path = require('node:path');
var test = require('node:test');
var ui = require('./ui-test-helpers');
var createUiFixture = require('./ui-fixture').createUiFixture;
var recordFileName = require('../src/core/capability-records').recordFileName;

var pilotId = 'openspec-driven-development';
var pilot = require('../src/capabilities/rules/openspec-driven-development/capability.json');

test('「Agent 配置」展示本机接入和能力状态矩阵，按记录更新状态并复制提示词', { timeout: 60000 }, async function () {
    var fixture = await createUiFixture();
    var launched;
    try {
        launched = await ui.launchWorkbench(fixture);
        var app = launched.electronApp;
        var page = launched.page;
        page.setDefaultTimeout(10000);
        await ui.addFixtureProjects(page, fixture);
        var home = path.join(fixture.root, '.agent-workbench');
        await page.locator('.sidebar [data-route="binding"]').click();
        await page.getByRole('heading', { name: 'Agent 配置', exact: true, level: 1 }).waitFor();
        var section = page.locator('.prompt-caps');
        var accessRows = section.locator('.prompt-caps-access .prompt-caps-host');
        await accessRows.first().waitFor();
        assert.equal(await accessRows.count(), 3);
        assert.equal(await accessRows.locator('[data-prompt-status="not-installed"]').count(), 3);

        // 能力按类型分页签，默认第一个类型；切到「基础规范」后显示试点能力。
        var kinds = section.locator('.prompt-caps-kinds [role="tab"]');
        await kinds.first().waitFor();
        assert.deepEqual((await kinds.allTextContents()).map(function (text) { return text.replace(/ \d+$/, ''); }), ['Skills', 'MCP', 'Tools', '基础规范']);
        assert.equal(await kinds.first().getAttribute('aria-selected'), 'true');
        assert.ok(await section.locator('[data-prompt-capability-id="feishu-defect-agent"]').count() === 1);
        assert.equal(await section.locator('[data-prompt-capability-id="' + pilotId + '"]').count(), 0);
        await section.locator('.prompt-caps-kinds [data-kind="rule"]').click();
        assert.equal(await section.locator('[data-prompt-capability-id="feishu-defect-agent"]').count(), 0);
        var row = section.locator('[data-prompt-capability-id="' + pilotId + '"]');
        await row.waitFor();
        assert.match(await row.textContent(), /常驻/);
        assert.match(await row.textContent(), /当前项目不适用/);
        assert.equal(await row.locator('[data-prompt-status="not-applicable"]').count(), 3);
        assert.match(await row.locator('[data-prompt-status="not-applicable"]').first().textContent(), /无需接入/);
        assert.equal(await page.locator('.cap-legacy-heading').count(), 0);

        // Agent 写入入口区块和记录后，已打开的页面自动按新记录判定。
        var codexContext = path.join(fixture.root, '.codex', 'AGENTS.md');
        await fs.mkdir(path.dirname(codexContext), { recursive: true });
        await fs.writeFile(codexContext, '# 我的规则\n\n<!-- agent-workbench:workbench-access:begin v=1.2.0 -->\n入口\n<!-- agent-workbench:workbench-access:end -->\n');
        await fs.writeFile(path.join(home, 'records', 'codex', recordFileName('workbench-access', { type: 'generic' })), JSON.stringify({
            schemaVersion: 1, capabilityId: 'workbench-access', capabilityVersion: '1.2.0', digest: JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8')).capabilities.find(function (item) { return item.id === 'workbench-access'; }).digest, host: 'codex',
            scope: { type: 'generic' }, operation: 'access', result: 'achieved',
            verification: [{ id: 'V1', target: 'T1', passed: true, evidence: '区块首行 v=1.2.0' }],
            placements: [{ type: 'context-block', path: '~/.codex/AGENTS.md', blockId: 'workbench-access' }],
            reportedAt: new Date().toISOString()
        }));
        // 不切换页面：工作台监听记录目录并自动刷新。
        await section.locator('.prompt-caps-access [data-host="codex"] [data-prompt-status="achieved"]').waitFor();
        assert.equal(await section.locator('.prompt-caps-access [data-host="claude"] [data-prompt-status="not-installed"]').count(), 1);

        // 详情展示目标状态、验证标准和各宿主操作；复制的提示词与主目录一致。
        await row.getByRole('button', { name: pilot.name, exact: true }).click();
        var detail = section.locator('.prompt-caps-detail');
        await detail.getByRole('heading', { name: pilot.name, exact: true }).waitFor();
        for (var target of pilot.targetStates) { await detail.getByText(target.description).waitFor(); }
        // 当前项目不在这项能力的作用范围内：各宿主显示无需接入，详情里不提供复制按钮。
        assert.equal(await detail.locator('[data-prompt-status="not-applicable"]').count(), 3);
        assert.equal(await detail.locator('.prompt-caps-actions button').count(), 0);
        // 通用能力在任何项目都适用：详情提供各宿主操作，复制的提示词与主目录一致。
        var generalName = '可移植的路径';
        await section.locator('.prompt-caps-table').getByRole('button', { name: generalName, exact: true }).click();
        await detail.getByRole('heading', { name: generalName, exact: true }).waitFor();
        var dshActions = detail.locator('[data-host="dsh"] .prompt-caps-actions');
        await dshActions.getByRole('button', { name: '复制接入提示词', exact: true }).click();
        await section.locator('.prompt-caps-feedback').getByText(/已复制 DeepSeek Harness 的接入提示词/).waitFor();
        var copied = await app.evaluate(function (api) { return api.clipboard.readText(); });
        var generalVersion = JSON.parse(await fs.readFile(path.join(home, 'catalog', 'index.json'), 'utf8')).capabilities.find(function (item) { return item.id === 'portable-paths'; }).version;
        var published = await fs.readFile(path.join(home, 'catalog', 'portable-paths', generalVersion, 'prompts', 'dsh', 'access.md'), 'utf8');
        assert.equal(copied, published);
        // 一键按钮是日常首选：蓝色主按钮，旁边不再有"不确定该点哪个"之类的前缀。
        var oneClickText = await section.locator('.prompt-caps-oneclick').textContent();
        assert.doesNotMatch(oneClickText, /不确定/);
        var oneClickBackground = await section.locator('.prompt-caps-oneclick-button').evaluate(function (node) { return getComputedStyle(node).backgroundColor; });
        assert.notEqual(oneClickBackground, await section.locator('.prompt-caps-access [data-host="codex"] .primary-command').evaluate(function (node) { return getComputedStyle(node).backgroundColor; }));
        // 一键接入 / 升级：复制的是主目录发布的全宿主提示词。
        await section.locator('.prompt-caps-oneclick [data-prompt-operation="all"]').click();
        await section.locator('.prompt-caps-feedback').getByText(/已复制一键接入 \/ 升级提示词/).waitFor();
        var allText = await app.evaluate(function (api) { return api.clipboard.readText(); });
        assert.equal(allText, await fs.readFile(path.join(home, 'catalog', 'sync', 'all.md'), 'utf8'));
        assert.match(allText, /一键接入 \/ 升级 Agent Workbench/);
        // 本机接入：接入与升级共用同一按钮位，提示词都包含同步当前项目的能力。
        var codexCard = section.locator('.prompt-caps-access [data-host="codex"]');
        var claudeCard = section.locator('.prompt-caps-access [data-host="claude"]');
        assert.equal(await codexCard.locator('[data-prompt-operation="upgrade"]').count(), 1);
        assert.equal(await codexCard.locator('[data-prompt-operation="access"]').count(), 0);
        assert.equal(await claudeCard.locator('[data-prompt-operation="access"]').count(), 1);
        assert.equal(await claudeCard.locator('[data-prompt-operation="upgrade"]').count(), 0);
        await codexCard.locator('[data-prompt-operation="upgrade"]').click();
        await section.locator('.prompt-caps-feedback').getByText(/已复制 Codex 的升级提示词/).waitFor();
        var upgradeText = await app.evaluate(function (api) { return api.clipboard.readText(); });
        assert.match(upgradeText, /# 同步当前项目的能力/);
        assert.equal(upgradeText, await fs.readFile(path.join(home, 'catalog', 'workbench-access', '1.2.0', 'prompts', 'codex', 'upgrade.md'), 'utf8'));
        var labels = await section.getByRole('button').allTextContents();
        // 只有一键接入 / 升级一个批量入口；不出现检查、安装、迁移类按钮。
        assert.deepEqual(labels.filter(function (label) { return /一键/.test(label); }), ['复制一键接入 / 升级提示词']);
        assert.ok(!labels.some(function (label) { return /检查|安装|迁移/.test(label); }), labels.join(','));
        // 建号 Skill 的详情展示随能力发布的环境清单（只读）。
        await section.locator('.prompt-caps-kinds [data-kind="skill"]').click();
        await section.locator('[data-prompt-capability-id="wtc-new-account"]').getByRole('button', { name: 'WTC Agent 建号', exact: true }).click();
        var envRow = section.locator('.prompt-caps-detail .prompt-caps-environments [data-environment="cv-test1"]');
        await envRow.waitFor();
        assert.match(await envRow.textContent(), /CV 测试一服.*cv.*启用.*cv-test1.*localhost:3307.*测试服.*276/);
        assert.equal(await section.locator('.prompt-caps-detail .prompt-caps-environments tbody tr').count(), 1);
        await page.screenshot({ path: path.join(ui.repositoryRoot, 'artifacts', 'agent-config-prompt-capabilities.png'), fullPage: true }).catch(function () {});
    } finally {
        if (launched) { await launched.electronApp.close(); }
        await fixture.cleanup();
    }
});