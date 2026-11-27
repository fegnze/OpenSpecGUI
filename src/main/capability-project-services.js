'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { FeishuDefectBinding, supportsProjectSkill } = require('./feishu-defect-binding');
const { DefectAuth } = require('./defect-auth');
const { DefectNotifications } = require('./defect-notifications');
const { ScopedDocumentConnections } = require('./scoped-document-connections');
const { missingToolScopes } = require('./document-connections');
const { supportsFullFeishuTools } = require('./feishu-document-tools');
const { parseWikiUrl, verifyWikiRoot, canBrowseWikiNodes, canCreateWikiNode } = require('./feishu-wiki-tools');
const { CvMcpConnection } = require('./cv-mcp-connection');
const { readCvTeamToken } = require('./cv-team-token');
const { CvClaudeRegistration } = require('./cv-claude-registration');
const { readJson, writeJson } = require('./local-config');

const hash = text => createHash('sha256').update(text).digest('hex');
const PROJECT_HOSTS = ['codex', 'claude', 'dsh'];
const LEGACY_AUTHORIZATION_CONFLICT = '当前项目已有多份不同或无法读取的文档授权，请重新授权一次以选定项目账号。';

function differentSettings(candidates) {
    const first = candidates[0];
    return candidates.length > 1 && candidates.some(candidate => !isDeepStrictEqual(candidate.data, first.data) ||
        !isDeepStrictEqual(candidate.projectLinkPreference, first.projectLinkPreference));
}

function isReadOnlyFeishuGrant(record) {
    const scopes = record?.grantedScopes;
    return Array.isArray(scopes) && scopes.includes('docx:document:readonly') &&
        scopes.every(scope => ['docx:document:readonly', 'offline_access', 'user_profile'].includes(scope));
}

function authorizationKeys(record) {
    const keys = [];
    if (record.account) { keys.push('account:' + record.account); }
    if (record.authorizationId) { keys.push('authorization:' + record.authorizationId); }
    const credential = record.installedCredential || record.credentialReference;
    if (credential) { keys.push('credential:' + credential); }
    return keys;
}

function sameAuthorization(candidates) {
    if (candidates.length < 2) { return true; }
    const identity = authorizationKeys(candidates[0].record);
    return identity.some(key => candidates.every(candidate => authorizationKeys(candidate.record).includes(key)));
}

function preferredAuthorization(provider, candidates, now) {
    const usable = record => Boolean(record.refreshToken) || record.expiresAt > now;
    return candidates.sort(({ record: left }, { record: right }) =>
        Number(usable(right)) - Number(usable(left)) ||
        missingToolScopes(provider, left).length - missingToolScopes(provider, right).length ||
        Number(Boolean(right.verifiedAt)) - Number(Boolean(left.verifiedAt)) ||
        (Date.parse(right.verifiedAt) || 0) - (Date.parse(left.verifiedAt) || 0))[0];
}

/** 为一个已启用能力的工作树和宿主打开独立服务。凭据和配置文件留在用户数据目录。 */
class CapabilityProjectServices {
    constructor(options) {
        this.options = { ...options, accountQueues: new Map(), accounts: path.join(options.userDataPath, 'capability-projects', 'personal', 'document-accounts') };
        this.scopes = new Map();
        this.referenceQueue = Promise.resolve();
        this.legacy = { cvConnection: new CvMcpConnection(options), documentConnections: new ScopedDocumentConnections(this.options) };
        this.references = path.join(options.userDataPath, 'capability-projects', 'personal');
        this.cvClaudeRegistration = options.cvClaudeRegistration || new CvClaudeRegistration(options);
    }

    get(ctx) {
        const key = hash(ctx.root) + '/' + ctx.host;
        if (!this.scopes.has(key)) {
            const local = { ...this.options, userDataPath: path.join(this.options.userDataPath, 'capability-projects', key) };
            const defectBinding = new FeishuDefectBinding(local);
            const documentConnections = new ScopedDocumentConnections({ ...local, projectOAuth: ctx.host === 'shared' });
            const defectNotifications = new DefectNotifications({ ...local, encryptedStorage: documentConnections });
            this.scopes.set(key, {
                key, defectBinding, defectNotifications, migrationQueue: Promise.resolve(),
                defectAuth: new DefectAuth({ binding: defectBinding, notifications: defectNotifications, openExternal: local.openExternal }),
                cvConnection: new CvMcpConnection(ctx.host === 'shared'
                    ? { ...local, readTeamToken: local.readTeamToken || readCvTeamToken } : local), documentConnections
            });
        }
        return this.scopes.get(key);
    }

