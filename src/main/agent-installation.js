'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { execFile } = require('node:child_process');
const { promisify, isDeepStrictEqual } = require('node:util');
const { randomBytes } = require('node:crypto');
const semver = require('semver');
const os = require('node:os');
const path = require('node:path');
const { parse: parseYaml } = require('yaml');
const { readJson, writeJson } = require('./local-config');
const { readSource, digest } = require('./capability-source');
const { findCli } = require('./local-cli');
const { replaceTarget, readTarget, ensureDirectory, wholeFile } = require('./installed-capability-files');
const { archiveRuntimeEntry, planArchiveRuntime } = require('./installed-archive-plan');
const skillShadow = require('./installed-codex-skill-shadow');
const { planSkillCopy } = require('./installed-skill-copy');
const { planSkillIgnore, projectGit, gitMarker, skillIgnoreMissing } = require('./installed-skill-ignore');
const { installedDataPath } = require('./installed-skill-command.cjs');
const { readInstalledVerification } = require('./host-verification');
const { supportsStartup } = require('./installed-defect-startup.cjs');
const ruleAdapter = require('./installed-rule-adapter');
const { OPENSPEC_RULE_ID, OPENSPEC_GUIDE_FILE, projectRuleIdentity } = ruleAdapter;

const exec = promisify(execFile);
const HOSTS = ['codex', 'claude', 'dsh'];
const ACTIONS = ['install', 'update', 'remove', 'recover'];
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const archiveRule = 'archive-synced-specs';
const branchChanged = () => new Error('工作树或接入内容已变化，请重新预览');

async function checkout(root) {
    if (!await gitMarker(root)) { return { branch: null, head: null }; }
    const git = args => projectGit(root, args);
    const [branch, head] = await Promise.all([
        git(['symbolic-ref', '--quiet', '--short', 'HEAD']).then(result => result.stdout.trim())
            .catch(error => { if (error.code !== 1) { throw error; } return null; }),
        git(['rev-parse', '--verify', 'HEAD']).then(result => result.stdout.trim())
            .catch(error => { if (error.code !== 128) { throw error; } return null; })
    ]);
    return { branch, head };
}

function relativeFile(file) {
    return typeof file === 'string' && !/[\\:\x00-\x1f\x7f]/.test(file) &&
        file.split('/').every(part => part && !part.startsWith('.'));
}

function fileFrom(snapshot, name) {
    const entry = snapshot.files.find(file => file.path === name);
    if (!entry) { throw new Error('随包能力缺少入口文件'); }
    return Buffer.from(entry.data, 'base64').toString('utf8');
}

async function nodeRuntime(home) {
    const found = await findCli('node', { home, accept: async file => {
        const { stdout } = await exec(file, ['--version'], { timeout: 4000, maxBuffer: 8192,
            env: { PATH: '/usr/bin:/bin', HOME: home } });
        const version = /^v(\d+)\.(\d+)\./.exec(stdout.trim());
        return version && (+version[1] > 22 || (+version[1] === 22 && +version[2] >= 13));
    } });
    if (!found) { throw new Error('请先安装本机 Node.js 22.13 或更高版本'); }
    return fs.realpath(found.file);
}

async function putSnapshot(directory, files, id, beforePublish, prepare) {
    await ensureDirectory(path.dirname(directory));
    const previous = await readJson(path.join(directory, 'snapshot.json'), null);
    if (previous?.revision === id) { return; }
    const stage = await fs.mkdtemp(path.join(path.dirname(directory), '.prepare-'));
    try {
        for (const file of files) {
            if (!relativeFile(file.path)) { throw new Error('能力安装路径无效'); }
            const target = path.join(stage, file.path);
            await ensureDirectory(path.dirname(target));
            await fs.writeFile(target, Buffer.from(file.data, 'base64'), { mode: file.executable ? 0o700 : 0o600, flag: 'wx' });
        }
        await prepare(stage);
        await beforePublish();
        await fs.rename(stage, directory);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
}

async function resolvedFile(file) {
    return fs.realpath(file).catch(error => {
        if (error.code === 'ENOENT') { return null; }
        throw error;
    });
}

async function directories(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') { return []; }
        throw error;
    });
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
}

