'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile, spawn, spawnSync } = require('node:child_process');
const { findProject, capabilities, readBytes, edits, evaluatePaths, receipt } = require('./workbench-hook.cjs');
const { feishuTools, configuredReadTool } = require('./feishu-document-tools');
const { wikiTools } = require('./feishu-wiki-tools');
const { googleDriveTools } = require('./google-drive-tools');
const { driveContentTools } = require('./google-drive-content-tools');
const { googleDocsTools } = require('./google-docs-tools');
const { startupTool, supportsStartup } = require('./installed-defect-startup.cjs');

const definitions = { feishu: [...feishuTools, configuredReadTool, ...wikiTools],
    'google-drive': [...googleDriveTools, ...driveContentTools, ...googleDocsTools] };
const providers = Object.keys(definitions);
const cancellableTools = new Set([...driveContentTools, ...googleDocsTools].map(tool => tool.name));
const maxInput = 8 * 1024 * 1024;
const sha = value => createHash('sha256').update(value).digest('hex');
const shellQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const defectOperations = ['doctor', 'choices', 'start', 'status', 'refresh', 'pause', 'resume', 'stop',
    'reconcile', 'host-link', 'suspend', 'detail', 'relations', 'begin', 'handover', 'worker', 'worker-result',
    'deliver', 'transition', 'finish', 'triage-result', 'park', 'sync-qa-state', 'handoff-result',
    'retry-notification', 'update-notification'];
const defectOperationTool = {
    name: 'workbench_feishu_defect_run',
    description: '在当前 DeepSeek Harness 会话执行飞书缺陷运行命令。使用已确认的准备编号启动，使用原 run_id 关联目标及继续运行。参数 input 是此命令的业务输入对象。',
    inputSchema: {
        type: 'object', additionalProperties: false, required: ['command'],
        properties: {
            command: { type: 'string', enum: defectOperations },
            run_id: { type: 'string' },
            issue: { type: 'string' },
            phase: { type: 'string' },
            transition: { type: 'string' },
            input: { type: 'object', additionalProperties: true }
        }
    }
};

function supportsDefectOperations(record) {
    return ['1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(record?.version);
}

function records(userData, root, host) {
    const selected = new Map();
    const removed = new Set();
    const directory = path.join(userData, 'agent-installations', sha(root), host);
    let entries;
    try {
        if (fs.realpathSync(directory) !== directory) { throw new Error('独立接入目录已重定向'); }
        entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (error.code === 'ENOENT') { return { selected, removed }; }
        throw error;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(entry.name)) { continue; }
        const installationPath = path.join(directory, entry.name);
        const ledger = path.join(installationPath, 'active.json');
        try {
            const record = JSON.parse(readBytes(ledger, maxInput, 0o600));
            const { id, revision, version } = record;
            if (id !== entry.name || record.root !== root || record.host !== host) {
                throw new Error('独立接入记录范围无法核验');
            }
            if (record.removed === true) {
                removed.add(id);
                continue;
            }
            if (!/^[a-f0-9]{64}$/.test(revision) || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) {
                throw new Error('独立接入记录无法核验');
            }
            const location = path.join(installationPath, revision);
            if (record.directory !== location || record.snapshotFile !== path.join(location, 'snapshot.json')) {
                throw new Error('独立接入记录路径无效');
            }
            selected.set(id, record);
        } catch (error) { if (error.code !== 'ENOENT') { throw error; } }
    }
    return { selected, removed };
}

