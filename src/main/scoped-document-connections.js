'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { DocumentConnections, parseDocumentId } = require('./document-connections');
const { InstalledCredentialVault } = require('./installed-credential-vault.cjs');
const { readJson, writeJson } = require('./local-config');

function invalidAuthorization(message) {
    return Object.assign(new Error(message), { code: 'DOCUMENT_AUTH_REFERENCE_INVALID' });
}

function documentCredentialReference(record) {
    const existing = record.installedCredential || record.credentialReference;
    if (existing) { return existing; }
    const identity = record.account || record.authorizationId || record.refreshToken || record.accessToken;
    return 'document-' + crypto.createHash('sha256').update(record.provider).update('\0').update(identity).digest('hex');
}

/** 未共享时保持独立存储。显式复用后，共用一个加密的 OAuth 记录以支持厂商轮换刷新令牌。 */
class ScopedDocumentConnections extends DocumentConnections {
    constructor(options) {
        super(options);
        this.accounts = options.accounts;
        this.accountQueues = options.accountQueues;
        this.owner = 'owner-' + crypto.createHash('sha256').update(this.directory).digest('hex');
        if (this.accounts) { this.vault = new InstalledCredentialVault(path.resolve(this.accounts, '../../..')); }
        if (options.installDataPath) {
            this.standaloneVault = new InstalledCredentialVault(options.installDataPath, { standalone: true });
        }
    }

    installedVault(record) {
        return record.installedCredentialStorage === 'standalone' ? this.standaloneVault : this.vault;
    }

    accountDirectory(account) {
        if (!/^[a-f0-9-]{36}$/.test(account)) { throw new Error('本机授权引用无效'); }
        return path.join(this.accounts, account);
    }

    localFile(provider) { return path.join(this.directory, provider + '.enc'); }

    importMarker(provider) { return path.join(this.directory, provider + '.disconnected.json'); }

    async hasImportMarker(provider) {
        try { await fs.access(this.importMarker(provider)); return true; }
        catch (error) { if (error.code !== 'ENOENT') { throw error; } return false; }
    }

    async status(provider, binding) {
        const status = await super.status(provider, binding);
        if (!this.projectOAuth || status.connected) { return status; }
        const detached = await readJson(this.importMarker(provider), null);
        return detached?.clientId ? { ...status, oauthSettings: this.projectSettings(provider, detached) } : status;
    }

    async localRecord(provider) {
        const local = await this.readEncrypted(this.localFile(provider));
        if (!local) { return null; }
        if (local.provider !== provider) { throw new Error('本机文档授权格式无效'); }
        if (local.version === 1 && local.accessToken) { return local; }
        if (local.version !== 2) { throw new Error('本机文档授权版本无效'); }
        const shared = await this.readEncrypted(path.join(this.accountDirectory(local.account), 'authorization.enc'));
        if (!shared?.accessToken || shared.provider !== provider) { throw invalidAuthorization('个人授权引用已失效，请重新连接'); }
        return { ...shared, account: local.account, clientIdSource: local.clientIdSource, documentId: local.documentId, verifiedAt: local.verifiedAt,
            docsApiState: local.docsApiState, wikiRoot: local.wikiRoot };
    }

    async read(provider) {
        const record = await this.localRecord(provider);
        if (!record?.installedCredential) { return record; }
        const authorization = await this.installedVault(record)?.read(record.installedCredential);
        if (!authorization?.accessToken || authorization.provider !== provider) {
            throw invalidAuthorization('独立接入的文档授权记录不可用，请在工作台重新授权');
        }
        return { ...record, ...authorization, clientIdSource: record.clientIdSource, documentId: record.documentId, verifiedAt: record.verifiedAt,
            docsApiState: record.docsApiState, wikiRoot: record.wikiRoot };
    }

    persistInstalledCredential(provider, reference, destination = this.vault, check) {
        return this.accountLock(provider, async () => {
            const local = await this.localRecord(provider);
            const source = local?.installedCredential && this.installedVault(local);
            const standalone = destination.service !== this.vault.service;
            if (standalone && this.standaloneVault?.root !== destination.root) {
                throw new Error('独立安装的文档凭据目录已变化');
            }
            const transfer = () => destination.lock(reference, async () => {
                const record = await this.read(provider);
                if (!record || documentCredentialReference(record) !== reference) {
                    throw new Error('文档授权已变化，请重新预览接入');
                }
                const saved = standalone ? await destination.read(reference) : null;
                if (saved && (saved.provider !== provider || documentCredentialReference(saved) !== reference)) {
                    throw new Error('独立安装的文档授权无法核验');
                }
                const current = saved?.expiresAt > record.expiresAt ? saved : record;
                check?.({ ...record, ...current, documentId: record.documentId, wikiRoot: record.wikiRoot });
                await this.writeAccount(provider, { ...record, ...current, documentId: record.documentId,
                    verifiedAt: record.verifiedAt, docsApiState: record.docsApiState, wikiRoot: record.wikiRoot, installedCredential: reference,
                    installedCredentialStorage: standalone ? 'standalone' : undefined });
            });
            if (source && source.root !== destination.root) { return source.lock(reference, transfer); }
            return transfer();
        });
    }

