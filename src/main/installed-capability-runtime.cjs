'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { InstalledCredentialVault } = require('./installed-credential-vault.cjs');
const { DocumentConnections, GOOGLE_DRIVE_SCOPE } = require('./document-connections');
const { feishuTools, basicReadTool, configuredReadTool, supportsFullFeishuTools, supportsFeishuWikiTools,
    callFeishuTool } = require('./feishu-document-tools');
const { wikiTools, WIKI_CREATE, canBrowseWikiNodes, canCreateWikiNode, callFeishuWikiTool } = require('./feishu-wiki-tools');
const { googleDriveTools, callGoogleDriveTool, supportsGoogleDriveContent } = require('./google-drive-tools');
const { driveContentTools, callGoogleDriveContentTool } = require('./google-drive-content-tools');
const { googleDocsTools, callGoogleDocsTool } = require('./google-docs-tools');
const { feishuRequest } = require('./defect-notification-request');
const { DefectNotifications } = require('./defect-notifications');
const { startupTool, startupToolFor, supportsStartup, guideStartup, startClaudeRun, questionForm, formAnswer } = require('./installed-defect-startup.cjs');

const exec = promisify(execFile);
const maxInput = 1024 * 1024;
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const providers = {
    feishu: { tools: feishuTools, call: callFeishuTool },
    'google-drive': { tools: googleDriveTools, call: callGoogleDriveTool }
};
const driveContentNames = new Set([...driveContentTools, ...googleDocsTools].map(tool => tool.name));

async function readPrivate(file, limit = maxInput) {
    if (!path.isAbsolute(file) || await fs.realpath(file) !== file) { throw new Error('独立安装路径已变化'); }
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid() || info.size > limit) {
            throw new Error('独立安装文件无法安全读取');
        }
        const data = await handle.readFile();
        if (data.length !== info.size) { throw new Error('独立安装文件已变化'); }
        try { return JSON.parse(data); }
        catch { throw new Error('独立安装文件无法解析'); }
    } finally { await handle.close(); }
}

async function installedSnapshot(file) {
    if (path.dirname(file) !== __dirname && require.main === module) { throw new Error('独立安装参数无效'); }
    const target = await readPrivate(file);
    if (target.schema !== 1 || !['codex', 'claude', 'dsh'].includes(target.host) ||
        typeof target.id !== 'string' || !target.config || !path.isAbsolute(target.root)) {
        throw new Error('独立安装参数无效');
    }
    const active = await readPrivate(target.activeFile);
    if (active.root !== target.root || active.host !== target.host || active.id !== target.id ||
        active.snapshotFile !== file) { throw new Error('此能力接入已更新或解除，请重新打开宿主'); }
    return target;
}

function runtimeDataPath(config) {
    return config.installDataPath || config.userDataPath;
}

function runtimeVault(config) {
    return new InstalledCredentialVault(runtimeDataPath(config), { standalone: Boolean(config.installDataPath) });
}

async function checkWorktree(target, cwd = process.cwd()) {
    const actual = await fs.realpath(cwd);
    const relative = path.relative(target.root, actual);
    if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
        throw new Error('当前宿主会话不属于安装此能力的工作树');
    }
    if (actual === target.root && target.id !== 'feishu-defect-agent') { return; }
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
    const result = await exec('/usr/bin/git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'],
        { cwd: actual, env, timeout: 2000, maxBuffer: 8192 }).catch(() => null);
    if (!result || await fs.realpath(result.stdout.replace(/\r?\n$/, '')) !== target.root) {
        throw new Error('当前目录无法核验为此能力的 Git 工作树');
    }
}

function documentDefinitions(target) {
    if (target.id === 'feishu') {
        if (!supportsFullFeishuTools(target.version)) { return [basicReadTool]; }
        const supportsWiki = supportsFeishuWikiTools(target.version);
        const { documentId, wikiRoot, scopes } = target.config;
        const definitions = [...feishuTools];
        if ((target.version === '3.1.0' || supportsWiki) && documentId) { definitions.push(configuredReadTool); }
        if (supportsWiki && wikiRoot && canBrowseWikiNodes(scopes)) {
            definitions.push(...wikiTools.filter(tool => tool.name !== WIKI_CREATE || canCreateWikiNode(scopes)));
        }
        return definitions;
    }
    if (target.id === 'google-drive' && supportsGoogleDriveContent(target.version) && target.config.scopes?.includes(GOOGLE_DRIVE_SCOPE)) {
        return [...googleDriveTools, ...driveContentTools, ...googleDocsTools];
    }
    return providers[target.id]?.tools || [];
}