async function nativeSkill({ root, host }, id) {
    if (host === 'dsh') {
        let directory = root;
        while (!await gitMarker(directory) && path.dirname(directory) !== directory) {
            directory = path.dirname(directory);
        }
        if (directory !== root && await gitMarker(directory)) {
            throw new Error('DeepSeek Harness 从上级 Git 工作树发现 Skill，请在工作台选择该工作树的根目录');
        }
        return { file: path.join(root, '.dsh', 'skills', id, 'SKILL.md') };
    }
    const directory = path.join(root, '.agents', 'skills');
    const claude = path.join(root, '.claude', 'skills', id, 'SKILL.md');
    const standard = path.join(directory, id, 'SKILL.md');
    const codex = path.join(root, '.codex', 'skills', id, 'SKILL.md');
    const [physicalDirectory, sharedEntry, codexEntry] = await Promise.all([
        resolvedFile(directory), resolvedFile(standard), resolvedFile(codex)
    ]);
    if (host === 'claude') {
        const claudeEntry = await resolvedFile(claude);
        const shared = sharedEntry && sharedEntry === claudeEntry;
        const sharedDirectory = !claudeEntry && physicalDirectory &&
            physicalDirectory === await resolvedFile(path.join(root, '.claude', 'skills'));
        return { file: claude, sharedEntry: shared ? sharedEntry : null, shadowSource: shared ? sharedEntry : sharedDirectory ? claude : null };
    }
    if (physicalDirectory && physicalDirectory !== directory) {
        return { file: codex, shadowSource: sharedEntry };
    }
    if (sharedEntry && codexEntry && sharedEntry !== codexEntry) {
        return { file: codex, shadowSource: sharedEntry };
    }
    return { file: codexEntry ? codex : standard };
}

async function projectSkill(ctx, id, file) {
    const reason = '共用的项目 Skill 无法核验，请检查 ' + path.relative(ctx.root, file);
    const relative = path.relative(ctx.root, file);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) { throw new Error(reason); }
    try {
        const source = await readSource('skill', file);
        const content = fileFrom(source, 'SKILL.md');
        const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
        const body = header && content.slice(header[0].length).trim();
        if (!body || parseYaml(header[1])?.name !== id ||
            content.includes('请先读取已安装的完整 Skill：') || content.includes('scripts/run-installed.cjs')) {
            throw new Error(reason);
        }
        return { file, digest: source.digest, reason: '沿用当前工作树的项目 Skill（' + relative + '）。' };
    } catch { throw new Error(reason); }
}

class AgentInstallation {
    constructor({ userDataPath, capabilities, services, hosts, home = os.homedir(), installDataPath = installedDataPath(home),
        runtimePlanner, resolveNode = nodeRuntime, enqueue }) {
        this.root = path.join(installDataPath, 'agent-installations');
        this.legacyRoot = path.join(userDataPath, 'agent-installations');
        this.installDataPath = installDataPath;
        this.userDataPath = userDataPath;
        this.capabilities = capabilities;
        this.services = services;
        this.hosts = hosts;
        this.home = home;
        this.runtimePlanner = runtimePlanner || (options => require('./installed-capability-runtime-plan').prepareInstalledRuntime(options));
        this.resolveNode = resolveNode;
        this.plans = new Map();
        this.pending = Promise.resolve();
        if (enqueue) { this.enqueue = enqueue; }
    }

    invalidate() { this.plans.clear(); }

    async context({ projectId, host, capabilityId }) {
        if (!HOSTS.includes(host) || !projectId) { throw new Error('请选择工作树和宿主'); }
        const ctx = this.capabilities.context(projectId, host);
        if (!ctx.root || await fs.realpath(ctx.root).catch(() => null) !== ctx.root) { throw branchChanged(); }
        if (capabilityId === OPENSPEC_RULE_ID) { ctx.ruleIdentity = await projectRuleIdentity(ctx.root); }
        return ctx;
    }

    async ledger(ctx, id) {
        const identity = id === OPENSPEC_RULE_ID ? (ctx.ruleIdentity || await projectRuleIdentity(ctx.root)) : undefined;
        const location = path.join(digest(identity || ctx.root), ctx.host, id);
        const directory = path.join(this.root, location);
        const file = path.join(directory, 'active.json');
        const legacyDirectory = path.join(this.legacyRoot, location);
        let saved = await readJson(file, null);
        const legacy = saved === null;
        if (legacy) { saved = await readJson(path.join(legacyDirectory, 'active.json'), null); }
        const record = saved?.removed === true ? null : saved;
        const wrongScope = identity ? record?.ruleIdentity !== identity : record?.root !== ctx.root;
        if (record && (wrongScope || record.host !== ctx.host || record.id !== id ||
            !/^[a-f0-9]{64}$/.test(record.revision) || record.directory !== path.join(legacy ? legacyDirectory : directory, record.revision))) {
            throw new Error('接入记录无法校验');
        }
        const pending = path.join(directory, 'pending.json');
        const legacyPending = path.join(legacyDirectory, 'pending.json');
        const journal = legacy && !(await readTarget(pending)).content && (await readTarget(legacyPending)).content ? legacyPending : pending;
        return { directory, file, record, legacy, removed: saved?.removed === true, journal };
    }

    async source(item) {
        const release = item.versions.find(version => version.version === item.latest);
        if (!release) { throw new Error('发布清单中缺少当前能力版本'); }
        const file = path.resolve(this.capabilities.catalogRoot, release.source);
        if (!file.startsWith(this.capabilities.catalogRoot + path.sep)) { throw new Error('能力来源无效'); }
        const snapshot = await readSource(item.kind, file, true, release.guide);
        if (release.digest && release.digest !== snapshot.digest) { throw new Error('能力内容与发布摘要不一致'); }
        return snapshot;
    }

