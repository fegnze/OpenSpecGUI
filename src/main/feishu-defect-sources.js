'use strict';

const projectHosts = new Set(['project.feishu.cn', 'meegle.com']);
const spaceName = /^[a-zA-Z0-9_-]{1,128}$/;
const typeKey = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const sourceId = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,511}$/;
const exampleValue = /\bEXAMPLE_[A-Z0-9_]+/;
const invalidLink = '请粘贴飞书项目里的缺陷详情链接或缺陷视图链接';

function projectUrl(value) {
    if (typeof value !== 'string' || value.length > 4096) { return null; }
    const text = value.trim();
    if (!/^https:\/\//i.test(text) || /[\x00-\x20\x7f\\]/.test(text)) { return null; }
    try {
        const url = new URL(text);
        return projectHosts.has(url.hostname) && !url.username && !url.password && !url.port ? url : null;
    } catch { return null; }
}

function validSpace(value) {
    return typeof value === 'string' && spaceName.test(value) && !exampleValue.test(value);
}

function normalizeProjectLink(value) {
    const url = projectUrl(value);
    const space = url?.pathname.split('/')[1];
    return url && validSpace(space) ? `https://${url.hostname}/${space}/overview` : '';
}

function validId(value) {
    return typeof value === 'string' && sourceId.test(value) && !exampleValue.test(value);
}

function parseSourceLink(value, { host, space, workItemType = 'issue' } = {}) {
    const url = projectUrl(value);
    if (!url) { throw new Error(invalidLink); }
    const view = /^\/([^/]+)\/issueView\/([^/]+)\/?$/.exec(url.pathname);
    const detail = /^\/([^/]+)\/([^/]+)\/detail\/([^/]+)\/?$/.exec(url.pathname);
    const match = view || detail;
    if (!match || !validSpace(match[1])) { throw new Error(invalidLink); }
    if ((host && url.hostname !== host.toLowerCase()) || (space && match[1].toLowerCase() !== space.toLowerCase())) {
        throw new Error('缺陷来源链接必须属于当前飞书项目');
    }
    if (detail && detail[2] !== workItemType) { throw new Error('缺陷详情链接与当前项目的缺陷类型不一致'); }
    let id;
    try { id = decodeURIComponent(view ? view[2] : detail[3]); }
    catch { throw new Error(invalidLink); }
    if (!validId(id)) { throw new Error(invalidLink); }
    return { kind: view ? 'view' : 'issue', id, space: match[1] };
}

function formatSourceLink({ kind, id }, { host, space, workItemType = 'issue' }) {
    if (!projectHosts.has(host) || !validSpace(space) || !validId(id)) { return ''; }
    if (kind === 'view') { return `https://${host}/${space}/issueView/${id}`; }
    if (kind === 'issue' && typeKey.test(workItemType)) { return `https://${host}/${space}/${workItemType}/detail/${id}`; }
    return '';
}

function projectSpaceOf(binding) {
    if (validSpace(binding?.project_space)) { return binding.project_space; }
    const template = projectUrl(binding?.issue_url_template);
    if (!template || typeof binding.host !== 'string' || template.hostname !== binding.host.trim().toLowerCase()) { return ''; }
    const match = /^\/([^/]+)\/([^/]+)\/detail\/%7Bissue_id%7D\/?$/.exec(template.pathname);
    if (!match || !validSpace(match[1]) || ![binding.work_item_type, '%7Bwork_item_type%7D'].includes(match[2])) { return ''; }
    return match[1];
}

module.exports = { parseSourceLink, formatSourceLink, projectSpaceOf, normalizeProjectLink };
