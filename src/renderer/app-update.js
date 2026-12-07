(function () {
    'use strict';

    /** 把更新状态转成侧边栏要显示的内容；不依赖 DOM，便于核对每个状态。 */
    function clock(time) {
        if (!time) { return ''; }
        var date = new Date(time);
        return ('0' + date.getHours()).slice(-2) + ':' + ('0' + date.getMinutes()).slice(-2);
    }

    function describe(state) {
        var version = state.version ? ' ' + state.version : '';
        var checked = state.checkedAt ? '，' + clock(state.checkedAt) + ' 检查' : '';
        switch (state.status) {
            case 'unsupported':
                // 没有更新源的构建（开发或自行打包）不显示更新区，不增加噪音。
                return { hideBlock: true };
            case 'checking':
                return { label: '正在检查…', disabled: true };
            case 'current':
                return { label: '检查更新', note: '已是最新版本' + checked + '，每小时自动检查' };
            case 'available':
                return { label: '下载更新' + version, tone: 'primary', note: '有新版本' + version + checked, title: state.notes || '' };
            case 'downloading':
                return { label: state.fraction === null || state.fraction === undefined ? '正在处理…' : '正在下载 ' + Math.floor(state.fraction * 100) + '%',
                    disabled: true, note: state.text || '', progress: typeof state.fraction === 'number' ? state.fraction : null };
            case 'ready':
                return { label: '重新启动并安装' + version, tone: 'primary', note: state.message || '已下载并通过系统验证', title: state.notes || '' };
            case 'installing':
                return { label: '正在安装…', disabled: true, note: '应用将自动重新启动' };
            case 'error':
                return { label: '重试检查更新', note: state.message || '更新未完成', noteTone: 'danger' };
            default:
                return { label: '检查更新' };
        }
    }

    function init() {
        var api = window.openSpecGUI && window.openSpecGUI.appUpdate;
        var block = document.getElementById('app-update');
        if (!api || !block) { return; }
        var versionLine = document.getElementById('app-update-version');
        var note = document.getElementById('app-update-note');
        var button = document.getElementById('app-update-button');
        var current = { status: 'idle', currentVersion: '' };

        function render(state) {
            current = state;
            var view = describe(state);
            block.hidden = Boolean(view.hideBlock);
            if (view.hideBlock) { return; }
            block.dataset.status = state.status;
            versionLine.textContent = state.currentVersion ? '版本 ' + state.currentVersion : '';
            note.hidden = !view.note;
            note.textContent = view.note || '';
            if (view.noteTone) { note.dataset.tone = view.noteTone; } else { delete note.dataset.tone; }
            button.hidden = Boolean(view.hideButton);
            button.textContent = view.label || '';
            button.disabled = Boolean(view.disabled);
            if (view.tone) { button.dataset.tone = view.tone; } else { delete button.dataset.tone; }
            if (view.title) { button.title = view.title; } else { button.removeAttribute('title'); }
            if (typeof view.progress === 'number') { button.style.setProperty('--progress', Math.round(view.progress * 100) + '%'); }
            else { button.style.removeProperty('--progress'); }
            button.setAttribute('aria-busy', view.disabled ? 'true' : 'false');
        }

        button.addEventListener('click', function () {
            var action = current.status === 'available' ? 'download' : current.status === 'ready' ? 'install' : 'check';
            Promise.resolve(api[action]()).then(render).catch(function (error) {
                render({ status: 'error', currentVersion: current.currentVersion, message: '更新操作失败：' + (error && error.message || error) });
            });
        });
        api.onChanged(render);
        Promise.resolve(api.state()).then(render).catch(function () {});
    }

    window.OpenSpecAppUpdate = { describe: describe };
    if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }
}());