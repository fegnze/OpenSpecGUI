'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { googleDocsTools, callGoogleDocsTool } = require('../src/main/google-docs-tools');

const READ = 'google_docs_read_document';
const CREATE = 'google_docs_create_document';
const APPEND = 'google_docs_append_text';
const REPLACE = 'google_docs_replace_text';
const ID = 'Doc123';
const MIME = 'application/vnd.google-apps.document';

function paragraph(content) {
    return { paragraph: { elements: [{ textRun: { content } }] } };
}

function tab(tabId, title, content, childTabs = []) {
    return { tabProperties: { tabId, title }, documentTab: { body: { content } }, childTabs };
}

function document(revisionId = 'current-revision') {
    return {
        documentId: ID, title: '项目说明', revisionId,
        tabs: [tab('t.main', '首页', [paragraph('首页正文\n')], [tab('t.details', '细节', [
            paragraph('A🚀B\n'),
            { table: { tableRows: [{ tableCells: [{ content: [paragraph('单元格\n')] }] }] } }
        ])])]
    };
}

function fixture(respond) {
    let attempts = 0;
    const requests = [];
    const connections = {
        async withAccessToken(provider, operation) {
            assert.equal(provider, 'google-drive');
            attempts += 1;
            return operation({ accessToken: 'fixture' });
        },
        async request(url, options) {
            assert.equal(options.headers.Authorization, 'Bearer fixture');
            const request = { url: new URL(url), method: options.method || 'GET', body: options.body && JSON.parse(options.body) };
            requests.push(request);
            return respond(request);
        },
        async requestBinary(url, options) {
            assert.equal(options.headers.Authorization, 'Bearer fixture');
            const request = { url: new URL(url), method: 'GET' };
            requests.push(request);
            return respond(request);
        }
    };
    return { call: (name, args) => callGoogleDocsTool(connections, name, args), requests, attempts: () => attempts };
}

test('Google Docs API 未启用时仅对未指定标签页的读取使用 Drive 导出', async () => {
    const disabled = Object.assign(new Error('Google Docs API 尚未启用'), { code: 'GOOGLE_DOCS_API_DISABLED' });
    const f = fixture(({ url }) => {
        if (url.hostname === 'docs.googleapis.com') { throw disabled; }
        assert.equal(url.hostname, 'www.googleapis.com');
        if (url.pathname.endsWith('/export')) {
            assert.equal(url.searchParams.get('mimeType'), 'text/plain');
            return new Response('A🚀B\n');
        }
        assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
        return { id: ID, mimeType: MIME, name: '项目说明' };
    });
    const first = await f.call(READ, { document: ID, limit: 2 });
    assert.equal(first.title, '项目说明');
    assert.equal(first.source, 'google-drive-export');
    assert.equal(first.text, 'A🚀');
    assert.equal(first.nextOffset, 3);
    assert.equal(first.revisionId, null);
    assert.deepEqual(first.tabs, []);
    await assert.rejects(f.call(READ, { document: ID, tabId: 't.main' }), disabled);
    await assert.rejects(f.call(APPEND, { document: ID, text: '追加' }), disabled);
    assert.equal(f.requests.filter(({ url }) => url.pathname.endsWith('/export')).length, 1);
});

test('Google Docs 按链接选择嵌套标签页并分页读取正文和表格', async () => {
    const f = fixture(() => document());
    assert.deepEqual(googleDocsTools.map(tool => tool.name), [READ, CREATE, APPEND, REPLACE]);
    const link = 'https://docs.google.com/document/d/' + ID + '/edit?tab=t.details';
    const first = await f.call(READ, { document: link, limit: 2 });
    assert.equal(first.text, 'A🚀');
    assert.equal(first.nextOffset, 3);
    assert.equal(first.revisionId, 'current-revision');
    assert.deepEqual(first.tabs, [
        { tabId: 't.main', parentTabId: null, title: '首页' }, { tabId: 't.details', parentTabId: 't.main', title: '细节' }
    ]);
    const rest = await f.call(READ, { document: ID, tabId: first.tabId, offset: first.nextOffset });
    assert.equal(rest.text, 'B\n单元格\n');
    assert.equal(rest.nextOffset, null);
    assert.ok(f.requests.every(request => request.url.hostname === 'docs.googleapis.com' &&
        request.url.searchParams.get('includeTabsContent') === 'true' &&
        request.url.searchParams.get('suggestionsViewMode') === 'PREVIEW_WITHOUT_SUGGESTIONS'));
    await assert.rejects(f.call(READ, { document: ID, tabId: 't.other' }), /未返回指定正文标签页/);
    await assert.rejects(f.call(READ, { document: ID, tabId: first.tabId, offset: 2 }), /分页参数无效/);
});

