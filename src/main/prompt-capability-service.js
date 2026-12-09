'use strict';

/**
 * prompt 能力的状态服务：发布主目录、读取记录、只读校验、判定状态、提供提示词。
 * 渲染层只能按能力 ID、宿主和操作查询，路径全部由声明和宿主资料决定。
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { normalizeRepository, OPERATIONS } = require('../core/capability-declaration');
const { validateRecord, computeStatus, recordFileName, STATUS, STATUS_LABELS, ACCESS_ID } = require('../core/capability-records');
const { publishWorkbenchHome, readPublishedPrompt, readSyncPrompt, defaultHome } = require('./workbench-home');
const { runProbe, resolveProbePath } = require('./capability-probes');

const ID = /^[a-z][a-z0-9-]{1,63}$/;

function gitOrigin(root) {
    return new Promise(resolve => {
        execFile('git', ['-C', root, 'remote', 'get-url', 'origin'], { timeout: 3000, windowsHide: true },
            (error, stdout) => resolve(error ? '' : normalizeRepository(String(stdout).trim())));
    });
}

class PromptCapabilityService {
    constructor({ catalogRoot, home = defaultHome(), homeDir = os.homedir(), pathValue = process.env.PATH,
        getActive = () => null, readOrigin = gitOrigin, log = console } = {}) {
        Object.assign(this, { catalogRoot, home, homeDir, pathValue, getActive, readOrigin, log });
        this.published = null;
        this.publishError = null;
        this.publishing = null;
    }

    /** 发布主目录；失败时保留上一份内容并记录原因。 */
    publish() {
        this.publishing = (async () => {
            try {
                this.published = await publishWorkbenchHome({ catalogRoot: this.catalogRoot, home: this.home });
                this.publishError = null;
            } catch (error) {
                this.publishError = error.message;
                this.log.error('无法发布 Agent Workbench 能力目录', error.message);
            }
            return this.published;
        })();
        return this.publishing;
    }

    /**
     * 监听 Agent 写入的记录，变化时回调（去抖）。Agent 写入记录本身就是通知，已打开的工作台据此刷新。
     * 返回停止监听的函数。
     */
    watchRecords(onChange, { delay = 300 } = {}) {
        const fsSync = require('node:fs');
        const dir = path.join(this.home, 'records');
        let timer = null;
        let watcher = null;
        let stopped = false;
        const fire = () => {
            clearTimeout(timer);
            timer = setTimeout(() => { if (!stopped) { onChange(); } }, delay);
        };
        const start = () => {
            if (stopped || watcher) { return; }
            try {
                fsSync.mkdirSync(dir, { recursive: true });
                watcher = fsSync.watch(dir, { recursive: true }, fire);
                watcher.on('error', () => { watcher.close(); watcher = null; });
            } catch (error) {
                this.log.error('无法监听能力记录目录', error.message);
            }
        };
        Promise.resolve(this.publishing).then(start, start);
        return () => {
            stopped = true;
            clearTimeout(timer);
            if (watcher) { watcher.close(); }
        };
    }

    async ready() {
        if (!this.publishing) { await this.publish(); }
        await this.publishing;
        if (!this.published) { throw new Error(this.publishError || '能力目录尚未发布'); }
        return this.published;
    }

    find(id) {
        if (typeof id !== 'string' || !ID.test(id)) { throw new Error('能力 ID 无效'); }
        const item = this.published.capabilities.find(entry => entry.declaration.id === id);
        if (!item) { throw new Error('找不到能力：' + id); }
        return item;
    }

    async currentRepository() {
        const project = this.getActive();
        if (!project || !project.rootPath) { return ''; }
        return this.readOrigin(project.rootPath);
    }

    scopeFor(declaration, repository) {
        if (declaration.scope.type !== 'repository') { return { scope: { type: 'generic' }, applicable: true }; }
        const repos = declaration.scope.repositories.map(normalizeRepository);
        const applicable = repos.includes(repository);
        return { scope: { type: 'repository', repository: applicable ? repository : repos[0] }, applicable };
    }

    async readRecord(host, id, scope) {
        const file = path.join(this.home, 'records', host, recordFileName(id, scope));
        let text;
        try { text = await fs.readFile(file, 'utf8'); } catch { return { record: null, errors: [] }; }
        try {
            const record = JSON.parse(text);
            return { record, errors: [] };
        } catch {
            return { record: {}, errors: ['记录不是有效的 JSON：' + file] };
        }
    }

    async blockPresent(declaration, hostInfo) {
        try {
            const text = await fs.readFile(resolveProbePath(hostInfo.contextFile, this.homeDir), 'utf8');
            return text.includes('<!-- agent-workbench:' + (declaration.blockId || declaration.id) + ':begin ');
        } catch { return false; }
    }

    async legacyBlockPresent(declaration, hostInfo) {
        if (!declaration.legacyBlockPrefix) { return false; }
        try {
            const text = await fs.readFile(resolveProbePath(hostInfo.contextFile, this.homeDir), 'utf8');
            return text.includes('<!-- ' + declaration.legacyBlockPrefix);
        } catch { return false; }
    }

    async statusFor(item, host, scope) {
        const { declaration } = item;
        const hosts = this.published.hosts;
        if (!declaration.hosts[host]) { return { status: STATUS.unsupported, label: STATUS_LABELS.unsupported, reasons: [] }; }
        const { record, errors: parseErrors } = await this.readRecord(host, declaration.id, scope);
        let errors = parseErrors;
        if (record && !parseErrors.length) {
            errors = validateRecord(record, declaration);
            if (!errors.length && (record.capabilityId !== declaration.id || record.host !== host)) {
                errors = ['记录的能力或宿主与文件位置不一致'];
            }
        }
        let probes = [];
        if (record && !errors.length && record.operation !== 'remove' && record.result === 'achieved') {
            const checks = declaration.verification.filter(check => check.probe && (!check.hosts || check.hosts.includes(host)));
            probes = await Promise.all(checks.map(check => runProbe(check, {
                homeDir: this.homeDir, host, hostInfo: hosts[host], declaration, params: { ...(declaration.params || {}), host: { id: host, ...hosts[host] } },
                record, pathValue: this.pathValue, projectRoot: this.projectRoot(declaration), environments: item.environments
            })));
        }
        let result = computeStatus({ declaration, record, recordErrors: errors, probes, currentDigest: item.digest });
        if (result.status === STATUS.notInstalled && await this.legacyBlockPresent(declaration, hosts[host])) {
            result = { status: STATUS.upgrade, reasons: ['检测到旧接入方式写入的区块，请用升级提示词迁移'] };
        } else if (!record && declaration.hosts[host].type === 'context-block' && await this.blockPresent(declaration, hosts[host])) {
            result = { status: STATUS.notInstalled, reasons: ['已检测到区块，但缺少汇报记录。请重新执行接入提示词，或把 Agent 回复中的记录 JSON 保存到记录位置'] };
        }
        return {
            ...result, label: STATUS_LABELS[result.status],
            recordVersion: record && record.capabilityVersion || null, reportedAt: record && record.reportedAt || null
        };
    }

    summary(declaration) {
        return {
            id: declaration.id, name: declaration.name, kind: declaration.kind, version: declaration.version,
            summary: declaration.summary, whenToUse: declaration.whenToUse, strength: declaration.strength,
            scope: declaration.scope.type === 'repository'
                ? { type: 'repository', repositories: declaration.scope.repositories.map(normalizeRepository) } : { type: 'generic' }
        };
    }

    /** 适用仓库的工作树根目录；仓库基线检查只在当前项目属于该能力的仓库时使用。 */
    projectRoot(declaration) {
        if (declaration.scope.type !== 'repository') { return null; }
        const project = this.getActive();
        return project && project.rootPath || null;
    }

    async evaluate(item, repository) {
        const { scope, applicable } = this.scopeFor(item.declaration, repository);
        const statuses = {};
        for (const host of Object.keys(this.published.hosts)) {
            // 当前项目不在能力的作用范围内：这个项目无需接入，不去读别的仓库的记录，也不运行探测。
            statuses[host] = applicable ? await this.statusFor(item, host, scope) : {
                status: STATUS.notApplicable, label: STATUS_LABELS[STATUS.notApplicable],
                reasons: ['当前项目不在该能力的作用范围内，无需接入'], recordVersion: null, reportedAt: null
            };
        }
        return { ...this.summary(item.declaration), applicable, hosts: statuses };
    }

    /** 能力目录和状态矩阵。 */
    async list() {
        await this.ready();
        const repository = await this.currentRepository();
        const hosts = Object.entries(this.published.hosts).map(([id, info]) => ({ id, name: info.name, contextFile: info.contextFile }));
        const capabilities = [];
        let access = null;
        for (const item of this.published.capabilities) {
            const evaluated = await this.evaluate(item, repository);
            if (item.declaration.id === ACCESS_ID) { access = evaluated; } else { capabilities.push(evaluated); }
        }
        return { home: this.home, publishError: this.publishError, repository, hosts, access, capabilities };
    }

    /** 单项能力的目标状态、验证标准和各宿主状态。 */
    async detail(request) {
        await this.ready();
        const item = this.find(request && request.id);
        const evaluated = await this.evaluate(item, await this.currentRepository());
        const { declaration } = item;
        return {
            ...evaluated,
            targetStates: declaration.targetStates.map(({ id, description }) => ({ id, description })),
            verification: declaration.verification.map(({ id, target, description, hosts }) => ({ id, target, description, hosts: hosts || null })),
            unsupportedHosts: declaration.unsupportedHosts || [],
            environments: item.environments || null
        };
    }

    /** 已发布的提示词文本。 */
    /** 一键接入 / 升级：检测本机全部宿主并逐个处理的提示词。 */
    async promptAll() {
        await this.ready();
        return { text: await readSyncPrompt({ home: this.home, host: 'all' }) };
    }

    async prompt(request) {
        await this.ready();
        const value = request || {};
        const item = this.find(value.id);
        if (!Object.prototype.hasOwnProperty.call(this.published.hosts, value.host)) { throw new Error('宿主无效'); }
        if (!item.declaration.hosts[value.host]) { throw new Error('该能力不支持此宿主'); }
        if (!OPERATIONS.includes(value.operation)) { throw new Error('提示词类型无效'); }
        const text = await readPublishedPrompt({ home: this.home, id: item.declaration.id, version: item.declaration.version,
            host: value.host, operation: value.operation });
        return { text };
    }
}

module.exports = { PromptCapabilityService };