'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { AppUpdates } = require('../src/main/app-update');
const { feedLocation, selectRelease, inspectBundle } = require('../src/main/app-update-feed');
const { createProgressWindow } = require('../src/main/app-update-progress');

const base = 'https://updates.example.test/team';
const arch = 'arm64';
const feed = feedLocation(base, arch);
const bytes = Buffer.from('isolated archive fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');

function manifest(version = '0.3.0', changes = {}) {
    const updateTo = {
        name: '工作台 ' + version, version, arch, sha256, notes: '更新了团队目录', pub_date: '2026-11-23T00:00:00Z',
        url: new URL('agent-workbench-' + version + '-darwin-arm64.zip', feed).href, ...changes
    };
    return { currentRelease: version, releases: [{ version, updateTo }] };
}

test('索引仅允许稳定发布目录中的匹配架构、版本和摘要', () => {
    assert.equal(feed.href, base + '/darwin/arm64/RELEASES.json');
    for (const url of ['http://updates.example.test', 'https://u:p@example.test/path', 'https://example.test/?token=x']) {
        assert.throws(() => feedLocation(url, arch));
    }
    assert.throws(() => feedLocation(base, 'ia32'));
    for (const changes of [{ url: 'https://other.example.test/z.zip' }, { arch: 'x64' }, { sha256: 'incomplete' }, { version: '0.5.0' }]) {
        assert.throws(() => selectRelease(manifest('0.3.0', changes), '0.2.0', arch, feed));
    }
    const duplicate = manifest();
    duplicate.releases.push(duplicate.releases[0]);
    assert.throws(() => selectRelease(duplicate, '0.2.0', arch, feed));
    assert.equal(selectRelease(manifest(), '0.3.0', arch, feed), null);
    assert.equal(selectRelease(manifest(), '0.10.0', arch, feed), null);
    assert.equal(selectRelease(manifest('0.10.0'), '0.3.0', arch, feed).version, '0.10.0');
    const legacy = manifest('0.7.0', { url: new URL('openspec-gui-0.7.0-darwin-arm64.zip', feed).href });
    assert.equal(selectRelease(legacy, '0.6.0', arch, feed).version, '0.7.0');
    assert.equal(selectRelease(legacy, '0.8.0', arch, feed), null);
});

async function fixture(t) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'app-update-test-'));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const state = { index: manifest(), bytes, dialogs: [], fetches: [], native: 0, installs: 0, busy: false };
    const updater = new EventEmitter();
    updater.setFeedURL = options => { assert.equal(options.serverType, 'default'); state.feed = fileURLToPath(options.url); };
    updater.checkForUpdates = () => {
        state.native++;
        fs.readFile(state.feed, 'utf8').then(async text => {
            const zip = fileURLToPath(JSON.parse(text).url);
            assert.deepEqual(await fs.readFile(zip), bytes);
            if (state.signatureError) { updater.emit('error', new Error('代码签名无效')); }
            else { updater.emit('update-downloaded'); }
        }).catch(error => updater.emit('error', error));
    };
    updater.quitAndInstall = () => { state.installs++; };
    const options = {
        base, arch, temp, updater, version: '0.2.0', packaged: true, archiveBusy: () => state.busy,
        async fetch(url, request) {
            state.fetches.push(url);
            assert.equal(request.redirect, 'error');
            if (state.offline) { throw new Error('网络已断开'); }
            if (url !== feed.href && state.contentLength) { return new Response(state.bytes, { headers: { 'content-length': String(state.bytes.length) } }); }
            return new Response(url === feed.href ? JSON.stringify(state.index) : state.bytes);
        },
        async inspect(file, release) { assert.deepEqual(await fs.readFile(file), bytes); assert.equal(release.arch, arch); },
        async show(options) {
            state.dialogs.push(options);
            return { response: state.choice?.(options) ?? 0 };
        }
    };
    return { options, state, temp, service: new AppUpdates(options) };
}

test('未配置发行版和最新版本在后台保持安静，手动检查显示当前版本', async t => {
    const { service, options, state } = await fixture(t);
    options.base = '';
    await service.check(false);
    assert.equal(state.dialogs.length, 0);
    await service.check(true);
    assert.match(state.dialogs.at(-1).message, /未启用/);
    assert.deepEqual(state.fetches, []);
    options.base = base;
    state.index = manifest('0.2.0');
    await service.check(true);
    assert.match(state.dialogs.at(-1).message, /最新/);
    assert.deepEqual(state.fetches, [feed.href]);
});

