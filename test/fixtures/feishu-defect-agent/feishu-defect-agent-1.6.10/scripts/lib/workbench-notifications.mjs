import path from 'node:path';
import fs from 'node:fs/promises';
import { command, digest, Fault } from './io.mjs';

function unavailable() {
  return new Fault('NOTIFICATION_WORKBENCH_UNAVAILABLE', '工作台无法处理通知应用请求，请检查当前工作树和宿主的绑定及本机应用配置。');
}

function validAppId(value) {
  return typeof value === 'string' && /^cli_[A-Za-z0-9]{1,64}$/.test(value);
}

/** 工作台验证宿主和版本并代发飞书请求，每次调用都在当前 Git 工作树根执行。 */
export async function managedNotifications(scope, runCommand = command) {
  const runner = path.join(scope.dataDir, 'host-integration', 'bin', 'workbench-hook');
  const project = path.join(scope.dataDir, 'capability-projects', digest(scope.checkoutRoot));
  const call = async (input) => {
    try {
      const result = await runCommand([runner, '--defect-app', scope.host], {
        cwd: scope.checkoutRoot,
        input: { ...input, versionDigest: scope.versionDigest },
        timeoutMs: 65_000,
        maxBytes: 1024 * 1024,
      });
      const response = JSON.parse(result.stdout);
      if (result.code !== 0 || !response || typeof response !== 'object' || Array.isArray(response) || response.error) {
        throw unavailable();
      }
      return response;
    } catch (error) {
      if (input.action === 'status' && error.code === 'COMMAND_UNAVAILABLE' && error.details?.system_code === 'ENOENT') {
        for (const directory of ['shared', scope.host]) {
          const record = path.join(project, directory, 'feishu-defect-notifications.enc');
          try { await fs.lstat(record); }
          catch (failure) {
            if (failure.code === 'ENOENT') continue;
          }
          throw unavailable();
        }
        return { configured: false };
      }
      throw unavailable();
    }
  };

  const status = await call({ action: 'status' });
  if (status.configured === false) return null;
  if (status.configured !== true || !validAppId(status.appId)) throw unavailable();

  const appId = status.appId;
  const fetch = async (url, { method = 'GET', body, signal } = {}) => {
    signal?.throwIfAborted();
    const result = await call({ action: 'request', appId, url, method, ...(body === undefined ? {} : { body }) });
    if (!Number.isSafeInteger(result.status) || result.status < 100 || result.status > 599 ||
        !result.body || typeof result.body !== 'object' || Array.isArray(result.body)) throw unavailable();
    return { ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.body };
  };
  return { appId, fetch };
}
