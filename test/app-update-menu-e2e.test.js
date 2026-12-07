'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const ui = require('./ui-test-helpers');
const { createUiFixture } = require('./ui-fixture');

test('macOS 原生应用菜单可检查更新，并保留系统编辑与退出入口', { skip: process.platform !== 'darwin', timeout: 25000 }, async t => {
    const fixture = await createUiFixture();
    t.after(fixture.cleanup);
    const { electronApp: app } = await ui.launchWorkbench(fixture);
    t.after(() => app.close());
    const result = await app.evaluate(async electron => {
        const menu = electron.Menu.getApplicationMenu();
        const item = menu.getMenuItemById('check-app-updates');
        const names = menu.items.flatMap(group => group.submenu?.items.map(child => child.role) || []);
        const original = electron.dialog.showMessageBox;
        try {
            const dialog = new Promise(resolve => { electron.dialog.showMessageBox = async options => { resolve(options); return { response: 0 }; }; });
            item.click();
            return { label: item.label, options: await dialog, roles: names, version: electron.app.getVersion() };
        } finally { electron.dialog.showMessageBox = original; }
    });
    assert.equal(result.label, '检查更新…');
    assert.ok(result.roles.includes('copy') && result.roles.includes('quit'));
    assert.match(result.options.message, /未启用在线更新/);
    assert.ok(result.options.detail.includes(result.version));
});

test('真实 Squirrel 在本机接收已下载文件并拒绝损坏 ZIP', { skip: process.platform !== 'darwin', timeout: 25000 }, async t => {
    const fixture = await createUiFixture();
    t.after(fixture.cleanup);
    const { electronApp: app } = await ui.launchWorkbench(fixture);
    t.after(() => app.close());
    const result = await app.evaluate(async (electron, temp) => {
        const localRequire = process.getBuiltinModule('node:module').createRequire(electron.app.getAppPath() + '/package.json');
        const { AppUpdates } = localRequire('./src/main/app-update');
        const { createHash } = process.getBuiltinModule('node:crypto');
        const version = '99.0.0';
        const arch = process.arch;
        const base = 'https://release.example.test';
        const bytes = Buffer.from('deliberately invalid ZIP for native handoff verification');
        const release = { name: '临时测试', version, notes: '临时测试', pub_date: '2026-11-23T00:00:00Z', arch,
            url: base + '/darwin/' + arch + '/openspec-gui-' + version + '-darwin-' + arch + '.zip',
            sha256: createHash('sha256').update(bytes).digest('hex') };
        const dialogs = [];
        let observed = false;
        electron.autoUpdater.once('update-available', () => { observed = true; });
        const updates = new AppUpdates({
            packaged: true, version: '0.1.0', base, arch, temp, updater: electron.autoUpdater,
            inspect: async () => {}, archiveBusy: () => true,
            fetch: async url => new Response(url === release.url ? bytes : JSON.stringify({ currentRelease: version, releases: [{ version, updateTo: release }] })),
            show: async info => { dialogs.push(info); return { response: 0 }; }
        });
        await updates.check(true);
        return { observed, ready: updates.ready, last: dialogs.at(-1) };
    }, fixture.root);
    assert.equal(result.observed, true);
    assert.equal(result.ready, null);
    assert.match(result.last.detail, /系统未接受更新包/);
});

test('更新进度窗口在真实 Electron 中显示阶段文字和进度，关闭后销毁', { skip: process.platform !== 'darwin', timeout: 25000 }, async t => {
    const fixture = await createUiFixture();
    const { electronApp: app } = await ui.launchWorkbench(fixture);
    // 先关闭应用再清理临时用户目录，否则应用仍在写入时目录删除会失败。
    t.after(async () => { await app.close().catch(() => {}); await fixture.cleanup(); });
    const result = await app.evaluate(async electron => {
        const localRequire = process.getBuiltinModule('node:module').createRequire(electron.app.getAppPath() + '/package.json');
        const { createProgressWindow } = localRequire('./src/main/app-update-progress');
        const progress = createProgressWindow({ electron, enabled: () => true, throttleMs: 0 });
        const titles = () => electron.BrowserWindow.getAllWindows().map(window => window.getTitle());
        progress.open('正在更新到 9.9.9');
        progress.update('正在下载更新包：45.3 / 126.6 MB（35%）', 0.35);
        const child = electron.BrowserWindow.getAllWindows().find(window => window.getTitle() === '工作台更新');
        // 等页面加载并写入文字，负载高时不依赖固定延迟。
        const wait = async check => { for (let i = 0; i < 100; i++) { if (await check()) { return; } await new Promise(resolve => setTimeout(resolve, 50)); } };
        // 页面加载完成前 executeJavaScript 可能一直不返回，每次读取限时。
        const limited = promise => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(['', '']), 400))]);
        const reading = () => limited(child.webContents.executeJavaScript('[document.getElementById("t").textContent, document.getElementById("s").textContent, document.getElementById("b").value, document.getElementById("b").hasAttribute("value")]'));
        await wait(async () => (await reading().catch(() => ['', '']))[1] !== '');
        const read = await reading();
        const image = (await child.capturePage()).toPNG().toString('base64');
        progress.update('正在由系统验证代码签名…', null);
        await wait(async () => (await reading())[1] === '正在由系统验证代码签名…');
        const indeterminate = await child.webContents.executeJavaScript('document.getElementById("b").hasAttribute("value")');
        const open = titles().includes('工作台更新');
        progress.close();
        await wait(async () => !titles().includes('工作台更新'));
        return { read, image, indeterminate, open, closed: !titles().includes('工作台更新') };
    });
    assert.deepEqual(result.read, ['正在更新到 9.9.9', '正在下载更新包：45.3 / 126.6 MB（35%）', 0.35, true]);
    assert.equal(result.indeterminate, false);
    assert.equal(result.open, true);
    assert.equal(result.closed, true);
    await require('node:fs/promises').writeFile(require('node:path').join(ui.repositoryRoot, 'artifacts', 'update-progress-window.png'), Buffer.from(result.image, 'base64')).catch(function () {});
});

