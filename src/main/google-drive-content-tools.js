'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_CONTENT_SCOPE = 'https://www.googleapis.com/auth/drive';
const native = 'application/vnd.google-apps.';
const fields = 'id,name,mimeType,modifiedTime,parents,trashed,webViewLink,size';
const maxBytes = 250 * 1024 * 1024;
const multipartLimit = 5 * 1024 * 1024;
const chunkSize = 8 * 1024 * 1024;
const idPattern = /^[a-zA-Z0-9_-]{1,256}$/;
const fileId = { type: 'string', minLength: 1, maxLength: 4096, description: 'Google Drive 文件 ID 或文件链接。' };
const folderId = { ...fileId, description: 'Google Drive 文件夹 ID 或目录链接。' };
const fileName = { type: 'string', minLength: 1, maxLength: 256 };
const worktreePath = { type: 'string', minLength: 1, maxLength: 4096, description: '当前项目工作树内的相对路径。' };

const exportTypes = {
    [native + 'document']: {
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown'
    },
    [native + 'spreadsheet']: {
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf', csv: 'text/csv'
    },
    [native + 'presentation']: {
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pdf: 'application/pdf'
    }
};

function schema(name, description, required, properties) {
    return { name, description, inputSchema: { type: 'object', additionalProperties: false, required, properties } };
}

const CREATE_FOLDER = 'google_drive_create_folder';
const UPDATE = 'google_drive_update_file';
const TRASH = 'google_drive_trash_file';
const RESTORE = 'google_drive_restore_file';
const UPLOAD_FILE = 'google_drive_upload_file';
const DOWNLOAD = 'google_drive_download_file';
const driveContentTools = [
    schema(CREATE_FOLDER, '在指定 Google Drive 文件夹内新建子文件夹。省略 folderId 时在「我的云端硬盘」根目录创建。',
        ['name'], { name: fileName, folderId }),
    schema(UPDATE, '修改 Google Drive 文件名称或移动到指定文件夹，至少提交 name 或 folderId。',
        ['fileId'], { fileId, name: fileName, folderId }),
    schema(TRASH, '把明确指定的 Google Drive 文件或文件夹移入回收站。', ['fileId'], { fileId }),
    schema(RESTORE, '从 Google Drive 回收站恢复明确指定的文件或文件夹。', ['fileId'], { fileId }),
    schema(UPLOAD_FILE, '将项目内最多 250 MiB 的本地文件上传到指定目录。提供 fileId 时替换该 Drive 文件的二进制内容。',
        ['localPath'], { localPath: worktreePath, fileId, folderId, name: fileName,
            mimeType: { type: 'string', maxLength: 127, description: '可选 MIME 类型，例如 image/png。' } }),
    schema(DOWNLOAD, '将最多 250 MiB 的 Drive 文件下载到项目内的新文件。Google Docs、Sheets 和 Slides 需要明确指定导出格式。',
        ['fileId', 'localPath'], { fileId, localPath: worktreePath,
            format: { type: 'string', enum: ['docx', 'pdf', 'txt', 'md', 'xlsx', 'csv', 'pptx'] } })
];

function driveReference(input, kind = 'file') {
    if (typeof input !== 'string' || input.length > 4096) { throw new Error('Google Drive 文件 ID 或链接无效。'); }
    const normalized = input.trim();
    if (idPattern.test(normalized)) { return normalized; }
    let url;
    try { url = new URL(normalized); }
    catch { throw new Error('Google Drive 文件 ID 或链接无效。'); }
    if (!['https://drive.google.com', 'https://docs.google.com'].includes(url.origin) || url.username || url.password) {
        throw new Error('请提供 Google Drive 或 Google Docs 的 HTTPS 链接。');
    }
    const folder = url.origin === 'https://drive.google.com' && /^\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname);
    const file = url.origin === 'https://drive.google.com' && /^\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname);
    const editor = url.origin === 'https://docs.google.com' && /^\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname);
    const open = url.origin === 'https://drive.google.com' && url.pathname === '/open' && url.searchParams.get('id');
    const result = kind === 'folder' ? folder?.[1] : kind === 'document' ? (editor?.[1] === 'document' && editor[2]) :
        (file?.[1] || folder?.[1] || editor?.[2] || open);
    if (typeof result !== 'string' || !idPattern.test(result)) { throw new Error('Google Drive 文件 ID 或链接无效。'); }
    return result;
}

function checkedName(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) {
        throw new Error('请填写有效的 Google Drive 文件名称。');
    }
    return value;
}

function targetId(value) {
    const id = driveReference(value);
    if (id === 'root') { throw new Error('请选择具体的 Google Drive 文件或文件夹。'); }
    return id;
}

