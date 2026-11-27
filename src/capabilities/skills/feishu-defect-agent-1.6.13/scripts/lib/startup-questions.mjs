import { Fault } from './io.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && Boolean(value.trim());
const select = (field, question, options) => ({ field, question, ...(options?.length ? { options } : {}) });
const modeOptions = [{ label: '仅排查', value: 'triage' }, { label: '直接修复', value: 'repair' }];
const modeStatus = { running: '处理中', paused: '已暂停', awaiting_target: '等待关联 Goal' };
const modeLabel = { triage: '仅排查', repair: '直接修复' };
const NEW_TASK = 'new';
const repositoryBlockerCodes = new Set([
  'REPOSITORY_SELECTION_REQUIRED', 'REPOSITORY_ROUTE', 'REPOSITORY_REQUIRED', 'REPOSITORY_SCOPE',
  'REMOTE_REQUIRED', 'REPOSITORY_IDENTITY', 'REPOSITORY_CONFIG',
]);
const repairDeliveryMessages = {
  DELIVERY_CONFIGURATION_REQUIRED: '当前项目的修复交付配置不完整。补齐项目配置后可继续本轮直接修复。',
  DELIVERY_EXECUTABLE_REQUIRED: '当前项目配置的修复交付程序不可用。恢复程序后可继续本轮直接修复。',
  HANDOFF_DIRECTORY_REQUIRED: '当前项目配置的缺陷交接目录不可用。修正目录后可继续本轮直接修复。',
};
const qaRetryMessages = {
  QA_BOT_NOT_IN_CHAT: '所选飞书群还没有项目应用机器人。请在群设置中添加机器人后沿用该群，或改用另一个群。',
  QA_BOT_MEMBERSHIP_UNVERIFIED: '无法核验机器人是否在所选飞书群中。请核对群、应用租户与群成员查询权限后沿用该群，或改用另一个群。',
  QA_CHAT_UNVERIFIED: '无法读取所选飞书群，或它不是群聊。请核对群和应用的读取权限后沿用该群，或改用另一个群。',
  QA_CHAT_CHECK_FAILED: '飞书群核验暂未完成。请检查网络和应用权限后沿用该群，或改用另一个群。',
};
const qaPreflightMessages = {
  QA_BOT_NOT_IN_CHAT: '请在所选飞书群的设置中添加项目应用机器人，然后继续本轮任务。',
  QA_BOT_MEMBERSHIP_UNVERIFIED: '无法核验机器人是否在群中。请检查群、应用租户与群成员查询权限，然后继续本轮任务。',
  QA_CHAT_UNVERIFIED: '无法读取所选飞书群。请检查群和应用的读取权限，然后继续本轮任务。',
  QA_CHAT_CHECK_FAILED: '飞书群核验失败。请检查网络和应用权限，然后继续本轮任务。',
};

export function repairDeliveryBlocker(diagnostics = []) {
  const blocker = diagnostics.find(({ code }) => Object.hasOwn(repairDeliveryMessages, code));
  return blocker && repairDeliveryMessages[blocker.code];
}

function repositoryBlocker(diagnostics) {
  if (diagnostics.some(({ code }) => repositoryBlockerCodes.has(code))) {
    return { reason: 'repository_misconfigured', message: '当前 Git 工作树与工作台的项目绑定不匹配，或缺少可用的 origin。请核对项目绑定和工作树后继续本轮任务。' };
  }
  if (diagnostics.some(({ code, current_branch }) => code === 'BRANCH_SELECTION_REQUIRED' && !current_branch)) {
    return { reason: 'repository_branch_unavailable', message: '当前工作树没有检出的命名分支。请切换到工作分支后继续本轮任务。' };
  }
  return null;
}

