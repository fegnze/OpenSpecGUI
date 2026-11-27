import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export const name = 'openspec-workbench';
export const inject = ['tools', 'systemPrompt'];

const edits = new Set(['write', 'edit', 'apply_patch']);
const maxBytes = 8 * 1024 * 1024;
const defectStartup = 'workbench_feishu_defect_prepare';
const defectOperation = 'workbench_feishu_defect_run';
const cvServerName = 'cv-test1';
const cvCredential = 'WORKBENCH_CV_TOKEN';

/** 工作树绑定只适用于可证明与本机目录同路径的执行环境。 */
function localDirectory(agent) {
    if (!agent?.session) { return; }
    // Cordis 按 Agent 的执行环境选择服务，显式查询可访问该环境的活动 provider。
    const cwd = agent.ctx.get('workingDirectory')?.get(agent.session);
    if (typeof cwd === 'string' && isAbsolute(cwd) && agent.ctx.get('fs')?.processPathFromHostPath(cwd) === cwd) {
        return cwd;
    }
}

function currentGoal(agent) {
    const threadId = agent.session.id;
    if (typeof threadId !== 'string' || !threadId || agent.session.header?.origin === 'subagent') { return; }
    try {
        const goals = agent.ctx.get('goals');
        if (typeof goals?.get !== 'function') { return; }
        const goal = goals.get(agent);
        if (!goal) { return null; }
        if (typeof goal.id !== 'string' || !goal.id || typeof goal.objective !== 'string' || !goal.objective ||
            !['active', 'paused', 'blocked', 'complete'].includes(goal.phase) ||
            !['armed', 'disarmed'].includes(goal.activation)) { return; }
        return { threadId, nativeId: goal.id, objective: goal.objective,
            status: goal.phase === 'active' && goal.activation === 'armed' ? 'active' : 'inactive' };
    } catch { /* 宿主会报告当前 Goal 无法核验，保留运行编号。 */ }
}

/** 命令的错误输出只采用桥接程序返回的用户提示，避免将运行环境写进会话。 */
async function callBridge(runnerPath, request, signal, mode = '--tools') {
    const payload = JSON.stringify(request);
    if (Buffer.byteLength(payload) > maxBytes) { throw new Error('工具参数已超过大小限制。'); }
    signal?.throwIfAborted();
    const cancellable = mode === '--tools-cancellable' || mode === '--defect-run';
    const pending = execute(runnerPath, [mode, 'dsh'], {
        cwd: request.cwd, encoding: 'utf8', signal,
        timeout: mode === '--cv-mcp' ? 4000 : mode === '--defect-run' ? 600000 : 60000,
        maxBuffer: maxBytes, killSignal: cancellable ? 'SIGTERM' : 'SIGKILL'
    });
    pending.child.stdin.on('error', () => {});
    pending.child.stdin.end(payload);
    let stdout;
    try { ({ stdout } = await pending); }
    catch (error) {
        if (cancellable && (signal?.aborted || error.killed)) {
            if (mode === '--defect-run') { throw new Error('飞书缺陷操作已中断，请用原运行编号核对任务状态后继续。'); }
            throw new Error('Google Drive 操作已中断，重试前请核对目标状态。');
        }
        signal?.throwIfAborted();
        let result;
        try { result = JSON.parse(error.stdout); } catch { /* 子进程未返回结构化错误。 */ }
        throw new Error(typeof result?.error === 'string' ? result.error : '本机接入的工具未完成调用。');
    }
    return JSON.parse(stdout);
}

async function loadMcpClient(config) {
    const resources = process.resourcesPath || join(dirname(dirname(process.execPath)), 'Resources');
    let client = config.mcpClientPath;
    if (!client && isAbsolute(process.argv[1] || '') && process.argv[1].endsWith('/dsh-desktop-host/lib/index.js')) {
        client = createRequire(process.argv[1]).resolve('@deepseek-ai/dsh-mcp-client');
    }
    client ??= join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js');
    if (!isAbsolute(client)) { throw new Error('DeepSeek Harness 的 MCP 客户端路径无效。'); }
    const native = await import(pathToFileURL(client).href);
    return { ...native, inject: [...native.inject, 'credentials'] };
}

