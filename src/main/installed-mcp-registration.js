'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { isDeepStrictEqual, promisify } = require('node:util');
const { parse: parseToml } = require('smol-toml');
const { readTarget } = require('./installed-capability-files');
const { resolveConfigDirectory } = require('./local-config');
const { ENDPOINT } = require('./cv-mcp-connection');
const { supportsStartup } = require('./installed-defect-startup.cjs');

const exec = promisify(execFile);
const shell = text => "'" + text.replace(/'/g, "'\\''") + "'";
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function plainEntry(value) {
    if (Array.isArray(value)) { return value.map(plainEntry); }
    if (value && Object.getPrototypeOf(value) === null) {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plainEntry(entry)]));
    }
    return value;
}

function codexTable(content, name, value) {
    const before = parseToml(content || '');
    const current = plainEntry(before.mcp_servers?.[name]) ?? null;
    if (isDeepStrictEqual(current, value)) { return { current, after: content }; }
    const eol = content?.includes('\r\n') ? '\r\n' : '\n';
    const lines = (content || '').split(/(?<=\n)/);
    const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${name}|"${name}"|'${name}')(?:\\s*\\]|\\s*\\.)`);
    const otherHeader = /^\s*\[\[?\s*[^\]#]/;
    const kept = [];
    let inTarget = false;
    let found = false;
    for (const line of lines) {
        if (header.test(line)) { inTarget = true; found = true; continue; }
        if (otherHeader.test(line)) { inTarget = false; }
        if (!inTarget) { kept.push(line); }
    }
    if (current !== null && !found) { throw new Error('现有 Codex MCP 使用内联定义，无法单独覆盖此条目'); }
    let after = kept.join('');
    if (value !== null) {
        const fields = Object.entries(value).map(([key, entry]) => {
            if (!/^[a-z0-9_]+$/.test(key)) { throw new Error('Codex MCP 配置字段无法恢复'); }
            return key + ' = ' + tomlValue(entry);
        });
        after += (after && !after.endsWith(eol) ? eol : '') + ['[mcp_servers.' + name + ']', ...fields, ''].join(eol);
    }
    const checked = parseToml(after);
    const restored = plainEntry(checked.mcp_servers?.[name]) ?? null;
    if (!isDeepStrictEqual(restored, value)) { throw new Error('无法验证拟写入的 Codex MCP 条目'); }
    const unrelated = doc => {
        if (doc.mcp_servers) {
            delete doc.mcp_servers[name];
            if (!Object.keys(doc.mcp_servers).length) { delete doc.mcp_servers; }
        }
        return doc;
    };
    if (!isDeepStrictEqual(unrelated(before), unrelated(checked))) { throw new Error('Codex MCP 配置包含无法安全分离的条目'); }
    return { current, after: after || null };
}

function tomlValue(value) {
    if (typeof value === 'string') { return JSON.stringify(value); }
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) { return String(value); }
    if (Array.isArray(value)) { return '[' + value.map(tomlValue).join(', ') + ']'; }
    if (object(value)) {
        return '{ ' + Object.entries(value).map(([key, entry]) => JSON.stringify(key) + ' = ' + tomlValue(entry)).join(', ') + ' }';
    }
    throw new Error('现有 Codex MCP 字段无法恢复');
}

function claudeTable(content, name, owner, value) {
    const config = content ? JSON.parse(content) : {};
    if (!object(config) || (config.projects !== undefined && !object(config.projects))) {
        throw new Error('Claude Code 本机项目配置无效');
    }
    const project = owner ? (config.projects?.[owner] ?? {}) : config;
    if (!object(project) || (project.mcpServers !== undefined && !object(project.mcpServers))) {
        throw new Error('Claude Code 本机 MCP 配置无效');
    }
    const current = project.mcpServers?.[name] ?? null;
    if (isDeepStrictEqual(current, value)) { return { current, after: content }; }
    if (owner) { (config.projects ||= {})[owner] = project; }
    const servers = project.mcpServers ||= {};
    if (value === null) { delete servers[name]; }
    else { servers[name] = value; }
    if (!Object.keys(servers).length) { delete project.mcpServers; }
    if (owner && !Object.keys(project).length) { delete config.projects[owner]; }
    if (config.projects && !Object.keys(config.projects).length) { delete config.projects; }
    return { current, after: Object.keys(config).length ? JSON.stringify(config, null, 2) + '\n' : null };
}

async function claudeTarget(ctx, name) {
    const root = ctx.root;
    let roots = [root];
    if (await fs.lstat(path.join(root, '.git')).catch(error => { if (error.code !== 'ENOENT') { throw error; } })) {
        const { stdout } = await exec('/usr/bin/git', ['worktree', 'list', '--porcelain', '-z'], {
            cwd: root, timeout: 4000, maxBuffer: 512 * 1024, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
        });
        roots = stdout.split('\0').filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
        if (!roots.length) { throw new Error('无法确认 Claude Code 的 Git 工作树范围'); }
    }
    const owner = await fs.realpath(roots[0]);
    const directory = await resolveConfigDirectory(ctx.env?.CLAUDE_CONFIG_DIR || ctx.home);
    const local = path.join(directory, '.claude.json');
    // 本机作用域会被同仓库的工作树共享。共享时仅写所选工作树的项目层。
    if (roots.length === 1) { return { file: local, owner }; }
    const config = JSON.parse((await readTarget(local)).content || '{}');
    if (config.projects?.[owner]?.mcpServers?.[name]) {
        throw new Error('Claude Code 的同名本机 MCP 登记由多个工作树共用，当前无法隔离覆盖');
    }
    return { file: path.join(root, '.mcp.json'), owner: null };
}

function documentValue(record, text, replacement) {
    return record.host === 'codex'
        ? codexTable(text, record.name, replacement)
        : claudeTable(text, record.name, record.owner, replacement);
}

function serverName(item) {
    return item.kind === 'tool' || supportsStartup({ ...item, version: item.version ?? item.latest }) ? 'workbench-' + item.id : 'cv-test1';
}

function checkTarget(ctx, item) {
    return claudeTarget(ctx, serverName(item));
}

async function plan(ctx, previous, next, remove) {
    const name = previous?.name || serverName(next);
    if (!/^[a-z0-9-]+$/.test(name)) { throw new Error('MCP 登记名称无效'); }
    const target = remove ? previous : ctx.host === 'codex' ? { file: path.join(ctx.root, '.codex', 'config.toml') } : await claudeTarget(ctx, name);
    if (!target || (previous && (previous.file !== target.file || previous.owner !== target.owner))) {
        throw new Error('MCP 登记位置已变化，请先解除旧接入');
    }
    const descriptor = { host: ctx.host, file: target.file, owner: target.owner, name };
    const before = await readTarget(target.file);
    const entry = remove ? previous.original : nativeEntry(ctx.host, next);
    const prepared = documentValue(descriptor, before.content, entry);
    if (remove && !isDeepStrictEqual(prepared.current, previous.entry)) { return { edits: [], mcp: null }; }
    const same = previous && isDeepStrictEqual(prepared.current, previous.entry);
    const original = same ? previous.original : prepared.current;
    const section = (ctx.host === 'codex' ? 'mcp_servers.' : 'mcpServers.') + name;
    return {
        edits: before.content === prepared.after ? [] : [{ path: target.file, before: before.content, after: prepared.after, mode: before.mode, section }],
        mcp: remove ? null : { ...descriptor, original, entry }
    };
}

function nativeEntry(host, next) {
    const args = [path.join(next.directory, 'installed-capability-runtime.cjs'), next.snapshotFile];
    const startup = supportsStartup(next);
    if (next.kind === 'tool' || startup) {
        return { ...(host === 'claude' ? { type: 'stdio' } : { cwd: next.root, ...(startup ? { tool_timeout_sec: 3600 } : {}) }),
            command: next.node, args: [...args, '--mcp'] };
    }
    const command = [next.node, ...args, '--cv-headers'].map(shell).join(' ');
    return host === 'codex' ? { url: ENDPOINT, http_headers_helper: command }
        : { type: 'http', url: ENDPOINT, headersHelper: command };
}

async function inspect(ctx, record) {
    const name = record.name || 'cv-test1';
    const text = (await readTarget(record.file)).content;
    const value = record.host === 'codex' ? plainEntry(parseToml(text || '').mcp_servers?.[name]) :
        (record.owner ? JSON.parse(text || '{}').projects?.[record.owner] : JSON.parse(text || '{}'))?.mcpServers?.[name];
    if (!isDeepStrictEqual(value, record.entry)) { return 'MCP 登记已缺失或被覆盖'; }
    if (ctx.host === 'claude') {
        const target = await claudeTarget(ctx, name);
        if (target.file !== record.file || target.owner !== record.owner) { return 'MCP 登记的工作树范围已变化'; }
    }
    return '';
}

module.exports = { plan, inspect, checkTarget };
