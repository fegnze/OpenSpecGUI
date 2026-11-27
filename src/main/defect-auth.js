'use strict';

const { findCli } = require('./local-cli');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { profileForHost } = require('./feishu-defect-settings');
const { supportsManagedNotifications } = require('./defect-notifications');
const { isDefectCliInstalling, isDefectCliInstallFailed } = require('./defect-cli-install');

const projectHosts = new Set(['project.feishu.cn', 'meegle.com']);
const accountHosts = new Set(['accounts.feishu.cn', 'open.feishu.cn', 'passport.feishu.cn', 'accounts.larksuite.com', 'open.larksuite.com']);
const label = { meegle: 'Meegle CLI', feishu: '飞书 CLI' };
const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const profileName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const row = (state, message, fields = {}) => ({ state, message, ...fields });
const authorizeAction = { action: 'authorize' };
const feishuSessions = new Map();
let feishuProfileQueue = Promise.resolve();

function runCli(cli, args, { signal, timeout = 25_000, host, hostnameOnly = false, input } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('已取消')); return; }
        const env = { PATH: cli.dirs.join(path.delimiter), MEEGLE_NO_UPDATE_CHECK: '1', MEEGLE_TELEMETRY: 'disabled' };
        for (const key of ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'LC_CTYPE', 'SYSTEMROOT']) {
            if (process.env[key]) { env[key] = process.env[key]; }
        }
        if (host) { env.MEEGLE_HOST = host; }
        const grouped = process.platform !== 'win32';
        const child = spawn(cli.file, args, { env, cwd: os.homedir(), shell: false, windowsHide: true,
            detached: grouped, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
        if (child.stdin) {
            child.stdin.on('error', () => { /* CLI rejection is reported by the exit handler. */ });
            child.stdin.end(input);
        }
        const chunks = [];
        let size = 0;
        let stopped = false;
        const stop = () => {
            stopped = true;
            try { if (grouped && child.pid) { process.kill(-child.pid, 'SIGKILL'); } else { child.kill('SIGKILL'); } } catch { /* Already closed. */ }
        };
        const timer = setTimeout(stop, timeout);
        timer.unref();
        signal?.addEventListener('abort', stop, { once: true });
        const clean = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
        const collect = (chunk, keep) => {
            size += chunk.length;
            if (size > 128 * 1024) { if (!stopped) { stop(); } return; }
            if (keep && !stopped) { chunks.push(chunk); }
        };
        child.stdout.on('data', chunk => collect(chunk, true));
        child.stderr.on('data', chunk => collect(chunk, false));
        child.once('error', () => { clean(); reject(new Error('官方 CLI 无法启动')); });
        child.once('close', code => {
            clean();
            if (stopped) { reject(new Error('官方 CLI 超时或输出超过上限')); return; }
            let data = null;
            const text = Buffer.concat(chunks).toString('utf8').trim();
            if (hostnameOnly) { data = text; }
            else { try { data = JSON.parse(text); } catch { /* Some login completions only print text. */ } }
            resolve({ code, data });
        });
    });
}

function payload(result) {
    let value = result.data;
    if (value && typeof value === 'object' && ('meta' in value || 'error' in value) && 'data' in value) {
        if (value.error || value.meta?.truncated || value.meta?.stopped_reason) { return null; }
        value = value.data;
    }
    if (value && typeof value === 'object' && 'code' in value) {
        if (![0, '0'].includes(value.code)) { return null; }
        return value.data;
    }
    return value;
}

function projectAccount({ projectHost, profile }) {
    const host = typeof projectHost === 'string' ? projectHost.trim().toLowerCase() : '';
    if (!projectHosts.has(host)) { throw new Error('项目查询与授权支持 project.feishu.cn 和 meegle.com，请核对项目服务域名'); }
    if (profile !== undefined && (typeof profile !== 'string' || (profile.trim() && !profileName.test(profile.trim())))) {
        throw new Error('Meegle 凭证档案格式无效');
    }
    return { host, profile: profile?.trim() };
}

