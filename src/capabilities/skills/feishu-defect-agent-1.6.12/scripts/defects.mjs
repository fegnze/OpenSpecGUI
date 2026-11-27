#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import { Store, readJson, Fault } from './lib/io.mjs';
import { currentProjectBinding } from './lib/project-binding.mjs';
import { loadIdentityMappings } from './lib/identity-map.mjs';
import { MeegleClient, runMeegleCommand } from './lib/meegle.mjs';
import { Runtime, bindingIdentity } from './lib/runtime.mjs';
import { boundedSummary } from './lib/core.mjs';
import { managedNotifications } from './lib/workbench-notifications.mjs';

const HELP = {
  usage: 'workbench-hook --defect HOST COMMAND [--run ID] [--issue ID] [--input FILE] [--phase PHASE] [--transition ID]',
  runtime: 'Node.js >=22. Raw data and logs go to protected local files; stdout contains bounded JSON only.',
  commands: {
    doctor: 'Read identity, field/role metadata and binding diagnostics; never logs in.',
    choices: 'List recent finished Target selections for the current project and authenticated user.',
    prepare: 'Check readiness or resume one question. Send the choices already supplied by the user, {resume:true} to recover the latest preparation without its ID, or {preparation_id,answer:{field,question_id,value}} for the current next_question. An incomplete response asks for one item and does not start a run.',
    start: 'Create one run after readiness and human selection. Input {preparation_id,confirmed:true}; rechecks prerequisites, expires after 10 minutes, and reuses the same run on repeated start. Returns awaiting_target until host-link verifies the active native Goal.',
    refresh: 'Perform one due complete minimal-index scan. Not-due calls do not invent rounds.',
    status: 'Read local next candidates only; no remote I/O.',
    pause: 'Pause the current loop. Input {reason,workers_stopped?:true}; use after settling current calls and stopping native workers.',
    resume: 'Verify the original actor, work branch and binding, reconcile effects, and resume the same loop.',
    stop: 'End the current loop. Input {reason,workers_stopped?:true}; preserves signatures, pending work and unknown effects.',
    suspend: 'After lost authority, stop the actual worker and record local handoff. Input {worker_stopped:true,reason}; preserves external signatures.',
    detail: 'Read selected issue details/comments into a private artifact; output only its path.',
    relations: 'Read actual workitem relations on demand into a private artifact; --input supplies CLI relation parameters.',
    begin: 'Recheck owner/state/signature; write and read back the processing signature.',
    handover: 'Input {takeover:{actor:{id},run_id,confirmed:true,previous_stopped:true}}; explicit human confirmation required.',
    worker: 'Prepare worker prompt artifact; main Agent invokes actual native subAgent tool.',
    'worker-result': 'Input {conclusion,changed_paths:[],tests:[{command,result,evidence?}],evidence:[],unresolved:[],log_paths:[]}.',
    deliver: 'Phase validate|commit|push|publish|verify|inherit|reconcile. validate input {reviewed:true,changed_paths:[]}; inherit {source_issue_key}; reconcile {target_phase}.',
    transition: 'Without input: save authoritative options. Input {transition_id,target_state,delivery_verified:true}; requires no unfinished mandatory fields.',
    finish: 'Input {reviewed:true,summary?}; verified delivery and state readback required before writing done.',
    'triage-result': 'Triage only. Input {summary}; record the investigation conclusion in a defect comment and send a private card to the current actor without changing defect state.',
    park: 'Input {kind:wait_qa,questions:[...],summary?} or {kind:handoff,summary,questions?:[]}; write shared recovery baseline and notify configured destination.',
    'sync-qa-state': 'Inspect a parked wait_qa request and synchronize the actual EVIDENCE_LACK workflow state when configured; keep OPEN/REOPEN when absent. Reconcile unknown effects first; never marks a product fix.',
    'handoff-result': 'Input {commit_oid}; verify the exact generated document commit and remote ancestry, then synchronize its shared handoff receipt.',
    'retry-notification': 'Continue known-not-sent pending notifications or original-run durable intents/receipts; never blindly resend unknown results.',
    'update-notification': 'Update the existing confirmed QA card with a verified creator mention; preserves message ID and does not promise a new alert.',
    reconcile: 'Read back unknown comment intents; never resend uncertain writes.',
    'host-link': 'Verify the current native Goal and optionally record task IDs. Supply {host:"codex",codex_goal:true,tasks?}, or {host:"claude-code"|"dsh",native_goal:true,tasks?}.'
  }
};
function options(argv) {
  const command = argv.shift(); const flags = {};
  while (argv.length) {
    const flag = argv.shift();
    if (flag === '--help' || flag === '-h') return { help: true };
    if (!['--workbench-host', '--run', '--issue', '--input', '--phase', '--transition'].includes(flag) || !argv.length || argv[0].startsWith('--')) throw new Fault('USAGE', 'Unknown flag or missing value');
    if (flags[flag]) throw new Fault('USAGE', 'Repeated flags are not accepted');
    flags[flag] = argv.shift();
  }
  return { command, flags, help: !command || command === '--help' || command === '-h' };
}
export async function main(argv = process.argv.slice(2), { meegleCommand, installed, runtimeInput, signal, readCodexGoal, readClaudeGoal, readDshGoal } = {}) {
  const args = options([...argv]); if (args.help) return HELP;
  const { command: op, flags } = args;
  if (!Object.hasOwn(HELP.commands, op)) throw new Fault('USAGE', 'Unknown command; use --help');
  const host = flags['--workbench-host'];
  if (!['codex', 'claude', 'dsh'].includes(host)) {
    throw new Fault('USAGE', '请通过当前宿主会话中注入的工作台入口运行飞书缺陷。');
  }
  const requiresRun = !['doctor', 'choices', 'prepare', 'start'].includes(op);
  if (requiresRun && !flags['--run']) throw new Fault('USAGE', '--run is required');
  const { binding, workbench, legacyVersions, ...location } = installed?.location ??
    await currentProjectBinding(host, requiresRun ? flags['--run'] : undefined, op);
  const store = new Store({ ...location, owned: true });
  await store.init();
  const goalReaders = { readCodexGoal, readClaudeGoal, readDshGoal };
  const execute = () => runOperation({ op, flags, binding, workbench, legacyVersions, store, requiresRun, meegleCommand, installed, runtimeInput, signal, goalReaders });
  return ['status', 'doctor', 'choices'].includes(op) ? execute() : store.withLock(execute);
}

