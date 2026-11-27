'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { guideStartup, startClaudeRun, supportsStartup, questionLabels, formAnswer } = require('../src/main/installed-defect-startup.cjs');

const runId = '11111111-1111-4111-8111-111111111111';
const offer = { ready: false, status: 'awaiting_input', preparation_id: 'draft', next_question: {
    field: 'recover_run', question_id: 'q-recover', question: '恢复其中一个，还是开始新任务？',
    options: [{ label: '恢复仅排查任务', value: runId }, { label: '开始新任务', value: 'new' }] } };
const recovered = { ready: false, status: 'recovered', preparation_id: 'draft', run_id: runId, mode: 'triage',
    run_status: 'paused', branch: 'work', next: 'resume', goal_objective: 'goal' };
const modeQuestion = { ready: false, status: 'awaiting_input', preparation_id: 'draft', next_question: {
    field: 'mode', question_id: 'q-mode', question: '本轮仅排查，还是直接修复？', options: [{ label: '仅排查', value: 'triage' }] } };

function skill(calls) {
    return async input => {
        calls.push(input);
        if (!input.answer) { return offer; }
        if (input.answer.field === 'recover_run') { return input.answer.value === 'new' ? modeQuestion : recovered; }
        return { ready: true, preparation_id: 'draft' };
    };
}

test('1.6.13 使用宿主启动向导，恢复问题不提供手动填写', () => {
    assert.equal(supportsStartup({ id: 'feishu-defect-agent', version: '1.6.13' }), true);
    assert.deepEqual(questionLabels(offer.next_question), ['恢复仅排查任务', '开始新任务']);
    assert.deepEqual(formAnswer(offer.next_question, { action: 'accept', content: { answer: '恢复仅排查任务' } }), { value: runId });
});

test('MCP 提问选择恢复后结束向导，选择新任务继续询问处理模式', async () => {
    const calls = [];
    const asked = [];
    const ask = async question => { asked.push(question.field); return { value: question.field === 'recover_run' ? runId : 'triage' }; };
    assert.deepEqual(await guideStartup({}, skill(calls), ask, undefined, { freshChoices: true }), recovered);
    assert.deepEqual(asked, ['recover_run']);
    assert.deepEqual(calls.at(-1), { preparation_id: 'draft', answer: { field: 'recover_run', question_id: 'q-recover', value: runId } });

    asked.length = 0;
    const fresh = async question => { asked.push(question.field); return { value: question.field === 'recover_run' ? 'new' : 'triage' }; };
    assert.deepEqual(await guideStartup({}, skill([]), fresh, undefined, { freshChoices: true }), { ready: true, preparation_id: 'draft' });
    assert.deepEqual(asked, ['recover_run', 'mode']);
});

test('Codex 在宿主 Ask 展示恢复问题，提交答案后返回恢复回执', async () => {
    const options = { codexNativeRecovery: true, codexHostAsk: true, codexQuestionHandoff: true, freshChoices: true };
    const exposed = await guideStartup({ ask_in_host: true }, skill([]), () => assert.fail('no MCP ask'), undefined, options);
    assert.equal(exposed.next_action, 'ask_user');
    assert.equal(exposed.next_question.field, 'recover_run');
    const answer = { field: 'recover_run', question_id: 'q-recover', value: runId };
    assert.deepEqual(await guideStartup({ preparation_id: 'draft', answer }, skill([]), () => assert.fail('no ask'), undefined, options),
        recovered);
});

test('Claude Code 选择恢复时不创建新运行，直接返回恢复回执', async () => {
    const controller = new AbortController();
    const start = () => assert.fail('recovery must not start a new run');
    const result = await startClaudeRun({}, skill([]), async () => ({ value: runId }), start, controller.signal,
        { claudeAutoStart: true, conversationFallback: true, freshChoices: true });
    assert.deepEqual(result, recovered);
});
