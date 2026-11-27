'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DRIVE_CONTENT_SCOPE, driveContentTools, callGoogleDriveContentTool, driveReference } = require('../src/main/google-drive-content-tools');

const ordinaryFile = { id: 'Asset_1', mimeType: 'image/png', name: 'Image.png', parents: ['Folder_1'] };

function service(onJson, onBinary, scopes = [DRIVE_CONTENT_SCOPE]) {
    async function request(handler, url, options) {
        assert.equal(new URL(url).origin, 'https://www.googleapis.com');
        assert.equal(options.headers.Authorization, 'Bearer fake-access');
        return handler(new URL(url), options);
    }
    return {
        withAccessToken(provider, operation) {
            assert.equal(provider, 'google-drive');
            return operation({ accessToken: 'fake-access', grantedScopes: scopes });
        },
        request: request.bind(null, onJson),
        requestBinary: request.bind(null, onBinary)
    };
}

function call(client, operation, input, root, signal) {
    return callGoogleDriveContentTool(client, 'google_drive_' + operation, input, signal, { root });
}

async function worktree(t) {
    const outer = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'drive-content-')));
    const root = path.join(outer, 'worktree');
    await fs.mkdir(root);
    t.after(() => fs.rm(outer, { recursive: true, force: true }));
    return { outer, root };
}

test('文件与目录 URL 分别提取相应类型的 Google Drive ID', function () {
    assert.equal(driveReference('https://drive.google.com/drive/u/0/folders/Folder_1?usp=sharing', 'folder'), 'Folder_1');
    assert.equal(driveReference('https://docs.google.com/document/d/Doc_1/edit?usp=sharing', 'document'), 'Doc_1');
    assert.equal(driveReference('https://docs.google.com/spreadsheets/d/Sheet_1/edit'), 'Sheet_1');
    assert.equal(driveReference('https://drive.google.com/file/d/Asset_1/view'), 'Asset_1');
    assert.throws(() => driveReference('https://docs.google.com/spreadsheets/d/Sheet_1/edit', 'document'), /链接无效/);
    assert.throws(() => driveReference('https://evil.example/file/d/Asset_1/view'), /HTTPS 链接/);
    assert.throws(() => driveReference('https://me@drive.google.com/file/d/Asset_1/view'), /HTTPS 链接/);
});

test('新建和移动使用共享云端硬盘接口，删除用回收站并支持恢复', async function () {
    const calls = [];
    const client = service(async function (url, options) {
        assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
        const body = options.body && JSON.parse(options.body);
        calls.push([url.pathname, options.method, body]);
        if (options.method === 'POST') { return { id: 'NewFolder', name: body.name, mimeType: body.mimeType, parents: body.parents }; }
        if (options.method === undefined) { return ordinaryFile; }
        if (body.name) {
            assert.equal(url.searchParams.get('addParents'), 'Folder_2');
            assert.equal(url.searchParams.get('removeParents'), 'Folder_1');
        }
        return { ...ordinaryFile, ...body };
    });
    const folder = await call(client, 'create_folder', { name: '共享素材', folderId: 'https://drive.google.com/drive/folders/Folder_2' });
    assert.deepEqual(folder.parents, ['Folder_2']);
    assert.equal((await call(client, 'update_file', { fileId: 'Asset_1', name: '最新.png', folderId: 'Folder_2' })).name, '最新.png');
    assert.equal((await call(client, 'trash_file', { fileId: 'Asset_1' })).trashed, true);
    assert.equal((await call(client, 'restore_file', { fileId: 'Asset_1' })).trashed, false);
    assert.deepEqual(calls, [
        ['/drive/v3/files', 'POST', { name: '共享素材', mimeType: 'application/vnd.google-apps.folder', parents: ['Folder_2'] }],
        ['/drive/v3/files/Asset_1', undefined, undefined],
        ['/drive/v3/files/Asset_1', 'PATCH', { name: '最新.png' }],
        ['/drive/v3/files/Asset_1', 'PATCH', { trashed: true }],
        ['/drive/v3/files/Asset_1', 'PATCH', { trashed: false }]
    ]);
    assert.ok(driveContentTools.every(tool => !tool.name.includes('delete')));
});