export function startupPreflightBlocker(diagnostics = []) {
  const repository = repositoryBlocker(diagnostics);
  if (repository) return repository;
  const has = code => diagnostics.some(item => item.code === code);
  if (has('AUTHENTICATION_REQUIRED') || has('ACTOR_IDENTITY_REQUIRED')) {
    return { reason: 'feishu_account_unavailable', message: '请在工作台的「账号与授权」核验飞书项目账号，然后继续本轮任务。' };
  }
  const qa = diagnostics.find(({ code }) => Object.hasOwn(qaPreflightMessages, code));
  if (qa) return { reason: 'qa_preflight_blocked', message: qaPreflightMessages[qa.code] };
  if (diagnostics.some(({ code }) => code?.startsWith('NOTIFICATION_'))) {
    return { reason: 'notification_preflight_blocked', message: '项目飞书消息应用的启动检查未通过。请核对应用配置和权限，然后继续本轮任务。' };
  }
  if (has('ACTOR_NOTIFICATION_REQUIRED') || has('HANDOFF_NOTIFICATION_REQUIRED')) {
    return { reason: 'recipient_mapping_unavailable', message: '请核对工作台中当前账号的收件人映射，然后继续本轮任务。' };
  }
  const delivery = repairDeliveryBlocker(diagnostics);
  if (delivery) return { reason: 'repair_delivery_unavailable', message: delivery };
  return { reason: 'startup_preflight_blocked', message: '启动检查未通过。请核对工作台中的飞书项目配置，然后继续本轮任务。' };
}

function storedValue(field, input) {
  if (field === 'sources' && Array.isArray(input?.sources)) {
    const sources = input.sources.map(source => typeof source === 'string' ? source : source?.link);
    return sources.length && sources.every(text) ? sources : null;
  }
  if (field === 'qa') return input?.qa?.link ?? input?.qa?.chat_id;
  if (field === 'repository.branch') return input?.repository?.branch;
  if (field === 'release.pipeline') return input?.release?.pipeline;
  return null;
}

function rejectedValue(field, diagnostics = []) {
  if (field === 'sources') return diagnostics.some(({ code }) => code === 'SOURCES_REQUIRED');
  if (field === 'qa') return diagnostics.some(({ code }) => ['QA_CHAT_ID_REQUIRED', 'QA_TARGET_MISSING'].includes(code));
  if (field === 'release.pipeline') return diagnostics.some(({ code, fields }) =>
    code === 'RELEASE_SELECTION_REQUIRED' && fields?.includes('pipeline'));
  return false;
}

export function withStoredStartupChoices(question, preparations) {
  const options = [...(question.options ?? [])];
  const labels = new Set(options.map(option => option.label));
  const values = new Set(options.map(option => JSON.stringify(option.value)));
  for (const { startup_input, diagnostics } of preparations) {
    if (rejectedValue(question.field, diagnostics)) continue;
    const value = storedValue(question.field, startup_input);
    if (!text(value) && !Array.isArray(value)) continue;
    const visible = (Array.isArray(value) ? value[0] : value).replace(/[\u0000-\u001f\u007f]/gu, ' ').trim();
    if (!visible) continue;
    const count = Array.isArray(value) && value.length > 1 ? ` 等 ${value.length} 条` : '';
    const label = `沿用已填写的 ${visible.slice(0, 120)}${visible.length > 120 ? '…' : ''}${count}`;
    const key = JSON.stringify(value);
    if (labels.has(label) || values.has(key)) continue;
    options.push({ label, value });
    labels.add(label);
    values.add(key);
    if (options.length >= (question.options?.length ?? 0) + 3) break;
  }
  return options.length ? { ...question, options } : question;
}

