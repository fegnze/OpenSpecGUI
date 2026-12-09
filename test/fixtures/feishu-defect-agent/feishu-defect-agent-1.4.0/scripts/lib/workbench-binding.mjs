import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, Fault, validateBinding } from './io.mjs';

function invalidInstall() {
  return new Fault('WORKBENCH_INSTALL_INVALID', '请在工作台中重新绑定飞书缺陷 Skill。');
}

async function privateDirectory(dir) {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || (stat.mode & 0o022) || (process.getuid && stat.uid !== process.getuid())) {
    throw invalidInstall();
  }
}

async function readBoundedJson(file, limit, privateFile) {
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (privateFile ? constants.O_NOFOLLOW : 0);
  const handle = await fs.open(file, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit || (privateFile && ((stat.mode & 0o022) || (process.getuid && stat.uid !== process.getuid())))) {
      throw new Fault('INVALID_BINDING', '绑定记录无法安全读取。');
    }
    const bytes = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== stat.size) throw new Fault('INVALID_BINDING', '绑定记录已变化，请重试。');
    // JSON.parse 可能将输入片段写到错误消息里，统一返回固定诊断。
    try { return JSON.parse(bytes.toString('utf8', 0, total)); }
    catch { throw new Fault('INVALID_BINDING', '请在工作台核对绑定 JSON。'); }
  } finally { await handle.close(); }
}

const needsInput = '请用真实项目参数替换 EXAMPLE 占位值，再返回工作台检查。';

export class BindingError extends Fault {
    constructor(message, code = 'INVALID_BINDING') { super(code, message); }
}

