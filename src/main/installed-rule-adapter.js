'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_CONTEXT_BYTES = 512 * 1024;
const CAPABILITY_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function inside(root, target) {
    const relative = path.relative(root, target);
    return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
        && !relative.split(path.sep).includes('.git');
}

function ruleError(message) {
    return Object.assign(new Error(message), { code: 'WORKBENCH_RULE_CONFLICT' });
}

function missing(error) {
    return error.code === 'ENOENT';
}

async function readEntry(root, name, scope = '当前工作树') {
    const entry = path.join(root, name);
    if (!inside(root, entry)) { throw ruleError('规则目标不在' + scope + '。'); }
    let parent = path.dirname(entry);
    while (parent !== root) {
        const stat = await fs.lstat(parent).catch((error) => {
            if (!missing(error)) { throw error; }
            return null;
        });
        if (stat && !stat.isDirectory()) { throw ruleError('规则入口的父目录不是普通目录。'); }
        parent = path.dirname(parent);
    }
    const info = await fs.lstat(entry).catch((error) => {
        if (!missing(error)) { throw error; }
        return null;
    });
    if (!info) { return { entry, path: entry, content: null }; }
    const target = info.isSymbolicLink() ? await fs.realpath(entry).catch(() => {
        throw ruleError('规则文件的符号链接无法解析。');
    }) : entry;
    if (!inside(root, target)) { throw ruleError('规则文件指向' + scope + '之外。'); }
    const file = await fs.lstat(target);
    if (!file.isFile() || file.nlink !== 1 || file.size > MAX_CONTEXT_BYTES) {
        throw ruleError('规则目标须为' + scope + '内可独立更新的 Markdown 普通文件。');
    }
    const bytes = await fs.readFile(target);
    const content = bytes.toString('utf8');
    if (bytes.length > MAX_CONTEXT_BYTES || !Buffer.from(content).equals(bytes) || content.includes('\0')) {
        throw ruleError('规则文件无法按 UTF-8 Markdown 读取。');
    }
    return { entry, path: target, content };
}

function marks(id) {
    return {
        start: '<!-- agent-workbench:rule:' + id + ':begin -->',
        end: '<!-- agent-workbench:rule:' + id + ':end -->'
    };
}

function fencedRanges(content) {
    const ranges = [];
    let fence = null;
    let offset = 0;
    for (const line of content.split('\n')) {
        const match = /^ {0,3}([\x60]{3,}|~{3,})([^\r\n]*)/.exec(line);
        if (match) {
            const [, marker, remainder] = match;
            if (!fence) {
                fence = { start: offset, marker };
            } else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !remainder.trim()) {
                ranges.push({ start: fence.start, end: offset + line.length + 1 });
                fence = null;
            }
        }
        offset += line.length + 1;
    }
    if (fence) { ranges.push({ start: fence.start, end: Infinity }); }
    return ranges;
}

function standaloneRanges(content, value) {
    const matches = [];
    const fences = fencedRanges(content);
    let from = 0;
    for (let start = content.indexOf(value, from); start !== -1; start = content.indexOf(value, from)) {
        const end = start + value.length;
        const lineStart = start === 0 || content[start - 1] === '\n' || (start === 1 && content[0] === '\uFEFF');
        const lineEnd = end === content.length || content[end] === '\n' || content.startsWith('\r\n', end);
        const inFence = fences.some((fence) => start >= fence.start && start < fence.end);
        if (lineStart && lineEnd && !inFence) {
            matches.push({ start, end });
        }
        from = end;
    }
    return matches;
}

function managedRange(content, id) {
    const { start, end } = marks(id);
    const opens = standaloneRanges(content, start);
    const closes = standaloneRanges(content, end);
    if (!opens.length && !closes.length) { return null; }
    if (opens.length !== 1 || closes.length !== 1 || opens[0].start >= closes[0].start) {
        throw ruleError('规则的管理标记重复或不完整。');
    }
    return { start: opens[0].start, end: closes[0].end };
}

function splice(content, range, text) {
    return content.slice(0, range.start) + text + content.slice(range.end);
}

function localEol(content) {
    return content.includes('\r\n') ? '\r\n' : '\n';
}

function normalizeEol(content, eol) {
    return content.replace(/\r?\n/g, eol);
}

