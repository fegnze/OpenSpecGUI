'use strict';

const recipientMappingPrompt = '请在工作台核验当前账号的收件人映射。完成了吗？';
const manualEntry = '手动填写新值';
const fixedQuestions = ['mode', 'retry', 'delivery', 'continuation', 'recover_run'];

const recoveredNote = ' 返回 status: recovered 时启动已结束，按回执的 next 对原 run_id 执行 resume 或 host-link，需要 Goal 时使用回执的 goal_objective。';

const startupTool = {
    name: 'workbench_feishu_defect_prepare',
    description: '在当前宿主逐项收集飞书缺陷任务所需信息。传入用户已明确给出的选项，或用原准备编号继续。1.6.0 起，继续时没有编号可单独传入 resume: true，明确开始新任务可传入 new_preparation: true。返回 recipient_mapping_unresolved 时，说明暂停原因并等待配置更新。' + recoveredNote,
    inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
            choices: {
                type: 'object', description: '本轮已由用户明确给出的选项', additionalProperties: false,
                properties: {
                    sources: { type: 'array', items: { anyOf: [{ type: 'string' }, {
                        type: 'object', properties: { link: { type: 'string' } }, required: ['link'], additionalProperties: false
                    }] } },
                    repository: { type: 'object', properties: { id: { type: 'string' }, branch: { type: 'string' } }, additionalProperties: false },
                    mode: { type: 'string', enum: ['triage', 'repair'] },
                    qa: { type: 'object', properties: { link: { type: 'string' }, chat_id: { type: 'string' } }, additionalProperties: false },
                    release: { type: 'object', properties: { pipeline: { type: 'string' }, destination: { type: 'string' }, verification: { type: 'string' } }, additionalProperties: false },
                    reuse_run_id: { type: 'string' }
                }
            },
            preparation_id: { type: 'string', description: '暂停时返回的准备编号' },
            resume: { type: 'boolean', description: '仅当用户要继续且没有原准备编号时，单独传入 true' },
            new_preparation: { type: 'boolean', description: '仅当用户明确要开始新任务时，单独传入 true' }
        }
    }
};

const conversationStartupTool = {
    ...startupTool,
    description: startupTool.description + ' 原生提问暂停且返回 next_question 时，只接收该项由用户在会话中给出的答案。提交原 preparation_id 与 answer，由工具核对并返回下一项。',
    inputSchema: {
        ...startupTool.inputSchema,
        properties: {
            ...startupTool.inputSchema.properties,
            answer: {
                type: 'object', additionalProperties: false, required: ['field', 'question_id', 'value'],
                properties: {
                    field: { type: 'string' }, question_id: { type: 'string' },
                    value: { anyOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'array', items: { type: 'string' } }] }
                }
            }
        }
    }
};

const codexStartupTool = {
    ...conversationStartupTool,
    description: '准备飞书缺陷任务。每次只返回一个问题，请在 Codex 对话中展示并等待用户答复，再提交原 preparation_id 与 answer。续接优先使用原 preparation_id，无编号时使用 resume: true。明确开始新任务时传入 new_preparation: true，可同时用 choices 保留本轮已确认的选择。返回 status: blocked 时说明阻塞并等待用户决定。',
    inputSchema: {
        ...conversationStartupTool.inputSchema,
        properties: {
            ...conversationStartupTool.inputSchema.properties,
            new_preparation: { type: 'boolean', description: '仅当用户明确开始新任务时传入 true，可同时传入 choices' },
            skip_prior_choices: { type: 'boolean', enum: [true],
                description: '仅当用户明确要求新建且不使用本地准备记录时，与 new_preparation: true 一起传入' }
        }
    }
};

const codexNativeStartupTool = {
    ...codexStartupTool,
    description: '逐项准备飞书缺陷任务，优先使用 Codex 原生提问。返回 next_question 时，保留 preparation_id 并等待用户通过对话回答当前一项，再提交原编号与 answer。返回 elicitation_interrupted 时先等待用户明确继续。返回 cancelled 或 blocked 时结束本轮准备。'
};