    async sharedSkill(ctx, item) {
        if (ctx.host !== 'claude' || item.kind !== 'skill') { return null; }
        const placement = await nativeSkill(ctx, item.id);
        return placement.sharedEntry ? projectSkill(ctx, item.id, placement.sharedEntry) : null;
    }

    async otherSkillShadow(ctx, id, source) {
        if (!source) { return null; }
        const otherHost = ctx.host === 'claude' ? 'codex' : 'claude';
        const { record } = await this.ledger({ ...ctx, host: otherHost }, id);
        const shadow = record?.shadow;
        if (shadow?.source === source && !await skillShadow.inspect({ ...ctx, home: this.home, env: this.hosts.env }, shadow)) {
            return shadow;
        }
        return null;
    }

    async desired(ctx, item, previous) {
        if (item.id === 'git-commit') {
            const manifest = await readJson(path.join(ctx.root, 'package.json'), {});
            if (manifest.name !== 'world-tour-casino' || !manifest.scripts?.['check:openspec'] || !manifest.scripts?.['list:openspec']) {
                throw new Error('当前检出缺少 WorldTourCasino 的项目标识和提交检查脚本');
            }
        }
        const snapshot = await this.source(item);
        if (ctx.host === 'claude' && (['mcp', 'tool'].includes(item.kind) || supportsStartup({ id: item.id, version: item.latest }))) {
            await require('./installed-mcp-registration').checkTarget({ ...ctx, home: this.home, env: this.hosts.env }, item);
        }
        const skill = item.kind === 'skill' ? await nativeSkill(ctx, item.id) : null;
        if (ctx.host === 'claude' && skill?.sharedEntry &&
            (previous?.registration?.file !== skill.file ||
                (await readTarget(skill.file)).content !== previous.registration.content)) {
            throw new Error('共用的项目 Skill 需要先核验');
        }
        const shadowSource = skill?.shadowSource && !await this.otherSkillShadow(ctx, item.id, skill.shadowSource)
            ? skill.shadowSource : null;
        if (shadowSource) {
            await skillShadow.plan({ ...ctx, home: this.home, env: this.hosts.env, source: skill.shadowSource,
                name: item.id, previous: previous?.shadow, allowMissingSource: ctx.host === 'claude' && !skill.sharedEntry });
        }
        let runtime;
        let node;
        if ((ctx.host === 'dsh' && item.id !== OPENSPEC_RULE_ID) || item.kind === 'tool' || item.kind === 'mcp' ||
            ['feishu-defect-agent', 'portable-paths', archiveRule].includes(item.id)) {
            node = await this.resolveNode(this.home);
        }
        if (item.kind === 'tool' || item.kind === 'mcp' || item.id === 'feishu-defect-agent') {
            runtime = await this.runtimePlanner({ id: item.id, ctx: { ...ctx, bindingVersion: item.latest },
                services: this.services, skillSource: snapshot.source, catalogRoot: this.capabilities.catalogRoot,
                userDataPath: this.userDataPath, installDataPath: this.installDataPath });
        }
        if (item.id === archiveRule) {
            runtime = await planArchiveRuntime({ id: item.id, ctx, userDataPath: this.installDataPath, command: this.hosts.env?.OPENSPEC_GUI_CLI });
        }
        const config = runtime?.config || {};
        return { snapshot, runtime, node, config, skill, shadowSource, configRevision: digest(JSON.stringify(config)) };
    }

    unsupported(ctx, item, hostInfo) {
        if (!hostInfo?.version || ['not-installed', 'missing', 'incompatible', 'unknown'].includes(hostInfo.status)) {
            return '请先安装或更新目标宿主，再刷新接入状态';
        }
        return null;
    }