function makeBlock(id, text, eol) {
    const { start, end } = marks(id);
    return [start, normalizeEol(text.trim(), eol), end].join(eol);
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

function sourceHeading(text) {
    const lines = text?.trim().split(/\r?\n/);
    const first = HEADING.exec(lines?.[0] ?? '');
    return first && !lines.slice(1).some(line => HEADING.test(line)) ? first[2] : undefined;
}

function sections(content, titles) {
    if (!titles.length) { return []; }
    const headings = [];
    const fences = fencedRanges(content);
    const result = [];
    let offset = 0;
    let managed = false;
    for (const line of content.split('\n')) {
        const start = offset + (offset === 0 && line.startsWith('\uFEFF') ? 1 : 0);
        offset += line.length + 1;
        if (fences.some(fence => start >= fence.start && start < fence.end)) { continue; }
        const body = content.slice(start, offset - 1).replace(/\r$/, '');
        if (/^<!-- agent-workbench:rule:[a-z0-9-]+:begin -->$/.test(body)) {
            headings.push({ start, depth: 0 });
            managed = true;
        } else if (/^<!-- agent-workbench:rule:[a-z0-9-]+:end -->$/.test(body)) {
            managed = false;
        } else if (!managed) {
            const heading = HEADING.exec(body);
            if (heading) { headings.push({ start, depth: heading[1].length, title: heading[2] }); }
        }
    }
    for (const [index, heading] of headings.entries()) {
        if (!titles.includes(heading.title)) { continue; }
        const next = headings.slice(index + 1).find(item => item.depth <= heading.depth);
        const block = content.slice(heading.start, next?.start).replace(/\r?\n(?:[ \t]*\r?\n)*[ \t]*$/, '');
        const end = heading.start + block.length;
        result.push({ start: heading.start, end, depth: heading.depth, title: heading.title });
    }
    return result;
}

function ruleRanges(content, id, anchor, titles) {
    const current = content ?? '';
    const managed = managedRange(current, id);
    const existing = anchor ? standaloneRanges(current, normalizeEol(anchor, localEol(current)))
        .filter(range => !managed || range.end <= managed.start || range.start >= managed.end) : sections(current, titles);
    if (existing.length > 1 || (managed && existing.length)) { throw ruleError('待替换的规则区段不唯一。'); }
    return { managed, existing: existing[0] };
}

async function codexEntry(root) {
    const override = await readEntry(root, 'AGENTS.override.md');
    return override.content?.trim() ? override : readEntry(root, 'AGENTS.md');
}

async function claudeEntries(root) {
    const entries = await Promise.all(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].map(name => readEntry(root, name)));
    return entries.filter(({ content, path: target }, index) =>
        content !== null && entries.findIndex(item => item.path === target) === index);
}

async function placement(root, host, id, anchor, titles) {
    if (host === 'codex') {
        const codex = await codexEntry(root);
        const others = await Promise.allSettled(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].map(name => readEntry(root, name)));
        const shared = others.some(result => result.status === 'fulfilled' && result.value.content !== null && result.value.path === codex.path);
        return { ...codex, ...ruleRanges(codex.content, id, anchor, titles), sharedHosts: shared ? ['codex', 'claude'] : [] };
    }
    const [codex, claude, nativeRule] = await Promise.all([
        codexEntry(root).catch(() => null),
        claudeEntries(root),
        readEntry(root, '.claude/rules/agent-workbench-' + id + '.md')
    ]);
    const entries = [...claude, nativeRule].filter((entry, index, all) => all.findIndex(item => item.path === entry.path) === index);
    const candidates = entries.map(entry => ({ ...entry, ...ruleRanges(entry.content, id, anchor, titles) }));
    const matches = candidates.filter(entry => entry.managed || entry.existing);
    if (matches.length > 1 || (anchor && !matches.length)) {
        throw ruleError('无法唯一确定 Claude Code 中已有规则区段的位置。');
    }
    const target = matches[0] || candidates.find(entry => entry.path === codex?.path) || nativeRule;
    return { ...target, sharedHosts: target.path === codex?.path ? ['codex', 'claude'] : [] };
}

function revision(target) {
    return {
        path: target.path,
        entry: target.entry,
        digest: target.content === null ? null : createHash('sha256').update(target.content).digest('hex')
    };
}

function restoredContent(content, range, installation) {
    if (!installation.appended) { return splice(content, range, installation.original); }
    const remainder = content.slice(range.end);
    if (!(remainder === '' || remainder === installation.eol)) { return splice(content, range, ''); }
    const prefix = content.slice(0, range.start);
    const restored = installation.separator && prefix.endsWith(installation.separator)
        ? prefix.slice(0, -installation.separator.length) : prefix;
    return installation.created && restored === '' ? null : restored;
}

function planRemoval(root, target, id, previous) {
    if (target.path !== path.join(root, previous.relativePath)) {
        throw ruleError('规则入口已指向其他文件，无法恢复原区段。');
    }
    const { content } = target;
    const range = managedRange(content ?? '', id);
    if (!range) { return []; }
    if (content.slice(range.start, range.end) !== previous.block) {
        throw ruleError('规则区段已被手动修改，无法按安装记录恢复。');
    }
    return [{ path: target.path, before: content, after: restoredContent(content, range, previous), section: previous.heading }];
}

/**
 * 为原生项目上下文生成规则安装或解除计划。工作台在提交时复核并写入计划。
 */
