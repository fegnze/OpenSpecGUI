'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DocumentConnections } = require('../src/main/document-connections');
const { WIKI_SCOPE } = require('../src/main/feishu-document-tools');
const { WIKI_LIST, WIKI_CREATE, WIKI_LIST_SCOPE, WIKI_CREATE_SCOPE, parseWikiUrl, verifyWikiRoot,
    callFeishuWikiTool, canBrowseWikiNodes, canCreateWikiNode } = require('../src/main/feishu-wiki-tools');

const spaceId = '6946843325487906839';
const rootToken = 'wikcnExampleProjectRoot';
const childToken = 'wikcnExampleChildNode';
const grandchildToken = 'wikcnExampleGrandchild';
const outsideToken = 'wikcnExampleOutside';
const shortcutToken = 'wikcnExampleShortcutNode';
const documentId = 'doxcnExampleWikiDocument';
const base = 'https://example.feishu.cn/wiki/';
const api = 'https://open.feishu.cn/open-apis/wiki/v2/spaces/';
const root = { url: base + rootToken, spaceId, nodeToken: rootToken, title: '项目知识库' };
const browseScopes = [WIKI_SCOPE, WIKI_LIST_SCOPE];

function node(nodeToken, parentNodeToken, properties = {}) {
    return { node_token: nodeToken, parent_node_token: parentNodeToken, node_type: 'origin',
        obj_type: 'docx', space_id: spaceId, has_child: true, title: root.title, ...properties };
}

function makeService(handler, grantedScopes = [...browseScopes, WIKI_CREATE_SCOPE]) {
    const calls = [];
    const service = new DocumentConnections({ userDataPath: '.', fetch(url, options) {
        assert.equal(options.headers.Authorization, 'Bearer fixture-token');
        assert.equal(options.redirect, 'error');
        assert.ok(url.startsWith(api));
        calls.push({ url: url.slice(api.length), method: options.method || 'GET' });
        return Response.json({ code: 0, data: handler(url.slice(api.length), options) });
    } });
    const record = { accessToken: 'fixture-token', expiresAt: Date.now() + 7200000, grantedScopes };
    service.read = async () => record;
    return { service, record, calls };
}

test('规范化 Wiki 链接，核验真实节点和子目录，保存稳定根节点标识', async () => {
    const { service, record, calls } = makeService(url => {
        if (url === 'get_node?token=' + rootToken) { return { node: node(rootToken, '') }; }
        assert.equal(url, spaceId + '/nodes?parent_node_token=' + rootToken + '&page_size=1');
        return { items: [], has_more: false };
    });
    assert.equal(parseWikiUrl(' ' + root.url + '/?share=1#heading '), root.url);
    assert.deepEqual(await verifyWikiRoot(service, root.url + '?share=1'), root);
    assert.deepEqual(calls.map(call => call.method), ['GET', 'GET']);
    await assert.rejects(verifyWikiRoot(service, 'https://example.feishu.cn/docx/' + documentId), /Wiki 节点链接/);
    await assert.rejects(verifyWikiRoot(service, 'https://feishu.cn.example.org/wiki/' + rootToken), /Wiki 节点链接/);
    assert.equal(calls.length, 2);
    service.read = async () => { throw new Error('不可读取已有授权'); };
    assert.deepEqual(await verifyWikiRoot(service, root.url, undefined, record), root);
});

test('分别核对目录读取和创建权限，兼容飞书已有知识库权限', async () => {
    assert.equal(canBrowseWikiNodes([WIKI_SCOPE]), false);
    assert.equal(canCreateWikiNode(browseScopes), false);
    assert.equal(canCreateWikiNode([WIKI_CREATE_SCOPE]), false);
    assert.equal(canBrowseWikiNodes(['wiki:wiki:readonly']), true);
    assert.equal(canCreateWikiNode(['wiki:wiki']), true);
    const { service, calls, record } = makeService(() => assert.fail('缺少权限时不应访问 API'), [WIKI_SCOPE]);
    await assert.rejects(verifyWikiRoot(service, root.url), /wiki:node:retrieve/);
    record.grantedScopes = browseScopes;
    await assert.rejects(callFeishuWikiTool(service, WIKI_CREATE, { title: '新文档' }, undefined, root), /wiki:node:create/);
    await assert.rejects(callFeishuWikiTool(service, WIKI_LIST, {}, undefined, null), /尚未接入/);
    assert.equal(calls.length, 0);
});

