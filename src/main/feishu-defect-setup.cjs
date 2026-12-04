'use strict';

/**
 * 飞书缺陷 Agent 的独立安装工具，随 Agent Workbench 能力包发布，由 Agent 执行。
 * 生成与旧接入方式相同结构的独立安装（agent-installations/<工作树>/<宿主>/feishu-defect-agent），
 * 并把启动工具登记到宿主。项目绑定来自随包团队模板，消息应用凭据和收件人映射沿用本机已有安装或随包映射。
 *
 * 用法：node feishu-defect-setup.cjs <inspect|install|remove> --host <codex|claude|dsh> --worktree <路径>
 *       [--skills-dir <目录>] [--app-secret-stdin]
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ID = 'feishu-defect-agent';
const SERVER = 'workbench-feishu-defect-agent';
const KIT = __dirname;
const ASSETS = path.dirname(KIT);
const SKILL = path.join(ASSETS, 'skill', ID);
const RUNTIME_FILES = ['installed-capability-runtime.cjs', 'installed-defect-startup.cjs', 'installed-credential-vault.cjs', 'local-config.js',
    'document-connections.js', 'team-capability-defaults.js', 'document-oauth-loopback.js', 'feishu-document-tools.js', 'feishu-wiki-tools.js',
    'google-drive-tools.js', 'google-drive-content-tools.js', 'google-docs-tools.js', 'defect-notification-request.js',
    'defect-notifications.js', 'feishu-defect-team-defaults.js'];
const BRIDGE_FILES = ['index.mjs', 'installed-dsh-bridge.cjs', 'installed-defect-startup.cjs', 'workbench-hook.cjs', 'installed-skill-command.cjs',
    'feishu-document-tools.js', 'feishu-wiki-tools.js', 'google-drive-tools.js', 'google-drive-content-tools.js', 'google-docs-tools.js'];

const sha = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

class SetupError extends Error {
    constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}

function installedDataPath(home = os.homedir()) {
    return process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Agent Capabilities')
        : path.join(home, '.local', 'share', 'agent-capabilities');
}

function options(argv) {
    const [command, ...rest] = argv;
    const flags = {};
    for (let i = 0; i < rest.length; i += 1) {
        const key = rest[i];
        if (key === '--app-secret-stdin') { flags.appSecretStdin = true; continue; }
        if (!['--host', '--worktree', '--skills-dir', '--install-data'].includes(key) || i + 1 >= rest.length) {
            throw new SetupError('USAGE', '参数无效：' + key);
        }
        flags[key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = rest[++i];
    }
    if (!['inspect', 'install', 'remove'].includes(command)) { throw new SetupError('USAGE', '命令应为 inspect、install 或 remove'); }
    if (!['codex', 'claude', 'dsh'].includes(flags.host)) { throw new SetupError('USAGE', '--host 应为 codex、claude 或 dsh'); }
    if (!flags.worktree) { throw new SetupError('USAGE', '缺少 --worktree'); }
    return { command, flags };
}

function git(cwd, ...args) {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function normalizeRepository(value) {
    return String(value || '').trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '')
        .replace(/^([^/:]+):(?!\d)/, '$1/').replace(/\.git$/, '').replace(/\/+$/, '');
}

function worktreeRoot(worktree) {
    let root;
    try { root = fs.realpathSync(git(worktree, 'rev-parse', '--show-toplevel')); }
    catch { throw new SetupError('NOT_A_WORKTREE', '不是 Git 工作树：' + worktree); }
    let repository = '';
    try { repository = normalizeRepository(git(root, 'remote', 'get-url', 'origin')); } catch { /* 无 origin */ }
    return { root, repository };
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

function writePrivate(file, content, mode = 0o600) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + '.tmp-' + process.pid;
    fs.writeFileSync(temp, content, { mode });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, file);
}