function filesUrl(id, params, base = FILES) {
    const url = new URL(id ? base + '/' + id : base);
    url.searchParams.set('fields', fields);
    url.searchParams.set('supportsAllDrives', 'true');
    for (const [key, value] of Object.entries(params || {})) { url.searchParams.set(key, value); }
    return url.href;
}

function fileMetadata(value, expectedId) {
    if (!value || typeof value.id !== 'string' || !idPattern.test(value.id) || (expectedId && value.id !== expectedId) ||
        typeof value.name !== 'string' || typeof value.mimeType !== 'string') {
        throw new Error('Google Drive 返回的文件信息无法核对。');
    }
    const result = { id: value.id, name: value.name, mimeType: value.mimeType };
    for (const key of ['modifiedTime', 'webViewLink', 'size']) {
        if (typeof value[key] === 'string') { result[key] = value[key]; }
    }
    if (Array.isArray(value.parents) && value.parents.every(id => typeof id === 'string' && idPattern.test(id))) {
        result.parents = value.parents;
    }
    if (typeof value.trashed === 'boolean') { result.trashed = value.trashed; }
    return result;
}

function uncertain(error) {
    return ['PROVIDER_NETWORK_ERROR', 'PROVIDER_RESPONSE_INVALID', 'PROVIDER_SERVER_ERROR'].includes(error?.code);
}

async function changeFile(drive, url, id, options) {
    try {
        const result = await drive.json(url, options);
        return fileMetadata(result, id);
    } catch (error) {
        if (!uncertain(error)) { throw error; }
        throw new Error('未能确认 Google Drive 写入结果。请核对目标文件当前状态后再决定是否重试。');
    }
}

async function updateFile(drive, id, args) {
    const name = args.name === undefined ? undefined : checkedName(args.name);
    const parent = args.folderId === undefined ? undefined : driveReference(args.folderId, 'folder');
    if (name === undefined && parent === undefined) { throw new Error('请提供新名称或目标文件夹。'); }
    const params = {};
    if (parent) {
        const previous = await drive.file(id);
        const parentId = parent === 'root' ? (await drive.file(parent)).id : parent;
        if (previous.id === parentId) { throw new Error('无法将文件夹移动到自身。'); }
        if (!previous.parents?.includes(parentId)) {
            params.addParents = parentId;
            if (previous.parents?.length) { params.removeParents = previous.parents.join(','); }
        } else if (name === undefined) { return previous; }
    }
    return changeFile(drive, filesUrl(id, params), id, { method: 'PATCH', json: name === undefined ? {} : { name } });
}

function workspacePath(input, root) {
    if (typeof root !== 'string' || !path.isAbsolute(root) || typeof input !== 'string' || !input.trim() || input.length > 4096 ||
        path.isAbsolute(input) || path.win32.isAbsolute(input) || /[\\\x00-\x1f\x7f]/.test(input) ||
        input.split('/').some(part => part === '..' || part.toLowerCase() === '.git')) {
        throw new Error('请指定当前项目工作树内的相对文件路径。');
    }
    const result = path.resolve(root, input);
    if (result === root) { throw new Error('请指定文件路径。'); }
    return result;
}

function sameFile(left, right) {
    return left?.dev === right.dev && left?.ino === right.ino;
}

async function verifyDirectory(directory, previous) {
    const real = await fs.realpath(directory);
    const current = await fs.lstat(directory);
    if (directory !== real || !current.isDirectory()) {
        throw new Error('文件的上级目录必须位于当前工作树中，且不得经过符号链接。');
    }
    if (previous && !sameFile(current, previous)) { throw new Error('本地目录在传输期间发生变化，请重试。'); }
    return current;
}

function mimeType(value) {
    if (typeof value !== 'string' || value.length > 127 || !/^[a-z0-9][a-z0-9+._-]*\/[a-z0-9][a-z0-9+._-]*$/i.test(value) ||
        value.toLowerCase().startsWith(native)) {
        throw new Error('请提供有效的普通文件 MIME 类型。Google 原生文档通过文档工具维护。');
    }
    return value;
}

async function readChunk(handle, offset, length) {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
        if (!bytesRead) { throw new Error('本地文件在上传期间发生变化，请重新选择文件。'); }
        filled += bytesRead;
    }
    return buffer;
}

async function sameSource(handle, original) {
    const current = await handle.stat();
    if (current.size !== original.size || current.mtimeMs !== original.mtimeMs || current.ctimeMs !== original.ctimeMs) {
        throw new Error('本地文件在上传期间发生变化，请重新选择文件。');
    }
}

function sessionLocation(response) {
    let location;
    try { location = new URL(response.headers.get('location')); }
    catch { throw new Error('Google Drive 未返回有效的上传会话。'); }
    if (location.origin !== 'https://www.googleapis.com' || location.username || location.password || location.hash ||
        !/^\/upload\/drive\/v3\/files(?:\/[a-zA-Z0-9_-]+)?$/.test(location.pathname) || !location.searchParams.get('upload_id')) {
        throw new Error('Google Drive 返回的上传会话地址无法核对。');
    }
    return location.href;
}

