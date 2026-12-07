(function () {
    'use strict';

    /**
     * 「Agent 配置」中 prompt 模式能力的本机接入状态、状态矩阵和详情。
     * 工作台只生成并复制提示词，执行交给 Agent；页面不提供检查、安装或迁移操作。
     */

    var TONES = {
        'achieved': 'success', 'upgrade-available': 'pending', 'not-installed': 'neutral',
        'not-achieved': 'danger', 'abnormal': 'danger', 'not-applicable': 'neutral', 'unsupported': 'neutral'
    };
    var STRENGTHS = { 'on-demand': '按需', 'resident': '常驻', 'enforced': '强制' };
    var OPERATIONS = { access: '接入', upgrade: '升级', remove: '解除' };
    var KINDS = [['skill', 'Skills'], ['mcp', 'MCP'], ['tool', 'Tools'], ['rule', '基础规范']];

    function element(tag, text, className) {
        var node = document.createElement(tag);
        if (text !== undefined && text !== null) { node.textContent = text; }
        if (className) { node.className = className; }
        return node;
    }

    function pill(state) {
        var badge = window.OpenSpecWorkbenchStatus.statusPill(state.label, TONES[state.status] || 'neutral');
        badge.dataset.promptStatus = state.status;
        return badge;
    }

    function scopeText(scope) {
        return scope.type === 'repository' ? '绑定仓库：' + scope.repositories.join('、') : '通用';
    }

    /**
     * 按状态给出可用的提示词操作。接入与升级共用首个按钮位：未接入时为接入，其余为升级（升级会重新对齐，已接入时也可执行）。
     */
    function operationsFor(state) {
        switch (state.status) {
            case 'not-installed': return ['access'];
            case 'unsupported': case 'not-applicable': return [];
            default: return ['upgrade', 'remove'];
        }
    }

    function create(options) {
        var api = options.bridge.promptCapabilities;
        var root = element('section', null, 'prompt-caps');
        root.setAttribute('aria-label', '能力目录与本机接入');
        var feedback = element('p', '', 'prompt-caps-feedback');
        feedback.setAttribute('role', 'status');
        var accessSection = element('section', null, 'prompt-caps-access');
        var matrixSection = element('section', null, 'prompt-caps-matrix');
        var detail = element('section', null, 'prompt-caps-detail');
        detail.hidden = true;
        root.append(feedback, accessSection, matrixSection, detail);
        var data = null;
        var selected = null;
        var selectedKind = null;
        var readId = 0;

        function say(text, tone) {
            feedback.textContent = text;
            if (tone) { window.OpenSpecWorkbenchStatus.setStatusTone(feedback, tone); } else { delete feedback.dataset.statusTone; }
        }

        function copyButton(id, host, operation, primary) {
            var control = element('button', '复制' + OPERATIONS[operation] + '提示词', primary ? 'primary-command' : 'secondary-command');
            control.type = 'button';
            control.dataset.promptOperation = operation;
            control.addEventListener('click', async function () {
                try {
                    await api.copy({ id: id, host: host, operation: operation });
                    say('已复制 ' + hostName(host) + ' 的' + OPERATIONS[operation] + '提示词，请交给该宿主的 Agent 执行。', 'success');
                } catch (error) {
                    say('无法复制提示词：' + (error && error.message || error), 'danger');
                }
            });
            return control;
        }

function hostName(host) {
            var found = data && data.hosts.find(function (item) { return item.id === host; });
            return found ? found.name : host;
        }

        function hostActions(id, host, state) {
            var box = element('div', null, 'prompt-caps-actions');
            operationsFor(state).forEach(function (operation, index) { box.append(copyButton(id, host, operation, index === 0 && operation !== 'remove')); });
            return box;
        }

        function drawAccess() {
            accessSection.replaceChildren(element('h2', '本机接入'),
                element('p', '每个宿主接入一次：把提示词交给该宿主的 Agent，它会在全局上下文文档写入工作台入口，并公开能力索引。接入和升级都会顺带同步当前项目的全部适用能力；之后到其他项目，复制升级提示词，或对 Agent 说「同步工作台能力」即可。', 'cap-detail'));
            if (!data.access) { return; }
            // 一键接入 / 升级：交给任意一个 Agent，它自己检测本机宿主并逐个完成。
            var oneClick = element('div', null, 'prompt-caps-oneclick');
            var oneButton = element('button', '复制一键接入 / 升级提示词', 'primary-command prompt-caps-oneclick-button');
            oneButton.type = 'button';
            oneButton.dataset.promptOperation = 'all';
            oneButton.addEventListener('click', async function () {
                try {
                    await api.copyAll();
                    say('已复制一键接入 / 升级提示词：交给任意一个 Agent，它会检测本机已有的宿主，逐个完成入口和当前项目全部适用能力的接入或升级。', 'success');
                } catch (error) {
                    say('无法复制提示词：' + (error && error.message || error), 'danger');
                }
            });
            oneClick.append(oneButton, element('span', '自动识别 Codex、Claude Code、DeepSeek Harness 是否存在，已接入的升级，没接入的接入。', 'cap-detail'));
            accessSection.append(oneClick);
            var rows = element('div', null, 'prompt-caps-hosts');
            data.hosts.forEach(function (host) {
                var state = data.access.hosts[host.id];
                var row = element('div', null, 'prompt-caps-host');
                row.dataset.host = host.id;
                var title = element('div', null, 'prompt-caps-host-title');
                title.append(element('strong', host.name), pill(state), element('span', host.contextFile, 'prompt-caps-path'));
                row.append(title);
                if (state.reasons.length) { row.append(element('p', state.reasons.join('；'), 'prompt-caps-reason')); }
                row.append(hostActions(data.access.id, host.id, state));
                rows.append(row);
            });
            accessSection.append(rows);
        }

        function kindTabs() {
            var bar = element('div', null, 'cap-categories prompt-caps-kinds');
            bar.setAttribute('role', 'tablist');
            bar.setAttribute('aria-label', '能力类型');
            var available = KINDS.filter(function (kind) { return data.capabilities.some(function (item) { return item.kind === kind[0]; }); });
            if (!available.some(function (kind) { return kind[0] === selectedKind; })) { selectedKind = available.length ? available[0][0] : null; }
            available.forEach(function (kind) {
                var count = data.capabilities.filter(function (item) { return item.kind === kind[0]; }).length;
                var tab = element('button', kind[1] + ' ' + count, 'secondary-command');
                tab.type = 'button';
                tab.setAttribute('role', 'tab');
                tab.dataset.kind = kind[0];
                tab.setAttribute('aria-selected', String(kind[0] === selectedKind));
                tab.tabIndex = kind[0] === selectedKind ? 0 : -1;
                tab.addEventListener('click', function () {
                    selectedKind = kind[0];
                    if (selected && !data.capabilities.some(function (item) { return item.id === selected && item.kind === selectedKind; })) {
                        selected = null;
                        detail.hidden = true;
                    }
                    drawMatrix();
                    var current = matrixSection.querySelector('[data-kind="' + kind[0] + '"]');
                    if (current) { current.focus(); }
                });
                tab.addEventListener('keydown', function (event) {
                    var index = available.findIndex(function (entry) { return entry[0] === kind[0]; });
                    var next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
                    if (next === null) { return; }
                    event.preventDefault();
                    var target = bar.children[(next + available.length) % available.length];
                    target.click();
                });
                bar.append(tab);
            });
            return bar;
        }

        function drawMatrix() {
            matrixSection.replaceChildren(element('h2', '能力'));
            matrixSection.append(kindTabs());
            var table = element('table', null, 'prompt-caps-table');
            var head = element('thead');
            var headRow = element('tr');
            ['能力', '约束强度', '作用范围'].concat(data.hosts.map(function (host) { return host.name; })).forEach(function (label) {
                headRow.append(element('th', label));
            });
            head.append(headRow);
            var body = element('tbody');
            data.capabilities.filter(function (item) { return item.kind === selectedKind; }).forEach(function (item) {
                var row = element('tr');
                row.dataset.promptCapabilityId = item.id;
                if (item.id === selected) { row.classList.add('is-selected'); }
                var nameCell = element('td', null, 'cap-col-name');
                var open = element('button', item.name, 'cap-item-link');
                open.type = 'button';
                open.addEventListener('click', function () { showDetail(item.id); });
                nameCell.append(open, element('span', ' ' + item.version, 'prompt-caps-version'));
                if (!item.applicable) { nameCell.append(element('span', '当前项目不适用', 'prompt-caps-note')); }
                row.append(nameCell, element('td', STRENGTHS[item.strength] || item.strength), element('td', scopeText(item.scope)));
                data.hosts.forEach(function (host) {
                    var cell = element('td');
                    cell.dataset.host = host.id;
                    cell.append(pill(item.hosts[host.id]));
                    row.append(cell);
                });
                row.addEventListener('click', function (event) { if (event.target === row || event.target.tagName === 'TD') { showDetail(item.id); } });
                body.append(row);
            });
            table.append(head, body);
            matrixSection.append(table);
            if (!data.capabilities.length) { matrixSection.append(element('p', '暂无提示词模式的能力。', 'cap-detail')); }
        }

        async function showDetail(id) {
            selected = id;
            var target = data && data.capabilities.find(function (item) { return item.id === id; });
            if (target) { selectedKind = target.kind; }
            drawMatrix();
            var current = ++readId;
            try {
                var item = await api.detail(id);
                if (current !== readId || !root.isConnected) { return; }
                detail.replaceChildren();
                var head = element('header', null, 'prompt-caps-detail-head');
                head.append(element('h2', item.name), element('span', item.version + ' · ' + (STRENGTHS[item.strength] || item.strength) + ' · ' + scopeText(item.scope), 'cap-detail'));
                var close = element('button', '收起', 'secondary-command');
                close.type = 'button';
                close.addEventListener('click', function () { selected = null; detail.hidden = true; drawMatrix(); });
                head.append(close);
                detail.append(head, element('p', item.summary, 'cap-detail'));
                var targets = element('ol', null, 'prompt-caps-targets');
                item.targetStates.forEach(function (target) {
                    var entry = element('li');
                    entry.append(element('strong', target.id + ' '), document.createTextNode(target.description));
                    var checks = element('ul');
                    item.verification.filter(function (check) { return check.target === target.id; }).forEach(function (check) {
                        checks.append(element('li', check.id + '：' + check.description + (check.hosts ? '（仅 ' + check.hosts.map(hostName).join('、') + '）' : '')));
                    });
                    entry.append(checks);
                    targets.append(entry);
                });
                detail.append(element('h3', '目标状态与验证标准'), targets);
                if (item.environments) {
                    // 随能力发布的结构化环境清单：只读，新增环境由工作台发布更新。
                    detail.append(element('h3', '环境清单'),
                        element('p', '随能力发布，写入接入和升级提示词。新增环境由 Agent Workbench 发布更新，复制升级提示词后生效。', 'cap-detail'));
                    var table = element('table', null, 'prompt-caps-environments');
                    var headRow = element('tr');
                    ['名称', '产品', '状态', 'MCP', '页面', '选服标签', '默认关卡'].forEach(function (title) { headRow.append(element('th', title)); });
                    var tableHead = element('thead');
                    tableHead.append(headRow);
                    table.append(tableHead);
                    var body = element('tbody');
                    item.environments.forEach(function (env) {
                        var row = element('tr');
                        row.dataset.environment = env.id;
                        [env.name, env.product, env.enabled ? '启用' : '未启用', env.mcp, env.page.url, env.page.serverLabel, String(env.defaults.subjectId)].forEach(function (value) { row.append(element('td', value)); });
                        body.append(row);
                    });
                    table.append(body);
                    detail.append(table);
                }
                detail.append(element('h3', '各宿主状态'));
                var hosts = element('div', null, 'prompt-caps-hosts');
                data.hosts.forEach(function (host) {
                    var state = item.hosts[host.id];
                    var row = element('div', null, 'prompt-caps-host');
                    row.dataset.host = host.id;
                    var title = element('div', null, 'prompt-caps-host-title');
                    title.append(element('strong', host.name), pill(state));
                    if (state.recordVersion) { title.append(element('span', '本机记录 ' + state.recordVersion, 'prompt-caps-path')); }
                    row.append(title);
                    if (state.reasons.length) { row.append(element('p', state.reasons.join('；'), 'prompt-caps-reason')); }
                    row.append(hostActions(item.id, host.id, state));
                    hosts.append(row);
                });
                detail.append(hosts);
                detail.hidden = false;
            } catch (error) {
                if (current === readId) { say('无法读取能力详情：' + (error && error.message || error), 'danger'); }
            }
        }

        async function reload() {
            var current = ++readId;
            try {
                var result = await api.list();
                if (current !== readId || !root.isConnected) { return; }
                data = result;
                if (result.publishError) { say('能力目录发布失败，显示的是上一份目录：' + result.publishError, 'danger'); }
                drawAccess();
                drawMatrix();
                if (selected && data.capabilities.some(function (item) { return item.id === selected; })) { await showDetail(selected); }
                else { detail.hidden = true; }
            } catch (error) {
                if (current !== readId) { return; }
                accessSection.replaceChildren();
                matrixSection.replaceChildren();
                say('无法读取能力目录：' + (error && error.message || error), 'danger');
            }
        }

        // Agent 写入记录后主进程推送变化；窗口重新获得焦点时也刷新一次。页面卸载后停止监听。
        var stopChanged = api.onChanged ? api.onChanged(function () { if (root.isConnected) { reload(); } }) : null;
        function onFocus() { if (root.isConnected) { reload(); } }
        window.addEventListener('focus', onFocus);
        var observer = new MutationObserver(function () {
            if (!root.isConnected) {
                if (stopChanged) { stopChanged(); }
                window.removeEventListener('focus', onFocus);
                observer.disconnect();
            }
        });
        reload().then(function () { if (root.parentNode) { observer.observe(document.body, { childList: true, subtree: true }); } });
        return { root: root, reload: reload };
    }

    window.OpenSpecPromptCapabilities = { create: create, operationsFor: operationsFor };
}());