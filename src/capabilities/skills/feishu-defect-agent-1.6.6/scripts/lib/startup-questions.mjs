import { Fault } from './io.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && Boolean(value.trim());
const select = (field, question, options) => ({ field, question, ...(options?.length ? { options } : {}) });
const retry = (question) => select('retry', question, [{ label: '已处理，重新检查', value: true }]);
const modeOptions = [{ label: '仅排查', value: 'triage' }, { label: '直接修复', value: 'repair' }];
const releaseFields = {
  pipeline: '本轮使用哪个已核对的发布管道？',
  destination: '本轮发布到哪个环境或测试槽位？',
  verification: '本轮如何核对发布实际生效？',
};

function storedValue(field, input) {
  if (field === 'sources' && Array.isArray(input?.sources)) {
    const sources = input.sources.map(source => typeof source === 'string' ? source : source?.link);
    return sources.length && sources.every(text) ? sources : null;
  }
  if (field === 'qa') return input?.qa?.link ?? input?.qa?.chat_id;
  if (field.startsWith('repository.')) return input?.repository?.[field.slice(11)];
  if (field.startsWith('release.')) return input?.release?.[field.slice(8)];
  return null;
}

function rejectedValue(field, diagnostics = []) {
  if (field === 'sources') return diagnostics.some(({ code }) => code === 'SOURCES_REQUIRED');
  if (field === 'qa') return diagnostics.some(({ code }) => code === 'QA_CHAT_ID_REQUIRED');
  if (field.startsWith('release.')) return diagnostics.some(({ code, fields }) =>
    code === 'RELEASE_SELECTION_REQUIRED' && fields?.includes(field.slice(8)));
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

export function nextStartupQuestion(diagnostics) {
  const find = code => diagnostics.find(item => item.code === code);
  if (find('AUTHENTICATION_REQUIRED') || find('ACTOR_IDENTITY_REQUIRED')) {
    return retry('请在工作台的「账号与授权」核验飞书项目账号。完成了吗？');
  }
  if (find('PREPARATION_CHANGED')) {
    return retry('本轮的仓库或通知配置已发生变化，确认重新核对当前配置？');
  }
  if (find('REUSE_CHOICE_UNAVAILABLE')) {
    return select('reuse_run_id', '原选项已不可用。请选择另一条历史记录，或重新选择本轮配置。', [{ label: '重新选择', value: false }]);
  }
  if (find('SOURCES_REQUIRED')) return select('sources', '请提供本轮要处理的飞书缺陷或视图链接。');
  const mismatch = find('BRANCH_NOT_CHECKED_OUT');
  if (mismatch) {
    return select('repository.branch', '当前检出分支与所选分支不同。请切换到所选分支后重新检查，或明确指定本轮的新分支。',
      [{ label: '已切换到所选分支，重新检查', value: true }]);
  }
  const branch = find('BRANCH_SELECTION_REQUIRED');
  if (branch) {
    return select('repository.branch', '本轮使用哪个工作分支？', branch.current_branch ?
      [{ label: `使用当前分支 ${branch.current_branch}`, value: branch.current_branch }] : undefined);
  }
  const repository = find('REPOSITORY_SELECTION_REQUIRED') ?? find('REPOSITORY_ROUTE');
  if (repository) {
    const options = repository.candidates?.slice(0, 4).filter(entry => text(entry.id)).map(({ id }) => ({ label: id, value: id }));
    return select('repository.id', '本轮使用哪个项目仓库？', options);
  }
  if (find('MODE_REQUIRED')) return select('mode', '本轮仅排查，还是直接修复？', modeOptions);
  const missingAdapter = find('DELIVERY_ADAPTER_REQUIRED');
  if (missingAdapter) {
    return select('delivery', missingAdapter.blocking ? '是否沿用本轮已填写的信息，改为仅排查？' :
      '当前项目尚未接入直接修复所需的交付适配，请由团队维护者接入。是否沿用本轮已填写的信息，改为仅排查？',
      [{ label: '本轮改为仅排查', value: 'triage' }]);
  }
  if (find('DELIVERY_CONFIGURATION_REQUIRED') || find('DELIVERY_EXECUTABLE_REQUIRED') || find('HANDOFF_DIRECTORY_REQUIRED')) {
    return select('delivery', '当前项目的交付准备未通过。补齐后重新检查，还是将本轮改为仅排查？',
      [{ label: '已补齐，重新检查', value: true }, { label: '本轮改为仅排查', value: 'triage' }]);
  }
  if (find('QA_SELECTION_REQUIRED') || find('QA_TARGET_MISSING')) return select('qa', '本轮使用哪个飞书通知群？请提供群链接或群 ID。');
  if (find('QA_CHAT_ID_REQUIRED')) return select('qa', '该群链接缺少群 ID，请提供群 ID 或带 chatId 的飞书打开群链接。');
  const release = find('RELEASE_SELECTION_REQUIRED')?.fields?.find(field => Object.hasOwn(releaseFields, field));
  if (release) return select(`release.${release}`, releaseFields[release]);
  if (find('QA_BOT_NOT_IN_CHAT') || find('QA_BOT_MEMBERSHIP_UNVERIFIED')) {
    return select('qa', '请为当前通知群核对项目应用机器人的入群状态，或提供另一个飞书通知群。', [{ label: '已核对，重新检查', value: true }]);
  }
  if (find('QA_CHAT_UNVERIFIED') || find('QA_CHAT_CHECK_FAILED')) {
    return select('qa', '当前通知群暂未通过核验。请核对群信息及访问权限，或提供另一个飞书通知群。', [{ label: '已核对，重新检查', value: true }]);
  }
  if (find('ACTOR_NOTIFICATION_REQUIRED') || find('HANDOFF_NOTIFICATION_REQUIRED')) {
    return retry('请在工作台核验当前账号的收件人映射。完成了吗？');
  }
  if (find('REPOSITORY_REQUIRED') || find('REPOSITORY_SCOPE') || find('REMOTE_REQUIRED') || find('REPOSITORY_IDENTITY')) {
    return retry('请核对当前 Git 工作树与本轮所选项目仓库。完成了吗？');
  }
  if (diagnostics.some(item => item.code?.startsWith('NOTIFICATION_') || item.code?.startsWith('QA_'))) {
    return retry('请核验项目的飞书消息应用后重新检查。完成了吗？');
  }
  return retry('启动检查未通过。请核验工作台中的飞书项目配置后重试。完成了吗？');
}

export function applyStartupAnswer(input, expected, answer) {
  const invalid = () => new Fault('STARTUP_ANSWER_REQUIRED', '请只回答当前这一项。');
  if (!object(answer) || Object.keys(answer).length !== 3 || !Object.hasOwn(answer, 'value') ||
      answer.question_id !== expected.question_id || answer.field !== expected.field) throw invalid();
  const { field, value } = answer;
  if (['retry', 'delivery'].includes(field) && value === true && expected.options?.some(option => option.value === true)) return input;
  if ((field === 'delivery' && value === 'triage') || (field === 'mode' && ['repair', 'triage'].includes(value))) {
    return { ...input, mode: value };
  }
  if (field === 'sources') {
    const sources = text(value) ? [value] : value;
    if (Array.isArray(sources) && sources.length && sources.length <= 1000 && sources.every(text)) return { ...input, sources };
  }
  if (field === 'qa' && text(value)) return { ...input, qa: /^https:/i.test(value.trim()) ? { link: value.trim() } : { chat_id: value.trim() } };
  if (['repository.branch', 'qa'].includes(field) && value === true && expected.options?.some(option => option.value === true)) return input;
  if (['repository.branch', 'repository.id'].includes(field) && text(value)) {
    const key = field === 'repository.branch' ? 'branch' : 'id';
    return { ...input, repository: { ...input.repository, [key]: value.trim() } };
  }
  if (field === 'reuse_run_id' && (text(value) || value === false)) {
    if (value !== false) return { ...input, reuse_run_id: value.trim() };
    const { reuse_run_id, ...choices } = input;
    return choices;
  }
  if (field.startsWith('release.') && text(value)) return { ...input, release: { ...input.release, [field.slice(8)]: value.trim() } };
  throw invalid();
}
