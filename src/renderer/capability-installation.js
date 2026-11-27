(function () {
    'use strict';

    var { statusPill, setStatusTone } = window.OpenSpecWorkbenchStatus;
    var hosts = { codex: 'Codex', claude: 'Claude Code', dsh: 'DeepSeek Harness' };
    var states = {
        available: ['未接入', 'neutral'],
        'not-installed': ['未接入', 'neutral'],
        'not-ready': ['待配置', 'pending'],
        legacy: ['待接入', 'pending'],
        reused: ['项目自带', 'success'],
        installed: ['已接入', 'success'],
        verified: ['已接入', 'success'],
        'needs-trust': ['待信任', 'pending'],
        drifted: ['接入有变更', 'danger'],
        conflict: ['接入冲突', 'danger'],
        unsupported: ['暂不支持', 'neutral']
    };
    var actions = {
        install: {
            confirm: '确认接入', success: '已接入。',
            description: '将为当前项目和所选宿主接入当前版本的能力，并应用已保存的项目配置。接入后，宿主可在工作台关闭时加载此能力。'
        },
        update: { confirm: '确认更新', success: '已更新。' },
        remove: { confirm: '确认解除', success: '已解除。' },
        recover: { confirm: '确认恢复', success: '上次接入记录已恢复。请按当前状态重新预览。' }
    };

    function element(tag, text, className) {
        var node = document.createElement(tag);
        if (text) { node.textContent = text; }
        if (className) { node.className = className; }
        return node;
    }

    function button(label, action, primary) {
        var control = element('button', label, primary ? 'primary-command' : 'secondary-command');
        control.type = 'button';
        control.addEventListener('click', action);
        return control;
    }

    function reasonLabels(entry) {
        var labels = new Set();
        for (var reason of entry.updateReasons || []) {
            if (['capability', 'version', '能力更新'].includes(reason)) { labels.add('能力更新'); }
            if (['configuration', 'config', '配置更新'].includes(reason)) { labels.add('配置更新'); }
            if (reason === 'standalone') { labels.add('完整副本'); }
            if (reason === 'git-ignore') { labels.add('Git 忽略规则'); }
        }
        return Array.from(labels);
    }

    function statePill(entry) {
        var kind = entry.state;
        if (entry.legacy && ['available', 'not-installed'].includes(kind)) { kind = 'legacy'; }
        var state = states[kind] || ['待核对', 'pending'];
        return statusPill(state[0], state[1]);
    }

    function message(error) {
        return String(error?.message || '操作未完成。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    }

    function previewDetails(review, plan, entry, context, action, copy) {
        var target = [context.projectName, hosts[context.host], entry.name || entry.id].filter(Boolean);
        var isRecovery = Boolean(plan.recovery);
        review.append(element('strong', (isRecovery ? '恢复接入记录' : copy.confirm) + ' · ' + target.join(' / ')));
        if (isRecovery) {
            review.append(element('p', '恢复上次未完成的接入后，再按当前状态预览所需操作。'));
        } else if (copy.description) {
            review.append(element('p', copy.description));
        }
        if (action === 'update' && !isRecovery) {
            var reasons = reasonLabels(plan.updateReasons ? plan : entry);
            if (reasons.length) { review.append(element('p', reasons.join('、'))); }
            review.append(element('p', '将用工作台当前的能力内容和完整项目配置覆盖此接入。'));
        }
        var installed = plan.installedVersion || entry.installedVersion;
        var available = plan.availableVersion || entry.availableVersion;
        if (installed && available && installed !== available && action === 'update' && !isRecovery) {
            review.append(element('p', '能力版本 ' + installed + ' → ' + available));
        }
        if (plan.reason) { review.append(element('p', plan.reason)); }
        if (plan.sharedHosts?.length) {
            review.append(element('p', '共享入口同时影响 ' + plan.sharedHosts.map(function (host) { return hosts[host] || host; }).join('、') + '。'));
        }
        if (plan.files?.length) {
            var files = element('ul');
            var kinds = { write: '写入', replace: '覆盖', remove: '移除', restore: '恢复', create: '创建', update: '更新' };
            plan.files.forEach(function (file) {
                var item = element('li');
                if (file.kind) { item.append(element('span', (kinds[file.kind] || file.kind) + ' ')); }
                item.append(element('code', file.path));
                if (file.section) { item.append(element('span', ' · ' + file.section)); }
                files.append(item);
            });
            review.append(files);
        }
    }

    function create(entry, context, api, onChange, renderSummary) {
        var row = element('section', '', 'cap-installation');
        row.dataset.installCapability = entry.id;
        var title = element('div', '', 'cap-installation-title');
        var reasons = reasonLabels(entry);
        var name = entry.name || entry.id;
        if (!context.compact) { title.append(element('strong', name)); }
        title.append(statePill(entry));
        if (entry.state === 'installed' && !entry.verified) {
            var reminder = element('span', '待验证', 'cap-installation-reminder');
            reminder.title = '可在此工作树的新宿主会话中验证实际调用。';
            title.append(reminder);
        }
        reasons.forEach(function (reason) { title.append(statusPill(reason, 'pending')); });
        if (entry.automaticUpdateFailure) { title.append(statusPill('自动更新失败', 'danger')); }
        var controls = element('div', '', 'cap-installation-actions');
        row.append(renderSummary ? renderSummary(title, controls) : title);
        var detail = element('div', '', 'cap-installation-detail');
        var prerequisite = entry.block || entry.readinessReason;
        if (entry.reason && (entry.installedVersion || !prerequisite || prerequisite === entry.reason)) { detail.append(element('span', entry.reason)); }
        if (prerequisite && prerequisite !== entry.reason && entry.state !== 'unsupported') { detail.append(element('span', prerequisite)); }
        if (entry.automaticUpdateFailure && ![entry.reason, prerequisite].includes(entry.automaticUpdateFailure)) {
            detail.append(element('span', entry.automaticUpdateFailure));
        }
        if (!renderSummary && entry.installedVersion) { detail.append(element('span', '接入版本 ' + entry.installedVersion)); }
        if (detail.childElementCount) { row.append(detail); }
        var feedback = element('p', '', 'cap-installation-feedback');
        feedback.setAttribute('role', 'status');
        var review = element('div', '', 'cap-installation-review');
        review.hidden = true;
        if (!renderSummary) { row.append(controls); }
        row.append(feedback, review);

        function setFeedback(text, tone) {
            feedback.textContent = text;
            setStatusTone(feedback, tone);
        }

        function closeReview(trigger) {
            review.hidden = true;
            review.replaceChildren();
            controls.inert = false;
            trigger.focus();
        }

        function request(action, label, primary, disabled) {
            var copy = actions[action];
            var trigger = button(label, async function () {
                controls.inert = true;
                setFeedback('正在准备接入预览…', 'busy');
                try {
                    var plan = await api.preview({
                        projectId: context.projectId, host: context.host, capabilityId: entry.id, action: action
                    });
                    if (!row.isConnected) { return; }
                    if (plan.reused) {
                        await api.apply({ projectId: context.projectId, planId: plan.id || plan.planId });
                        if (row.isConnected) { await onChange('已沿用项目 Skill。'); }
                        return;
                    }
                    previewDetails(review, plan, entry, context, action, copy);
                    var reviewControls = element('div', '', 'cap-installation-actions');
                    var cancel = button('取消', function () { closeReview(trigger); });
                    var confirm = button(plan.recovery ? actions.recover.confirm : copy.confirm, async function () {
                        cancel.disabled = true;
                        confirm.disabled = true;
                        setFeedback(plan.recovery ? '正在恢复接入…' : '正在应用接入变更…', 'busy');
                        try {
                            var result = await api.apply({ projectId: context.projectId, planId: plan.id || plan.planId });
                            if (row.isConnected) {
                                await onChange(result?.recovered ? actions.recover.success : copy.success);
                            }
                        } catch (error) {
                            if (row.isConnected) { setFeedback(message(error), 'danger'); closeReview(trigger); }
                        }
                    }, true);
                    reviewControls.append(cancel, confirm);
                    review.append(reviewControls);
                    review.hidden = false;
                    setFeedback('', 'neutral');
                    confirm.focus();
                } catch (error) {
                    if (row.isConnected) {
                        setFeedback(message(error), 'danger');
                        closeReview(trigger);
                    }
                }
            }, primary);
            trigger.disabled = Boolean(disabled);
            if (context.compact && action === 'install') { trigger.setAttribute('aria-label', label + ' ' + hosts[context.host]); }
            controls.append(trigger);
        }

        if (!entry.recovery && entry.installedVersion && !entry.legacy && entry.state !== 'legacy') {
            request('remove', '解除', false);
        }
        if (entry.recovery) {
            request('recover', '更新', true);
        } else if (!entry.retired && entry.state !== 'unsupported' && entry.state !== 'reused') {
            var disabled = !entry.ready || Boolean(entry.block);
            if (['installed', 'verified', 'needs-trust'].includes(entry.state)) {
                if (reasons.length) { request('update', '更新', true, disabled); }
            } else if (entry.state === 'drifted' || entry.state === 'conflict') {
                request('update', '更新', true, disabled);
            } else if (['available', 'not-installed', 'not-ready', 'legacy'].includes(entry.state)) {
                request('install', '接入', true, disabled);
            }
        }
        controls.hidden = !controls.childElementCount;
        return row;
    }

    function branchName(branch, head) {
        if (typeof branch === 'string') { return branch; }
        return branch?.name || branch?.ref || (branch?.head || head)?.slice(0, 8) || '';
    }

    window.OpenSpecCapabilityInstallation = { branchName, create, reasonLabels, statePill };
}());
