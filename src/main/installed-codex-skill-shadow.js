'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { parse: parseToml } = require('smol-toml');
const { readTarget } = require('./installed-capability-files');
const { resolveConfigDirectory } = require('./local-config');

function worktreeSkill(root, file) {
    const relative = path.relative(root, file);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
        path.basename(file) !== 'SKILL.md') {
        throw new Error('Codex 同名 Skill 位于当前工作树外，无法按项目覆盖');
    }
    return file;
}

async function configFile({ home, env }) {
    const profile = env?.CODEX_HOME || path.join(home, '.codex');
    if (!path.isAbsolute(profile)) { throw new Error('Codex 配置目录需要是绝对路径'); }
    return path.join(await resolveConfigDirectory(profile), 'config.toml');
}

function config(content) {
    const settings = parseToml(content || '');
    const rules = settings.skills?.config ?? [];
    if (!Array.isArray(rules)) { throw new Error('Codex Skill 配置无法单独调整'); }
    if (settings.skills && typeof settings.skills === 'object') {
        delete settings.skills.config;
        if (!Object.keys(settings.skills).length) { delete settings.skills; }
    }
    return { settings, rules };
}

function marker(file) {
    return '# agent-workbench:skill ' + createHash('sha256').update(file).digest('hex');
}

function disabledRule(file) {
    return Object.assign(Object.create(null), { path: file, enabled: false });
}

function removeRule(content, record) {
    const text = content || '';
    const key = marker(record.source);
    const start = text.indexOf(record.block);
    if (start === -1) {
        if (text.includes(key)) { throw new Error('Codex Skill 的接入条目已被修改'); }
        return content;
    }
    const following = text.slice(start + record.block.length);
    const leading = text.slice(0, start);
    const separator = leading && following && !leading.endsWith('\n') ? record.block.match(/^\r?\n/)?.[0] || '\n' : '';
    const cleaned = leading + separator + following;
    const before = config(text);
    const after = config(cleaned);
    const target = disabledRule(record.source);
    const ownsRule = before.rules.some((rule, index) => isDeepStrictEqual(rule, target) &&
        isDeepStrictEqual(before.rules.filter((_, current) => current !== index), after.rules));
    if (!ownsRule || !isDeepStrictEqual(before.settings, after.settings)) {
        throw new Error('无法单独恢复 Codex Skill 接入条目');
    }
    return cleaned || (record.originallyMissing ? null : '');
}

function appendRule(content, source) {
    const text = content || '';
    const key = marker(source);
    if (text.includes(key)) { throw new Error('Codex Skill 存在未能核对的旧接入条目'); }
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const prefix = text && !text.endsWith('\n') ? eol : '';
    const rule = disabledRule(source);
    const block = prefix + [key, '[[skills.config]]', 'path = ' + JSON.stringify(source), 'enabled = false', key + ' end', ''].join(eol);
    const after = text + block;
    const original = config(text);
    let checked;
    try { checked = config(after); }
    catch { throw new Error('Codex Skill 配置无法安全追加此条目'); }
    if (!isDeepStrictEqual(checked, { settings: original.settings, rules: [...original.rules, rule] })) {
        throw new Error('Codex Skill 配置无法安全追加此条目');
    }
    return { after, block };
}

async function plan({ root, home, env, source, name, previous, remove, allowMissingSource }) {
    if (!previous && (!source || remove)) { return { edits: [], shadow: null }; }
    const file = await configFile({ home, env });
    if (previous) {
        if (previous.file !== file) { throw new Error('Codex Skill 的接入配置位置已变化'); }
        worktreeSkill(root, previous.source);
    }
    const before = await readTarget(file);
    let after = previous ? removeRule(before.content, previous) : before.content;
    let shadow = null;
    if (!remove && source) {
        const canonical = worktreeSkill(root, await fs.realpath(source).catch(error => {
            if (allowMissingSource && error.code === 'ENOENT') { return source; }
            throw error;
        }));
        const written = appendRule(after, canonical);
        shadow = { file, source: canonical, name: name || path.basename(path.dirname(canonical)),
            block: written.block, originallyMissing: after === null };
        after = written.after;
    }
    const section = 'skills.config · ' + (source || previous.source);
    return { edits: after === before.content ? [] : [{ path: file, before: before.content, after, mode: before.mode, section }], shadow };
}

async function inspect({ root, home, env }, record) {
    try {
        if (record.file !== await configFile({ home, env })) { return 'Codex Skill 的接入配置位置已变化'; }
        worktreeSkill(root, record.source);
        const { content } = await readTarget(record.file);
        if (!content?.includes(record.block)) { return 'Codex Skill 的接入条目缺失或已变化'; }
        const { rules } = config(content);
        for (const rule of [...rules].reverse()) {
            if (typeof rule?.enabled !== 'boolean') { continue; }
            if (rule.name === record.name && rule.path === undefined) {
                return rule.enabled ? 'Codex 配置重新启用了同名 Skill' : '';
            }
            if (typeof rule.path !== 'string' || rule.name !== undefined) { continue; }
            const canonical = await fs.realpath(rule.path).catch(() => rule.path);
            if (canonical === record.source) { return rule.enabled ? 'Codex 配置重新启用了同名 Skill' : ''; }
        }
        return 'Codex Skill 的接入条目缺失或已变化';
    } catch { return 'Codex Skill 接入配置无法核验'; }
}

module.exports = { plan, inspect };