    async observed(ctx, record) {
        if (!record) { return null; }
        try {
            const snapshot = await readJson(path.join(record.directory, 'snapshot.json'), null);
            if (snapshot?.revision !== record.revision || snapshot.configRevision !== record.configRevision ||
                digest(JSON.stringify(snapshot.config)) !== record.configRevision) { return '本机接入文件缺失或已变化'; }
            for (const file of record.files) {
                const target = path.join(record.directory, file.path);
                if (!relativeFile(file.path) || !(await fs.lstat(target)).isFile() ||
                    digest(await fs.readFile(target)) !== file.digest) { return '能力接入文件已变化'; }
            }
            if (record.node) { await fs.access(record.node, constants.X_OK); }
            if (record.rule) {
                const result = await ruleAdapter.inspectRule({
                    ...ctx, home: this.home, env: this.hosts.env, identity: ctx.ruleIdentity,
                    capabilityId: record.id, installation: record.rule
                });
                if (!['installed', 'ok'].includes(result.state) && result.ok !== true) {
                    return result.reason || '当前检出的规则区段缺失或已变化';
                }
            }
            if (ctx.host === 'dsh' && record.kind === 'skill' && !record.registration) {
                return '缺少 DeepSeek Harness 原生 Skill 副本，更新后可在当前工作树的斜杠菜单使用';
            }
            if (record.registration &&
                (await readTarget(record.registration.file)).content !== record.registration.content) {
                return '宿主原生入口缺失或已变化';
            }
            for (const file of record.nativeFiles || []) {
                const current = await readTarget(file.file);
                if (current.content !== file.content || current.mode !== file.mode) { return '宿主 Skill 副本缺失或已变化'; }
            }
            if (record.kind === 'skill' && record.registration) {
                const placement = await nativeSkill(ctx, record.id);
                if (placement.file !== record.registration.file || (placement.shadowSource && placement.shadowSource !== record.shadow?.source &&
                    !await this.otherSkillShadow(ctx, record.id, placement.shadowSource))) {
                    return '当前检出的 Skill 加载位置或同名登记已变化';
                }
                if (record.shadow) {
                    const reason = await skillShadow.inspect({ ...ctx, home: this.home, env: this.hosts.env }, record.shadow);
                    if (reason) { return reason; }
                }
            }
            if (record.mcp) {
                const reason = await require('./installed-mcp-registration').inspect({ ...ctx, home: this.home, env: this.hosts.env }, record.mcp);
                if (reason) { return reason; }
            }
            if (record.guard) {
                const reason = await require('./installed-portable-guard').inspect(record.guard);
                if (reason) { return reason; }
            }
            if (record.dsh) {
                const reason = await require('./installed-dsh-registration').inspect(record.dsh);
                if (reason) { return reason; }
            }
            return '';
        } catch (error) { return error.message || '本机接入文件或宿主入口无法核验'; }
    }

    async row(ctx, item, hostInfo) {
        const ledger = await this.ledger(ctx, item.id);
        const { record } = ledger;
        const unsupported = this.unsupported(ctx, item, hostInfo);
        const hasJournal = Boolean((await readTarget(ledger.journal)).content);
        const observed = await this.observed(ctx, record);
        const evidence = record && !hasJournal && !observed && !unsupported
            ? await readInstalledVerification({ userDataPath: ledger.legacy ? this.userDataPath : this.installDataPath,
                record, hostVersion: hostInfo.version }) : null;
        let desired;
        let reuse;
        let setupError;
        if (!unsupported) {
            try {
                if (!record && !hasJournal) { reuse = await this.sharedSkill(ctx, item); }
                if (!reuse) { desired = await this.desired(ctx, item, record); }
            } catch (error) { setupError = error.message; }
        }
        const updateReasons = [];
        if (record && item.latest !== record.version) { updateReasons.push('capability'); }
        if (record && desired && desired.configRevision !== record.configRevision) { updateReasons.push('configuration'); }
        if (record && ledger.legacy) { updateReasons.push('standalone'); }
        if (record?.registration && (record.kind === 'skill' || record.id === archiveRule) &&
            await skillIgnoreMissing(ctx.root, record.skillIgnore)) { updateReasons.push('git-ignore'); }
        const state = hasJournal || (record && (observed || unsupported)) ? 'drifted' : record ? (evidence ? 'verified' : 'installed') :
            unsupported ? 'unsupported' : reuse ? 'reused' : !desired ? 'not-ready' : 'available';
        const reason = hasJournal ? '上次操作未完成，更新前需要先恢复接入记录' :
            observed || unsupported || setupError || reuse?.reason || evidence?.reason || '';
        return {
            id: item.id, name: item.name, type: item.kind, state, reason, updateReasons,
            installedVersion: record?.version ?? null, availableVersion: item.latest,
            installedRevision: record?.configRevision ?? null, availableRevision: desired?.configRevision ?? null,
            ready: Boolean(desired) && !hasJournal, readinessReason: unsupported || setupError || '', recovery: hasJournal,
            legacy: !record && !reuse && !ledger.removed && Boolean(item.bindings.project) && !item.preparedOnly
        };
    }

    async inspect(request) {
        const ctx = await this.context(request);
        const git = await checkout(ctx.root);
        const [listed, hostInfo] = await Promise.all([
            this.capabilities.list(request, { readOnly: true }), this.hosts.inspectCapabilityHost(ctx.host)
        ]);
        const items = listed.items.filter(item => !request.capabilityId || request.capabilityId === item.id);
        const retired = await this.retired(ctx, listed.items, request.capabilityId, listed.pausedIds);
        const entries = await Promise.all(items.map(item => this.row(ctx, item, hostInfo)));
        await this.assertContext(ctx, git);
        return { projectId: ctx.projectId, host: ctx.host, branch: git.branch, head: git.head, entries: [...entries, ...retired] };
    }