    async reference(provider, { account, clientIdSource, documentId, verifiedAt, docsApiState, wikiRoot }) {
        const dir = this.accountDirectory(account);
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.writeFile(path.join(dir, this.owner), '', { mode: 0o600 });
        await this.writeEncrypted(this.localFile(provider), { version: 2, provider, account, clientIdSource, documentId, verifiedAt, docsApiState, wikiRoot });
    }

    async release(account) {
        if (!account) { return; }
        const dir = this.accountDirectory(account);
        await fs.rm(path.join(dir, this.owner), { force: true });
        const remaining = await fs.readdir(dir).catch(error => { if (error.code !== 'ENOENT') { throw error; } return []; });
        if (!remaining.some(name => name.startsWith('owner-'))) {
            await fs.rm(dir, { recursive: true, force: true });
        }
    }

    write(provider, record, signal) {
        if (!signal) { return this.writeAccount(provider, record); }
        signal.throwIfAborted();
        // 等待共享账户时可结束本轮授权，新授权无需等待旧队列项。开始保存后让事务完成。
        return new Promise((resolve, reject) => {
            const cancel = () => reject(signal.reason);
            signal.addEventListener('abort', cancel, { once: true });
            this.accountLock(provider, () => {
                signal.removeEventListener('abort', cancel);
                signal.throwIfAborted();
                return this.writeAccount(provider, record);
            }).then(resolve, reject);
        });
    }

    async writeAccount(provider, record, { persistCredential = true } = {}) {
        const prior = await this.readEncrypted(this.localFile(provider));
        const { account, clientIdSource, documentId, verifiedAt, docsApiState, wikiRoot, ...authorization } = record;
        if (persistCredential && record.installedCredential) {
            await this.installedVault(record).write(record.installedCredential, authorization);
        }
        if (account) {
            await this.writeEncrypted(path.join(this.accountDirectory(account), 'authorization.enc'), authorization);
            await this.reference(provider, { account, clientIdSource, documentId, verifiedAt, docsApiState, wikiRoot });
        } else {
            await super.write(provider, record);
        }
        if (prior?.account && prior.account !== record.account) { await this.release(prior.account); }
    }

    async writeWikiRoot(wikiRoot) {
        const local = await this.readEncrypted(this.localFile('feishu'));
        if (!local) { throw new Error('飞书文档连接已变化，请重新连接。'); }
        return this.writeEncrypted(this.localFile('feishu'), { ...local, wikiRoot });
    }

    async shareAuthorization(provider, prior, record, { documentId, verifiedAt, docsApiState, wikiRoot }) {
        if (!record.account) {
            record = { ...record, account: crypto.randomUUID(), credentialReference: documentCredentialReference(record) };
            // 保留独立接入的凭据引用，让所有副本继续使用同一个刷新锁。
            await prior.writeAccount(provider, record, { persistCredential: false });
        }
        const local = await this.readEncrypted(this.localFile(provider));
        const selected = { ...record, documentId, verifiedAt, docsApiState, wikiRoot };
        await this.reference(provider, selected);
        if (local?.account && local.account !== record.account) { await this.release(local.account); }
        return selected;
    }

    reuseFrom(provider, prior, settings, acceptsGrant) {
        return this.exclusive(provider, 'reuse', async () => {
            const documentId = provider === 'feishu' ? parseDocumentId(settings?.documentId) : null;
            const record = await prior.read(provider);
            if (!record || (acceptsGrant && !acceptsGrant(record))) { throw new Error('没有可复用的个人授权'); }
            const selected = await this.shareAuthorization(provider, prior, record, { documentId, verifiedAt: null });
            return this.summary(provider, selected, false);
        });
    }

    exclusive(provider, kind, action, settings) {
        return super.exclusive(provider, kind, signal => {
            if (kind === 'connect') { return action(signal); }
            return this.accountLock(provider, async () => {
                const record = await this.localRecord(provider);
                if (!record?.installedCredential) { return action(signal); }
                const vault = this.installedVault(record);
                if (!vault) { throw new Error('独立安装的文档凭据目录不可用'); }
                return vault.lock(record.installedCredential, () => action(signal));
            });
        }, settings);
    }

    accountLock(provider, action) {
        const previous = this.accountQueues.get(provider) || Promise.resolve();
        const run = previous.catch(() => {}).then(action);
        this.accountQueues.set(provider, run);
        return run.finally(() => { if (this.accountQueues.get(provider) === run) { this.accountQueues.delete(provider); } });
    }

    async disconnect(provider, { suppressLegacyImport = false, legacySettings } = {}) {
        const pending = this.pending.get(provider);
        if (pending?.kind === 'connect') { pending.controller.abort(); await pending.promise.catch(() => {}); }
        return this.exclusive(provider, 'disconnect', async () => {
            const local = await this.readEncrypted(this.localFile(provider));
            if (suppressLegacyImport) {
                const record = local ? await this.localRecord(provider) : await legacySettings?.();
                if (record?.clientId) {
                    const { clientId, clientIdSource, documentId } = record;
                    await writeJson(this.importMarker(provider), { clientId, clientIdSource, documentId });
                } else if (!await this.hasImportMarker(provider)) {
                    await writeJson(this.importMarker(provider), true);
                }
            }
            await fs.rm(this.localFile(provider), { force: true });
            await this.release(local?.account);
            this.messages.delete(provider);
            return this.status(provider);
        });
    }
}

module.exports = { ScopedDocumentConnections, documentCredentialReference };
