'use strict';

/**
 * prompt 模式能力的声明格式与收录校验。
 * 声明位于 src/capabilities/<kind>/<id>/capability.json，宿主资料位于 src/capabilities/hosts.json。
 * 宿主适配和能力间冲突在收录时解决，Agent 只执行已确定的接入方式。
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const STRENGTHS = Object.freeze(['on-demand', 'resident', 'enforced']);
const KINDS = Object.freeze(['skill', 'mcp', 'tool', 'rule']);
const OPERATIONS = Object.freeze(['access', 'upgrade', 'remove']);
const PLACEMENTS = Object.freeze(['context-block', 'hook', 'skill-dir', 'mcp-server']);
const PROBES = Object.freeze(['block', 'file-exists', 'command-version', 'repo-baseline']);
const PROBE_COMMANDS = Object.freeze(['openspec', 'node', 'npm', 'git', 'lark-cli', 'gws']);
const ID = /^[a-z][a-z0-9-]{1,63}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const SECRET_KEY = /(token|secret|password|passwd|credential|api[-_]?key|private[-_]?key)/i;
const MAX_BLOCK_LINES = 30;

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function nonEmpty(value) { return typeof value === 'string' && value.trim().length > 0; }

function normalizeRepository(value) {
    if (!nonEmpty(value)) { return ''; }
    let text = value.trim().toLowerCase();
    text = text.replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '');
    text = text.replace(/^([^/:]+):(?!\d)/, '$1/');
    return text.replace(/\.git$/, '').replace(/\/+$/, '');
}

/** 返回参数中疑似凭据的键路径。 */
function secretKeys(params, prefix = '') {
    if (!isObject(params)) { return []; }
    const found = [];
    for (const [key, value] of Object.entries(params)) {
        const name = prefix ? prefix + '.' + key : key;
        if (SECRET_KEY.test(key)) { found.push(name); }
        if (isObject(value)) { found.push(...secretKeys(value, name)); }
    }
    return found;
}

/**
 * 能力随包发布的结构化环境清单（如 WTC 建号 Skill 可用的测试环境）的校验。
 * 清单是公开配置，不得含令牌等凭据；新增环境由工作台发布时一并更新。
 */
function validateEnvironments(data) {
    const errors = [];
    if (!isObject(data) || data.schema !== 1 || !Array.isArray(data.environments) || !data.environments.length) {
        return ['环境清单需要 schema 为 1 和非空的 environments 数组'];
    }
    const ids = new Set();
    for (const [index, env] of data.environments.entries()) {
        const label = '环境 #' + (index + 1);
        if (!isObject(env)) { errors.push(label + ' 必须是对象'); continue; }
        if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(env.id || '')) { errors.push(label + ' 的 id 必须是小写 kebab-case'); }
        else if (ids.has(env.id)) { errors.push('环境 id 重复：' + env.id); }
        ids.add(env.id);
        if (!nonEmpty(env.name)) { errors.push(label + ' 缺少 name'); }
        if (!/^[a-z]+$/.test(env.product || '')) { errors.push(label + ' 的 product 必须是小写字母（如 cv、dh）'); }
        if (typeof env.enabled !== 'boolean') { errors.push(label + ' 的 enabled 必须是布尔值'); }
        if (!/^[a-z0-9][a-z0-9-]*$/.test(env.mcp || '')) { errors.push(label + ' 的 mcp（MCP 登记名）格式不正确'); }
        const page = env.page;
        if (!isObject(page) || !/^https?:\/\//.test(page.url || '') || !nonEmpty(page.serverLabel) ||
            (page.start !== undefined && !nonEmpty(page.start))) {
            errors.push(label + ' 的 page 需要 http(s) 的 url 和 serverLabel，start 可选');
        }
        const defaults = env.defaults;
        if (!isObject(defaults) || !Number.isInteger(defaults.newLevel) || defaults.newLevel < 1 || !Number.isInteger(defaults.chips) ||
            defaults.chips < 1 || !Number.isInteger(defaults.iapTotal) || defaults.iapTotal < 0 || !Number.isInteger(defaults.subjectId) || defaults.subjectId < 1) {
            errors.push(label + ' 的 defaults 需要整数 newLevel、chips、iapTotal、subjectId');
        }
        for (const key of secretKeys(env)) { errors.push(label + ' 不得包含凭据：' + key); }
    }
    if (!data.environments.some(env => isObject(env) && env.enabled === true)) { errors.push('至少需要一个启用的环境'); }
    return errors;
}