    cvProjectConnections(ctx) {
        const connection = this.get({ ...ctx, host: 'shared' }).cvConnection;
        const legacy = Object.fromEntries(PROJECT_HOSTS.map(host => [host, this.get({ ...ctx, host }).cvConnection]));
        return { connection, legacy };
    }

    projectCvConnection(ctx, operation, settings, check) {
        const { connection, legacy } = this.cvProjectConnections(ctx);
        switch (operation) {
        case 'status': return connection.projectStatus(legacy);
        case 'connect': return connection.projectConnect(settings, legacy, check);
        case 'verify': return connection.projectVerify(legacy, check);
        case 'disconnect': return connection.projectDisconnect(check);
        default: throw new Error('不支持此项目 MCP 连接操作');
        }
    }

    projectCvAuthorization(ctx) {
        const { connection, legacy } = this.cvProjectConnections(ctx);
        return connection.projectAuthorizationHeaders(legacy);
    }

    async defect(ctx, { migrateNotifications = true, allowUnavailableNotifications = false } = {}) {
        const scope = this.get(ctx);
        if (ctx.migratedProject) {
            const local = await scope.defectBinding.context(ctx.projectId);
            if (local.root !== ctx.root) { throw new Error('当前工作树已变化，请重新选择'); }
            if (!await scope.defectBinding.selected(local)) {
                const old = new FeishuDefectBinding(this.options);
                const prior = await old.status(ctx.projectId);
                if (prior.configured) { await scope.defectBinding.importLegacy(ctx.projectId, prior.path); }
            }
        }
        if (!supportsProjectSkill(ctx.bindingVersion)) { return { ...scope, migration: { project: [], notifications: [] } }; }
        const shared = this.get({ ...ctx, host: 'shared' });
        return this.migrateDefect(shared, async () => {
            const project = await this.migrateDefectArea(shared, ctx, 'project');
            let notifications = [];
            let notificationsUnavailable = false;
            if (migrateNotifications) {
                try { notifications = await this.migrateDefectArea(shared, ctx, 'notifications'); }
                catch (error) {
                    if (!allowUnavailableNotifications) { throw error; }
                    notificationsUnavailable = true;
                }
            }
            return { ...shared, migration: { project, notifications }, notificationsUnavailable };
        });
    }

    migrateDefect(scope, work) {
        const run = scope.migrationQueue.then(work);
        scope.migrationQueue = run.catch(() => {});
        return run;
    }

    async defectCandidates(shared, ctx, area) {
        if (area === 'project') {
            const local = await shared.defectBinding.context(ctx.projectId);
            if (local.root !== ctx.root) { throw new Error('当前工作树已变化，请重新选择'); }
            if (await shared.defectBinding.hasProject(ctx.projectId)) { return []; }
        } else if (await shared.defectNotifications.storedRecord()) { return []; }

        const candidates = [];
        for (const host of PROJECT_HOSTS) {
            const previous = this.get({ ...ctx, host });
            if (area === 'project') {
                const source = await previous.defectBinding.context(ctx.projectId);
                if (source.root !== ctx.root) { throw new Error('当前工作树已变化，请重新选择'); }
                const candidate = await previous.defectBinding.projectCandidate(source, true, { forMigration: true });
                if (candidate) { candidates.push({ host, ...candidate }); }
            } else {
                const source = previous.defectNotifications;
                const record = await source.storedRecord();
                if (record) {
                    const { revision, ...data } = record;
                    candidates.push({ host, source, record, data });
                }
            }
        }
        return candidates;
    }

    async defectInstallationCandidate(shared, ctx, area) {
        const candidates = await this.defectCandidates(shared, ctx, area);
        if (differentSettings(candidates)) {
            throw new Error(area === 'project' ? '请在「项目配置」选择要沿用的宿主配置' : '请在「账号与授权」选择要沿用的消息配置');
        }
        const candidate = candidates[0];
        if (candidate?.projectLinkNeedsLookup) { throw new Error('请先在工作台查询并保存更新后的团队飞书项目链接'); }
        return candidate || null;
    }