/** Resolve the guarded tool dispatcher from the running host's own packages. */
async function loadGoalPipeline() {
    const entry = process.argv[1];
    const resources = process.resourcesPath || join(dirname(dirname(process.execPath)), 'Resources');
    const host = isAbsolute(entry || '') && entry.endsWith('/dsh-desktop-host/lib/index.js')
        ? entry : join(resources, 'app.asar', 'dsh', 'package.json');
    const source = createRequire(host).resolve('@deepseek-ai/dsh-tools/pipeline');
    return (await import(pathToFileURL(source).href)).ToolExecutionPipeline;
}

/** Dispatch the admitted native tool under the current turn's authority and policies. */
async function createNativeGoal(ctx, execution, objective, sameWorktree) {
    const { agent, signal, token, rootCallId, callId, toolSet } = execution;
    const name = 'create_goal';
    if (!token || !toolSet || !ctx.tools.executable?.(name, agent, toolSet)) { return false; }
    const ToolExecutionPipeline = await loadGoalPipeline();
    const pipeline = new ToolExecutionPipeline(ctx, {
        get(name, scope, admitted) {
            const native = ctx.tools.executable(name, scope, admitted);
            if (!native) { return; }
            return { ...native, execute(args, execution) {
                if (!sameWorktree()) { throw new Error('工作目录已改变，请在原工作树继续启动。'); }
                return native.execute(args, execution);
            } };
        }
    });
    const prepared = await pipeline.prepare({
        name, agent, arguments: { objective }, signal, toolSet, rootCallId,
        parent: token, callId: callId + ':workbench-goal'
    });
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    const result = await pipeline.complete(prepared.exec, outcome);
    for (const message of result.additionalContexts || []) { execution.deferContext(message); }
    return !result.isError;
}

/** MCP only sees the installed CV credential and only for the session's original worktree. */
function registerCvMcp(ctx, config) {
    const sessions = new Map();
    let clientModule;
    const request = (action, cwd, signal, revision) => callBridge(config.runnerPath, { action, cwd, revision }, signal, '--cv-mcp');
    const warn = () => ctx.logger.warn('CV 测试一服 MCP 未连接，请在 Agent Workbench 检查当前项目接入。');
    async function stop(entry) {
        const instance = entry.instance;
        entry.instance = null;
        if (instance) { await instance.fiber.dispose(); }
    }
    function close(entry) {
        entry.closed = true;
        entry.pending?.abort();
        return stop(entry);
    }
    function refresh(entry, signal) {
        entry.pending?.abort();
        const controller = new AbortController();
        entry.pending = controller;
        const control = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        const cwd = localDirectory(entry.agent);
        entry.queue = entry.queue.then(async () => {
            if (entry.closed || control.aborted) { return; }
            await stop(entry);
            if (!cwd || control.aborted) { return; }
            const installation = await request('describe', cwd, control);
            if (installation.root !== entry.root || !installation.revision || !installation.endpoint) { return; }
            const plugin = await (clientModule ??= loadMcpClient(config));
            if (control.aborted || localDirectory(entry.agent) !== cwd) { return; }
            let clientFiber;
            const fiber = entry.agent.ctx.isolate('credentials').plugin(scoped => {
                scoped.provide('credentials', {
                    async resolve(ref) {
                        if (ref !== cvCredential || control.aborted || localDirectory(entry.agent) !== cwd) { return; }
                        const { Authorization } = await request('authorization', cwd, control, installation.revision);
                        const value = /^Bearer ([A-Za-z0-9._~+/=-]{1,8192})$/.exec(Authorization)?.[1];
                        if (value && !control.aborted && localDirectory(entry.agent) === cwd) {
                            return { value, source: 'agent-workbench' };
                        }
                    }
                });
                clientFiber = scoped.plugin(plugin, {
                    serverName: cvServerName, transport: 'streamable-http', url: installation.endpoint,
                    headers: { Authorization: 'Bearer ${credential:' + cvCredential + '}' },
                    expandTemplates: true, startupTimeoutMs: 4500, failOnStartupError: true
                });
            });
            entry.instance = { cwd, revision: installation.revision, fiber, control };
            await fiber.await();
            await clientFiber?.await();
        }).catch(() => {
            if (!control.aborted) { warn(); }
        });
        return entry.queue;
    }
    ctx.on('agent/created', async ({ agent, signal }) => {
        try {
            const initial = agent.session?.header?.cwd;
            if (typeof initial !== 'string' || !isAbsolute(initial) || !localDirectory(agent) ||
                agent.ctx.get('fs')?.processPathFromHostPath(initial) !== initial) { return; }
            const { root } = await request('describe', initial, signal);
            if (!root || signal?.aborted) { return; }
            const entry = { agent, root, queue: Promise.resolve(), instance: null };
            sessions.set(agent.session, entry);
            await refresh(entry, signal);
        } catch { if (!signal?.aborted) { warn(); } }
    });
    ctx.on('session/event', (session, event) => {
        if (event.type !== 'working-directory/change') { return; }
        const entry = sessions.get(session);
        if (entry) { void refresh(entry); }
    });
    ctx.on('agent/disposed', ({ agent }) => {
        const entry = sessions.get(agent.session);
        if (!entry || entry.agent !== agent) { return; }
        sessions.delete(agent.session);
        void close(entry).catch(warn);
    });
    ctx.effect(() => async () => {
        const closing = [...sessions.values()].map(close);
        sessions.clear();
        await Promise.allSettled(closing);
    }, 'Agent Workbench CV MCP');
    return exec => {
        if (!exec.name.startsWith('mcp__' + cvServerName + '__')) { return; }
        const entry = sessions.get(exec.agent.session);
        if (!entry?.instance) { return; }
        const { cwd, revision, control } = entry.instance;
        try {
            if (entry.agent !== exec.agent || control.aborted || cwd !== localDirectory(exec.agent)) {
                return '此会话的工作目录已改变，请从已接入的项目开启新会话。';
            }
            const data = JSON.parse(execFileSync(config.runnerPath, ['--cv-mcp', 'dsh'], {
                cwd, input: JSON.stringify({ action: 'describe', cwd }), encoding: 'utf8', timeout: 1500,
                maxBuffer: maxBytes, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe']
            }));
            if (data.root === entry.root && data.revision === revision) { return; }
        } catch { /* 状态无法核对时不继续使用会话持有的授权。 */ }
        void refresh(entry);
        return 'CV 测试一服 MCP 接入已变更，请重新开启当前项目的会话。';
    };
}