function renderTemplate(text, params) {
    return String(text).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key) => {
        const value = key.split('.').reduce((current, part) => (isObject(current) ? current[part] : undefined), params);
        if (value === undefined || value === null) { throw new Error('提示词模板引用了未定义的参数：' + key); }
        return String(value);
    });
}

function supportedHosts(declaration, hosts) {
    return Object.keys(hosts).filter(host => isObject(declaration.hosts) && isObject(declaration.hosts[host]));
}

/**
 * 校验一份声明，返回问题列表；空列表表示可以收录。
 * files 为声明引用的文本内容（prompts、block），用于检查模板和区块长度。
 */
function validateDeclaration(declaration, { hosts, files = {} } = {}) {
    const errors = [];
    const add = message => errors.push(message);
    if (!isObject(declaration)) { return ['声明必须是 JSON 对象']; }
    if (!ID.test(declaration.id || '')) { add('id 缺失或格式不正确'); }
    for (const field of ['name', 'summary', 'whenToUse']) { if (!nonEmpty(declaration[field])) { add(field + ' 缺失'); } }
    if (!VERSION.test(declaration.version || '')) { add('version 必须是 x.y.z'); }
    if (!KINDS.includes(declaration.kind)) { add('kind 必须是 ' + KINDS.join(' / ')); }
    if (!STRENGTHS.includes(declaration.strength)) { add('strength 必须是 ' + STRENGTHS.join(' / ')); }
    const scope = declaration.scope;
    if (!isObject(scope) || !['generic', 'repository'].includes(scope.type)) { add('scope.type 必须是 generic 或 repository'); }
    else if (scope.type === 'repository' && (!Array.isArray(scope.repositories) || !scope.repositories.length ||
        scope.repositories.some(repo => !normalizeRepository(repo)))) { add('绑定仓库的能力必须列出仓库标识'); }
    if (declaration.params !== undefined && !isObject(declaration.params)) { add('params 必须是对象'); }
    if (declaration.assets !== undefined && (!Array.isArray(declaration.assets) ||
        declaration.assets.some(item => !nonEmpty(item) || path.isAbsolute(item) || item.split(/[\\/]/).includes('..')))) {
        add('assets 必须是能力目录内的相对路径列表');
    }
    if (declaration.environments !== undefined && (!nonEmpty(declaration.environments) || path.isAbsolute(declaration.environments) ||
        declaration.environments.split(/[\\/]/).includes('..') || !(declaration.assets || []).some(item => declaration.environments.startsWith(item.replace(/\/$/, '') + '/')))) {
        add('environments 必须是 assets 目录内的相对路径');
    }
    if (declaration.bundle !== undefined && (!Array.isArray(declaration.bundle) || declaration.bundle.some(item =>
        !isObject(item) || !/^(main|capabilities)\/[A-Za-z0-9._/-]+$/.test(item.from || '') || item.from.split('/').includes('..') ||
        !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(item.to || '') || item.to.split('/').includes('..')))) {
        add('bundle 每项需要位于应用源码 main/ 或 capabilities/ 下的 from，以及资源目录内的 to');
    }
    if (declaration.legacyBlockPrefix !== undefined && !/^agent-workbench:[a-z0-9:-]+$/.test(declaration.legacyBlockPrefix)) {
        add('legacyBlockPrefix 格式不正确');
    }
    for (const key of secretKeys(declaration.params)) { add('预植入参数不得包含凭据：' + key); }

    const targets = Array.isArray(declaration.targetStates) ? declaration.targetStates : [];
    if (!targets.length) { add('至少需要一条目标状态'); }
    const targetIds = new Set();
    for (const target of targets) {
        if (!isObject(target) || !nonEmpty(target.id) || !nonEmpty(target.description)) { add('目标状态需要 id 和 description'); continue; }
        if (targetIds.has(target.id)) { add('目标状态 id 重复：' + target.id); }
        targetIds.add(target.id);
    }
    const checks = Array.isArray(declaration.verification) ? declaration.verification : [];
    const verified = new Set();
    for (const check of checks) {
        if (!isObject(check) || !nonEmpty(check.id) || !nonEmpty(check.description)) { add('验证标准需要 id 和 description'); continue; }
        if (!targetIds.has(check.target)) { add('验证标准 ' + check.id + ' 指向不存在的目标状态'); continue; }
        verified.add(check.target);
        if (check.hosts !== undefined && (!Array.isArray(check.hosts) || check.hosts.some(host => !(host in (hosts || {}))))) {
            add('验证标准 ' + check.id + ' 的 hosts 必须是已知宿主列表');
        }
        if (check.probe !== undefined) { errors.push(...validateProbe(check.id, check.probe)); }
    }
    for (const id of targetIds) { if (!verified.has(id)) { add('目标状态 ' + id + ' 没有对应的验证标准'); } }

    const prompts = declaration.prompts;
    for (const operation of OPERATIONS) {
        if (!isObject(prompts) || !nonEmpty(prompts[operation])) { add('缺少 ' + operation + ' 提示词'); }
    }

    const hostNames = Object.keys(hosts || {});
    const declared = isObject(declaration.hosts) ? Object.keys(declaration.hosts) : [];
    const unsupported = Array.isArray(declaration.unsupportedHosts) ? declaration.unsupportedHosts : [];
    for (const host of declared) { if (!hostNames.includes(host)) { add('未知宿主：' + host); } }
    for (const host of hostNames) {
        const placement = isObject(declaration.hosts) ? declaration.hosts[host] : undefined;
        if (!placement) {
            if (!unsupported.includes(host)) { add('宿主 ' + host + ' 既没有接入方式，也未声明不支持'); }
            continue;
        }
        if (unsupported.includes(host)) { add('宿主 ' + host + ' 同时声明了接入方式和不支持'); }
        if (!PLACEMENTS.includes(placement.type)) { add('宿主 ' + host + ' 的接入方式类型不正确'); continue; }
        if (placement.type === 'hook') {
            if (!nonEmpty(placement.event) || !hosts[host].hooks.includes(placement.event)) {
                add('宿主 ' + host + ' 不支持 Hook ' + (placement.event || '') + '，请提供专门的接入方式或声明不支持');
            }
            if (!['inject', 'deny'].includes(placement.action)) { add('Hook 只能注入提示或拦截（action: inject / deny）'); }
        }
        if (placement.type === 'context-block' && declaration.strength === 'on-demand') {
            add('按需型能力不应写入全局上下文文档');
        }
    }
    if (declaration.strength === 'enforced' && !declared.some(host => declaration.hosts[host].type === 'hook')) {
        add('强制型能力至少需要一个宿主使用 Hook');
    }
    if (declaration.strength === 'resident' && !declared.some(host => declaration.hosts[host].type === 'context-block')) {
        add('常驻型能力需要写入全局上下文文档');
    }
    if (declared.some(host => declaration.hosts[host].type === 'context-block')) {
        if (!nonEmpty(declaration.block)) { add('写入全局上下文文档的能力需要 block 模板'); }
        else if (typeof files[declaration.block] === 'string' && files[declaration.block].trim().split('\n').length > MAX_BLOCK_LINES) {
            add('区块模板超过 ' + MAX_BLOCK_LINES + ' 行，请把正文移到详情文档');
        }
    }
    return errors;
}

