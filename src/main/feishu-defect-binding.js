'use strict';

const fs = require('node:fs/promises');
const { constants, statSync } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { authorizationValues, formValues, projectBinding, projectFormValues, updateBinding } = require('./feishu-defect-settings');
const { normalizeProjectLink, projectSpaceOf } = require('./feishu-defect-sources');
const { teamProjectLink } = require('./feishu-defect-team-defaults');
const path = require('node:path');
const { readJson, writeJson } = require('./local-config');
const { checkSettings, validateWorkbenchValues: validate, BindingError } = require('../capabilities/skills/feishu-defect-agent/scripts/lib/workbench-binding.mjs');
const example = require('../capabilities/skills/feishu-defect-agent/assets/binding.example.json');

const MAX_BYTES = 512 * 1024;
const PROJECT_SKILL_VERSION = '1.6.13';
const supportsProjectSkill = version => ['1.4.0', '1.5.0', '1.5.1', '1.6.0', '1.6.1', '1.6.2', '1.6.3', '1.6.4', '1.6.5', '1.6.6', '1.6.7', '1.6.8', '1.6.9', '1.6.10', '1.6.11', '1.6.12', PROJECT_SKILL_VERSION].includes(version);
function stamp(info) {
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

function fileStamp(file) {
    try { return stamp(statSync(file, { bigint: true })); }
    catch (error) { if (error.code === 'ENOENT') { return null; } throw error; }
}

async function readBinding(file, privateFile = false) {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | (privateFile ? constants.O_NOFOLLOW : 0));
    try {
        const stat = await handle.stat({ bigint: true });
        if (!stat.isFile() || stat.size > MAX_BYTES) { throw new BindingError('请选择 512 KiB 以内的普通 JSON 文件'); }
        if (privateFile && ((stat.mode & 0o077n) || (process.getuid && stat.uid !== BigInt(process.getuid())))) {
            throw new BindingError('无法安全读取本机项目设置');
        }
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) { break; }
            length += bytesRead;
        }
        if (length > MAX_BYTES) { throw new BindingError('绑定文件超过大小上限'); }
        let data;
        try { data = JSON.parse(buffer.toString('utf8', 0, length)); }
        catch { throw new BindingError('绑定文件不是有效 JSON'); }
        if (!data || typeof data !== 'object' || Array.isArray(data) ||
            (data.repositories != null && (!Array.isArray(data.repositories) || data.repositories.some(row => !row || typeof row !== 'object' || Array.isArray(row))))) {
            throw new BindingError('飞书项目配置格式无效');
        }
        checkSettings(data, 0, true);
        const before = stamp(stat);
        if (before !== stamp(await handle.stat({ bigint: true }))) { throw new BindingError('文件读取期间已变化，请重新打开'); }
        return { data, digest: createHash('sha256').update(buffer.subarray(0, length)).digest('hex'), stamp: before };
    } finally { await handle.close(); }
}

