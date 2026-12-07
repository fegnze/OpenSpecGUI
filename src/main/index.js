'use strict';

var electron = require('electron');
var { installedDataPath } = require('./installed-skill-command.cjs');
var path = require('node:path');
var url = require('node:url');
var ProjectRegistry = require('./project-registry').ProjectRegistry;
var WorkbenchService = require('./workbench-service').WorkbenchService;
var createDefaultInitiativeRegistry = require('../core/initiative-providers').createDefaultInitiativeRegistry;
var registerIpc = require('./ipc').registerIpc;
var setupAppUpdates = require('./app-update').setupAppUpdates;
var PromptCapabilityService = require('./prompt-capability-service').PromptCapabilityService;
var EmbeddedInitiativeAppHost = require('./embedded-initiative-app-host').EmbeddedInitiativeAppHost;
var EmbeddedInitiativeAppProtocol = require('./embedded-initiative-app-protocol').EmbeddedInitiativeAppProtocol;
var INITIATIVE_APP_SCHEME = require('./embedded-initiative-app-protocol').SCHEME;

var app = electron.app;
var BrowserWindow = electron.BrowserWindow;
var clipboard = electron.clipboard;
var dialog = electron.dialog;
var ipcMain = electron.ipcMain;
var net = electron.net;
var protocol = electron.protocol;
var shell = electron.shell;
var appIconPath = path.resolve(__dirname, '..', '..', 'assets', 'app-icon.png');
var mainWindow = null;
var appUpdates = null;
var service = null;
var embeddedAppHost = null;
var backgroundUiTests = process.env.OPENSPEC_GUI_TEST_BACKGROUND === '1';
var uiReady = false;

// Electron 在主脚本加载后、ready 之前用 app.name 选择系统密钥库。沿用已发布的
// 身份读取旧授权，同时让新旧应用共用单实例锁、会话和项目数据。
var storageName = 'OpenSpec GUI';
var productName = require('../../package.json').productName;
app.setName(storageName);
var dataDirectory = process.env.OPENSPEC_GUI_USER_DATA
    ? path.resolve(process.env.OPENSPEC_GUI_USER_DATA) : path.join(app.getPath('appData'), storageName);
app.setPath('userData', dataDirectory);
app.setPath('sessionData', dataDirectory);
// 密钥库初始化后，先于 Electron 建立系统菜单时恢复可见名称。
app.prependOnceListener('will-finish-launching', function () {
    app.setName(productName);
    if (backgroundUiTests && process.platform === 'darwin') { app.setActivationPolicy('accessory'); }
});

protocol.registerSchemesAsPrivileged([{
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}, {
    scheme: INITIATIVE_APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true }
}]);