function validateProbe(id, probe) {
    const errors = [];
    if (!isObject(probe) || !PROBES.includes(probe.type)) { return ['验证标准 ' + id + ' 的探测类型必须是 ' + PROBES.join(' / ')]; }
    if (probe.type === 'command-version') {
        if (!PROBE_COMMANDS.includes(probe.command)) { errors.push('验证标准 ' + id + ' 只能读取 ' + PROBE_COMMANDS.join(' / ') + ' 的版本'); }
        if (!nonEmpty(probe.expect)) { errors.push('验证标准 ' + id + ' 需要 expect'); }
    } else if (probe.type === 'file-exists' && !nonEmpty(probe.path)) {
        errors.push('验证标准 ' + id + ' 需要 path');
    } else if (probe.type === 'repo-baseline') {
        const paths = probe.absent || [];
        const deps = probe.packageForbid || [];
        if (!Array.isArray(paths) || !Array.isArray(deps) || !paths.length && !deps.length) {
            errors.push('验证标准 ' + id + ' 的仓库基线需要 absent 或 packageForbid');
        } else if (paths.some(item => !nonEmpty(item) || item.startsWith('/') || item.split('/').includes('..') || item.slice(0, -1).includes('*') && !path.posix.basename(item).includes('*'))) {
            errors.push('验证标准 ' + id + ' 的 absent 必须是仓库内相对路径，通配符只能出现在最后一级');
        }
    }
    return errors;
}