    async assertContext(ctx, git) {
        if ((await this.context(ctx)).root !== ctx.root || !isDeepStrictEqual(git, await checkout(ctx.root)) ||
            (ctx.ruleIdentity && ctx.ruleIdentity !== await projectRuleIdentity(ctx.root))) { throw branchChanged(); }
    }

    async retired(ctx, known, capabilityId, pausedIds = []) {
        const scope = path.join(digest(ctx.root), ctx.host);
        const ids = new Set((await Promise.all([this.root, this.legacyRoot].map(root =>
            directories(path.join(root, scope))))).flat());
        if (!known.some(item => item.id === OPENSPEC_RULE_ID)) { ids.add(OPENSPEC_RULE_ID); }
        const items = [];
        for (const id of ids) {
            if (!ID.test(id) || pausedIds.includes(id) || known.some(item => item.id === id) ||
                (capabilityId && id !== capabilityId)) { continue; }
            const { record } = await this.ledger(ctx, id);
            if (!record) { continue; }
            const reason = await this.observed(ctx, record);
            items.push({ id, name: record.name, type: record.kind, state: reason ? 'drifted' : 'installed',
                reason: reason || '此能力已移出当前目录，可解除旧接入', installedVersion: record.version,
                ready: false, legacy: false, retired: true, updateReasons: [] });
        }
        return items;
    }

    async plan(request) {
        const ctx = await this.context(request);
        if (!ACTIONS.includes(request.action) || !ID.test(request.capabilityId || '')) { throw new Error('接入请求无效'); }
        const git = await checkout(ctx.root);
        const ledger = await this.ledger(ctx, request.capabilityId);
        const listed = await this.capabilities.list({ projectId: ctx.projectId, host: ctx.host }, { readOnly: true });
        const item = listed.items.find(item => item.id === request.capabilityId);
        if (!item && (request.action !== 'remove' || !ledger.record)) { throw new Error('能力未收录'); }
        if (request.automatic && (request.action !== 'update' || item?.kind !== 'rule' || ledger.record?.kind !== 'rule' ||
            !semver.valid(item.latest) || !semver.valid(ledger.record.version) || !semver.gt(item.latest, ledger.record.version))) {
            throw new Error('当前接入没有可自动应用的基础规范更新');
        }
        const remove = request.action === 'remove';
        if (remove && !ledger.record) { throw new Error('当前工作树和宿主没有这个接入记录'); }
        let desired;
        let next;
        if (!remove) {
            const hostInfo = await this.hosts.inspectCapabilityHost(ctx.host);
            const reason = this.unsupported(ctx, item, hostInfo);
            if (reason) { throw new Error(reason); }
            const reuse = !ledger.record && await this.sharedSkill(ctx, item);
            if (reuse) {
                await this.assertContext(ctx, git);
                return { ctx, git, reuse, fingerprint: digest(JSON.stringify([git, reuse])) };
            }
            desired = await this.desired(ctx, item, ledger.record);
            if (ledger.record?.version === item.latest && ledger.record.sourceDigest !== desired.snapshot.digest) {
                throw new Error('能力内容变更缺少新发布版本');
            }
            const runtimeFiles = desired.runtime?.files || [];
            const revision = digest(JSON.stringify([item.latest, desired.snapshot.digest, desired.configRevision,
                desired.node, runtimeFiles, ledger.record?.revision]));
            const directory = path.join(ledger.directory, revision);
            next = { schema: 1, id: item.id, kind: item.kind, name: item.name, version: item.latest,
                root: ctx.root, projectId: ctx.projectId, host: ctx.host, hostVersion: hostInfo.version, revision,
                ...(ctx.ruleIdentity ? { ruleIdentity: ctx.ruleIdentity } : {}),
                sourceDigest: desired.snapshot.digest, configRevision: desired.configRevision, directory,
                snapshotFile: path.join(directory, 'snapshot.json'), node: desired.node };
        }
        const registration = await this.registration(ctx, item, ledger.record, next, desired, remove);
        const id = request.capabilityId;
        const entry = registration.registration;
        const nativeSkills = registration.nativeFiles?.map(file => file.file) ||
            (id === archiveRule && entry ? [entry.file] : []);
        if (nativeSkills.length && registration.mcp?.file.startsWith(ctx.root + path.sep)) { nativeSkills.push(registration.mcp.file); }
        const ignore = await planSkillIgnore({ root: ctx.root, host: ctx.host, id,
            files: nativeSkills, previous: ledger.record?.skillIgnore });
        if (remove) { registration.edits.push(...ignore.edits); }
        else { registration.edits.unshift(...ignore.edits); }
        if (next) {
            next.registration = registration.registration;
            next.nativeFiles = registration.nativeFiles;
            next.skillIgnore = ignore.record;
            next.rule = registration.rule;
            next.mcp = registration.mcp;
            next.dsh = registration.dsh;
            next.guard = registration.guard;
            next.shadow = registration.shadow;
        }
        const edits = await Promise.all(registration.edits.map(async edit => {
            const { mode } = await readTarget(edit.path);
            return { ...edit, mode: edit.mode ?? mode, beforeMode: mode };
        }));
        await this.assertContext(ctx, git);
        return { ctx, git, ledger, next, desired, edits, reason: ignore.reason, sharedHosts: registration.sharedHosts || [],
            fingerprint: digest(JSON.stringify([git, ledger.record, next, edits, registration.evidence, ignore.reason])),
            updateReasons: ledger.record && next ? [
                ...(ledger.record.version !== next.version ? ['capability'] : []),
                ...(ledger.record.configRevision !== next.configRevision ? ['configuration'] : []),
                ...(ledger.legacy ? ['standalone'] : []),
                ...(ignore.edits.length ? ['git-ignore'] : [])
            ] : [] };
    }

