'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { constants } = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const semver = require('semver');
const { InstalledCredentialVault } = require('./installed-credential-vault.cjs');
const { missingToolScopes, GOOGLE_DRIVE_SCOPE } = require('./document-connections');
const { supportsFeishuWikiTools } = require('./feishu-document-tools');
const { supportsGoogleDriveContent } = require('./google-drive-tools');
const { documentCredentialReference } = require('./scoped-document-connections');
const { findCli } = require('./local-cli');
const { ENDPOINT } = require('./cv-mcp-connection');
const { DEFAULT_CALLBACK } = require('./defect-notifications');
const { readBundledMapping } = require('./feishu-recipient-mapping');

const hash = value => createHash('sha256').update(value).digest('hex');
const files = [
    'installed-capability-runtime.cjs', 'installed-defect-startup.cjs', 'installed-credential-vault.cjs', 'local-config.js',
    'document-connections.js', 'team-capability-defaults.js', 'document-oauth-loopback.js', 'feishu-document-tools.js', 'feishu-wiki-tools.js',
    'google-drive-tools.js', 'google-drive-content-tools.js', 'google-docs-tools.js',
    'defect-notification-request.js', 'defect-notifications.js', 'feishu-defect-team-defaults.js'
];
const runtimeIds = ['feishu-defect-agent', 'cv-test1', 'feishu', 'google-drive'];

function runtimeStorage({ installDataPath, userDataPath }) {
    return installDataPath ? { installDataPath } : { userDataPath };
}

function runtimeVault({ installDataPath, userDataPath }) {
    return new InstalledCredentialVault(installDataPath || userDataPath, { standalone: Boolean(installDataPath) });
}

async function prepareDocument(options) {
    const { id, ctx, services, installDataPath } = options;
    const { record, message } = await services.projectDocuments(ctx, id);
    if (message) { throw new Error(message); }
    if (!record?.accessToken) { throw new Error('请先在工作台完成文档服务授权'); }
    if (record.expiresAt <= Date.now() && !record.refreshToken) {
        throw new Error('文档服务授权已过期，请在工作台重新授权');
    }
    if (missingToolScopes(id, record).length) {
        throw new Error(id === 'feishu' ? '请补全飞书文档读写、知识库和评论权限后重新授权' :
            '请重新授权 Google Drive 文件元数据访问');
    }
    if (id === 'google-drive' && supportsGoogleDriveContent(ctx.bindingVersion) && !record.grantedScopes.includes(GOOGLE_DRIVE_SCOPE)) {
        throw new Error('请先在上方授权 Google Drive 读写');
    }
    const settings = current => {
        const config = { credential: documentCredentialReference(current), documentId: current.documentId || null,
            scopes: [...(current.grantedScopes || [])].sort() };
        if (id === 'feishu' && supportsFeishuWikiTools(ctx.bindingVersion) && current.wikiRoot) {
            const { url, spaceId, nodeToken, title } = current.wikiRoot;
            config.wikiRoot = { url, spaceId, nodeToken, title };
        }
        return config;
    };
    const selected = settings(record);
    const check = current => {
        if (!current?.accessToken || (current.expiresAt <= Date.now() && !current.refreshToken) ||
            JSON.stringify(settings(current)) !== JSON.stringify(selected)) {
            throw new Error('文档授权或配置已变化，请重新预览接入');
        }
    };
    return {
        config: { ...runtimeStorage(options), ...selected },
        dependencies: ['系统钥匙串', '文档服务 OAuth 授权'],
        stage: async () => {
            const { documents, record: current, message: changed } = await services.projectDocuments(ctx, id, { adopt: true, check });
            if (changed) { throw new Error(changed); }
            check(current);
            await documents.persistInstalledCredential(id, selected.credential, installDataPath ? runtimeVault(options) : undefined, check);
        }
    };
}

