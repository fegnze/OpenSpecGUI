'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const releaseFeed = require('./app-update-feed');
const { createProgressWindow } = require('./app-update-progress');

function megabytes(bytes) { return (bytes / 1024 / 1024).toFixed(1); }

/** 启动后首次检查的等待时间，以及之后的定时检查间隔。 */
const FIRST_CHECK_MS = 30 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** Squirrel 在发出 update-downloaded 之前验证安装包的代码签名。 */
function verifyNative(updater, fileUrl) {
    return new Promise((resolve, reject) => {
        function cleanup() {
            updater.off('update-downloaded', downloaded);
            updater.off('update-not-available', unavailable);
            updater.off('error', failed);
        }
        function downloaded() { cleanup(); resolve(true); }
        function unavailable() { cleanup(); resolve(false); }
        function failed(error) { cleanup(); reject(new Error('系统未接受更新包。' + error.message)); }
        updater.once('update-downloaded', downloaded);
        updater.once('update-not-available', unavailable);
        updater.once('error', failed);
        try {
            updater.setFeedURL({ url: fileUrl, serverType: 'default' });
            updater.checkForUpdates();
        } catch (error) { failed(error); }
    });
}

class AppUpdates {
    constructor(options) {
        this.o = options;
        this.pending = null;
        this.ready = null;
        this.release = null;
        this.deferred = null;
        this.interactive = false;
        this.installing = false;
        this.lastEmit = 0;
        this.prompting = null;
        this.state = { status: this.supported() ? 'idle' : 'unsupported', currentVersion: options.version };
        this.installError = error => {
            if (this.installing) {
                this.installing = false;
                this.ready = null;
                this.showProgress('close');
                this.setState({ status: 'error', message: '安装未完成：' + error.message });
                this.notify('安装未完成', '请重新检查更新。' + error.message).catch(() => {});
            }
        };
        options.updater.on('error', this.installError);
    }

    supported() { return Boolean(this.o.base && this.o.packaged); }

    /** 侧边栏等界面读取的更新状态。 */
    getState() { return { ...this.state }; }

    setState(next) {
        this.state = { ...next, currentVersion: this.o.version };
        this.lastEmit = Date.now();
        try { if (this.o.onState) { this.o.onState(this.getState()); } } catch { /* 界面通知失败不影响更新 */ }
    }

    /** 进度每个数据块都变化，向界面推送时按间隔节流。 */
    setProgressState(next) {
        if (Date.now() - this.lastEmit >= 150) { this.setState(next); }
        else { this.state = { ...next, currentVersion: this.o.version }; }
    }

    /** 进度窗口是可选的界面提示，出错不影响更新流程。 */
    showProgress(action, ...args) {
        try { const progress = this.o.progress; if (progress) { progress[action](...args); } } catch { /* 忽略界面错误 */ }
    }