function installedProject(cwd, host, userData, legacyUserData) {
    let root = cwd;
    for (;;) {
        const gitRoot = fs.lstatSync(path.join(root, '.git'), { throwIfNoEntry: false });
        const specRoot = fs.statSync(path.join(root, 'openspec'), { throwIfNoEntry: false })?.isDirectory();
        if (gitRoot || specRoot) {
            const { selected, removed } = records(userData, root, host);
            if (legacyUserData && legacyUserData !== userData) {
                try {
                    const old = records(legacyUserData, root, host);
                    for (const [id, record] of old.selected) {
                        if (!selected.has(id) && !removed.has(id)) { selected.set(id, record); }
                    }
                    for (const id of old.removed) {
                        if (!selected.has(id)) { removed.add(id); }
                    }
                } catch { /* 已迁移的能力仍可在旧数据不可用时运行。 */ }
            }
            const record = selected.get('portable-paths') || selected.values().next().value;
            if (gitRoot || record || removed.size) {
                return { root, record, selected, removed };
            }
        }
        const parent = path.dirname(root);
        if (root === parent) { return { selected: new Map(), removed: new Set() }; }
        root = parent;
    }
}

function verifiedFile(record, relative) {
    const manifest = record.files?.find(item => item.path === relative);
    const file = path.join(record.directory, relative);
    if (!manifest || fs.realpathSync(file) !== file) { throw new Error('独立能力安装内容缺失'); }
    const bytes = readBytes(file, maxInput);
    if (sha(bytes) !== manifest.digest) { throw new Error('独立能力安装内容已变更'); }
    return { file, bytes };
}

function runtimeArgs(record, mode) {
    const { file } = verifiedFile(record, 'installed-capability-runtime.cjs');
    if (!path.isAbsolute(record.node) || fs.realpathSync(record.node) !== record.node) {
        throw new Error('独立能力运行环境已变更');
    }
    return [record.node, file, record.snapshotFile, mode];
}

function response(stdout, success, structuredErrors = false) {
    if (!success) {
        let error;
        try { error = JSON.parse(stdout).error; }
        catch { /* 只有结构化错误才能传回宿主。 */ }
        if (structuredErrors && typeof error?.code === 'string' && typeof error?.message === 'string') { return { error }; }
        const message = error?.message || error;
        throw new Error(typeof message === 'string' ? message.slice(0, 600) : '独立能力调用失败');
    }
    return stdout ? JSON.parse(stdout) : {};
}

function request([file, ...args], input, cwd, timeout) {
    const child = spawnSync(file, args, { input: JSON.stringify(input), cwd, timeout, maxBuffer: maxInput, encoding: 'utf8' });
    if (child.error) { throw child.error; }
    return response(child.stdout, child.status === 0);
}

function requestCancellable([file, ...args], input, cwd, signal) {
    const deadline = AbortSignal.timeout(55000);
    const control = signal ? AbortSignal.any([signal, deadline]) : deadline;
    control.throwIfAborted();
    const payload = JSON.stringify(input);
    return new Promise((resolve, reject) => {
        let terminate;
        const child = execFile(file, args, { cwd, maxBuffer: maxInput, encoding: 'utf8', killSignal: 'SIGKILL' }, (error, stdout) => {
            control.removeEventListener('abort', cancel);
            clearTimeout(terminate);
            if (control.aborted) { reject(new Error('Google Drive 操作已中断，重试前请核对目标状态。')); return; }
            try { resolve(response(stdout, !error)); }
            catch (error) { reject(error); }
        });
        function cancel() {
            if (child.kill('SIGTERM')) {
                terminate = setTimeout(() => child.kill('SIGKILL'), 3000);
                terminate.unref();
            }
        }
        control.addEventListener('abort', cancel, { once: true });
        child.stdin.on('error', () => {});
        child.stdin.end(payload);
    });
}

