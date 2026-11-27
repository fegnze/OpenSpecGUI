'use strict';

const { driveReference } = require('./google-drive-content-tools');

const DOCS_API = 'https://docs.googleapis.com/v1/documents/';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DOCUMENT_MIME = 'application/vnd.google-apps.document';
const MAX_EDIT_LENGTH = 100_000;
const MAX_READ_LENGTH = 20_000;

const READ = 'google_docs_read_document';
const CREATE = 'google_docs_create_document';
const APPEND = 'google_docs_append_text';
const REPLACE = 'google_docs_replace_text';

const document = { type: 'string', maxLength: 2048, description: 'Google Docs 链接或文档 ID。' };
const tabId = { type: 'string', maxLength: 256, description: '指定标签页 ID，默认使用链接中的标签页或首个标签页。' };
const revisionId = { type: 'string', maxLength: 1024, description: '读取文档返回的修订 ID。选填，用于防止覆盖读取后产生的其他编辑。' };
const editText = { type: 'string', maxLength: MAX_EDIT_LENGTH };

const googleDocsTools = [
    { name: READ, description: '读取 Google Docs 正文。较长的正文按 nextOffset 继续读取。Google Docs API 未启用时，可省略标签页选择以读取 Drive 纯文本导出。',
        inputSchema: { type: 'object', additionalProperties: false, required: ['document'], properties: {
            document, tabId, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: MAX_READ_LENGTH }
        } } },
    { name: CREATE, description: '创建 Google Docs 原生文档，可指定共享云端硬盘的目标文件夹和初始正文。',
        inputSchema: { type: 'object', additionalProperties: false, required: ['title'], properties: {
            title: { type: 'string', minLength: 1, maxLength: 256 },
            folder: { type: 'string', maxLength: 2048, description: '目标 Google Drive 文件夹链接或 ID。省略时在个人云端硬盘根目录创建。' },
            text: editText
        } } },
    { name: APPEND, description: '将文字追加到指定 Google Docs 正文标签页末尾。',
        inputSchema: { type: 'object', additionalProperties: false, required: ['document', 'text'], properties: {
            document, tabId, revisionId, text: { ...editText, minLength: 1 }
        } } },
    { name: REPLACE, description: '在指定 Google Docs 标签页中按字面值替换所有匹配的文本。replaceText 为空字符串时删除匹配文本。',
        inputSchema: { type: 'object', additionalProperties: false, required: ['document', 'findText', 'replaceText'], properties: {
            document, tabId, revisionId, findText: { ...editText, minLength: 1 }, replaceText: editText,
            matchCase: { type: 'boolean', default: true }
        } } }
];

function editValue(value, label, allowEmpty = false) {
    if (typeof value !== 'string' || value.length > MAX_EDIT_LENGTH || (!allowEmpty && !value.length) ||
        !value.isWellFormed() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uE000-\uF8FF]/u.test(value)) {
        throw new Error('Google Docs ' + label + '无效。请使用有效的纯文本。');
    }
    return value.replace(/\r\n?/g, '\n');
}

function validTabId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_.=-]{1,256}$/.test(value);
}

function validRevision(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1F\x7F]/u.test(value);
}

function tabFromLink(value) {
    if (typeof value !== 'string' || !value.trim().startsWith('https://')) { return undefined; }
    return new URL(value.trim()).searchParams.get('tab') || undefined;
}

function docsDocument(id) {
    return { documentId: id, url: 'https://docs.google.com/document/d/' + id + '/edit' };
}

function requestJson(connections, record, url, signal, body) {
    signal?.throwIfAborted();
    const headers = { Authorization: 'Bearer ' + record.accessToken };
    const options = { headers, signal };
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.method = 'POST';
        options.body = JSON.stringify(body);
    }
    return connections.request(url, options);
}

function collectTabs(tabs, destination, parentTabId) {
    for (const tab of Array.isArray(tabs) ? tabs : []) {
        const id = tab.tabProperties?.tabId;
        if (!validTabId(id) || !Array.isArray(tab.documentTab?.body?.content)) { continue; }
        destination.push({
            tabId: id, title: typeof tab.tabProperties.title === 'string' ? tab.tabProperties.title : '',
            parentTabId, body: tab.documentTab.body.content
        });
        collectTabs(tab.childTabs, destination, id);
    }
}

function collectBodyText(elements, chunks) {
    for (const element of elements) {
        if (element.paragraph) {
            for (const run of element.paragraph.elements || []) {
                if (typeof run.textRun?.content === 'string') { chunks.push(run.textRun.content); }
                else if (run.person?.personProperties?.name) { chunks.push(run.person.personProperties.name); }
                else if (run.richLink?.richLinkProperties?.title) { chunks.push(run.richLink.richLinkProperties.title); }
            }
        } else if (element.table) {
            for (const row of element.table.tableRows || []) {
                for (const cell of row.tableCells || []) { collectBodyText(cell.content || [], chunks); }
            }
        } else if (element.tableOfContents) {
            collectBodyText(element.tableOfContents.content || [], chunks);
        }
    }
}

