'use strict';

/**
 * 声明范围内的只读探测：block、file-exists、command-version、repo-baseline、mcp-server。
 * 路径只能来自声明和宿主资料，并且必须位于用户主目录内；命令无 shell、带超时，只读取版本号。
 * 探测从不修改文件，也不做安装或修复，也不读取或返回凭据字段。
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const toml = require('smol-toml');
const yaml = require('yaml');
const { PROBE_COMMANDS, renderTemplate } = require('../core/capability-declaration');

const TIMEOUT = 5000;

function expandHome(value, homeDir) {
    if (value === '~') { return homeDir; }
    return value.startsWith('~/') ? path.join(homeDir, value.slice(2)) : value;
}

/** 解析探测路径；越界时抛出错误。 */
function resolveProbePath(value, homeDir) {
    const file = path.resolve(expandHome(String(value), homeDir));
    const root = path.resolve(homeDir);
    if (file !== root && !file.startsWith(root + path.sep)) { throw new Error('探测路径超出允许范围：' + value); }
    return file;
}

function blockPattern(blockId) {
    const id = blockId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('<!--\\s*agent-workbench:' + id + ':begin\\s+v=(\\d+\\.\\d+\\.\\d+)\\s*-->[\\s\\S]*?<!--\\s*agent-workbench:' + id + ':end\\s*-->');
}