    async registration(ctx, item, old, next, desired, remove) {
        if ((item?.id || old?.id) === OPENSPEC_RULE_ID) {
            const text = desired && fileFrom(desired.snapshot, path.basename(desired.snapshot.source));
            const guide = desired && fileFrom(desired.snapshot, OPENSPEC_GUIDE_FILE);
            const result = await ruleAdapter.planRule({ ...ctx, home: this.home, env: this.hosts.env, identity: ctx.ruleIdentity,
                capabilityId: OPENSPEC_RULE_ID, text, guide, previous: old?.rule, remove });
            if (result.reason) { throw new Error(result.reason); }
            return { ...result, rule: result.installation };
        }
        if (ctx.host === 'dsh') {
            const shared = await this.dshRegistration(old);
            const previous = shared?.entry.name.startsWith(this.root + path.sep) && shared.file === old?.dsh?.file
                ? shared : old?.dsh || shared;
            const bridge = await require('./installed-dsh-registration').plan({ userDataPath: this.installDataPath,
                legacyUserDataPath: this.userDataPath, node: next?.node || old?.node,
                previous, remove, keepRegistration: Boolean(shared), home: this.home, env: this.hosts.env });
            const file = remove ? old.registration?.file : desired.skill?.file;
            if (!file) { return bridge; }
            const skill = await planSkillCopy({ file, id: item?.id || old.id, snapshot: desired?.snapshot, previous: old, remove });
            return { ...bridge, ...skill, edits: [...bridge.edits, ...skill.edits] };
        }
        const kind = item?.kind || old.kind;
        if (kind === 'rule') {
            const id = item?.id || old.id;
            const other = await this.ledger({ ...ctx, host: ctx.host === 'codex' ? 'claude' : 'codex' }, id);
            const shared = other.record?.rule?.hosts?.includes(ctx.host) ? other.record.rule : null;
            const ruleText = desired ? fileFrom(desired.snapshot, path.basename(desired.snapshot.source)) : undefined;
            const result = remove && shared && shared.relativePath === old.rule?.relativePath
                ? { edits: [], sharedHosts: [ctx.host === 'codex' ? 'claude' : 'codex'] }
                : await ruleAdapter.planRule({ root: ctx.root, host: ctx.host, capabilityId: id,
                    text: ruleText, previous: old?.rule || shared, remove });
            if (result.reason) { throw new Error(result.reason); }
            if (id === archiveRule && (!remove || old.registration)) {
                const placement = remove ? null : await nativeSkill(ctx, 'workbench-openspec-archive');
                if (placement?.sharedEntry) {
                    throw new Error('归档 Skill 入口由 Codex 和 Claude Code 共用，请检查 ' + path.relative(ctx.root, placement.file));
                }
                const location = remove ? old.registration.file : placement.file;
                const tool = next && [next.node, path.join(next.directory, archiveRuntimeEntry), next.snapshotFile].map(quote).join(' ');
                const content = tool && [
                    '---', 'name: workbench-openspec-archive', 'description: 检查增量规范已同步并执行受控 OpenSpec 归档。', '---', '',
                    '先运行 `' + tool + ' preflight <change>`。向用户展示预检、规范差异和归档目标。',
                    '取得写入授权后，按同一入口执行 `commit <change> --review <reviewFingerprint>`，逐项传入已确认的 `--accept-warning <id>`。', ''
                ].join('\n');
                const helper = await wholeFile({ file: location, content, previous: old?.registration, remove });
                result.edits.push(...helper.edits);
                result.registration = helper.registration;
            }
            if (id === 'portable-paths' && (!remove || old.guard)) {
                const guard = await require('./installed-portable-guard').plan({ ...ctx, userDataPath: this.installDataPath,
                    legacyUserDataPath: this.userDataPath,
                    node: next?.node, previous: old?.guard, remove });
                result.edits.push(...guard.edits);
                result.evidence = [...(result.evidence || []), ...guard.evidence];
                result.guard = guard.guard;
            }
            return { ...result, rule: result.installation };
        }
        if (kind === 'mcp' || kind === 'tool') {
            const planned = remove && !old.mcp ? { edits: [] } : await require('./installed-mcp-registration').plan(
                { ...ctx, home: this.home, env: this.hosts.env }, old?.mcp, next, remove);
            if (old?.registration) {
                const cleanup = await wholeFile({ file: old.registration.file, previous: old.registration, remove: true });
                planned.edits.push(...cleanup.edits);
            }
            return planned;
        }
        const file = remove ? old.registration.file : desired.skill.file;
        const entry = await planSkillCopy({ file, id: item?.id || old.id, snapshot: desired?.snapshot, previous: old, remove });
        const shadow = await skillShadow.plan({ ...ctx, home: this.home, env: this.hosts.env, name: item?.id || old.id,
            source: desired?.shadowSource, previous: old?.shadow, remove,
            allowMissingSource: ctx.host === 'claude' && !desired?.skill?.sharedEntry });
        const mcp = supportsStartup(next) || old?.mcp
            ? await require('./installed-mcp-registration').plan({ ...ctx, home: this.home, env: this.hosts.env }, old?.mcp, next, remove)
            : { edits: [] };
        return { ...entry, mcp: mcp.mcp, shadow: shadow.shadow, edits: [...entry.edits, ...shadow.edits, ...mcp.edits],
            sharedHosts: ctx.host === 'claude' && shadow.edits.length ? ['codex'] : [] };
    }