function requestDefectOperation([file, ...args], input, cwd, signal) {
    const deadline = AbortSignal.timeout(580000);
    const control = signal ? AbortSignal.any([signal, deadline]) : deadline;
    control.throwIfAborted();
    return new Promise((resolve, reject) => {
        const grouped = process.platform !== 'win32';
        const child = spawn(file, args, { cwd, detached: grouped, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        const chunks = [];
        let size = 0;
        let failure;
        let terminate;
        function kill(kind) {
            if (!child.pid) { return; }
            try {
                if (grouped) { process.kill(-child.pid, kind); }
                else { child.kill(kind); }
            } catch (error) {
                if (error.code !== 'ESRCH') { failure ||= error; }
            }
        }
        function stop(error) {
            if (failure) { return; }
            failure = error;
            kill('SIGTERM');
            terminate = setTimeout(() => kill('SIGKILL'), 1000);
            terminate.unref();
        }
        const cancel = () => stop(new Error('飞书缺陷操作已中断，请用原运行编号核对任务状态后继续。'));
        control.addEventListener('abort', cancel, { once: true });
        child.stdout.on('data', chunk => {
            if (failure) { return; }
            size += chunk.length;
            if (size > maxInput) { stop(new Error('飞书缺陷运行回执过大')); }
            else { chunks.push(chunk); }
        });
        child.once('error', error => { failure ||= error; });
        child.once('close', status => {
            clearTimeout(terminate);
            control.removeEventListener('abort', cancel);
            if (failure) {
                if (terminate) { kill('SIGKILL'); }
                reject(failure);
                return;
            }
            try { resolve(response(Buffer.concat(chunks, size).toString('utf8'), status === 0, true)); }
            catch (error) { reject(error); }
        });
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(input));
    });
}

function remainingLegacy(legacy, legacyUserData, project, selected, removed) {
    if (!project || !legacy) { return []; }
    try {
        fs.accessSync(legacy, fs.constants.X_OK);
        return capabilities(project, 'dsh', legacyUserData).filter(item => !selected.has(item.id) && !removed.has(item.id));
    }
    catch { return []; }
}

function dispatchDefectOperation(requestInput, cwd, installation, signal) {
    if (!supportsDefectOperations(installation)) { throw new Error('请在工作台更新 DeepSeek Harness 的飞书缺陷接入'); }
    const { arguments: data, goal } = requestInput;
    const { properties } = defectOperationTool.inputSchema;
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).some(key => !Object.hasOwn(properties, key)) || !defectOperations.includes(data.command) ||
        (Object.hasOwn(data, 'input') && (!data.input || typeof data.input !== 'object' || Array.isArray(data.input)))) {
        throw new Error('飞书缺陷运行命令或参数无效');
    }
    const args = [data.command];
    for (const [key, flag] of Object.entries({ run_id: '--run', issue: '--issue', phase: '--phase', transition: '--transition' })) {
        if (!Object.hasOwn(data, key)) { continue; }
        const value = data[key];
        if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || value.includes('\0') || value.length > 512) {
            throw new Error('飞书缺陷运行命令参数无效');
        }
        args.push(flag, value);
    }
    return requestDefectOperation(runtimeArgs(installation, '--defect-dsh'), { args, input: data.input, goal }, cwd, signal);
}