function projectQuery(query) {
    if (typeof query !== 'string' || query.length > 4096 || /[\x00-\x1f\x7f]/.test(query) || !query.trim()) {
        throw new Error('请输入飞书项目链接、空间名称或项目键');
    }
    const value = query.trim();
    if (!value.includes('://') && !value.startsWith('//')) { return { query: value }; }
    let url;
    try { url = new URL(value); } catch { throw new Error('请输入有效的飞书项目链接'); }
    if (url.protocol !== 'https:' || !projectHosts.has(url.hostname) || url.username || url.password || url.port || value.includes('\\')) {
        throw new Error('项目链接须使用 HTTPS，且域名须为 project.feishu.cn 或 meegle.com');
    }
    const space = /^\/([a-zA-Z0-9_-]{1,128})(?:\/|$)/.exec(url.pathname)?.[1];
    if (!space) { throw new Error('链接中没有可识别的空间短名'); }
    return { query: space, projectHost: url.hostname };
}

function defectTypes(rows) {
    const available = new Map();
    for (const entry of rows) {
        if (entry?.is_disable === 1 || typeof entry?.type_key !== 'string' || !profileName.test(entry.type_key) ||
            typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 512 || /[\x00-\x1f\x7f]/.test(entry.name)) { continue; }
        available.set(entry.type_key, { key: entry.type_key, name: entry.name.trim() });
    }
    const workItemTypes = [...available.values()];
    const matches = workItemTypes.filter(type => /^(缺陷|缺陷单|错误|bug|defect)$/i.test(type.name));
    const workItemType = available.has('issue') ? 'issue' : matches.length === 1 ? matches[0].key : '';
    return { workItemType, workItemTypes };
}

function projectFlags(profile) {
    return [...(profile ? ['--profile', profile] : []), '--format', 'json', '--envelope'];
}

function projectLogin(v) {
    return ['auth', 'login', '--host', v.host, ...(v.profile ? ['--profile', v.profile] : [])];
}

function safeVerification(value, target, host) {
    const url = new URL(value);
    const allowed = accountHosts.has(url.hostname) || (target === 'meegle' && url.hostname === host && projectHosts.has(host));
    if (url.protocol !== 'https:' || !allowed || url.username || url.password || url.port || url.hash || url.href.length > 4096 ||
        [...url.searchParams.keys()].some(key => /^(device_code|access_token|refresh_token|client_secret|redirect_uri|redirect_url|return_url|next)$/i.test(key))) {
        throw new Error('官方验证地址无法识别');
    }
    return url.href;
}

function visibleApp(v, env) {
    const app = v.appId || (envName.test(v.appIdEnv || '') && env[v.appIdEnv]);
    return typeof app === 'string' && /^cli_[a-zA-Z0-9]{1,64}$/.test(app) ? app : '';
}

function unavailable(target) {
    return row('missing', '需要安装' + label[target] + '才能检查此账号。', { action: 'install' });
}

class DefectAuth {
    constructor({ binding, notifications, openExternal, find = findCli, run = runCli, env = process.env }) {
        this.binding = binding;
        this.notifications = notifications;
        this.openExternal = openExternal;
        this.find = find;
        this.run = run;
        this.env = env;
        this.sessions = new Map();
        this.failures = new Map();
        this.shutdown = new AbortController();
    }

    dispose() {
        this.shutdown.abort();
        this.sessions.clear();
        this.failures.clear();
        for (const [key, session] of feishuSessions) {
            if (session.owner === this) { feishuSessions.delete(key); }
        }
    }

    async context(projectId, draftAccount, bindingVersion, notificationsUnavailable) {
        const [view, meegle, feishu, notice] = await Promise.all([
            this.binding.readSettings(projectId, { forAuthorization: true, bindingVersion }), this.find('meegle'),
            draftAccount ? null : this.find('lark-cli'),
            draftAccount ? null : notificationsUnavailable ? { unavailable: true } : this.notifications?.read().catch(() => ({ unavailable: true }))
        ]);
        const values = draftAccount ? projectAccount({ projectHost: draftAccount.host,
            profile: draftAccount.profile ?? profileForHost(view.values, draftAccount.host) }) : view.values;
        const managed = supportsManagedNotifications(bindingVersion);
        const app = managed && notice?.appId || visibleApp(values, this.env);
        return { projectId, view, values, draftAccount, notice, managed, app, bindingVersion, cli: { meegle, feishu } };
    }