    notify(message, detail, buttons = ['好']) {
        return this.o.show({ type: 'info', title: '工作台更新', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
    }

    /** 读取更新索引，不弹对话框。找到更新时记住它，状态为 available。 */
    async findRelease() {
        this.setState({ status: 'checking' });
        let release;
        try { release = await releaseFeed.checkFeed(this.o); }
        catch (error) { this.setState({ status: 'error', message: '检查更新失败：' + (error.message || '无法取得更新。') }); throw error; }
        this.release = release;
        if (!release) { this.setState({ status: 'current', checkedAt: Date.now() }); return null; }
        this.setState({ status: 'available', version: release.version, notes: release.notes, checkedAt: Date.now() });
        return release;
    }

    /** 下载、校验并让系统验证签名，期间显示进度窗口并更新状态。成功返回 true。 */
    async stageAndVerify(release) {
        const o = this.o;
        const dir = await fs.mkdtemp(path.join(o.temp, 'openspec-gui-update-'));
        const base = { version: release.version, notes: release.notes };
        this.showProgress('open', '正在更新到 ' + release.version);
        this.showProgress('update', '正在连接更新服务…', null);
        this.setState({ status: 'downloading', ...base, text: '正在连接更新服务…', fraction: null });
        try {
            const localFeed = await releaseFeed.stageRelease({ fetch: o.fetch, release, directory: dir, inspect: o.inspect, onProgress: event => {
                if (event.phase === 'download') {
                    const sizes = event.total ? megabytes(event.received) + ' / ' + megabytes(event.total) + ' MB' : megabytes(event.received) + ' MB';
                    const text = '正在下载更新包：' + sizes + (event.total ? '（' + Math.floor(event.received * 100 / event.total) + '%）' : '');
                    const fraction = event.total ? event.received / event.total : null;
                    this.showProgress('update', text, fraction);
                    this.setProgressState({ status: 'downloading', ...base, text, fraction });
                } else {
                    this.showProgress('update', '正在校验更新包的完整性和内容…', null);
                    this.setState({ status: 'downloading', ...base, text: '正在校验更新包的完整性和内容…', fraction: null });
                }
            } });
            this.showProgress('update', '正在由系统验证代码签名…', null);
            this.setState({ status: 'downloading', ...base, text: '正在由系统验证代码签名…', fraction: null });
            if (await verifyNative(o.updater, localFeed)) {
                this.ready = release;
                this.setState({ status: 'ready', ...base });
            } else {
                this.release = null;
                this.setState({ status: 'current', checkedAt: Date.now() });
            }
        } catch (error) {
            this.setState({ status: 'error', ...base, message: '更新未完成：' + (error.message || '无法下载更新。') });
            throw error;
        } finally { this.showProgress('close'); await fs.rm(dir, { recursive: true, force: true }); }
        return Boolean(this.ready);
    }

    /** 退出并安装已就绪的版本。归档进行中时不安装，返回 blocked。 */
    installNow() {
        const value = this.ready;
        if (!value) { return { blocked: false, missing: true }; }
        if (this.o.archiveBusy()) { return { blocked: true }; }
        this.installing = true;
        this.setState({ status: 'installing', version: value.version, notes: value.notes });
        // 退出重启前有几秒没有界面，用进度窗口说明正在安装。
        this.showProgress('open', '正在安装 ' + value.version);
        this.showProgress('update', '正在替换应用，完成后会自动重新启动…', null);
        try { this.o.updater.quitAndInstall(); }
        catch (error) {
            this.installing = false; this.ready = null; this.showProgress('close');
            this.setState({ status: 'error', message: '安装未完成：' + error.message });
            throw error;
        }
        return { blocked: false };
    }

    async confirmRestart() {
        const value = this.ready;
        const answer = await this.notify('版本 ' + value.version + ' 已下载并通过系统验证', (value.notes || '此版本没有附加说明。') +
            '\n\n重新启动应用后完成更新。可以现在重启，或稍后在侧边栏点击「重新启动并安装」，也会在下次退出应用时安装。', ['重新启动并安装', '稍后']);
        if (answer.response !== 0) { return; }
        if (this.installNow().blocked) {
            await this.notify('正在归档，暂时无法重启', '归档完成后，选择「检查更新…」即可安装已就绪的版本。');
        }
    }

    async run() {
        const o = this.o;
        if (!this.supported()) {
            if (this.interactive) {
                await this.notify('此版本未启用在线更新', '当前版本 ' + o.version + '。请使用团队提供的安装包。');
            }
            return;
        }
        if (this.ready) {
            if (this.interactive) { await this.confirmRestart(); }
            return;
        }
        const release = await this.findRelease();
        if (!release) {
            if (this.interactive) { await this.notify('当前已是最新版本', '已安装 ' + o.version + '。'); }
            return;
        }
        if (!this.interactive && this.deferred === release.version) { return; }
        const answer = await this.notify('可更新到 ' + release.version, release.notes || '此版本没有附加说明。', ['下载并验证', '稍后']);
        if (answer.response !== 0) { this.deferred = release.version; return; }
        this.interactive = true;
        if (await this.stageAndVerify(release)) { await this.confirmRestart(); }
        else { await this.notify('当前没有可安装的更新', '已安装 ' + o.version + '。'); }
    }

    check(manual) {
        if (this.installing) { return Promise.resolve(); }
        if (manual) { this.interactive = true; }
        if (!this.pending) {
            this.pending = this.run().catch(async error => {
                if (this.interactive) {
                    await this.notify('未能完成更新', (error.message || '无法取得更新。') + '\n\n可从应用菜单重新检查更新。');
                }
            }).finally(() => { this.pending = null; this.interactive = false; });
        }
        return this.pending;
    }

    /** 同一时间只做一件事；已有检查或下载在进行时直接返回当前状态。 */
    async exclusive(work) {
        if (this.pending || this.installing) { return this.getState(); }
        this.pending = (async () => { try { await work(); } catch { /* 错误已记入状态 */ } })()
            .finally(() => { this.pending = null; });
        await this.pending;
        return this.getState();
    }

    /** 侧边栏按钮：检查更新，不弹对话框。 */
    checkNow() {
        if (!this.supported() || this.ready) { return Promise.resolve(this.getState()); }
        return this.exclusive(() => this.findRelease());
    }

    /** 侧边栏按钮：下载已发现的更新并验证。 */
    async downloadNow() {
        if (this.state.status !== 'available' || !this.release) { return this.getState(); }
        const state = await this.exclusive(() => this.stageAndVerify(this.release));
        // 下载并验证完成后仍然明确弹窗提示重启；不等待对话框关闭，侧边栏先显示已就绪。
        if (state.status === 'ready' && !this.installing) { this.promptRestart(); }
        return state;
    }

    /** 弹出重启提示。同一时间只弹一个，选择稍后后侧边栏的按钮仍可安装。 */
    promptRestart() {
        if (this.prompting || !this.ready) { return this.prompting || Promise.resolve(); }
        this.prompting = this.confirmRestart().catch(() => {}).finally(() => { this.prompting = null; });
        return this.prompting;
    }

    /** 侧边栏按钮：重新启动并安装。归档进行中时在状态里说明，不安装。 */
    installFromButton() {
        if (this.state.status !== 'ready' || this.installing) { return this.getState(); }
        if (this.installNow().blocked) {
            this.setState({ ...this.state, message: '正在归档，归档完成后再点一次安装。' });
        }
        return this.getState();
    }
}

function setupAppUpdates({ electron, archiveBusy, base, getWindow = () => null, onState }) {
    if (process.platform !== 'darwin') { return; }
    const { app, autoUpdater, Menu, MenuItem, dialog, net } = electron;
    const updates = new AppUpdates({
        packaged: app.isPackaged, base, version: app.getVersion(), arch: process.arch,
        updater: autoUpdater, temp: app.getPath('temp'), archiveBusy, onState,
        progress: createProgressWindow({ electron, getParent: getWindow, enabled: () => process.env.OPENSPEC_GUI_TEST_BACKGROUND !== '1' }),
        fetch: (url, options) => net.fetch(url, options), show: options => dialog.showMessageBox(options)
    });
    const menu = Menu.getApplicationMenu() || Menu.buildFromTemplate([
        { role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }, { role: 'help' }
    ]);
    menu.items[0].submenu.insert(1, new MenuItem({ id: 'check-app-updates', label: '检查更新…', click: () => { updates.check(true); } }));
    Menu.setApplicationMenu(menu);
    if (app.isPackaged && base) {
        // 定时检查：启动后很快检查一次，之后每小时一次。结果同步到侧边栏，发现新版本时对每个版本只弹一次对话框。
        const check = () => { updates.check(false); };
        const first = setTimeout(check, FIRST_CHECK_MS);
        const interval = setInterval(check, CHECK_INTERVAL_MS);
        first.unref();
        interval.unref();
        app.once('will-quit', () => { clearTimeout(first); clearInterval(interval); });
    }
    return updates;
}

module.exports = { setupAppUpdates, AppUpdates, FIRST_CHECK_MS, CHECK_INTERVAL_MS };