const codexHostAskStartupTool = {
    ...codexNativeStartupTool,
    description: '逐项准备飞书缺陷任务。宿主提供可用原生 Ask 时，可传入 ask_in_host: true 取得当前一项，调用宿主 Ask 后提交原 preparation_id 与 answer。其余情况使用工具内的 MCP ASK。返回 next_question 时保留原编号并等待答复。',
    inputSchema: {
        ...codexNativeStartupTool.inputSchema,
        properties: {
            ...codexNativeStartupTool.inputSchema.properties,
            ask_in_host: { type: 'boolean', enum: [true],
                description: '宿主原生 Ask 可用时传入 true，异步 Ask 同时需要可中断的等待工具' }
        }
    }
};

const codexAskHandoffInstruction = '下一步直接打开原生 Ask，只在表单中按 next_question 原样显示问题和选项并等待答复。等待期间只调用宿主的等待工具。收到答复后立刻用原 preparation_id、question_id 和真实选择续接。若当前会话无法使用 Ask，可用普通对话展示该问题一次并等待。';

function supportsStartup(target) {
    return target?.id === 'feishu-defect-agent' && ['1.5.0', '1.5.1', '1.6.0', '1.6.1', '1.6.2', '1.6.3', '1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', '1.6.13'].includes(target.version);
}

function startupToolFor({ conversationFallback, conversationOnly, codexNativeRecovery, codexHostAsk, codexQuestionHandoff, claudeAutoStart }) {
    if (claudeAutoStart) {
        return { ...conversationStartupTool, description: '启动飞书缺陷任务。只为缺项逐项提问，预检就绪后直接创建运行。收到 awaiting_target 时按回执中的完整目标文本在当前会话使用 /goal。续接准备时传入原 preparation_id。' + recoveredNote };
    }
    if (codexQuestionHandoff) {
        return { ...codexHostAskStartupTool, description: '逐项准备飞书缺陷任务。Codex 原生 Ask 可用时传入 ask_in_host: true，否则由工具尝试 MCP 表单。返回 next_action=ask_user 时，' + codexAskHandoffInstruction + ' 返回 next_action=wait_for_user 时保留原准备编号，等用户明确继续。' + recoveredNote };
    }
    if (codexHostAsk) { return codexHostAskStartupTool; }
    if (codexNativeRecovery) { return codexNativeStartupTool; }
    if (conversationOnly) { return codexStartupTool; }
    return conversationFallback ? conversationStartupTool : startupTool;
}

function inputForStartup(rawArgs, options = {}) {
    const tool = startupToolFor(options);
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs) ||
        Object.keys(rawArgs).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
        throw new Error('请选择一种准备方式');
    }
    const { ask_in_host, ...args } = rawArgs;
    if (Object.hasOwn(rawArgs, 'ask_in_host') && ask_in_host !== true) {
        throw new Error('宿主原生 Ask 可用时才传入 ask_in_host: true');
    }
    if (Object.hasOwn(args, 'answer')) {
        const { preparation_id, answer } = args;
        const validId = value => typeof value === 'string' && Boolean(value.trim());
        if (!validId(preparation_id) || Object.keys(args).length !== 2 || !answer ||
            typeof answer !== 'object' || Array.isArray(answer) || Object.keys(answer).length !== 3 ||
            !validId(answer.question_id) || !validId(answer.field) || !Object.hasOwn(answer, 'value') ||
            !(typeof answer.value === 'string' || typeof answer.value === 'boolean' ||
                Array.isArray(answer.value) && answer.value.every(value => typeof value === 'string'))) {
            throw new Error('请只提交原准备编号和当前一项的答案');
        }
        if (answer.field === 'continuation' &&
            (answer.question_id !== preparation_id || !['resume', 'new'].includes(answer.value))) {
            throw new Error('请确认继续上次准备或开始新任务');
        }
        return { preparation_id, answer };
    }
    const startFresh = Object.hasOwn(args, 'new_preparation');
    const skipPriorChoices = Object.hasOwn(args, 'skip_prior_choices');
    if (skipPriorChoices && (args.skip_prior_choices !== true || args.new_preparation !== true)) {
        throw new Error('仅能在明确开始新任务时跳过本地准备记录');
    }
    const freshInput = (options.freshChoices || options.conversationOnly || options.codexNativeRecovery) && startFresh &&
        Object.keys(args).every(key => ['new_preparation', 'choices', 'skip_prior_choices'].includes(key));
    if (Object.keys(args).length > 1 && !freshInput) { throw new Error('请选择一种准备方式'); }
    if (Object.hasOwn(args, 'preparation_id')) {
        if (typeof args.preparation_id !== 'string' || !args.preparation_id) { throw new Error('准备编号无效'); }
        return { preparation_id: args.preparation_id };
    }
    if (Object.hasOwn(args, 'resume')) {
        if (args.resume !== true) { throw new Error('请选择继续原准备或开始新准备'); }
        return { resume: true };
    }
    if (startFresh && args.new_preparation !== true) { throw new Error('请选择继续原准备或开始新准备'); }
    const choices = args.choices ?? {};
    if (typeof choices !== 'object' || Array.isArray(choices) ||
        Object.keys(choices).some(key => !Object.hasOwn(startupTool.inputSchema.properties.choices.properties, key))) {
        throw new Error('请只传入本轮已明确给出的任务选项');
    }
    return startFresh ? { ...choices, new_preparation: true, ...(skipPriorChoices ? { skip_prior_choices: true } : {}) } : choices;
}

