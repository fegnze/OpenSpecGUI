'use strict';

const { parseDocumentId, WIKI_SCOPE } = require('./feishu-document-tools');

const SPACES_API = 'https://open.feishu.cn/open-apis/wiki/v2/spaces/';
const WIKI_LIST_SCOPE = 'wiki:node:retrieve';
const WIKI_CREATE_SCOPE = 'wiki:node:create';
const WIKI_LIST = 'workbench_feishu_wiki_list_children';
const WIKI_CREATE = 'workbench_feishu_wiki_create_document';
const MAX_WIKI_DEPTH = 100;
const MAX_TITLE_LENGTH = 255;

const parentArgument = { type: 'string', maxLength: 4096,
    description: '根节点下的父节点 Wiki 链接或列表回执中的 nodeToken。省略时使用已绑定的根节点。' };
const wikiTools = [
    { name: WIKI_LIST, description: '列出当前项目已绑定的飞书 Wiki 根节点或其后代节点的直接子节点。需要继续时传 nextPageToken。',
        inputSchema: { type: 'object', additionalProperties: false, properties: {
            parent: parentArgument,
            pageToken: { type: 'string', minLength: 1, maxLength: 2048, description: '同一父节点上一页返回的 nextPageToken。' },
            pageSize: { type: 'integer', minimum: 1, maximum: 50 }
        } } },
    { name: WIKI_CREATE, description: '按用户请求，在当前项目已绑定的飞书 Wiki 根节点或其后代节点下创建一篇空白新版文档。返回新文档的 Wiki 链接。',
        inputSchema: { type: 'object', additionalProperties: false, required: ['title'], properties: {
            parent: parentArgument,
            title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LENGTH }
        } } }
];

function validNodeToken(value) { return typeof value === 'string' && /^[a-zA-Z0-9]{10,80}$/.test(value); }
function validSpaceId(value) { return typeof value === 'string' && /^[0-9]{1,32}$/.test(value); }

function parseWikiUrl(value) {
    let reference;
    try { reference = parseDocumentId(value); }
    catch { throw new Error('请粘贴飞书 Wiki 节点链接。'); }
    if (validNodeToken(reference)) { throw new Error('请粘贴飞书 Wiki 节点链接。'); }
    return reference;
}

function wikiToken(url) { return new URL(url).pathname.slice('/wiki/'.length); }

function wikiTitle(node) { return typeof node.title === 'string' && node.title.trim() ? node.title : '未命名节点'; }

function canBrowseWikiNodes(scopes) {
    return Array.isArray(scopes) && (scopes.includes('wiki:wiki') || scopes.includes('wiki:wiki:readonly') ||
        (scopes.includes(WIKI_SCOPE) && scopes.includes(WIKI_LIST_SCOPE)));
}

function canCreateWikiNode(scopes) {
    return canBrowseWikiNodes(scopes) && (scopes.includes(WIKI_CREATE_SCOPE) || scopes.includes('wiki:wiki'));
}

function requireBrowse(scopes) {
    if (canBrowseWikiNodes(scopes)) { return; }
    throw new Error('当前授权缺少飞书 Wiki 浏览权限。请在飞书应用开通 ' + WIKI_SCOPE + ' 和 ' + WIKI_LIST_SCOPE + '，在工作台重新授权。');
}

function requestWiki(connections, record, path, options, signal) {
    signal?.throwIfAborted();
    return connections.request(SPACES_API + path, {
        ...options, signal, headers: { Authorization: 'Bearer ' + record.accessToken, ...options.headers }
    });
}

async function getNode(connections, record, token, signal) {
    const response = await requestWiki(connections, record, 'get_node?token=' + token, {}, signal);
    const node = response.data?.node;
    if (node?.node_token !== token || !validSpaceId(node.space_id) || !['origin', 'shortcut'].includes(node.node_type)) {
        throw new Error('飞书未返回可核对的 Wiki 节点信息。');
    }
    return node;
}

function asWikiNode(root, node) {
    return { nodeToken: node.node_token, title: wikiTitle(node),
        url: new URL(root.url).origin + '/wiki/' + node.node_token, nodeType: node.node_type,
        objectType: node.obj_type, hasChildren: node.has_child === true };
}

async function listChildren(connections, record, root, parent, pageSize, pageToken, signal) {
    const query = new URLSearchParams({ parent_node_token: parent, page_size: String(pageSize) });
    if (pageToken) { query.set('page_token', pageToken); }
    const response = await requestWiki(connections, record, root.spaceId + '/nodes?' + query, {}, signal);
    const data = response.data;
    const items = data?.items ?? (data?.has_more === false ? [] : null);
    if (!Array.isArray(items) || typeof data.has_more !== 'boolean' ||
        (data.has_more && (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 2048))) {
        throw new Error('飞书未返回有效的 Wiki 子节点列表。');
    }
    const nodes = items.map(node => {
        if (!validNodeToken(node?.node_token) || node.space_id !== root.spaceId || node.parent_node_token !== parent ||
            !['origin', 'shortcut'].includes(node.node_type)) {
            throw new Error('飞书返回的 Wiki 子节点无法与指定父节点核对。');
        }
        return asWikiNode(root, node);
    });
    return { nodes, nextPageToken: data.has_more ? data.page_token : null };
}