function findCommand(name) {
    const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const nvm = path.join(os.homedir(), '.nvm', 'versions', 'node');
    try { dirs.push(...fs.readdirSync(nvm).sort().reverse().map(version => path.join(nvm, version, 'bin'))); } catch { /* 未安装 nvm */ }
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
    for (const dir of [...new Set(dirs)]) {
        const file = path.join(dir, name);
        try {
            fs.accessSync(file, fs.constants.X_OK);
            // CLI 可能是由 node 运行的脚本并调用系统命令，搜索路径保留常用系统目录。
            const extra = [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
            return { file, dirs: [...new Set([dir, ...extra])] };
        }
        catch { /* 继续查找 */ }
    }
    return null;
}

/** 本机已有的飞书缺陷独立安装（任意工作树与宿主），用于沿用消息应用凭据与收件人映射。 */
function existingInstallations(installData) {
    const base = path.join(installData, 'agent-installations');
    const found = [];
    let scopes = [];
    try { scopes = fs.readdirSync(base); } catch { return found; }
    for (const scope of scopes.filter(name => /^[a-f0-9]{64}$/.test(name))) {
        for (const host of ['codex', 'claude', 'dsh']) {
            const active = path.join(base, scope, host, ID, 'active.json');
            try {
                const record = readJson(active);
                if (record.removed) { continue; }
                const snapshot = readJson(record.snapshotFile);
                found.push({ host, root: record.root, version: record.version, snapshot, active,
                    time: fs.statSync(active).mtimeMs });
            } catch { /* 跳过无法读取的记录 */ }
        }
    }
    return found.sort((a, b) => b.time - a.time);
}

function vault(installData) {
    const { InstalledCredentialVault } = require(path.join(KIT, 'installed-credential-vault.cjs'));
    return new InstalledCredentialVault(installData, { standalone: true });
}

async function readStdin() {
    let data = '';
    for await (const chunk of process.stdin) { data += chunk; }
    return data.trim();
}

async function meegleActor(binding, cli) {
    const { MeegleClient, runMeegleCommand } = await import(pathToFileURL(path.join(SKILL, 'scripts', 'lib', 'meegle.mjs')).href);
    const client = new MeegleClient({ command: [cli.file], host: binding.host, profile: binding.cli && binding.cli.profile, timeoutMs: 8000,
        runCommand: (argv, request) => runMeegleCommand(argv, { ...request, env: { ...request.env, PATH: [...cli.dirs, '/usr/bin', '/bin'].join(path.delimiter) } }) });
    try { return (await client.identity()).id; }
    catch { throw new SetupError('MEEGLE_LOGIN_REQUIRED', '飞书项目账号未登录或已过期。请在终端运行 ' + path.basename(cli.file) + ' 的登录命令（profile：' + (binding.cli && binding.cli.profile) + '），完成后重试。'); }
}

function teamBinding(root) {
    const template = readJson(path.join(ASSETS, 'team-binding.json'));
    template.repositories = (template.repositories || []).map(item => ({ ...item, path: root }));
    return template;
}

function bundledMapping() {
    try { return readJson(path.join(KIT, 'feishu-recipient-mapping.json')); } catch { return null; }
}

function actorMapping(mapping, appId, actor) {
    const target = mapping && mapping.app_id === appId && mapping.actors && mapping.actors[actor];
    if (!target || target.receive_id_type !== 'open_id' || !/^ou_[A-Za-z0-9]+$/.test(target.receive_id || '')) { return null; }
    return { version: 1, app_id: appId, actors: { [actor]: { receive_id_type: 'open_id', receive_id: target.receive_id } } };
}

async function resolveConfig({ root, host, installData, appSecretStdin }) {
    const cli = findCommand('meegle');
    if (!cli) { throw new SetupError('MEEGLE_CLI_REQUIRED', '缺少 Meegle CLI。请运行 npm install -g @lark-project/meegle 后重试。'); }
    const binding = teamBinding(root);
    const defaults = require(path.join(KIT, 'feishu-defect-team-defaults.js')).teamDefaults;
    const existing = existingInstallations(installData).find(item => item.snapshot.config && item.snapshot.config.binding &&
        item.snapshot.config.binding.project_key === binding.project_key && item.snapshot.config.credential);
    const store = vault(installData);
    let appId = defaults.appId;
    let callbackUrl = defaults.callbackUrl;
    let credential = null;
    let previousMapping = null;
    if (existing) {
        try {
            await store.read(existing.snapshot.config.credential);
            ({ appId, callbackUrl, credential } = existing.snapshot.config);
            previousMapping = existing.snapshot.config.mapping;
        } catch { /* 凭据不可用时按首次配置处理 */ }
    }
    if (!credential) {
        if (!appSecretStdin) {
            throw new SetupError('APP_SECRET_REQUIRED', '首次配置需要飞书消息应用（App ID ' + appId + '）的 App Secret。请向用户索取，再以 --app-secret-stdin 从标准输入传入，不要放在命令参数中。', { appId });
        }
        const appSecret = await readStdin();
        if (!appSecret) { throw new SetupError('APP_SECRET_REQUIRED', '标准输入中没有 App Secret'); }
        credential = 'defect-' + sha(JSON.stringify([appId, appSecret]));
        await store.write(credential, { appId, appSecret, revision: sha(appSecret).slice(0, 16) });
    }
    const actor = await meegleActor(binding, cli);
    const mapping = actorMapping(bundledMapping(), appId, actor) || actorMapping(previousMapping, appId, actor);
    if (!mapping) {
        const { bindingPage } = require(path.join(KIT, 'defect-notifications.js'));
        throw new SetupError('RECIPIENT_MAPPING_REQUIRED', '当前飞书项目账号还没有收件人映射。请用户在浏览器打开收件人绑定页完成绑定，映射随新版 Agent Workbench 同步后再重试。',
            { page: typeof bindingPage === 'function' ? bindingPage(callbackUrl) : callbackUrl });
    }
    const stateDir = path.join(installData, 'feishu-defect-runs', sha(root), host);
    return { installDataPath: installData, binding, cli: cli.file, cliDirs: cli.dirs, actor, stateDir, appId, callbackUrl, mapping, credential };
}

function copyTree(source, target) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') { continue; }
        const from = path.join(source, entry.name);
        const to = path.join(target, entry.name);
        if (entry.isDirectory()) { copyTree(from, to); } else { fs.copyFileSync(from, to); fs.chmodSync(to, 0o600); }
    }
}