async function prepareCv(options) {
    const { ctx, services } = options;
    const { Authorization: authorization } = await services.projectCvAuthorization(ctx);
    const credential = 'cv-' + hash(authorization);
    return {
        config: { ...runtimeStorage(options), credential, endpoint: ENDPOINT },
        dependencies: ['系统钥匙串', 'CV 测试一服 MCP 凭据'],
        stage: async () => {
            if ((await services.projectCvAuthorization(ctx)).Authorization !== authorization) {
                throw new Error('CV MCP 授权已变化，请重新预览接入');
            }
            await runtimeVault(options).write(credential, { authorization });
        }
    };
}

async function privateMapping(file) {
    let handle;
    try { handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (error.code === 'ENOENT') { return null; } throw error; }
    try {
        const stat = await handle.stat({ bigint: true });
        if (!stat.isFile() || stat.mode & 0o077n || stat.uid !== BigInt(process.getuid()) || stat.size > 1024n * 1024n) {
            throw new Error('收件人映射文件无法安全读取');
        }
        const bytes = Buffer.alloc(Number(stat.size) + 1);
        let length = 0;
        while (length < bytes.length) {
            const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
            if (!bytesRead) { break; }
            length += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        if (length !== Number(stat.size) || stat.mtimeNs !== after.mtimeNs || stat.ctimeNs !== after.ctimeNs) {
            throw new Error('收件人映射在读取时已变化');
        }
        return JSON.parse(bytes.toString('utf8', 0, length));
    } finally { await handle.close(); }
}

function validMapping(mapping, appId) {
    return mapping?.version === 1 && mapping.app_id === appId && mapping.actors &&
        typeof mapping.actors === 'object' && !Array.isArray(mapping.actors);
}

function verifiedMapping(mapping, appId, actor) {
    if (!validMapping(mapping, appId)) { return null; }
    const target = Object.hasOwn(mapping.actors, actor) ? mapping.actors[actor] : null;
    if (target?.receive_id_type !== 'open_id' || !/^ou_[A-Za-z0-9]+$/.test(target.receive_id || '')) { return null; }
    return { version: 1, app_id: appId, actors: { [actor]: { receive_id_type: target.receive_id_type, receive_id: target.receive_id } } };
}

async function recipientMapping({ stateDir, binding, appId, actor, bundledMapping, savedMapping, readRemoteMap }) {
    if (bundledMapping?.app_id === appId) { return verifiedMapping(bundledMapping, appId, actor); }
    const saved = verifiedMapping(savedMapping, appId, actor);
    if (saved) { return saved; }
    try {
        const source = binding.identity_source;
        let mapping = source ? await readRemoteMap(source, appId) :
            await privateMapping(path.join(stateDir, 'identities.json'));
        // 旧版仅在远端映射中要求 app_id。项目私有文件从当前配置沿用该标识。
        if (!source && mapping?.app_id === undefined && mapping?.version === 1) { mapping = { ...mapping, app_id: appId }; }
        if (mapping && !validMapping(mapping, appId)) {
            throw new Error('收件人映射未标识当前飞书消息应用');
        }
        const current = verifiedMapping(mapping, appId, actor);
        if (!current && mapping && Object.hasOwn(mapping.actors, actor)) { throw new Error('收件人映射格式无效'); }
        return current;
    } catch { throw new Error('暂时无法核验飞书收件人映射，请检查映射来源后刷新'); }
}

const repositoryCodes = new Set(['REPOSITORY_SELECTION_REQUIRED', 'REPOSITORY_ROUTE', 'REPOSITORY_REQUIRED',
    'REPOSITORY_SCOPE', 'REMOTE_REQUIRED', 'REPOSITORY_IDENTITY', 'REPOSITORY_CONFIG']);
const deliveryPhases = { validate: '验证', commit: '提交', push: '推送', publish: '发布', verify: '发布核验' };
// 1.6.13 起 Agent 只询问任务参数，接入前由工作台核验固定配置与授权。旧版本保留各自的启动内补齐流程。
const gatesStartup = version => Boolean(semver.valid(version)) && semver.gte(version, '1.6.13');

/**
 * Inspect the fixed project prerequisites with the selected Skill's own preparation logic.
 * Task choices such as sources, branch and QA group stay with the Agent startup questions.
 */
async function projectReadiness(prepareProject, binding, root) {
    if (typeof prepareProject !== 'function') { return; }
    let result;
    try {
        result = await prepareProject(binding, { cwd: root, bindingDir: root, worktree: root, input: { mode: 'repair' },
            notificationInspector: async () => ({ ready: true }) });
    } catch { throw new Error('无法核对当前工作树与「项目配置」的绑定，请检查 Git 工作树后刷新'); }
    const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
    if (diagnostics.some(({ code }) => repositoryCodes.has(code))) {
        throw new Error('当前 Git 工作树与「项目配置」的仓库绑定不匹配，或缺少可用的 origin。请核对项目配置中的仓库后刷新');
    }
    // 未配置的交付阶段由 Agent 按本轮工作分支和发布管道完成，这里只核对项目已配置的命令。
    const phaseName = phase => deliveryPhases[phase] || phase;
    const configuration = diagnostics.find(({ code }) => code === 'DELIVERY_CONFIGURATION_REQUIRED');
    if (configuration) {
        throw new Error('「项目配置」中修复交付的' + phaseName(configuration.phase) + '阶段命令格式无效，请修正或移除该阶段');
    }
    const program = phase => {
        const routes = (binding.repositories || []).filter(item => item?.delivery?.[phase]);
        const hook = routes.length === 1 ? routes[0].delivery[phase] : null;
        const argv = Array.isArray(hook) ? hook : hook?.argv;
        return Array.isArray(argv) && typeof argv[0] === 'string' ? argv[0] : '';
    };
    // Bare command names resolve through the host session PATH; the Agent startup checks those.
    const missing = diagnostics.find(({ code, phase }) => code === 'DELIVERY_EXECUTABLE_REQUIRED' && /[\\/]/.test(program(phase)));
    if (missing) { throw new Error('「项目配置」中修复交付的' + phaseName(missing.phase) + '阶段程序不可用，请恢复程序或修正路径'); }
    if (diagnostics.some(({ code }) => code === 'HANDOFF_DIRECTORY_REQUIRED')) {
        throw new Error('「项目配置」的缺陷交接目录不在当前工作树内，请修正后刷新');
    }
}

async function prepareDefect(options) {
    const { ctx, services, installDataPath, skillSource, catalogRoot = path.resolve(__dirname, '../capabilities') } = options;
    // Saved project settings are shared, while runtime checkpoints retain their worktree/host scope.
    const shared = services.get({ ...ctx, host: 'shared' });
    const scoped = services.get(ctx);
    const scope = await shared.defectBinding.context(ctx.projectId);
    const hostScope = await scoped.defectBinding.context(ctx.projectId);
    const candidate = await shared.defectBinding.projectCandidate(scope) || await services.defectInstallationCandidate(shared, ctx, 'project');
    if (!candidate) { throw new Error('请先在工作台保存飞书缺陷项目设置'); }
    if (candidate.data.host !== 'project.feishu.cn' && candidate.data.host !== 'meegle.com') {
        throw new Error('当前项目站点尚未支持独立飞书缺陷接入');
    }
    const [sharedRecord, cli] = await Promise.all([shared.defectNotifications.storedRecord(), findCli('meegle')]);
    if (!cli) { throw new Error('请在「项目配置」安装 Meegle CLI'); }
    const formerNotice = sharedRecord ? null : await services.defectInstallationCandidate(shared, ctx, 'notifications');
    const notifications = formerNotice?.source || shared.defectNotifications;
    const notice = notifications.resolveRecord(sharedRecord || formerNotice?.record);
    if (!notice.appId || !notice.appSecret) { throw new Error('请在「飞书消息应用」保存 App ID 和 App Secret'); }
    const skillRoot = path.dirname(skillSource);
    const [meegleModule, identityModule, preparationModule] = await Promise.all(
        ['meegle.mjs', 'identity-map.mjs', 'preparation.mjs'].map(file => import(pathToFileURL(path.join(skillRoot, 'scripts', 'lib', file)).href)));
    const gated = gatesStartup(ctx.bindingVersion);
    if (gated) { await projectReadiness(preparationModule.prepareProject, candidate.data, ctx.root); }
    const { MeegleClient, runMeegleCommand } = meegleModule;
    const binding = candidate.data;
    const client = new MeegleClient({ command: [cli.file], host: binding.host, profile: binding.cli?.profile,
        timeoutMs: 8000,
        runCommand: (argv, request) => runMeegleCommand(argv, { ...request, env: { ...request.env, PATH: cli.dirs.join(path.delimiter) } }) });
    let actor;
    try { actor = (await client.identity()).id; }
    catch { throw new Error('请在工作台核验 Meegle 项目账号后重试'); }
    try { await notifications.appToken(notice, AbortSignal.timeout(8_000)); }
    catch { throw new Error('飞书消息应用鉴权未通过，请核对 App ID、App Secret、应用状态和网络'); }
    const sourceStateDir = path.join(hostScope.dir, 'runtime');
    const stateDir = installDataPath ? path.join(installDataPath, 'feishu-defect-runs', hash(ctx.root), ctx.host) : sourceStateDir;
    const teamBinding = binding.host === 'project.feishu.cn' && notice.callbackUrl === DEFAULT_CALLBACK;
    const bundledMapping = teamBinding ?
        await readBundledMapping(path.join(catalogRoot, 'feishu-recipient-mapping.json')) : null;
    const mapping = await recipientMapping({ stateDir: sourceStateDir, binding, appId: notice.appId, actor,
        bundledMapping, savedMapping: notice.recipientMapping,
        readRemoteMap: identityModule.readRemoteMap });
    if (gated && !mapping) {
        throw new Error(bundledMapping?.app_id === notice.appId
            ? '随包团队收件人映射中还没有当前飞书项目账号。请在「收件人映射」打开收件人绑定完成首次绑定，团队映射随工作台新版本同步，更新工作台后再接入'
            : '当前飞书项目账号缺少收件人映射。请在「收件人映射」完成绑定，或核对映射来源后刷新');
    }
    const credential = 'defect-' + hash(JSON.stringify([notice.appId, notice.appSecret]));
    return {
        config: { ...runtimeStorage(options), binding, cli: cli.file, cliDirs: cli.dirs, actor, stateDir, appId: notice.appId,
            callbackUrl: notice.callbackUrl, mapping, credential },
        dependencies: ['Meegle CLI', '系统钥匙串', '飞书消息应用凭据', ...(gated ? ['当前账号收件人映射'] : [])],
        stage: async () => {
            const current = await notifications.read();
            candidate.check();
            if (current.appId !== notice.appId || current.appSecret !== notice.appSecret ||
                current.callbackUrl !== notice.callbackUrl || !isDeepStrictEqual(current.recipientMapping, notice.recipientMapping)) {
                throw new Error('飞书消息设置已变化，请重新预览接入');
            }
            await runtimeVault(options).write(credential,
                { appId: notice.appId, appSecret: notice.appSecret, revision: notice.revision });
        }
    };
}

async function prepareInstalledRuntime(options) {
    if (!runtimeIds.includes(options.id)) { return null; }
    const prepare = options.id === 'cv-test1' ? prepareCv : options.id === 'feishu-defect-agent' ? prepareDefect : prepareDocument;
    const materials = Promise.all(files.map(async file => {
        const bytes = await fs.readFile(path.join(__dirname, file));
        return { path: file, bytes, digest: hash(bytes) };
    }));
    const [result, packaged] = await Promise.all([prepare(options), materials]);
    return { ...result, files: packaged.map(({ path, digest }) => ({ path, digest })), async stage({ directory }) {
        for (const file of packaged) {
            await fs.writeFile(path.join(directory, file.path), file.bytes, { mode: 0o600, flag: 'wx' });
        }
        await result.stage();
    } };
}

module.exports = { prepareInstalledRuntime, verifiedMapping, recipientMapping, runtimeIds };
