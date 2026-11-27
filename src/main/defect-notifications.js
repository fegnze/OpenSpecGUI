'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { teamDefaults: bundledDefaults } = require('./feishu-defect-team-defaults');

const DEFAULT_CALLBACK = bundledDefaults.callbackUrl;
const MANAGED_VERSION = '1.6.13';
const supportsManagedNotifications = version => [MANAGED_VERSION, '1.6.12', '1.6.11', '1.6.10', '1.6.9', '1.6.8', '1.6.7', '1.6.6', '1.6.5', '1.6.4', '1.6.3', '1.6.2', '1.6.1', '1.6.0', '1.5.1', '1.5.0', '1.4.0', '1.3.0'].includes(version);
const APP_ID = /^cli_[a-zA-Z0-9]{1,64}$/;
const TOKEN_URL = 'https://accounts.feishu.cn/oauth/v3/token';

function callbackAddress(value) {
    if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\\]/.test(value.trim())) {
        throw new Error('请填写有效的 HTTPS 回调地址');
    }
    if (!value.trim()) { return ''; }
    let url;
    try { url = new URL(value.trim()); }
    catch { throw new Error('请填写有效的 HTTPS 回调地址'); }
    if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href)) {
        throw new Error('回调地址须为 HTTPS，且不能带登录信息、查询参数或片段');
    }
    return url.href;
}

function bindingPage(callback) {
    const url = new URL(callback);
    const suffix = '/oauth/feishu/callback';
    url.pathname = url.pathname.endsWith(suffix) ? url.pathname.slice(0, -suffix.length) + '/' : '/';
    return url.href;
}

function overrideFields(record) {
    return {
        appId: record.overrides?.appId ?? Boolean(record.appId),
        callbackUrl: record.overrides?.callbackUrl ?? Boolean(record.callbackUrl)
    };
}

class DefectNotifications {
    constructor({ userDataPath, encryptedStorage, openExternal, fetch: request = globalThis.fetch, teamDefaults = bundledDefaults }) {
        this.file = path.join(userDataPath, 'feishu-defect-notifications.enc');
        this.storage = encryptedStorage;
        this.openExternal = openExternal;
        this.fetch = request;
        this.teamDefaults = teamDefaults;
        this.queue = Promise.resolve();
        this.tokenCache = null;
    }

    async storedRecord() {
        try { return await this.storage.readEncrypted(this.file); }
        catch { throw new Error('无法读取飞书消息设置，请检查系统钥匙串后重试'); }
    }

    async read() {
        return this.resolveRecord(await this.storedRecord());
    }

    resolveRecord(stored) {
        const record = stored || { revision: 'initial' };
        const overrides = overrideFields(record);
        const appId = overrides.appId ? record.appId : this.teamDefaults.appId;
        const callbackUrl = overrides.callbackUrl ? record.callbackUrl : this.teamDefaults.callbackUrl;
        const { appSecret, recipientMapping, ...publicSettings } = record;
        // The saved secret and mapping belong to the application that was configured locally.
        return { ...publicSettings, appId, callbackUrl, overrides,
            ...(appId === record.appId ? { appSecret, recipientMapping } : {}) };
    }

    summary(record, bindingVersion) {
        return { appId: record.appId || '', hasSecret: Boolean(record.appSecret),
            callbackUrl: record.callbackUrl, revision: record.revision, runtimeSupported: supportsManagedNotifications(bindingVersion),
            teamDefaults: { appId: this.teamDefaults.appId, callbackUrl: this.teamDefaults.callbackUrl }, overrides: record.overrides };
    }

    async settings(bindingVersion) {
        return this.summary(await this.read(), bindingVersion);
    }

    save(revision, edit, ctx) {
        const run = this.queue.then(async () => {
            const prior = await this.storedRecord() || { revision: 'initial' };
            if (prior.revision !== revision) { throw new Error('消息设置已变化，请重新打开账号页'); }
            const next = { ...prior, ...edit(prior), revision: randomUUID() };
            await this.storage.writeEncrypted(this.file, next, ctx.check);
            return this.summary(this.resolveRecord(next), ctx.bindingVersion);
        });
        this.queue = run.catch(() => {});
        return run;
    }

    saveApp({ revision, appId, appSecret, useTeamDefault }, ctx) {
        return this.save(revision, prior => {
            const selectedApp = useTeamDefault === true ? this.teamDefaults.appId : appId;
            if (typeof selectedApp !== 'string' || !APP_ID.test(selectedApp)) { throw new Error('请填写飞书应用的 App ID'); }
            const sameApp = selectedApp === prior.appId;
            const secret = appSecret || (sameApp ? prior.appSecret : undefined);
            if (typeof secret !== 'string' || !secret || secret.length > 2048 ||
                /[\x00-\x20\x7f]/.test(secret)) { throw new Error('请填写飞书应用的 App Secret'); }
            const overrides = overrideFields(prior);
            const appOverride = useTeamDefault !== true && (selectedApp !== this.teamDefaults.appId || (sameApp && overrides.appId));
            return { appId: selectedApp, appSecret: secret, overrides: { ...overrides, appId: appOverride },
                ...(sameApp ? {} : { recipientMapping: undefined }) };
        }, ctx);
    }

    saveCallback({ revision, callbackUrl, useTeamDefault }, ctx) {
        return this.save(revision, prior => {
            const address = useTeamDefault === true ? '' : callbackAddress(callbackUrl);
            const overrides = overrideFields(prior);
            const sameOverride = address === prior.callbackUrl && overrides.callbackUrl;
            const override = Boolean(address) && (address !== this.teamDefaults.callbackUrl || sameOverride);
            return { callbackUrl: override ? address : undefined,
                overrides: { ...overrides, callbackUrl: override } };
        }, ctx);
    }

    adopt(source, record, ctx) {
        return this.save('initial', () => record, {
            ...ctx,
            check: async () => {
                if ((await source.storedRecord())?.revision !== record.revision) {
                    throw new Error('原消息设置已变化，请重新打开账号页');
                }
                await ctx.check?.();
            }
        });
    }

    async openMapping(revision, check) {
        const record = await this.read();
        if (record.revision !== revision) { throw new Error('收件人映射设置已变化，请重新打开账号页'); }
        await check();
        await this.openExternal(bindingPage(record.callbackUrl));
        return { opened: true };
    }

    async appToken(record, signal) {
        const operationSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
        operationSignal.throwIfAborted();
        const cached = this.tokenCache;
        if (cached?.revision === record.revision && cached.until > Date.now() + 30_000) { return cached.token; }
        const response = await this.fetch(TOKEN_URL, { method: 'POST', redirect: 'error', signal: operationSignal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ grant_type: 'client_credentials', client_id: record.appId, client_secret: record.appSecret }) });
        const result = await response.json();
        if (!response.ok || result.code !== 0 || typeof result.access_token !== 'string' ||
            !result.access_token || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
            throw new Error('飞书应用鉴权失败，请核对 App ID、App Secret 和应用状态');
        }
        this.tokenCache = { revision: record.revision, token: result.access_token, until: Date.now() + result.expires_in * 1000 };
        return result.access_token;
    }
}

module.exports = { DefectNotifications, DEFAULT_CALLBACK, MANAGED_VERSION, supportsManagedNotifications };
