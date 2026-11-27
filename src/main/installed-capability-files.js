'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LIMIT = 16 * 1024 * 1024;

async function readTarget(file) {
    let handle;
    try {
        const parent = path.dirname(file);
        const resolved = await fs.realpath(parent);
        if (resolved !== parent) { throw new Error('接入目标的目录已重定向'); }
        handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || info.size > LIMIT) { throw new Error('接入目标必须是普通文件'); }
        const data = await handle.readFile();
        if (data.length !== info.size) { throw new Error('接入目标已变化'); }
        const content = data.toString('utf8');
        if (!Buffer.from(content).equals(data)) { throw new Error('接入目标不是 UTF-8 文件'); }
        return { content, mode: info.mode & 0o777 };
    } catch (error) {
        if (error.code === 'ENOENT') { return { content: null, mode: 0o600 }; }
        throw error;
    } finally {
        await handle?.close();
    }
}

async function ensureDirectory(directory) {
    try {
        if (await fs.realpath(directory) === directory && (await fs.lstat(directory)).isDirectory()) { return; }
        throw new Error('接入目录已重定向');
    } catch (error) {
        if (error.code !== 'ENOENT') { throw error; }
    }
    await ensureDirectory(path.dirname(directory));
    await fs.mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') { throw error; } });
    if (await fs.realpath(directory) !== directory || !(await fs.lstat(directory)).isDirectory()) { throw new Error('接入目录已变化'); }
}

async function replaceTarget(file, before, after, mode, check, beforeMode) {
    const matches = async () => {
        const current = await readTarget(file);
        return current.content === before && (before === null || beforeMode === undefined || current.mode === beforeMode);
    };
    if (!await matches()) { throw new Error('文件已变化，请重新预览：' + path.basename(file)); }
    if (before === after && (after === null || beforeMode === mode)) { return; }
    if (after === null) {
        await check();
        if (!await matches()) { throw new Error('文件已变化，请重新预览'); }
        await fs.unlink(file);
        return;
    }
    await ensureDirectory(path.dirname(file));
    const temporary = path.join(path.dirname(file), '.agent-workbench-' + randomUUID());
    try {
        const handle = await fs.open(temporary, 'wx', mode);
        try {
            await handle.writeFile(after);
            await handle.chmod(mode);
            await handle.sync();
        } finally { await handle.close(); }
        await check();
        if (!await matches()) { throw new Error('文件已变化，请重新预览'); }
        if (before === null) { await fs.link(temporary, file); }
        else { await fs.rename(temporary, file); }
    } finally { await fs.rm(temporary, { force: true }); }
}

async function wholeFile({ file, content, previous, remove }) {
    const before = await readTarget(file);
    if (previous && previous.file !== file) { throw new Error('接入文件路径已变化，请先解除旧接入'); }
    if (remove && before.content !== previous.content) { return { edits: [], registration: null }; }
    const after = remove ? previous.original : content;
    const original = !previous || before.content !== previous.content ? before.content : previous.original;
    return {
        edits: before.content === after ? [] : [{ path: file, before: before.content, after, mode: before.mode }],
        registration: remove ? null : { file, content, original }
    };
}

module.exports = { readTarget, replaceTarget, ensureDirectory, wholeFile };