function registerWorkbenchTools(ctx, runnerPath, options) {
    const catalog = JSON.parse(execFileSync(runnerPath, ['--tools', 'dsh'], {
        ...options, input: JSON.stringify({ action: 'catalog' }), stdio: ['pipe', 'pipe', 'pipe']
    }));
    const cancellable = new Set(catalog.cancellableTools);
    // DSH 为每一步的所有 when 传入相同对象。下一步会重新读取实际绑定。
    const selections = new WeakMap();
    const pendingStartups = new WeakSet();
    const linkingRuns = new Set();
    const directory = agent => {
        try { return localDirectory(agent); }
        catch { return undefined; }
    };
    async function available(context, name, requiredParameter) {
        const cwd = directory(context.agent);
        if (!cwd || context.signal.aborted) { return false; }
        let selection = selections.get(context);
        if (!selection || selection.cwd !== cwd) {
            const definitions = callBridge(runnerPath, { action: 'list', cwd }, context.signal)
                .then(reply => new Map(reply.tools.map(tool => [tool.name, tool])))
                .catch(() => {
                    if (!context.signal.aborted) { ctx.logger.warn('工作台无法列出当前工作树的工具。'); }
                    return new Map();
                });
            selection = { cwd, definitions };
            selections.set(context, selection);
        }
        const selected = (await selection.definitions).get(name);
        return Boolean(selected && (!requiredParameter || selected.inputSchema.properties[requiredParameter])) && directory(context.agent) === cwd;
    }
    function register({ name, description, inputSchema }, bridgeName = name, requiredParameter) {
        let parameters = inputSchema;
        if (/^google_(?:docs|drive)_/.test(name)) {
            // DSH 的 PTC 仅识别 JSON Schema 子集。传入长度、范围或正则约束会使整个类型退化为 unknown。
            // 已安装的 Workbench 工具仍执行完整的参数校验。
            const properties = Object.fromEntries(Object.entries(inputSchema.properties).map(([key, schema]) => {
                const { pattern, minLength, maxLength, minimum, maximum, ...property } = schema;
                return [key, property];
            }));
            parameters = { ...inputSchema, properties };
        }
        ctx.tools.register({
            name, description, parameters,
            output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
            async execute(args, execution) {
                const { agent, signal } = execution;
                const cwd = directory(agent);
                if (!cwd) { throw new Error('此会话缺少可映射到本机的工作树。'); }
                if (requiredParameter && !Object.hasOwn(args, requiredParameter)) { throw new Error('缺少工具参数 ' + requiredParameter + '。'); }
                const isDefectOperation = bridgeName === defectOperation;
                const mode = isDefectOperation ? '--defect-run' : cancellable.has(bridgeName) ? '--tools-cancellable' : '--tools';
                const request = { action: 'call', name: bridgeName, cwd, arguments: args };
                if (isDefectOperation) { request.goal = currentGoal(agent); }
                const reply = await callBridge(runnerPath, request, signal, mode);
                return isDefectOperation ? reply : reply.result;
            }
        }, { when: context => available(context, bridgeName, requiredParameter) });
    }
    for (const tool of catalog.tools) {
        if (tool.name === defectStartup) {
            ctx.tools.register({
                name: tool.name, description: tool.description, parameters: tool.inputSchema,
                output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
                async execute(args, execution) {
                    const { agent, signal } = execution;
                    const cwd = directory(agent);
                    if (!cwd) { throw new Error('此会话缺少可映射到本机的工作树。'); }
                    const { session } = agent;
                    if (pendingStartups.has(session)) { throw new Error('本会话已有一轮飞书缺陷准备正在等待回答'); }
                    pendingStartups.add(session);
                    try {
                        const modulePath = join(dirname(runnerPath), 'installed-defect-startup.cjs');
                        const { guideStartup, formAnswer, questionLabels } = await import(pathToFileURL(modulePath).href);
                        const sameWorktree = () => directory(agent) === cwd;
                        const send = (name, args, mode, goal) => {
                            if (!sameWorktree()) { throw new Error('工作目录已改变，请在原工作树继续启动。'); }
                            return callBridge(runnerPath, { action: 'call', name, cwd, arguments: args, goal }, signal, mode);
                        };
                        const ask = question => askOne(ctx, execution, question, formAnswer, questionLabels);
                        const prepare = input => guideStartup(input, choices => send(tool.name, choices), ask, signal, { freshChoices: true });
                        const run = (args, goal) => send(defectOperation, args, '--defect-run', goal);
                        const prepared = await prepare(args);
                        // 恢复的原运行尚未关联 Goal 时，沿用下方新运行的 Goal 建立与关联流程。
                        const recovered = prepared.status === 'recovered' && prepared.next === 'host-link';
                        if (!recovered && (!prepared.auto_start || prepared.ready !== true)) { return prepared; }
                        const { preparation_id } = prepared;
                        const start = () => run({ command: 'start', input: { preparation_id, confirmed: true } });
                        let started = recovered ? { ...prepared, status: 'awaiting_target' } : await start();
                        if (!recovered && (started.ready === true || started.status === 'awaiting_input')) {
                            const checked = await prepare({ preparation_id });
                            if (!checked.auto_start || checked.ready !== true) { return checked; }
                            started = await start();
                            if (started.ready === true || started.status === 'awaiting_input') {
                                return { ready: false, status: 'paused', preparation_id, reason: 'preflight_changed',
                                    message: '就绪检查在启动时再次变化，请使用原准备编号继续。' };
                            }
                        }
                        if (started.status !== 'awaiting_target' || !started.run_id || !started.goal_objective) {
                            return recovered ? prepared : started;
                        }
                        const { run_id } = started;
                        if (linkingRuns.has(run_id)) { return { ...started, target_pending: 'native_goal_link_in_progress' }; }
                        linkingRuns.add(run_id);
                        try {
                            const status = await run({ command: 'status', run_id });
                            if (status.status !== 'awaiting_target') { return status; }
                            let goal = currentGoal(agent);
                            if (goal === null) {
                                let created;
                                try { created = await createNativeGoal(ctx, execution, started.goal_objective, sameWorktree); }
                                catch { /* Preserve the local checkpoint when the native tool cannot be dispatched. */ }
                                signal?.throwIfAborted();
                                if (!created) { return { ...started, target_pending: 'native_goal_required' }; }
                                goal = currentGoal(agent);
                            }
                            if (!goal || !sameWorktree()) { return started; }
                            const linked = await run({ command: 'host-link', run_id,
                                input: { host: 'dsh', native_goal: true } }, goal);
                            return linked.error ? { ...started, target_error: linked.error } : linked;
                        } finally {
                            linkingRuns.delete(run_id);
                        }
                    } finally {
                        pendingStartups.delete(session);
                    }
                }
            }, { when: context => available(context, tool.name) });
            continue;
        }
        const properties = tool.inputSchema.properties;
        if (tool.name !== 'workbench_feishu_read_document' || !properties.inspectComment) { register(tool); continue; }
        // DSH 在插件加载时固定同名工具的参数。单独注册核对操作，才能按每一步的绑定显隐。
        const { inspectComment, ...readProperties } = properties;
        register({ ...tool, description: '读取飞书新版文档纯文本，长文按 nextOffset 接着读取。知识库链接需要知识库节点读取权限。',
            inputSchema: { ...tool.inputSchema, properties: readProperties } });
        register({ name: 'workbench_feishu_inspect_comment', description: '只读核对已有飞书文末批注的块、评论 ID 和当前文末位置。',
            inputSchema: { type: 'object', additionalProperties: false, required: ['document', 'inspectComment'],
                properties: { document: properties.document, inspectComment } } }, tool.name, 'inspectComment');
    }
}