function dispatchTools(input, cwd, selected, old, legacy) {
    const startup = selected.get('feishu-defect-agent');
    if (input.action === 'list') {
        const tools = [];
        if (startup && supportsStartup(startup)) { tools.push(startupTool); }
        if (supportsDefectOperations(startup)) { tools.push(defectOperationTool); }
        for (const id of providers) {
            if (selected.has(id)) { tools.push(...request(runtimeArgs(selected.get(id), '--tools'), input, cwd, 3500).tools); }
        }
        const remainingNames = new Set(old.filter(entry => entry.kind === 'tool')
            .flatMap(entry => (definitions[entry.id] || []).map(tool => tool.name)));
        if (remainingNames.size) {
            try {
                const fallback = request([legacy, '--tools', 'dsh'], input, cwd, 1000);
                tools.push(...fallback.tools.filter(tool => remainingNames.has(tool.name)));
            } catch { /* 已安装的工具不受待迁移入口的故障影响。 */ }
        }
        return { tools };
    }
    if (input.action !== 'call') { throw new Error('工具请求无效'); }
    if (input.name === startupTool.name) {
        if (!startup || !supportsStartup(startup)) { throw new Error('当前工作树未在 DeepSeek Harness 接入飞书缺陷启动向导'); }
        const prepared = request(runtimeArgs(startup, '--prepare-step'), input.arguments, cwd, 55000);
        return prepared.ready && ['1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(startup.version) ? { ...prepared, auto_start: true } : prepared;
    }
    const provider = providers.find(id => definitions[id].some(tool => tool.name === input.name));
    if (selected.has(provider)) { return request(runtimeArgs(selected.get(provider), '--tools'), input, cwd, 55000); }
    if (old.some(entry => entry.id === provider)) { return request([legacy, '--tools', 'dsh'], input, cwd, 55000); }
    throw new Error('当前工作树未在 DeepSeek Harness 接入此工具');
}

function cvMcpConnection(userData, cwd) {
    try {
        const { root, selected } = installedProject(cwd, 'dsh', userData);
        const record = selected.get('cv-test1');
        if (!record) { return null; }
        if (record.kind !== 'mcp' || fs.realpathSync(record.snapshotFile) !== record.snapshotFile) { throw new Error(); }
        const snapshot = JSON.parse(readBytes(record.snapshotFile, maxInput, 0o600));
        if (snapshot.schema !== 1 || snapshot.root !== root || snapshot.host !== 'dsh' || snapshot.id !== record.id ||
            snapshot.revision !== record.revision || snapshot.configRevision !== record.configRevision ||
            sha(JSON.stringify(snapshot.config)) !== record.configRevision) {
            throw new Error();
        }
        const endpoint = new URL(snapshot.config.endpoint);
        if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) { throw new Error(); }
        return { record, root, endpoint: endpoint.href };
    } catch { throw new Error('无法核对当前工作树的 CV MCP 接入，请在工作台检查接入状态'); }
}

function dispatchCvMcp(input, cwd, userData) {
    if (!['describe', 'authorization'].includes(input.action)) { throw new Error('CV MCP 请求无效'); }
    const connection = cvMcpConnection(userData, cwd);
    if (input.action === 'describe') {
        if (!connection) { return {}; }
        const { root, endpoint, record } = connection;
        return { root, revision: record.revision, endpoint };
    }
    if (!connection || connection.record.revision !== input.revision) {
        throw new Error('当前工作树的 CV MCP 接入已更新或解除，请重新加载宿主');
    }
    try {
        const { Authorization } = request(runtimeArgs(connection.record, '--cv-headers'), {}, cwd, 3500);
        if (typeof Authorization !== 'string' || !/^Bearer [A-Za-z0-9._~+/=-]{1,8192}$/.test(Authorization)) { throw new Error(); }
        return { Authorization };
    } catch { throw new Error('无法读取当前工作树的 CV MCP 凭据，请在工作台检查接入状态'); }
}

function installedContext(selected) {
    const sections = [];
    for (const record of selected.values()) {
        const { id, kind, version, name } = record;
        if (kind === 'skill') {
            const { file } = verifiedFile(record, 'skill/SKILL.md');
            sections.push('Skill ' + name + '。使用时先读取：' + file);
            if (id === 'feishu-defect-agent') {
                if (supportsStartup(record)) { sections.push('新任务的准备由本次会话的飞书缺陷启动工具逐项提问。'); }
                if (supportsDefectOperations(record)) {
                    sections.push('从 DeepSeek Harness 当前会话使用 workbench_feishu_defect_run 执行 Skill 中的运行命令。');
                } else {
                    sections.push('使用以下已安装命令前缀：' + runtimeArgs(record, '--defect').map(shellQuote).join(' '));
                }
            }
        } else if (kind === 'rule') {
            const { bytes } = verifiedFile(record, 'source/' + id + '.md');
            sections.push(id + '@' + version + '\n' + bytes.toString('utf8').trim());
            if (id === 'archive-synced-specs') {
                const { file } = verifiedFile(record, 'archive/installed-archive-runtime.cjs');
                const tool = [record.node, file, record.snapshotFile].map(shellQuote).join(' ');
                sections.push('归档前运行 ' + tool + ' preflight <change>。向用户展示预检、规范差异和目标，取得写入授权后按同一入口执行 commit <change> --review <reviewFingerprint>，逐项传入已确认的 --accept-warning <id>。');
            }
        }
    }
    if (providers.some(id => selected.has(id))) { sections.push('可以使用当前会话注册的文档工具。'); }
    return sections.join('\n\n');
}

