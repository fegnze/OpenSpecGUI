'use strict';

const { findProject, capabilities, verifiedEntry } = require('./workbench-hook.cjs');
const { supportsManagedNotifications } = require('./defect-notifications');

const { feishuRequest } = require('./defect-notification-request');

function selection(userData, host, input) {
    if (!['codex', 'claude', 'dsh'].includes(host) || !input || !['status', 'request'].includes(input.action) ||
        typeof input.versionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.versionDigest)) {
        throw new Error('飞书消息请求无效');
    }
    const project = findProject(input.cwd, userData);
    const bound = project && capabilities(project, host, userData).find(binding => binding.id === 'feishu-defect-agent' &&
        binding.kind === 'skill' && supportsManagedNotifications(binding.version.version) && binding.version.digest === input.versionDigest);
    if (!bound) { throw new Error('当前工作树和宿主未选用支持工作台消息应用的飞书缺陷 Skill'); }
    return { projectId: project.id, root: project.rootPath, host, bound };
}

async function execute(userData, services, host, input, signal) {
    signal.throwIfAborted();
    const { bound, ...ctx } = selection(userData, host, input);
    verifiedEntry(bound, userData);
    const noticeContext = { ...ctx, bindingVersion: bound.version.version };
    const settings = await services.defectNotificationsForRuntime(noticeContext);
    const record = await settings.read();
    const configured = Boolean(record.appId && record.appSecret);
    if (input.action === 'status') { return configured ? { configured, appId: record.appId } : { configured }; }
    if (!configured || input.appId !== record.appId) {
        throw new Error('飞书消息应用已变化，请重新准备本轮任务');
    }
    const request = feishuRequest(input);
    const token = await settings.appToken(record, signal);
    const current = await services.defectNotificationsForRuntime(noticeContext);
    if (current.file !== settings.file || (await current.read()).revision !== record.revision) {
        throw new Error('飞书消息设置已变化，请重试');
    }
    selection(userData, host, input);
    const headers = { Authorization: 'Bearer ' + token };
    if (request.body) { headers['Content-Type'] = 'application/json; charset=utf-8'; }
    try {
        const response = await settings.fetch(request.url, { method: request.method, body: request.body, headers,
            redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
        return { status: response.status, body: await response.json() };
    } catch { throw new Error('飞书消息服务请求未完成'); }
}

function fromHost(userData, host, input) {
    const request = { ...input, cwd: process.cwd() };
    selection(userData, host, request);
    return require('./document-tool-broker').invoke(userData, { service: 'defect-notifications', host, input: request });
}

module.exports = { execute, fromHost };
