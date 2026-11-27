import fs from 'node:fs/promises';
import { workbenchBinding } from './workbench-binding.mjs';
import { command, Fault } from './io.mjs';

export async function currentProjectBinding(host, runId, operation) {
  const root = await command(['git', 'rev-parse', '--show-toplevel']);
  if (root.code !== 0 || !root.stdout.trim()) {
    throw new Fault('BINDING_REQUIRED', '请从工作台已绑定的 Git 工作树内运行飞书缺陷。');
  }
  const checkoutRoot = root.stdout.replace(/\r?\n$/, '');
  const local = await workbenchBinding(await fs.realpath(checkoutRoot), host, runId, operation);
  if (local) return local;
  throw new Fault('BINDING_REQUIRED', '请在工作台为当前工作树和宿主选用内置飞书缺陷 Skill。');
}