function isWithin(root, target) {
    const relative = path.relative(root, target);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function validateProject(data) {
    return require('../capabilities/skills/feishu-defect-agent-1.4.0/scripts/lib/workbench-binding.mjs').validateWorkbenchValues(data);
}

function savedProjectLink(binding) {
    const space = projectSpaceOf(binding);
    const inferred = space ? normalizeProjectLink(`https://${binding.host}/${space}/overview`) : '';
    const metadata = binding?.workbench_project_link;
    const recorded = normalizeProjectLink(metadata?.url);
    return { url: inferred, overridden: recorded !== inferred || metadata?.overridden !== false };
}

function sameProjectLink(left, right) {
    return left.toLowerCase() === right.toLowerCase();
}

function projectLinkSettings(state) {
    const binding = state.source?.data;
    const saved = binding ? savedProjectLink(binding) : null;
    const usePreset = state.teamLink && !saved?.overridden;
    return {
        projectLink: usePreset ? state.teamLink : saved?.url || '',
        teamProjectLink: state.teamLink,
        projectLinkOverridden: Boolean(saved?.overridden),
        projectLinkNeedsLookup: Boolean(usePreset && !sameProjectLink(saved?.url || '', state.teamLink))
    };
}

function updateProjectLink(binding, before, { projectLink, useTeamProjectLink }) {
    if (projectLink === undefined && !useTeamProjectLink) { return; }
    const submitted = normalizeProjectLink(projectLink);
    const resolved = savedProjectLink(binding).url;
    const previous = before.source?.data;
    if (projectLink === '' && !useTeamProjectLink && !resolved && previous?.project_key === binding.project_key &&
        previous.host === binding.host && !savedProjectLink(previous).url) { return; }
    if (!submitted || !sameProjectLink(submitted, resolved)) {
        throw new Error('飞书项目链接与查询结果不一致，请重新查询');
    }
    const matchesPreset = sameProjectLink(submitted, before.teamLink);
    if (useTeamProjectLink && !matchesPreset) { throw new Error('团队飞书项目链接已变化，请重新打开表单'); }
    const overridden = !useTeamProjectLink && (!matchesPreset || Boolean(previous && savedProjectLink(previous).overridden));
    binding.workbench_project_link = { url: resolved, overridden };
}

class FeishuDefectBinding {
    constructor({ userDataPath, getActive, projectLinkPreset = teamProjectLink }) {
        this.data = path.resolve(userDataPath);
        this.getActive = getActive;
        this.projectLinkPreset = projectLinkPreset;
        this.writeQueue = Promise.resolve();
    }

    active(id) {
        const project = this.getActive();
        if (!id || !project || project.id !== id || !project.rootPath) { throw new Error('当前工作树已变化，请重新选择'); }
        return project;
    }

    async context(id) {
        const root = this.active(id).rootPath;
        if (await fs.realpath(root) !== root || !(await fs.stat(root)).isDirectory()) { throw new Error('当前工作树路径已失效'); }
        const key = createHash('sha256').update(root).digest('hex');
        const dir = path.join(this.data, 'feishu-defect-bindings', key);
        const check = () => {
            if (this.active(id).rootPath !== root) { throw new Error('当前工作树已变化，请重新选择'); }
        };
        check();
        return { id, root, dir, check, projectFile: path.join(dir, 'project.json'),
            reference: path.join(dir, 'reference.json'), template: path.join(dir, 'binding.json') };
    }

    async directory(ctx) {
        if (isWithin(ctx.root, this.data)) { throw new Error('工作台用户目录必须位于业务工程之外'); }
        await fs.mkdir(this.data, { recursive: true, mode: 0o700 });
        const realData = await fs.realpath(this.data);
        if (isWithin(ctx.root, realData)) { throw new Error('工作台用户目录必须位于业务工程之外'); }
        let current = realData;
        for (const segment of ['feishu-defect-bindings', path.basename(ctx.dir)]) {
            current = path.join(current, segment);
            await fs.mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') { throw error; } });
            const stat = await fs.lstat(current);
            if (!stat.isDirectory()) { throw new Error('工作台绑定目录无效'); }
        }
        ctx.check();
    }

    enqueue(task) {
        const result = this.writeQueue.then(task);
        this.writeQueue = result.catch(() => {});
        return result;
    }

    async readState(ctx, managed = false) {
        const record = managed ? ctx.projectFile : ctx.reference;
        const refStamp = fileStamp(record);
        const file = managed ? (refStamp ? record : null) : await this.selected(ctx);
        const source = file ? await readBinding(file, managed) : null;
        const teamLink = managed ? normalizeProjectLink(await this.projectLinkPreset(ctx.root)) : '';
        const check = () => {
            ctx.check();
            if (fileStamp(record) !== refStamp || (file && fileStamp(file) !== source.stamp)) {
                throw new Error('项目配置已变化，请重新打开表单');
            }
        };
        check();
        const revision = createHash('sha256').update(JSON.stringify([ctx.id, ctx.root, file, refStamp, source?.digest, teamLink])).digest('hex');
        return { file, source, revision, check, teamLink };
    }

    settingsResult(ctx, state, { forAuthorization = false, projectForm = false, managed = false } = {}) {
        let configured = false;
        let message = '请填写飞书项目设置。';
        if (state.source) {
            try {
                (managed ? validateProject : validate)(state.source.data);
                configured = true;
                message = '本机项目配置已保存。账号与项目权限需单独验证。';
            }
            catch (error) { message = error.message; }
        }
        const links = managed ? projectLinkSettings(state) : null;
        if (links?.projectLinkNeedsLookup) {
            configured = false;
            message = state.source ? '团队飞书项目链接已更新，请查询并保存新项目。' : '已预填团队飞书项目链接，请查询并保存项目。';
        }
        const result = { projectId: ctx.id, configured, message, revision: state.revision, ...links };
        if (!projectForm && !managed) { result.path = state.file; }
        if (forAuthorization) { result.values = authorizationValues(state.source?.data); }
        else if (projectForm || managed) { result.values = projectFormValues(state.source?.data); }
        else { result.values = formValues(state.source?.data, ctx.root, state.file ? path.dirname(state.file) : ctx.root); }
        return result;
    }

    async readSettings(projectId, options = {}) {
        const managed = supportsProjectSkill(options.bindingVersion);
        if (managed) { await this.ensureOwned(projectId); }
        const ctx = await this.context(projectId);
        return this.settingsResult(ctx, await this.readState(ctx, managed), { ...options, managed });
    }

    async saveSettings(projectId, revision, values, options = {}) {
        const managed = supportsProjectSkill(options.bindingVersion);
        if (managed) { await this.ensureOwned(projectId); }
        return this.enqueue(async () => {
            const ctx = await this.context(projectId);
            const before = await this.readState(ctx, managed);
            if (typeof revision !== 'string' || revision !== before.revision) { throw new Error('项目配置已变化，请重新打开表单'); }
            const base = before.file ? path.dirname(before.file) : ctx.root;
            const binding = updateBinding(before.source?.data, values, ctx.root, base, { ...options, managed });
            if (managed) { updateProjectLink(binding, before, options); }
            (managed ? validateProject : validate)(binding);
            if (Buffer.byteLength(JSON.stringify(binding)) > MAX_BYTES) { throw new Error('绑定文件超过大小上限'); }
            await this.directory(ctx);
            before.check();
            const existingOwnedFile = before.file && path.dirname(before.file) === ctx.dir &&
                (before.file === ctx.template || /^settings-[a-f0-9-]{36}\.json$/.test(path.basename(before.file)));
            if (managed) {
                await writeJson(ctx.projectFile, binding, before.check);
            } else if (existingOwnedFile) {
                await writeJson(before.file, binding, before.check);
            } else {
                const file = path.join(ctx.dir, 'settings-' + randomUUID() + '.json');
                await writeJson(file, binding, before.check);
                try { await writeJson(ctx.reference, { path: file }, before.check); }
                catch (error) { await fs.rm(file, { force: true }); throw error; }
            }
            return this.settingsResult(ctx, await this.readState(ctx, managed), { ...options, managed });
        });
    }

    async hasProject(projectId) {
        const ctx = await this.context(projectId);
        return fileStamp(ctx.projectFile) !== null;
    }

    /** 读取已有设置用于迁移，保留原文件和运行记录。 */
    async projectCandidate(ctx, includeOwned = true, { forMigration = false } = {}) {
        try {
            const owned = includeOwned ? await this.readState(ctx, true) : null;
            const projectLinkNeedsLookup = Boolean(owned?.source && projectLinkSettings(owned).projectLinkNeedsLookup);
            if (!forMigration && projectLinkNeedsLookup) {
                throw new Error('请先在工作台查询并保存更新后的团队飞书项目链接');
            }
            const source = owned?.source ? owned : await this.readState(ctx);
            if (!source.source) { return null; }
            const preference = savedProjectLink(source.source.data);
            const data = owned?.source ? { ...source.source.data } : projectBinding(source.source.data, ctx.root, path.dirname(source.file));
            delete data.workbench_project_link;
            validateProject(data);
            if (Buffer.byteLength(JSON.stringify(data)) > MAX_BYTES) { return null; }
            const candidate = { data, check: source.check };
            if (forMigration) {
                candidate.projectLinkNeedsLookup = projectLinkNeedsLookup;
                if (preference.url) { candidate.projectLinkPreference = preference; }
            }
            return candidate;
        } catch (error) {
            if (error instanceof SyntaxError ||
                ['INVALID_BINDING', 'BINDING_REQUIRED', 'ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) { return null; }
            throw error;
        }
    }

    /** 新共享文件只创建一次，旧引用仍可用于恢复历史任务。 */
    adoptProject(projectId, candidate, checkBinding) {
        return this.enqueue(async () => {
            const ctx = await this.context(projectId);
            const before = await this.readState(ctx, true);
            if (before.source) { throw new Error('项目配置已变化，请重新打开表单'); }
            await this.directory(ctx);
            await checkBinding?.();
            await this.writeProjectCandidate(ctx, before, candidate);
        });
    }

    writeProjectCandidate(ctx, before, candidate) {
        const data = { ...candidate.data };
        if (candidate.projectLinkPreference) { data.workbench_project_link = candidate.projectLinkPreference; }
        if (Buffer.byteLength(JSON.stringify(data)) > MAX_BYTES) { throw new Error('绑定文件超过大小上限'); }
        return writeJson(ctx.projectFile, data, () => { before.check(); candidate.check(); });
    }

    /** 从曾关联的文件提取项目固定信息，保留旧版的运行入口及文件。 */
    ensureOwned(projectId) {
        return this.enqueue(async () => {
            const ctx = await this.context(projectId);
            if (fileStamp(ctx.projectFile) !== null) { return; }
            const owned = await this.readState(ctx, true);
            const candidate = await this.projectCandidate(ctx, false, { forMigration: true });
            if (!candidate) { return; }
            await this.directory(ctx);
            await this.writeProjectCandidate(ctx, owned, candidate);
        });
    }

    /** 旧版共用的工作树设置在首次使用时复制到本宿主，保留原有扩展字段。 */
    importLegacy(projectId, file) {
        return this.enqueue(async () => {
            const ctx = await this.context(projectId);
            if (await this.selected(ctx)) { return; }
            const { data } = await readBinding(file);
            validate(data);
            // 旧文件中的仓库相对路径仍应从它原来的目录解析。
            for (const repo of data.repositories || []) {
                if (repo.path) { repo.path = path.resolve(path.dirname(file), repo.path); }
            }
            await this.directory(ctx);
            const target = path.join(ctx.dir, 'settings-' + randomUUID() + '.json');
            await writeJson(target, data, ctx.check);
            try { await writeJson(ctx.reference, { path: target }, ctx.check); }
            catch (error) { await fs.rm(target, { force: true }); throw error; }
        });
    }

    async selected(ctx) {
        const reference = await readJson(ctx.reference, null);
        if (!reference) { return null; }
        if (typeof reference.path !== 'string' || !path.isAbsolute(reference.path) || path.extname(reference.path).toLowerCase() !== '.json') {
            throw new BindingError('工作台绑定记录无效，请重新选择文件');
        }
        return reference.path;
    }

    async describe(ctx, file) {
        let configured = false;
        let message = '请填写当前工作树使用的飞书项目和缺陷来源。';
        if (file) {
            try {
                validate((await readBinding(file)).data);
                configured = true;
                message = '绑定格式已检查。支持工作台配置的 Skill 会读取当前工作树与宿主的设置。运行独立版时可通过 --binding 指定此文件。';
            } catch (error) {
                message = error instanceof BindingError ? error.message : '绑定文件无法读取，请核对路径或重新选择。';
            }
        }
        ctx.check();
        return { projectId: ctx.id, configured, path: file, message };
    }

    async status(projectId) {
        const ctx = await this.context(projectId);
        return this.describe(ctx, await this.selected(ctx));
    }

    link(projectId, file) {
        return this.enqueue(() => this.linkNow(projectId, file));
    }

    async linkNow(projectId, file) {
        const ctx = await this.context(projectId);
        if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.json') {
            throw new Error('请选择单项目绑定 JSON 文件');
        }
        const result = await this.describe(ctx, file);
        if (!result.configured) { throw new Error(result.message); }
        await this.directory(ctx);
        await writeJson(ctx.reference, { path: file }, ctx.check);
        ctx.check();
        return result;
    }

    template(projectId) {
        return this.enqueue(() => this.templateNow(projectId));
    }

    async templateNow(projectId) {
        const ctx = await this.context(projectId);
        await this.directory(ctx);
        const sample = structuredClone(example);
        sample.repositories[0].path = ctx.root;
        try {
            await fs.writeFile(ctx.template, JSON.stringify(sample, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        } catch (error) {
            if (error.code !== 'EEXIST') { throw error; }
            if (!(await fs.lstat(ctx.template)).isFile()) { throw new Error('工作台模板路径已被占用'); }
        }
        await writeJson(ctx.reference, { path: ctx.template }, ctx.check);
        return this.describe(ctx, ctx.template);
    }
}

module.exports = { FeishuDefectBinding, PROJECT_SKILL_VERSION, supportsProjectSkill };