    async current(ctx) {
        const next = await this.binding.readSettings(ctx.projectId, { forAuthorization: true, bindingVersion: ctx.bindingVersion });
        if (next.revision !== ctx.view.revision || this.shutdown.signal.aborted) {
            throw new Error('项目配置已变化，请重新检查');
        }
    }

    async currentFeishu(ctx, signal) {
        signal?.throwIfAborted();
        await ctx.checkBinding?.();
        await this.current(ctx);
        if (ctx.managed && ctx.notice?.appId) {
            const notice = await this.notifications.read();
            if (notice.revision !== ctx.notice.revision || notice.appId !== ctx.app || notice.appSecret !== ctx.notice.appSecret) {
                throw new Error('飞书应用设置已变化，请重新发起授权。');
            }
        }
        signal?.throwIfAborted();
    }

    sessionsFor(target) { return target === 'feishu' ? feishuSessions : this.sessions; }

    key(ctx, target) {
        return JSON.stringify(target === 'meegle' ? [target, ctx.values.profile || ''] : [target, ctx.app]);
    }

    stamp(ctx, target) {
        const account = target === 'meegle' ? [ctx.values.host, ctx.values.profile || ''] : [ctx.app, ctx.notice?.revision];
        return JSON.stringify([ctx.projectId, ctx.view.revision, target, account]);
    }

    async probe(ctx, target) {
        const { cli, view, values: v, app } = ctx;
        if (isDefectCliInstalling(target)) { return row('installing', '正在安装' + label[target] + '…'); }
        if (isDefectCliInstallFailed(target)) { return row('error', label[target] + '安装未完成，可以重试。', { action: 'install' }); }
        if (!cli[target]) { return unavailable(target); }
        if (!view.configured && !ctx.draftAccount) {
            return row('configure', '已找到' + label[target] + '。请先保存飞书项目，再检查身份。');
        }
        if (target === 'meegle') {
            if (!projectHosts.has(v.host) || (v.profile && !profileName.test(v.profile))) {
                return row('configure', '请核对项目域名和 CLI profile。桌面授权支持 project.feishu.cn 和 meegle.com。自建站点请由管理员核对后在官方 CLI 中登录。');
            }
        } else if (!app || (ctx.managed ? !ctx.notice?.appSecret : v.notificationProvider !== 'feishu-app')) {
            return row('configure', '请先在「飞书消息应用」保存 App ID 和 App Secret。');
        }
        const pending = this.sessionsFor(target).get(this.key(ctx, target));
        if (pending) {
            if (pending.owner !== this || pending.projectId !== ctx.projectId) {
                return row('pending', '另一工作树或宿主正在为此飞书账号授权，请等待授权结束后重新检查。');
            }
            if (pending.stamp !== this.stamp(ctx, target)) {
                return row('pending', '已有一项授权正在等待确认，可取消并重新发起授权。', target === 'feishu' ? { canCancel: true } : {});
            }
            return pending.row;
        }
        try {
            return target === 'meegle' ? await this.meegle(ctx) : await this.feishu(ctx);
        } catch {
            return row('error', '未能检查' + label[target] + '。请确认网络与 CLI 版本，再点击检查。');
        }
    }

