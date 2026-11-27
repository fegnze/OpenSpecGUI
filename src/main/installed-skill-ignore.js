'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { readTarget } = require('./installed-capability-files');

const exec = promisify(execFile);

function projectGit(root, args) {
    return exec('/usr/bin/git', args, { cwd: root, timeout: 4000, maxBuffer: 1024 * 1024,
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } });
}

async function gitMarker(root) {
    return fs.lstat(path.join(root, '.git')).catch(error => {
        if (error.code !== 'ENOENT') { throw error; }
        return null;
    });
}

function escapePattern(file) {
    return '/' + file.replace(/[\\*?\[\] ]/g, '\\$&');
}

async function visibilityWarning(root, files) {
    const [tracked, ignored] = await Promise.all([
        projectGit(root, ['--literal-pathspecs', 'ls-files', '-z', '--', ...files]),
        projectGit(root, ['check-ignore', '--verbose', '--no-index', '--', ...files]).catch(error => {
            if (error.code !== 1) { throw error; }
            return { stdout: '' };
        })
    ]);
    const warnings = [];
    if (tracked.stdout) {
        warnings.push('Git 已跟踪的 Skill 文件仍会显示变更：' + [...new Set(tracked.stdout.split('\0').filter(Boolean))].join('、'));
    }
    const included = ignored.stdout.split('\n').filter(line => /(?:^|\/)\.gitignore:\d+:!/.test(line.split('\t')[0]))
        .map(line => line.split('\t')[1]).filter(Boolean);
    if (included.length) {
        warnings.push('项目 .gitignore 的反向规则优先，这些文件可能仍出现在 Git 变更中：' + included.join('、'));
    }
    return warnings.join('\n');
}

async function planSkillIgnore({ root, host, id, files, previous }) {
    if ((!files.length && !previous) || !await gitMarker(root)) { return { edits: [] }; }
    const { stdout } = await projectGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
    const file = stdout.replace(/\r?\n$/, '');
    if (!path.isAbsolute(file) || (previous && previous.file !== file)) {
        throw new Error('Git 忽略文件的位置已变化，请核对项目工作树');
    }
    const before = await readTarget(file);
    const text = before.content ?? '';
    const oldBlock = previous?.block;
    const blockAt = oldBlock ? text.indexOf(oldBlock) : -1;
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    let retained = text;
    if (blockAt >= 0) {
        const following = text.slice(blockAt + oldBlock.length);
        const separator = following && oldBlock.startsWith(newline) ? newline : '';
        retained = text.slice(0, blockAt) + separator + following;
    }
    if (!files.length) {
        return { edits: retained === text ? [] : [{ path: file, before: before.content, after: retained }] };
    }

    const relative = [...new Set(files.map(target => path.relative(root, target)))].sort();
    if (relative.some(target => !target || target === '..' || target.startsWith('../') || /[\r\n\t]/.test(target))) {
        throw new Error('Skill 文件路径无法写入 Git 忽略规则');
    }
    const worktree = createHash('sha256').update(root).digest('hex').slice(0, 16);
    const marker = 'Agent Workbench ' + worktree + ' ' + host + ' ' + id;
    const lines = ['# BEGIN ' + marker, ...relative.map(escapePattern), '# END ' + marker, ''].join(newline);
    const existing = blockAt >= 0 && oldBlock.endsWith(lines);
    const separator = retained && !retained.endsWith('\n') ? newline : '';
    const block = existing ? oldBlock : separator + lines;
    const after = existing ? text : retained + block;
    const reason = await visibilityWarning(root, relative);
    return { record: { file, block }, reason, edits: after === text ? [] : [
        { path: file, before: before.content, after, section: 'Skill 本地忽略规则' }
    ] };
}

async function skillIgnoreMissing(root, record) {
    if (!record) { return Boolean(await gitMarker(root)); }
    try { return !(await readTarget(record.file)).content?.includes(record.block); }
    catch { return true; }
}

module.exports = { planSkillIgnore, projectGit, gitMarker, skillIgnoreMissing };