function scopesOverlap(a, b) {
    if (a.type === 'generic' || b.type === 'generic') { return true; }
    const left = new Set(a.repositories.map(normalizeRepository));
    return b.repositories.some(repo => left.has(normalizeRepository(repo)));
}

/** 检查已收录能力之间的冲突：区块重叠、同一 Hook 触发点、作用范围重叠且目标状态互斥。 */
function findConflicts(declarations) {
    const conflicts = [];
    for (let i = 0; i < declarations.length; i += 1) {
        for (let j = i + 1; j < declarations.length; j += 1) {
            const a = declarations[i];
            const b = declarations[j];
            const pair = a.id + ' 与 ' + b.id;
            if (a.id === b.id) { conflicts.push('能力 ID 重复：' + a.id); continue; }
            for (const host of Object.keys(a.hosts || {})) {
                const left = a.hosts[host];
                const right = (b.hosts || {})[host];
                if (!right) { continue; }
                if (left.type === 'context-block' && right.type === 'context-block' && (left.blockId || a.id) === (right.blockId || b.id)) {
                    conflicts.push(pair + ' 在 ' + host + ' 使用同一区块');
                }
                if (left.type === 'hook' && right.type === 'hook' && left.event === right.event &&
                    (left.matcher || '*') === (right.matcher || '*') && left.action !== right.action) {
                    conflicts.push(pair + ' 在 ' + host + ' 的 ' + left.event + ' 上规则相互矛盾');
                }
            }
            if (!scopesOverlap(a.scope, b.scope)) { continue; }
            for (const left of a.targetStates || []) {
                if (!left.key) { continue; }
                for (const right of b.targetStates || []) {
                    if (right.key === left.key && String(right.value) !== String(left.value)) {
                        conflicts.push(pair + ' 的目标状态 ' + left.key + ' 互斥（' + left.value + ' / ' + right.value + '）');
                    }
                }
            }
        }
    }
    return conflicts;
}

/** 递归读取文件或目录，返回 { 相对路径: Buffer }，路径分隔符统一为 /。 */
async function readTree(target, relative) {
    const stat = await fs.stat(target);
    if (stat.isFile()) { return { [relative.split(path.sep).join('/')]: await fs.readFile(target) }; }
    const result = {};
    for (const name of (await fs.readdir(target)).sort()) {
        if (name === '.DS_Store') { continue; }
        Object.assign(result, await readTree(path.join(target, name), path.join(relative, name)));
    }
    return result;
}