async function commandDirs(homeDir, pathValue) {
    const dirs = String(pathValue || '').split(path.delimiter).filter(Boolean);
    try {
        const nvm = path.join(homeDir, '.nvm', 'versions', 'node');
        const versions = (await fs.readdir(nvm)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        dirs.push(...versions.map(version => path.join(nvm, version, 'bin')));
    } catch { /* 未安装 nvm */ }
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
    return [...new Set(dirs)];
}

async function findCommand(name, homeDir, pathValue) {
    for (const dir of await commandDirs(homeDir, pathValue)) {
        const file = path.join(dir, name);
        try { await fs.access(file, fs.constants.X_OK); return { file, dirs: [dir] }; } catch { /* 继续查找 */ }
    }
    return null;
}

function readVersion(file, dirs, timeout) {
    return new Promise(resolve => {
        const env = { PATH: [...dirs, '/usr/bin', '/bin'].join(path.delimiter), HOME: os.homedir(), CI: 'true',
            OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1' };
        execFile(file, ['--version'], { env, timeout, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) => {
            if (error) { resolve({ error: error.killed ? '读取版本超时' : '无法运行：' + error.message }); return; }
            const match = String(stdout).match(/\d+\.\d+\.\d+/);
            resolve(match ? { version: match[0] } : { error: '无法识别版本输出' });
        });
    });
}

function git(root, args, timeout) {
    return new Promise(resolve => {
        execFile('git', ['-C', root, ...args], { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
            env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin', HOME: os.homedir(), GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
        (error, stdout) => resolve(error ? null : String(stdout)));
    });
}

function matcher(pattern) {
    const name = path.posix.basename(pattern);
    if (!name.includes('*')) { return null; }
    const escaped = name.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp('^' + escaped + '$');
}

function forbiddenDependencies(text, names) {
    if (text === null || text === undefined) { return []; }
    let data;
    try { data = JSON.parse(text); } catch { return []; }
    const deps = { ...(data.dependencies || {}), ...(data.devDependencies || {}), ...(data.optionalDependencies || {}) };
    return names.filter(name => Object.prototype.hasOwnProperty.call(deps, name)).map(name => 'package.json 依赖 ' + name);
}

/** 某个 Git 引用中仍存在的应移除项。 */
async function refViolations(root, ref, absent, forbid, timeout) {
    const found = [];
    for (const pattern of absent) {
        const regex = matcher(pattern);
        if (!regex) {
            if (await git(root, ['cat-file', '-e', ref + ':' + pattern], timeout) !== null) { found.push(pattern); }
            continue;
        }
        const dir = path.posix.dirname(pattern);
        const listing = await git(root, ['ls-tree', '--name-only', ref, dir === '.' ? '.' : dir + '/'], timeout);
        for (const line of (listing || '').split('\n').filter(Boolean)) {
            if (regex.test(path.posix.basename(line))) { found.push(line); }
        }
    }
    found.push(...forbiddenDependencies(await git(root, ['show', ref + ':package.json'], timeout), forbid));
    return found;
}

/** 工作树中仍存在的应移除项。 */
async function worktreeViolations(root, absent, forbid) {
    const found = [];
    for (const pattern of absent) {
        const regex = matcher(pattern);
        if (!regex) {
            try { await fs.lstat(path.join(root, pattern)); found.push(pattern); } catch { /* 不存在 */ }
            continue;
        }
        const dir = path.posix.dirname(pattern);
        let names = [];
        try { names = await fs.readdir(path.join(root, dir)); } catch { /* 目录不存在 */ }
        found.push(...names.filter(name => regex.test(name)).map(name => (dir === '.' ? '' : dir + '/') + name));
    }
    let text = null;
    try { text = await fs.readFile(path.join(root, 'package.json'), 'utf8'); } catch { /* 无 package.json */ }
    found.push(...forbiddenDependencies(text, forbid));
    return found;
}

const brief = items => items.slice(0, 3).join('、') + (items.length > 3 ? ' 等 ' + items.length + ' 项' : '');

/** 比对主分支、当前分支和工作树，返回 { ok, detail, status }。只读，不联网。 */
async function repoBaseline(probe, { projectRoot, params, timeout }) {
    if (!projectRoot) { return { ok: false, status: 'not-achieved', detail: '未打开适用仓库，无法检查仓库基线' }; }
    const absent = (probe.absent || []).map(item => renderTemplate(item, params));
    const forbid = (probe.packageForbid || []).map(item => renderTemplate(item, params));
    if (await git(projectRoot, ['rev-parse', '--verify', 'HEAD'], timeout) === null) {
        return { ok: false, status: 'not-achieved', detail: '当前目录不是 Git 工作树，无法检查仓库基线' };
    }
    let main = (await git(projectRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], timeout) || '').trim();
    if (!main) {
        for (const name of ['origin/main', 'origin/master']) {
            if (await git(projectRoot, ['rev-parse', '--verify', name], timeout) !== null) { main = name; break; }
        }
    }
    const mainName = main.replace(/^origin\//, '');
    const [m, h, w] = await Promise.all([
        main ? refViolations(projectRoot, main, absent, forbid, timeout) : Promise.resolve(null),
        refViolations(projectRoot, 'HEAD', absent, forbid, timeout),
        worktreeViolations(projectRoot, absent, forbid)
    ]);
    if (m === null) {
        if (h.length) { return { ok: false, status: 'not-achieved', detail: (w.length ? '仓库尚未迁移：' : '仓库迁移尚未提交：') + brief(h) }; }
        return w.length ? { ok: false, status: 'abnormal', detail: '工作树中重新出现：' + brief(w) } : { ok: true, detail: '仓库符合基线（未找到远端主分支）' };
    }
    if (m.length) {
        if (!h.length) { return { ok: false, status: 'not-achieved', detail: '仓库迁移只在当前分支，尚未进入主分支 ' + mainName }; }
        return { ok: false, status: 'not-achieved', detail: (w.length ? '主分支 ' + mainName + ' 尚未完成仓库迁移：' : '仓库迁移尚未提交到主分支 ' + mainName + '：') + brief(m) };
    }
    if (h.length) {
        return { ok: false, status: 'not-achieved', detail: '当前分支缺少主分支 ' + mainName + ' 的仓库迁移，更新到 ' + mainName + ' 后即可接入' +
            (w.length ? '（工作树中有未提交的同类改动，更新时以主分支版本为准）' : '') };
    }
    if (w.length) { return { ok: false, status: 'abnormal', detail: '工作树中重新出现：' + brief(w) }; }
    return { ok: true, detail: '主分支 ' + mainName + ' 和当前分支均符合仓库基线' };
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function findDshMcpEntry(node, serverName) {
    if (Array.isArray(node)) {
        for (const item of node) {
            const found = findDshMcpEntry(item, serverName);
            if (found) { return found; }
        }
        return null;
    }
    if (!isPlainObject(node)) { return null; }
    if (isPlainObject(node.config) && node.config.serverName === serverName) {
        return { found: true, url: typeof node.config.url === 'string' ? node.config.url : '' };
    }
    if (node.id === 'agent-workbench-' + serverName && node.name === '@deepseek-ai/dsh-mcp-client') {
        return { found: true, url: isPlainObject(node.config) && typeof node.config.url === 'string' ? node.config.url : '' };
    }
    for (const value of Object.values(node)) {
        const found = findDshMcpEntry(value, serverName);
        if (found) { return found; }
    }
    return null;
}

/** 只读检查宿主 MCP 配置文件中是否存在目标服务名及可选地址，不读取任何凭据/请求头字段。 */
function readMcpEntry(hostId, text, serverName) {
    if (hostId === 'codex') {
        const doc = toml.parse(text);
        const entry = isPlainObject(doc) && isPlainObject(doc.mcp_servers) ? doc.mcp_servers[serverName] : null;
        return isPlainObject(entry) ? { found: true, url: typeof entry.url === 'string' ? entry.url : '' } : { found: false };
    }
    if (hostId === 'claude') {
        const doc = JSON.parse(text);
        const entry = isPlainObject(doc) && isPlainObject(doc.mcpServers) ? doc.mcpServers[serverName] : null;
        return isPlainObject(entry) ? { found: true, url: typeof entry.url === 'string' ? entry.url : '' } : { found: false };
    }
    if (hostId === 'dsh') {
        const doc = yaml.parse(text);
        return findDshMcpEntry(doc, serverName) || { found: false };
    }
    throw new Error('不支持 MCP 配置探测的宿主：' + (hostId || '未知'));
}

async function mcpServerProbe(probe, { homeDir, host, hostInfo, params, environments }) {
    const hostId = host || (params.host && params.host.id);
    const configRef = probe.file ? renderTemplate(probe.file, params) : (hostInfo && hostInfo.mcpConfig);
    if (!configRef) { return { ok: false, detail: '宿主缺少 mcpConfig 路径' }; }
    const file = resolveProbePath(configRef, homeDir);
    let targets;
    if (probe.fromEnvironments) {
        targets = (environments || []).filter(env => env && env.enabled === true && typeof env.mcp === 'string' && env.mcp).map(env => env.mcp);
        if (!targets.length) { return { ok: false, detail: '环境清单中没有启用的 MCP' }; }
    } else {
        targets = [renderTemplate(probe.serverName, params)];
    }
    const expectUrl = probe.url ? renderTemplate(probe.url, params) : null;
    let text;
    try { text = await fs.readFile(file, 'utf8'); } catch { return { ok: false, detail: '找不到 ' + file }; }
    const missing = [];
    for (const name of targets) {
        let entry;
        try { entry = readMcpEntry(hostId, text, name); }
        catch (error) { return { ok: false, detail: '无法解析 ' + file + '：' + error.message }; }
        if (!entry.found) { missing.push(name); continue; }
        if (expectUrl && entry.url !== expectUrl) {
            return { ok: false, detail: 'MCP ' + name + ' 地址为 ' + (entry.url || '空') + '，应为 ' + expectUrl };
        }
    }
    if (missing.length) { return { ok: false, detail: file + ' 中找不到 MCP ' + missing.join('、') }; }
    return { ok: true, detail: file + ' 已登记 ' + targets.join('、') };
}

/**
 * 运行一项探测。context: { homeDir, host, hostInfo, declaration, params, record, pathValue, timeout, projectRoot, environments }。
 * 返回 { id, ok, detail }，仓库基线检查另附 status。
 */
async function runProbe(check, context) {
    const { homeDir = os.homedir(), host, hostInfo, declaration, params = {}, record, pathValue = process.env.PATH,
        timeout = TIMEOUT, projectRoot, environments } = context;
    const probe = check.probe;
    const result = (ok, detail) => ({ id: check.id, ok, detail });
    try {
        if (probe.type === 'block') {
            const file = resolveProbePath(probe.file ? renderTemplate(probe.file, params) : hostInfo.contextFile, homeDir);
            const blockId = probe.blockId || declaration.id;
            let text;
            try { text = await fs.readFile(file, 'utf8'); } catch { return result(false, '找不到 ' + file); }
            const match = text.match(blockPattern(blockId));
            if (!match) { return result(false, file + ' 中找不到区块 ' + blockId); }
            const expected = record ? record.capabilityVersion : declaration.version;
            return match[1] === expected ? result(true, '区块版本 ' + match[1]) :
                result(false, '区块版本为 ' + match[1] + '，记录为 ' + expected);
        }
        if (probe.type === 'file-exists') {
            const file = resolveProbePath(renderTemplate(probe.path, params), homeDir);
            try { await fs.access(file); return result(true, file + ' 存在'); } catch { return result(false, '找不到 ' + file); }
        }
        if (probe.type === 'command-version') {
            if (!PROBE_COMMANDS.includes(probe.command)) { return result(false, '不允许的探测命令：' + probe.command); }
            const expect = renderTemplate(probe.expect, params);
            const command = await findCommand(probe.command, homeDir, pathValue);
            if (!command) { return result(false, '找不到 ' + probe.command); }
            const { version, error } = await readVersion(command.file, command.dirs, timeout);
            if (error) { return result(false, probe.command + ' ' + error); }
            return version === expect || expect === '*' ? result(true, probe.command + ' ' + version) :
                result(false, probe.command + ' 为 ' + version + '，应为 ' + expect);
        }
        if (probe.type === 'repo-baseline') {
            return { id: check.id, ...(await repoBaseline(probe, { projectRoot, params, timeout })) };
        }
        if (probe.type === 'mcp-server') {
            return { id: check.id, ...(await mcpServerProbe(probe, { homeDir, host, hostInfo, params, environments })) };
        }
        return result(false, '不支持的探测类型：' + probe.type);
    } catch (error) {
        return result(false, error.message);
    }
}

module.exports = { runProbe, resolveProbePath, blockPattern, findCommand };