class InstalledDocumentConnections extends DocumentConnections {
    constructor(vault, reference, options) {
        super(options);
        this.vault = vault;
        this.reference = reference;
        this.assertActive = options.assertActive;
        this.requiredScope = options.requiredScope;
    }
    read() { return this.vault.read(this.reference); }
    write(_provider, record) { return this.vault.write(this.reference, record); }
    async request(...args) {
        await this.assertActive();
        return super.request(...args);
    }
    async requestBinary(...args) {
        await this.assertActive();
        return super.requestBinary(...args);
    }
    checkScope(record) {
        if (this.requiredScope && !record.grantedScopes?.includes(this.requiredScope)) {
            throw new Error('当前 Google Drive 授权缺少读写权限，请在工作台授权并更新接入');
        }
    }
    async withAccessToken(provider, operation) {
        return this.vault.lock(this.reference, async () => {
            await this.assertActive();
            const record = await this.read();
            if (record?.provider !== provider || !record.accessToken) {
                throw new Error('独立安装的文档授权不可用，请在工作台更新接入');
            }
            this.checkScope(record);
            return this.authorizedRequest(provider, record, value => {
                this.checkScope(value);
                return operation(value);
            });
        });
    }
}

async function tools(target, input, vault, options) {
    const definitions = documentDefinitions(target);
    if (input?.action === 'catalog' || input?.action === 'list') { return { tools: definitions }; }
    if (input?.action !== 'call' || !input.arguments || Array.isArray(input.arguments) ||
        typeof input.arguments !== 'object') { throw new Error('请提供工具名及 arguments 对象'); }
    const definition = definitions.find(tool => tool.name === input.name);
    if (!definition) {
        if (target.id === 'google-drive' && driveContentNames.has(input.name)) {
            throw new Error('当前安装不支持此工具。请在工作台核对 Google Drive 读写授权和当前宿主的接入版本。');
        }
        throw new Error('当前安装不支持此工具');
    }
    const { properties, required = [] } = definition.inputSchema;
    const invalid = Object.keys(input.arguments).some(key => !Object.hasOwn(properties, key));
    const missing = required.some(key => !Object.hasOwn(input.arguments, key));
    if (invalid || missing) {
        if (target.id === 'google-drive') {
            throw new Error('Google Drive 工具参数无效。' + definition.name + ' 的必填字段：' +
                (required.join('、') || '无') + '。可用字段：' + Object.keys(properties).join('、') + '。');
        }
        throw new Error('当前安装不支持此工具或参数');
    }
    if (definition === basicReadTool && typeof input.arguments.document === 'string' && /\/wiki\//.test(input.arguments.document)) {
        throw new Error('当前安装的飞书文档工具不支持知识库链接，请在工作台更新接入');
    }
    const driveContent = driveContentTools.includes(definition);
    const googleDocs = googleDocsTools.includes(definition);
    const connections = new InstalledDocumentConnections(vault, target.config.credential, {
        userDataPath: runtimeDataPath(target.config), fetch: options.fetch, now: options.now, assertActive: options.assertActive,
        requiredScope: driveContent || googleDocs ? GOOGLE_DRIVE_SCOPE : undefined
    });
    if (driveContent || googleDocs) {
        const limit = target.host === 'dsh' ? AbortSignal.timeout(48000) : undefined;
        const signal = options.signal && limit ? AbortSignal.any([options.signal, limit]) : options.signal || limit;
        const result = driveContent ? await callGoogleDriveContentTool(connections, input.name, input.arguments, signal, { root: target.root }) :
            await callGoogleDocsTool(connections, input.name, input.arguments, signal);
        return { result };
    }
    if (wikiTools.includes(definition)) {
        return { result: await callFeishuWikiTool(connections, input.name, input.arguments, options.signal, target.config.wikiRoot) };
    }
    return { result: await providers[target.id].call(connections, input.name, input.arguments, options.signal, target.config.documentId) };
}