    async dshRegistration(excluding) {
        let prior;
        for (const base of [this.root, this.legacyRoot]) {
            for (const root of await directories(base)) {
                if (!/^[a-f0-9]{64}$/.test(root)) { continue; }
                const directory = path.join(base, root, 'dsh');
                for (const id of await directories(directory)) {
                    if (!ID.test(id)) { continue; }
                    if (base === this.legacyRoot &&
                        await readJson(path.join(this.root, root, 'dsh', id, 'active.json'), null)) { continue; }
                    const record = await readJson(path.join(directory, id, 'active.json'), null);
                    if (!record?.dsh || (record.root === excluding?.root && record.id === excluding?.id)) { continue; }
                    if (base === this.root) { return record.dsh; }
                    prior ??= record.dsh;
                }
            }
        }
        return prior ?? null;
    }

    async preview(request) {
        if (!ACTIONS.includes(request.action) || !ID.test(request.capabilityId || '')) { throw new Error('接入请求无效'); }
        const ctx = await this.context(request);
        const ledger = await this.ledger(ctx, request.capabilityId);
        const recovery = await this.recovery(ctx, ledger);
        if (recovery && request.automatic) { throw new Error('上次操作未完成，请先恢复接入记录'); }
        if (!recovery && request.action === 'recover') { throw branchChanged(); }
        const plan = recovery || await this.plan(request);
        const id = randomBytes(24).toString('hex');
        for (const [key, value] of this.plans) {
            if (value.expires < Date.now() || this.plans.size >= 48) { this.plans.delete(key); }
        }
        this.plans.set(id, { request, fingerprint: plan.fingerprint, recovery: Boolean(recovery), expires: Date.now() + 600_000 });
        if (recovery) {
            return { id, recovery: true, files: recovery.edits.map(edit => ({ path: edit.path,
                kind: edit.before === null ? '移除未完成写入' : '恢复原内容' })), sharedHosts: [], updateReasons: [] };
        }
        if (plan.reuse) { return { id, reused: true, reason: plan.reuse.reason, files: [] }; }
        const files = plan.edits.map(edit => ({ path: edit.path, section: edit.section,
            kind: edit.before === null ? '新增' : edit.after === null ? '移除' : '覆盖' }));
        if (plan.next) { files.unshift({ path: plan.next.directory, kind: '部署本机能力' }); }
        return { id, files, reason: plan.reason, sharedHosts: plan.sharedHosts, updateReasons: plan.updateReasons,
            installedVersion: plan.ledger.record?.version, availableVersion: plan.next?.version };
    }

    async recoverable(edits) {
        const matches = [];
        for (const edit of [...edits].reverse()) {
            const current = await readTarget(edit.path);
            if (current.content === edit.after && (edit.after === null || current.mode === edit.mode)) {
                matches.push(edit);
            }
        }
        return matches;
    }

    async rollback(edits, check) {
        for (const edit of edits) {
            await replaceTarget(edit.path, edit.after, edit.before, edit.beforeMode, check, edit.mode);
        }
    }