    async migrateDefectArea(shared, ctx, area) {
        const candidates = await this.defectCandidates(shared, ctx, area);
        if (differentSettings(candidates)) { return candidates.map(candidate => candidate.host); }
        if (candidates.length) { await this.storeDefectCandidate(shared, ctx, area, candidates[0]); }
        return [];
    }

    storeDefectCandidate(shared, ctx, area, candidate, checkBinding) {
        if (area === 'project') { return shared.defectBinding.adoptProject(ctx.projectId, candidate, checkBinding); }
        return shared.defectNotifications.adopt(candidate.source, candidate.record, { bindingVersion: ctx.bindingVersion, check: checkBinding });
    }

    adoptDefectSettings(ctx, area, sourceHost, checkBinding) {
        if (!supportsProjectSkill(ctx.bindingVersion) || !['project', 'notifications'].includes(area) || !PROJECT_HOSTS.includes(sourceHost)) {
            throw new Error('飞书缺陷配置来源无效');
        }
        const shared = this.get({ ...ctx, host: 'shared' });
        return this.migrateDefect(shared, async () => {
            await checkBinding();
            const candidates = await this.defectCandidates(shared, ctx, area);
            const selected = candidates.find(candidate => candidate.host === sourceHost);
            if (!selected || !differentSettings(candidates)) { throw new Error('原配置已变化，请重新打开设置'); }
            await this.storeDefectCandidate(shared, ctx, area, selected, checkBinding);
        });
    }

    async defectNotificationsForRuntime(ctx) {
        const legacy = this.get(ctx).defectNotifications;
        if (!supportsProjectSkill(ctx.bindingVersion)) { return legacy; }
        const shared = this.get({ ...ctx, host: 'shared' });
        return this.migrateDefect(shared, async () => {
            await this.migrateDefectArea(shared, ctx, 'notifications');
            return await shared.defectNotifications.storedRecord() ? shared.defectNotifications : legacy;
        });
    }

    async projectDocuments(ctx, provider, { adopt = false, check } = {}) {
        const documents = this.get({ ...ctx, host: 'shared' }).documentConnections;
        const resolve = async () => {
            let record;
            try { record = await documents.read(provider); }
            catch (error) {
                if (error.code !== 'DOCUMENT_AUTH_REFERENCE_INVALID') { throw error; }
                return { documents, message: error.message, reconnect: true };
            }
            if (record || await documents.hasImportMarker(provider)) { return { documents, record }; }
            const previous = PROJECT_HOSTS.map(host => this.get({ ...ctx, host }).documentConnections);
            const results = await Promise.allSettled(previous.map(source => source.read(provider)));
            const candidates = results.flatMap((result, index) => result.status === 'fulfilled' && result.value
                ? [{ source: previous[index], record: result.value }] : []);
            if (results.some(result => result.status === 'rejected') || !sameAuthorization(candidates)) {
                return { documents, message: LEGACY_AUTHORIZATION_CONFLICT };
            }
            const selected = preferredAuthorization(provider, candidates, documents.now());
            if (!adopt || !selected) { return { documents, record: selected?.record }; }
            check?.(selected.record);
            return { documents, record: await documents.shareAuthorization(provider, selected.source, selected.record, selected.record) };
        };
        return adopt ? documents.accountLock(provider, resolve) : resolve();
    }