test('Google Docs 只修改选定标签页并给写入附上修订保护', async () => {
    const f = fixture(request => request.method === 'GET' ? document() : {
        documentId: ID, replies: [request.body.requests[0].replaceAllText ? { replaceAllText: { occurrencesChanged: 2 } } : {}]
    });
    const appended = await f.call(APPEND, { document: ID, text: '\n新增内容', tabId: 't.details', revisionId: 'current-revision' });
    assert.equal(appended.appendedCharacters, 5);
    assert.deepEqual(f.requests[1].body, {
        writeControl: { requiredRevisionId: 'current-revision' },
        requests: [{ insertText: { endOfSegmentLocation: { tabId: 't.details' }, text: '\n新增内容' } }]
    });
    const replaced = await f.call(REPLACE, { document: ID, findText: '原文.*', replaceText: '', matchCase: false });
    assert.equal(replaced.occurrencesChanged, 2);
    assert.deepEqual(f.requests[3].body, {
        writeControl: { requiredRevisionId: 'current-revision' },
        requests: [{ replaceAllText: { containsText: { text: '原文.*', matchCase: false }, replaceText: '', tabsCriteria: { tabIds: ['t.main'] } } }]
    });
    assert.equal(f.requests[3].url.pathname, '/v1/documents/' + ID + ':batchUpdate');
    await assert.rejects(f.call(APPEND, { document: ID, text: '旧修改', revisionId: 'stale-revision' }), /已变化/);
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 2);
});

test('Google Docs 在共享文件夹创建原生文档并报告初始正文的部分成功', async () => {
    const f = fixture(request => {
        if (request.url.hostname === 'www.googleapis.com') { return { id: ID, name: '新文档', mimeType: MIME }; }
        if (request.method === 'GET') { return document(); }
        throw Object.assign(new Error('mock connection interrupted'), { code: 'PROVIDER_NETWORK_ERROR' });
    });
    const created = await f.call(CREATE, { title: '新文档', folder: 'https://drive.google.com/drive/folders/Folder987', text: '开头' });
    assert.equal(created.documentId, ID);
    assert.equal(created.created, true);
    assert.equal(created.contentWritten, false);
    assert.match(created.message, /文档已创建/);
    assert.equal(f.requests[0].url.searchParams.get('supportsAllDrives'), 'true');
    assert.deepEqual(f.requests[0].body, { name: '新文档', mimeType: MIME, parents: ['Folder987'] });
    assert.equal(f.attempts(), 2);
    assert.equal(f.requests.filter(request => request.url.hostname === 'www.googleapis.com').length, 1);
});

test('Google Docs 可读权限足以读取正文，编辑冲突和未知写入不被重复提交', async () => {
    const viewing = fixture(() => ({ ...document(), revisionId: undefined }));
    assert.equal((await viewing.call(READ, { document: ID })).revisionId, null);
    await assert.rejects(viewing.call(APPEND, { document: ID, text: '写入' }), /没有编辑/);
    assert.equal(viewing.requests.filter(request => request.method === 'POST').length, 0);

    const editing = fixture(request => {
        if (request.method === 'GET') { return document(); }
        throw Object.assign(new Error('conflict'), { httpStatus: 400 });
    });
    await assert.rejects(editing.call(REPLACE, { document: ID, findText: '原文', replaceText: '替换' }), /重新读取.*修订/);
    assert.equal(editing.requests.filter(request => request.method === 'POST').length, 1);

    const invalid = fixture(() => { assert.fail('invalid requests should not reach Google'); });
    await assert.rejects(invalid.call(READ, { document: 'https://example.com/document/d/Doc123' }), /无效|Google/);
    await assert.rejects(invalid.call(APPEND, { document: ID, text: '\0' }), /正文无效/);
    assert.equal(invalid.attempts(), 0);
});