async function runOperation({ op, flags, binding, workbench, legacyVersions, store, requiresRun, meegleCommand, installed, runtimeInput, signal, goalReaders }) {
  const checkpoint = requiresRun ? await store.load(flags['--run']).catch(error => {
    if (error.code === 'ENOENT') throw new Fault('RUN_NOT_FOUND', '当前工作树和宿主未找到此任务检查点，请核对原运行编号。');
    throw error;
  }) : null;
  // 旧版 stop 保存的检查点允许显式 resume。当前 stop 写入新状态语义。
  const legacyStopped = legacyVersions && op === 'resume' && checkpoint.stopped_at && !checkpoint.workbench_managed &&
    ['stopped', 'fault'].includes(checkpoint.status);
  const halted = ['paused', 'stopped'].includes(checkpoint?.status);
  const deliveryReadback = op === 'deliver' && flags['--phase'] === 'reconcile';
  if (halted && !deliveryReadback && !['status', 'refresh', 'pause', 'stop', 'resume', 'reconcile', 'host-link'].includes(op)) {
    throw new Fault('RUN_INACTIVE', '任务已暂停或停止。请先通过 Agent 处理当前运行状态。');
  }
  const localOnly = ['status', 'pause', 'stop'].includes(op) || (halted && op === 'refresh') ||
    (checkpoint?.status === 'stopped' && op === 'resume' && !legacyStopped);
  const managed = localOnly ? null : installed ? await installed.notifications() : await managedNotifications(workbench);
  const previousApp = legacyVersions?.includes('1.2.0') && checkpoint.binding_key === bindingIdentity(binding);
  if (!localOnly && previousApp && (!managed || binding.notifications?.provider !== 'feishu-app' || binding.notifications.app_id !== managed.appId)) {
    throw new Fault('RUN_NOTIFICATION_APP', '无法确认当前飞书消息应用与原任务一致，请在工作台核对原 App ID。');
  }
  const runCommand = installed ? async (argv, request) => {
    await installed.assertActive();
    return runMeegleCommand(argv, { ...request, env: { ...request.env, ...(installed.meeglePath ? { PATH: installed.meeglePath } : {}) } });
  } : undefined;
  const client = new MeegleClient({ command: meegleCommand, profile: binding.cli?.profile, host: binding.host, runCommand });
  if (!localOnly && !['prepare', 'start'].includes(op) && installed?.actor && (await client.identity()).id !== installed.actor) {
    throw new Fault('ACTOR_CHANGED', '当前 Meegle profile 的身份与宿主接入时不一致，请在工作台核对登录并更新接入。');
  }
  const identityMappings = localOnly ? {} : installed ? (installed.identityMappings ?? {}) : await loadIdentityMappings({
    binding, managed, stateDir: store.root, operation: op,
  });
  const runtime = new Runtime({ binding, store, client, identityMappings, managed, worktree: workbench.checkoutRoot,
    host: workbench.host, installation: installed?.file, expectedActor: installed?.actor, ...goalReaders });
  const input = runtimeInput ?? (flags['--input'] ? await readJson(flags['--input']) : {});
  if (op === 'doctor') return runtime.doctor();
  if (op === 'choices') return runtime.choices();
  if (op === 'prepare') return runtime.prepare(input);
  if (op === 'start') return runtime.start(input, { signal });
  const run = await runtime.load(flags['--run'], { identity: !localOnly, bindingMatch: !localOnly && !previousApp });
  if (legacyVersions && !localOnly) await runtime.verifyWorktree(run);
  if (legacyVersions && (['pause', 'stop'].includes(op) || legacyStopped)) run.workbench_managed = true;
  if (legacyStopped) run.status = 'paused';
  if (op === 'status') return runtime.status(run);
  if (op === 'pause') return runtime.pause(run, input);
  if (op === 'resume') return runtime.resume(run);
  if (op === 'reconcile') return runtime.reconcile(run);
  if (op === 'stop') return runtime.stop(run, input);
  if (op === 'refresh') return runtime.refresh(run);
  if (op === 'host-link') {
    const host = workbench.host === 'claude' ? 'claude-code' : workbench.host;
    if (input.host !== host) throw new Fault('HOST_SCOPE', '仅可关联当前宿主的原生目标和任务。');
    return runtime.hostLink(run, input);
  }
  if (!deliveryReadback) await runtime.requireNativeGoal(run);
  if (!['detail', 'relations', 'suspend'].includes(op)) await runtime.verifyWorktree(run);
  const task = runtime.task(run, flags['--issue']);
  if (op === 'detail') return runtime.detail(run, task);
  if (op === 'relations') return runtime.relations(run, task, input);
  if (op === 'begin') return runtime.begin(run, task);
  if (op === 'handover') return runtime.begin(run, task, input.takeover);
  if (op === 'worker') return runtime.worker(run, task);
  if (op === 'worker-result') return runtime.workerResult(run, task, input);
  if (op === 'deliver') return runtime.deliver(run, task, flags['--phase'], input);
  if (op === 'transition') return runtime.transition(run, task, { ...input, ...(flags['--transition'] ? { transition_id: flags['--transition'] } : {}) });
  if (op === 'finish') return runtime.finish(run, task, input);
  if (op === 'triage-result') return runtime.triageResult(run, task, input);
  if (op === 'park') return runtime.park(run, task, input);
  if (op === 'sync-qa-state') return runtime.syncQaState(run, task);
  if (op === 'handoff-result') return runtime.handoffResult(run, task, input);
  if (op === 'suspend') return runtime.suspend(run, task, input);
  if (op === 'retry-notification') return runtime.retryNotification(run, task);
  if (op === 'update-notification') return runtime.updateNotification(run, task);
}
const entry = process.argv[1] && await fs.realpath(process.argv[1]).catch(() => null);
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try { process.stdout.write(`${JSON.stringify(await main())}\n`); }
  catch (error) {
    process.stdout.write(`${JSON.stringify(boundedSummary({ error: { code: error.code ?? 'OPERATION_FAILED', message: String(error.message ?? 'Operation failed').slice(0, 600), details: error.details ?? {} } }, 8192))}\n`);
    process.exitCode = 1;
  }
}