    async meegleSession({ values: v, cli }) {
        const profile = v.profile ? ['--profile', v.profile] : [];
        // MEEGLE_HOST overrides the profile's configured host. Check the public host field
        // before allowing that override on any authenticated operation.
        const configured = await this.run(cli.meegle, ['config', 'get', 'host', ...profile], { signal: this.shutdown.signal, hostnameOnly: true });
        if (configured.code !== 0) { return row('error', '无法读取 Meegle profile 的站点配置。请核对 CLI 和 profile 后重试。'); }
        if (configured.data === '(not set)') { return row('login', '此 Meegle profile 尚未设置站点，请为当前项目登录。', authorizeAction); }
        if (![v.host, 'https://' + v.host, 'https://' + v.host + '/'].includes(configured.data)) {
            return row('configure', '已有 Meegle 登录属于其他站点，请联系工作台维护者核对账号设置。');
        }
        const status = await this.run(cli.meegle, ['auth', 'status', ...projectFlags(v.profile)],
            { host: v.host, signal: this.shutdown.signal });
        const data = payload(status);
        if (data?.host && data.host !== v.host) { return row('configure', '已有 Meegle 登录属于其他站点，请联系工作台维护者核对账号设置。'); }
        if (data?.authenticated === false && [0, 1].includes(status.code) &&
            (!data.reason || ['no local token', 'token rejected by server'].includes(data.reason))) {
            return row('login', '此 Meegle profile 需要本人登录。', authorizeAction);
        }
        if (status.code !== 0 || data?.authenticated !== true || data.host !== v.host) {
            return row('error', '无法核实此站点的项目登录，请检查网络、站点和 CLI 版本后重试。');
        }
        return row('verified', '已核验此站点的 Meegle 登录。');
    }

    async meegle(ctx) {
        const status = await this.meegleSession(ctx);
        if (status.state !== 'verified') { return status; }
        const { values: v, cli } = ctx;
        const user = await this.run(cli.meegle, ['user', 'me', ...projectFlags(v.profile)],
            { host: v.host, signal: this.shutdown.signal });
        const id = payload(user)?.user_key;
        if (user.code || !(typeof id === 'string' && id.trim() || Number.isSafeInteger(id) && id >= 0)) { return row('error', '已检测到登录，但读取当前项目用户失败。请核对个人访问权限后重试。'); }
        return row('verified', '已通过 user me 核验此站点的项目账号。缺陷空间权限在运行 doctor 时核对。');
    }

    feishuSecret(ctx) {
        if (ctx.managed) { return ctx.notice?.appSecret; }
        const key = ctx.values.appSecretEnv;
        return envName.test(key || '') ? this.env[key] : undefined;
    }

    async feishuStatus(ctx, profile, signal) {
        const result = await this.run(ctx.cli.feishu, ['--profile=' + profile, 'auth', 'status', '--verify', '--json'],
            { signal });
        const data = result.data;
        return result.code === 0 && data?.appId === ctx.app && (data.brand === 'feishu' || data.brand === undefined) ? data : null;
    }

    async feishu(ctx, signal = this.shutdown.signal) {
        ctx.feishuProfile = undefined;
        let profile = ctx.app;
        let data = await this.feishuStatus(ctx, profile, signal);
        if (!data) {
            const profiles = await this.run(ctx.cli.feishu, ['profile', 'list'], { signal });
            if (profiles.code !== 0 || !Array.isArray(profiles.data)) {
                return row('error', '无法读取飞书 CLI 的应用配置，请检查飞书 CLI 版本后重试。', authorizeAction);
            }
            const selected = profiles.data.find(entry => entry?.appId === ctx.app);
            if (!selected) {
                return row('configure', '授权时会使用已保存的飞书应用配置。', this.feishuSecret(ctx) ? authorizeAction : {});
            }
            if (selected.brand !== 'feishu' || typeof selected.name !== 'string' || !selected.name || selected.name.length > 256 ||
                /[\x00-\x1f\x7f]/.test(selected.name)) {
                return row('error', '当前 App ID 的飞书 CLI 配置无法使用，请核对应用配置。');
            }
            profile = selected.name;
            data = await this.feishuStatus(ctx, profile, signal);
            if (!data) { return row('error', '无法核验当前 App ID 的飞书 CLI 配置，请重试。', authorizeAction); }
        }
        ctx.feishuProfile = profile;
        const user = data.identities?.user;
        if (user?.available && user.verified === true) {
            return row('verified', '已核验当前消息应用的飞书个人身份。');
        }
        if (['missing', 'not_configured'].includes(user?.status)) {
            return row('login', '请使用本人飞书账号完成授权。', authorizeAction);
        }
        return row('error', '个人身份暂未通过官方核验，请检查网络后重新检查账号与权限。');
    }