    async projectDocumentConnection(ctx, provider, operation, settings, check) {
        const binding = { feishuDocumentTools: provider === 'feishu', googleDriveContent: provider === 'google-drive' };
        if (operation === 'status' || operation === 'verify') {
            const { documents, message, record, reconnect } = await this.projectDocuments(ctx, provider, { adopt: operation === 'verify' });
            if (operation === 'verify') {
                if (message) { throw new Error(message); }
                return documents.verify(provider, binding);
            }
            const status = await documents.status(provider, binding).catch(error => {
                if (!reconnect || error.code !== 'DOCUMENT_AUTH_REFERENCE_INVALID') { throw error; }
                return documents.summary(provider, null, documents.pending.get(provider)?.kind === 'connect', binding);
            });
            if (status.state !== 'disconnected') { return status; }
            if (record) { return documents.summary(provider, record, false, binding); }
            return message ? { ...status, message } : status;
        }
        const documents = this.get({ ...ctx, host: 'shared' }).documentConnections;
        if (operation === 'authorizeGoogleDriveContent' && provider === 'google-drive') {
            return documents.connect(provider, null, { ...binding, check, prepare: async () => {
                await check?.();
                const { record, message } = await this.projectDocuments(ctx, provider);
                if (message) { throw new Error(message); }
                if (!record) { throw new Error('请先连接 Google Drive。'); }
                return {
                    settings: { clientId: record.clientId, clientSecret: record.clientSecret, clientIdSource: record.clientIdSource },
                    binding: { verifyDocument: Boolean(record.verifiedAt) }
                };
            } });
        }
        if (operation === 'connect') {
            if (!Object.keys(settings || {}).length) { return documents.connect(provider, settings, binding); }
            binding.prepare = async () => {
                const { record: prior } = await this.projectDocuments(ctx, provider);
                const priorWiki = provider === 'feishu' && canBrowseWikiNodes(prior?.grantedScopes);
                return { settings: documents.projectAuthSettings(provider, settings, prior),
                    binding: { check, ...(priorWiki && {
                        feishuWiki: canCreateWikiNode(prior.grantedScopes) ? true : 'browse', wikiRoot: prior.wikiRoot
                    }) } };
            };
            return documents.connect(provider, null, binding);
        }
        if (operation === 'cancelAuthorization') { return documents.cancelAuthorization(provider, binding); }
        if (operation === 'disconnect') {
            return documents.disconnect(provider, { suppressLegacyImport: true,
                legacySettings: async () => (await this.projectDocuments(ctx, provider)).record });
        }
        throw new Error('项目文档服务不支持此连接操作');
    }

    async projectWiki(ctx, operation, url, check) {
        const provider = 'feishu';
        const rootUrl = operation === 'bindWikiRoot' ? parseWikiUrl(url) : null;
        const binding = { feishuDocumentTools: true };
        if (operation === 'authorizeWiki') {
            const documents = this.get({ ...ctx, host: 'shared' }).documentConnections;
            return documents.connect(provider, null, { ...binding, feishuWiki: true, check, prepare: async () => {
                await check?.();
                const { record, message } = await this.projectDocuments(ctx, provider);
                if (message) { throw new Error(message); }
                if (!record) { throw new Error('请先连接飞书文档。'); }
                return { settings: { clientId: record.clientId, clientSecret: record.clientSecret, clientIdSource: record.clientIdSource,
                    documentId: record.documentId },
                    binding: { wikiRoot: record.wikiRoot, verifyDocument: Boolean(record.verifiedAt) } };
            } });
        }
        const { documents, message, record } = await this.projectDocuments(ctx, provider, { adopt: true });
        if (message) { throw new Error(message); }
        if (!record) { throw new Error('请先连接飞书文档。'); }
        return documents.exclusive(provider, 'wiki-root', async signal => {
            const current = await documents.read(provider);
            if (!current) { throw new Error('飞书文档连接已变化，请重新连接。'); }
            let wikiRoot;
            if (rootUrl) {
                if (!canBrowseWikiNodes(current.grantedScopes)) { throw new Error('请先完成飞书 Wiki 授权。'); }
                wikiRoot = await documents.authorizedRequest(provider, current, value => verifyWikiRoot(documents, rootUrl, signal, value));
            }
            await check?.();
            await documents.writeWikiRoot(wikiRoot);
            return documents.summary(provider, { ...current, wikiRoot }, false, binding);
        });
    }

    async reusable(provider, scope, acceptsGrant) {
        const recorded = await readJson(path.join(this.references, provider + '.json'), []);
        const keys = Array.isArray(recorded) ? recorded : [recorded];
        for (const key of [...keys, null]) {
            let source = this.legacy;
            if (key !== null) {
                if (typeof key !== 'string' || !/^[a-f0-9]{64}\/(codex|claude|dsh)$/.test(key) || key === scope.key) { continue; }
                const local = { ...this.options, userDataPath: path.join(this.options.userDataPath, 'capability-projects', key) };
                source = { cvConnection: new CvMcpConnection(local), documentConnections: new ScopedDocumentConnections(local) };
            }
            if (acceptsGrant) {
                if (acceptsGrant(await source.documentConnections.read(provider))) { return source; }
                continue;
            }
            const file = provider === 'cv-test1' ? source.cvConnection.file : path.join(source.documentConnections.directory, provider + '.enc');
            try { await fs.access(file); return source; }
            catch (error) { if (error.code !== 'ENOENT') { throw error; } }
        }
        return null;
    }

