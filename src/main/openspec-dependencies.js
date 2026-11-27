'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const semver = require('semver');
const { findCli } = require('./local-cli');
const defaultBaseline = require('../core/openspec-baseline');
const { openspecAgentPrompt } = require('./openspec-agent-prompt');

const packageName = defaultBaseline.packageName;
const packageDirectory = 'node_modules/' + packageName;
const defaultBins = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
const permissions = /\b(?:EACCES|EPERM|EROFS)\b/;

async function readJson(file) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') { return null; }
        throw new Error('无法读取 ' + path.basename(file));
    }
}

function declaration(manifest) {
    return manifest?.dependencies?.[packageName] ?? manifest?.devDependencies?.[packageName];
}

async function exists(file) {
    return fs.access(file).then(() => true, () => false);
}

/** 读取项目自带的 OpenSpec 接入：锁定依赖和仓库内官方 Skills/commands 都属于待迁移状态。 */
async function readProject(root) {
    const [manifest, lock] = await Promise.all(
        ['package.json', 'package-lock.json'].map(name => readJson(path.join(root, name)))
    );
    const declared = declaration(manifest);
    const entry = lock?.packages?.[packageDirectory] ?? lock?.dependencies?.[packageName];
    const locked = semver.valid(entry?.version) || null;
    const exact = typeof declared === 'string' && semver.valid(declared) === declared ? declared : null;
    const candidates = [];
    for (const directory of ['.claude/skills', '.agents/skills', '.codex/skills']) {
        const names = await fs.readdir(path.join(root, directory)).catch(() => []);
        names.filter(name => /^openspec(?:-|$)/.test(name)).forEach(name => candidates.push(directory + '/' + name));
    }
    if (await exists(path.join(root, '.claude', 'commands', 'opsx'))) { candidates.push('.claude/commands/opsx'); }
    // .agents/skills 常链接到 .claude/skills，按实际位置去重，只统计仓库内文件。
    const files = new Map();
    for (const relative of candidates) {
        const real = await fs.realpath(path.join(root, relative)).catch(() => null);
        if (real && inside(root, real) && !files.has(real)) { files.set(real, relative); }
    }
    const legacy = Boolean(declared) || files.size > 0;
    const otherLocks = [];
    for (const name of ['yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock']) {
        if (await exists(path.join(root, name))) { otherLocks.push(name); }
    }
    return {
        declared: Boolean(declared), npmLock: Boolean(lock), otherLocks,
        project: { status: legacy ? 'legacy' : 'managed', version: declared ? locked || exact : null,
            files: [...files.values()].sort() },
        initialized: await exists(path.join(root, 'openspec', 'config.yaml')),
        nodeRange: locked ? semver.validRange(entry.engines?.node) : null
    };
}

async function skillStatus(home, baseline) {
    let lock = null;
    try { lock = await readJson(path.join(home, '.agents', '.skill-lock.json')); } catch { lock = null; }
    const entries = lock?.skills && typeof lock.skills === 'object' ? lock.skills : {};
    const versions = baseline.skills.map(name => {
        const ref = entries[name]?.ref;
        return typeof ref === 'string' ? semver.valid(ref.replace(/^v/, '')) : null;
    });
    const present = await Promise.all(baseline.skills.map(name => exists(path.join(home, '.agents', 'skills', name, 'SKILL.md'))));
    // Claude Code 只读取自己的用户目录，官方安装会在其中放置指向通用目录的链接。
    const claudeLinked = !(await exists(path.join(home, '.claude'))) ||
        await exists(path.join(home, '.claude', 'skills', 'openspec', 'SKILL.md'));
    const version = versions.find(Boolean) || null;
    if (!present.some(Boolean) && !version) { return { status: 'missing', version: null }; }
    if (version && versions.some(found => found && found !== baseline.version)) { return { status: 'mismatch', version }; }
    if (present.every(Boolean) && versions.every(found => found === baseline.version) && claudeLinked) {
        return { status: 'ready', version };
    }
    return { status: 'incomplete', version };
}

