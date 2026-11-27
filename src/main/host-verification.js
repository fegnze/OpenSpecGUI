'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const serviceEvents = {
    codex: ['SessionStart', 'PreToolUse'],
    claude: ['SessionStart', 'PreToolUse'],
    dsh: ['system-prompt/assemble', 'tools.guard']
};
const receiptName = /^\d{13}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const sha256 = /^[0-9a-f]{64}$/;
const summaries = new Map();

function validProject(project) {
    return project && typeof project.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(project.id) &&
        typeof project.rootPath === 'string' && path.isAbsolute(project.rootPath);
}

function validVersion(value) {
    return typeof value === 'string' && value.length <= 128 && versionPattern.test(value);
}

function parseReceipt(bytes, timestamp, project, host) {
    const data = JSON.parse(bytes);
    const events = serviceEvents[host];
    if (data?.schema !== 1 || !validVersion(data.checkVersion) ||
        data.host !== host || data.projectId !== project.id || data.root !== project.rootPath ||
        data.timestamp !== new Date(timestamp).toISOString() || !events.includes(data.event) ||
        typeof data.reason !== 'string' || data.reason.length > 512 || !Array.isArray(data.bindings)) { return; }
    const outcomes = data.event === events[0] ? ['context', 'error', 'skipped'] : ['pass', 'deny', 'error', 'timeout', 'skipped'];
    if (!outcomes.includes(data.decision) || !data.bindings.every(binding =>
        typeof binding?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(binding.id) && validVersion(binding.version))) { return; }
    const evidence = data.nativeVerification;
    const nativeVerification = data.event === events[1] && ['pass', 'deny'].includes(data.decision) &&
        evidence?.id === 'portable-paths' && sha256.test(evidence.revision || '') &&
        validVersion(evidence.hostVersion) && sha256.test(evidence.sessionDigest || '') ? evidence : null;
    return {
        event: data.event, checkVersion: data.checkVersion,
        bindings: data.bindings.map(({ id, version }) => ({ id, version })),
        summary: { timestamp: data.timestamp, decision: data.decision, reason: data.reason },
        nativeVerification
    };
}

async function readSummary(file, timestamp, project, host) {
    let handle;
    try {
        handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o022) || info.size > 64 * 1024) { return; }
        const signature = [info.dev, info.ino, info.ctimeMs, info.size, project.rootPath].join('|');
        const cached = summaries.get(file);
        if (cached?.signature === signature) { return cached.value; }
        const buffer = Buffer.alloc(info.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== info.size) { return; }
        const value = parseReceipt(buffer.toString('utf8', 0, bytesRead), timestamp, project, host);
        if (value && ((info.mode & 0o7777) !== 0o600 || info.uid !== process.getuid())) { value.nativeVerification = null; }
        // 保存轻量摘要。下次同名文件被替换、编辑或项目根目录变化时重新核对。
        summaries.set(file, { signature, value });
        if (summaries.size > 768) { summaries.delete(summaries.keys().next().value); }
        return value;
    } catch (error) {
        // 滚动清理、外部链接及坏 JSON 可以跳过，读取权限或 I/O 错误需要界面提示。
        if (!(error instanceof SyntaxError) && !['ENOENT', 'ELOOP'].includes(error.code)) { throw error; }
    } finally { if (handle) { await handle.close(); } }
}

async function receiptNames(dir) {
    if (await fs.realpath(dir) !== dir) { return []; }
    const now = Date.now();
    return (await fs.readdir(dir, { withFileTypes: true }))
        .filter(entry => entry.isFile() && receiptName.test(entry.name) && Number(entry.name.slice(0, 13)) <= now)
        .map(entry => entry.name).sort().reverse().slice(0, 256);
}

async function hostEvents(projectDir, project, host, since) {
    const result = {};
    const earliest = typeof since === 'string' ? Date.parse(since) : since ?? 0;
    if (!Number.isFinite(earliest)) { return result; }
    const dir = path.join(projectDir, host);
    try {
        for (const name of await receiptNames(dir)) {
            const timestamp = Number(name.slice(0, 13));
            if (timestamp < earliest) { break; }
            const receipt = await readSummary(path.join(dir, name), timestamp, project, host);
            if (receipt?.checkVersion !== '1.0.0' || Object.hasOwn(result, receipt.event)) { continue; }
            result[receipt.event] = receipt.summary;
            if (Object.keys(result).length === serviceEvents[host].length) { break; }
        }
    } catch (error) {
        return ['ENOENT', 'ELOOP'].includes(error.code) ? {} : null;
    }
    return result;
}

/** 返回当前登记工作树中，各宿主两种原生事件最近一次可信回执的摘要。 */
async function readHostVerification({ userDataPath, project, sinceByHost = {} }) {
    const result = { codex: {}, claude: {}, dsh: {} };
    if (!validProject(project)) { return result; }
    let base;
    try { base = await fs.realpath(userDataPath); }
    catch (error) { return error.code === 'ENOENT' ? result : { codex: null, claude: null, dsh: null }; }
    const dir = path.join(base, 'host-integration', 'receipts', project.id);
    await Promise.all(Object.keys(result).map(async host => {
        result[host] = await hostEvents(dir, project, host, sinceByHost[host]);
    }));
    return result;
}

/** 当前路径规范安装所对应的原生文件检查回执。 */
async function readInstalledVerification({ userDataPath, record, hostVersion }) {
    if (record?.id !== 'portable-paths' || !Object.hasOwn(serviceEvents, record.host) ||
        !validVersion(hostVersion) || hostVersion !== record.hostVersion || record.removed ||
        !sha256.test(record.revision || '') || !validVersion(record.version)) { return null; }
    const project = { id: record.projectId, rootPath: record.root };
    if (!validProject(project)) { return null; }
    try {
        const base = await fs.realpath(userDataPath);
        const dir = path.join(base, 'host-integration', 'receipts', project.id, record.host);
        for (const name of await receiptNames(dir)) {
            const receipt = await readSummary(path.join(dir, name), Number(name.slice(0, 13)), project, record.host);
            const evidence = receipt?.nativeVerification;
            if (receipt?.checkVersion === '1.0.0' && evidence?.revision === record.revision && evidence.hostVersion === hostVersion &&
                receipt.bindings.some(item => item.id === record.id && item.version === record.version)) { return receipt.summary; }
        }
    } catch { /* 无法读取回执时保留待验证状态。 */ }
    return null;
}

module.exports = { readHostVerification, readInstalledVerification };
