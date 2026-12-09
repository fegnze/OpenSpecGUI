import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MAX_OUTPUT = 256 * 1024;
const TIMEOUT = 5000;
const threadIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const goalStatuses = new Set(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']);

function queryError() {
  return Object.assign(new Error('无法核验当前 Codex 会话的 Goal。'), { code: 'CODEX_GOAL_QUERY_FAILED' });
}

function decodeGoal(result, threadId) {
  const goal = result?.goal;
  if (goal === null) return null;
  if (goal?.threadId !== threadId || typeof goal.objective !== 'string' || !goal.objective.trim() ||
      !goalStatuses.has(goal.status) || !Number.isSafeInteger(goal.createdAt) || goal.createdAt <= 0) throw queryError();
  return { threadId, objective: goal.objective, status: goal.status, createdAt: goal.createdAt };
}

async function appServerGoal(executable, threadId) {
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      let remaining = MAX_OUTPUT;
      let buffer = '';
      let waitingFor = 1;
      const fail = () => reject(queryError());
      const send = message => child.stdin.write(JSON.stringify(message) + '\n');
      child.once('error', reject);
      child.once('close', fail);
      child.stdin.once('error', fail);
      child.stdout.once('error', fail);
      timeout = setTimeout(fail, TIMEOUT);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        remaining -= Buffer.byteLength(chunk);
        if (remaining < 0) return fail();
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        try {
          for (const line of lines) {
            if (!line.trim()) continue;
            const response = JSON.parse(line);
            if (response?.id !== waitingFor || response.method !== undefined) continue;
            if (response.error || !response.result) return fail();
            if (waitingFor === 1) {
              waitingFor = 2;
              send({ method: 'initialized' });
              send({ id: 2, method: 'thread/goal/get', params: { threadId } });
            } else {
              resolve(decodeGoal(response.result, threadId));
              return;
            }
          }
        } catch { fail(); }
      });
      send({ id: 1, method: 'initialize', params: {
        clientInfo: { name: 'agent-workbench-goal-verifier', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      } });
    });
  } finally {
    clearTimeout(timeout);
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

/** Reads the Goal of the current host thread over the public local App Server protocol. */
export async function readCodexGoal() {
  const threadId = process.env.CODEX_THREAD_ID;
  if (!threadIdPattern.test(threadId ?? '')) throw queryError();
  const executables = ['codex'];
  if (process.platform === 'darwin') {
    for (const applications of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      executables.push(path.join(applications, 'Codex.app', 'Contents', 'Resources', 'codex'));
      executables.push(path.join(applications, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex'));
    }
  }
  for (const executable of executables) {
    try { return await appServerGoal(executable, threadId); }
    catch (error) { if (error.code !== 'ENOENT') throw queryError(); }
  }
  throw queryError();
}