function execute(cli, args, { home, timeout, signal, cwd }) {
    return new Promise(resolve => {
        const env = { ...process.env, HOME: home, PATH: cli.dirs.join(path.delimiter), CI: 'true',
            OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1' };
        delete env.NODE_OPTIONS;
        execFile(cli.file, args, { cwd: cwd || home, env, timeout, signal, windowsHide: true, maxBuffer: 256 * 1024 },
            (error, stdout, stderr) => resolve({
                code: error ? error.code || 1 : 0, stdout: stdout || '', stderr: stderr || '',
                timedOut: Boolean(error?.killed && error.code !== 'ABORT_ERR')
            }));
    });
}

function inside(root, child) {
    const relative = path.relative(root, child);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function resolvedPath(file) {
    try { return await fs.realpath(file); }
    catch (error) {
        const parent = path.dirname(file);
        if (error.code !== 'ENOENT' || parent === file) { throw error; }
        const link = await fs.readlink(file).catch(() => null);
        if (link) { return resolvedPath(path.resolve(parent, link)); }
        return path.join(await resolvedPath(parent), path.basename(file));
    }
}

function pathDirectories(value) {
    return (value || '').split(path.delimiter).filter(directory => path.isAbsolute(directory)).map(directory => path.normalize(directory));
}

async function projectStatus(root, expectedVersion) {
    if (!expectedVersion) { return null; }
    try {
        const directory = path.join(root, packageDirectory);
        const manifest = await readJson(path.join(directory, 'package.json'));
        if (!manifest) { return { status: 'missing', version: null }; }
        const version = semver.valid(manifest.version);
        const executable = path.join(root, 'node_modules', '.bin', 'openspec');
        await fs.access(executable, constants.X_OK);
        if (!(await fs.stat(executable)).isFile() || !inside(await fs.realpath(directory), await fs.realpath(executable)) || !version) {
            return { status: 'unavailable', version };
        }
        return { status: version === expectedVersion ? 'ready' : 'mismatch', version,
            nodeRange: semver.validRange(manifest.engines?.node) };
    } catch (error) {
        return { status: error.code === 'ENOENT' ? 'missing' : 'unavailable', version: null };
    }
}

const missing = () => ({ status: 'missing', version: null });

class OpenSpecDependencies {
    constructor({ home = os.homedir(), pathValue, find = findCli, execute: run = execute, baseline = defaultBaseline } = {}) {
        this.home = home;
        this.baseline = baseline;
        this.pathValue = pathValue;
        this.find = find;
        this.execute = run;
        this.queue = Promise.resolve();
        this.jobs = new Map();
        this.shutdown = new AbortController();
    }

    stop() {
        this.shutdown.abort();
    }

    run(cli, args, timeout = 10_000, cwd = undefined) {
        const options = { home: this.home, timeout, signal: this.shutdown.signal };
        if (cwd) { options.cwd = cwd; }
        return this.execute(cli, args, options);
    }

    async shellDirectories(outsideProject) {
        const inherited = pathDirectories(this.pathValue ?? process.env.PATH);
        const inheritedPath = { directories: inherited, source: '本机 PATH' };
        if (this.pathValue !== undefined || process.platform !== 'darwin') { return inheritedPath; }
        // Finder only supplies the system PATH. Resolve the user's normal login shell from home.
        const shell = process.env.SHELL === '/bin/bash' ? '/bin/bash' : '/bin/zsh';
        const dirs = await outsideProject(inherited);
        const result = await this.run({ file: shell, dirs }, ['-lic', 'printf "\\n__WORKBENCH_PATH__%s\\n" "$PATH"'], 3_000);
        const shellPath = result.code === 0 && result.stdout.split('\n').find(line => line.startsWith('__WORKBENCH_PATH__'));
        return shellPath ? { directories: pathDirectories(shellPath.slice('__WORKBENCH_PATH__'.length)), source: '登录 shell 的 PATH' } : inheritedPath;
    }

    async inspect(root) {
        const rootPath = await fs.realpath(root).catch(() => root);
        const version = this.baseline.version;
        const { project, initialized, nodeRange, declared, npmLock, otherLocks } = await readProject(rootPath);
        const legacy = project.status === 'legacy';
        const outside = async file => !inside(rootPath, file) &&
            !inside(rootPath, await resolvedPath(file).catch(() => rootPath));
        const outsideProject = async dirs => {
            const allowed = await Promise.all(dirs.map(outside));
            return dirs.filter((_, index) => allowed[index]);
        };
        const { directories, source: pathSource } = await this.shellDirectories(outsideProject);
        const searchDirs = await outsideProject(directories);
        const baseDirs = [...new Set([...searchDirs, ...defaultBins])];
        const find = async (name, accept, fallbackDirs = []) => {
            const found = await this.find(name, {
                home: this.home, baseDirs, fallbackDirs,
                accept: async file => await outside(file) && await outside(path.dirname(file)) && (!accept || await accept(file))
            });
            return found && { ...found, dirs: await outsideProject(found.dirs) };
        };
        const pathEntry = file => searchDirs.includes(path.dirname(file));
        const [nodeCli, npmFound, activeCli, projectCli, skills] = await Promise.all([
            find('node'), find('npm'), find('openspec', pathEntry), projectStatus(rootPath, project.version),
            skillStatus(this.home, this.baseline)
        ]);
        const runtimeDirs = nodeCli ? [path.dirname(nodeCli.file)] : [];
        const npmCli = npmFound && { ...npmFound, dirs: [...new Set([...runtimeDirs, ...npmFound.dirs])] };
        const probe = async cli => {
            if (!cli) { return missing(); }
            const result = await this.run(cli, ['--version']);
            const foundVersion = result.code === 0 ? semver.valid(result.stdout.trim()) : null;
            return { status: foundVersion ? 'ready' : 'unavailable', version: foundVersion };
        };
        const [node, npm, active] = await Promise.all([
            probe(nodeCli), probe(npmCli), probe(activeCli && { ...activeCli, dirs: searchDirs })
        ]);
        // 项目仍锁定旧版时其本地 CLI 也需能运行，取两者中更严格的 Node 要求。
        node.required = this.baseline.node;
        const legacyRange = nodeRange || projectCli?.nodeRange;
        if (legacyRange && semver.validRange(legacyRange) && semver.minVersion(legacyRange) &&
            semver.gt(semver.minVersion(legacyRange), semver.minVersion(this.baseline.node))) { node.required = legacyRange; }
        if (projectCli) { delete projectCli.nodeRange; }
        if (node.version && node.required && !semver.satisfies(node.version, node.required)) { node.status = 'mismatch'; }
        const cli = { ...active, path: activeCli?.file || null };
        let alternate = null;
        let npmPrefix = null;
        const canUsePrefix = async prefix => path.isAbsolute(prefix) &&
            (await Promise.all(['', 'bin', 'lib/' + packageDirectory].map(entry => outside(path.join(prefix, entry))))).every(Boolean);
        const userPrefix = path.join(this.home, '.local');
        if (active.version && active.version !== version) { cli.status = 'mismatch'; }
        if (cli.status !== 'ready') {
            if (npm.status === 'ready') {
                const reported = await this.run(npmCli, ['prefix', '--global']);
                const requested = reported.stdout.trim();
                if (reported.code === 0 && await canUsePrefix(requested)) {
                    npmPrefix = requested;
                }
            }
            alternate = await find('openspec', async file => {
                if (pathEntry(file)) { return false; }
                const found = await probe({ file, dirs: await outsideProject([path.dirname(file), ...runtimeDirs, ...baseDirs]) });
                return found.version === version;
            }, npmPrefix ? [path.join(npmPrefix, 'bin')] : []);
            if (alternate) {
                cli.status = 'path-required';
                cli.version = version;
                cli.path = alternate.file;
            }
        }
        const toolsReady = node.status === 'ready' && npm.status === 'ready';
        const ready = toolsReady && cli.status === 'ready' && skills.status === 'ready' && !legacy && initialized;
        const needsCli = cli.status !== 'ready';
        const fallbackPrefix = needsCli && await canUsePrefix(userPrefix) ? userPrefix : null;
        const canInstallCli = needsCli && !alternate && Boolean(npmPrefix || fallbackPrefix);
        // 仓库改动计划：迁移项目自带的接入，或初始化尚未接入 OpenSpec 的项目。执行前需成员确认指纹。
        const changes = [];
        project.files.forEach(file => changes.push({ kind: 'remove', path: file, text: '删除仓库内的官方生成文件 ' + file }));
        if (declared) {
            changes.push({ kind: 'dependency', text: '从 package.json 移除 ' + packageName + (npmLock ? '，同步 package-lock.json' : '') +
                (otherLocks.length ? '（' + otherLocks.join('、') + ' 需用项目的包管理器同步）' : '') + '，并清理 node_modules 中的旧 CLI' });
        }
        if (!initialized) { changes.push({ kind: 'init', text: '用官方 openspec init 创建 openspec/ 目录和 config.yaml' }); }
        const repoPlan = changes.length ? { kind: legacy ? 'migrate' : 'init', changes,
            fingerprint: createHash('sha256').update(JSON.stringify([rootPath, changes])).digest('hex') } : null;
        const cliUsable = cli.status === 'ready' || canInstallCli;
        const canInstallSkills = cliUsable && (skills.status !== 'ready' || Boolean(repoPlan));
        const canInstall = !ready && toolsReady && (canInstallCli || canInstallSkills) && !this.shutdown.signal.aborted;
        let message = '';
        if (node.status !== 'ready') {
            message = node.required ? '请先准备可用的 Node.js（' + node.required + '），然后重新检查。' : '请先准备可用的 Node.js，然后重新检查。';
        } else if (npm.status !== 'ready') {
            message = '请先修复 npm，再安装 OpenSpec。';
        } else if (alternate) {
            message = '已找到 OpenSpec ' + version + '。请将 ' + path.dirname(alternate.file) + ' 加到 ' + pathSource + ' 前部后重新检查。';
        } else if (needsCli && !canInstallCli) {
            message = '未找到项目目录之外的 OpenSpec 安装位置。';
        } else if (repoPlan?.kind === 'migrate') {
            message = '项目仍自带 OpenSpec ' + (project.version || '') + ' 接入。一键迁移会改为工作台统一的 ' + version +
                ' 全局接入，确认后修改仓库，完成后请审阅并提交。';
        } else if (repoPlan) {
            message = '项目尚未初始化 OpenSpec。一键接入会初始化项目并安装 ' + version + ' 的 CLI 和全局 Skills。';
        } else if (canInstallCli && cli.version) {
            message = pathSource + ' 中的 OpenSpec 为 ' + cli.version + '。一键升级会更新为团队基线 ' + version + '，并安装全局 Skills。';
        } else if (!ready) {
            message = needsCli ? pathSource + ' 需要 OpenSpec ' + version + '。' :
                skills.version ? '全局 Skills 为 ' + skills.version + '，一键升级会更新为 ' + version + '。' : '需要安装 OpenSpec ' + version + ' 的全局 Skills。';
        }
        const upgrade = !repoPlan && ((cli.version && cli.status === 'mismatch') || skills.status === 'mismatch');
        const action = repoPlan ? repoPlan.kind : upgrade ? 'upgrade' : 'install';
        const runner = cli.status === 'ready' && activeCli ? { file: activeCli.file, dirs: [...new Set([...runtimeDirs, ...searchDirs])] } : null;
        return { snapshot: { version, node, npm, cli, skills, project, projectCli, ready, canInstall, action, repoPlan, message, pathSource },
            npmCli, npmPrefix, fallbackPrefix, runner, runtimeDirs, canInstallCli, canInstallSkills, declared, npmLock, rootPath };
    }

    async inspectOrReport(root) {
        try {
            return await this.inspect(root);
        } catch (error) {
            return { snapshot: { version: this.baseline.version, node: { status: 'unavailable', version: null, required: null },
                npm: { status: 'unavailable', version: null }, cli: { status: 'unavailable', version: null, path: null },
                skills: { status: 'unavailable', version: null }, project: { status: 'unavailable', version: null, files: [] },
                projectCli: null, ready: false, canInstall: false, action: 'install', repoPlan: null, message: error.message } };
        }
    }

    withPrompt(root, snapshot) {
        return { ...snapshot, agentPrompt: openspecAgentPrompt({ root, snapshot, baseline: this.baseline }) };
    }

    async check({ root }) {
        const { snapshot } = await this.inspectOrReport(root);
        return this.withPrompt(root, { ...snapshot, installing: this.jobs.has(root) });
    }

    install({ root, plan = null }) {
        if (this.jobs.has(root)) { return this.jobs.get(root); }
        const job = this.queue.then(() => this.performInstall(root, plan)).then(snapshot => this.withPrompt(root, { ...snapshot, installing: false }))
            .finally(() => this.jobs.delete(root));
        this.queue = job.catch(() => {});
        this.jobs.set(root, job);
        return job;
    }

    /** 移除项目锁定的 OpenSpec 依赖，并清理 node_modules 中残留的旧 CLI。成功时返回 null。 */
    async removeDependency(root, npmLock, npmCli) {
        if (npmLock) {
            const result = await this.run(npmCli, ['uninstall', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
                packageName], 300_000, root);
            if (result.code !== 0) { return result; }
        } else {
            const file = path.join(root, 'package.json');
            const text = await fs.readFile(file, 'utf8');
            const manifest = JSON.parse(text);
            ['dependencies', 'devDependencies'].forEach(field => { if (manifest[field]) { delete manifest[field][packageName]; } });
            const indent = /^[ \t]+(?=")/m.exec(text)?.[0] || '  ';
            await fs.writeFile(file, JSON.stringify(manifest, null, indent) + (text.endsWith('\n') ? '\n' : ''));
        }
        const directory = path.join(root, packageDirectory);
        const realDirectory = await fs.realpath(directory).catch(() => null);
        if (realDirectory && inside(root, realDirectory)) {
            const link = path.join(root, 'node_modules', '.bin', 'openspec');
            const target = await fs.realpath(link).catch(() => null);
            if (target && inside(realDirectory, target)) { await fs.rm(link, { force: true }); }
            await fs.rm(realDirectory, { recursive: true, force: true });
        }
        return null;
    }

    async performInstall(root, plan) {
        const inspected = await this.inspectOrReport(root);
        const { snapshot, npmCli, npmPrefix, fallbackPrefix } = inspected;
        if (this.shutdown.signal.aborted || !snapshot.canInstall) { return snapshot; }
        if (snapshot.repoPlan && snapshot.repoPlan.fingerprint !== plan) {
            snapshot.confirmRequired = true;
            snapshot.message = plan ? '仓库状态已变化，请重新确认改动。' : '此操作会修改仓库，请先确认改动。';
            return snapshot;
        }
        let destination = null;
        if (inspected.canInstallCli) {
            const prefix = npmPrefix || fallbackPrefix;
            const install = target => this.run(npmCli, ['install', '--global', '--prefix', target,
                '--registry=https://registry.npmjs.org/', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund',
                packageName + '@' + snapshot.version], 300_000);
            destination = prefix;
            let result = await install(destination);
            if (!this.shutdown.signal.aborted && !result.timedOut && result.code !== 0 && fallbackPrefix &&
                destination !== fallbackPrefix && permissions.test(result.stdout + result.stderr)) {
                destination = fallbackPrefix;
                result = await install(destination);
            }
            if (result.code !== 0) {
                const { snapshot: checked } = await this.inspectOrReport(root);
                if (checked.ready) { return checked; }
                checked.installFailed = true;
                if (result.timedOut) { checked.message = '安装超时。请检查网络后重试。'; }
                else if (permissions.test(result.stdout + result.stderr)) { checked.message = '安装目录不可写。请检查本机用户目录权限后重试。'; }
                else if (/\bEBADENGINE\b/.test(result.stdout + result.stderr)) { checked.message = '当前 Node.js 版本无法运行 OpenSpec ' + snapshot.version + '。'; }
                else { checked.message = 'OpenSpec 安装失败。请检查网络和 Node.js 环境后重试。'; }
                return checked;
            }
        }
        let current = await this.inspectOrReport(root);
        const repoPlan = snapshot.repoPlan;
        if (!this.shutdown.signal.aborted && current.canInstallSkills && current.runner) {
            const failed = (text, result) => {
                current.snapshot.installFailed = true;
                current.snapshot.message = text + (result ? '：' + (result.stderr || result.stdout).trim().slice(0, 300) : '');
                return current.snapshot;
            };
            if (repoPlan && current.snapshot.repoPlan?.fingerprint !== repoPlan.fingerprint) {
                current.snapshot.confirmRequired = true;
                current.snapshot.message = '仓库状态已变化，请重新确认改动。';
                return current.snapshot;
            }
            if (current.declared) {
                const removed = await this.removeDependency(current.rootPath, current.npmLock, npmCli);
                if (removed) {
                    current = await this.inspectOrReport(root);
                    return failed('移除项目的 OpenSpec 依赖失败', removed);
                }
            }
            // 官方命令把 Skills 安装到用户目录；--force 只清理仓库内未被修改的旧版生成文件。
            const args = ['init', '--scope', 'global', '--tools', this.baseline.tools.join(','), '--no-animation'];
            if (repoPlan?.kind === 'migrate') { args.push('--force'); }
            const result = await this.run(current.runner, args, 120_000, current.rootPath);
            current = await this.inspectOrReport(root);
            if (result.code !== 0 && !current.snapshot.ready) {
                return failed(result.timedOut ? '安装 OpenSpec Skills 超时，请重试' : 'OpenSpec 全局 Skills 安装失败', result.timedOut ? null : result);
            }
            if (repoPlan) {
                current.snapshot.repoChanged = true;
                const left = current.snapshot.project.files;
                current.snapshot.message = left.length
                    ? '已迁移，但这些文件被改动过，官方工具保留了它们，请手动处理：' + left.join('、') + '。'
                    : '已' + (repoPlan.kind === 'migrate' ? '迁移到工作台接入' : '接入 OpenSpec') + '。请在仓库中审阅改动并提交，其他成员拉取后在此一键安装。';
            }
        }
        const checked = current.snapshot;
        if (destination && !checked.ready && checked.cli.status !== 'ready' && checked.cli.status !== 'path-required') {
            checked.message = 'npm 已完成安装。请检查 ' + path.join(destination, 'bin') + ' 在 ' + checked.pathSource + ' 中的位置后重新检查。';
        }
        return checked;
    }
}

module.exports = { OpenSpecDependencies };