async function readHosts(catalogRoot) {
    return JSON.parse(await fs.readFile(path.join(catalogRoot, 'hosts.json'), 'utf8'));
}

/**
 * 读取 catalog.json 中 delivery 为 prompt 的能力，返回声明及其引用的文本文件。
 * 任一声明不合格或存在冲突时抛出错误，阻止发布。
 */
async function loadPromptCapabilities(catalogRoot) {
    const entries = JSON.parse(await fs.readFile(path.join(catalogRoot, 'catalog.json'), 'utf8'));
    const hosts = await readHosts(catalogRoot);
    const capabilities = [];
    const problems = [];
    for (const entry of entries.filter(item => item.delivery === 'prompt')) {
        const directory = path.join(catalogRoot, path.dirname(entry.source));
        const declaration = JSON.parse(await fs.readFile(path.join(directory, 'capability.json'), 'utf8'));
        const files = {};
        const references = [...Object.values(declaration.prompts || {}), declaration.block, ...(declaration.docs || [])].filter(nonEmpty);
        for (const reference of references) {
            const file = path.resolve(directory, reference);
            if (!file.startsWith(directory + path.sep)) { problems.push(entry.id + '：引用超出能力目录 ' + reference); continue; }
            files[reference] = await fs.readFile(file, 'utf8');
        }
        const assets = {};
        for (const reference of Array.isArray(declaration.assets) ? declaration.assets.filter(nonEmpty) : []) {
            const target = path.resolve(directory, reference);
            if (!target.startsWith(directory + path.sep)) { problems.push(entry.id + '：assets 超出能力目录 ' + reference); continue; }
            try { Object.assign(assets, await readTree(target, path.relative(directory, target))); }
            catch { problems.push(entry.id + '：找不到 assets ' + reference); }
        }
        const sourceRoot = path.dirname(catalogRoot);
        for (const item of Array.isArray(declaration.bundle) ? declaration.bundle : []) {
            const from = path.resolve(sourceRoot, item.from || '');
            if (!from.startsWith(sourceRoot + path.sep)) { problems.push(entry.id + '：bundle 超出应用源码 ' + item.from); continue; }
            try {
                const tree = await readTree(from, '');
                for (const [name, content] of Object.entries(tree)) {
                    assets[name ? item.to + '/' + name : item.to] = content;
                }
            } catch { if (!item.optional) { problems.push(entry.id + '：找不到 bundle ' + item.from); } }
        }
        let environments = null;
        if (nonEmpty(declaration.environments)) {
            try {
                const data = JSON.parse(await fs.readFile(path.resolve(directory, declaration.environments), 'utf8'));
                problems.push(...validateEnvironments(data).map(message => entry.id + '：' + message));
                environments = Array.isArray(data.environments) ? data.environments : null;
            } catch { problems.push(entry.id + '：无法读取环境清单 ' + declaration.environments); }
        }
        const errors = validateDeclaration(declaration, { hosts, files });
        if (declaration.id !== entry.id || declaration.version !== entry.version) { errors.push('catalog.json 中的 id 或版本与声明不一致'); }
        problems.push(...errors.map(message => entry.id + '：' + message));
        capabilities.push({ declaration, files, assets, directory, environments });
    }
    problems.push(...findConflicts(capabilities.map(item => item.declaration)));
    if (problems.length) {
        const error = new Error('能力声明未通过收录校验：\n' + problems.join('\n'));
        error.problems = problems;
        throw error;
    }
    return { hosts, capabilities };
}

module.exports = {
    STRENGTHS, OPERATIONS, PROBE_COMMANDS, MAX_BLOCK_LINES,
    normalizeRepository, secretKeys, renderTemplate, supportedHosts,
    validateDeclaration, validateEnvironments, findConflicts, readHosts, loadPromptCapabilities
};