    async recovery(ctx, ledger) {
        const journal = await readJson(ledger.journal, null);
        if (!journal) { return null; }
        if (typeof journal.operationId !== 'string' || !Array.isArray(journal.edits) ||
            journal.edits.some(edit => !path.isAbsolute(edit.path || '') ||
                ![edit.before, edit.after].every(value => value === null || typeof value === 'string') ||
                ![edit.mode, edit.beforeMode].every(mode => Number.isInteger(mode) && mode >= 0 && mode <= 0o777))) {
            throw new Error('未完成的接入记录无法校验');
        }
        const git = await checkout(ctx.root);
        const current = await readJson(ledger.file, null);
        const edits = current?.operationId === journal.operationId ? [] : await this.recoverable(journal.edits);
        await this.assertContext(ctx, git);
        return { journal, edits, git, fingerprint: digest(JSON.stringify([git, current, journal, edits])) };
    }

    async profileLock(ctx, edits, operation, profileFile) {
        const profile = ctx.host === 'dsh' && edits.find(edit => path.basename(edit.path) === 'cordis.patch.yml');
        const file = profile?.path || profileFile;
        return file ? require('./dsh-registration').withDshProfileLock(file, operation) : operation();
    }

    async stage(plan) {
        const { next, desired, ledger, ctx, git } = plan;
        if (!next) { return; }
        const files = desired.snapshot.files.map(file => ({ ...file, path: (next.kind === 'skill' ? 'skill/' : 'source/') + file.path }));
        await putSnapshot(next.directory, files, next.revision, () => this.assertContext(ctx, git), async directory => {
            const snapshotFile = path.join(directory, 'snapshot.json');
            await writeJson(snapshotFile, { schema: 1, root: next.root, host: next.host, id: next.id, version: next.version,
                revision: next.revision, config: desired.config, configRevision: next.configRevision, activeFile: ledger.file });
            await desired.runtime?.stage({ directory, snapshotFile });
        });
        next.files = [];
        for (const file of files) {
            const expected = digest(Buffer.from(file.data, 'base64'));
            if (digest(await fs.readFile(path.join(next.directory, file.path))) !== expected) { throw new Error('本机能力快照校验失败'); }
            next.files.push({ path: file.path, digest: expected });
        }
        for (const file of desired.runtime?.files || []) {
            if (!relativeFile(file.path) || digest(await fs.readFile(path.join(next.directory, file.path))) !== file.digest) {
                throw new Error('本机能力运行文件校验失败');
            }
            next.files.push(file);
        }
    }

    enqueue(operation) {
        const work = this.pending.then(operation);
        this.pending = work.catch(() => {});
        return work;
    }

    apply({ projectId, planId }) {
        return this.enqueue(async () => {
            const original = this.plans.get(planId);
            this.plans.delete(planId);
            if (!original || original.expires < Date.now() || original.request.projectId !== projectId) { throw branchChanged(); }
            const ctx = await this.context(original.request);
            const ledger = await this.ledger(ctx, original.request.capabilityId);
            const recovery = await this.recovery(ctx, ledger);
            if (original.recovery) {
                if (recovery?.fingerprint !== original.fingerprint) { throw branchChanged(); }
                return this.profileLock(ctx, recovery.edits, async () => {
                    if ((await this.recovery(ctx, ledger))?.fingerprint !== original.fingerprint) { throw branchChanged(); }
                    const check = () => this.assertContext(ctx, recovery.git);
                    await this.rollback(recovery.edits, check);
                    await check();
                    await fs.unlink(ledger.journal);
                    return { ok: true, recovered: true };
                });
            }
            if (recovery) { throw branchChanged(); }
            const plan = await this.plan(original.request);
            if (plan.fingerprint !== original.fingerprint) { throw branchChanged(); }
            const check = () => this.assertContext(plan.ctx, plan.git);
            if (plan.reuse) { return { ok: true, reused: true }; }
            await this.stage(plan);
            await check();
            return this.profileLock(ctx, plan.edits, async () => {
                await check();
                const journal = { operationId: planId, edits: plan.edits };
                await writeJson(ledger.journal, journal);
                const applied = [];
                try {
                    for (const edit of plan.edits) {
                        await replaceTarget(edit.path, edit.before, edit.after, edit.mode, check, edit.beforeMode);
                        applied.push(edit);
                    }
                    await check();
                    if (plan.next) {
                        const reason = await this.observed(plan.ctx, plan.next);
                        if (reason) { throw new Error(reason + '，请重新预览'); }
                    }
                    await check();
                    if (plan.next) { await writeJson(ledger.file, { ...plan.next, operationId: planId }); }
                    else { await writeJson(ledger.file, { removed: true, root: ctx.root, host: ctx.host,
                        id: original.request.capabilityId, operationId: planId }); }
                } catch (error) {
                    await this.rollback(await this.recoverable(applied), check);
                    await fs.unlink(ledger.journal);
                    throw error;
                }
                await fs.unlink(ledger.journal);
                return { ok: true };
            }, plan.next?.dsh?.file || ledger.record?.dsh?.file);
        });
    }
}

module.exports = { AgentInstallation, checkout };
