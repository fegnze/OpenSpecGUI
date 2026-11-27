'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSourceLink, formatSourceLink, projectSpaceOf } = require('../src/main/feishu-defect-sources');

const scope = { host: 'project.feishu.cn', space: 'fixture-space', workItemType: 'issue' };

test('从飞书视图或缺陷链接提取来源，规范链接保留完整 ID', () => {
    const view = parseSourceLink(' https://project.feishu.cn/fixture-space/issueView/AbC%2D123/?from=workitem#tab ', scope);
    assert.deepEqual(view, { kind: 'view', id: 'AbC-123', space: 'fixture-space' });
    assert.equal(formatSourceLink(view, scope), 'https://project.feishu.cn/fixture-space/issueView/AbC-123');
    const issue = parseSourceLink('https://project.feishu.cn/fixture-space/issue/detail/9007199254740993', scope);
    assert.deepEqual(issue, { kind: 'issue', id: '9007199254740993', space: 'fixture-space' });
    assert.equal(formatSourceLink(issue, scope), 'https://project.feishu.cn/fixture-space/issue/detail/9007199254740993');
    const customScope = { host: 'meegle.com', space: scope.space, workItemType: 'custom-defect' };
    const link = 'https://meegle.com/fixture-space/custom-defect/detail/123';
    assert.equal(formatSourceLink(parseSourceLink(link, customScope), customScope), link);
});

test('拒绝其他空间、其他工作项类型和缺少来源标识的链接', () => {
    for (const link of ['https://project.feishu.cn/another-space/issueView/test', 'https://meegle.com/fixture-space/issueView/test']) {
        assert.throws(() => parseSourceLink(link, scope), /当前飞书项目/);
    }
    assert.throws(() => parseSourceLink('https://project.feishu.cn/fixture-space/story/detail/123', scope), /缺陷类型不一致/);
    for (const link of [
        'https://project.feishu.cn/fixture-space/overview', 'https://project.feishu.cn/fixture-space/issueView?viewId=123',
        'https://project.feishu.cn/fixture-space/issueView/test%2Fother', 'https://project.feishu.cn/fixture-space/issue/detail/%',
        'https://project.feishu.cn.example.invalid/fixture-space/issueView/123', 'https://user@project.feishu.cn/fixture-space/issueView/123',
        'http://project.feishu.cn/fixture-space/issueView/123'
    ]) {
        assert.throws(() => parseSourceLink(link, scope), /缺陷详情链接或缺陷视图链接/);
    }
});

test('旧配置只从同域且带明确空间短名的模板恢复来源链接', () => {
    const binding = { host: 'project.feishu.cn', work_item_type: 'issue' };
    const template = 'https://project.feishu.cn/fixture-space/issue/detail/{issue_id}';
    assert.equal(projectSpaceOf({ ...binding, issue_url_template: template }), 'fixture-space');
    assert.equal(projectSpaceOf({ ...binding, project_space: 'resolved-space', issue_url_template: template }), 'resolved-space');
    for (const issue_url_template of [
        'https://project.feishu.cn/EXAMPLE_SPACE/issue/detail/{issue_id}',
        'https://project.feishu.cn/{project_key}/issue/detail/{issue_id}',
        'https://meegle.com/fixture-space/issue/detail/{issue_id}',
        'https://project.feishu.cn/fixture-space/story/detail/{issue_id}'
    ]) {
        assert.equal(projectSpaceOf({ ...binding, issue_url_template }), '');
    }
    assert.equal(projectSpaceOf(binding), '');
    assert.equal(formatSourceLink({ kind: 'view', id: 'test-view' }, { ...scope, space: '' }), '');
});
