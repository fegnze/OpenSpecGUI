(function () {
    'use strict';

    var { statusPill, setStatusTone } = window.OpenSpecWorkbenchStatus;
    var installations = window.OpenSpecCapabilityInstallation;
    var categories = { skill: 'Skills', mcp: 'MCP', tool: 'Tools', rule: '基础规范' };
    var hosts = { codex: 'Codex', claude: 'Claude Code', dsh: 'DeepSeek Harness' };
    var tools = { command: '本机命令', host: '宿主自带工具', mcp: 'MCP 提供的工具' };
    var providers = ['cv-test1', 'feishu', 'google-drive'];
    var driveWriteScope = 'https://www.googleapis.com/auth/drive';
    var hostIds = Object.keys(hosts);
    var bindingWrite;
    var active = null;

    function element(tag, text, className) {
        var node = document.createElement(tag);
        if (text != null) { node.textContent = text; }
        if (className) { node.className = className; }
        return node;
    }

    function button(label, action, primary) {
        var node = element('button', label, primary ? 'primary-command' : 'secondary-command');
        node.type = 'button';
        node.addEventListener('click', action);
        return node;
    }

    function field(form, title, node) {
        var label = element('label', null, 'cap-field');
        node.setAttribute('aria-label', title);
        label.append(element('span', title), node);
        form.append(label);
        return node;
    }

    function input(name, placeholder, type) {
        var node = element('input');
        node.name = name;
        node.type = type || 'text';
        node.placeholder = placeholder || '';
        node.autocomplete = 'off';
        node.required = true;
        return node;
    }

    function select(options, value) {
        var node = element('select');
        options.forEach(function (option) { node.add(new Option(option[1], option[0])); });
        node.value = value;
        return node;
    }

    function actions(parent) {
        var bar = element('div', null, 'cap-actions');
        parent.append(bar);
        return bar;
    }

    function sourceOf(item) {
        return item.pinnedVersion || item.versions.find(function (entry) { return entry.version === item.latest; });
    }

    function workspace(options) {
        var installApi = options.bridge.agentInstall;
        var root = element('section', null, 'cap-page');
        var viewport = options.page.closest('.workspace') || document.scrollingElement;
        var list = element('div', null, 'cap-items');
        var split = element('div', null, 'cap-split');
        var counts = element('span', '', 'cap-counts');
        var selectedKind = 'skill';
        var selectedItem = null;
        var searchText = '';
        var statusFilter = 'all';
        var status = element('p', '', 'cap-message');
        var feedbackId = 0;
        var overview = element('div', null, 'cap-overview');
        var panel = element('section', null, 'cap-panel');
        panel.setAttribute('aria-labelledby', 'cap-panel-heading');
        var categoryBar = element('div', null, 'cap-categories');
        var categoryButtons = {};
        var items = [];
        var retiredItems = new Map();
        var serial = 0;
        var readId = 0;
        var namedPanelItem = null;
        var catalogByHost = new Map();
        var installEntries = new Map();
        var dirtySettings = new Set();
        var connectionDrafts = new Map();
        var wikiDraft = null;
        var wikiSaving = false;
        var connectionView;
        var dependencyCheck;
        var connectionReadId = 0;
        var connectionRevision = 0;
        var installReadId = 0;
        var installState = 'loading';
        var dialogOpener;
        var listScroll;
        status.setAttribute('role', 'status');
        panel.hidden = true;
        panel.tabIndex = -1;

        function valid(id) { return root.isConnected && id === serial; }
        function context(host = 'codex') { return { projectId: options.projectId, host }; }
        function hostItem(item, host) { return catalogByHost.get(host)?.get(item.id); }
        function boundHosts(item) {
            return hostIds.filter(function (host) {
                return installEntries.get(host)?.get(item.id)?.installedVersion || hostItem(item, host)?.effectiveVersion;
            });
        }

        function closePanel(restore) {
            serial += 1;
            panel.querySelectorAll('input[type="password"]').forEach(function (field) { field.value = ''; });
            if (status.dataset.statusTone === 'danger' || status.dataset.statusTone === 'busy') { message(''); }
            namedPanelItem = null;
            connectionView = null;
            dependencyCheck = null;
            dirtySettings.clear();
            panel.replaceChildren();
            panel.hidden = true;
            overview.hidden = false;
            if (restore) {
                var rowButton = selectedItem && list.querySelector('[data-capability-id="' + CSS.escape(selectedItem) + '"] button');
                var target = dialogOpener?.isConnected ? dialogOpener : rowButton || categoryButtons[selectedKind];
                viewport.scrollTop = listScroll || 0;
                target?.focus({ preventScroll: true });
            }
        }

        function openPanel(title, item) {
            var wasClosed = panel.hidden;
            closePanel(false);
            if (wasClosed) {
                dialogOpener = document.activeElement.closest('[data-capability-id]') ? document.activeElement : null;
                listScroll = viewport.scrollTop;
            }
            overview.hidden = true;
            panel.hidden = false;
            var nav = element('div', null, 'cap-detail-nav');
            var back = button('返回能力列表', function () { closePanel(true); });
            back.className = 'back-button';
            var arrow = element('span', '←', 'cap-back-arrow');
            arrow.setAttribute('aria-hidden', 'true');
            back.prepend(arrow);
            nav.append(back, button('刷新状态', refresh));
            panel.append(nav, element('span', options.projectName, 'project-context'));
            var head = element('div', null, 'cap-panel-head');
            var heading = element('h1', title);
            heading.id = 'cap-panel-heading';
            if (item) {
                namedPanelItem = item;
                if (item.retired) { head.append(heading); }
                else { addRenameControl(head, heading, item); }
            } else { head.append(heading); }
            panel.append(head);
            viewport.scrollTop = 0;
            panel.focus({ preventScroll: true });
            return serial;
        }
        panel.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closePanel(true); }
        });

        /** 只更新标题和清单，保留连接面板中的令牌输入及展开状态。 */
        function addRenameControl(head, heading, item) {
            var group = element('div', null, 'cap-panel-title');
            var rename = button('重命名', edit);
            rename.className = 'cap-rename-link';
            group.append(heading, rename);
            head.append(group);
            function edit() {
                var expectedName = item.name;
                var form = element('form', null, 'cap-rename-form');
                var name = field(form, '显示名称', input('display-name'));
                name.value = expectedName;
                name.maxLength = 120;
                var hint = element('p', '本机所有项目共用此名称。', 'cap-detail');
                hint.id = 'cap-rename-hint';
                name.setAttribute('aria-describedby', hint.id);
                var save = element('button', '保存', 'primary-command');
                save.type = 'submit';
                var cancel = button('取消', finish);
                var error = element('p', '', 'cap-rename-error');
                error.setAttribute('role', 'alert');
                setStatusTone(error, 'danger');
                var busy = false;
                function finish() {
                    form.remove();
                    rename.hidden = false;
                    rename.focus();
                }
                function isOpen() { return form.isConnected && root.isConnected; }
                form.append(hint, error);
                actions(form).append(save, cancel);
                head.after(form);
                rename.hidden = true;
                name.focus();
                name.select();
                form.addEventListener('keydown', function (event) {
                    if (event.key === 'Escape' && !event.isComposing) {
                        event.preventDefault();
                        if (!busy) { finish(); }
                    }
                });
                form.addEventListener('submit', async function (event) {
                    event.preventDefault();
                    if (busy) { return; }
                    var nextName = name.value.trim();
                    if (!nextName) { error.textContent = '请输入显示名称。'; name.focus(); return; }
                    if (nextName === expectedName) { finish(); return; }
                    busy = true;
                    name.readOnly = true;
                    save.disabled = true;
                    cancel.disabled = true;
                    error.textContent = '';
                    var pendingFeedback = message('正在保存显示名称…', 'busy');
                    try {
                        var saved = await options.bridge.capabilities.rename(Object.assign(context(), {
                            id: item.id, expectedName: expectedName, name: nextName
                        }));
                        if (isOpen()) {
                            item.name = saved.name;
                            heading.textContent = saved.name;
                            finish();
                            message('显示名称已保存。');
                        }
                        // 改名适用于所有项目；返回时只更新当前可见清单。
                        if (active && active.root.isConnected) { await active.refresh(); }
                    } catch (reason) {
                        if (!isOpen()) { return; }
                        var refreshed = await load();
                        if (!isOpen()) { return; }
                        var latest = refreshed && refreshed.find(function (entry) { return entry.id === item.id; });
                        if (latest && latest.name !== expectedName) {
                            expectedName = latest.name;
                            error.textContent = '当前显示名称已变为“' + latest.name + '”。要使用你输入的名称，请再次保存。';
                            save.textContent = '覆盖保存';
                        } else {
                            error.textContent = problem(reason);
                        }
                        busy = false;
                        name.readOnly = false;
                        save.disabled = false;
                        cancel.disabled = false;
                        name.focus();
                    } finally {
                        if (feedbackId === pendingFeedback) { message(''); }
                    }
                });
            }
        }

        function problem(error) {
            return String(error && error.message || '操作未完成。').replace(/^Error invoking remote method '[^']+': Error: /, '');
        }

        function message(text, tone = 'success') {
            status.textContent = text || '';
            setStatusTone(status, tone);
            status.classList.toggle('is-error', tone === 'danger');
            return ++feedbackId;
        }

        function copyField(parent, title, text, actionLabel) {
            var line = element('div', null, 'cap-source cap-copy');
            var value = field(line, title, input('copy-value'));
            value.value = text;
            value.readOnly = true;
            var copy = button(actionLabel, function () {
                run(copy, '正在复制…', async function (id) {
                    await options.bridge.clipboard.write(text);
                    if (valid(id)) { message('已复制。'); }
                });
            });
            line.append(copy);
            parent.append(line);
        }

        async function run(control, pendingText, operation) {
            var id = serial;
            control.disabled = true;
            var pendingFeedback = message(pendingText, 'busy');
            try { await operation(id); }
            catch (error) { if (valid(id)) { message(problem(error), 'danger'); } }
            finally {
                if (valid(id)) {
                    if (feedbackId === pendingFeedback) { message(''); }
                    if (control.isConnected) { control.disabled = false; }
                }
            }
        }

        function redrawHostBindings() {
            var container = panel.querySelector('.cap-host-list');
            if (container && namedPanelItem) { renderHostBindings(container, namedPanelItem); }
        }

        function configPending(key, pending) {
            if (dirtySettings.has(key) === pending) { return; }
            if (pending) { dirtySettings.add(key); }
            else { dirtySettings.delete(key); }
            redrawHostBindings();
        }

        function renderHostBindings(container, item) {
            var focusedHost = container.contains(document.activeElement) && document.activeElement.closest('.cap-host-row');
            container.replaceChildren();
            hostIds.forEach(function (host) {
                var scopedItem = item.retired ? null : hostItem(item, host);
                var entry = installEntries.get(host)?.get(item.id);
                if (item.retired && (!entry?.retired || !entry.installedVersion)) { return; }
                var row = element('div', null, 'cap-host-row');
                row.dataset.host = host;
                row.tabIndex = -1;
                var identity = element('div', null, 'cap-host-identity');
                identity.append(element('strong', hosts[host]));
                var commands = element('div', null, 'cap-binding-actions');
                var review = element('div', null, 'cap-review');
                review.hidden = true;
                if (!installApi && scopedItem && !scopedItem.effectiveVersion) {
                    var bind = button('接入', function () { changeBinding(item, host, 'bind'); }, true);
                    bind.setAttribute('aria-label', '接入 ' + hosts[host]);
                    commands.append(bind);
                }
                if (scopedItem?.effectiveVersion && (!installApi || (entry && !entry.installedVersion && !entry.recovery))) {
                    var unbind = button('解除', function () {
                        unbind.hidden = true;
                        review.hidden = false;
                        confirm.focus();
                    });
                    var cancel = button('取消', function () {
                        review.hidden = true;
                        unbind.hidden = false;
                        unbind.focus();
                    });
                    var confirm = button('确认解除', function () { changeBinding(item, host, 'unbind'); });
                    unbind.classList.add('cap-unbind');
                    commands.append(unbind);
                    review.append(element('p', '清除此能力为 ' + hosts[host] + ' 保存的接入设置。'), cancel, confirm);
                }
                function summary(installationStatus, installationActions) {
                    var line = element('div', null, 'cap-binding-summary');
                    var state = element('div', null, 'cap-binding-install-state');
                    var version = element('div', null, 'cap-binding-version');
                    if (installationActions) { commands.append(installationActions); }
                    state.append(installationStatus);
                    if (entry?.installedVersion) {
                        version.append(
                            element('span', '接入版本 ', 'cap-binding-version-label sr-only'),
                            document.createTextNode(entry.installedVersion)
                        );
                    }
                    line.append(identity, state, version, commands);
                    return line;
                }
                if (installApi && entry) {
                    var scope = { ...context(host), projectName: options.projectName, compact: true };
                    var draft = Array.from(dirtySettings).some(function (key) { return key === host || key.startsWith('shared:'); });
                    var block = draft ? '请先完成上方的配置。' : installState === 'loading' ? '正在核对配置…' : '';
                    row.append(installations.create({ ...entry, name: item.name, block }, scope, installApi, async function (text) {
                        await loadInstallations();
                        if (container.isConnected || (item.retired && root.isConnected && !selectedItem)) { message(text); }
                    }, summary));
                } else {
                    var state = '未接入';
                    if (installApi) { state = installState === 'loading' ? '正在核对接入' : '接入状态待核对'; }
                    else if (scopedItem?.effectiveVersion) { state = '待接入'; }
                    row.append(summary(statusPill(state, state === '未接入' ? 'neutral' : 'pending')));
                }
                row.append(review);
                container.append(row);
            });
            if (focusedHost) {
                container.querySelector('.cap-host-row[data-host="' + focusedHost.dataset.host + '"]')?.focus();
            }
        }

        async function changeBinding(item, host, operation) {
            var hostList = panel.querySelector('.cap-host-list');
            if (hostList.inert) { return; }
            hostList.inert = true;
            var pendingFeedback = message(operation === 'bind' ? '正在准备接入…' : '正在解除…', 'busy');
            var request = { ...context(host), id: item.id, scope: 'project', operation };
            var write = (bindingWrite || Promise.resolve()).catch(function () {}).then(async function () {
                var plan = await options.bridge.capabilities.preview(request);
                await options.bridge.capabilities.apply({ planId: plan.planId, projectId: request.projectId });
            });
            bindingWrite = write;
            try {
                await write;
                var [catalog] = await refresh();
                if (hostList.isConnected && catalog) {
                    message(operation === 'bind' ? '已为 ' + hosts[host] + ' 准备接入。' : '已清除 ' + hosts[host] + ' 的接入设置。');
                }
            } catch (error) {
                if (hostList.isConnected) { message(problem(error), 'danger'); }
            } finally {
                if (bindingWrite === write) { bindingWrite = null; }
                hostList.inert = false;
                if (hostList.isConnected && feedbackId === pendingFeedback) { message(''); }
                if (hostList.isConnected && document.activeElement === document.body) {
                    hostList.querySelector('.cap-host-row[data-host="' + host + '"]')?.focus();
                }
            }
        }

        function needsFeishuWriteGrant(item, record) {
            return item.provider === 'feishu' && record.connected && !(record.scopes || []).includes('docx:document');
        }

        function needsFeishuToolGrant(item, record) {
            return item.provider === 'feishu' && record.connected &&
                ['wiki:node:read', 'docs:document.comment:create'].some(function (scope) {
                    return !(record.scopes || []).includes(scope);
                });
        }

        function needsDriveWriteGrant(item, record) {
            return item.provider === 'google-drive' && record.connected && !(record.scopes || []).includes(driveWriteScope);
        }

        function wikiSettings(section, api, scope, isCurrent, onChange, authorize) {
            var heading = element('div', null, 'cap-settings-head');
            heading.append(element('h2', '飞书 Wiki'));
            var body = element('div', null, 'cap-connection-body');
            var state = element('div', null, 'cap-connection-state');
            state.setAttribute('role', 'status');
            var form = element('form', null, 'cap-form');
            var row = element('div', null, 'cap-wiki-form-row');
            var link = field(row, 'Wiki 根节点链接', input('wikiRootUrl', '粘贴飞书 Wiki 节点链接', 'url'));
            link.maxLength = 2048;
            var save = element('button', '验证并绑定', 'primary-command');
            save.type = 'submit';
            var unbind = button('解除根节点', function () { change(null); });
            var grant = button('补充 Wiki 授权', authorize);
            var bar = actions(row);
            bar.append(unbind, save);
            var statusRow = element('div', null, 'cap-settings-head');
            statusRow.append(state, grant);
            form.append(row);
            body.append(statusRow, form);
            section.replaceChildren(heading, body);
            section.hidden = false;
            var record;
            var readAccess;
            var waiting;

            function setControls() {
                link.disabled = waiting || wikiSaving;
                save.disabled = link.disabled || !readAccess || !link.value.trim() || link.value.trim() === record.wikiRoot?.url;
                unbind.disabled = link.disabled;
                grant.disabled = link.disabled;
            }

            function render(next) {
                record = next;
                var scopes = new Set(record.scopes || []);
                var root = record.wikiRoot;
                var fullAccess = scopes.has('wiki:wiki');
                readAccess = fullAccess || scopes.has('wiki:wiki:readonly') || (scopes.has('wiki:node:read') && scopes.has('wiki:node:retrieve'));
                var createAccess = fullAccess || scopes.has('wiki:node:create');
                waiting = record.state === 'authorizing';
                form.hidden = !record.connected;
                unbind.hidden = !root;
                grant.hidden = !record.connected || (readAccess && createAccess);
                link.value = wikiDraft ?? root?.url ?? '';
                var label = root ? '已绑定根节点' : record.connected ? '未绑定' : '待连接';
                var detail = root?.title || (record.connected ? '选择当前项目可以使用的 Wiki 根节点。' : '完成上方的飞书授权后即可绑定根节点。');
                state.replaceChildren(statusPill(label, root ? 'success' : 'neutral'), element('span', detail, 'cap-detail cap-wiki-title'));
                if (!grant.hidden) {
                    state.append(statusPill(readAccess ? '待授权创建子文档' : '待授权浏览节点', 'pending'));
                }
                setControls();
                configPending('shared:feishu-wiki', wikiSaving);
            }

            async function change(url) {
                if (waiting || wikiSaving || (url && save.disabled)) { return; }
                wikiSaving = true;
                configPending('shared:feishu-wiki', true);
                setControls();
                var pending = message(url ? '正在核验 Wiki 根节点…' : '正在解除 Wiki 根节点…', 'busy');
                var result;
                try {
                    result = await (url ? api.bindWikiRoot({ ...scope, url }) : api.unbindWikiRoot(scope));
                    wikiDraft = null;
                    connectionRevision += 1;
                    if (isCurrent()) { message(url ? 'Wiki 根节点已绑定。已有接入可在下方更新。' : 'Wiki 根节点已解除。已有接入可在下方更新。'); }
                } catch (error) {
                    if (isCurrent()) { message(problem(error), 'danger'); }
                } finally {
                    wikiSaving = false;
                    if (isCurrent()) {
                        if (!result) { render(record); }
                        if (feedbackId === pending) { message(''); }
                    }
                    if (result || !isCurrent()) { await onChange(result); }
                }
            }

            link.addEventListener('input', function () {
                wikiDraft = link.value;
                setControls();
            });
            form.addEventListener('submit', function (event) {
                event.preventDefault();
                change(link.value.trim());
            });
            return render;
        }

        function documentPrompts(item) {
            var details = element('details', null, 'cap-document');
            details.append(element('summary', '宿主调用示例'));
            details.append(element('p', '接入后，从当前工作树打开对应 Agent 的新会话即可使用文档工具。', 'cap-detail'));
            if (item.provider === 'feishu') {
                details.append(element('p', '飞书文档工具可直接读取当前项目配置的验证用文档。读取其他文档时请提供 docx 或 Wiki 链接。', 'cap-detail'));
                copyField(details, '读取验证提示词', '用工作台的飞书文档工具读取当前项目配置的验证用飞书文档，只返回正文开头的一句话。', '复制读取提示词');
                copyField(details, '批注验证提示词', '用工作台的飞书文档工具，在〈测试文档链接〉的文末添加一条“测试”批注，返回评论 ID、所在段落链接，以及该段是否列出了这条评论。', '复制批注提示词');
                copyField(details, 'Wiki 浏览提示词', '用工作台的飞书 Wiki 工具列出当前项目绑定的根节点下的子节点，返回前 5 项的标题和链接。', '复制 Wiki 浏览提示词');
                copyField(details, 'Wiki 创建提示词', '用工作台的飞书 Wiki 工具在当前项目绑定的根节点下创建一篇名为〈新文档标题〉的飞书文档，并返回新节点链接。', '复制 Wiki 创建提示词');
            } else {
                copyField(details, '正文读取提示词', '用工作台的 Google Docs 工具读取〈Google Docs 链接〉的正文，只返回文档标题和开头一段。', '复制正文读取提示词');
                copyField(details, '文件查询提示词', '用工作台的 Google Drive 工具列出最多 3 个可见文件的名称、ID 和类型。', '复制文件查询提示词');
            }
            return details;
        }

        async function connectionForm(item, container, id, wikiSection) {
            var currentRead = ++connectionReadId;
            var provider = item.provider;
            var oauth = provider !== 'cv-test1';
            var pendingKey = 'shared:' + provider;
            var api = options.bridge.connections;
            var loading;
            if (!container.childElementCount) {
                loading = element('p');
                loading.setAttribute('role', 'status');
                loading.append(statusPill('正在读取连接状态', 'busy'));
                container.append(loading);
            }
            var record;
            var scopeContext = { projectId: options.projectId, provider: provider };
            try {
                var revision;
                do {
                    revision = connectionRevision;
                    record = await api.status(scopeContext);
                } while (valid(id) && currentRead === connectionReadId && revision !== connectionRevision);
            }
            catch (error) {
                if (valid(id) && currentRead === connectionReadId) {
                    if (loading) { loading.replaceChildren(statusPill('连接状态不可用', 'danger')); }
                    message(problem(error), 'danger');
                }
                return;
            }
            if (!valid(id) || currentRead !== connectionReadId) { return; }
            var restoreTokenFocus = !oauth && document.activeElement?.matches('input[name="token"]') &&
                container.contains(document.activeElement);
            container.replaceChildren();
            var feishu = provider === 'feishu';
            var attempt = 0;
            var state = element('div', null, 'cap-connection-state');
            state.setAttribute('role', 'status');
            var stateLabel = element('span');
            var stateDetail = element('span', '', 'cap-detail');
            state.append(stateLabel, stateDetail);
            container.append(state);
            var diagnostics = element('details', null, 'cap-connection-diagnostics');
            var verifiedAt = element('p', '', 'cap-detail');
            var grant = element('p', '', 'cap-detail');
            diagnostics.append(element('summary', '连接详情'), verifiedAt, grant);
            if (record.serverVersion) { diagnostics.append(element('p', '服务端报告版本 ' + record.serverVersion, 'cap-detail')); }
            if (record.toolNames?.length) { diagnostics.append(element('p', '服务端工具 ' + record.toolNames.join('、'), 'cap-detail')); }
            var form = element('form', null, 'cap-form');
            var fieldLayout = element('div', null, 'cap-connection-fields');
            fieldLayout.classList.add(feishu ? 'cap-fields-feishu' : oauth ? 'cap-fields-oauth' : 'cap-fields-token');
            var fields = {};
            var preset;
            var presetSource;
            var presetAuthSource;
            var presetReset;
            var legacyChoices;
            form.append(fieldLayout);
            if (!oauth) {
                fields.token = field(fieldLayout, '访问令牌', input('token', '', 'password'));
                var tokenLabel = fields.token.closest('label');
                var tokenField = element('div', null, 'df-preset-field');
                tokenLabel.before(tokenField);
                preset = element('div', null, 'df-preset');
                presetSource = element('span');
                presetReset = button('恢复团队预设', function () { saveToken(presetReset, { useTeamDefault: true }); });
                presetReset.className = 'text-command';
                preset.append(presetSource, presetReset);
                tokenField.append(tokenLabel, preset);
                legacyChoices = element('div', null, 'cap-token-legacy');
                legacyChoices.setAttribute('role', 'group');
                legacyChoices.setAttribute('aria-label', '选择旧令牌');
                form.prepend(legacyChoices);
            } else {
                fields.clientId = field(fieldLayout, feishu ? 'App ID' : 'OAuth Client ID', input('clientId'));
                var clientIdLabel = fields.clientId.closest('label');
                var clientIdField = element('div', null, 'df-preset-field');
                clientIdLabel.before(clientIdField);
                preset = element('div', null, 'df-preset');
                presetSource = element('span');
                presetAuthSource = element('span', '当前授权使用旧客户端');
                presetReset = button('恢复团队预设', function () {
                    changeClientId(record.oauthSettings.teamClientId, 'team');
                    fields.clientId.focus();
                });
                presetReset.className = 'text-command';
                presetReset.setAttribute('aria-label', '恢复 OAuth 客户端 ID 的团队预设');
                preset.append(presetSource, presetReset, presetAuthSource);
                clientIdField.append(clientIdLabel, preset);
                fields.clientSecret = field(fieldLayout, feishu ? 'App Secret' : 'OAuth Client Secret', input('clientSecret', '', 'password'));
                if (feishu) {
                    fields.documentId = field(fieldLayout, '验证用飞书文档', input('documentId', '文档 ID 或链接'));
                    var callback = element('p', '在飞书应用后台登记回调地址 ', 'cap-detail');
                    callback.append(element('code', record.redirectUri || 'http://127.0.0.1:47921/oauth/callback'));
                    form.append(callback);
                } else {
                    form.append(element('p', '使用桌面应用类型的 OAuth 客户端，并在对应的 Google Cloud 项目启用 Drive API 和 Google Docs API。', 'cap-detail'));
                }
            }
            if (!connectionDrafts.has(provider)) { connectionDrafts.set(provider, { values: {}, saved: {} }); }
            var draft = connectionDrafts.get(provider);
            connectionView = {
                provider,
                restoreDraft: function () {
                    if (!valid(id)) { return; }
                    restoreFields();
                    trackInputs();
                },
                reload: function () {
                    if (valid(id)) { return connectionForm(item, container, id, wikiSection); }
                }
            };
            var connectionActions = actions(form);
            connectionActions.classList.add('cap-connection-actions');
            var submit = element('button', '', 'primary-command cap-connection-submit');
            submit.type = 'submit';
            var cancel;
            if (oauth) {
                cancel = button('取消本次授权', function () { authorize(true); });
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    var upgradeDrive = canUpgradeDrive() && record.state !== 'authorizing';
                    authorize(false, upgradeDrive ? api.authorizeGoogleDriveContent : null);
                });
            } else {
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    saveToken(submit, { token: fields.token.value.trim() });
                });
            }
            container.append(form, diagnostics);
            var verify = button(feishu ? '验证文档访问' : '验证连接', function () {
                if (!oauth) {
                    runTokenOperation(verify, '正在验证连接…', () => api.verify(scopeContext));
                    return;
                }
                run(verify, '正在验证访问…', async function (op) {
                    configPending(pendingKey, true);
                    try { await api.verify(scopeContext); }
                    finally {
                        if (valid(op)) { await refreshConnection(); }
                    }
                });
            });
            var disconnect = button('解除连接', function () {
                var review = element('div', null, 'cap-review');
                review.append(element('p', '解除当前项目的 ' + item.name + ' 连接。已接入的宿主保留各自的连接副本，可在下方解除。'));
                var cancelDisconnect = button('取消', function () {
                    review.remove();
                    disconnect.disabled = false;
                    disconnect.focus();
                });
                var confirm = button('确认解除', function () {
                    if (!oauth) {
                        runTokenOperation(confirm, '正在解除连接…', async function (op) {
                            cancelDisconnect.disabled = true;
                            try {
                                await api.disconnect(scopeContext);
                                if (valid(op)) { message('连接已解除。'); }
                            } finally { cancelDisconnect.disabled = false; }
                        });
                        return;
                    }
                    run(confirm, '正在解除连接…', async function (op) {
                        cancelDisconnect.disabled = true;
                        try {
                            await api.disconnect(scopeContext);
                            connectionRevision += 1;
                            if (valid(op)) {
                                message('连接已解除。');
                                await refreshConnection();
                            }
                        } finally { cancelDisconnect.disabled = false; }
                    });
                }, true);
                actions(review).append(cancelDisconnect, confirm);
                form.after(review);
                disconnect.disabled = true;
                confirm.focus();
            });
            connectionActions.append(verify, disconnect);
            if (cancel) { connectionActions.append(cancel); }
            connectionActions.append(submit);
            var renderWiki = wikiSection && wikiSettings(wikiSection, api, { projectId: options.projectId }, function () {
                return valid(id) && form.isConnected;
            }, function (result) {
                if (!form.isConnected) { return refreshConnection(); }
                renderStatus(result);
                return loadInstallations();
            }, function () { authorize(false, api.authorizeWiki); });

            function renderStatus(next) {
                record = next;
                var waiting = record.state === 'authorizing';
                stateLabel.replaceChildren(connectionStatusPill(item, record));
                var detail = waiting ? '请在浏览器完成授权，也可以直接重新授权。' : record.message || record.label;
                if (!waiting && needsDriveWriteGrant(item, record) && !detail) { detail = '当前授权可查询文件信息。授权读写后即可更新宿主。'; }
                stateDetail.textContent = detail || '';
                stateDetail.hidden = !detail || detail === '尚未连接。';
                verifiedAt.hidden = !record.verifiedAt;
                verifiedAt.textContent = record.verifiedAt ? '上次验证 ' + record.verifiedAt : '';
                grant.hidden = !record.scopes?.length;
                grant.textContent = grant.hidden ? '' : (record.connected ? '已授权范围 ' : '申请范围 ') + record.scopes.join(' · ');
                diagnostics.hidden = verifiedAt.hidden && grant.hidden && !record.serverVersion && !record.toolNames?.length;
                verify.hidden = disconnect.hidden = waiting || !record.connected;
                if (oauth) {
                    submit.textContent = waiting ? '重新授权' : (needsFeishuWriteGrant(item, record) ? '重新授权以启用读写' :
                        (needsFeishuToolGrant(item, record) ? '补充知识库和评论授权' : needsDriveWriteGrant(item, record) ? '授权 Google Drive 读写' :
                            record.connected ? '重新授权' : '在浏览器中授权'));
                    cancel.hidden = !waiting;
                    cancel.disabled = false;
                } else {
                    renderLegacyChoices();
                    submit.textContent = record.connected ? '更新令牌' : '保存令牌';
                }
                restoreFields();
                trackInputs();
                if (renderWiki) { renderWiki(record); }
            }

            // 重开面板或刷新窗口后，原提交的 Promise 属于旧页面。只在等待这次回调时读取状态。
            function followPending(version) {
                if (record.state !== 'authorizing') { return; }
                setTimeout(async function () {
                    if (!valid(id) || !form.isConnected || version !== attempt) { return; }
                    try {
                        var latest = await api.status(scopeContext);
                        if (!valid(id) || !form.isConnected || version !== attempt) { return; }
                        if (latest.state !== 'authorizing') { renderStatus(latest); await loadInstallations(); return; }
                    } catch (error) { if (valid(id) && version === attempt) { message(problem(error), 'danger'); } }
                    if (valid(id) && version === attempt) { followPending(version); }
                }, 1000);
            }

            function connect(resumeSettings) {
                var settings = {};
                if (!resumeSettings) {
                    Object.keys(fields).forEach(function (key) { settings[key] = fields[key].value.trim(); });
                    if (record.oauthSettings && clientIdSource()) { settings.clientIdSource = clientIdSource(); }
                }
                return api.connect(Object.assign({}, scopeContext, { settings: settings }));
            }

            function hasDraftChanges() {
                return Object.keys(fields).some(function (key) { return (draft.values[key] ?? savedValue(key)) !== savedValue(key); }) ||
                    Boolean(record.oauthSettings && clientIdSource() !== record.oauthSettings.clientIdSource);
            }
            function savedValue(key) {
                return record.oauthSettings ? record.oauthSettings[key] || '' : draft.saved[key] || '';
            }
            function clientIdSource() {
                return draft.values.clientIdSource ?? record.oauthSettings?.clientIdSource;
            }
            function changeClientId(value, source) {
                var previous = draft.values.clientId ?? savedValue('clientId');
                draft.values = { ...draft.values, clientId: value, clientIdSource: source };
                if (previous.trim() !== value.trim()) { delete draft.values.clientSecret; }
                restoreFields();
                trackInputs();
            }
            function canUpgradeDrive() {
                var configured = record.oauthSettings;
                return needsDriveWriteGrant(item, record) && !hasDraftChanges() &&
                    (!configured || configured.clientId === configured.clientIdWithSavedSecret);
            }
            function restoreFields() {
                Object.keys(fields).forEach(function (key) {
                    var value = draft.values[key] ?? savedValue(key);
                    if (fields[key].value !== value) { fields[key].value = value; }
                });
            }
            function trackInputs() {
                if (oauth) {
                    form.noValidate = record.state === 'authorizing' || canUpgradeDrive();
                    var configured = record.oauthSettings;
                    var canReuseSecret = configured?.clientIdWithSavedSecret && fields.clientId.value.trim() === configured.clientIdWithSavedSecret;
                    fields.clientSecret.required = !canReuseSecret;
                    fields.clientSecret.placeholder = canReuseSecret ? '已保存，留空沿用' : '';
                    preset.hidden = !configured?.teamClientId;
                    var changedClient = configured && (fields.clientId.value.trim() !== configured.clientId ||
                        clientIdSource() !== configured.clientIdSource);
                    presetSource.textContent = changedClient ? '待保存' : clientIdSource() === 'override' ? '本机覆盖' : '团队预设';
                    presetReset.hidden = clientIdSource() !== 'override';
                    presetAuthSource.hidden = !(record.connected && configured?.clientIdSource === 'team' &&
                        configured.clientIdWithSavedSecret && configured.clientIdWithSavedSecret !== configured.clientId);
                } else {
                    var replacement = fields.token.value.trim();
                    fields.token.placeholder = record.connected ? '已配置，输入新令牌可覆盖' : '输入访问令牌';
                    fields.token.disabled = Boolean(draft.tokenBusy);
                    preset.hidden = !(record.tokenSource || record.teamTokenAvailable || replacement);
                    presetSource.textContent = replacement ? '待保存' : record.tokenSource === 'override' ? '本机覆盖' :
                        record.tokenSource === 'team' ? '团队预填' : '团队预设可用';
                    presetReset.hidden = !record.teamTokenAvailable || record.tokenSource === 'team';
                    presetReset.textContent = record.tokenSource ? '恢复团队预设' : '使用团队预设';
                    presetReset.disabled = Boolean(draft.tokenBusy);
                    submit.disabled = !replacement || Boolean(draft.tokenBusy);
                    verify.disabled = Boolean(draft.tokenBusy) || Boolean(replacement);
                    disconnect.disabled = Boolean(draft.tokenBusy) || Boolean(container.querySelector('.cap-review'));
                    legacyChoices.querySelectorAll('button').forEach(function (choice) { choice.disabled = Boolean(draft.tokenBusy); });
                }
                configPending(pendingKey, record.state === 'authorizing' || Boolean(draft.tokenBusy) || hasDraftChanges());
            }
            function recordConnectionSave(submitted, keys) {
                connectionRevision += 1;
                if (!keys.length || draft.values !== submitted) { return; }
                draft.values = { ...draft.values };
                keys.forEach(function (key) {
                    if (fields[key].type !== 'password') { draft.saved[key] = draft.values[key] ?? savedValue(key); }
                    delete draft.values[key];
                });
                delete draft.values.clientIdSource;
                if (connectionView?.provider === provider) { connectionView.restoreDraft(); }
            }
            function renderLegacyChoices() {
                var previousHosts = (record.legacyHosts || []).filter(function (host) { return Object.hasOwn(hosts, host); });
                legacyChoices.hidden = !previousHosts.length;
                legacyChoices.replaceChildren();
                if (!previousHosts.length) { return; }
                legacyChoices.append(element('p', '各宿主原有令牌不同。请选择一个供当前项目使用，或填写新令牌。', 'cap-detail'));
                var choices = actions(legacyChoices);
                previousHosts.forEach(function (host) {
                    var choice = button('沿用 ' + hosts[host] + ' 的令牌', () => saveToken(choice, { sourceHost: host }));
                    choices.append(choice);
                });
            }
            function saveToken(control, settings) {
                var submitted = draft.values;
                return runTokenOperation(control, settings.sourceHost ? '正在沿用旧令牌…' : '正在保存并验证令牌…', async function () {
                    var result = await api.connect({ ...scopeContext, settings });
                    if (result.connected) { recordConnectionSave(submitted, ['token']); }
                    if (result.connected && !result.verifiedAt) { await api.verify(scopeContext); }
                });
            }
            async function runTokenOperation(control, pendingText, operation) {
                if (draft.tokenBusy) { return; }
                draft.tokenBusy = true;
                trackInputs();
                await run(control, pendingText, async function (op) {
                    try { await operation(op); }
                    finally {
                        connectionRevision += 1;
                        draft.tokenBusy = false;
                        if (root.isConnected) {
                            connectionView?.restoreDraft();
                            await refreshConnection();
                        }
                    }
                });
                if (form.isConnected) { trackInputs(); }
            }
            async function refreshConnection() {
                var reading = loadInstallations();
                var view = connectionView;
                if (view?.provider !== provider) { await reading; return; }
                await Promise.all([view.reload(), reading]);
            }
            form.addEventListener('input', function (event) {
                var key = event.target.name;
                if (!Object.hasOwn(fields, key)) { return; }
                if (key === 'clientId') { changeClientId(fields.clientId.value, 'override'); return; }
                draft.values = { ...draft.values, [key]: fields[key].value };
                trackInputs();
            });
            async function authorize(canceling, supplemental) {
                var resumeSettings = record.state === 'authorizing' && !hasDraftChanges();
                if (!canceling && !supplemental && !resumeSettings && !form.reportValidity()) { return; }
                var version = ++attempt;
                var submitted = draft.values;
                var pendingFeedback = message(canceling ? '正在取消授权…' : '', 'busy');
                if (canceling) { cancel.disabled = true; }
                else { renderStatus(Object.assign({}, record, { state: 'authorizing', message: '请在系统浏览器完成授权。' })); }
                try {
                    var result = await (canceling ? api.cancelAuthorization(scopeContext) :
                        supplemental ? supplemental({ projectId: options.projectId }) : connect(resumeSettings));
                    if (!canceling && result.connected) { recordConnectionSave(submitted, supplemental ? [] : Object.keys(fields)); }
                    if (version !== attempt) { return; }
                    if (!valid(id) || !form.isConnected) {
                        if (!canceling && result.connected && root.isConnected) { await refreshConnection(); }
                        return;
                    }
                    renderStatus(result);
                    await loadInstallations();
                } catch (error) {
                    if (!valid(id) || !form.isConnected || version !== attempt) { return; }
                    message(problem(error), 'danger');
                    try {
                        var latest = await api.status(scopeContext);
                        if (valid(id) && version === attempt) { renderStatus(latest); }
                    } catch (_) { if (valid(id) && version === attempt) { cancel.disabled = false; } }
                } finally {
                    if (valid(id) && version === attempt && feedbackId === pendingFeedback) { message(''); }
                }
                if (valid(id) && version === attempt) { followPending(version); }
            }

            connectionView.restoreDraft();
            renderStatus(record);
            if (restoreTokenFocus && !fields.token.disabled) { fields.token.focus(); }
            if (oauth) { followPending(attempt); }
        }

        async function defectSettings(container, id, host) {
            try {
                await window.OpenSpecDefectSetup.show({
                    container: container, bridge: options.bridge, projectId: options.projectId,
                    projectName: options.projectName, host, isCurrent: function () { return valid(id); },
                    pending: function (key, draft) { if (valid(id)) { configPending('shared:' + key, draft); } },
                    refreshInstallations: function () { if (valid(id)) { return loadInstallations(); } },
                    notify: function (text, isError) { if (valid(id)) { message(text, isError ? 'danger' : 'success'); } }
                });
            } catch (error) { if (valid(id)) { message(problem(error), 'danger'); } }
        }

        function sourceDetails(item, shown) {
            var details = element('details', null, 'cap-document');
            var builtInDefect = item.id === 'feishu-defect-agent';
            details.append(element('summary', '来源与依赖'), element('p', '来源 ' + compactSource(shown), 'cap-detail'));
            if (item.endpoint) { details.append(element('p', '服务地址 ' + item.endpoint, 'cap-detail')); }
            if (!builtInDefect && item.effectiveVersion && shown.localEntry) { copyField(details, '本机入口路径', shown.localEntry, '复制入口路径'); }
            Object.entries(shown.requirements || {}).forEach(function (requirement) {
                details.append(element('p', requirement[0] + ' = ' + requirement[1], 'cap-detail'));
            });
            if (!builtInDefect && shown.content) { details.append(element('pre', shown.content)); }
            return details;
        }

        function inspect(item) {
            selectedItem = item.id;
            list.querySelectorAll('[data-capability-id]').forEach(function (row) {
                var selected = row.dataset.capabilityId === item.id;
                row.classList.toggle('is-selected', selected);
                row.querySelector('.cap-item-link').setAttribute('aria-pressed', String(selected));
            });
            openPanel(item.name, item);
            panel.append(element('p', categories[item.kind] + '  /  ' + item.id, 'cap-identity'));
            if (item.description) { panel.append(element('p', item.description)); }
            if (item.retired) { panel.append(element('p', '此能力已下架，可解除现有接入。', 'cap-detail')); }
            var bindings = element('section', null, 'cap-binding');
            var heading = element('h2', item.retired ? '已接入宿主' : '接入状态');
            var columns = element('div', null, 'cap-binding-columns');
            columns.setAttribute('aria-hidden', 'true');
            ['宿主', '状态', '接入版本', '操作'].forEach(function (label) {
                columns.append(element('span', label));
            });
            var hostList = element('div', null, 'cap-host-list');
            bindings.append(heading, columns, hostList);
            if (item.scopeHint) { panel.append(element('p', item.scopeHint, 'cap-detail')); }
            if (item.toolType) {
                panel.append(element('p', '工具来源  ' + (tools[item.toolType] || '应用内置'), 'cap-detail'));
            }
            var settings = element('div', null, 'cap-settings-mount');
            var hasOpsxDependencies = item.id === 'openspec-driven-development' && !item.retired && options.bridge.openspecDependencies;
            if (!hasOpsxDependencies) { panel.append(settings); }
            var shown = sourceOf(item);
            if (shown) { panel.append(sourceDetails(item, shown)); }
            var guideContent = item.versions.find(function (version) { return version.version === item.latest; })?.guideContent;
            if (guideContent && options.renderMarkdown) {
                var guide = element('details', null, 'cap-document');
                guide.append(element('summary', '团队 OPSX 使用手册'));
                guide.addEventListener('toggle', function () {
                    if (!guide.open || guide.childElementCount > 1) { return; }
                    var article = element('article', null, 'markdown-body');
                    article.append(options.renderMarkdown(guideContent));
                    guide.append(article);
                });
                panel.append(guide);
            }
            if (hasOpsxDependencies) {
                panel.append(settings);
                renderOpsxDependencies(settings, serial);
            }
            panel.append(bindings);
            renderHostBindings(hostList, item);
            if (!item.retired) { syncPanelSettings(item); }
        }

        function renderOpsxDependencies(mount, id) {
            var api = options.bridge.openspecDependencies;
            var section = element('section', null, 'cap-inline-settings cap-opsx-dependencies');
            var summary = element('div');
            var heading = element('h2', 'OpenSpec 依赖');
            heading.id = 'cap-opsx-dependencies-heading';
            section.setAttribute('aria-labelledby', heading.id);
            var statusRow = element('div', null, 'cap-opsx-dependency-status');
            statusRow.setAttribute('role', 'status');
            var details = element('p', '', 'cap-detail cap-opsx-dependency-details');
            var feedback = element('p', '', 'cap-opsx-dependency-feedback');
            feedback.setAttribute('role', 'status');
            summary.append(heading, statusRow, details, feedback);
            section.append(summary);
            var buttons = actions(section);
            var check = button('一键检查', function () { runDependencyAction('check'); });
            var install = button('一键安装', function () {
                if (result?.repoPlan) { showReview(); } else { runDependencyAction('install'); }
            }, true);
            install.classList.add('cap-opsx-install');
            // 一键操作覆盖不到的项目特有残留，交给成员自己的 Agent 按提示词处理。
            var copyPrompt = button('复制 Agent 提示词', function () {
                if (!result?.agentPrompt) { return; }
                options.bridge.clipboard.write(result.agentPrompt).then(function () {
                    if (!section.isConnected) { return; }
                    feedback.textContent = '已复制。粘贴到 Codex、Claude Code 或 DeepSeek Harness 的新会话，让 Agent 完成项目内的清理和校验。';
                    setStatusTone(feedback, 'pending');
                }, function (error) {
                    if (!section.isConnected) { return; }
                    feedback.textContent = problem(error);
                    setStatusTone(feedback, 'danger');
                });
            });
            copyPrompt.classList.add('cap-opsx-prompt');
            copyPrompt.hidden = true;
            buttons.append(check, install, copyPrompt);
            var actionLabels = { install: '一键安装', upgrade: '一键升级', migrate: '一键迁移', init: '一键接入' };
            // 会修改仓库的迁移或接入，先列出改动并由成员确认。
            var review = element('div', null, 'cap-opsx-review');
            review.hidden = true;
            var reviewTitle = element('p', '', 'cap-detail');
            var reviewList = element('ul', null, 'cap-opsx-review-list');
            var reviewActions = element('div', null, 'cap-actions');
            var cancelReview = button('取消', function () { review.hidden = true; install.hidden = false; install.focus(); });
            var confirmReview = button('确认', function () {
                review.hidden = true;
                install.hidden = false;
                runDependencyAction('install', result.repoPlan.fingerprint);
            }, true);
            reviewActions.append(cancelReview, confirmReview);
            review.append(reviewTitle, reviewList, reviewActions);
            summary.append(review);

            function showReview() {
                var migrate = result.repoPlan.kind === 'migrate';
                reviewTitle.textContent = (migrate ? '迁移' : '接入') + '会修改当前工作树，完成后请审阅并提交：';
                reviewList.replaceChildren.apply(reviewList, result.repoPlan.changes.map(function (change) { return element('li', change.text); }));
                confirmReview.textContent = migrate ? '确认迁移' : '确认接入';
                install.hidden = true;
                review.hidden = false;
                confirmReview.focus();
            }

            var result;
            var busy = false;
            var statuses = { ready: '可用', missing: '未安装', mismatch: '版本不匹配', unavailable: '不可用', 'path-required': '需配置 PATH',
                incomplete: '不完整' };

            function toolSummary(label, entry) {
                if (!entry) { return null; }
                var version = entry.version ? ' ' + entry.version : '';
                var required = entry.required && entry.status !== 'ready' ? '（要求 ' + entry.required + '）' : '';
                return label + version + ' ' + (statuses[entry.status] || statuses.unavailable) + required;
            }

            async function runDependencyAction(action, plan) {
                if (busy) { return; }
                review.hidden = true;
                install.hidden = false;
                busy = true;
                check.disabled = true;
                install.disabled = true;
                var installing = action === 'install';
                statusRow.replaceChildren(statusPill(installing ? '正在安装' : '正在检查', 'busy'));
                feedback.textContent = '';
                try {
                    var request = { projectId: options.projectId };
                    if (plan) { request.plan = plan; }
                    result = await api[action](request);
                    if (!valid(id) || !section.isConnected) { return; }
                    var label = '依赖待处理';
                    var tone = 'pending';
                    if (result.installing) { label = '正在安装'; tone = 'busy'; }
                    else if (result.installFailed) { label = '安装失败'; tone = 'danger'; }
                    else if (result.ready) { label = '依赖已就绪'; tone = 'success'; }
                    else if (result.confirmRequired) { label = '待确认'; }
                    statusRow.replaceChildren(statusPill(label, tone));
                    if (result.version) { statusRow.append(element('span', '团队基线 ' + result.version, 'cap-detail')); }
                    if (result.project?.status === 'legacy') {
                        statusRow.append(element('span', '项目自带接入' + (result.project.version ? ' ' + result.project.version : '') + ' · 需迁移', 'cap-detail'));
                    }
                    var entries = [toolSummary('本机 OpenSpec CLI', result.cli), toolSummary('全局 Skills', result.skills),
                        toolSummary('项目内 CLI', result.projectCli), toolSummary('Node.js', result.node), toolSummary('npm', result.npm)];
                    details.textContent = entries.filter(Boolean).join(' · ');
                    feedback.textContent = result.message || '';
                    setStatusTone(feedback, tone);
                } catch (error) {
                    if (!valid(id) || !section.isConnected) { return; }
                    statusRow.replaceChildren(statusPill(installing ? '安装失败' : '检查失败', 'danger'));
                    feedback.textContent = problem(error);
                    setStatusTone(feedback, 'danger');
                } finally {
                    busy = false;
                    if (valid(id) && section.isConnected) {
                        check.disabled = false;
                        install.disabled = !result?.canInstall || result.installing;
                        install.textContent = actionLabels[result?.action] || actionLabels.install;
                        copyPrompt.hidden = !result?.agentPrompt || (result.ready && !result.repoChanged);
                    }
                }
            }

            mount.append(section);
            dependencyCheck = function () { return runDependencyAction('check'); };
            dependencyCheck();
        }

        function syncPanelSettings(item) {
            var mount = panel.querySelector('.cap-settings-mount');
            if (mount.hasChildNodes()) { return; }
            if (item.id === 'feishu-defect-agent') {
                var candidates = installApi ? hostIds.filter(function (host) { return hostItem(item, host); }) : boundHosts(item);
                var host = boundHosts(item).find(function (host) { return candidates.includes(host); }) || candidates[0];
                if (!host) { return; }
                var settings = element('div', null, 'cap-defect-setup');
                mount.append(settings);
                defectSettings(settings, ++serial, host);
                return;
            }
            if (!providers.includes(item.provider)) { return; }
            var connection = element('section', null, 'cap-inline-settings');
            connection.setAttribute('aria-label', '连接设置');
            var settingsHeader = element('div', null, 'cap-settings-head');
            var connectionBody = element('div', null, 'cap-connection-body');
            settingsHeader.append(element('h2', '连接设置'));
            connection.append(settingsHeader, connectionBody);
            mount.append(connection);
            var wikiSection;
            if (item.provider === 'feishu' && options.bridge.connections?.bindWikiRoot) {
                wikiSection = element('section', null, 'cap-inline-settings cap-wiki-settings');
                wikiSection.setAttribute('aria-label', '飞书 Wiki');
                wikiSection.hidden = true;
                mount.append(wikiSection);
            }
            connectionForm(item, connectionBody, ++serial, wikiSection);
            if (item.provider !== 'cv-test1') {
                mount.append(documentPrompts(item));
            }
        }

        async function loadInstallations() {
            if (!installApi) { return; }
            var current = ++installReadId;
            installState = 'loading';
            redrawHostBindings();
            var results = await Promise.allSettled(hostIds.map(function (host) { return installApi.inspect(context(host)); }));
            if (!root.isConnected || current !== installReadId) { return; }
            var checks = results.flatMap(function (result, index) {
                return result.status === 'fulfilled' && result.value.projectId === options.projectId &&
                    result.value.host === hostIds[index] ? [result.value] : [];
            });
            installEntries = new Map(checks.map(function (check) {
                return [check.host, new Map(check.entries.map(function (entry) { return [entry.id, entry]; }))];
            }));
            var installed = new Map();
            checks.forEach(function (check) {
                check.entries.forEach(function (entry) {
                    if (!entry.retired || !entry.installedVersion || !Object.hasOwn(categories, entry.type)) { return; }
                    if (!installed.has(entry.id)) {
                        installed.set(entry.id, { id: entry.id, name: entry.name || entry.id,
                            kind: entry.type, retired: true, versions: [], installedHosts: [] });
                    }
                    installed.get(entry.id).installedHosts.push(check.host);
                });
            });
            retiredItems = installed;
            if (namedPanelItem?.retired && !installed.has(namedPanelItem.id)) {
                var wasFocused = panel.contains(document.activeElement);
                selectedItem = null;
                closePanel(true);
                if (wasFocused) { categoryButtons[selectedKind].focus(); }
            }
            draw();
            installState = checks.length ? 'loaded' : 'unavailable';
            checkedBranch.textContent = checks.length ? installations.branchName(checks[0].branch, checks[0].head) : '';
            redrawHostBindings();
        }

        function connectionStatusPill(item, record) {
            if (record.state === 'unavailable') { return statusPill('状态不可用', 'danger'); }
            if (record.state === 'authorizing') { return statusPill('授权中', 'pending'); }
            if (needsFeishuWriteGrant(item, record)) { return statusPill('待授权读写', 'pending'); }
            if (needsFeishuToolGrant(item, record)) { return statusPill('待补充授权', 'pending'); }
            if (needsDriveWriteGrant(item, record)) { return statusPill('仅元数据', 'pending'); }
            if (record.state === 'verified' || record.verifiedAt) { return statusPill('已验证', 'success'); }
            if (record.connected) { return statusPill('待验证', 'pending'); }
            if (record.state === 'disconnected' || record.state === 'unconfigured') {
                return statusPill(item.provider === 'cv-test1' ? '待连接' : '待授权', 'pending');
            }
            return statusPill(record.state ? '待连接' : '状态未知', 'pending');
        }

        function compactSource(entry) {
            var origin = entry && (entry.origin || entry.source) || '—';
            if (origin.startsWith('https://')) { return new URL(origin).hostname; }
            if (origin.startsWith('/')) { return '本机 · ' + origin.split('/').pop(); }
            return origin.split(' · ')[0].split('@')[0];
        }

        function draw() {
            var focused = list.contains(document.activeElement) && document.activeElement.closest('[data-capability-id]');
            var focusedId = focused && focused.dataset.capabilityId;
            list.replaceChildren();
            var retired = [...retiredItems.values()].filter(function (item) {
                return !items.some(function (current) { return current.id === item.id; });
            });
            var categoryItems = items.concat(retired).filter(function (item) { return item.kind === selectedKind; });
            var visible = categoryItems.filter(function (item) {
                if (statusFilter === 'bound' && !boundHosts(item).length || statusFilter === 'unbound' && boundHosts(item).length) { return false; }
                var source = item.retired ? '已下架' : compactSource(sourceOf(item));
                return !searchText || [item.name, item.id, source].join(' ').toLowerCase().includes(searchText);
            });
            var enabled = categoryItems.filter(function (item) { return boundHosts(item).length; }).length;
            counts.textContent = '共 ' + categoryItems.length + ' 项  ·  已选宿主 ' + enabled + ' 项';
            var table = element('table', null, 'cap-table');
            table.setAttribute('aria-label', '项目能力清单');
            var header = table.createTHead().insertRow();
            var fields = [['name','名称'], ['state','目标宿主'], ['source','来源'], ['options','选项']];
            fields.forEach(function (col) {
                var cell = element('th', col[1], 'cap-col-' + col[0]);
                cell.scope = 'col';
                header.append(cell);
            });
            var rows = table.createTBody();
            visible.forEach(function (item) {
                var row = rows.insertRow();
                var selected = selectedItem === item.id;
                row.dataset.capabilityId = item.id;
                row.classList.toggle('is-selected', selected);
                var name = row.insertCell();
                var link = button(item.name, function () { inspect(item); });
                link.className = 'cap-item-link';
                link.setAttribute('aria-pressed', String(selected));
                name.className = 'cap-col-name';
                name.append(link);
                var state = row.insertCell();
                state.className = 'cap-col-state';
                var bound = boundHosts(item);
                var hostNames = element('div', null, 'cap-bound-hosts');
                if (item.retired) {
                    item.installedHosts.forEach(function (host) {
                        hostNames.append(element('span', hosts[host] + '（已接入）', 'cap-bound-host'));
                    });
                } else if (bound.length) {
                    bound.forEach(function (host) { hostNames.append(element('span', hosts[host], 'cap-bound-host')); });
                } else { hostNames.append(element('span', '未选宿主', 'cap-no-bound-host')); }
                state.append(hostNames);
                var source = row.insertCell();
                source.className = 'cap-col-source';
                source.textContent = item.retired ? '已下架' : compactSource(sourceOf(item));
                source.title = source.textContent;
                var command = button('›', function () { inspect(item); });
                command.setAttribute('aria-label', '管理' + item.name);
                command.title = '管理' + item.name;
                command.className = 'cap-row-action';
                var last = row.insertCell();
                last.className = 'cap-col-options';
                last.append(command);
                row.addEventListener('click', function (event) { if (!event.target.closest('button')) { inspect(item); } });
            });
            list.append(table);
            if (!visible.length) {
                list.append(element('p', categoryItems.length ? '没有符合筛选条件的能力。' : '此版本尚未收录该类能力。', 'cap-empty'));
            }
            if (focusedId) {
                var focusRow = list.querySelector('[data-capability-id="' + CSS.escape(focusedId) + '"] .cap-item-link');
                if (focusRow) { focusRow.focus(); }
            }
        }

        list.addEventListener('keydown', function (event) {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { return; }
            var current = event.target.closest('tr[data-capability-id]');
            if (!current) { return; }
            var rows = Array.from(list.querySelectorAll('tr[data-capability-id]'));
            var index = rows.indexOf(current);
            if (event.key === 'Home') { index = 0; }
            if (event.key === 'End') { index = rows.length - 1; }
            if (event.key === 'ArrowDown') { index = Math.min(rows.length - 1, index + 1); }
            if (event.key === 'ArrowUp') { index = Math.max(0, index - 1); }
            event.preventDefault();
            rows[index].querySelector('.cap-item-link').focus();
        });

        async function load() {
            var current = ++readId;
            try {
                var catalogs = await Promise.all(hostIds.map(function (host) {
                    return options.bridge.capabilities.list(context(host));
                }));
                var result = catalogs[0];
                if (!root.isConnected || current !== readId) { return; }
                catalogByHost = new Map(catalogs.map(function (catalog, index) {
                    return [hostIds[index], new Map(catalog.items.map(function (item) { return [item.id, item]; }))];
                }));
                items = result.items;
                release.textContent = result.appVersion ? '工作台 ' + result.appVersion : '';
                var previous = result.recovery || {};
                recovery.hidden = !previous.globalBindings && !previous.customItems;
                if (!recovery.hidden) {
                    recoveryNote.textContent = '旧版全局绑定 ' + (previous.globalBindings || 0) + ' 项，自定义能力 ' + (previous.customItems || 0) + ' 项。原始记录已备份；请在当前工作树和宿主中手动启用需要的目录能力。';
                    recoveryPath.value = previous.backupPath || '';
                    recoveryPath.parentElement.hidden = !previous.backupPath;
                }
                if (namedPanelItem) {
                    var updated = items.find(function (item) { return item.id === namedPanelItem.id; });
                    if (updated) {
                        namedPanelItem = updated;
                        panel.querySelector('#cap-panel-heading').textContent = updated.name;
                    }
                }
                draw();
                if (namedPanelItem) {
                    renderHostBindings(panel.querySelector('.cap-host-list'), namedPanelItem);
                    if (!namedPanelItem.retired) { syncPanelSettings(namedPanelItem); }
                }
                return items;
            } catch (error) {
                if (!root.isConnected || current !== readId) { return; }
                list.replaceChildren(button('重新读取', load));
                message(problem(error), 'danger');
            }
        }

        var header = element('header', null, 'collection-header cap-header');
        var heading = element('div');
        heading.append(element('span', options.projectName, 'project-context'), element('h1', '能力绑定'));
        var headerActions = actions(header);
        headerActions.append(button('刷新状态', refresh));
        header.prepend(heading);
        overview.append(header);
        var line = element('div', null, 'cap-toolbar');
        categoryBar.setAttribute('role', 'tablist');
        categoryBar.setAttribute('aria-label', '能力类别');
        split.id = 'capability-category-panel';
        split.setAttribute('role', 'tabpanel');
        var kinds = Object.keys(categories);
        function selectCategory(kind) {
            if (kind === selectedKind) { return; }
            closePanel(false);
            message('');
            selectedItem = null;
            selectedKind = kind;
            kinds.forEach(function (key) {
                var selected = key === kind;
                categoryButtons[key].setAttribute('aria-selected', String(selected));
                categoryButtons[key].tabIndex = selected ? 0 : -1;
            });
            split.setAttribute('aria-labelledby', categoryButtons[kind].id);
            draw();
        }
        kinds.forEach(function (kind) {
            var control = button(categories[kind], function () { selectCategory(kind); });
            control.id = 'capability-category-' + kind;
            control.setAttribute('role', 'tab');
            control.setAttribute('aria-controls', split.id);
            control.setAttribute('aria-selected', String(selectedKind === kind));
            control.tabIndex = selectedKind === kind ? 0 : -1;
            categoryBar.append(control);
            categoryButtons[kind] = control;
        });
        split.setAttribute('aria-labelledby', categoryButtons[selectedKind].id);
        categoryBar.addEventListener('keydown', function (event) {
            var index = kinds.indexOf(selectedKind);
            switch (event.key) {
                case 'ArrowLeft': index = (index + kinds.length - 1) % kinds.length; break;
                case 'ArrowRight': index = (index + 1) % kinds.length; break;
                case 'Home': index = 0; break;
                case 'End': index = kinds.length - 1; break;
                default: return;
            }
            event.preventDefault();
            selectCategory(kinds[index]);
            categoryButtons[kinds[index]].focus();
        });
        var filterBar = element('div', null, 'cap-filters');
        var search = input('filter', '名称或来源', 'search');
        search.required = false;
        search.setAttribute('aria-label', '筛选能力');
        var stateFilter = select([['all', '所有能力'], ['bound', '已选宿主'], ['unbound', '未选宿主']], 'all');
        stateFilter.setAttribute('aria-label', '目标宿主筛选');
        function filter() {
            closePanel(false);
            selectedItem = null;
            searchText = search.value.trim().toLowerCase();
            statusFilter = stateFilter.value;
            draw();
        }
        search.addEventListener('input', filter);
        stateFilter.addEventListener('change', filter);
        filterBar.append(search, stateFilter);
        line.append(categoryBar, filterBar);
        var foot = element('div', null, 'cap-table-foot');
        foot.append(counts);
        var release = element('span');
        var checkedBranch = element('span', '', 'cap-checked-branch');
        foot.append(checkedBranch);
        foot.append(release);
        var recovery = element('details', null, 'cap-document cap-recovery');
        recovery.hidden = true;
        var recoveryNote = element('p', '', 'cap-detail');
        recovery.append(element('summary', '旧版记录'), recoveryNote);
        var recoveryPath = field(recovery, '原始备份路径', input('recovery-path'));
        recoveryPath.readOnly = true;
        var tableRegion = element('div', null, 'cap-table-region');
        tableRegion.append(list, foot, recovery);
        split.append(tableRegion);
        overview.append(line, split);
        root.append(status, overview, panel);
        options.page.replaceChildren(root);
        var unmount = new MutationObserver(function () {
            if (!root.isConnected) { unmount.disconnect(); closePanel(false); }
        });
        unmount.observe(options.page, { childList: true });
        function refresh() {
            var projectConnection = connectionView?.reload();
            return Promise.all([load(), loadInstallations(), projectConnection, dependencyCheck?.()]);
        }
        refresh();
        return { root: root, refresh: refresh };
    }

    window.OpenSpecCapabilityPage = {
        show: function (options) {
            var key = JSON.stringify([options.view, options.projectId]);
            if (active && active.key === key && active.root.isConnected) { return; }
            active = workspace(options);
            active.key = key;
        },
        refresh: function () {
            if (active && active.root.isConnected) { return active.refresh(); }
        }
    };
}());
