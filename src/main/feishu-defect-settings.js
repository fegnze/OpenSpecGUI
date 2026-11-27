'use strict';

const path = require('node:path');
const example = require('../capabilities/skills/feishu-defect-agent/assets/binding.example.json');
const { parseSourceLink, formatSourceLink, projectSpaceOf } = require('./feishu-defect-sources');

const display = value => typeof value === 'string' && !/\bEXAMPLE_[A-Z0-9_]+/.test(value) ? value : '';
const teamNotification = {
    provider: 'feishu-app',
    app_id_env: 'FEISHU_APP_ID',
    app_secret_env: 'FEISHU_APP_SECRET'
};

function profileForHost(values, host) {
    if (values?.host?.toLowerCase() === host && values.profile !== undefined) { return values.profile; }
    return host === 'meegle.com' ? example.cli.profile + '-meegle' : example.cli.profile;
}

function notificationSettings(config) {
    if (display(config?.provider) && config.provider !== teamNotification.provider) { return config; }
    const settings = { ...config, provider: teamNotification.provider };
    if (settings.app_id_env && !display(settings.app_id_env)) { delete settings.app_id_env; }
    if (!display(settings.app_id)) {
        delete settings.app_id;
        settings.app_id_env = display(settings.app_id_env) || teamNotification.app_id_env;
    }
    settings.app_secret_env = display(settings.app_secret_env) || teamNotification.app_secret_env;
    return settings;
}

function authorizationValues(binding) {
    const host = display(binding?.host) || example.host;
    const profile = display(binding?.project_key) ? display(binding.cli?.profile)
        : display(binding?.cli?.profile) || profileForHost(null, host);
    const notes = notificationSettings(binding?.notifications);
    return { host, profile, notificationProvider: notes.provider, appId: display(notes.app_id), appIdEnv: display(notes.app_id_env),
        appSecretEnv: display(notes.app_secret_env), identityHost: display(binding?.identity_source?.host) };
}

function currentRepository(repositories, root, base) {
    return repositories.find(row => display(row.path) && path.resolve(base, row.path) === root) ||
        repositories.find(row => (row.id === 'current' || repositories.length === 1) && !display(row.path));
}

function projectFormValues(binding) {
    const host = display(binding?.host) || example.host;
    const projectSpace = projectSpaceOf(binding) || '';
    const workItemType = display(binding?.work_item_type);
    return { host, projectSpace, projectKey: display(binding?.project_key), workItemType };
}

function formValues(binding, root, base) {
    const project = projectFormValues(binding);
    const sources = (binding?.sources || []).flatMap((row, index) => {
        if (!display(row.id)) { return []; }
        const link = formatSourceLink(row, { host: project.host, space: project.projectSpace, workItemType: project.workItemType });
        return [link ? { link } : { link: '', savedIndex: index, kind: row.kind }];
    });
    return {
        ...project,
        sources: sources.length ? sources : [{ link: '' }],
        branch: display(currentRepository(binding?.repositories || [], root, base)?.branch)
    };
}

function approvedKeys(object, keys) {
    if (!object || typeof object !== 'object' || Array.isArray(object) || Object.keys(object).some(key => !keys.includes(key))) {
        throw new Error('表单含有不支持的字段，请重新打开配置');
    }
}

function text(input, label, required = false) {
    if (typeof input !== 'string' || input.length > 4096 || /[\x00-\x1f\x7f]/.test(input)) { throw new Error(label + '填写无效'); }
    const value = input.trim();
    if (required && !value) { throw new Error('请填写' + label); }
    return value;
}

function updateSources(rows, previous, scope, sameScope) {
    if (!Array.isArray(rows) || rows.length > 1000) { throw new Error('缺陷来源列表无效'); }
    if (!rows.length) { throw new Error('请至少添加一个缺陷来源链接'); }
    const key = source => source.kind + ':' + source.id;
    const byId = new Map(previous.map(source => [key(source), source]));
    const seen = new Set();
    return rows.map(row => {
        approvedKeys(row, ['link', 'savedIndex', 'kind']);
        const link = text(row.link, '缺陷来源链接');
        let source;
        if (!link && sameScope && Number.isInteger(row.savedIndex) && display(previous[row.savedIndex]?.id)) {
            source = previous[row.savedIndex];
        } else {
            if (!link) { throw new Error('请粘贴缺陷或视图链接'); }
            if (!scope.space) { throw new Error('请先查询飞书项目链接，再保存缺陷来源'); }
            const { kind, id } = parseSourceLink(link, scope);
            source = { ...(sameScope ? byId.get(key({ kind, id })) : undefined), kind, id };
        }
        const id = key(source);
        if (seen.has(id)) { throw new Error('缺陷来源链接重复'); }
        seen.add(id);
        return source;
    });
}