test('缺少内容授权或访问目标不合法时，不发起 Drive 写操作', async function () {
    const metadataOnly = service(assert.fail, assert.fail, ['https://www.googleapis.com/auth/drive.metadata.readonly']);
    await assert.rejects(call(metadataOnly, 'trash_file', { fileId: 'Asset_1' }), /补充授权/);
    await assert.rejects(call(service(assert.fail), 'trash_file', { fileId: 'root' }), /请选择具体/);
    await assert.rejects(call(service(assert.fail), 'update_file', { fileId: 'Asset_1' }), /提供新名称/);
    let writes = 0;
    const client = service(function () {
        writes += 1;
        throw Object.assign(new Error('断网'), { code: 'PROVIDER_NETWORK_ERROR' });
    });
    await assert.rejects(call(client, 'create_folder', { name: '待核对' }), /核对目标文件/);
    assert.equal(writes, 1);
});

test('multipart 上传校验本地目录、完整二进制和覆盖已有网盘文件的目标', async function (t) {
    const { root, outer } = await worktree(t);
    const bytes = Buffer.from([0, 255, 127, 1, 100, 4]);
    await fs.writeFile(path.join(root, 'source.bin'), bytes);
    await fs.writeFile(path.join(outer, 'other.bin'), bytes);
    await fs.symlink(path.join(outer, 'other.bin'), path.join(root, 'outside.bin'));
    await fs.symlink(outer, path.join(root, 'outside-dir'));
    const calls = [];
    const client = service(async function (url, options) {
        if (options.method === undefined) { return ordinaryFile; }
        assert.equal(url.searchParams.get('uploadType'), 'multipart');
        assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
        const type = options.headers['Content-Type'];
        assert.match(type, /^multipart\/related; boundary=/);
        const boundary = type.split('=')[1];
        const string = options.body.toString('latin1');
        assert.equal(string.split('\r\n--' + boundary + '--\r\n').length, 2);
        assert.ok(options.body.includes(bytes));
        const metadata = JSON.parse(options.body.toString('utf8').split('\r\n')[3]);
        calls.push([url.pathname, options.method, metadata]);
        return { ...ordinaryFile, name: metadata.name || ordinaryFile.name };
    });
    await call(client, 'upload_file', { localPath: 'source.bin', folderId: 'Folder_1' }, root);
    await call(client, 'upload_file', { localPath: 'source.bin', fileId: 'Asset_1', name: '替换.png' }, root);
    assert.deepEqual(calls, [
        ['/upload/drive/v3/files', 'POST', { name: 'source.bin', parents: ['Folder_1'] }],
        ['/upload/drive/v3/files/Asset_1', 'PATCH', { name: '替换.png' }]
    ]);
    for (const localPath of [path.join(outer, 'other.bin'), '../other.bin', 'outside.bin', 'outside-dir/other.bin', '.git/config']) {
        await assert.rejects(call(service(assert.fail), 'upload_file', { localPath }, root));
    }
});

test('较大文件使用可继续的分段上传并拒绝非 Google 上传会话', async function (t) {
    const { root } = await worktree(t);
    const start = 8 * 1024 * 1024;
    const total = start + 123;
    await fs.writeFile(path.join(root, 'large.bin'), Buffer.alloc(total, 222));
    const ranges = [];
    const client = service(assert.fail, async function (url, options) {
        if (options.method === 'POST') {
            assert.equal(url.searchParams.get('uploadType'), 'resumable');
            assert.equal(options.headers['X-Upload-Content-Length'], String(total));
            return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test-session' } });
        }
        assert.equal(url.searchParams.get('upload_id'), 'test-session');
        ranges.push(options.headers['Content-Range']);
        assert.deepEqual(options.acceptedStatuses, [308]);
        assert.equal(options.body[0], 222);
        assert.equal(options.body.length, ranges.length === 1 ? start : total - start);
        if (ranges.length === 1) { return new Response(null, { status: 308, headers: { Range: `bytes=0-${start - 1}` } }); }
        return Response.json(ordinaryFile);
    });
    assert.equal((await call(client, 'upload_file', { localPath: 'large.bin' }, root)).id, 'Asset_1');
    assert.deepEqual(ranges, [`bytes 0-${start - 1}/${total}`, `bytes ${start}-${total - 1}/${total}`]);
    await assert.rejects(call(service(assert.fail, (url, options) => {
        assert.equal(options.method, 'POST');
        return new Response(null, { headers: { Location: 'https://external.example/upload/drive/v3/files?upload_id=untrusted' } });
    }), 'upload_file', { localPath: 'large.bin' }, root), /上传会话地址无法核对/);
});

