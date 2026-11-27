'use strict';

const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual, promisify } = require('node:util');
const { valid, gte } = require('semver');
const { ENDPOINT } = require('./cv-mcp-connection');
const { HostLauncher } = require('./host-launcher');
const { findCli } = require('./local-cli');
const { readJson, resolveConfigDirectory, writeJson } = require('./local-config');

const exec = promisify(execFile);
const serverName = 'cv-test1';
const configLimit = 16 * 1024 * 1024;
const cliMissing = '未找到 Claude Code，请安装后重新接入。';
const minimumVersion = '2.1.85';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const registrationError = message => Object.assign(new Error(message), { code: 'CV_CLAUDE_REGISTRATION_ERROR' });

async function readClaudeConfig(file) {
    let handle;
    try {
        handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        const info = await handle.stat();
        if (!info.isFile() || info.size > configLimit) { throw new Error(); }
        const buffer = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) { break; }
            length += bytesRead;
        }
        if (length !== info.size) { throw new Error(); }
        const config = JSON.parse(buffer.toString('utf8', 0, length).replace(/^\uFEFF/, ''));
        if (!isObject(config) || (config.projects !== undefined && !isObject(config.projects))) { throw new Error(); }
        return config;
    } catch (error) {
        if (error.code === 'ENOENT') { return {}; }
        throw registrationError('无法读取 Claude Code 的本机配置，请检查配置文件后重试。');
    } finally {
        await handle?.close();
    }
}

