import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const sessionPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const chunkSize = 64 * 1024;
const goalRecordType = Buffer.from('"goal_status"');

function queryError() {
  return Object.assign(new Error('无法核验当前 Claude Code 会话的原生 Goal。'), { code: 'CLAUDE_GOAL_QUERY_FAILED' });
}

function isWithin(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function existingFile(file) {
  try { return await fs.lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function transcriptPath(sessionId, worktree) {
  const config = process.env.CLAUDE_CONFIG_DIR;
  const projects = await fs.realpath(path.join(config || path.join(os.homedir(), '.claude'), 'projects'));
  const customName = config && process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  const fileName = sessionId + '.jsonl';
  if (customName) {
    if (customName !== path.basename(customName) || ['.', '..'].includes(customName)) throw queryError();
    return path.join(projects, customName, fileName);
  }
  const directories = new Set([process.cwd(), worktree].filter(Boolean));
  for (const directory of directories) {
    const name = directory.replace(/[^a-zA-Z0-9]/g, '-');
    const file = path.join(projects, name, fileName);
    if (name.length <= 200 && await existingFile(file)) return file;
  }

  // 启动目录可能与当前 Bash 目录不同，或 Claude 已对长目录名进行截断。
  // 降级时只查找当前会话的精确文件名，遇到重复会话时保留原运行。
  let found;
  const entries = await fs.opendir(projects);
  for await (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(projects, entry.name, fileName);
    if (!await existingFile(file)) continue;
    if (found) throw queryError();
    found = file;
  }
  if (!found) throw queryError();
  return found;
}

async function* transcriptLines(file, size) {
  let suffix = Buffer.alloc(0);
  let complete = false;
  for (let offset = size; offset > 0;) {
    const length = Math.min(offset, chunkSize);
    offset -= length;
    const chunk = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(chunk, 0, length, offset);
    if (bytesRead !== length) throw queryError();
    let end = chunk.length;
    for (let newline; end > 0 && (newline = chunk.lastIndexOf(10, end - 1)) >= 0; end = newline) {
      const part = chunk.subarray(newline + 1, end);
      if (complete && suffix && part.length + suffix.length <= chunkSize) yield Buffer.concat([part, suffix]);
      suffix = Buffer.alloc(0);
      complete = true;
    }
    suffix = suffix && end + suffix.length <= chunkSize ? Buffer.concat([chunk.subarray(0, end), suffix]) : null;
  }
  if (complete && suffix?.length) yield suffix;
}

async function readGoal(file, size, sessionId, worktree) {
  let closed;
  for await (const line of transcriptLines(file, size)) {
    if (!line.includes(goalRecordType)) continue;
    const record = JSON.parse(line.toString('utf8'));
    if (record.type !== 'attachment' || record.attachment?.type !== 'goal_status' || record.isSidechain !== false) continue;
    if (record.sessionId !== sessionId || !sessionPattern.test(record.uuid ?? '') ||
        typeof record.cwd !== 'string' || !path.isAbsolute(record.cwd) ||
        (worktree && !isWithin(worktree, record.cwd))) throw queryError();

    const { condition, met, sentinel, failed } = record.attachment;
    if (typeof condition !== 'string' || !condition.trim() || condition.length > 4_000 ||
        typeof met !== 'boolean') throw queryError();
    if (met || failed === true) {
      closed ??= condition;
      continue;
    }
    if (sentinel !== true) continue;
    if (closed !== undefined && closed !== condition) throw queryError();
    return { threadId: sessionId, nativeId: record.uuid, objective: condition, status: closed ? 'complete' : 'active' };
  }
  return null;
}

/** 只读 Claude Code 当前会话自己的 Goal 激活和结束记录。 */
export async function readClaudeGoal({ worktree } = {}) {
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
  if (!sessionPattern.test(sessionId ?? '')) throw queryError();
  try {
    const file = await transcriptPath(sessionId, worktree);
    if (await fs.realpath(file) !== file) throw queryError();
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const handle = await fs.open(file, flags);
    try {
      const info = await handle.stat();
      if (!info.isFile() || (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
          (info.mode & 0o022)) throw queryError();
      return await readGoal(handle, info.size, sessionId, worktree);
    } finally {
      await handle.close();
    }
  } catch {
    throw queryError();
  }
}
