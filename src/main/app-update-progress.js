'use strict';

/**
 * 更新过程中的进度窗口：下载、校验、系统验证签名和安装之间没有对话框，用这个小窗口说明正在做什么。
 * 窗口只显示固定页面，文字通过 executeJavaScript 以 textContent 写入，不加载远程内容、不允许导航。
 */

const PAGE = '<!doctype html><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<style>:root{color-scheme:light dark}body{font:13px -apple-system,system-ui,sans-serif;margin:0;padding:22px 24px;-webkit-user-select:none;cursor:default}' +
    'h1{font-size:14px;margin:0 0 6px}p{margin:0 0 14px;min-height:1.4em;opacity:.7}progress{width:100%}</style>' +
    '<h1 id="t"></h1><p id="s"></p><progress id="b" max="1"></progress>';

function createProgressWindow({ electron, getParent = () => null, enabled = () => true, throttleMs = 120, now = Date.now }) {
    let win = null;
    let loaded = null;
    let last = 0;
    let state = { title: '', text: '', fraction: null };

    const parent = () => { const value = getParent(); return value && !value.isDestroyed() ? value : null; };

    function apply() {
        if (!win || win.isDestroyed() || !loaded) { return; }
        loaded.then(() => {
            if (!win || win.isDestroyed()) { return; }
            const { title, text, fraction } = state;
            const script = 'document.getElementById("t").textContent=' + JSON.stringify(title) +
                ';document.getElementById("s").textContent=' + JSON.stringify(text) +
                ';var b=document.getElementById("b");' + (fraction === null ? 'b.removeAttribute("value");' : 'b.value=' + Number(fraction) + ';');
            win.webContents.executeJavaScript(script).catch(() => {});
        }).catch(() => {});
        const main = parent();
        if (main && main.setProgressBar) { main.setProgressBar(state.fraction === null ? -1 : state.fraction); }
    }

    return {
        open(title) {
            if (!enabled() || win) { if (win) { state.title = title; apply(); } return; }
            state = { title, text: '', fraction: null };
            const owner = parent();
            win = new electron.BrowserWindow({
                width: 440, height: 150, show: false, resizable: false, minimizable: false, maximizable: false,
                fullscreenable: false, closable: false, title: '工作台更新', ...(owner ? { parent: owner } : {}),
                webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
            });
            win.setMenuBarVisibility(false);
            win.webContents.on('will-navigate', event => event.preventDefault());
            win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            loaded = win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE)).then(() => { if (win && !win.isDestroyed()) { win.show(); } });
            apply();
        },
        /** fraction 为 0 到 1，null 表示不确定的进度；文字变化或到达关键点时立即刷新，其余按间隔节流。 */
        update(text, fraction = null) {
            if (!win) { return; }
            const changedText = text !== state.text;
            state = { title: state.title, text, fraction };
            const time = now();
            if (changedText || fraction === null || time - last >= throttleMs) { last = time; apply(); }
        },
        close() {
            const main = parent();
            if (main && main.setProgressBar) { main.setProgressBar(-1); }
            if (win && !win.isDestroyed()) { win.destroy(); }
            win = null;
            loaded = null;
        },
        get active() { return Boolean(win); }
    };
}

module.exports = { createProgressWindow, PAGE };