test('项目根节点和核对通过的下级节点均可翻页浏览', async () => {
    const { service, calls } = makeService(url => {
        if (url === 'get_node?token=' + rootToken) { return { node: node(rootToken, '') }; }
        if (url === 'get_node?token=' + childToken) { return { node: node(childToken, rootToken) }; }
        if (url === spaceId + '/nodes?parent_node_token=' + rootToken + '&page_size=20') {
            return { items: [node(childToken, rootToken, { title: '子目录' })], has_more: true, page_token: 'A+B /=' };
        }
        if (url === spaceId + '/nodes?parent_node_token=' + rootToken + '&page_size=20&page_token=A%2BB+%2F%3D') {
            return { has_more: false };
        }
        assert.equal(url, spaceId + '/nodes?parent_node_token=' + childToken + '&page_size=3');
        return { items: [node(grandchildToken, childToken, { title: '文档', has_child: false })], has_more: false };
    }, browseScopes);
    const first = await callFeishuWikiTool(service, WIKI_LIST, {}, undefined, root);
    assert.deepEqual(first, { rootNodeToken: rootToken, parentNodeToken: rootToken, nextPageToken: 'A+B /=',
        nodes: [{ nodeToken: childToken, title: '子目录', url: base + childToken, objectType: 'docx', nodeType: 'origin', hasChildren: true }] });
    const second = await callFeishuWikiTool(service, WIKI_LIST, { pageToken: first.nextPageToken }, undefined, root);
    assert.deepEqual(second.nodes, []);
    assert.equal(second.nextPageToken, null);
    const child = await callFeishuWikiTool(service, WIKI_LIST, { parent: base + childToken + '?shared=1', pageSize: 3 }, undefined, root);
    assert.equal(child.nodes[0].nodeToken, grandchildToken);
    assert.equal(child.parentNodeToken, childToken);
    assert.equal(calls.length, 7);
});

test('拒绝范围外和快捷方式的操作，也拦截与父节点不符的列表数据', async () => {
    const { service, calls } = makeService(url => {
        if (url === 'get_node?token=' + rootToken) { return { node: node(rootToken, '') }; }
        if (url === 'get_node?token=' + outsideToken) { return { node: node(outsideToken, '') }; }
        if (url === 'get_node?token=' + shortcutToken) {
            return { node: node(shortcutToken, rootToken, { node_type: 'shortcut', origin_node_token: outsideToken }) };
        }
        assert.equal(url, spaceId + '/nodes?parent_node_token=' + rootToken + '&page_size=20');
        return { items: [node(childToken, outsideToken)], has_more: false };
    });
    await assert.rejects(callFeishuWikiTool(service, WIKI_CREATE, { title: '拒绝', parent: outsideToken }, undefined, root), /不在当前项目/);
    await assert.rejects(callFeishuWikiTool(service, WIKI_LIST, { parent: shortcutToken }, undefined, root), /不在当前项目/);
    await assert.rejects(verifyWikiRoot(service, base + shortcutToken), /快捷方式/);
    await assert.rejects(callFeishuWikiTool(service, WIKI_LIST, {}, undefined, root), /无法与指定父节点核对/);
    assert.ok(calls.every(call => call.method === 'GET'));
});

test('创建新版文档前核对父节点，返回飞书创建回执并拒绝模糊重试', async () => {
    let responseLost = false;
    const { service, calls } = makeService((url, options) => {
        if (url === 'get_node?token=' + rootToken) { return { node: node(rootToken, '') }; }
        if (url === 'get_node?token=' + childToken) { return { node: node(childToken, rootToken) }; }
        assert.equal(url, spaceId + '/nodes');
        assert.equal(options.method, 'POST');
        assert.deepEqual(JSON.parse(options.body), { node_type: 'origin', obj_type: 'docx', parent_node_token: childToken, title: '新文档' });
        if (responseLost) { throw new Error('network was interrupted'); }
        return { node: node(grandchildToken, childToken, { title: '新文档', obj_token: documentId, has_child: false }) };
    });
    const args = { parent: childToken, title: ' 新文档 ' };
    assert.deepEqual(await callFeishuWikiTool(service, WIKI_CREATE, args, undefined, root), {
        nodeToken: grandchildToken, title: '新文档', url: base + grandchildToken, nodeType: 'origin', objectType: 'docx',
        hasChildren: false, documentId, parentNodeToken: childToken, creation: 'accepted'
    });
    responseLost = true;
    await assert.rejects(callFeishuWikiTool(service, WIKI_CREATE, args, undefined, root), /请先查看父节点下的文档/);
    assert.deepEqual(calls.map(call => call.method), ['GET', 'GET', 'POST', 'GET', 'GET', 'POST']);
});