test('下载和原生文档导出写入新文件，失败时清掉不完整文件', async function (t) {
    const { root, outer } = await worktree(t);
    await fs.mkdir(path.join(root, 'result'));
    const bytes = Buffer.from([255, 0, 1]);
    const transfers = [];
    const client = service(async function (url) {
        if (url.pathname.endsWith('/Doc_1')) { return { ...ordinaryFile, id: 'Doc_1', mimeType: 'application/vnd.google-apps.document' }; }
        return { ...ordinaryFile, size: String(bytes.length) };
    }, async function (url) {
        transfers.push(url.href);
        return new Response(bytes);
    });
    await call(client, 'download_file', { fileId: 'Asset_1', localPath: 'result/image.png' }, root);
    assert.deepEqual(await fs.readFile(path.join(root, 'result/image.png')), bytes);
    await assert.rejects(call(client, 'download_file', { fileId: 'Asset_1', localPath: 'result/image.png' }, root), /下载目标已存在/);
    assert.deepEqual(await fs.readFile(path.join(root, 'result/image.png')), bytes);
    await assert.rejects(call(client, 'download_file', { fileId: 'Doc_1', localPath: 'doc.txt' }, root), /选择导出格式/);
    await call(client, 'download_file', { fileId: 'Doc_1', localPath: 'doc.txt', format: 'txt' }, root);
    assert.deepEqual(await fs.readFile(path.join(root, 'doc.txt')), bytes);
    assert.deepEqual(transfers, [
        'https://www.googleapis.com/drive/v3/files/Asset_1?alt=media&supportsAllDrives=true',
        'https://www.googleapis.com/drive/v3/files/Doc_1/export?mimeType=text%2Fplain'
    ]);

    await fs.symlink(outer, path.join(root, 'outside-dir'));
    await assert.rejects(call(client, 'download_file', { fileId: 'Asset_1', localPath: 'outside-dir/out.png' }, root), /符号链接/);
    const broken = service(() => ordinaryFile, () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(bytes); controller.error(new Error('下载流中断')); }
    })));
    await assert.rejects(call(broken, 'download_file', { fileId: 'Asset_1', localPath: 'partial.png' }, root), /下载流中断/);
    await assert.rejects(fs.access(path.join(root, 'partial.png')), { code: 'ENOENT' });
    assert.deepEqual((await fs.readdir(root)).sort(), ['doc.txt', 'outside-dir', 'result']);
});

test('下载期间同一路径上的目录被替换时，拒绝写入新目录并清理临时文件', async function (t) {
    const { root } = await worktree(t);
    const parent = path.join(root, 'result');
    const original = path.join(root, 'renamed-result');
    await fs.mkdir(parent);
    const client = service(() => ordinaryFile, async function () {
        await fs.rename(parent, original);
        await fs.mkdir(parent);
        return new Response(Buffer.from([1, 2, 3]));
    });
    await assert.rejects(call(client, 'download_file', { fileId: 'Asset_1', localPath: 'result/file.png' }, root), /目录在传输期间发生变化/);
    assert.deepEqual(await fs.readdir(parent), []);
    assert.deepEqual(await fs.readdir(original), []);
    assert.deepEqual((await fs.readdir(root)).sort(), ['renamed-result', 'result']);
});