    prepareFeishuProfile(ctx, signal) {
        const job = feishuProfileQueue.then(async () => {
            signal.throwIfAborted();
            let status = await this.feishu(ctx, signal);
            if (status.state === 'verified' || ctx.feishuProfile || status.state !== 'configure') { return status; }
            const secret = this.feishuSecret(ctx);
            if (!secret) { return row('configure', '请先在「飞书消息应用」保存 App ID 和 App Secret。'); }
            if (ctx.managed) {
                try { await this.notifications.appToken(ctx.notice, signal); }
                catch {
                    signal.throwIfAborted();
                    return row('error', '飞书应用鉴权未通过，请核对已保存的 App ID、App Secret 和网络后重试。', authorizeAction);
                }
            }
            await this.currentFeishu(ctx, signal);
            const name = 'workbench-defect-' + createHash('sha256').update(ctx.app).digest('hex').slice(0, 24);
            const result = await this.run(ctx.cli.feishu, ['profile', 'add', '--name', name, '--app-id', ctx.app,
                '--app-secret-stdin', '--brand', 'feishu'], { input: secret + '\n', signal });
            // 重新读取官方配置。另一个 CLI 进程可能刚添加同一个应用。
            status = await this.feishu(ctx, signal);
            if (!ctx.feishuProfile) {
                return row('error', result.code ? '未能配置飞书 CLI，请核对应用设置和飞书 CLI 版本后重试。' :
                    '飞书 CLI 已写入设置，但暂未识别该应用，请重试。', authorizeAction);
            }
            return status;
        });
        feishuProfileQueue = job.catch(() => {});
        return job;
    }

    accountResult(ctx, target, status) {
        const failure = this.failures.get(this.stamp(ctx, target));
        return failure && (status.state === 'login' || (target === 'feishu' && status.action === 'authorize')) ? failure : status;
    }

    async snapshot(ctx) {
        if (ctx.draftAccount) {
            const status = await this.probe(ctx, 'meegle');
            await this.current(ctx);
            return { projectId: ctx.projectId, meegle: this.accountResult(ctx, 'meegle', status) };
        }
        const [meegle, feishu] = await Promise.all([this.probe(ctx, 'meegle'), this.probe(ctx, 'feishu')]);
        const v = ctx.values;
        let notifications = row('configure', '请先在「飞书消息应用」保存 App ID 和 App Secret。');
        if (ctx.notice?.unavailable) {
            notifications = row('error', '无法读取飞书消息设置，请检查系统钥匙串后重试。');
        } else if (ctx.notice?.appId && ctx.notice.appSecret) {
            try {
                await this.notifications.appToken(ctx.notice, this.shutdown.signal);
                notifications = row('verified', '已通过飞书应用鉴权。本轮 QA 群及机器人入群状态在启动时核对。');
            } catch {
                notifications = row('error', '飞书应用鉴权暂未通过。请核对 App ID、App Secret、应用状态和网络后重试。');
            }
        } else if (ctx.view.configured && v.notificationProvider === 'command') {
            notifications = row('unverified', '此项目使用自定义通知适配器。请在随包 Skill 的 prepare 中检查机器人和本轮 QA 群。');
        } else if (ctx.view.configured && v.notificationProvider === 'feishu-app' && ctx.app && envName.test(v.appSecretEnv || '')) {
            notifications = this.env[v.appSecretEnv] ? row('unverified', '工作台已找到消息应用的凭据引用。选择本轮 QA 群后用 prepare 检查应用和机器人在群状态。')
                : row('configure', '请先在「飞书消息应用」保存 App ID 和 App Secret。');
        }
        await this.current(ctx);
        return { projectId: ctx.projectId, meegle: this.accountResult(ctx, 'meegle', meegle),
            feishu: this.accountResult(ctx, 'feishu', feishu), notifications };
    }

    async check(projectId, bindingVersion, { notificationsUnavailable = false } = {}) {
        return this.snapshot(await this.context(projectId, null, bindingVersion, notificationsUnavailable));
    }