test('后台与手动检查合并，失败保留当前版本，重试校验同一 ZIP 后按归档状态重启', async t => {
    const { service, state, temp } = await fixture(t);
    state.offline = true;
    await service.check(true);
    assert.match(state.dialogs.at(-1).detail, /网络/);
    state.offline = false;
    state.bytes = Buffer.from('damaged');
    const a = service.check(false);
    const b = service.check(true);
    assert.equal(a, b);
    await a;
    assert.match(state.dialogs.at(-1).detail, /SHA-256/);
    assert.equal(state.native, 0);
    assert.deepEqual(await fs.readdir(temp), []);
    state.bytes = bytes;
    state.signatureError = true;
    await service.check(true);
    assert.match(state.dialogs.at(-1).detail, /签名/);
    assert.equal(state.installs, 0);
    assert.deepEqual(await fs.readdir(temp), []);
    state.signatureError = false;
    state.busy = true;
    await service.check(true);
    assert.match(state.dialogs.at(-1).message, /归档/);
    assert.equal(state.installs, 0);
    assert.deepEqual(await fs.readdir(temp), []);
    const requests = state.fetches.length;
    state.busy = false;
    await service.check(true);
    assert.equal(state.fetches.length, requests);
    assert.equal(state.installs, 1);
});

test('推迟下载仅在手动重查或下一版本再显示，稍后重启不会主动退出', async t => {
    const { service, state } = await fixture(t);
    state.choice = () => 1;
    await service.check(false);
    await service.check(false);
    assert.equal(state.dialogs.length, 1);
    assert.equal(state.native, 0);
    state.choice = prompt => prompt.message.startsWith('可更新') ? 0 : 1;
    await service.check(true);
    assert.equal(state.native, 1);
    assert.equal(state.installs, 0);
    assert.ok(state.dialogs.at(-1).detail.includes('更新了团队目录'));
});

test('macOS 校验新旧品牌 ZIP 中的应用名称、版本和架构', { skip: process.platform !== 'darwin' }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-info-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const binary = Buffer.alloc(64);
    binary.writeUInt32LE(0xfeedfacf);
    binary.writeUInt32LE(0x0100000c, 4);
    for (const [slug, product] of [['agent-workbench', 'Agent Workbench'], ['openspec-gui', 'OpenSpec GUI']]) {
        const contents = path.join(dir, product + '.app', 'Contents');
        await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
        await fs.writeFile(path.join(contents, 'Info.plist'), JSON.stringify({
            CFBundleIdentifier: 'dev.openspec.gui', CFBundleShortVersionString: '0.8.0', CFBundleExecutable: product
        }));
        await fs.writeFile(path.join(contents, 'MacOS', product), binary);
        const zip = path.join(dir, slug + '.zip');
        execFileSync('/usr/bin/zip', ['-q', '-r', zip, product + '.app'], { cwd: dir });
        async function check(version, arch, name = slug) {
            const staged = await fs.mkdtemp(path.join(dir, 'stage-'));
            const file = path.join(staged, 'update.zip');
            await fs.copyFile(zip, file);
            const url = new URL(name + '-' + version + '-darwin-' + arch + '.zip', feed).href;
            await inspectBundle(file, { version, arch, url });
        }
        await check('0.8.0', 'arm64');
        await assert.rejects(check('0.8.0', 'x64'), /架构/);
        await assert.rejects(check('0.7.0', 'arm64'), /版本/);
        await assert.rejects(check('0.8.0', 'arm64', 'other-product'), /名称/);
        await assert.rejects(check('0.8.0', 'arm64', slug === 'openspec-gui' ? 'agent-workbench' : 'openspec-gui'), /Info.plist/);
    }
});

function recorder() {
    const calls = [];
    return { calls, open: (...args) => calls.push(['open', ...args]), update: (...args) => calls.push(['update', ...args]), close: () => calls.push(['close']) };
}