async function selectDocument(connections, record, id, selectedTab, signal) {
    const url = new URL(DOCS_API + id);
    url.searchParams.set('includeTabsContent', 'true');
    url.searchParams.set('suggestionsViewMode', 'PREVIEW_WITHOUT_SUGGESTIONS');
    const data = await requestJson(connections, record, url.href, signal);
    if (data?.documentId !== id || typeof data.title !== 'string') {
        throw new Error('Google Docs 返回的文档与请求不一致。');
    }
    const tabs = [];
    collectTabs(data.tabs, tabs, null);
    if (!tabs.length && Array.isArray(data.body?.content) && !Array.isArray(data.tabs)) {
        tabs.push({ tabId: null, title: data.title, parentTabId: null, body: data.body.content });
    }
    const tab = selectedTab ? tabs.find(item => item.tabId === selectedTab) : tabs[0];
    if (!tab) { throw new Error('Google Docs 未返回指定正文标签页。请核对标签页链接或 ID。'); }
    return { data, tabs, tab };
}

function textPage(contents, offset, limit) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > contents.length ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_READ_LENGTH ||
        (offset > 0 && /[\uDC00-\uDFFF]/u.test(contents[offset] || ''))) {
        throw new Error('Google Docs 正文分页参数无效。请使用上一页返回的 nextOffset。');
    }
    let end = Math.min(offset + limit, contents.length);
    if (end < contents.length && /[\uDC00-\uDFFF]/u.test(contents[end])) { end += 1; }
    return { text: contents.slice(offset, end), nextOffset: end < contents.length ? end : null, totalLength: contents.length };
}

async function readDocument(connections, record, id, selectedTab, args, signal) {
    let selected;
    try { selected = await selectDocument(connections, record, id, selectedTab, signal); }
    catch (error) {
        if (error.code !== 'GOOGLE_DOCS_API_DISABLED' || selectedTab) { throw error; }
        return readDriveExport(connections, record, id, args, signal);
    }
    const { data, tabs, tab } = selected;
    const chunks = [];
    collectBodyText(tab.body, chunks);
    return {
        ...docsDocument(id), title: data.title, revisionId: data.revisionId || null, tabId: tab.tabId,
        tabs: tabs.map(({ tabId, title, parentTabId }) => ({ tabId, title, parentTabId })),
        ...textPage(chunks.join(''), args.offset ?? 0, args.limit ?? 12_000)
    };
}

async function readDriveExport(connections, record, id, args, signal) {
    const base = DRIVE_API + '/' + id;
    const metadata = await requestJson(connections, record, base + '?supportsAllDrives=true&fields=id,name,mimeType', signal);
    if (metadata.id !== id || metadata.mimeType !== DOCUMENT_MIME || typeof metadata.name !== 'string') {
        throw new Error('Google Drive 未返回指定的 Google Docs 文档。');
    }
    signal?.throwIfAborted();
    const response = await connections.requestBinary(base + '/export?mimeType=text%2Fplain', {
        headers: { Authorization: 'Bearer ' + record.accessToken }, signal
    });
    const text = await response.text();
    return { ...docsDocument(id), title: metadata.name, tabId: null, tabs: [], revisionId: null,
        source: 'google-drive-export', message: '正文来自 Drive 的纯文本导出。启用 Google Docs API 后可按标签页读取和编辑。',
        ...textPage(text, args.offset ?? 0, args.limit ?? 12_000) };
}

function writeFailure(error) {
    if (error.code === 'AUTH_EXPIRED' || error.name === 'AbortError') { return error; }
    if (error.httpStatus === 400 || error.httpStatus === 409) {
        return new Error('Google Docs 拒绝了本次写入。请重新读取目标标签页和修订版本后核对修改内容。', { cause: error });
    }
    if (['PROVIDER_NETWORK_ERROR', 'PROVIDER_RESPONSE_INVALID', 'PROVIDER_SERVER_ERROR'].includes(error.code)) {
        return new Error('Google Docs 写入结果无法确认。请先读取正文核对结果，再决定是否继续写入。', { cause: error });
    }
    return error;
}