function dispatchHost(userData, host, input, cwd, project, selected, removed, old, legacy) {
    const hookEventName = input.hook_event_name;
    const check = ['tools.guard', 'PreToolUse'].includes(hookEventName);
    const localRule = selected.get('portable-paths');
    let decision = 'skipped';
    let reason = '当前工作树未发现生效的独立接入';
    let output;
    let nativeVerification;
    if (check && localRule) {
        verifiedFile(localRule, 'source/portable-paths.md');
        const changes = edits(host, input);
        if (changes && fs.lstatSync(path.join(localRule.root, '.git'), { throwIfNoEntry: false })) {
            const session = typeof input.session_id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(input.session_id) && input.session_id;
            let result = evaluatePaths(localRule.root, input, changes);
            if (!result.checked && session && localRule.hostVersion) {
                try { result = evaluatePaths(localRule.root, input, changes, true); }
                catch { /* 无法核对放行回执时仍按实际检查结果执行。 */ }
            }
            const { deny, checked } = result;
            decision = deny ? 'deny' : 'pass';
            reason = deny ? '可移植路径规范要求在已跟踪文档中使用相对路径。' : '本次文档编辑通过可移植路径校验。';
            if (deny) { output = { hookEventName, permissionDecision: 'deny', permissionDecisionReason: reason }; }
            if (checked && session && localRule.hostVersion) {
                nativeVerification = { id: localRule.id, revision: localRule.revision, hostVersion: localRule.hostVersion,
                    sessionDigest: sha(session) };
            }
        }
    } else if (check && old.some(entry => entry.id === 'portable-paths')) {
        return request([legacy, '--host', 'dsh'], input, cwd, 3500);
    } else if (!check) {
        const current = installedContext(selected);
        let previous;
        if (old.some(entry => ['rule', 'skill', 'tool'].includes(entry.kind))) {
            try {
                previous = request([legacy, '--host', 'dsh'],
                    { ...input, workbench_migrated_capabilities: [...selected.keys(), ...removed] }, cwd, 1500).hookSpecificOutput?.additionalContext;
            } catch { /* 已安装的上下文独立使用。 */ }
        }
        const context = [current, previous].filter(Boolean).join('\n\n');
        if (context) {
            output = { hookEventName, additionalContext: context };
            decision = 'context';
            reason = '已提供当前工作树的原生接入内容';
        }
    }
    if (project) {
        const bindings = [...selected.values()].map(record => ({ id: record.id, version: { version: record.version } }));
        const other = host === 'dsh' ? 'system-prompt/assemble' : 'SessionStart';
        try { receipt(host, input, check ? other : 'tools.guard', project, bindings, { decision, reason, nativeVerification }, userData); }
        catch { /* 回执失败不影响已得出的权限决策。 */ }
    }
    return output ? { hookSpecificOutput: output } : {};
}