test('下载、校验、系统验证和安装各阶段都有进度提示，结束后关闭', async t => {
    const { service, options, state } = await fixture(t);
    const progress = options.progress = recorder();
    state.contentLength = true;
    await service.check(true);
    const names = progress.calls.map(call => call[0]);
    assert.equal(names[0], 'open');
    assert.match(progress.calls[0][1], /正在更新到 0\.3\.0/);
    const closeIndex = progress.calls.findIndex(call => call[0] === 'close');
    const texts = progress.calls.slice(0, closeIndex).filter(call => call[0] === 'update').map(call => call[1]);
    assert.ok(texts.some(text => /正在下载更新包：.*MB（100%）/.test(text)), texts.join('|'));
    assert.ok(texts.some(text => /校验更新包/.test(text)));
    assert.equal(texts.at(-1), '正在由系统验证代码签名…');
    const closeAt = names.indexOf('close');
    assert.ok(closeAt > names.lastIndexOf('update', closeAt - 1) && closeAt < names.length - 1, '先关闭下载进度，再询问重启');
    const download = progress.calls.find(call => call[0] === 'update' && /下载/.test(call[1]));
    assert.equal(download[2], 1);
    // 确认重启时再显示安装进度。
    assert.deepEqual(progress.calls.slice(closeAt + 1).map(call => call[0]), ['open', 'update']);
    assert.match(progress.calls.at(-2)[1], /正在安装 0\.3\.0/);
    assert.match(progress.calls.at(-1)[1], /自动重新启动/);
    assert.equal(state.installs, 1);
});

test('服务端不给内容长度时只显示已下载大小；下载失败、校验失败也会关闭进度窗口', async t => {
    const { service, options, state } = await fixture(t);
    const progress = options.progress = recorder();
    await service.check(true);
    assert.ok(progress.calls.some(call => call[0] === 'update' && /^正在下载更新包：[\d.]+ MB$/.test(call[1]) && call[2] === null), JSON.stringify(progress.calls));
    progress.calls.length = 0;
    state.bytes = Buffer.from('damaged');
    state.offline = false;
    service.ready = null;
    service.installing = false;
    await service.check(true);
    assert.match(state.dialogs.at(-1).detail, /SHA-256/);
    assert.equal(progress.calls.at(-1)[0], 'close');
    assert.equal(progress.calls.filter(call => call[0] === 'open').length, progress.calls.filter(call => call[0] === 'close').length);
});

test('进度窗口出错不影响更新流程', async t => {
    const { service, options, state } = await fixture(t);
    options.progress = { open() { throw new Error('窗口创建失败'); }, update() { throw new Error('x'); }, close() { throw new Error('y'); } };
    await service.check(true);
    assert.equal(state.installs, 1);
});