function relocateRepositories(binding, base) {
    return (binding.repositories || []).map(row => display(row.path) ? { ...row, path: path.resolve(base, row.path) } : { ...row });
}

function updateRepositories(binding, root, base, branch) {
    const repos = relocateRepositories(binding, base);
    let repo = currentRepository(repos, root, base);
    if (!repos.length) {
        repo = { id: 'current' };
        repos.push(repo);
    }
    if (!repo && branch) { throw new Error('已有配置的仓库路由未指向当前工作树，请关联当前工作树的配置'); }
    if (repo) {
        repo.path = root;
        if (branch) { repo.branch = branch; } else { delete repo.branch; }
    }
    return repos;
}

function projectBinding(binding, root, base) {
    binding.sources = [];
    const repositories = relocateRepositories(binding, base);
    if (repositories.length === 0) { repositories.push({ id: 'current', path: root }); }
    for (const repository of repositories) {
        if (!display(repository.path) && (repository.id === 'current' || repositories.length === 1)) { repository.path = root; }
        delete repository.branch;
    }
    binding.repositories = repositories;
    return binding;
}

function updateBinding(original, values, root, base, { projectForm = false, managed = false } = {}) {
    const current = projectForm || managed ? projectFormValues(original) : formValues(original, root, base);
    approvedKeys(values, Object.keys(current));
    const form = { ...current, ...values };
    const binding = structuredClone(original || { version: 1 });
    binding.host = text(form.host, '飞书项目域名', true).toLowerCase();
    if (!/^[a-z0-9][a-z0-9.-]*(?::\d+)?$/i.test(binding.host)) { throw new Error('飞书项目域名格式无效'); }
    binding.project_key = text(form.projectKey, '飞书项目', true);
    if (binding.project_key.includes('://') || binding.project_key.startsWith('//')) { throw new Error('请先查询飞书项目链接'); }
    binding.work_item_type = text(form.workItemType, '工作项类型', true);
    const space = text(form.projectSpace, '飞书空间短名');
    if (space && !/^[a-zA-Z0-9_-]{1,128}$/.test(space)) { throw new Error('飞书空间短名格式无效'); }
    const sameSpace = binding.host === current.host.toLowerCase() && binding.project_key === current.projectKey;
    const sameScope = sameSpace && binding.work_item_type === current.workItemType;
    if (space) { binding.project_space = space; } else { delete binding.project_space; }
    if (!sameScope || binding.fields == null) {
        binding.fields = { ...example.fields };
        binding.owners_semantics = example.owners_semantics;
    } else if (binding.fields.owners === example.fields.owners) {
        binding.owners_semantics ??= example.owners_semantics;
    }
    if (!sameScope || !display(binding.issue_url_template)) {
        const standardIssue = ['project.feishu.cn', 'meegle.com'].includes(binding.host) && binding.work_item_type === 'issue';
        if (space && standardIssue) { binding.issue_url_template = `https://${binding.host}/${space}/issue/detail/{issue_id}`; }
        else { delete binding.issue_url_template; }
    }
    if (managed) {
        projectBinding(binding, root, base);
    } else if (projectForm) {
        if (!sameScope || !binding.sources?.length) { throw new Error('请在「项目绑定」选用新版飞书缺陷 Skill 后配置项目'); }
        binding.repositories = relocateRepositories(binding, base);
    } else {
        binding.sources = updateSources(form.sources, binding.sources || [],
            { host: binding.host, space, workItemType: binding.work_item_type }, sameScope);
        binding.repositories = updateRepositories(binding, root, base, text(form.branch, '候选分支'));
    }
    const cli = { ...binding.cli };
    const profile = profileForHost(authorizationValues(original), binding.host);
    if (profile) { cli.profile = profile; } else { delete cli.profile; }
    if (Object.keys(cli).length) { binding.cli = cli; } else { delete binding.cli; }
    binding.handoff ??= { ...example.handoff };
    binding.release_provider ??= example.release_provider;
    binding.notifications = notificationSettings(binding.notifications);
    return binding;
}

module.exports = { authorizationValues, formValues, profileForHost, projectBinding, projectFormValues, updateBinding };