function runClaude(cli, args, options, input) {
    return new Promise(resolve => {
        const child = spawn(cli.file, args, { ...options, shell: false, windowsHide: true, timeout: 15_000,
            killSignal: 'SIGKILL', stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'] });
        child.once('error', () => resolve());
        child.once('close', () => resolve());
        if (child.stdin) {
            child.stdin.on('error', () => {});
            child.stdin.end(input);
        }
    });
}

/** Claude Code 从 2.1.85 起给 headersHelper 提供 MCP 服务名和 URL。 */
async function requireSupportedClaude({ cli, env }) {
    let version;
    try {
        const { stdout } = await exec(cli.file, ['--version'], {
            cwd: env.HOME, env, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024
        });
        const reported = /^(\S+) \(Claude Code\)$/.exec(stdout.trim())?.[1];
        version = reported && valid(reported);
    } catch { /* 版本命令的输出可能包含本机信息。 */ }
    if (!version) { throw registrationError('无法检测 Claude Code 版本，请检查宿主安装后重试。'); }
    if (!gte(version, minimumVersion)) {
        throw registrationError('请将 Claude Code 更新到 ' + minimumVersion + ' 或更高版本后重新接入。');
    }
}

/** Claude Code 将同一 Git 仓库的各个工作树记录在主工作树名下。 */
async function projectKey(root, env) {
    let output;
    try {
        ({ stdout: output } = await exec('git', ['worktree', 'list', '--porcelain', '-z'],
            { cwd: root, env, timeout: 5000, killSignal: 'SIGKILL' }));
    } catch {
        return root;
    }
    const first = output.split('\0', 1)[0];
    if (!first.startsWith('worktree ')) { return root; }
    return fs.realpath(first.slice('worktree '.length)).catch(() => root);
}

class CvClaudeRegistration {
    constructor({ userDataPath, home = os.homedir(), env = process.env, baseDirs, launcher = new HostLauncher(userDataPath) }) {
        this.home = home;
        this.env = env;
        this.baseDirs = baseDirs;
        this.launcher = launcher;
        this.directory = path.join(userDataPath, 'host-integration', 'cv-mcp');
        this.queue = Promise.resolve();
    }

    enqueue(work) {
        const result = this.queue.then(work);
        this.queue = result.catch(() => {});
        return result;
    }

    async context({ root }) {
        if (typeof root !== 'string' || !path.isAbsolute(root) || await fs.realpath(root).catch(() => null) !== root) {
            throw registrationError('当前工作树路径已变化，请重新选择项目。');
        }
        const cli = await findCli('claude', { home: this.home, baseDirs: this.baseDirs });
        const env = { HOME: this.home, PATH: (cli?.dirs || ['/usr/bin', '/bin']).join(path.delimiter), LANG: 'C', DISABLE_AUTOUPDATER: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
        for (const key of ['TMPDIR', 'SYSTEMROOT']) {
            if (this.env[key]) { env[key] = this.env[key]; }
        }
        let configFile = path.join(this.home, '.claude.json');
        if (this.env.CLAUDE_CONFIG_DIR) {
            if (!path.isAbsolute(this.env.CLAUDE_CONFIG_DIR)) { throw registrationError('无法确定 Claude Code 的本机配置目录。'); }
            env.CLAUDE_CONFIG_DIR = await resolveConfigDirectory(this.env.CLAUDE_CONFIG_DIR);
            configFile = path.join(env.CLAUDE_CONFIG_DIR, '.claude.json');
        }
        const owner = await projectKey(root, env);
        const fileKey = createHash('sha256').update(JSON.stringify([configFile, owner])).digest('hex');
        return { root, cli, env, configFile, owner, references: path.join(this.directory, fileKey + '.json') };
    }

    entry() {
        const runner = this.launcher.file;
        if (!path.isAbsolute(runner) || /[\0\r\n]/.test(runner)) {
            throw registrationError('无法确定工作台的 MCP 工具入口。');
        }
        return { type: 'http', url: ENDPOINT, headersHelper: "'" + runner.replace(/'/g, "'\\''") + "' --cv-headers claude" };
    }

    async inspect(ctx) {
        const config = await readClaudeConfig(ctx.configFile);
        const project = config.projects?.[ctx.owner];
        if (project !== undefined && (!isObject(project) || (project.mcpServers !== undefined && !isObject(project.mcpServers)))) {
            throw registrationError('Claude Code 的本机项目配置格式无效。');
        }
        const servers = project?.mcpServers;
        if (servers && Object.hasOwn(servers, serverName)) {
            return isDeepStrictEqual(servers[serverName], this.entry()) ? 'managed' : 'conflict';
        }
        return 'missing';
    }

    async references(ctx) {
        const roots = await readJson(ctx.references, []);
        if (!Array.isArray(roots) || !roots.every(root => typeof root === 'string' && path.isAbsolute(root))) {
            throw registrationError('无法读取工作台的 Claude Code 接入记录。');
        }
        return roots;
    }

    async state(ctx) {
        if (!ctx.cli) { return { state: 'unavailable', configured: false, message: cliMissing }; }
        const entry = await this.inspect(ctx);
        if (entry === 'conflict') {
            return { state: 'conflict', configured: false, message: 'Claude Code 已有同名 MCP，请在宿主中移除旧登记后重新接入。' };
        }
        const launcher = await this.launcher.state();
        if (launcher === 'conflict') {
            return { state: 'conflict', configured: false, message: '工作台的工具入口已被外部修改，请在宿主接入页检查。' };
        }
        const registered = entry === 'managed' && (await this.references(ctx)).includes(ctx.root);
        if (registered && launcher !== 'ready') {
            return { state: 'missing', configured: false, message: '重新接入可恢复工作台的 MCP 工具入口。' };
        }
        const configured = registered && launcher === 'ready';
        return { state: configured ? 'configured' : 'missing', configured };
    }

    async status(ctx) {
        try { return await this.state(await this.context(ctx)); }
        catch (error) {
            return { state: 'unavailable', configured: false, message: error.code === 'CV_CLAUDE_REGISTRATION_ERROR'
                ? error.message : '无法检测 Claude Code 的本机接入状态，请检查配置后重试。' };
        }
    }

    install(input, checkBinding = async () => {}) {
        return this.enqueue(async () => {
            const ctx = await this.context(input);
            await checkBinding();
            const status = await this.state(ctx);
            if (status.state === 'conflict' || status.state === 'unavailable') { throw registrationError(status.message); }
            await requireSupportedClaude(ctx);
            if (status.configured) { return status; }
            const roots = await this.references(ctx);
            try { await this.launcher.install(); }
            catch { throw registrationError('无法启动工作台的 MCP 工具入口，请重新检测宿主后重试。'); }
            await checkBinding();
            const observed = await this.inspect(ctx);
            if (observed === 'conflict') { throw registrationError('Claude Code 的同名 MCP 登记已变化，请重新检测。'); }
            const newReference = !roots.includes(ctx.root);
            // 先记录正在登记的工作树，进程中断后仍能识别并移除已写入宿主的条目。
            if (newReference) { await writeJson(ctx.references, [...roots, ctx.root]); }
            if (observed === 'missing') {
                await runClaude(ctx.cli, ['mcp', 'add-json', '--scope', 'local', serverName, '-'],
                    { cwd: ctx.root, env: ctx.env }, JSON.stringify(this.entry()));
                if (await this.inspect(ctx) !== 'managed') {
                    if (newReference) { await writeJson(ctx.references, roots); }
                    throw registrationError('Claude Code 未完成 MCP 登记，请检查宿主版本和本机配置后重试。');
                }
            }
            return this.state(ctx);
        });
    }

    remove(input, checkBinding = async () => {}) {
        return this.enqueue(async () => {
            const ctx = await this.context(input);
            const roots = await this.references(ctx);
            const keep = roots.filter(root => root !== ctx.root);
            await checkBinding();
            const referenced = keep.length !== roots.length;
            if (ctx.cli && referenced && !keep.length && await this.inspect(ctx) === 'managed') {
                await runClaude(ctx.cli, ['mcp', 'remove', '--scope', 'local', serverName], { cwd: ctx.root, env: ctx.env });
                if (await this.inspect(ctx) === 'managed') {
                    throw registrationError('Claude Code 未完成 MCP 解绑，请重试。');
                }
            }
            if (referenced) { await writeJson(ctx.references, keep); }
            return this.state(ctx);
        });
    }
}

module.exports = { CvClaudeRegistration };