/** 从实际授权解析根节点，并只读验证其子节点目录可浏览。 */
async function verifyWikiRoot(connections, value, signal, prospectiveRecord) {
    const url = parseWikiUrl(value);
    const nodeToken = wikiToken(url);
    const verify = async record => {
        requireBrowse(record.grantedScopes);
        const node = await getNode(connections, record, nodeToken, signal);
        if (node.node_type !== 'origin') { throw new Error('请粘贴 Wiki 原始节点的链接，快捷方式无法绑定为根节点。'); }
        const root = { url, spaceId: node.space_id, nodeToken, title: wikiTitle(node) };
        await listChildren(connections, record, root, nodeToken, 1, undefined, signal);
        return root;
    };
    return prospectiveRecord ? verify(prospectiveRecord) : connections.withAccessToken('feishu', verify);
}

function normalizeParent(input, root) {
    if (input === undefined) { return root.nodeToken; }
    if (validNodeToken(input)) { return input; }
    return wikiToken(parseWikiUrl(input));
}

/** 每次操作重新核对路径，识别已经移出绑定范围的节点和快捷方式。 */
async function verifyParent(connections, record, root, parent, signal) {
    const seen = new Set();
    let token = parent;
    while (validNodeToken(token) && !seen.has(token) && seen.size < MAX_WIKI_DEPTH) {
        seen.add(token);
        const node = await getNode(connections, record, token, signal);
        if (node.space_id !== root.spaceId || node.node_type !== 'origin') { break; }
        if (token === root.nodeToken) { return; }
        token = node.parent_node_token;
    }
    throw new Error('指定父节点不在当前项目绑定的 Wiki 根节点下。请从绑定的根节点开始浏览。');
}

function validateWikiArgs(name, args) {
    const tool = wikiTools.find(entry => entry.name === name);
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
        throw new Error('无效的飞书 Wiki 工具参数。');
    }
    if (name === WIKI_CREATE) {
        if (typeof args.title !== 'string' || !args.title.trim() || Array.from(args.title.trim()).length > MAX_TITLE_LENGTH) {
            throw new Error('请输入 1 至 ' + MAX_TITLE_LENGTH + ' 字符的 Wiki 文档标题。');
        }
        return;
    }
    if ((args.pageSize !== undefined && (!Number.isInteger(args.pageSize) || args.pageSize < 1 || args.pageSize > 50)) ||
        (args.pageToken !== undefined && (typeof args.pageToken !== 'string' || !args.pageToken || args.pageToken.length > 2048))) {
        throw new Error('Wiki 分页参数无效。请使用上一页返回的分页标记和 1 至 50 的每页数量。');
    }
}

async function createDocument(connections, record, root, parent, title, signal) {
    const unknownResult = '未收到可确认的 Wiki 文档创建结果。请先查看父节点下的文档再决定是否重试。';
    let response;
    try {
        response = await requestWiki(connections, record, root.spaceId + '/nodes', {
            method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ node_type: 'origin', obj_type: 'docx', parent_node_token: parent, title })
        }, signal);
    } catch (error) {
        if (signal?.aborted || ['PROVIDER_NETWORK_ERROR', 'PROVIDER_RESPONSE_INVALID', 'PROVIDER_SERVER_ERROR'].includes(error.code)) {
            throw new Error(unknownResult);
        }
        throw error;
    }
    const node = response.data?.node;
    if (!validNodeToken(node?.node_token) || !validNodeToken(node.obj_token) || node.space_id !== root.spaceId ||
        node.parent_node_token !== parent || node.node_type !== 'origin' || node.obj_type !== 'docx') {
        throw new Error(unknownResult);
    }
    return { ...asWikiNode(root, node), documentId: node.obj_token, parentNodeToken: parent, creation: 'accepted' };
}

async function callFeishuWikiTool(connections, name, args, signal, wikiRoot) {
    validateWikiArgs(name, args);
    if (!validSpaceId(wikiRoot?.spaceId) || !validNodeToken(wikiRoot.nodeToken) ||
        wikiToken(parseWikiUrl(wikiRoot.url)) !== wikiRoot.nodeToken) {
        throw new Error('该宿主尚未接入飞书 Wiki 根节点。请在工作台绑定后接入或更新。');
    }
    const parent = normalizeParent(args.parent, wikiRoot);
    return connections.withAccessToken('feishu', async record => {
        requireBrowse(record.grantedScopes);
        if (name === WIKI_CREATE && !canCreateWikiNode(record.grantedScopes)) {
            throw new Error('当前授权缺少 ' + WIKI_CREATE_SCOPE + '。请在飞书应用开通创建 Wiki 节点的权限并在工作台重新授权。');
        }
        await verifyParent(connections, record, wikiRoot, parent, signal);
        if (name === WIKI_CREATE) { return createDocument(connections, record, wikiRoot, parent, args.title.trim(), signal); }
        const page = await listChildren(connections, record, wikiRoot, parent, args.pageSize ?? 20, args.pageToken, signal);
        return { rootNodeToken: wikiRoot.nodeToken, parentNodeToken: parent, ...page };
    });
}

module.exports = { wikiTools, WIKI_LIST, WIKI_CREATE, WIKI_LIST_SCOPE, WIKI_CREATE_SCOPE, parseWikiUrl, verifyWikiRoot,
    callFeishuWikiTool, canBrowseWikiNodes, canCreateWikiNode };