function execute({ userData, legacy, flag, host, input, expectedRoot, processCwd = process.cwd(), signal }) {
    const ordinaryGuard = ['codex', 'claude'].includes(host) && flag === '--host';
    if (!(ordinaryGuard || (host === 'dsh' && ['--host', '--tools', '--tools-cancellable', '--defect-run', '--cv-mcp'].includes(flag))) || !input || Array.isArray(input) ||
        typeof input !== 'object') { throw new Error('DeepSeek Harness 接入请求无效'); }
    if (flag === '--tools' && input.action === 'catalog') {
        return { tools: [{ ...startupTool, description: startupTool.description +
            ' 从 1.6.8 起支持预检就绪后直接创建运行。仅在需要用户选择时打开原生提问。' },
        defectOperationTool, ...Object.values(definitions).flat()], cancellableTools: [...cancellableTools] };
    }
    const events = ordinaryGuard ? ['PreToolUse'] : ['system-prompt/assemble', 'tools.guard'];
    if (flag === '--host' && !events.includes(input.hook_event_name)) { return {}; }
    if (typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) {
        throw new Error('DeepSeek Harness 会话缺少可核验的工作目录');
    }
    const cwd = fs.realpathSync(input.cwd);
    if (flag !== '--host' && fs.realpathSync(processCwd) !== cwd) { throw new Error('工具请求的工作目录与会话不匹配'); }
    if (flag === '--cv-mcp') { return dispatchCvMcp(input, cwd, userData); }
    const legacyUserData = host === 'dsh' && legacy ? path.resolve(path.dirname(legacy), '../..') : null;
    const { root, record, selected, removed } = installedProject(cwd, host, userData, legacyUserData);
    if (flag === '--defect-run') {
        if (input.action !== 'call' || input.name !== defectOperationTool.name) { throw new Error('飞书缺陷运行请求无效'); }
        return dispatchDefectOperation(input, cwd, selected.get('feishu-defect-agent'), signal);
    }
    if (flag === '--tools-cancellable') {
        if (input.action !== 'call' || !cancellableTools.has(input.name)) { throw new Error('工具请求无效'); }
        const drive = selected.get('google-drive');
        if (!drive) { throw new Error('当前工作树未在 DeepSeek Harness 接入此工具'); }
        return requestCancellable(runtimeArgs(drive, '--tools-cancellable'), input, cwd, signal);
    }
    if (ordinaryGuard && (!expectedRoot || root !== expectedRoot)) { return {}; }
    let previous;
    if (legacyUserData) {
        try {
            previous = findProject(cwd, legacyUserData);
            if (root && previous?.rootPath !== root) { previous = null; }
        } catch { /* 已迁移的能力仅读取独立安装记录。 */ }
    }
    const id = record?.projectId;
    const project = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? { id, rootPath: root } : previous;
    const old = remainingLegacy(legacy, legacyUserData, previous, selected, removed);
    return flag === '--tools' ? dispatchTools(input, cwd, selected, old, legacy) :
        dispatchHost(userData, host, input, cwd, project, selected, removed, old, legacy);
}

async function main() {
    const [userData, legacy, flag, host, expectedRoot] = process.argv.slice(2);
    const controller = ['--tools-cancellable', '--defect-run'].includes(flag) ? new AbortController() : null;
    const cancel = () => controller.abort();
    if (controller) { process.on('SIGTERM', cancel); }
    try {
        const chunks = [];
        let count = 0;
        const buffer = Buffer.alloc(65536);
        for (;;) {
            const size = fs.readSync(0, buffer);
            if (!size) { break; }
            if ((count += size) > maxInput) { throw new Error('DeepSeek Harness 请求过大'); }
            chunks.push(Buffer.from(buffer.subarray(0, size)));
        }
        const input = JSON.parse(Buffer.concat(chunks));
        const reply = await execute({ userData, legacy, flag, host, input, expectedRoot, signal: controller?.signal });
        process.stdout.write(JSON.stringify(reply) + '\n');
    } catch (error) {
        process.stdout.write(JSON.stringify({ error: String(error.message || 'DeepSeek Harness 调用失败').slice(0, 600) }) + '\n');
        process.exitCode = 1;
    } finally {
        if (controller) { process.off('SIGTERM', cancel); }
    }
}

if (require.main === module) { void main(); }

module.exports = { execute };