export function checkSettings(value, depth = 0, allowPlaceholders = false) {
    if (depth > 32) { throw new BindingError('绑定文件嵌套过深'); }
    if (typeof value === 'string') {
        if (!allowPlaceholders && /\bEXAMPLE_[A-Z0-9_]+/.test(value)) { throw new BindingError(needsInput, 'BINDING_REQUIRED'); }
        if (/\b(?:Bearer|Basic)\s+[^\s]+|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|https?:\/\/[^\s/?#]+@|[?&](?:access_token|refresh_token|app_secret|client_secret|api_key|token|password)=[^&#\s]+/i.test(value)) {
            throw new BindingError('绑定文件包含内嵌凭据，请改用环境变量引用');
        }
    }
    if (!value || typeof value !== 'object') { return; }
    for (const [key, child] of Object.entries(value)) {
        if (/(?:token|secret|password|passwd|authorization|apikey|privatekey|cookie)$/i.test(key.replace(/[_-]/g, ''))) {
            throw new BindingError('绑定文件包含内嵌凭据字段，请改用环境变量引用');
        }
        if (/_env$/i.test(key) && (typeof child !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(child))) {
            throw new BindingError('凭据引用必须填写环境变量名称');
        }
        checkSettings(child, depth + 1, allowPlaceholders);
    }
}

export function validateWorkbenchValues(data) {
    checkSettings(data);
    try { validateBinding(data, { projectOnly: true }); }
    catch { throw new BindingError('请核对单项目绑定的 version、host、project_key、work_item_type、fields 和可选配置'); }
    if (['title', 'state', 'priority', 'owners', 'description'].some(key => !data.fields[key].trim())) {
        throw new BindingError('飞书字段映射不能为空');
    }
}

async function fileExists(file) {
    try { await fs.lstat(file); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function privatePathExists(dirs) {
    for (const dir of dirs) {
        if (!await fileExists(dir)) return false;
        await privateDirectory(dir);
    }
    return true;
}

async function previousBinding(project) {
    const reference = path.join(project, 'reference.json');
    if (!await fileExists(reference)) return null;
    const entry = await readBoundedJson(reference, 32 * 1024, true);
    if (typeof entry?.path !== 'string' || !path.isAbsolute(entry.path) || path.extname(entry.path).toLowerCase() !== '.json') {
        throw new Fault('INVALID_BINDING', '工作台保留的原项目设置记录无法读取。');
    }
    return path.resolve(entry.path);
}

/** 原版按绑定文件路径存储检查点。继续直接使用该目录，保留原请求和回执。 */
async function previousRun(project, worktree, key, scope, runId) {
    const bindingPath = await previousBinding(project);
    if (!bindingPath) return null;
    const bindingDir = path.dirname(bindingPath);
    const stateDir = path.join(os.homedir(), '.cache', 'feishu-defect-agent', digest(bindingPath).slice(0, 20));
    const runDir = path.join(stateDir, runId);
    const checkpointFile = path.join(runDir, 'run.json');
    if (!await fileExists(checkpointFile)) return null;
    await privateDirectory(stateDir);
    await privateDirectory(runDir);
    if (await fs.realpath(runDir) !== runDir) throw invalidInstall();
    const checkpoint = await readBoundedJson(checkpointFile, 32 * 1024 * 1024, true);
    const routes = checkpoint?.selection?.repositories;
    const hostKeys = ['codex', 'claude-code', 'dsh'];
    const recorded = hostKeys.filter(host => Object.hasOwn(checkpoint?.host ?? {}, host));
    const currentHost = scope.host === 'claude' ? 'claude-code' : scope.host;
    if (checkpoint?.version !== 1 || checkpoint.id !== runId || !checkpoint.actor?.id ||
        routes?.length !== 1 || routes[0]?.path !== scope.checkoutRoot ||
        (recorded.length && (recorded.length !== 1 || recorded[0] !== currentHost))) {
        throw new Fault('RUN_SCOPE', '请回到原工作树和宿主继续现有飞书缺陷任务。');
    }
    if (!recorded.length) {
        for (const host of ['codex', 'claude', 'dsh']) {
            if (host === scope.host) continue;
            const other = path.join(worktree, host, 'feishu-defect-bindings', key);
            if (await previousBinding(other) === bindingPath) {
                throw new Fault('RUN_SCOPE', '原检查点由多个宿主共用且没有宿主记录，无法确定恢复位置。');
            }
        }
    }
    const binding = await readBoundedJson(bindingPath, 512 * 1024, false);
    checkSettings(binding);
    validateBinding(binding);
    return { binding, bindingPath, bindingDir, stateDir, workbench: scope };
}

// 只从正在执行的真实 Skill 位置和应用已登记的版本识别用户目录。
export async function workbenchBinding(checkoutRoot, host, runId, operation) {
  if (runId && !/^[a-zA-Z0-9_-]{8,100}$/.test(runId)) throw new Fault('INVALID_RUN', '飞书缺陷任务编号无效。');
  const moduleFile = await fs.realpath(fileURLToPath(import.meta.url));
  const versionDir = path.resolve(path.dirname(moduleFile), '../..');
  const versions = path.dirname(versionDir);
  const store = path.dirname(versions);
  const version = path.basename(versionDir);
  if (path.basename(versions) !== 'versions' || path.basename(store) !== 'capabilities' || !/^[a-f0-9]{64}$/.test(version)) return null;
  const dataDir = path.dirname(store);
  const relative = path.relative(checkoutRoot, dataDir);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw invalidInstall();
  for (const dir of [dataDir, store, versions, versionDir]) await privateDirectory(dir);
  const registry = await readBoundedJson(path.join(store, 'registry.json'), 32 * 1024 * 1024, true);
  const entry = path.join(versionDir, 'SKILL.md');
  const item = registry?.records?.find(row => row.id === 'feishu-defect-agent' && row.kind === 'skill');
  const selectedVersion = item?.versions?.find(v => v.builtin && v.digest === version && v.localEntry === entry);
  if (registry?.schema !== 2 || !selectedVersion || !Array.isArray(registry.bindings)) throw invalidInstall();
  const bindings = registry.bindings.filter(b => b.id === item.id && b.root === checkoutRoot);
  const matches = bindings.filter(b => b.version === selectedVersion.version && b.host === host);
  if (matches.length !== 1) {
    throw new Fault('BINDING_REQUIRED', '请在工作台为当前工作树和宿主启用此 Skill。');
  }
  const projectKey = digest(checkoutRoot);
  const scopes = path.join(dataDir, 'capability-projects');
  const worktree = path.join(scopes, projectKey);
  const hostDir = path.join(worktree, matches[0].host);
  const settings = path.join(hostDir, 'feishu-defect-bindings');
  const project = path.join(settings, projectKey);
  const sharedDir = path.join(worktree, 'shared');
  const sharedSettings = path.join(sharedDir, 'feishu-defect-bindings');
  const sharedProject = path.join(sharedSettings, projectKey);
  const sharedFile = path.join(sharedProject, 'project.json');
  try {
    for (const dir of [scopes, worktree]) await privateDirectory(dir);
    const hasHostDirectory = await privatePathExists([hostDir, settings, project]);
    const hasSharedFile = await privatePathExists([sharedDir, sharedSettings, sharedProject]) && await fileExists(sharedFile);
    const bindingPath = hasSharedFile ? sharedFile : path.join(project, 'project.json');
    const stateDir = path.join(project, 'runtime');
    const workbench = { dataDir, checkoutRoot, host, versionDigest: version };
    const versions = Array.isArray(matches[0].legacyVersions) ? matches[0].legacyVersions : [];
    const legacyVersions = ['1.2.0', '1.3.0'].filter(version => versions.includes(version));
    if (runId && legacyVersions.length && hasHostDirectory && !await fileExists(path.join(stateDir, runId, 'run.json'))) {
        const legacy = await previousRun(project, worktree, projectKey, workbench, runId);
        if (legacy) {
            // 可查看或结束已核实宿主的旧检查点，即使工作树后来改用了另一个飞书项目。
            const localOnly = hasSharedFile && ['status', 'pause', 'stop'].includes(operation);
            if (!localOnly && await fileExists(bindingPath)) {
                const current = await readBoundedJson(bindingPath, 512 * 1024, true);
                if (['host', 'project_key', 'work_item_type'].some(key => current?.[key] !== legacy.binding[key])) {
                    throw new Fault('BINDING_CHANGED', '工作台中的飞书项目已变化，请恢复原项目设置后继续。');
                }
            }
            return { ...legacy, legacyVersions };
        }
    }
    const binding = await readBoundedJson(bindingPath, 512 * 1024, true);
    validateWorkbenchValues(binding);
    return { binding, bindingPath, bindingDir: checkoutRoot, stateDir, workbench };
  } catch (error) {
    if (error.code === 'ENOENT') throw new Fault('BINDING_REQUIRED', '请在工作台打开当前工作树并完成飞书缺陷设置。');
    throw error;
  }
}