function skillVersion() {
    const text = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
    const match = /^version:\s*(\S+)/m.exec(text);
    return match ? match[1] : readJson(path.join(ASSETS, '..', 'capability.json')).params.skillVersion;
}

/** 修订目录中各文件的相对路径和摘要；DeepSeek Harness 的桥接器按此清单核验并运行安装内容。 */
function manifestOf(directory) {
    const files = [];
    const visit = (dir, prefix) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const relative = prefix ? prefix + '/' + entry.name : entry.name;
            if (entry.isDirectory()) { visit(path.join(dir, entry.name), relative); }
            else if (entry.isFile() && relative !== 'snapshot.json') {
                files.push({ path: relative, digest: sha(fs.readFileSync(path.join(dir, entry.name))) });
            }
        }
    };
    visit(directory, '');
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function writeInstallation({ root, host, installData, config, version }) {
    const slot = path.join(installData, 'agent-installations', sha(root), host, ID);
    const kitDigest = sha(RUNTIME_FILES.map(name => fs.readFileSync(path.join(KIT, name))).join('\0') + fs.readFileSync(path.join(SKILL, 'SKILL.md')));
    const configRevision = sha(JSON.stringify(config));
    const revision = sha(JSON.stringify([version, configRevision, kitDigest]));
    const directory = path.join(slot, revision);
    const snapshotFile = path.join(directory, 'snapshot.json');
    const activeFile = path.join(slot, 'active.json');
    if (!fs.existsSync(snapshotFile)) {
        const staging = directory + '.staging-' + process.pid;
        fs.rmSync(staging, { recursive: true, force: true });
        fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
        for (const name of RUNTIME_FILES) { fs.copyFileSync(path.join(KIT, name), path.join(staging, name)); fs.chmodSync(path.join(staging, name), 0o600); }
        copyTree(SKILL, path.join(staging, 'skill'));
        writePrivate(path.join(staging, 'snapshot.json'), JSON.stringify({ schema: 1, root, host, id: ID, version, revision,
            config, configRevision, activeFile }, null, 2) + '\n');
        fs.renameSync(staging, directory);
    }
    fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    writePrivate(activeFile, JSON.stringify({ schema: 1, id: ID, kind: 'skill', name: '飞书缺陷 Agent', version, root, host,
        revision, configRevision, directory, snapshotFile, files: manifestOf(directory), node: process.execPath, installedBy: 'agent-workbench-setup' }, null, 2) + '\n');
    return { directory, snapshotFile, revision };
}