class FakeWindow {
    static all = [];
    constructor(options) {
        this.options = options; this.scripts = []; this.destroyed = false; this.shown = false; this.progress = [];
        this.webContents = { on() {}, setWindowOpenHandler() {}, executeJavaScript: async script => { this.scripts.push(script); } };
        FakeWindow.all.push(this);
    }
    setMenuBarVisibility() {}
    async loadURL(url) { this.url = url; }
    show() { this.shown = true; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    setProgressBar(value) { this.progress.push(value); }
}

test('进度窗口：固定页面、文字以 textContent 写入、按间隔节流，关闭时销毁并清除 Dock 进度', async t => {
    FakeWindow.all = [];
    const parent = new FakeWindow({});
    let time = 0;
    const window = createProgressWindow({ electron: { BrowserWindow: FakeWindow }, getParent: () => parent, throttleMs: 100, now: () => time });
    window.open('正在更新到 1.0.0');
    const child = FakeWindow.all.at(-1);
    assert.equal(child.options.closable, false);
    assert.equal(child.options.parent, parent);
    assert.equal(child.options.webPreferences.nodeIntegration, false);
    assert.equal(child.options.webPreferences.sandbox, true);
    assert.match(decodeURIComponent(child.url), /Content-Security-Policy/);
    window.update('正在下载 "危险" </script>', 0.1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(child.shown, true);
    const first = child.scripts.at(-1);
    assert.match(first, /textContent="正在下载 \\"危险\\" <\/script>"/);
    assert.match(first, /b\.value=0\.1;/);
    const written = child.scripts.length;
    time = 10; window.update('正在下载 "危险" </script>', 0.2);
    time = 20; window.update('正在下载 "危险" </script>', 0.3);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(child.scripts.length, written, '同一文字的快速更新被节流');
    time = 200; window.update('正在下载 "危险" </script>', 0.5);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(child.scripts.length, written + 1);
    window.update('正在校验', null);
    await new Promise(resolve => setImmediate(resolve));
    assert.match(child.scripts.at(-1), /removeAttribute\("value"\)/);
    assert.ok(parent.progress.includes(0.5) && parent.progress.at(-1) === -1);
    window.close();
    assert.equal(child.destroyed, true);
    assert.equal(parent.progress.at(-1), -1);
    assert.equal(window.active, false);
    window.update('关闭后的更新被忽略', 0.9);
    assert.equal(FakeWindow.all.length, 2);
});

test('进度窗口在界面测试的后台模式下不创建窗口', () => {
    FakeWindow.all = [];
    const window = createProgressWindow({ electron: { BrowserWindow: FakeWindow }, enabled: () => false });
    window.open('x'); window.update('y', 0.5); window.close();
    assert.equal(FakeWindow.all.length, 0);
});

function stateRecorder(options) {
    const states = [];
    options.onState = state => states.push(state);
    return states;
}

test('更新状态：未启用在线更新时为 unsupported，检查、发现、下载、就绪依次推送，按钮操作不弹对话框', async t => {
    const { service, options, state } = await fixture(t);
    assert.equal(service.getState().status, 'idle');
    const states = stateRecorder(options);
    state.contentLength = true;
    state.choice = () => 1; // 下载完成后弹出的重启提示选择稍后
    const checked = await service.checkNow();
    assert.deepEqual(states.map(item => item.status), ['checking', 'available']);
    assert.equal(checked.status, 'available');
    assert.equal(checked.version, '0.3.0');
    assert.equal(checked.notes, '更新了团队目录');
    assert.equal(checked.currentVersion, '0.2.0');
    const downloaded = await service.downloadNow();
    assert.equal(downloaded.status, 'ready');
    const sequence = states.map(item => item.status);
    assert.deepEqual(sequence.slice(0, 2), ['checking', 'available']);
    assert.ok(sequence.includes('downloading'));
    assert.equal(sequence.at(-1), 'ready');
    const downloading = states.filter(item => item.status === 'downloading');
    // 下载进度向界面推送按间隔节流，关键阶段（校验、系统验证）一定推送。
    assert.ok(downloading.some(item => /校验更新包/.test(item.text)));
    assert.ok(downloading.some(item => /系统验证代码签名/.test(item.text)));
    await service.prompting;
    // 检查和下载过程没有对话框；下载并验证完成后只弹出一次重启提示。
    assert.deepEqual(state.dialogs.map(item => item.message), ['版本 0.3.0 已下载并通过系统验证']);
    assert.deepEqual(state.dialogs[0].buttons, ['重新启动并安装', '稍后']);
    assert.equal(state.installs, 0);
    const installing = service.installFromButton();
    assert.equal(installing.status, 'installing');
    assert.equal(state.installs, 1);
});

test('更新状态：未启用在线更新、已是最新、检查失败、重复点击和下载失败', async t => {
    const { service, options, state } = await fixture(t);
    options.base = '';
    assert.equal(service.supported(), false);
    assert.equal((await service.checkNow()).status, 'idle', '未启用时不发起检查');
    options.base = base;
    state.index = manifest('0.2.0');
    assert.equal((await service.checkNow()).status, 'current');
    state.offline = true;
    const failed = await service.checkNow();
    assert.equal(failed.status, 'error');
    assert.match(failed.message, /检查更新失败.*网络/);
    state.offline = false;
    state.index = manifest();
    // 并发的两次点击只检查一次。
    const before = state.fetches.length;
    const [first, second] = await Promise.all([service.checkNow(), service.checkNow()]);
    assert.equal(state.fetches.length, before + 1);
    assert.equal(second.status === 'available' || second.status === 'checking', true);
    assert.equal(first.status, 'available');
    // 没有可下载的更新时点击下载不做任何事。
    const idle = await fixture(t);
    assert.equal((await idle.service.downloadNow()).status, 'idle');
    // 下载内容被篡改：状态为 error，之后可以重新检查。
    state.bytes = Buffer.from('damaged');
    const broken = await service.downloadNow();
    assert.equal(broken.status, 'error');
    assert.match(broken.message, /更新未完成.*SHA-256/);
    state.bytes = bytes;
    assert.equal((await service.checkNow()).status, 'available');
});

test('更新状态：归档进行中时不安装并在状态里说明，归档结束后可安装；状态推送出错不影响更新', async t => {
    const { service, options, state } = await fixture(t);
    options.onState = () => { throw new Error('窗口已关闭'); };
    state.choice = () => 1;
    await service.checkNow();
    await service.downloadNow();
    await service.prompting;
    assert.equal(service.getState().status, 'ready');
    state.busy = true;
    const blocked = service.installFromButton();
    assert.equal(blocked.status, 'ready');
    assert.match(blocked.message, /归档/);
    assert.equal(state.installs, 0);
    state.busy = false;
    assert.equal(service.installFromButton().status, 'installing');
    assert.equal(state.installs, 1);
});

test('菜单和后台的对话框流程同样更新状态，稍后之后仍可从状态里下载', async t => {
    const { service, options, state } = await fixture(t);
    const states = stateRecorder(options);
    state.choice = request => (request.buttons.includes('下载并验证') ? 1 : 0);
    await service.check(false);
    assert.equal(service.getState().status, 'available');
    assert.equal(service.getState().version, '0.3.0');
    state.choice = undefined;
    const after = await service.downloadNow();
    assert.equal(after.status, 'ready');
    assert.ok(states.some(item => item.status === 'downloading'));
});

test('侧边栏下载完成后弹出重启提示：选择重启则安装，选择稍后保持已就绪，归档进行中不安装', async t => {
    const { service, state } = await fixture(t);
    state.choice = () => 0;
    await service.checkNow();
    const result = await service.downloadNow();
    assert.equal(result.status, 'ready', '先返回已就绪状态，不等待对话框');
    await service.prompting;
    assert.equal(state.dialogs.length, 1);
    assert.match(state.dialogs[0].detail, /重新启动应用后完成更新/);
    assert.equal(state.installs, 1, '选择重启后安装');

    const later = await fixture(t);
    later.state.choice = () => 1;
    await later.service.checkNow();
    await later.service.downloadNow();
    await later.service.prompting;
    assert.equal(later.service.getState().status, 'ready');
    assert.equal(later.state.installs, 0);
    assert.equal(later.service.installFromButton().status, 'installing', '稍后之后仍可从侧边栏安装');

    const busy = await fixture(t);
    busy.state.choice = () => 0;
    busy.state.busy = true;
    await busy.service.checkNow();
    await busy.service.downloadNow();
    await busy.service.prompting;
    assert.equal(busy.state.installs, 0);
    assert.match(busy.state.dialogs.at(-1).message, /归档/);
});

test('定时检查：启动后 30 秒检查一次，之后每小时一次，结果同步状态；对话框每个版本只弹一次', async t => {
    const { setupAppUpdates, FIRST_CHECK_MS, CHECK_INTERVAL_MS } = require('../src/main/app-update');
    assert.equal(FIRST_CHECK_MS, 30 * 1000);
    assert.equal(CHECK_INTERVAL_MS, 60 * 60 * 1000);
    if (process.platform !== 'darwin') { return; }
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const fetches = [];
    const dialogs = [];
    const states = [];
    const updater = new EventEmitter();
    const feedUrl = feedLocation(base, process.arch);
    const menu = { items: [{ submenu: { insert() {} } }] };
    const electron = {
        app: { isPackaged: true, getVersion: () => '0.2.0', getPath: () => os.tmpdir(), once() {} },
        autoUpdater: updater,
        Menu: { getApplicationMenu: () => menu, setApplicationMenu() {}, buildFromTemplate: () => menu },
        MenuItem: class { constructor(options) { Object.assign(this, options); } },
        dialog: { showMessageBox: async options => { dialogs.push(options); return { response: 1 }; } },
        net: { fetch: async url => { fetches.push(url); return new Response(JSON.stringify({ currentRelease: '0.3.0', releases: [{ version: '0.3.0', updateTo: {
            name: 'x', version: '0.3.0', arch: process.arch, sha256, notes: '说明', pub_date: '2026-12-01T00:00:00Z',
            url: new URL('agent-workbench-0.3.0-darwin-' + process.arch + '.zip', feedUrl).href } }] })); } },
        BrowserWindow: class {}
    };
    const updates = setupAppUpdates({ electron, base, archiveBusy: () => false, onState: state => states.push(state.status) });
    const tick = async ms => { t.mock.timers.tick(ms); for (let i = 0; i < 20; i++) { await new Promise(resolve => setImmediate(resolve)); } };
    assert.equal(fetches.length, 0);
    await tick(FIRST_CHECK_MS);
    assert.equal(fetches.length, 1, '启动后首次检查');
    assert.equal(updates.getState().status, 'available');
    assert.equal(dialogs.length, 1);
    await tick(CHECK_INTERVAL_MS);
    assert.equal(fetches.length, 2, '每小时检查');
    assert.equal(updates.getState().status, 'available', '稍后之后侧边栏仍显示有新版本');
    assert.equal(dialogs.length, 1, '同一版本不再重复弹窗');
    for (let hour = 0; hour < 3; hour++) { await tick(CHECK_INTERVAL_MS); }
    assert.equal(fetches.length, 5);
    assert.equal(dialogs.length, 1);
    assert.ok(states.includes('checking') && states.includes('available'));
    assert.ok(updates.getState().checkedAt > 0);
});