    rememberAccount(provider, key, active) {
        const file = path.join(this.references, provider + '.json');
        const run = this.referenceQueue.then(async () => {
            const old = await readJson(file, []);
            const previous = (Array.isArray(old) ? old : [old]).filter(value => value !== key);
            await writeJson(file, active ? [key, ...previous] : previous);
        });
        this.referenceQueue = run.catch(() => {});
        return run;
    }

    async connection(ctx, provider, operation, settings, checkBinding) {
        const scope = this.get(ctx);
        const cv = provider === 'cv-test1';
        const registration = cv && ctx.host === 'claude' && !ctx.preparedOnly ? this.cvClaudeRegistration : null;
        const withRegistration = (result, host) => ({
            ...result, hostRegistration: host.state, hostRegistrationMessage: host.message
        });
        const install = async result => {
            try { return withRegistration(result, await registration.install(ctx, checkBinding)); }
            catch (error) {
                const actual = await registration.status(ctx);
                return withRegistration(result, {
                    state: actual.state === 'missing' ? 'unavailable' : actual.state,
                    message: actual.message || (error.code === 'CV_CLAUDE_REGISTRATION_ERROR' ? error.message :
                        'Claude Code 接入失败，可使用已保存的令牌重试。')
                });
            }
        };
        if (operation === 'install') {
            if (!registration) { throw new Error('当前宿主不支持此接入操作'); }
            const current = await scope.cvConnection.status();
            if (!current.connected) { throw new Error('请先填写个人 Bearer Token'); }
            return install(current);
        }
        const feishuReadOnly = provider === 'feishu' && ctx.bindingVersion === '1.0.0';
        const feishuDocumentTools = provider === 'feishu' && supportsFullFeishuTools(ctx.bindingVersion);
        const binding = { feishuReadOnly, feishuDocumentTools };
        let acceptsGrant = feishuReadOnly ? isReadOnlyFeishuGrant : undefined;
        if (feishuDocumentTools) {
            acceptsGrant = record => missingToolScopes(provider, record).length === 0;
        }
        const documents = scope.documentConnections;
        if (operation === 'cancelAuthorization') {
            if (cv) { throw new Error('只有文档服务支持取消浏览器授权'); }
            return documents.cancelAuthorization(provider, binding);
        }
        if (operation === 'status') {
            const result = cv ? await scope.cvConnection.status() : await documents.status(provider, binding);
            const status = { ...result, canReuse: !result.connected && Boolean(await this.reusable(provider, scope, acceptsGrant)) };
            return registration ? withRegistration(status, await registration.status(ctx)) : status;
        }
        if (operation === 'reuse') {
            const source = await this.reusable(provider, scope, acceptsGrant);
            if (!source) { throw new Error('没有可复用的个人授权'); }
            const selected = cv ? await scope.cvConnection.reuseFrom(source.cvConnection) :
                await documents.reuseFrom(provider, source.documentConnections, settings, acceptsGrant);
            await this.rememberAccount(provider, scope.key, true);
            return registration ? install(selected) : selected;
        }
        const result = cv ? await scope.cvConnection[operation](settings) :
            await documents[operation](provider, settings, binding);
        if (operation === 'connect') { await this.rememberAccount(provider, scope.key, true); }
        if (operation === 'disconnect') {
            await this.rememberAccount(provider, scope.key, false);
            if (registration) {
                try { return withRegistration(result, await registration.remove(ctx, checkBinding)); }
                catch {
                    return withRegistration(result, {
                        state: 'unavailable', message: '令牌已移除，Claude Code 本机登记未能清理。'
                    });
                }
            }
        }
        if (registration && operation === 'connect') { return install(result); }
        return registration ? withRegistration(result, await registration.status(ctx)) : result;
    }

    dispose() {
        for (const scope of this.scopes.values()) { scope.defectAuth.dispose(); }
    }
}

module.exports = { CapabilityProjectServices };