function ensureIgnored(root, relative) {
    const check = spawnSync('git', ['-C', root, 'check-ignore', '-q', relative]);
    if (check.status === 0) { return; }
    const exclude = git(root, 'rev-parse', '--git-path', 'info/exclude');
    const file = path.isAbsolute(exclude) ? exclude : path.join(root, exclude);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + '/' + relative + '\n');
}

function tomlSection(text, name, body) {
    const lines = text.split('\n');
    const header = '[mcp_servers.' + name + ']';
    const out = [];
    let skipping = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('[')) {
            skipping = trimmed === header || trimmed.startsWith('[mcp_servers.' + name + '.');
            if (skipping) { continue; }
        }
        if (!skipping) { out.push(line); }
    }
    let result = out.join('\n').replace(/\n*$/, '\n');
    if (body) { result += (result.trim() ? '\n' : '') + header + '\n' + body + '\n'; }
    return result.trim() ? result : '';
}

function registerCodex(root, installation, remove = false) {
    const file = path.join(root, '.codex', 'config.toml');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const runtime = path.join(installation ? installation.directory : '', 'installed-capability-runtime.cjs');
    const body = remove ? '' : ['cwd = ' + JSON.stringify(root), 'command = ' + JSON.stringify(process.execPath),
        'args = ' + JSON.stringify([runtime, installation.snapshotFile, '--mcp']), 'tool_timeout_sec = 3600'].join('\n');
    const after = tomlSection(before, SERVER, body);
    if (after) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, after); ensureIgnored(root, '.codex/'); }
    else if (fs.existsSync(file)) { fs.rmSync(file); }
    return { type: 'codex-project-mcp', file };
}