    async checkProjectAccount(projectId, account, bindingVersion) {
        return this.snapshot(await this.context(projectId, projectAccount(account), bindingVersion));
    }

    async lookupProject(projectId, input, bindingVersion) {
        const { query, projectHost } = projectQuery(input.query);
        const account = projectAccount({ ...input, projectHost: projectHost || input.projectHost });
        const ctx = await this.context(projectId, account, bindingVersion);
        if (isDefectCliInstalling('meegle')) { throw new Error('Meegle CLI 正在安装，请稍后重试查询'); }
        if (!ctx.cli.meegle || isDefectCliInstallFailed('meegle')) { throw new Error('请在「项目配置」安装 Meegle CLI，再查询飞书项目'); }
        const status = await this.meegleSession(ctx);
        if (status.state === 'login') { throw new Error('请先在「项目配置」登录 Meegle 项目账号，再查询项目'); }
        if (status.state !== 'verified') { throw new Error(status.message); }
        await this.current(ctx);
        const flags = projectFlags(ctx.values.profile);
        const options = { host: account.host, signal: this.shutdown.signal };
        const result = await this.run(ctx.cli.meegle, ['project', 'search', '--project-key', query, ...flags], options);
        await this.current(ctx);
        const data = payload(result);
        if (result.code !== 0 || !data) { throw new Error('查询飞书项目失败，请核对项目访问权限后重试'); }
        const projects = Array.isArray(data.projects) ? data.projects : data.project_key ? [data] : null;
        if (!projects) { throw new Error('飞书项目查询返回的数据无效'); }
        if (data.pagination?.has_more === true || data.pagination?.total > 1 || projects.length > 1) {
            throw new Error('查到多个空间，请粘贴目标空间链接或输入空间短名');
        }
        if (!projects.length) { throw new Error('未找到飞书项目，请核对链接、空间名称和访问权限'); }
        const project = projects[0];
        if (typeof project?.project_key !== 'string' || !profileName.test(project.project_key) ||
            typeof project.name !== 'string' || !project.name.trim() || project.name.length > 512 || /[\x00-\x1f\x7f]/.test(project.name)) {
            throw new Error('飞书项目查询返回的数据无效');
        }
        if (projectHost && typeof project.simple_name === 'string' && project.simple_name.toLowerCase() !== query.toLowerCase()) {
            throw new Error('查询结果与链接里的空间短名不一致，请核对项目链接');
        }
        const typeResult = await this.run(ctx.cli.meegle, ['workitem', 'meta-types', '--project-key', project.project_key, ...flags], options);
        await this.current(ctx);
        const types = payload(typeResult);
        if (typeResult.code !== 0 || !Array.isArray(types?.list)) { throw new Error('读取工作项类型失败，请核对项目访问权限后重试'); }
        const projectSpace = typeof project.simple_name === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(project.simple_name)
            ? project.simple_name : projectHost ? query : '';
        return { projectKey: project.project_key, name: project.name.trim(), projectHost: account.host, projectSpace, ...defectTypes(types.list) };
    }

    async authorize(projectId, target, bindingVersion, checkBinding) {
        if (!['meegle', 'feishu'].includes(target)) { throw new Error('不支持的授权目标'); }
        return this.authorizeContext({ ...await this.context(projectId, null, bindingVersion), checkBinding }, target);
    }

    async authorizeProjectAccount(projectId, account, bindingVersion) {
        return this.authorizeContext(await this.context(projectId, projectAccount(account), bindingVersion), 'meegle');
    }

    async cancelFeishuAuthorization(projectId, bindingVersion) {
        const ctx = await this.context(projectId, null, bindingVersion);
        const key = this.key(ctx, 'feishu');
        const session = feishuSessions.get(key);
        if (session?.owner === this && session.projectId === projectId) {
            feishuSessions.delete(key);
            session.controller.abort();
        }
        return this.snapshot(ctx);
    }

