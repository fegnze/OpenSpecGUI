'use strict';

const { spawn } = require('node:child_process');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { findCli } = require('./local-cli');

const tools = new Map([
    ['meegle', { executable: 'meegle', package: '@lark-project/meegle' }],
    ['feishu', { executable: 'lark-cli', package: '@larksuite/cli' }]
]);
const running = new Map();
const failed = new Set();
const shutdown = new AbortController();
let installQueue = Promise.resolve();
const permissions = /\b(?:EACCES|EPERM|EROFS)\b/;
const probeTimeout = 15_000;
const installTimeout = 300_000;

function run(cli, args, { home, timeout }) {
    return new Promise(resolve => {
        if (shutdown.signal.aborted) { resolve({ code: null, stdout: '', stderr: '' }); return; }
        const env = { HOME: home, PATH: cli.dirs.join(path.delimiter), CI: 'true', MEEGLE_NO_UPDATE_CHECK: '1', MEEGLE_TELEMETRY: 'disabled' };
        for (const key of ['USER', 'LOGNAME', 'LANG', 'LC_CTYPE', 'TMPDIR', 'SYSTEMROOT', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
            'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'NPM_CONFIG_PREFIX']) {
            if (process.env[key]) { env[key] = process.env[key]; }
        }
        const grouped = process.platform !== 'win32';
        const child = spawn(cli.file, args, { cwd: home, env, shell: false, windowsHide: true,
            detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const stop = () => {
            try { if (grouped && child.pid) { process.kill(-child.pid, 'SIGKILL'); } else { child.kill('SIGKILL'); } }
            catch { /* 已结束。 */ }
        };
        const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
        timer.unref();
        shutdown.signal.addEventListener('abort', stop, { once: true });
        const clean = () => { clearTimeout(timer); shutdown.signal.removeEventListener('abort', stop); };
        child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-8192); });
        child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
        child.once('error', error => { clean(); resolve({ code: null, stdout: '', stderr: error.code || '' }); });
        child.once('close', code => { clean(); resolve({ code, stdout, stderr, timedOut }); });
    });
}

async function writableDirectory(directory) {
    let candidate = directory;
    for (;;) {
        try {
            if (!(await fs.stat(candidate)).isDirectory()) { return false; }
            await fs.access(candidate, constants.W_OK | constants.X_OK);
            return true;
        } catch (error) {
            const parent = path.dirname(candidate);
            if (error.code !== 'ENOENT' || parent === candidate) { return false; }
            candidate = parent;
        }
    }
}

async function performInstall(tool, { home = os.homedir(), find = findCli, execute = run } = {}) {
    if (shutdown.signal.aborted) { throw new Error('工作台正在退出'); }
    const probe = (cli, args) => execute(cli, args, { home, timeout: probeTimeout });
    async function available(cli) {
        if (!cli) { return false; }
        const result = await probe(cli, ['--version']);
        return result.code === 0 && !result.timedOut && Boolean((result.stdout + result.stderr).trim());
    }
    const existing = await find(tool.executable, { home }) || await find(tool.executable, { home, allowIncomplete: true });
    if (await available(existing)) { return { installed: false }; }
    const npm = await find('npm', { home });
    if (!npm) { throw new Error('未找到 npm。请先安装 Node.js，然后重试。'); }

    const reported = await probe(npm, ['prefix', '--global']);
    const defaultPrefix = reported.stdout.trim();
    const userPrefix = path.join(home, '.local');
    let prefix = userPrefix;
    if (!existing && reported.code === 0 && path.isAbsolute(defaultPrefix) && npm.dirs.includes(path.join(defaultPrefix, 'bin'))) {
        const writable = await Promise.all(['bin', 'lib/node_modules'].map(dir => writableDirectory(path.join(defaultPrefix, dir))));
        if (writable.every(Boolean)) { prefix = defaultPrefix; }
    }
    const install = destination => execute(npm, ['install', '--global', '--prefix', destination, '--registry=https://registry.npmjs.org/',
        '--no-audit', '--no-fund', '--ignore-scripts=false', tool.package], { home, timeout: installTimeout });
    let result = await install(prefix);
    if (!result.timedOut && result.code !== 0 && prefix !== userPrefix && permissions.test(result.stdout + result.stderr)) {
        result = await install(userPrefix);
    }
    if (result.timedOut) { throw new Error('安装超时。请检查网络后重试。'); }
    if (result.code !== 0) {
        if (permissions.test(result.stdout + result.stderr)) { throw new Error('安装目录没有写入权限。请检查本机用户目录权限后重试。'); }
        if (/\bEEXIST\b/.test(result.stdout + result.stderr)) { throw new Error('安装目录已有同名 CLI 文件。请处理文件冲突后重试。'); }
        throw new Error('下载或安装 CLI 失败。请检查网络和 Node.js 环境后重试。');
    }
    if (!await available(await find(tool.executable, { home }))) { throw new Error('安装后无法启动 CLI。请重试安装。'); }
    return { installed: true };
}

function installDefectCli(provider, options) {
    const tool = tools.get(provider);
    if (!tool) { return Promise.reject(new Error('不支持的安装目标')); }
    if (running.has(provider)) { return running.get(provider); }
    const job = installQueue.then(() => performInstall(tool, options)).then(result => {
        failed.delete(provider);
        return result;
    }, error => {
        failed.add(provider);
        throw error;
    }).finally(() => running.delete(provider));
    installQueue = job.catch(() => {});
    running.set(provider, job);
    return job;
}

const isDefectCliInstalling = provider => running.has(provider);
const isDefectCliInstallFailed = provider => failed.has(provider);
const stopDefectCliInstallations = () => shutdown.abort();

module.exports = { installDefectCli, isDefectCliInstalling, isDefectCliInstallFailed, stopDefectCliInstallations };