async function planRule(input) {
    const { root, host, capabilityId, text, previous, remove = false, anchor } = input;
    if (!CAPABILITY_ID.test(capabilityId ?? '')) { throw ruleError('规则标识无效。'); }
    if (anchor !== undefined && (typeof anchor !== 'string' || !anchor.trim())) {
        throw ruleError('已有规则区段的锚点无效。');
    }
    if (!remove) {
        if (typeof text !== 'string' || !text.trim() || text.includes('<!-- agent-workbench:rule:')) {
            throw ruleError('随应用发布的规则内容无效。');
        }
        if (fencedRanges(text).some(({ end }) => end === Infinity)) {
            throw ruleError('随应用发布的规则包含未闭合的 Markdown 围栏。');
        }
    }
    if (!['codex', 'claude'].includes(host)) { throw ruleError('此宿主没有 Markdown 项目上下文接入方式。'); }
    const realRoot = await fs.realpath(root);
    if (remove) {
        if (!previous) { return { edits: [], evidence: [], installation: null, sharedHosts: [] }; }
        const target = await readEntry(realRoot, previous.relativePath);
        return {
            edits: planRemoval(realRoot, target, capabilityId, previous),
            evidence: [revision(target)],
            installation: null,
            sharedHosts: previous.hosts
        };
    }
    const specified = anchor ?? previous?.anchor ?? (previous?.heading ? undefined : previous?.original || undefined);
    const heading = sourceHeading(text);
    const titles = [heading, previous?.heading].filter(Boolean);
    const target = await placement(realRoot, host, capabilityId, specified, titles);
    const relativePath = path.relative(realRoot, target.path);
    const sameTarget = previous?.relativePath === relativePath ? previous : null;
    const edits = [];
    const evidence = [revision(target)];
    const sharedHosts = new Set(target.sharedHosts);
    if (previous && !sameTarget) {
        const oldTarget = await readEntry(realRoot, previous.relativePath);
        evidence.push(revision(oldTarget));
        const removals = planRemoval(realRoot, oldTarget, capabilityId, previous);
        if (removals.length) { previous.hosts.forEach((affectedHost) => sharedHosts.add(affectedHost)); }
        edits.push(...removals);
    }
    const before = target.content ?? '';
    const eol = localEol(before);
    const { managed, existing } = target;
    const depth = existing?.depth ?? sameTarget?.depth;
    const body = depth ? text.trim().replace(/^ {0,3}#{1,6}(?=[ \t])/u, '#'.repeat(depth)) : text;
    const block = makeBlock(capabilityId, body, eol);
    let after;
    let installation = { relativePath, block, eol, hosts: target.sharedHosts, anchor: specified, heading, depth };
    if (managed) {
        if (!sameTarget) { throw ruleError('当前规则区段缺少可核对的安装记录。'); }
        after = splice(before, managed, block);
        installation = { ...sameTarget, ...installation };
    } else if (existing) {
        after = splice(before, existing, block);
        installation = { ...installation, original: before.slice(existing.start, existing.end), appended: false };
    } else {
        if (specified) { throw ruleError('待替换的规则区段缺失。'); }
        if (fencedRanges(before).some(({ end }) => end === Infinity)) {
            throw ruleError('规则文件包含未闭合的 Markdown 围栏。');
        }
        const separator = !before || before.endsWith(eol + eol) ? '' : (before.endsWith(eol) ? eol : eol + eol);
        after = before + separator + block + eol;
        installation = { ...installation, appended: true, separator, created: target.content === null };
    }
    if (Buffer.byteLength(after) > MAX_CONTEXT_BYTES) { throw ruleError('规则写入会超过项目上下文文件的维护上限。'); }
    if (after !== target.content) { edits.push({ path: target.path, before: target.content, after, section: existing?.title ?? heading }); }
    return {
        edits,
        evidence,
        installation,
        sharedHosts: [...sharedHosts]
    };
}

/** 按宿主的当前入口重新核对已安装规则区段。 */
async function inspectRule(input) {
    const { root, host, capabilityId, installation } = input;
    if (!installation) { return { state: 'missing', reason: '当前没有规则安装记录。' }; }
    try {
        const realRoot = await fs.realpath(root);
        const anchor = installation.anchor ?? (installation.heading ? undefined : installation.original || undefined);
        const target = await placement(realRoot, host, capabilityId, anchor, [installation.heading].filter(Boolean));
        if (target.path !== path.join(realRoot, installation.relativePath)) {
            return { state: 'conflict', reason: '宿主当前加载的规则入口已变更。', path: target.entry };
        }
        const content = target.content ?? '';
        const range = managedRange(content, capabilityId);
        if (!range) { return { state: 'missing', reason: '当前工作树缺少已安装的规则区段。', path: target.entry }; }
        if (content.slice(range.start, range.end) !== installation.block) {
            return { state: 'conflict', reason: '当前工作树的规则区段与安装内容不匹配。', path: target.entry };
        }
        return { state: 'installed', path: target.entry };
    } catch (error) {
        return { state: error.code === 'WORKBENCH_RULE_CONFLICT' ? 'conflict' : 'unknown', reason: error.message };
    }
}

module.exports = { planRule, inspectRule };