function isWithin(rootPath, targetPath) {
    var relative = path.relative(rootPath, targetPath);
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function registerAppProtocol() {
    var rendererRoot = path.resolve(__dirname, '..', 'renderer');
    protocol.handle('app', function (request) {
        var requestUrl = new URL(request.url);
        var requestedPath = decodeURIComponent(requestUrl.pathname || '/index.html');
        var relativePath = requestedPath === '/' ? 'index.html' : requestedPath.replace(/^\/+/, '');
        var target = path.resolve(rendererRoot, relativePath);
        if (requestUrl.host !== 'renderer' || !isWithin(rendererRoot, target)) {
            return new Response('Not found', { status: 404 });
        }
        return net.fetch(url.pathToFileURL(target).toString());
    });
}

function createWindow() {
    mainWindow = new BrowserWindow({
        title: productName,
        width: 1440,
        height: 930,
        minWidth: 820,
        minHeight: 640,
        icon: appIconPath,
        backgroundColor: '#eef1ef',
        show: false,
        focusable: !backgroundUiTests,
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload', 'index.js'),
            contextIsolation: true,
            sandbox: true,
            backgroundThrottling: !backgroundUiTests,
            nodeIntegration: false,
            webSecurity: true,
            allowRunningInsecureContent: false
        }
    });

    mainWindow.webContents.setWindowOpenHandler(function (details) {
        if (/^https:\/\//i.test(details.url)) {
            shell.openExternal(details.url);
        }
        return { action: 'deny' };
    });
    mainWindow.webContents.on('will-attach-webview', function (event) { event.preventDefault(); });
    mainWindow.webContents.on('will-navigate', function (event, destination) {
        if (!destination.startsWith('app://renderer/')) {
            event.preventDefault();
        }
    });
    if (!backgroundUiTests) {
        mainWindow.once('ready-to-show', function () { mainWindow.show(); });
    }
    mainWindow.on('close', function (event) {
        if (service && service.archiveService.busy) { event.preventDefault(); return; }
        if (service) { service.archiveService.invalidate(); }
        if (embeddedAppHost) { embeddedAppHost.dispose(); }
    });
    mainWindow.on('closed', function () { mainWindow = null; });
    mainWindow.loadURL('app://renderer/index.html');
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', function () {
        if (!mainWindow && uiReady) { createWindow(); }
        if (mainWindow && !backgroundUiTests) {
            if (mainWindow.isMinimized()) {
                mainWindow.restore();
            }
            mainWindow.show();
            mainWindow.focus();
        }
    });

    app.whenReady().then(async function () {
        registerAppProtocol();
        if (!backgroundUiTests && process.platform === 'darwin' && app.dock) {
            app.dock.setIcon(appIconPath);
        }
        electron.session.defaultSession.setPermissionCheckHandler(function () { return false; });
        electron.session.defaultSession.setPermissionRequestHandler(function (webContents, permission, callback) { callback(false); });
        var registry = new ProjectRegistry(path.join(app.getPath('userData'), 'projects.json'));
        service = new WorkbenchService(registry, {
            now: process.env.OPENSPEC_GUI_TEST_NOW || '',
            archiveOptions: { getArchivePolicy: function (root) {
                return require('./archive-binding-policy').readArchivePolicy(app.getPath('userData'), root);
            } },
            initiativeRegistry: createDefaultInitiativeRegistry(),
            cliOptions: {
                command: process.env.OPENSPEC_GUI_CLI || '',
                bundledCommand: process.resourcesPath ? path.join(process.resourcesPath, 'bin', process.platform === 'win32' ? 'openspec.cmd' : 'openspec') : ''
            }
        });
        await service.initialize();
        var embeddedProtocol = new EmbeddedInitiativeAppProtocol({ service: service, shell: shell });
        embeddedAppHost = new EmbeddedInitiativeAppHost({
            WebContentsView: electron.WebContentsView,
            session: electron.session,
            service: service,
            protocol: embeddedProtocol,
            windowProvider: function () { return mainWindow; }
        });
        service.options.onInvalidate = function () { embeddedAppHost.dispose(); };
        // 受控 Agent 归档入口：宿主中的 Agent 通过固定启动器调用工作台的归档预检与提交。
        if (!backgroundUiTests) {
            try { await new (require('./host-launcher').HostLauncher)(app.getPath('userData')).install(); }
            catch (error) { console.error('无法安装 Agent 归档入口', error.message); }
        }
        var installDataPath = installedDataPath();
        var promptCapabilities = new PromptCapabilityService(Object.assign({
            catalogRoot: path.resolve(__dirname, '../capabilities'),
            getActive: function () { return registry.getActive(); }
        }, process.env.OPENSPEC_GUI_WORKBENCH_HOME ? { home: path.resolve(process.env.OPENSPEC_GUI_WORKBENCH_HOME) } : {},
        process.env.OPENSPEC_GUI_HOST_HOME ? { homeDir: path.resolve(process.env.OPENSPEC_GUI_HOST_HOME) } : {}));
        // 每次启动（含整包更新后的首次启动）发布能力目录；失败时保留上一份主目录。
        promptCapabilities.publish();
        var stopRecordWatch = promptCapabilities.watchRecords(function () {
            if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.webContents.send('prompt-capabilities:changed'); }
        });
        app.once('will-quit', function () { stopRecordWatch(); });
        if (process.platform === 'darwin' && !backgroundUiTests) {
            // 先转存旧接入方式保存的 CV 令牌，再清除旧安装记录。
            try { await require('./legacy-credential-migration').migrateCvTeamToken({ installDataPath: installDataPath }); }
            catch (error) { console.error('无法转存旧的 CV 令牌', error.message); }
            try { await require('./gws-credential-migration').migrateGwsCredentials({ installDataPath: installDataPath }); }
            catch (error) { console.error('无法转存旧的 Google 授权', error.message); }
        }
        try {
            var promptIds = require('../capabilities/catalog.json')
                .filter(function (entry) { return entry.delivery === 'prompt' && !entry.keepInstallations; })
                .map(function (entry) { return entry.id; });
            await require('./legacy-installation-cleanup').purgeCapabilities([
                path.join(installDataPath, 'agent-installations'), path.join(app.getPath('userData'), 'agent-installations')], promptIds);
        } catch (error) { console.error('无法清理已迁移能力的旧安装记录', error.message); }
        registerIpc({
            appUpdates: function () { return appUpdates; },
            appVersion: app.getVersion(),
            ipcMain: ipcMain,
            dialog: dialog,
            clipboard: clipboard,
            service: service,
            embeddedAppHost: embeddedAppHost,
            promptCapabilities: promptCapabilities,
            windowProvider: function () { return mainWindow; }
        });
        uiReady = true;
        if (!mainWindow) { createWindow(); }
        appUpdates = setupAppUpdates({
            electron: electron,
            base: require('../../package.json').openspecGUIUpdateBaseURL,
            getWindow: function () { return mainWindow; },
            onState: function (state) {
                if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.webContents.send('app-update:changed', state); }
            },
            archiveBusy: function () { return service.archiveService.busy || service.archiveService.preparing > 0; }
        });

        app.on('before-quit', function (event) {
            if (service.archiveService.busy) {
                event.preventDefault();
                var pending = Array.from(service.archiveService.plans.values()).filter(function (entry) { return entry.promise; }).map(function (entry) { return entry.promise; });
                Promise.allSettled(pending).then(function () { app.quit(); });
            } else { service.archiveService.invalidate(); }
        });

        app.on('activate', function () {
            if (backgroundUiTests) { return; }
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });

    app.on('window-all-closed', function () {
        if (process.platform !== 'darwin') {
            app.quit();
        }
    });
}