async function editDocument(connections, record, id, selectedTab, expectedRevision, edit, signal) {
    const { data, tab } = await selectDocument(connections, record, id, selectedTab, signal);
    if (!validRevision(data.revisionId)) { throw new Error('当前授权账号没有编辑此 Google Docs 文档所需的权限。'); }
    if (!tab.tabId) { throw new Error('Google Docs 未返回可以安全写入的标签页。请重新读取文档。'); }
    if (expectedRevision && data.revisionId !== expectedRevision) {
        throw new Error('Google Docs 自上次读取后已变化。请重新读取目标标签页后再修改。');
    }
    const isReplace = Object.hasOwn(edit, 'findText');
    const request = isReplace ? { replaceAllText: {
        containsText: { text: edit.findText, matchCase: edit.matchCase }, replaceText: edit.replaceText,
        tabsCriteria: { tabIds: [tab.tabId] }
    } } : { insertText: { endOfSegmentLocation: { tabId: tab.tabId }, text: edit.text } };
    const result = await requestJson(connections, record, DOCS_API + id + ':batchUpdate', signal, {
        writeControl: { requiredRevisionId: data.revisionId }, requests: [request]
    }).catch(error => { throw writeFailure(error); });
    const count = result?.replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0;
    if (result?.documentId !== id || !Array.isArray(result.replies) || result.replies.length !== 1 ||
        (isReplace && (!Number.isSafeInteger(count) || count < 0))) {
        throw new Error('Google Docs 写入结果无法确认。请先读取正文核对结果，再决定是否继续写入。');
    }
    return { ...docsDocument(id), tabId: tab.tabId,
        ...(isReplace ? { occurrencesChanged: count } : { appendedCharacters: edit.text.length }) };
}

async function createDocument(connections, args, signal) {
    if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 256 ||
        !args.title.isWellFormed() || /[\x00-\x1F\x7F]/u.test(args.title)) {
        throw new Error('Google Docs 文档名称无效。');
    }
    const parent = args.folder === undefined ? null : driveReference(args.folder, 'folder');
    const text = args.text === undefined ? '' : editValue(args.text, '初始正文', true);
    const body = { name: args.title, mimeType: DOCUMENT_MIME, ...(parent ? { parents: [parent] } : {}) };
    const url = new URL(DRIVE_API);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', 'id,name,mimeType');
    const created = await connections.withAccessToken('google-drive', record =>
        requestJson(connections, record, url.href, signal, body)).catch(error => {
        if (['PROVIDER_NETWORK_ERROR', 'PROVIDER_RESPONSE_INVALID', 'PROVIDER_SERVER_ERROR'].includes(error.code)) {
            throw new Error('Google Drive 创建结果无法确认。请先按标题检查目标文件夹，再决定是否重新创建。', { cause: error });
        }
        throw error;
    });
    if (typeof created?.id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(created.id) || created.mimeType !== DOCUMENT_MIME) {
        throw new Error('Google Drive 创建结果无法确认。请先按标题检查目标文件夹，再决定是否重新创建。');
    }
    const result = { ...docsDocument(created.id), title: args.title, created: true };
    if (text) {
        try {
            await connections.withAccessToken('google-drive', record =>
                editDocument(connections, record, created.id, undefined, undefined, { text }, signal));
        } catch (error) {
            const message = error.code === 'GOOGLE_DOCS_API_DISABLED' ? '文档已创建。' + error.message + '请在此文档补写初始正文。' :
                '文档已创建。请打开返回的文档链接核对初始正文，再决定是否继续写入。';
            return { ...result, contentWritten: false, message };
        }
    }
    return { ...result, contentWritten: true };
}

async function callGoogleDocsTool(connections, name, args, signal) {
    const tool = googleDocsTools.find(entry => entry.name === name);
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
        throw new Error('Google Docs 工具参数无效。');
    }
    if (name === CREATE) { return createDocument(connections, args, signal); }
    const id = driveReference(args.document, 'document');
    const tab = args.tabId === undefined ? tabFromLink(args.document) : args.tabId;
    if (tab !== undefined && !validTabId(tab)) { throw new Error('Google Docs 标签页 ID 无效。'); }
    if (name === READ) {
        return connections.withAccessToken('google-drive', record => readDocument(connections, record, id, tab, args, signal));
    }
    if (args.revisionId !== undefined && !validRevision(args.revisionId)) { throw new Error('Google Docs 修订 ID 无效。'); }
    if (args.matchCase !== undefined && typeof args.matchCase !== 'boolean') { throw new Error('Google Docs 匹配大小写选项无效。'); }
    const edit = name === APPEND ? { text: editValue(args.text, '追加正文') } : {
        findText: editValue(args.findText, '查找文本'), replaceText: editValue(args.replaceText, '替换文本', true), matchCase: args.matchCase ?? true
    };
    return connections.withAccessToken('google-drive', record => editDocument(connections, record, id, tab, args.revisionId, edit, signal));
}

module.exports = { googleDocsTools, callGoogleDocsTool };