function pauseForInput(preparation_id, reason, question, feedback) {
    return { ready: false, status: 'paused', preparation_id, reason,
        ...(question ? { next_question: question } : {}), ...(feedback ? { feedback } : {}) };
}

function recipientMappingBlocked(receipt, question, answer, preparationId) {
    if (question?.field !== 'retry' || question.question !== recipientMappingPrompt || answer !== true ||
        receipt.ready || receipt.preparation_id !== preparationId || receipt.next_question?.field !== 'retry' ||
        receipt.next_question.question !== question.question) { return null; }
    return {
        ...pauseForInput(preparationId, 'recipient_mapping_unresolved'),
        message: '当前接入仍缺少可用的收件人映射。团队站点核验通过的映射随工作台版本同步。工作台有配置更新时，请更新此宿主的飞书缺陷 Skill，再以此准备编号继续。'
    };
}

async function guideStartup(args, prepare, ask, signal, options = {}) {
    const { conversationFallback, conversationOnly, codexNativeRecovery, codexHostAsk, codexQuestionHandoff } = options;
    const input = inputForStartup(args, options);
    const exposeQuestion = conversationOnly || (codexHostAsk && args.ask_in_host === true);
    const typed = Object.hasOwn(input, 'answer');
    const { preparation_id: originalId, answer } = typed ? input : {};
    const conversation = typed && answer.field === 'continuation' ?
        (answer.value === 'resume' ? { preparation_id: originalId } : { new_preparation: true }) : input;
    const prior = answer?.field === 'retry' && answer.value === true ?
        (await prepare({ preparation_id: originalId })).next_question : null;
    let receipt = await prepare(conversation);
    if (codexNativeRecovery && signal?.aborted) { return pauseForInput(receipt.preparation_id, 'cancelled'); }
    const blocked = prior?.question_id === answer?.question_id &&
        recipientMappingBlocked(receipt, prior, answer?.value, originalId);
    if (blocked) { return blocked; }
    const askCurrent = question => signal?.aborted ? { reason: 'cancelled' } : ask(question);
    function returnQuestion(preparationId, reason, question, feedback) {
        if (signal?.aborted) { return pauseForInput(preparationId, 'cancelled'); }
        const receipt = pauseForInput(preparationId, reason, question, feedback);
        return codexQuestionHandoff ? { ...receipt, status: 'awaiting_input', next_action: 'ask_user',
            instruction: codexAskHandoffInstruction } : receipt;
    }
    function pauseAfterAsk(preparationId, response, question, feedback) {
        const reason = signal?.aborted ? 'cancelled' : response.reason || 'unavailable';
        if (codexQuestionHandoff && reason === 'elicitation_interrupted') {
            return { ...pauseForInput(preparationId, reason), next_action: 'wait_for_user' };
        }
        const canExpose = !signal?.aborted && ((codexNativeRecovery && reason !== 'cancelled') ||
            (!codexNativeRecovery && conversationFallback));
        return canExpose ? returnQuestion(preparationId, reason, question, feedback) :
            pauseForInput(preparationId, reason, null, feedback);
    }
    if (receipt.status === 'resume_available') {
        const { preparation_id } = receipt;
        if (!preparation_id) { throw new Error('飞书缺陷准备回执无效'); }
        const question = { field: 'continuation', question_id: preparation_id,
            question: '有一轮尚未启动的任务。继续上次准备，还是开始新任务？',
            options: [{ label: '继续上次准备', value: 'resume' }, { label: '开始新任务', value: 'new' }] };
        if (exposeQuestion) {
            return returnQuestion(preparation_id, 'conversation_input_required', question);
        }
        const response = await askCurrent(question);
        if (!['resume', 'new'].includes(response.value)) {
            return pauseAfterAsk(preparation_id, response, question);
        }
        receipt = await prepare(response.value === 'resume' ? { preparation_id } : { new_preparation: true });
    }
    // 1.6.13 起选择恢复原运行即结束启动向导，由 Agent 按回执的 next 接续原运行与原 Goal。
    while (!receipt.ready && !['blocked', 'paused', 'recovered'].includes(receipt.status)) {
        const { preparation_id, next_question: question } = receipt;
        if (!preparation_id || !question?.question_id) { throw new Error('飞书缺陷准备回执无效'); }
        if (typed || exposeQuestion) {
            return returnQuestion(preparation_id, 'conversation_input_required', question, receipt.feedback);
        }
        let response = await askCurrent(question);
        if (response.manual) { response = await askCurrent({ ...question, options: undefined }); }
        if (!Object.hasOwn(response, 'value')) {
            return pauseAfterAsk(preparation_id, response, question, receipt.feedback);
        }
        receipt = await prepare({ preparation_id, answer: { field: question.field, question_id: question.question_id, value: response.value } });
        if (codexNativeRecovery && signal?.aborted) { return pauseForInput(receipt.preparation_id, 'cancelled'); }
        const blocked = recipientMappingBlocked(receipt, question, response.value, preparation_id);
        if (blocked) { return blocked; }
    }
    return signal?.aborted ? pauseForInput(receipt.preparation_id, 'cancelled') : receipt;
}