async function askOne(ctx, { agent, signal }, question, formAnswer, questionLabels) {
    const service = ctx.get?.('userQuestions');
    if (typeof service?.ask !== 'function') { return { reason: 'unavailable' }; }
    const { question_id: id, question: text } = question;
    const labels = questionLabels(question);
    let result;
    try {
        result = await service.ask({ agent, signal, questions: [{ id, question: text,
            ...(labels.length ? { options: labels.map(label => ({ label })) } : {}) }] });
    } catch (error) {
        if (signal?.aborted || /CANCEL|ABORT/i.test(error?.code || '')) { return { reason: 'cancelled' }; }
        if (['NO_PROVIDER', 'CALLER_NOT_LIVE', 'DELEGATED_CALLER'].includes(error?.code)) { return { reason: 'unavailable' }; }
        throw error;
    }
    const answer = result?.answers?.find(reply => reply.id === id);
    const value = answer?.selected?.[0] ?? answer?.custom;
    return signal?.aborted || !value ? { reason: 'cancelled' } :
        formAnswer(question, { action: 'accept', content: { answer: value } });
}

export function apply(ctx, config) {
    if (typeof config?.runnerPath !== 'string' || !isAbsolute(config.runnerPath)) {
        throw new Error('工作台钩子程序需要绝对路径。');
    }

    const args = ['--host', 'dsh'];
    const options = { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: maxBytes };
    // 宿主日志只包含固定说明。失败的检查不会泄露调用参数或被当作规则拒绝。
    const warn = () => ctx.logger.warn('工作台钩子未完成本次检查，请在工作台核对接入和项目绑定。');
    const output = text => text ? JSON.parse(text).hookSpecificOutput : undefined;
    try { registerWorkbenchTools(ctx, config.runnerPath, options); }
    catch { ctx.logger.warn('工作台工具注册失败，请核对工作台安装并重新加载 DSH。'); }
    const cvGuard = typeof ctx.effect === 'function' ? registerCvMcp(ctx, config) : undefined;

    ctx.on('system-prompt/assemble', async (_presentation, context, next) => {
        const presentation = await next();
        if (context.signal?.aborted) { return presentation; }
        try {
            const cwd = localDirectory(context.agent);
            if (!cwd) { return presentation; }
            const pending = execute(config.runnerPath, args, { ...options, signal: context.signal });
            // 启动失败或取消时，子进程的退出结果负责报告异常。
            pending.child.stdin.on('error', () => {});
            pending.child.stdin.end(JSON.stringify({ hook_event_name: 'system-prompt/assemble', cwd }));
            const result = output((await pending).stdout);
            if (result?.additionalContext && !context.signal?.aborted && localDirectory(context.agent) === cwd) {
                return { ...presentation, contexts: [...presentation.contexts, {
                    name: 'openspec-workbench:project', text: result.additionalContext, interpolate: false
                }] };
            }
        } catch { if (!context.signal?.aborted) { warn(); } }
        return presentation;
    });

    // DSH 的 guard 必须同步返回。未返回拒绝理由时，DSH 继续按自己的策略执行。
    ctx.tools.guard(exec => {
        const cvDenial = cvGuard?.(exec);
        if (cvDenial) { return cvDenial; }
        if (!edits.has(exec.name) || exec.signal?.aborted) { return; }
        try {
            const cwd = localDirectory(exec.agent);
            if (!cwd) { return; }
            const input = JSON.stringify({ hook_event_name: 'tools.guard', cwd, tool_name: exec.name, tool_input: exec.arguments,
                session_id: exec.agent.session.id });
            if (Buffer.byteLength(input) > maxBytes) { throw new Error(); }
            const result = output(execFileSync(config.runnerPath, args, { ...options, input, stdio: ['pipe', 'pipe', 'pipe'] }));
            if (result?.permissionDecision === 'deny') { return result.permissionDecisionReason; }
        } catch { warn(); }
    });
}
