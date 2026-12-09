'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
    validateDeclaration, findConflicts, renderTemplate, normalizeRepository, loadPromptCapabilities
} = require('../src/core/capability-declaration');

const hosts = require('../src/capabilities/hosts.json');
const catalogRoot = path.join(__dirname, '..', 'src', 'capabilities');

function declaration(overrides = {}) {
    return {
        id: 'sample-rule', name: '示例规范', version: '1.0.0', kind: 'rule',
        summary: '示例', whenToUse: '任何时候', strength: 'resident',
        scope: { type: 'generic' }, params: { baselineVersion: '2.2.0' },
        targetStates: [{ id: 'T1', description: '区块存在', key: 'sample.block', value: 'on' }],
        verification: [{ id: 'V1', target: 'T1', description: '区块存在', probe: { type: 'block' } }],
        prompts: { access: 'prompts/access.md', upgrade: 'prompts/upgrade.md', remove: 'prompts/remove.md' },
        block: 'block.md',
        hosts: { codex: { type: 'context-block' }, claude: { type: 'context-block' }, dsh: { type: 'context-block' } },
        ...overrides
    };
}

test('宿主资料覆盖三个宿主并给出全局上下文文档', () => {
    assert.deepEqual(Object.keys(hosts).sort(), ['claude', 'codex', 'dsh']);
    for (const host of Object.values(hosts)) {
        assert.match(host.contextFile, /^~\//);
        assert.ok(Array.isArray(host.hooks));
    }
});

test('catalog.json 的每个条目都标注了 delivery', () => {
    const catalog = require('../src/capabilities/catalog.json');
    for (const entry of catalog) { assert.ok(['prompt', 'legacy'].includes(entry.delivery), entry.id); }
});

test('完整声明通过收录校验', () => {
    assert.deepEqual(validateDeclaration(declaration(), { hosts }), []);
});

test('缺少字段或目标状态没有验证标准时拒绝收录', () => {
    const errors = validateDeclaration(declaration({ summary: '', targetStates: [
        { id: 'T1', description: 'a' }, { id: 'T2', description: 'b' }] }), { hosts });
    assert.ok(errors.includes('summary 缺失'));
    assert.ok(errors.includes('目标状态 T2 没有对应的验证标准'));
});

test('缺少提示词时拒绝收录', () => {
    const errors = validateDeclaration(declaration({ prompts: { access: 'a.md' } }), { hosts });
    assert.ok(errors.includes('缺少 upgrade 提示词'));
    assert.ok(errors.includes('缺少 remove 提示词'));
});

test('宿主既无接入方式也未声明不支持时拒绝收录', () => {
    const errors = validateDeclaration(declaration({ hosts: { codex: { type: 'context-block' } } }), { hosts });
    assert.ok(errors.some(message => message.includes('claude')));
    assert.deepEqual(validateDeclaration(declaration({ hosts: { codex: { type: 'context-block' } },
        unsupportedHosts: ['claude', 'dsh'] }), { hosts }), []);
});

test('宿主不支持所需 Hook 时要求专门接入方式或声明不支持', () => {
    const enforced = declaration({ strength: 'enforced', block: undefined, hosts: {
        codex: { type: 'hook', event: 'SessionStart', action: 'inject' },
        claude: { type: 'hook', event: 'SessionStart', action: 'inject' },
        dsh: { type: 'hook', event: 'SessionStart', action: 'inject' } } });
    assert.ok(validateDeclaration(enforced, { hosts }).some(message => message.includes('宿主 dsh 不支持 Hook')));
    const hookWithLogic = declaration({ strength: 'enforced', block: undefined, unsupportedHosts: ['dsh'], hosts: {
        codex: { type: 'hook', event: 'SessionStart', action: 'install' },
        claude: { type: 'hook', event: 'SessionStart', action: 'inject' } } });
    assert.ok(validateDeclaration(hookWithLogic, { hosts }).includes('Hook 只能注入提示或拦截（action: inject / deny）'));
});

test('预植入参数不得包含凭据', () => {
    const errors = validateDeclaration(declaration({ params: { teamToken: 'x', nested: { apiKey: 'y' } } }), { hosts });
    assert.ok(errors.includes('预植入参数不得包含凭据：teamToken'));
    assert.ok(errors.includes('预植入参数不得包含凭据：nested.apiKey'));
});

test('区块模板过长时拒绝收录', () => {
    const long = Array.from({ length: 40 }, (_, i) => '- 第 ' + i + ' 行').join('\n');
    assert.ok(validateDeclaration(declaration(), { hosts, files: { 'block.md': long } }).some(message => message.includes('区块模板超过')));
});

test('只读探测只允许声明的命令', () => {
    const errors = validateDeclaration(declaration({ verification: [{ id: 'V1', target: 'T1', description: 'x',
        probe: { type: 'command-version', command: 'rm', expect: '1' } }] }), { hosts });
    assert.ok(errors.some(message => message.includes('只能读取')));
});

test('冲突检查：同一区块、同一 Hook 触发点和互斥的目标状态', () => {
    const a = declaration({ id: 'rule-a' });
    const b = declaration({ id: 'rule-b', hosts: { codex: { type: 'context-block', blockId: 'rule-a' } },
        targetStates: [{ id: 'T1', description: 'x', key: 'sample.block', value: 'off' }] });
    const conflicts = findConflicts([a, b]);
    assert.ok(conflicts.some(message => message.includes('使用同一区块')));
    assert.ok(conflicts.some(message => message.includes('互斥')));
    const hookA = declaration({ id: 'hook-a', hosts: { codex: { type: 'hook', event: 'PreToolUse', action: 'deny' } } });
    const hookB = declaration({ id: 'hook-b', targetStates: [], hosts: { codex: { type: 'hook', event: 'PreToolUse', action: 'inject' } } });
    assert.ok(findConflicts([hookA, hookB]).some(message => message.includes('相互矛盾')));
});

test('作用范围不重叠的能力不判为目标状态互斥', () => {
    const a = declaration({ id: 'rule-a', scope: { type: 'repository', repositories: ['github.com/a/one'] } });
    const b = declaration({ id: 'rule-b', scope: { type: 'repository', repositories: ['git@github.com:a/two.git'] },
        targetStates: [{ id: 'T1', description: 'x', key: 'sample.block', value: 'off' }] });
    assert.deepEqual(findConflicts([a, b]), []);
});

test('仓库标识忽略协议、认证信息和 .git 后缀', () => {
    for (const value of ['https://user:pw@github.com/LuckyZen/WorldTourCasino.git', 'git@github.com:luckyzen/worldtourcasino.git',
        'ssh://git@github.com/luckyzen/worldtourcasino']) {
        assert.equal(normalizeRepository(value), 'github.com/luckyzen/worldtourcasino');
    }
});

test('模板渲染缺少参数时报错', () => {
    assert.equal(renderTemplate('v={{ a.b }}', { a: { b: 1 } }), 'v=1');
    assert.throws(() => renderTemplate('{{missing}}', {}), /未定义的参数/);
});

test('随包的 prompt 能力全部通过收录校验', async () => {
    const { capabilities } = await loadPromptCapabilities(catalogRoot);
    for (const { declaration: item } of capabilities) { assert.ok(item.id); }
});

test('试点能力的预植入参数与团队基线一致', () => {
    const baseline = require('../src/core/openspec-baseline');
    const pilot = require('../src/capabilities/rules/openspec-driven-development/capability.json');
    assert.equal(pilot.params.baselineVersion, baseline.version);
    assert.equal(pilot.params.packageName, baseline.packageName);
    assert.equal(pilot.params.nodeRange, baseline.node);
    assert.deepEqual(pilot.params.tools.split(','), [...baseline.tools]);
    assert.deepEqual(pilot.params.skills.split(', '), [...baseline.skills]);
    for (const target of pilot.targetStates.filter(item => item.key)) { assert.equal(target.value, baseline.version); }
    assert.ok(pilot.targetStates.find(item => item.id === 'T1').description.includes(baseline.version));
});
test('接入方式支持 mcp-server，宿主资料给出 MCP 配置位置', () => {
    const mcp = declaration({ strength: 'on-demand', block: undefined,
        hosts: { codex: { type: 'mcp-server' }, claude: { type: 'mcp-server' }, dsh: { type: 'mcp-server' } } });
    assert.deepEqual(validateDeclaration(mcp, { hosts }), []);
    for (const host of Object.values(hosts)) { assert.match(host.mcpConfig, /^~\//); }
});

test('OpenSpec 能力的公开参数供业务仓库读取，格式与 WTC 治理脚本的校验一致', () => {
    const params = require('../src/capabilities/rules/openspec-driven-development/capability.json').params;
    assert.match(params.baselineVersion, /^\d+\.\d+\.\d+$/);
    assert.match(params.nodeRange, /^>=\d+\.\d+\.\d+$/);
    const skills = params.skills.split(',').map(name => name.trim());
    assert.ok(skills.length > 0 && skills.every(name => /^openspec(?:-[a-z0-9]+)*$/.test(name)));
});

test('environments 必须指向 assets 目录内的相对路径', () => {
    const { validateDeclaration } = require('../src/core/capability-declaration');
    const declaration = require('../src/capabilities/skills/wtc-new-account/capability.json');
    const hosts = require('../src/capabilities/hosts.json');
    assert.deepEqual(validateDeclaration(declaration, { hosts, files: {} }).filter(message => /environments/.test(message)), []);
    for (const bad of ['/etc/passwd', '../x.json', 'other/environments.json']) {
        assert.ok(validateDeclaration({ ...declaration, environments: bad }, { hosts, files: {} }).some(message => /environments/.test(message)), bad);
    }
});

test('mcp-server 探测要求声明 serverName 或 fromEnvironments，且拒绝空 url/file', () => {
    const valid = declaration({
        strength: 'on-demand', block: undefined,
        hosts: { codex: { type: 'mcp-server' }, claude: { type: 'mcp-server' }, dsh: { type: 'mcp-server' } },
        verification: [{ id: 'V1', target: 'T1', description: 'x', probe: { type: 'mcp-server', serverName: 'cv-test1', url: 'https://example.invalid/mcp' } }]
    });
    assert.deepEqual(validateDeclaration(valid, { hosts }), []);
    const fromEnvs = declaration({
        ...valid,
        verification: [{ id: 'V1', target: 'T1', description: 'x', probe: { type: 'mcp-server', fromEnvironments: true } }]
    });
    assert.deepEqual(validateDeclaration(fromEnvs, { hosts }), []);
    const missing = declaration({
        ...valid,
        verification: [{ id: 'V1', target: 'T1', description: 'x', probe: { type: 'mcp-server', url: '' } }]
    });
    const errors = validateDeclaration(missing, { hosts });
    assert.ok(errors.some(message => message.includes('serverName 或 fromEnvironments')));
    assert.ok(errors.some(message => message.includes('url 不能为空')));
});