async function notificationTransport(target, vault, options) {
    await options.assertActive();
    const app = await vault.read(target.config.credential);
    if (!app?.appSecret || app.appId !== target.config.appId) {
        throw new Error('飞书消息应用凭据不可用，请在工作台检查并更新接入');
    }
    const notifications = new DefectNotifications({ userDataPath: runtimeDataPath(target.config), fetch: options.fetch });
    return {
        appId: app.appId,
        async fetch(url, { method = 'GET', body, signal = AbortSignal.timeout(20_000) } = {}) {
            await options.assertActive();
            if (url instanceof URL) { url = url.href; }
            const request = feishuRequest({ url, method, body });
            const token = await notifications.appToken(app, signal);
            const headers = { Authorization: 'Bearer ' + token };
            if (request.body) { headers['Content-Type'] = 'application/json; charset=utf-8'; }
            return notifications.fetch(request.url, { method, body, headers, redirect: 'error',
                signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
        }
    };
}

async function defects(target, file, args, vault, options, runtimeInput) {
    if (target.id !== 'feishu-defect-agent') { throw new Error('当前安装没有飞书缺陷 Skill'); }
    if (args.some(arg => ['--binding', '--workbench-host', '--state-dir', '--profile', '--identity-map'].includes(arg))) {
        throw new Error('飞书缺陷的项目和账号由本次宿主安装指定');
    }
    const usesNativeGoal = ['1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version) || (target.host === 'codex' && target.version === '1.6.6');
    const activeSnapshotFile = file;
    const runFlag = args.indexOf('--run');
    const runId = runFlag === -1 ? null : args[runFlag + 1];
    if (runId && /^[a-zA-Z0-9_-]{8,100}$/.test(runId)) {
        const checkpointPath = path.join(target.config.stateDir, runId, 'run.json');
        const checkpoint = await readPrivate(checkpointPath, 32 * maxInput).catch(error => {
            if (error.code === 'ENOENT') { return null; }
            throw error;
        });
        const pinnedFile = checkpoint?.workbench_installation;
        if (pinnedFile && pinnedFile !== file) {
            const installationSlot = path.dirname(path.dirname(file));
            if (path.dirname(path.dirname(pinnedFile)) !== installationSlot || path.basename(pinnedFile) !== 'snapshot.json') {
                throw new Error('原任务的宿主安装记录无法核实');
            }
            const pinned = await readPrivate(pinnedFile);
            if (pinned.root !== target.root || pinned.host !== target.host || pinned.id !== target.id ||
                pinned.activeFile !== target.activeFile || pinned.config?.stateDir !== target.config.stateDir) {
                throw new Error('原任务属于其他工作树或宿主');
            }
            target = pinned;
            file = pinnedFile;
        }
    }
    const { binding, cli, cliDirs, stateDir, actor, mapping } = target.config;
    // 保留旧任务的接入配置，由当前接入版本核验宿主 Goal。
    const runtimeFile = usesNativeGoal ? activeSnapshotFile : file;
    const { main } = await import(pathToFileURL(path.join(path.dirname(runtimeFile), 'skill', 'scripts', 'defects.mjs')).href);
    return main(args.length ? [...args, '--workbench-host', target.host] : [], {
        meegleCommand: [cli], runtimeInput, signal: options.signal, readDshGoal: options.readDshGoal,
        installed: {
            actor, identityMappings: mapping, file, meeglePath: cliDirs?.join(path.delimiter),
            assertActive: options.assertActive,
            notifications: () => notificationTransport(target, vault, options),
            location: {
                binding, stateDir, bindingPath: file, bindingDir: target.root,
                workbench: { checkoutRoot: target.root, host: target.host }
            }
        }
    });
}

async function prepareStep(target, file, input, vault, options) {
    await options.assertActive();
    if (['1.5.0', '1.5.1'].includes(target.version) && (input?.resume === true || input?.new_preparation === true)) {
        if (input.resume === true) { throw new Error('当前接入需要原准备编号。请使用原编号继续，或更新飞书缺陷 Skill 后继续。'); }
        input = {};
    }
    return defects(target, file, ['prepare'], vault, options, input);
}

async function cvHeaders(target, vault) {
    if (target.id !== 'cv-test1') {
        throw new Error('当前安装没有适用的 CV MCP 服务登记');
    }
    const { CLAUDE_CODE_MCP_SERVER_NAME: name, CLAUDE_CODE_MCP_SERVER_URL: url } = process.env;
    if (target.host === 'claude' && ((name && name !== target.id) || (url && url !== target.config.endpoint))) {
        throw new Error('Claude Code 的 CV MCP 服务登记不匹配');
    }
    const record = await vault.read(target.config.credential);
    if (typeof record?.authorization !== 'string' || !/^Bearer [A-Za-z0-9._~+/=-]{1,8192}$/.test(record.authorization)) {
        throw new Error('此安装没有可用的 CV MCP 凭据，请在工作台更新接入');
    }
    return { Authorization: record.authorization };
}

async function readMessage(stream) {
    let length = 0;
    const chunks = [];
    for await (const part of stream) {
        length += part.length;
        if (length > maxInput) { throw new Error('工具请求超出大小限制'); }
        chunks.push(part);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('工具请求不是有效 JSON'); }
}

async function* mcpLines(stdin) {
    let parts = [];
    let length = 0;
    for await (const part of stdin) {
        const chunk = Buffer.from(part);
        let offset = 0;
        while (offset < chunk.length) {
            const newline = chunk.indexOf(10, offset);
            const end = newline === -1 ? chunk.length : newline;
            length += end - offset;
            if (length <= maxInput) { parts.push(chunk.subarray(offset, end)); }
            if (newline === -1) { break; }
            yield length > maxInput ? null : Buffer.concat(parts, length).toString('utf8');
            parts = [];
            length = 0;
            offset = newline + 1;
        }
    }
}

async function serveMcp(file, stdin, stdout, options) {
    const requestOptions = { ...options, assertActive: () => installedSnapshot(file) };
    const write = value => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
    const send = (id, result, error) => write({ id, ...(error ? { error } : { result }) });
    const reply = (id, result) => send(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
    const toolError = (id, error) => send(id, { content: [{ type: 'text', text: userMessage(error) }], isError: true });
    let ready = false;
    let protocol;
    let canAsk = false;
    let startup;
    let pendingQuestion;
    let questionCounter = 0;
    let disconnected = false;
    const pendingDrive = new Map();
    function ask(question, signal, codexNativeRecovery) {
        return new Promise(resolve => {
            const id = 'workbench-question-' + ++questionCounter;
            const interrupt = reason => {
                if (!disconnected) { write({ method: 'notifications/cancelled', params: { requestId: id, reason } }); }
                finish({ reason });
            };
            const time = setTimeout(() => interrupt('timeout'), options.questionTimeoutMs ?? 300_000);
            function finish(answer) {
                clearTimeout(time);
                signal.removeEventListener('abort', cancel);
                pendingQuestion = null;
                resolve(answer);
            }
            const cancel = () => interrupt('cancelled');
            pendingQuestion = { id, finish, question, codexNativeRecovery };
            signal.addEventListener('abort', cancel, { once: true });
            write({ id, method: 'elicitation/create', params: questionForm(question, protocol) });
        });
    }
    try {
        for await (const line of mcpLines(stdin)) {
            let request;
            if (line === null) {
                send(null, null, { code: -32600, message: '工具请求超出大小限制' });
                continue;
            }
            try { request = JSON.parse(line); }
            catch { send(null, null, { code: -32700, message: '请求不是有效 JSON' }); continue; }
            if (request?.jsonrpc === '2.0' && pendingQuestion && request.id === pendingQuestion.id && !request.method) {
                pendingQuestion.finish(formAnswer(pendingQuestion.question, request.result, pendingQuestion));
                continue;
            }
            if (request?.jsonrpc === '2.0' && request.method === 'notifications/cancelled') {
                const id = request.params?.requestId;
                if (startup && startup.id === id) { startup.controller.abort(); }
                if (pendingQuestion?.codexNativeRecovery && pendingQuestion.id === id) {
                    pendingQuestion.finish({ reason: 'elicitation_interrupted' });
                }
                pendingDrive.get(id)?.controller.abort();
                continue;
            }
            if (request?.jsonrpc === '2.0' && !request.method && typeof request.id === 'string' &&
                request.id.startsWith('workbench-question-')) { continue; }
            if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
                send(null, null, { code: -32600, message: '无效的 MCP 请求' });
                continue;
            }
            if (!Object.hasOwn(request, 'id')) { continue; }
            const { id, method, params } = request;
            if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
                send(null, null, { code: -32600, message: '无效的 MCP 请求 ID' });
                continue;
            }
            try {
                const target = await installedSnapshot(file);
                await checkWorktree(target, options.cwd);
                const guided = supportsStartup(target);
                const startupOptions = {
                    freshChoices: ['1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version),
                    claudeAutoStart: ['1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version) && target.host === 'claude',
                    conversationOnly: target.version === '1.6.2' && target.host === 'codex',
                    conversationFallback: target.version === '1.6.1' ||
                        (['1.6.2', '1.6.3', '1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version) && target.host === 'claude'),
                    codexNativeRecovery: ['1.6.3', '1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version) && target.host === 'codex',
                    codexHostAsk: ['1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version) && target.host === 'codex',
                    codexQuestionHandoff: ['1.6.11', '1.6.12', '1.6.13'].includes(target.version) && target.host === 'codex'
                };
                if (!guided && !providers[target.id]) { throw new Error('当前安装不提供此 MCP 入口'); }
                const vault = options.vault || runtimeVault(target.config);
                if (method === 'initialize') {
                    protocol = protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0];
                    const elicitation = params?.capabilities?.elicitation;
                    canAsk = !!elicitation && (Object.hasOwn(elicitation, 'form') || Object.keys(elicitation).length === 0);
                    send(id, { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: 'workbench-' + target.id, version: target.version } });
                    ready = true;
                } else if (method === 'ping') {
                    send(id, {});
                } else if (!ready) {
                    send(id, null, { code: -32000, message: '请先初始化 MCP 会话' });
                } else if (method === 'tools/list') {
                    send(id, { tools: guided ? [startupToolFor(startupOptions)] : documentDefinitions(target) });
                } else if (method === 'tools/call') {
                    if (guided) {
                        if (params?.name !== startupTool.name) { toolError(id, new Error('当前接入没有此工具')); continue; }
                        if (startup) { toolError(id, new Error('本会话已有一轮飞书缺陷准备正在等待回答')); continue; }
                        const controller = new AbortController();
                        startup = { id, controller };
                        const args = params.arguments ?? {};
                        const { signal } = controller;
                        const prepare = input => prepareStep(target, file, input, vault, requestOptions);
                        const askCurrent = question => canAsk ? ask(question, signal, startupOptions.codexNativeRecovery) : { reason: 'unavailable' };
                        const start = async input => {
                            await requestOptions.assertActive();
                            signal.throwIfAborted();
                            return defects(target, file, ['start'], vault, { ...requestOptions, signal }, input);
                        };
                        const pending = startupOptions.claudeAutoStart
                            ? startClaudeRun(args, prepare, askCurrent, start, signal, startupOptions)
                            : guideStartup(args, prepare, askCurrent, signal, startupOptions);
                        pending.then(result => {
                            if (!disconnected) { reply(id, result); }
                        }, error => {
                            if (!disconnected) { toolError(id, error); }
                        }).finally(() => { startup = null; });
                        continue;
                    }
                    const input = { action: 'call', name: params?.name, arguments: params?.arguments ?? {} };
                    if (target.id === 'google-drive' && supportsGoogleDriveContent(target.version)) {
                        if (pendingDrive.has(id)) { continue; }
                        const controller = new AbortController();
                        const pending = tools(target, input, vault, { ...requestOptions, signal: controller.signal }).then(result => {
                            if (!disconnected && !controller.signal.aborted) { reply(id, result.result); }
                        }, error => {
                            if (!disconnected && !controller.signal.aborted) { toolError(id, error); }
                        }).finally(() => pendingDrive.delete(id));
                        pendingDrive.set(id, { controller, pending });
                        continue;
                    }
                    try {
                        const result = await tools(target, input, vault, requestOptions);
                        reply(id, result.result);
                    } catch (error) {
                        toolError(id, error);
                    }
                } else {
                    send(id, null, { code: -32601, message: '不支持此 MCP 方法' });
                }
            } catch (error) { send(id, null, { code: -32000, message: userMessage(error) }); }
        }
    } finally {
        disconnected = true;
        startup?.controller.abort();
        for (const { controller } of pendingDrive.values()) { controller.abort(); }
        await Promise.allSettled([...pendingDrive.values()].map(({ pending }) => pending));
    }
}

function userMessage(error) {
    if (error?.code === 'ENOENT' || error?.code === 'EACCES') { return '独立能力安装不可用，请在工作台刷新并检查接入'; }
    return String(error?.message || '独立能力调用失败').slice(0, 600);
}

function cliError(error) {
    const result = { code: error.code, message: userMessage(error) };
    const details = error.details;
    if (/^(CODEX|CLAUDE|DSH)_GOAL_/.test(error.code) && typeof details?.run_id === 'string' &&
        typeof details.goal_objective === 'string' && details.goal_objective.length <= 1000) {
        result.details = { run_id: details.run_id, goal_objective: details.goal_objective, next: 'host-link' };
    }
    return { error: result };
}

async function execute(file, mode, args, options = {}) {
    const target = await installedSnapshot(file);
    await checkWorktree(target, options.cwd);
    const vault = options.vault || runtimeVault(target.config);
    const requestOptions = { ...options, assertActive: () => installedSnapshot(file) };
    let runtimeInput;
    if (mode === '--defect-dsh' && target.id === 'feishu-defect-agent' && target.host === 'dsh' && ['1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version)) {
        const request = options.input ?? await readMessage(process.stdin);
        if (!Array.isArray(request?.args) || !request.args.length || request.args.length > 9 ||
            request.args.some(arg => typeof arg !== 'string' || arg.length > 512 || arg === '--input') ||
            (request.input !== undefined && (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)))) {
            throw new Error('DeepSeek Harness 飞书缺陷请求参数无效');
        }
        const { goal } = request;
        requestOptions.readDshGoal = () => {
            if (goal === null) { return null; }
            if (![goal?.threadId, goal?.nativeId].every(value => typeof value === 'string' && /^[\w-]{8,128}$/.test(value)) ||
                typeof goal.objective !== 'string' || goal.objective.length > 1000 ||
                !['active', 'inactive', 'paused'].includes(goal.status)) {
                throw new Error('无法读取当前 DeepSeek Harness 会话的 Goal');
            }
            return goal;
        };
        args = request.args;
        runtimeInput = request.input;
        mode = '--defect';
    }
    if (mode === '--defect') {
        if (supportsStartup(target) && args[0] === 'prepare') { throw new Error('请通过当前宿主的飞书缺陷准备工具逐项收集本轮信息'); }
        const result = await defects(target, file, args, vault, requestOptions, runtimeInput);
        if (supportsStartup(target) && args[0] === 'start' && result?.status === 'awaiting_input') {
            return { ...result, next_question: undefined, feedback: undefined };
        }
        return result;
    }
    if (mode === '--prepare-step' && supportsStartup(target) && target.host === 'dsh') {
        return prepareStep(target, file, options.input ?? await readMessage(process.stdin), vault, requestOptions);
    }
    if (mode === '--tools' && providers[target.id]) {
        return tools(target, options.input ?? await readMessage(process.stdin), vault, requestOptions);
    }
    if (mode === '--tools-cancellable' && target.id === 'google-drive' && target.host === 'dsh') {
        const input = options.input ?? await readMessage(process.stdin);
        if (input?.action === 'call' && driveContentNames.has(input.name)) {
            return tools(target, input, vault, requestOptions);
        }
    }
    if (mode === '--cv-headers') { return cvHeaders(target, vault); }
    throw new Error('不支持此独立能力入口');
}

if (require.main === module) {
    const [file, mode, ...args] = process.argv.slice(2);
    const controller = mode === '--tools-cancellable' ? new AbortController() : null;
    const cancel = () => controller.abort();
    if (controller) { process.on('SIGTERM', cancel); }
    const run = mode === '--mcp' ? serveMcp(file, process.stdin, process.stdout, {}) :
        execute(file, mode, args, { signal: controller?.signal }).then(result => process.stdout.write(JSON.stringify(result) + '\n'));
    run.catch(error => {
        if (mode === '--mcp' || mode === '--cv-headers') { process.stderr.write(userMessage(error) + '\n'); }
        else { process.stdout.write(JSON.stringify(cliError(error)) + '\n'); }
        process.exitCode = 1;
    }).finally(() => { if (controller) { process.off('SIGTERM', cancel); } });
}

module.exports = { execute, installedSnapshot, serveMcp };
