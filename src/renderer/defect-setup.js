(function () {
    'use strict';

    const { statusPill, setStatusTone } = window.OpenSpecWorkbenchStatus;

    function node(tag, text, className) {
        const el = document.createElement(tag);
        if (text != null) { el.textContent = text; }
        if (className) { el.className = className; }
        return el;
    }

    function button(text, click, primary) {
        const el = node('button', text, primary ? 'primary-command' : 'secondary-command');
        el.type = 'button';
        el.addEventListener('click', click);
        return el;
    }

    function showFeedback(element, text, tone = 'neutral') {
        setStatusTone(element, tone);
        element.textContent = text;
    }

    function field(group, title, value, onChange, options = {}) {
        const label = node('label', null, 'df-field');
        label.append(node('span', title));
        const input = node(options.choices ? 'select' : 'input');
        if (options.choices) { for (const [key, name] of options.choices) { input.add(new Option(name, key)); } }
        else {
            input.type = options.type || 'text';
            input.autocomplete = options.autocomplete || 'off';
            input.spellcheck = false;
            input.placeholder = options.hint || '';
        }
        input.value = value || '';
        input.required = Boolean(options.required);
        input.addEventListener(options.choices ? 'change' : 'input', () => onChange(input.value));
        label.append(input);
        group.append(label);
        return input;
    }

    function hostFromLink(value) {
        try {
            const url = new URL(value.trim());
            if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
                ['project.feishu.cn', 'meegle.com'].includes(url.hostname)) { return url.hostname; }
        } catch { /* 空输入或空间名称使用当前域名。 */ }
        return '';
    }

    function presetControls(input, resetLabel, onReset) {
        const row = node('div', null, 'df-preset');
        const label = node('span');
        let restoring = false;
        let useTeamDefault = false;
        const reset = button('恢复团队预设', () => {
            restoring = true;
            useTeamDefault = true;
            onReset();
            restoring = false;
        });
        input.addEventListener('input', () => { if (!restoring) { useTeamDefault = false; } });
        reset.className = 'text-command';
        reset.setAttribute('aria-label', resetLabel);
        row.append(label, reset);
        const fieldLabel = input.closest('label');
        const wrapper = node('div', null, 'df-preset-field');
        fieldLabel.before(wrapper);
        wrapper.append(fieldLabel, row);
        return {
            get useTeamDefault() { return useTeamDefault; },
            saved() { useTeamDefault = false; },
            update(teamValue, overridden, savedValue, disabled = false) {
                row.hidden = !teamValue;
                reset.hidden = useTeamDefault || (!overridden && input.value.trim() === teamValue);
                reset.disabled = disabled;
                label.textContent = useTeamDefault || input.value.trim() !== savedValue
                    ? '待保存' : overridden ? '本机覆盖' : '团队预设';
            }
        };
    }

    function settingsForm(values, { save, queryProject, projectAuthorization, isCurrent, settings, feedback: saveFeedback }) {
        const form = node('form', null, 'df-form');
        const savedProjectLink = settings.projectLink ?? (values.projectSpace ? 'https://' + values.host + '/' + values.projectSpace + '/overview' : '');
        let queriedLink = settings.projectLinkNeedsLookup ? '' : savedProjectLink;
        const link = field(form, '飞书项目链接', savedProjectLink, () => {
            revision++;
            choices.replaceChildren();
            if (link.value.trim() === queriedLink) { drawTypeChoice(); }
            showLookup('');
        }, { hint: '粘贴飞书项目空间链接' });
        const projectPreset = presetControls(link, '恢复飞书项目链接的团队预设', () => {
            link.value = settings.teamProjectLink;
            link.dispatchEvent(new Event('input', { bubbles: true }));
            link.focus();
        });
        form.updateProjectPreset = result => {
            settings = result;
            projectPreset.update(settings.teamProjectLink, settings.projectLinkOverridden, settings.projectLink ?? savedProjectLink);
        };
        form.projectPreset = projectPreset;
        form.updateProjectPreset(settings);
        link.addEventListener('input', () => form.updateProjectPreset(settings));
        const search = button('查询项目', findProject);
        const feedback = node('p', '', 'df-feedback');
        feedback.setAttribute('role', 'status');
        const choices = node('div', null, 'df-project-choices');
        const resolution = node('div', null, 'df-project-resolution');
        resolution.append(feedback, choices);

        let revision = 0;
        let types = [];
        let needsType = false;

        function selectedAccount() {
            return { projectHost: hostFromLink(link.value) || values.host };
        }

        function drawTypeChoice() {
            if (!needsType || !types.length) { return; }
            field(choices, '缺陷工作项类型', values.workItemType, value => { values.workItemType = value; }, {
                choices: [['', '选择类型'], ...types.map(item => [item.key, item.name])]
            });
        }

        link.addEventListener('keydown', event => {
            if (event.key !== 'Enter' || event.isComposing) { return; }
            event.preventDefault();
            findProject();
        });

        async function findProject() {
            if (search.disabled) { return false; }
            const pasted = link.value.trim();
            const query = pasted || (!queriedLink && values.projectKey);
            if (!query || (pasted && !hostFromLink(pasted))) {
                showLookup('请粘贴飞书项目空间链接。', 'danger');
                link.focus();
                return false;
            }
            const startRevision = revision;
            const stillCurrent = () => isCurrent() && startRevision === revision;
            search.disabled = true;
            showLookup('正在查询飞书项目…', 'busy');
            try {
                const result = await queryProject({ query, ...selectedAccount() });
                if (!stillCurrent()) { return false; }
                const sameSpace = values.projectKey === result.projectKey && values.host === result.projectHost;
                types = result.workItemTypes;
                const type = sameSpace && types.some(item => item.key === values.workItemType)
                    ? values.workItemType : result.workItemType;
                values.projectKey = result.projectKey;
                values.host = result.projectHost;
                values.projectSpace = result.projectSpace;
                values.workItemType = type;
                queriedLink = pasted || (result.projectSpace ? 'https://' + values.host + '/' + result.projectSpace + '/overview' : '');
                link.value = queriedLink;
                needsType = !type;
                form.dispatchEvent(new Event('input', { bubbles: true }));
                choices.replaceChildren();
                drawTypeChoice();
                const followup = types.length ? '，请选择缺陷工作项类型。' : '，此空间暂无可用的工作项类型。';
                showLookup('已找到 ' + result.name + (type ? '' : followup), type ? 'success' : 'pending');
                return true;
            } catch (error) {
                if (stillCurrent()) { showLookup(errorText(error), 'danger'); }
                return false;
            } finally {
                search.disabled = false;
                if (feedback.textContent === '正在查询飞书项目…') { showLookup(''); }
            }
        }

        function showLookup(text, tone) {
            showFeedback(feedback, text, tone);
        }

        form.projectAccount = selectedAccount;
        const submit = node('button', '保存项目配置', 'primary-command');
        submit.type = 'submit';
        const actions = node('div', null, 'df-actions');
        actions.append(search, resolution, submit);
        form.append(projectAuthorization, actions, saveFeedback);
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (submit.disabled || search.disabled) { return; }
            submit.disabled = true;
            try {
                if ((link.value.trim() !== queriedLink || !values.projectKey) && !await findProject()) { return; }
                if (!values.workItemType) {
                    showLookup(types.length ? '请选择缺陷工作项类型。' : '请先查询有可用工作项类型的飞书项目。', 'pending');
                    return;
                }
                await save();
            } finally { submit.disabled = false; }
        });
        return form;
    }

    function errorText(error) {
        return (error.message || '操作失败').replace(/^Error invoking remote method '[^']+': Error: /, '');
    }

    const hostLabels = { codex: 'Codex', claude: 'Claude Code', dsh: 'DeepSeek Harness' };

    function showMigration(container, hosts, subject, { adopt, isCurrent, onAdopt }) {
        container.replaceChildren();
        if (!hosts?.length) { return; }
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', '选择已有' + subject);
        const hint = node('p', '各宿主的旧' + subject + '不同，请选择一份供当前工作树共用。原有配置保留在本机。', 'df-feedback');
        setStatusTone(hint, 'pending');
        const actions = node('div', null, 'df-actions');
        const feedback = node('p', '', 'df-feedback');
        feedback.setAttribute('role', 'status');
        const choices = hosts.map(host => button('使用 ' + hostLabels[host] + ' 的配置', async () => {
            choices.forEach(choice => { choice.disabled = true; });
            showFeedback(feedback, '正在应用已有配置…', 'busy');
            try {
                const result = await adopt(host);
                if (isCurrent()) { onAdopt(result); }
            } catch (error) {
                if (isCurrent()) { showFeedback(feedback, errorText(error), 'danger'); }
            } finally {
                choices.forEach(choice => { choice.disabled = false; });
            }
        }));
        actions.append(...choices);
        container.append(hint, actions, feedback);
    }

    const authStatus = {
        missing: ['缺少工具', 'pending'],
        installing: ['安装中', 'busy'],
        configure: ['待配置', 'pending'],
        login: ['待登录', 'pending'],
        pending: ['等待授权', 'pending'],
        verified: ['已核验', 'success'],
        unverified: ['待核验', 'pending'],
        error: ['检查失败', 'danger']
    };

    function renderAccountHeading(heading, title, part) {
        heading.replaceChildren(node('strong', title));
        if (part) { heading.append(statusPill(...(authStatus[part.state] || ['待检查', 'pending']))); }
    }

    function showNotificationSettings({ body, personal, recipient, call, isCurrent, refreshAccounts, refreshInstallations, pending }) {
        const app = node('form', null, 'df-auth-row df-account-configuration');
        const appTitle = node('div', null, 'df-auth-heading');
        renderAccountHeading(appTitle, '飞书应用');
        const appStatus = node('p', '', 'df-account-detail');
        const credentials = node('div', null, 'df-credentials');
        const appId = field(credentials, 'App ID', '', () => {}, { required: true });
        const appSecret = field(credentials, 'App Secret', '', () => {}, { type: 'password', autocomplete: 'new-password' });
        const appActions = node('div', null, 'df-actions');
        const saveApp = node('button', '保存飞书应用', 'primary-command');
        saveApp.type = 'submit';
        const appFeedback = node('p', '', 'df-feedback');
        showFeedback(appFeedback, '正在读取飞书应用设置…', 'busy');
        appFeedback.setAttribute('role', 'status');
        const retryRead = button('重新读取设置', () => load({ preserveInputs: Boolean(settings) }));
        retryRead.hidden = true;
        appActions.append(saveApp, retryRead);
        const runtimeNote = node('p', '', 'df-account-detail');
        const migration = node('div', null, 'df-migration');
        app.append(appTitle, appStatus, migration, credentials, appActions, appFeedback, runtimeNote);

        const mapping = node('form', null, 'df-account-configuration');
        const mappingTitle = node('div', null, 'df-section-header');
        mappingTitle.append(node('h2', '收件人映射'));
        mapping.append(mappingTitle, node('p', '首次绑定在浏览器完成。已验证的映射随工作台版本同步。', 'df-account-detail'));
        const callback = field(mapping, 'OAuth 回调地址', '', () => {}, { type: 'url', required: true });
        const appPreset = presetControls(appId, '恢复飞书 App ID 的团队预设', () => {
            if (appId.value.trim() !== settings.teamDefaults.appId) { appSecret.value = ''; }
            appId.value = settings.teamDefaults.appId;
            appId.dispatchEvent(new Event('input', { bubbles: true }));
            appId.focus();
        });
        const callbackPreset = presetControls(callback, '恢复 OAuth 回调地址的团队预设', () => {
            callback.value = settings.teamDefaults.callbackUrl;
            callback.dispatchEvent(new Event('input', { bubbles: true }));
            callback.focus();
        });
        const mappingActions = node('div', null, 'df-actions');
        const saveMapping = node('button', '保存回调地址', 'primary-command');
        saveMapping.type = 'submit';
        const openMapping = button('打开收件人绑定', () => {
            if (callbackPreset.useTeamDefault || callback.value.trim() !== settings?.callbackUrl) {
                showFeedback(mappingFeedback, '请先保存 OAuth 回调地址。', 'pending');
                return;
            }
            request('open-recipient-mapping', {}, mappingFeedback, () => {
                showFeedback(mappingFeedback, '已在浏览器打开收件人绑定。', 'success');
            });
        });
        const mappingFeedback = node('p', '', 'df-feedback');
        mappingFeedback.setAttribute('role', 'status');
        mappingActions.append(saveMapping, openMapping);
        mapping.append(mappingActions, mappingFeedback);
        body.append(app, personal, recipient);
        recipient.append(mapping);

        let settings;
        let busy = false;
        let loading = false;
        let secretForApp;

        function trackApp() {
            pending('app', Boolean(settings && (appPreset.useTeamDefault || appId.value.trim() !== settings.appId || appSecret.value)));
        }
        appSecret.addEventListener('input', () => { secretForApp = appId.value.trim(); });
        appId.addEventListener('input', () => {
            if (secretForApp !== appId.value.trim()) { appSecret.value = ''; }
        });
        app.addEventListener('input', () => { trackApp(); updateControls(); });
        callback.addEventListener('input', () => {
            pending('callback', Boolean(settings && (callbackPreset.useTeamDefault || callback.value.trim() !== settings.callbackUrl)));
            updateControls();
        });

        function updateControls() {
            const choosing = Boolean(settings?.migrationHosts?.length);
            body.classList.toggle('df-notification-conflict', choosing);
            credentials.hidden = choosing;
            appActions.hidden = choosing;
            appFeedback.hidden = choosing;
            recipient.hidden = !settings || choosing;
            if (choosing) {
                renderAccountHeading(appTitle, '飞书应用');
                appStatus.textContent = '';
            }
            for (const control of [appId, appSecret, saveApp, callback, saveMapping, openMapping]) {
                control.disabled = loading || busy || choosing || !settings;
            }
            retryRead.disabled = loading;
            const hasSecret = Boolean(settings?.hasSecret && appId.value.trim() === settings.appId);
            appSecret.required = !hasSecret;
            appSecret.placeholder = hasSecret ? '已保存，留空沿用' : '';
            runtimeNote.textContent = settings?.runtimeSupported === false ? '当前 Skill 版本需更新后才能使用这里保存的设置。' : '';
            const disabled = loading || busy || choosing || !settings;
            appPreset.update(settings?.teamDefaults?.appId, settings?.overrides?.appId, settings?.appId, disabled);
            callbackPreset.update(settings?.teamDefaults?.callbackUrl, settings?.overrides?.callbackUrl, settings?.callbackUrl, disabled);
        }

        async function load({ preserveInputs = false } = {}) {
            if (loading || !isCurrent()) { return; }
            loading = true;
            updateControls();
            try {
                const result = await call('read-notification-settings');
                if (!isCurrent()) { return; }
                settings = result;
                if (!preserveInputs) {
                    appId.value = settings.appId;
                    callback.value = settings.callbackUrl;
                    showFeedback(appFeedback, '');
                }
                showMigration(migration, settings.migrationHosts, '消息设置', {
                    adopt: sourceHost => call('adopt-notification-settings', { sourceHost }),
                    isCurrent,
                    onAdopt(result) {
                        settings = result;
                        appPreset.saved();
                        callbackPreset.saved();
                        appId.value = settings.appId;
                        appSecret.value = '';
                        callback.value = settings.callbackUrl;
                        migration.replaceChildren();
                        updateControls();
                        appId.focus();
                        showFeedback(appFeedback, '已采用已有消息设置', 'success');
                        refreshAccounts();
                        refreshInstallations();
                        trackApp();
                    }
                });
                retryRead.hidden = true;
            } catch (error) {
                if (!isCurrent()) { return; }
                showFeedback(appFeedback, errorText(error), 'danger');
                retryRead.hidden = false;
            } finally {
                loading = false;
                updateControls();
            }
        }

        async function request(action, payload, status, onSuccess) {
            if (!isCurrent() || loading || busy || !settings || settings.migrationHosts?.length) { return; }
            busy = true;
            updateControls();
            showFeedback(status, action === 'open-recipient-mapping' ? '正在打开…' : '正在保存…', 'busy');
            try {
                const result = await call(action, { revision: settings.revision, ...payload });
                if (isCurrent()) { onSuccess(result); }
            } catch (error) {
                if (isCurrent()) {
                    showFeedback(status, errorText(error), 'danger');
                    await load({ preserveInputs: true });
                }
            } finally {
                busy = false;
                updateControls();
            }
        }

        app.addEventListener('submit', event => {
            event.preventDefault();
            request('save-notification-app', { appId: appId.value.trim(), appSecret: appSecret.value,
                useTeamDefault: appPreset.useTeamDefault }, appFeedback, result => {
                settings = result;
                appPreset.saved();
                appId.value = settings.appId;
                appSecret.value = '';
                showFeedback(appFeedback, '飞书应用已保存。', 'success');
                refreshAccounts();
                refreshInstallations();
                trackApp();
            });
        });
        mapping.addEventListener('submit', event => {
            event.preventDefault();
            request('save-recipient-mapping', { callbackUrl: callback.value.trim(),
                useTeamDefault: callbackPreset.useTeamDefault }, mappingFeedback, result => {
                settings = result;
                callbackPreset.saved();
                callback.value = settings.callbackUrl;
                pending('callback', false);
                showFeedback(mappingFeedback, 'OAuth 回调地址已保存。', 'success');
                refreshAccounts();
                refreshInstallations();
            });
        });
        updateControls();
        load();
        return {
            showStatus(report) {
                if (settings?.migrationHosts?.length) { return; }
                renderAccountHeading(appTitle, '飞书应用', report.notifications);
                appStatus.textContent = report.notifications?.message || '';
            }
        };
    }

    function showAuth({ body, header, recipient, projectAuthorization, call, isCurrent, projectAccount, pending, refreshInstallations }) {
        const project = node('section', null, 'df-auth-row df-project-account');
        const personal = node('section', null, 'df-auth-row');
        const groups = [
            ['meegle', 'Meegle 项目账号', project],
            ['feishu', '飞书个人身份', personal]
        ];
        const projectFeedback = node('p', '', 'df-feedback');
        projectFeedback.setAttribute('role', 'status');
        const projectCheck = button('检查项目账号', () => run('check-auth', 'meegle'));
        projectAuthorization.append(project, projectFeedback);
        const feedback = node('p', '', 'df-feedback');
        feedback.setAttribute('role', 'status');
        const check = button('检查账号与权限', () => run('check-auth'));
        header.append(check);
        body.append(feedback);
        let active = false;
        let refreshAfterCheck = false;
        let checkTimer;
        let draft;
        const pendingAccounts = new Set();
        const notifications = showNotificationSettings({ body, personal, recipient, call, isCurrent, refreshAccounts, refreshInstallations, pending });
        const cliNames = { meegle: 'Meegle CLI', feishu: '飞书 CLI' };

        function drawAccounts(report = {}, only) {
            for (const [key, title, section] of groups) {
                if (only && only !== key) { continue; }
                const part = report[key];
                if (['pending', 'installing'].includes(part?.state)) { pendingAccounts.add(key); }
                else { pendingAccounts.delete(key); }
                const heading = node('div', null, 'df-auth-heading');
                renderAccountHeading(heading, title, part);
                const description = part?.message || (key === 'meegle'
                    ? '查询飞书项目需要登录链接对应的站点。'
                    : '保存项目配置和飞书应用后，可核验个人身份。');
                section.replaceChildren(heading, node('p', description));
                if (part?.userCode) { section.append(node('code', part.userCode)); }
                const controls = node('div', null, 'df-actions');
                if (key === 'meegle') { controls.append(projectCheck); }
                if (part?.action === 'install') {
                    controls.append(button('安装' + cliNames[key], () => run('install', key), true));
                }
                if (part?.action === 'authorize') {
                    const authorize = button('授权' + title, () => run('authorize', key), key === 'feishu');
                    if (key === 'feishu') { authorize.classList.add('df-feishu-authorize'); }
                    controls.append(authorize);
                }
                if (key === 'feishu' && part?.state === 'pending' && part.canCancel) {
                    controls.append(button('取消本次授权', () => run('cancel')));
                }
                if (controls.childElementCount) { section.append(controls); }
            }
        }

        function refreshAccounts() {
            if (active) { refreshAfterCheck = true; }
            else { run('check-auth'); }
        }

        function updateContext({ settingsSaved = false } = {}) {
            const next = projectAccount();
            if (draft !== undefined && next?.projectHost === draft?.projectHost) {
                if (settingsSaved) { refreshAccounts(); }
                return;
            }
            const first = draft === undefined;
            draft = next;
            drawAccounts({}, first ? undefined : 'meegle');
            showFeedback(projectFeedback, '');
            if (!draft) { refreshAccounts(); }
        }

        async function run(action, provider) {
            if (!isCurrent() || active) { return; }
            const requestedAccount = draft;
            const stillCurrent = () => isCurrent() && draft === requestedAccount;
            const feedbackTarget = provider === 'meegle' ? projectFeedback : feedback;
            const controls = [check, ...project.querySelectorAll('button'), ...personal.querySelectorAll('button')];
            const restoreProjectCheck = document.activeElement === projectCheck;
            clearTimeout(checkTimer);
            active = true;
            controls.forEach(control => { control.disabled = true; });
            showFeedback(feedbackTarget, action === 'install' ? '正在安装 ' + cliNames[provider] + '…'
                : action === 'authorize' ? '正在发起官方授权…'
                : action === 'cancel' ? '正在取消授权…' : '正在检查账号和本机设置…', 'busy');
            try {
                if (action === 'install') {
                    await call('install-cli', { provider });
                    if (!stillCurrent()) { return; }
                }
                let report;
                let only;
                if (action === 'cancel') { report = await call('cancel-feishu-authorization'); }
                else if (requestedAccount && action === 'check-auth' && !provider) {
                    const [saved, projectStatus] = await Promise.all([
                        call('check-auth'), call('check-project-account', requestedAccount)
                    ]);
                    report = { ...saved, meegle: projectStatus.meegle };
                } else if (requestedAccount && provider === 'meegle') {
                    report = await call(action === 'authorize' ? 'authorize-project-account' : 'check-project-account', requestedAccount);
                    only = 'meegle';
                } else {
                    report = await call(action === 'authorize' ? 'authorize' : 'check-auth', action === 'authorize' ? { provider } : {});
                }
                if (requestedAccount && (provider === 'feishu' || action === 'cancel')) { only = 'feishu'; }
                if (!stillCurrent()) { return; }
                showFeedback(feedbackTarget, action === 'install' ? cliNames[provider] + ' 已就绪' : '', 'success');
                if (only !== 'meegle') { notifications.showStatus(report); }
                drawAccounts(report, only);
            } catch (e) {
                if (stillCurrent()) {
                    showFeedback(feedbackTarget, errorText(e), 'danger');
                }
            } finally {
                active = false;
                controls.forEach(control => { control.disabled = false; });
                if (restoreProjectCheck && stillCurrent() && document.activeElement === document.body) { projectCheck.focus(); }
                if (isCurrent()) { refreshInstallations(); }
                if (refreshAfterCheck) {
                    refreshAfterCheck = false;
                    run('check-auth');
                } else if (isCurrent() && pendingAccounts.size) {
                    checkTimer = setTimeout(() => run('check-auth'), 4500);
                }
            }
        }
        updateContext();
        return updateContext;
    }

    async function show(ctx) {
        const { container, projectId, isCurrent, bridge, pending = () => {}, refreshInstallations = () => {} } = ctx;
        const api = bridge.capabilities;
        const call = (action, extra) => api.defectConfig({ projectId, host: ctx.host, action, ...extra });
        const project = node('section', null, 'df-section df-project');
        project.setAttribute('aria-label', '项目配置');
        const projectHeader = node('div', null, 'df-section-header');
        projectHeader.append(node('h2', '项目配置'));
        const loading = node('p', '', 'df-feedback');
        showFeedback(loading, '正在读取项目配置…', 'busy');
        loading.setAttribute('role', 'status');
        const projectContent = node('div');
        projectContent.append(loading);
        project.append(projectHeader, node('p', '同一工作树的各宿主共用项目配置和授权。', 'df-note'), projectContent);
        const accounts = node('section', null, 'df-section df-accounts');
        accounts.setAttribute('aria-label', '账号与授权');
        const accountHeader = node('div', null, 'df-section-header');
        accountHeader.append(node('h2', '账号与授权'));
        accounts.append(accountHeader);
        const recipient = node('section', null, 'df-recipient');
        recipient.setAttribute('aria-label', '收件人映射');
        recipient.hidden = true;
        container.classList.add('df-setup');
        container.replaceChildren(project, accounts);
        let settings;
        try {
            settings = await call('read-settings');
        } catch (error) {
            if (isCurrent()) {
                showFeedback(loading, errorText(error), 'danger');
            }
            return;
        }
        if (!isCurrent()) { return; }

        const projectAuthorization = node('div', null, 'df-project-authorization');
        let form;
        renderProject();
        const updateAccountContext = showAuth({
            body: accounts, header: accountHeader, recipient, projectAuthorization, call, isCurrent, pending, refreshInstallations,
            projectAccount() {
                if (!form) { return null; }
                const account = form.projectAccount();
                return !settings.configured || account.projectHost !== settings.values.host ? account : null;
            }
        });

        function renderProject() {
            if (settings.migrationHosts?.length) {
                const migration = node('div', null, 'df-migration');
                projectContent.replaceChildren(migration);
                showMigration(migration, settings.migrationHosts, '项目配置', {
                    adopt: sourceHost => call('adopt-project-settings', { sourceHost }),
                    isCurrent,
                    onAdopt(result) {
                        settings = result;
                        renderProject();
                        form?.querySelector('input').focus();
                        updateAccountContext({ settingsSaved: true });
                        refreshInstallations();
                    }
                });
                return;
            }
            const values = structuredClone(settings.values);
            const saveFeedback = node('p', '', 'df-feedback');
            saveFeedback.setAttribute('role', 'status');
            form = settingsForm(values, {
                save,
                queryProject: request => call('lookup-project', request),
                projectAuthorization,
                isCurrent,
                settings,
                feedback: saveFeedback
            });
            projectContent.replaceChildren(form);
            const link = form.querySelector('input');
            let savedLink = link.value;
            function trackProject() {
                pending('project', form.projectPreset.useTeamDefault || link.value !== savedLink ||
                    values.workItemType !== settings.values.workItemType || values.projectKey !== settings.values.projectKey);
                showFeedback(saveFeedback, '');
                updateAccountContext();
            }
            form.addEventListener('input', trackProject);
            form.addEventListener('change', trackProject);

            async function save() {
                const submittedLink = link.value;
                const submittedValues = structuredClone(values);
                showFeedback(saveFeedback, '正在保存项目配置…', 'busy');
                try {
                    const result = await call('save-settings', { revision: settings.revision, values: submittedValues,
                        projectLink: submittedLink.trim(), useTeamProjectLink: form.projectPreset.useTeamDefault });
                    if (!isCurrent()) { return; }
                    settings = result;
                    form.projectPreset.saved();
                    form.updateProjectPreset(result);
                    savedLink = submittedLink;
                    updateAccountContext({ settingsSaved: true });
                    refreshInstallations();
                    trackProject();
                    showFeedback(saveFeedback, '项目配置已保存到本机', 'success');
                } catch (error) {
                    if (isCurrent()) { showFeedback(saveFeedback, errorText(error), 'danger'); }
                }
            }
        }
    }

    window.OpenSpecDefectSetup = { show };
}());