async function resumableUpload(drive, id, metadata, type, handle, original) {
    const size = original.size;
    const start = await drive.binary(filesUrl(id, { uploadType: 'resumable' }, UPLOAD), {
        method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8',
            'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(size) }, body: JSON.stringify(metadata)
    });
    const location = sessionLocation(start);
    await start.body?.cancel();
    let offset = 0;
    while (offset < size) {
        const end = Math.min(offset + chunkSize, size);
        const body = await readChunk(handle, offset, end - offset);
        await sameSource(handle, original);
        const response = await drive.binary(location, { method: 'PUT', body, acceptedStatuses: [308], headers: {
            'Content-Type': type, 'Content-Length': String(body.length), 'Content-Range': `bytes ${offset}-${end - 1}/${size}`
        } });
        if (response.status !== 308) {
            if (end !== size) { throw new Error('Google Drive 提前结束上传，请核对目标文件。'); }
            try { return fileMetadata(await response.json(), id); }
            catch { throw new Error('上传结束后无法核对目标文件，请在 Google Drive 查看。'); }
        }
        const range = /^bytes=0-(\d+)$/.exec(response.headers.get('range') || '');
        const next = range ? Number(range[1]) + 1 : 0;
        await response.body?.cancel();
        if (next <= offset || next > end || next === size) { throw new Error('Google Drive 无法核对上传进度，请查看目标目录后重试。'); }
        offset = next;
    }
}

async function uploadFile(drive, args, root) {
    const source = workspacePath(args.localPath, root);
    const folder = args.folderId === undefined ? undefined : driveReference(args.folderId, 'folder');
    const id = args.fileId === undefined ? undefined : targetId(args.fileId);
    if (id && folder) { throw new Error('替换文件内容和移动文件夹请分别完成。'); }
    const parent = path.dirname(source);
    const originalParent = await verifyDirectory(parent);
    const handle = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const original = await handle.stat();
        if (!original.isFile() || original.nlink !== 1 || original.size > maxBytes) {
            throw new Error('请上传不超过 250 MiB 的工作树内普通文件。');
        }
        await verifyDirectory(parent, originalParent);
        if (await fs.realpath(source) !== source || !sameFile(await fs.lstat(source), original)) {
            throw new Error('本地文件在打开期间发生变化，请重新选择文件。');
        }
        const current = id ? await drive.file(id) : null;
        if (current?.mimeType.startsWith(native)) { throw new Error('Google 原生文档请使用对应的文档编辑工具。'); }
        const type = mimeType(args.mimeType ?? current?.mimeType ?? 'application/octet-stream');
        const metadata = {};
        if (args.name !== undefined || !id) { metadata.name = checkedName(args.name ?? path.basename(source)); }
        if (folder) { metadata.parents = [folder]; }
        try {
            if (original.size > multipartLimit) { return await resumableUpload(drive, id, metadata, type, handle, original); }
            const contents = await readChunk(handle, 0, original.size);
            await sameSource(handle, original);
            const boundary = randomUUID();
            const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
                `--${boundary}\r\nContent-Type: ${type}\r\n\r\n`;
            const body = Buffer.concat([Buffer.from(head), contents, Buffer.from(`\r\n--${boundary}--\r\n`)]);
            return await changeFile(drive, filesUrl(id, { uploadType: 'multipart' }, UPLOAD), id, {
                method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body
            });
        } catch (error) {
            if (!uncertain(error)) { throw error; }
            throw new Error('未能确认 Google Drive 上传结果。请核对目标文件当前状态后再决定是否重试。');
        }
    } finally { await handle.close(); }
}

function downloadUrl(file, format) {
    if (!file.mimeType.startsWith(native)) {
        if (format !== undefined) { throw new Error('普通 Drive 文件请直接下载，导出格式仅适用于 Google 原生文档。'); }
        return FILES + '/' + file.id + '?alt=media&supportsAllDrives=true';
    }
    const formats = exportTypes[file.mimeType];
    if (!formats) { throw new Error('该 Google Drive 文件类型暂不支持直接下载。'); }
    if (!Object.hasOwn(formats, format)) {
        throw new Error('请选择导出格式 ' + Object.keys(formats).join('、') + '。');
    }
    const url = new URL(FILES + '/' + file.id + '/export');
    url.searchParams.set('mimeType', formats[format]);
    return url.href;
}

async function statIfPresent(file) {
    try { return await fs.lstat(file); }
    catch (error) { if (error.code !== 'ENOENT') { throw error; } }
}