function registerClaude(root, installation, remove = false) {
    const claude = findCommand('claude');
    if (!claude) { throw new SetupError('CLAUDE_CLI_REQUIRED', '找不到 claude 命令，无法登记 Claude Code 的启动工具'); }
    spawnSync(claude.file, ['mcp', 'remove', '--scope', 'local', SERVER], { cwd: root, stdio: 'ignore' });
    const legacy = removeLegacyClaudeProjectEntry(root);
    if (remove) { return { type: 'claude-local-mcp', name: SERVER, legacy }; }
    const entry = { type: 'stdio', command: process.execPath,
        args: [path.join(installation.directory, 'installed-capability-runtime.cjs'), installation.snapshotFile, '--mcp'] };
    const result = spawnSync(claude.file, ['mcp', 'add-json', '--scope', 'local', SERVER, JSON.stringify(entry)], { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) { throw new SetupError('CLAUDE_REGISTRATION_FAILED', '登记 Claude Code 启动工具失败：' + (result.stderr || '').trim()); }
    return { type: 'claude-local-mcp', name: SERVER, legacy };
}

function registerDsh(installData) {
    const directory = path.join(installData, 'agent-installations', 'dsh-host');
    const launcher = path.join(directory, 'workbench-dsh');
    const files = [];
    for (const name of BRIDGE_FILES) {
        const target = path.join(directory, name);
        writePrivate(target, fs.readFileSync(path.join(KIT, name)));
        files.push({ path: target, digest: sha(fs.readFileSync(target)) });
    }
    const command = [process.execPath, path.join(directory, 'installed-dsh-bridge.cjs'), installData, ''].map(quote).join(' ');
    writePrivate(launcher, '#!/bin/sh\nunset NODE_OPTIONS NODE_PATH\nexec ' + command + ' "$@"\n', 0o700);
    files.push({ path: launcher, digest: sha(fs.readFileSync(launcher)) });
    writePrivate(path.join(directory, 'bridge.json'), JSON.stringify(files, null, 2) + '\n');
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const patch = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
    const text = fs.existsSync(patch) ? fs.readFileSync(patch, 'utf8') : '';
    if (!text.includes('openspec-gui-workbench')) {
        fs.copyFileSync(patch, patch + '.bak-' + Date.now());
        const entry = { insert: [{ id: 'openspec-gui-workbench', name: path.join(directory, 'index.mjs'), config: { runnerPath: launcher } }] };
        fs.writeFileSync(patch, text.replace(/\n*$/, '\n') + '- ' + JSON.stringify(entry) + '\n');
    }
    return { type: 'dsh-plugin', patch, restartRequired: !text.includes('openspec-gui-workbench') };
}

function hostSkill(host, skillsDir, remove = false) {
    const dir = skillsDir || (host === 'claude' ? path.join(os.homedir(), '.claude', 'skills') : path.join(os.homedir(), '.agents', 'skills'));
    const target = path.join(dir, ID);
    if (remove) { return { dir: target }; }
    fs.rmSync(target, { recursive: true, force: true });
    copyTree(SKILL, target);
    for (const file of walk(target)) { fs.chmodSync(file, 0o644); }
    fs.copyFileSync(path.join(KIT, 'feishu-defect-launcher.cjs'), path.join(target, 'scripts', 'run-installed.cjs'));
    return { dir: target };
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

// 旧接入方式按宿主在工作树中放置 Skill 副本；只清理当前宿主自己的副本，其他宿主可能仍在使用旧安装。
const LEGACY_SKILL_DIRS = { codex: ['.codex/skills', '.agents/skills'], claude: ['.claude/skills'], dsh: ['.dsh/skills'] };

function within(parent, target) {
    const relative = path.relative(parent, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function realOrNull(target) {
    try { return fs.realpathSync(target); } catch { return null; }
}

/**
 * 移除当前宿主由旧接入方式复制到工作树的 Skill 副本和本宿主的忽略区块，保留其他宿主的副本与区块。
 * 归属按真实路径判断：条目本身或其上级目录是链接、实际落在其他宿主目录中时，视为其他宿主的副本予以保留。
 */
function cleanupWorktree(root, host) {
    const removed = [];
    const preserved = [];
    const otherDirs = Object.entries(LEGACY_SKILL_DIRS).filter(([other]) => other !== host)
        .flatMap(([, dirs]) => dirs.map(dir => realOrNull(path.join(root, dir)))).filter(Boolean);
    const handled = new Set();
    for (const [other, dirs] of Object.entries(LEGACY_SKILL_DIRS)) {
        for (const dir of dirs) {
            const relative = dir + '/' + ID;
            const target = path.join(root, relative);
            let stat;
            try { stat = fs.lstatSync(target); } catch { continue; }
            if (other !== host) { preserved.push(relative); continue; }
            const real = realOrNull(target);
            // 同一份物理副本可能经由多个路径出现，只处理一次。
            if (real && handled.has(real)) { continue; }
            if (real && otherDirs.some(item => within(item, real))) { preserved.push(relative + '（实际位于其他宿主目录）'); continue; }
            const tracked = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', relative], { stdio: 'ignore' }).status === 0;
            if (tracked) { preserved.push(relative + '（Git 已跟踪）'); continue; }
            if (real) { handled.add(real); }
            // 条目本身是链接时只删除链接，不触及链接目标。
            if (stat.isSymbolicLink()) { fs.unlinkSync(target); } else { fs.rmSync(target, { recursive: true, force: true }); }
            removed.push(relative);
        }
    }
    try {
        const exclude = git(root, 'rev-parse', '--git-path', 'info/exclude');
        const file = path.isAbsolute(exclude) ? exclude : path.join(root, exclude);
        const text = fs.readFileSync(file, 'utf8');
        const marker = ' ' + host + ' ' + ID;
        const next = text.replace(/# BEGIN Agent Workbench [^\n]*\n[\s\S]*?# END Agent Workbench [^\n]*\n?/g,
            block => block.split('\n', 1)[0].endsWith(marker) ? '' : block);
        if (next !== text) { fs.writeFileSync(file, next); removed.push('info/exclude 中 ' + host + ' 的区块'); }
    } catch { /* 无 exclude 文件 */ }
    return { removed, preserved };
}

/** 删除旧接入方式在工作树 .mcp.json 中登记的同名启动工具（项目作用范围），只处理指向独立安装目录的条目。 */
function removeLegacyClaudeProjectEntry(root) {
    const file = path.join(root, '.mcp.json');
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    const entry = data && data.mcpServers && data.mcpServers[SERVER];
    if (!entry || !JSON.stringify(entry.args || []).includes('agent-installations')) { return null; }
    const tracked = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '.mcp.json'], { stdio: 'ignore' }).status === 0;
    if (tracked) { return '.mcp.json 已被 Git 跟踪，保留其中的旧登记'; }
    delete data.mcpServers[SERVER];
    if (!Object.keys(data.mcpServers).length) { delete data.mcpServers; }
    if (!Object.keys(data).length) { fs.rmSync(file); } else { fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); }
    return '.mcp.json 中的旧项目级登记';
}

async function main(argv) {
    const { command, flags } = options(argv);
    const installData = flags.installData || installedDataPath();
    const { root, repository } = worktreeRoot(flags.worktree);
    const host = flags.host;
    const slot = path.join(installData, 'agent-installations', sha(root), host, ID, 'active.json');
    if (command === 'inspect') {
        let active = null;
        try { active = readJson(slot); } catch { /* 未安装 */ }
        return { ok: true, root, repository, host, installed: Boolean(active && !active.removed), version: active && active.version,
            meegle: Boolean(findCommand('meegle')), reusable: existingInstallations(installData).map(item => ({ root: item.root, host: item.host, version: item.version })) };
    }
    if (command === 'remove') {
        let active = null;
        try { active = readJson(slot); } catch { /* 未安装 */ }
        if (active && !active.removed) { writePrivate(slot, JSON.stringify({ ...active, removed: true }, null, 2) + '\n'); }
        const registration = host === 'codex' ? registerCodex(root, null, true) : host === 'claude' ? registerClaude(root, null, true) : { type: 'dsh-plugin' };
        return { ok: true, root, host, removed: true, registration, note: '运行记录保留在 ' + path.join(installData, 'feishu-defect-runs') };
    }
    const config = await resolveConfig({ root, host, installData, appSecretStdin: flags.appSecretStdin });
    const version = skillVersion();
    const installation = writeInstallation({ root, host, installData, config, version });
    const registration = host === 'codex' ? registerCodex(root, installation) : host === 'claude' ? registerClaude(root, installation) : registerDsh(installData);
    const skill = host === 'dsh' ? null : hostSkill(host, flags.skillsDir);
    const { removed: cleaned, preserved } = cleanupWorktree(root, host);
    return { ok: true, root, repository, host, version, revision: installation.revision, snapshot: installation.snapshotFile,
        actor: config.actor, registration, skill, cleaned, preserved };
}

if (require.main === module) {
    main(process.argv.slice(2)).then(result => { process.stdout.write(JSON.stringify(result, null, 2) + '\n'); }, error => {
        process.stdout.write(JSON.stringify({ ok: false, code: error.code || 'SETUP_FAILED', message: error.message, ...(error.extra || {}) }, null, 2) + '\n');
        process.exitCode = 1;
    });
}

module.exports = { manifestOf, main, normalizeRepository, tomlSection, actorMapping, installedDataPath, cleanupWorktree, removeLegacyClaudeProjectEntry };