function recoveryOption({ run_id: runId, mode, status, branch, created_at: createdAt }) {
  const started = Number.isSafeInteger(createdAt) ? ` · ${new Date(createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '';
  const safeBranch = String(branch).replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 80);
  return { label: `恢复${modeLabel[mode]}任务 · 分支 ${safeBranch} · ${modeStatus[status] ?? status}${started} · ${runId.slice(0, 8)}`, value: runId };
}

export function nextStartupQuestion(diagnostics = []) {
  const find = code => diagnostics.find(item => item.code === code);
  const recovery = find('RECOVERY_AVAILABLE');
  if (recovery?.candidates?.length) {
    return select('recover_run', '当前工作树有可恢复的缺陷任务。恢复其中一个，还是开始新任务？',
      [...recovery.candidates.map(recoveryOption), { label: '开始新任务', value: NEW_TASK }]);
  }
  if (find('MODE_REQUIRED')) return select('mode', '本轮仅排查，还是直接修复？', modeOptions);
  if (repositoryBlocker(diagnostics)) return null;
  if (find('BRANCH_NOT_CHECKED_OUT')) {
    return select('repository.branch', '当前检出分支与所选分支不同。请切换到所选分支后重新检查，或明确指定本轮的新分支。',
      [{ label: '已切换到所选分支，重新检查', value: true }]);
  }
  const branch = find('BRANCH_SELECTION_REQUIRED');
  if (branch) {
    return select('repository.branch', '本轮使用哪个工作分支？',
      [{ label: `使用当前分支 ${branch.current_branch}`, value: branch.current_branch }]);
  }
  if (find('SOURCES_REQUIRED')) return select('sources', '请提供本轮要处理的飞书缺陷或视图链接。');
  if (find('QA_SELECTION_REQUIRED') || find('QA_TARGET_MISSING')) return select('qa', '本轮使用哪个飞书通知群？请提供群链接或群 ID。');
  if (find('QA_CHAT_ID_REQUIRED')) return select('qa', '该群链接缺少群 ID，请提供群 ID 或带 chatId 的飞书打开群链接。');
  const qa = diagnostics.find(({ code }) => Object.hasOwn(qaRetryMessages, code));
  if (qa) return select('qa', `${qaRetryMessages[qa.code]}本轮使用哪个飞书通知群？请提供群链接或群 ID。`);
  if (diagnostics.length && diagnostics.every(({ code, fields }) =>
    code === 'RELEASE_SELECTION_REQUIRED' && fields?.includes('pipeline'))) {
    return select('release.pipeline', '本轮使用哪个发布管道？');
  }
  return null;
}

export function applyStartupAnswer(input, expected, answer) {
  const invalid = () => new Fault('STARTUP_ANSWER_REQUIRED', '请只回答当前这一项。');
  if (!object(answer) || Object.keys(answer).length !== 3 || !Object.hasOwn(answer, 'value') ||
      answer.question_id !== expected.question_id || answer.field !== expected.field) throw invalid();
  const { field, value } = answer;
  if (field === 'mode' && ['repair', 'triage'].includes(value) &&
      (!expected.options || expected.options.some(option => option.value === value))) {
    return { ...input, mode: value };
  }
  if (field === 'sources') {
    const sources = text(value) ? [value] : value;
    if (Array.isArray(sources) && sources.length && sources.length <= 1000 && sources.every(text)) return { ...input, sources };
  }
  if (field === 'qa' && text(value)) return { ...input, qa: /^https:/i.test(value.trim()) ? { link: value.trim() } : { chat_id: value.trim() } };
  if (field === 'repository.branch') {
    if (value === true && expected.options?.some(option => option.value === true)) return input;
    if (text(value)) return { ...input, repository: { ...input.repository, branch: value.trim() } };
  }
  if (field === 'release.pipeline' && text(value)) return { ...input, release: { pipeline: value.trim() } };
  throw invalid();
}

/** Return the chosen run ID, or `new`, only when it is one of the offered recovery options. */
export function recoveryAnswer(expected, answer) {
  if (!object(answer) || Object.keys(answer).length !== 3 || answer.field !== 'recover_run' ||
      expected?.field !== 'recover_run' || answer.question_id !== expected.question_id ||
      typeof answer.value !== 'string' || !expected.options?.some(option => option.value === answer.value)) {
    throw new Fault('STARTUP_ANSWER_REQUIRED', '请选择要恢复的任务，或开始新任务。');
  }
  return answer.value;
}