async function removeDownloadStage(staging, stagingIdentity, temporary, temporaryIdentity) {
    if (!sameFile(await statIfPresent(staging), stagingIdentity)) { return; }
    if (temporaryIdentity && sameFile(await statIfPresent(temporary), temporaryIdentity)) { await fs.unlink(temporary); }
    await fs.rmdir(staging).catch(error => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) { throw error; }
    });
}

async function downloadFile(drive, id, args, root, signal) {
    const destination = workspacePath(args.localPath, root);
    const parent = path.dirname(destination);
    const originalParent = await verifyDirectory(parent);
    const originalRoot = parent === root ? originalParent : await verifyDirectory(root);
    if (await statIfPresent(destination)) { throw new Error('下载目标已存在。请指定一个新文件名。'); }
    const file = await drive.file(id);
    const url = downloadUrl(file, args.format);
    if (Number(file.size) > maxBytes) { throw new Error('Google Drive 文件超过单次下载上限 250 MiB。'); }
    await verifyDirectory(root, originalRoot);
    await verifyDirectory(parent, originalParent);
    const staging = await fs.mkdtemp(path.join(root, '.workbench-drive-'));
    const stagingIdentity = await verifyDirectory(staging);
    const temporary = path.join(staging, 'download.part');
    let handle;
    let temporaryIdentity;
    let bytes = 0;
    try {
        handle = await fs.open(temporary, 'wx', 0o600);
        temporaryIdentity = await handle.stat();
        const response = await drive.binary(url);
        if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
            await response.body?.cancel();
            throw new Error('Google Drive 未返回可下载内容或文件超过 250 MiB。');
        }
        await pipeline(response.body, async function* (chunks) {
            for await (const chunk of chunks) {
                bytes += chunk.length;
                if (bytes > maxBytes) { throw new Error('Google Drive 文件超过单次下载上限 250 MiB。'); }
                yield chunk;
            }
        }, handle.createWriteStream(), { signal });
        if (!args.format && file.size !== undefined && Number(file.size) !== bytes) {
            throw new Error('下载文件的大小与 Google Drive 元数据不一致。请重试。');
        }
        await verifyDirectory(staging, stagingIdentity);
        if (!sameFile(await statIfPresent(temporary), temporaryIdentity)) { throw new Error('下载临时文件发生变化，请重试。'); }
        await verifyDirectory(parent, originalParent);
        signal?.throwIfAborted();
        await fs.link(temporary, destination).catch(error => {
            if (error.code === 'EEXIST') { throw new Error('下载目标已存在。请指定一个新文件名。'); }
            throw error;
        });
        return { id: file.id, name: file.name, localPath: path.relative(root, destination), bytes };
    } finally {
        try { await handle?.close(); }
        finally { await removeDownloadStage(staging, stagingIdentity, temporary, temporaryIdentity); }
    }
}

/** 保留项目授权边界。所有 Drive 请求由已安装的连接发起。 */
async function callGoogleDriveContentTool(connections, name, args, signal, { root } = {}) {
    const tool = driveContentTools.find(entry => entry.name === name);
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key)) ||
        tool.inputSchema.required.some(key => !Object.hasOwn(args, key))) { throw new Error('Google Drive 操作或参数无效。'); }
    return connections.withAccessToken('google-drive', async record => {
        if (!record.grantedScopes?.includes(DRIVE_CONTENT_SCOPE)) { throw new Error('请在工作台补充授权 Google Drive 文件管理。'); }
        const authorization = { Authorization: 'Bearer ' + record.accessToken };
        signal?.throwIfAborted();
        const drive = {
            json(url, { json, headers, body, ...options } = {}) {
                return connections.request(url, { ...options, signal,
                    headers: { ...authorization, ...headers, ...(json ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
                    body: json ? JSON.stringify(json) : body });
            },
            binary(url, { headers, ...options } = {}) {
                return connections.requestBinary(url, { ...options, signal, headers: { ...authorization, ...headers } });
            },
            async file(id) { return fileMetadata(await this.json(filesUrl(id)), id === 'root' ? undefined : id); }
        };
        if (name === UPLOAD_FILE) { return uploadFile(drive, args, root); }
        if (name === CREATE_FOLDER) {
            const folder = args.folderId === undefined ? undefined : driveReference(args.folderId, 'folder');
            const json = { name: checkedName(args.name), mimeType: native + 'folder', ...(folder ? { parents: [folder] } : {}) };
            return changeFile(drive, filesUrl(), undefined, { method: 'POST', json });
        }
        const id = targetId(args.fileId);
        if (name === DOWNLOAD) { return downloadFile(drive, id, args, root, signal); }
        if (name === UPDATE) { return updateFile(drive, id, args); }
        return changeFile(drive, filesUrl(id), id, { method: 'PATCH', json: { trashed: name === TRASH } });
    });
}

module.exports = { DRIVE_CONTENT_SCOPE, driveContentTools, callGoogleDriveContentTool, driveReference };