    async authorizeContext(ctx, target) {
        const status = await this.snapshot(ctx);
        if (status[target].action !== 'authorize') { return status; }
        const key = this.key(ctx, target);
        const sessions = this.sessionsFor(target);
        if (sessions.has(key)) { return this.snapshot(ctx); }
        const stamp = this.stamp(ctx, target);
        this.failures.delete(stamp);
        const canCancel = target === 'feishu' ? { canCancel: true } : {};
        const controller = new AbortController();
        const signal = AbortSignal.any([this.shutdown.signal, controller.signal]);
        const session = { owner: this, projectId: ctx.projectId, stamp, controller,
            row: row('pending', '正在向官方服务申请授权页面。', canCancel) };
        sessions.set(key, session);
        const clear = () => { if (sessions.get(key) === session) { sessions.delete(key); } };
        const failed = () => {
            if (signal.aborted || sessions.get(key) !== session) { return; }
            if (this.failures.size >= 32) { this.failures.delete(this.failures.keys().next().value); }
            this.failures.set(stamp, row('error', '授权未完成或已过期，可以重试。', authorizeAction));
        };
        try {
            if (target === 'feishu') {
                const prepared = await this.prepareFeishuProfile(ctx, signal);
                signal.throwIfAborted();
                if (!ctx.feishuProfile || prepared.action !== 'authorize') {
                    clear();
                    return { ...status, feishu: prepared };
                }
                await this.currentFeishu(ctx, signal);
            }
            const poll = await this.startDevice(ctx, target, signal);
            session.row = row('pending', '已打开官方页面，请以本人账号确认。工作台会自动检查授权结果。',
                { ...canCancel, ...(poll.userCode ? { userCode: poll.userCode } : {}) });
            this.run(ctx.cli[target], poll.args, { host: target === 'meegle' ? ctx.values.host : undefined,
                timeout: poll.timeout, signal }).then(r => { if (r.code !== 0) { failed(); } }, failed)
                .finally(clear);
            return { ...status, [target]: session.row };
        } catch {
            failed();
            clear();
            return { ...status, [target]: this.failures.get(stamp) || row('error', '授权已取消。') };
        }
    }

    async startDevice(ctx, target, signal) {
        const isProject = target === 'meegle';
        const base = isProject ? [...projectLogin(ctx.values), '--device-code'] : ['--profile=' + ctx.feishuProfile, 'auth', 'login'];
        const init = isProject ? ['--phase', 'init', '--format', 'json'] : ['--scope', 'offline_access', '--no-wait', '--json'];
        const result = await this.run(ctx.cli[target], [...base, ...init], { host: isProject ? ctx.values.host : undefined, signal });
        const data = payload(result);
        const opaque = x => typeof x === 'string' && /^[a-zA-Z0-9_.~+/=-]{1,4096}$/.test(x);
        if (result.code || !opaque(data?.device_code) || (isProject && !opaque(data.client_id))) { throw new Error('官方 CLI 未返回授权码'); }
        const expiry = Number(data.expires_in);
        if (!Number.isSafeInteger(expiry) || expiry <= 0) { throw new Error('官方 CLI 未返回有效期限'); }
        const seconds = Math.min(expiry, 900);
        const url = safeVerification(isProject ? data.verification_uri_complete || data.verification_uri : data.verification_url, target, ctx.values.host);
        if (url.includes(data.device_code)) { throw new Error('授权地址携带私有凭据'); }
        const userCode = isProject && typeof data.user_code === 'string' && /^[A-Za-z0-9 -]{3,24}$/.test(data.user_code) ? data.user_code : '';
        if (isProject && !userCode && !data.verification_uri_complete) { throw new Error('缺少用户确认码'); }
        if (isProject) { await this.current(ctx); } else { await this.currentFeishu(ctx, signal); }
        await this.openExternal(url);
        if (isProject) { await this.current(ctx); } else { await this.currentFeishu(ctx, signal); }
        const args = isProject ? [...base, '--phase', 'poll', '--device-code-value', data.device_code, '--client-id', data.client_id,
            '--interval', String(Math.max(1, Math.min(30, Number(data.interval) || 5))), '--expires-in', String(seconds), '--format', 'json']
            : [...base, '--device-code', data.device_code, '--json'];
        return { args, timeout: seconds * 1000 + 5000, userCode };
    }
}

module.exports = { DefectAuth, findCli };