test('侧边栏底部显示应用更新状态和按钮，按状态分别检查、下载、安装', { skip: process.platform !== 'darwin', timeout: 40000 }, async t => {
    const fixture = await createUiFixture();
    t.after(fixture.cleanup);
    const { electronApp: app, page } = await ui.launchWorkbench(fixture);
    t.after(() => app.close());
    const send = state => app.evaluate((electron, value) => {
        electron.BrowserWindow.getAllWindows()[0].webContents.send('app-update:changed', value);
    }, state);
    const block = page.locator('#app-update');
    const button = page.locator('#app-update-button');
    const note = page.locator('#app-update-note');

    // 开发构建没有更新源：整个更新区不显示。
    await page.waitForFunction(() => window.OpenSpecAppUpdate !== undefined);
    await page.waitForTimeout(300);
    assert.equal(await block.isVisible(), false, '没有更新源的构建不显示更新区');

    // 按钮通过 IPC 调用主进程：记录调用并返回下一个状态。
    await app.evaluate(electron => {
        globalThis.__calls = [];
        for (const action of ['check', 'download', 'install']) {
            electron.ipcMain.removeHandler('app-update:' + action);
            electron.ipcMain.handle('app-update:' + action, () => { globalThis.__calls.push(action); return { status: 'checking', currentVersion: '0.9.0' }; });
        }
    });
    const calls = () => app.evaluate(() => globalThis.__calls.slice());

    await send({ status: 'idle', currentVersion: '0.9.0' });
    await block.waitFor();
    assert.equal(await page.locator('#app-update-version').textContent(), '版本 0.9.0');
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '检查更新');
    await button.click();
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '正在检查…');
    assert.equal(await button.isDisabled(), true);
    assert.deepEqual(await calls(), ['check']);

    await send({ status: 'current', currentVersion: '0.9.0', checkedAt: Date.now() });
    await page.waitForFunction(() => document.getElementById('app-update-version').textContent === '版本 0.9.0 · 已是最新');
    assert.equal(await note.isVisible(), false, '不显示检查时间、间隔等机制说明');

    await send({ status: 'available', currentVersion: '0.9.0', version: '0.9.1', notes: '修复问题' });
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '下载更新 0.9.1');
    assert.equal(await button.getAttribute('data-tone'), 'primary');
    assert.equal(await button.getAttribute('title'), '修复问题');
    await block.screenshot({ path: require('node:path').join(ui.repositoryRoot, 'artifacts', 'sidebar-update-available.png') }).catch(() => {});
    await button.click();
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '正在检查…');
    assert.deepEqual(await calls(), ['check', 'download']);

    await send({ status: 'downloading', currentVersion: '0.9.0', version: '0.9.1', text: '正在下载更新包：45.3 / 126.6 MB（35%）', fraction: 0.35 });
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '正在下载 35%');
    assert.equal(await button.isDisabled(), true);
    assert.equal(await button.evaluate(node => node.style.getPropertyValue('--progress')), '35%');
    assert.equal(await note.isVisible(), false, '下载中只显示按钮上的百分比');
    await block.screenshot({ path: require('node:path').join(ui.repositoryRoot, 'artifacts', 'sidebar-update-downloading.png') }).catch(() => {});

    await send({ status: 'ready', currentVersion: '0.9.0', version: '0.9.1' });
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '重新启动并安装 0.9.1');
    await button.click();
    assert.deepEqual(await calls(), ['check', 'download', 'install']);

    await send({ status: 'error', currentVersion: '0.9.0', message: '检查更新失败：网络已断开' });
    await page.waitForFunction(() => document.getElementById('app-update-button').textContent === '重试检查更新');
    assert.equal(await note.getAttribute('data-tone'), 'danger');
    assert.match(await note.textContent(), /网络已断开/);
});