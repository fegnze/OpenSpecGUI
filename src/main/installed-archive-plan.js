'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const entry = 'archive/installed-archive-runtime.cjs';
const sha = value => createHash('sha256').update(value).digest('hex');
const coreFiles = ['archive-plan.js', 'archive-files.js', 'archive-cli.js', 'archive-project-rules.js',
    'archive-transaction.js', 'openspec-baseline.js', 'openspec-cli.js'];
const mainFiles = ['agent-archive.js', 'archive-binding-policy.js', 'local-config.js'];

async function dependencyFiles(directory, relative) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const paths = await Promise.all(entries.map(file => {
        const source = path.join(directory, file.name);
        const target = path.join(relative, file.name);
        if (file.isDirectory()) { return dependencyFiles(source, target); }
        return file.isFile() ? [[target, source]] : [];
    }));
    return paths.flat().sort(([left], [right]) => left.localeCompare(right, 'en'));
}

/** 复用桌面归档程序，使用项目或本机已经安装的 OpenSpec CLI。 */
async function planArchiveRuntime({ id, ctx, userDataPath, command }) {
    const { resolveCommands, resolveInvocation } = require('../core/openspec-cli');
    if (!['archive-synced-specs', 'verify-changes'].includes(id)) { return null; }
    const openSpec = await fs.stat(path.join(ctx.root, 'openspec')).catch(error => {
        if (error.code !== 'ENOENT') { throw error; }
        return null;
    });
    if (!openSpec?.isDirectory()) {
        if (id === 'verify-changes') { return null; }
        throw new Error('当前工作树缺少 OpenSpec 项目目录');
    }
    let cli;
    for (const candidate of resolveCommands(ctx.root, { command })) {
        cli = await resolveInvocation(candidate);
        if (cli) { break; }
    }
    if (!cli) {
        if (id === 'verify-changes') { return null; }
        throw new Error('请先安装项目使用的 OpenSpec CLI 再接入归档规范');
    }
    const dependencyRoot = path.dirname(require.resolve('semver/package.json'));
    const files = [
        [entry, __filename],
        ...mainFiles.map(file => ['archive/main/' + file, path.join(__dirname, file)]),
        ...coreFiles.map(file => ['archive/core/' + file, path.join(__dirname, '..', 'core', file)]),
        ...await dependencyFiles(dependencyRoot, 'archive/node_modules/semver')
    ];
    const materials = await Promise.all(files.map(async ([file, source]) => {
        const bytes = await fs.readFile(source);
        return { path: file, bytes, digest: sha(bytes) };
    }));
    return {
        config: { userDataPath, projectId: ctx.projectId, cli: cli.entry, requireSyncedSpecs: id === 'archive-synced-specs' },
        dependencies: ['OpenSpec CLI'],
        files: materials.map(({ path, digest }) => ({ path, digest })),
        async stage({ directory }) {
            for (const file of materials) {
                const target = path.join(directory, file.path);
                await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
                await fs.writeFile(target, file.bytes, { mode: 0o600, flag: 'wx' });
            }
        }
    };
}

async function privateJson(file) {
    if (!path.isAbsolute(file) || await fs.realpath(file) !== file) { throw new Error('独立接入文件路径已变化'); }
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077 || info.size > 4 * 1024 * 1024) {
            throw new Error('独立接入文件无法安全读取');
        }
        return JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
}

async function worktreeRoot() {
    const cwd = await fs.realpath(process.cwd());
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
    const { stdout } = await exec('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'],
        { cwd, env, timeout: 2000, maxBuffer: 8192 });
    return fs.realpath(stdout.replace(/\r?\n$/, ''));
}

async function run(file, args) {
    if (file !== path.join(path.dirname(__dirname), 'snapshot.json')) { throw new Error('独立归档参数无效'); }
    const snapshot = await privateJson(file);
    const { root, host, id, config } = snapshot;
    if (snapshot.schema !== 1 || !['codex', 'claude', 'dsh'].includes(host) ||
        !['archive-synced-specs', 'verify-changes'].includes(id) || !path.isAbsolute(config?.cli || '') ||
        !path.isAbsolute(config.userDataPath || '') || typeof config.projectId !== 'string' ||
        config.requireSyncedSpecs !== (id === 'archive-synced-specs') || await worktreeRoot() !== root) {
        throw new Error('当前目录或配置不匹配已安装的归档规范');
    }
    const { readArchivePolicy } = require('./main/archive-binding-policy');
    async function getArchivePolicy(target) {
        const active = await privateJson(snapshot.activeFile);
        if (target !== root || active.root !== root || active.host !== host || active.id !== id ||
            active.snapshotFile !== file || active.revision !== snapshot.revision ||
            active.configRevision !== sha(JSON.stringify(config))) {
            throw new Error('归档规范接入已更新或解除，请重新打开宿主');
        }
        const current = await readArchivePolicy(config.userDataPath, root);
        return { requireSyncedSpecs: config.requireSyncedSpecs || current.requireSyncedSpecs };
    }
    await getArchivePolicy(root);
    const { archiveFromAgent } = require('./main/agent-archive');
    return archiveFromAgent({ args, project: { id: config.projectId, rootPath: root }, userDataPath: config.userDataPath,
        getArchivePolicy, cliOptions: { fixedCommand: config.cli } });
}

if (require.main === module) {
    const [file, ...args] = process.argv.slice(2);
    run(file, args).then(result => {
        process.stdout.write(JSON.stringify(result) + '\n');
        if (result.status === 'blocked') { process.exitCode = 1; }
    }, error => {
        process.stdout.write(JSON.stringify({ status: 'blocked', code: error.code || 'ARCHIVE_ERROR', message: error.message }) + '\n');
        process.exitCode = 1;
    });
}

module.exports = { planArchiveRuntime, archiveRuntimeEntry: entry };
