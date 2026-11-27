'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { readTarget } = require('./installed-capability-files');
const { planBridge, inspectBridge } = require('./installed-dsh-registration');

const EVENT = 'PreToolUse';
const marker = 'Agent Workbench · 可移植路径';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const digest = value => value === null ? null : createHash('sha256').update(value).digest('hex');

function targetPath(root, host) {
    if (host === 'codex') { return path.join(root, '.codex', 'hooks.json'); }
    if (host === 'claude') { return path.join(root, '.claude', 'settings.local.json'); }
    throw new Error('当前宿主没有项目级路径检查入口');
}

function hookConfig(text) {
    let config;
    try { config = text === null ? {} : JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('宿主项目钩子配置不是有效 JSON'); }
    if (!object(config) || (config.hooks !== undefined && !object(config.hooks))) {
        throw new Error('宿主项目钩子的配置格式无效');
    }
    const groups = config.hooks?.[EVENT] ?? [];
    if (!Array.isArray(groups) || groups.some(group => !object(group) || !Array.isArray(group.hooks))) {
        throw new Error('宿主项目级 PreToolUse 配置格式无效');
    }
    return { config, groups };
}

function locate(groups, command) {
    const found = [];
    for (const [index, group] of groups.entries()) {
        if (group.hooks.some(handler => handler?.statusMessage === marker || handler?.command === command)) {
            if (group.hooks.length !== 1) { throw new Error('路径检查与其他处理程序共用匹配组，无法单独覆盖'); }
            found.push(index);
        }
    }
    if (found.length > 1) { throw new Error('宿主项目有多条工作台路径检查登记'); }
    return found[0];
}

function serialize(config, before) {
    const indent = before?.match(/\n([ \t]+)"/)?.[1] || 2;
    const eol = before?.includes('\r\n') ? '\r\n' : '\n';
    const bom = before?.startsWith('\uFEFF') ? '\uFEFF' : '';
    return bom + JSON.stringify(config, null, indent).replace(/\n/g, eol) + eol;
}

async function plan({ root, host, userDataPath, node, previous, remove = false }) {
    const file = targetPath(root, host);
    const before = await readTarget(file);
    const { config, groups } = hookConfig(before.content);
    const evidence = [{ path: file, digest: digest(before.content) }];
    const edits = [];
    if (previous && previous.file !== file) { throw new Error('宿主项目层路径已变化'); }
    let guard;
    if (remove) {
        const command = previous.group.hooks[0].command;
        const index = locate(groups, command);
        if (index === undefined) { return { edits, guard: null, evidence }; }
        if (!isDeepStrictEqual(groups[index], previous.group)) {
            throw new Error('工作台路径检查已被外部修改，无法按台账解除');
        }
        if (previous.original) { groups[index] = previous.original; }
        else { groups.splice(index, 1); }
        if (!groups.length && previous.createdEvent) { delete config.hooks[EVENT]; }
        if (Object.keys(config.hooks).length === 0 && previous.createdHooks) { delete config.hooks; }
        const after = previous.createdFile && Object.keys(config).length === 0 ? null : serialize(config, before.content);
        edits.push({ path: file, before: before.content, after, mode: before.mode });
        guard = null;
    } else {
        if (config.disableAllHooks === true) { throw new Error('项目本机配置已关闭 Claude Code 钩子'); }
        const bridge = await planBridge(userDataPath, node, 'guard-' + digest(root) + '-' + host);
        const command = quote(bridge.launcher) + ' --host ' + host + ' ' + quote(root);
        const group = { matcher: host === 'codex' ? '^apply_patch$' : 'Edit|Write', hooks: [
            { type: 'command', command, timeout: 5, statusMessage: marker }
        ] };
        const index = locate(groups, command);
        guard = { file, launcher: bridge.launcher, files: bridge.files, group,
            original: previous ? previous.original : index === undefined ? null : groups[index],
            createdEvent: previous?.createdEvent ?? !Object.hasOwn(config.hooks ?? {}, EVENT),
            createdHooks: previous?.createdHooks ?? !Object.hasOwn(config, 'hooks'),
            createdFile: previous?.createdFile ?? before.content === null };
        edits.push(...bridge.edits);
        if (index === undefined || !isDeepStrictEqual(groups[index], group)) {
            if (index === undefined) { groups.push(group); } else { groups[index] = group; }
            config.hooks ??= {};
            config.hooks[EVENT] = groups;
            edits.push({ path: file, before: before.content, after: serialize(config, before.content), mode: before.mode });
        }
    }
    return { edits, guard, evidence };
}

async function inspect(record) {
    const { content } = await readTarget(record.file);
    const { config, groups } = hookConfig(content);
    if (config.disableAllHooks === true) { return '当前项目已关闭宿主钩子'; }
    const index = locate(groups, record.group.hooks[0].command);
    if (index === undefined || !isDeepStrictEqual(groups[index], record.group)) {
        return '当前检出的路径检查入口缺失或已变化';
    }
    if (!await inspectBridge(record.files, record.launcher)) { return '本机路径检查程序缺失或已变化'; }
    return '';
}

module.exports = { plan, inspect };