async function startClaudeRun(args, prepare, ask, start, signal, options) {
    let receipt = await guideStartup(args, prepare, ask, signal, options);
    if (!receipt.ready) { return receipt; }
    const { preparation_id } = receipt;
    for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const result = await start({ preparation_id, confirmed: true });
        if (result.status !== 'awaiting_input' && result.ready !== true) { return result; }
        if (attempt === 0) {
            receipt = await guideStartup({ preparation_id }, prepare, ask, signal, options);
            if (!receipt.ready) { return receipt; }
        }
    }
    return { ready: false, status: 'paused', preparation_id, reason: 'preflight_changed',
        message: '预检结果在启动时再次变化，请沿用原准备编号继续。' };
}

function questionForm(question, protocol) {
    const labels = questionLabels(question);
    const field = { type: 'string', title: '回答', ...(labels.length ? { enum: labels } : { minLength: 1, maxLength: 8192 }) };
    return {
        ...(protocol === '2025-11-25' ? { mode: 'form' } : {}),
        message: question.question,
        requestedSchema: { type: 'object', properties: { answer: field }, required: ['answer'] }
    };
}

function questionLabels(question) {
    const labels = (question.options || []).map(option => option.label);
    if (labels.length && !fixedQuestions.includes(question.field)) { labels.push(manualEntry); }
    return labels;
}

function formAnswer(question, response, { codexNativeRecovery } = {}) {
    const action = response?.action;
    if (action === 'decline' || action === 'cancel') {
        // Codex can decline a form due to its approval policy without identifying the source.
        return { reason: codexNativeRecovery ? 'elicitation_interrupted' : 'cancelled' };
    }
    if (action !== 'accept') { return { reason: 'unavailable' }; }
    const answer = response.content?.answer;
    if (typeof answer !== 'string') { return { reason: 'unavailable' }; }
    const selected = question.options?.find(option => option.label === answer);
    if (!selected && question.options?.length && !fixedQuestions.includes(question.field) && answer === manualEntry) { return { manual: true }; }
    return { value: selected ? selected.value : question.field === 'sources' ? answer.trim().split(/\s+/) : answer };
}

module.exports = { startupTool, startupToolFor, supportsStartup, inputForStartup, guideStartup, startClaudeRun, questionForm, questionLabels, formAnswer };
