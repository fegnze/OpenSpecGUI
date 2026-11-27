import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TERMINAL = new Set(['complete', 'idle_exit', 'fault', 'stopped']);
const RECOVERABLE = new Set(['running', 'paused', 'awaiting_target']);
const MAX_CANDIDATES = 3;
const MAX_CHECKPOINTS = 64;
const MAX_CHECKPOINT_BYTES = 32 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const STAT_BATCH = 32;
const isText = value => typeof value === 'string' && Boolean(value.trim());

function projectChoice(run, runId, { actorId, bindingKey }) {
  if (!isText(actorId) || !isText(bindingKey) || run?.id !== runId || run.actor?.id !== actorId || run.binding_key !== bindingKey || !TERMINAL.has(run.status)) return null;
  const { mode, repositories, sources, qa, release } = run.selection ?? {};
  if (!['repair', 'triage'].includes(mode) || repositories?.length !== 1 || !Array.isArray(sources) || !sources.length) return null;
  const { id, path: repoPath, branch } = repositories[0] ?? {};
  if (![id, repoPath, branch].every(isText) || qa?.receive_id_type !== 'chat_id' || !isText(qa.receive_id)) return null;
  if (!sources.every(source => ['issue', 'view'].includes(source?.kind) && isText(source.id))) return null;
  return {
    run_id: runId,
    mode,
    repository: { id, path: repoPath, branch },
    sources: sources.map(({ kind, id }) => ({ kind, id })),
    qa: { chat_id: qa.receive_id, ...(isText(qa.name) ? { name: qa.name } : {}) },
    ...(mode === 'repair' && isText(release?.pipeline) ? { release: { pipeline: release.pipeline } } : {}),
  };
}

async function checkpointStat(store, runId) {
  const runDir = path.join(store.root, runId);
  try {
    if (!(await fs.lstat(runDir)).isDirectory()) return null;
    const stat = await fs.lstat(path.join(runDir, 'run.json'));
    return stat.isFile() ? { runId, mtime: stat.mtimeMs } : null;
  } catch { return null; }
}

async function loadChoice(store, runId, scope) {
  try { return projectChoice(await store.load(runId), runId, scope); }
  catch { return null; }
}

/** Re-read and scope-check the chosen checkpoint; a candidate is not a preparation receipt. */
export async function previousTargetChoice(store, runId, scope) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId) || !await checkpointStat(store, runId)) return null;
  return loadChoice(store, runId, scope);
}

async function rankedCheckpoints(store) {
  let entries;
  try { entries = await fs.readdir(store.root, { withFileTypes: true }); }
  catch { return []; }
  const runIds = entries.filter(entry => entry.isDirectory() && RUN_ID.test(entry.name)).map(entry => entry.name);
  const newest = [];
  // Rank cheaply by stat before opening any potentially large run checkpoints.
  for (let i = 0; i < runIds.length; i += STAT_BATCH) {
    const ranks = await Promise.all(runIds.slice(i, i + STAT_BATCH).map(runId => checkpointStat(store, runId)));
    newest.push(...ranks.filter(Boolean));
    newest.sort((a, b) => b.mtime - a.mtime || a.runId.localeCompare(b.runId));
    newest.splice(MAX_CHECKPOINTS);
  }
  return newest;
}

export async function recentTargetChoices(store, scope) {
  const seen = new Set();
  const candidates = [];
  for (const { runId } of await rankedCheckpoints(store)) {
    const choice = await loadChoice(store, runId, scope);
    if (!choice) continue;
    const key = JSON.stringify([choice.mode, choice.repository, choice.sources.map(source => JSON.stringify(source)).sort(), choice.qa.chat_id, choice.release]);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(choice);
    if (candidates.length === MAX_CANDIDATES) break;
  }
  return candidates;
}

async function readPrivateJson(file, limit) {
  if (await fs.realpath(file) !== file) return null;
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) return null;
    const data = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < data.length) {
      const { bytesRead } = await handle.read(data, total, data.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    return total === stat.size ? JSON.parse(data.toString('utf8', 0, total)) : null;
  } finally { await handle.close(); }
}

function installationSlot(file) {
  if (!isText(file) || !path.isAbsolute(file) || path.normalize(file) !== file || path.basename(file) !== 'snapshot.json') return null;
  return path.dirname(path.dirname(file));
}

async function matchesInstallation(run, store, { actorId, bindingKey, worktree, installation }) {
  const pinnedFile = run.workbench_installation;
  if (pinnedFile === undefined) return run.binding_key === bindingKey;
  const slot = installationSlot(installation);
  if (!slot || installationSlot(pinnedFile) !== slot) return false;
  if (pinnedFile === installation) return run.binding_key === bindingKey;
  const pinned = await readPrivateJson(pinnedFile, MAX_SNAPSHOT_BYTES);
  return pinned?.schema === 1 && pinned.root === worktree && pinned.id === 'feishu-defect-agent' &&
    pinned.config?.stateDir === store.root && pinned.config?.actor === actorId;
}

/** Revalidate a selected run without resuming it or changing its checkpoint. */
export async function previousRecoverableRun(store, runId, scope) {
  const { actorId, bindingKey, worktree } = scope;
  if (typeof runId !== 'string' || !RUN_ID.test(runId) || !isText(actorId) || !isText(bindingKey) ||
      !isText(worktree) || !path.isAbsolute(worktree)) return null;
  try {
    const run = await readPrivateJson(path.join(store.root, runId, 'run.json'), MAX_CHECKPOINT_BYTES);
    const repositories = run?.selection?.repositories;
    if (run?.version !== 1 || run.id !== runId || run.actor?.id !== actorId || !RECOVERABLE.has(run.status) ||
        !['repair', 'triage'].includes(run.selection?.mode) || !Array.isArray(repositories) ||
        repositories.length !== 1 || repositories[0]?.path !== worktree || !isText(repositories[0]?.branch)) return null;
    return await matchesInstallation(run, store, scope) ? run : null;
  } catch { return null; }
}

export async function recentRecoverableRuns(store, scope) {
  const candidates = [];
  for (const { runId } of await rankedCheckpoints(store)) {
    const run = await previousRecoverableRun(store, runId, scope);
    if (!run) continue;
    candidates.push({ run_id: run.id, status: run.status, mode: run.selection.mode,
      branch: run.selection.repositories[0].branch, ...(Number.isSafeInteger(run.created_at) ? { created_at: run.created_at } : {}) });
    if (candidates.length === MAX_CANDIDATES) break;
  }
  return candidates;
}
