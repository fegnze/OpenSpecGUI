'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { tomlSection, actorMapping, normalizeRepository } = require('../src/main/feishu-defect-setup.cjs');
const { publishWorkbenchHome } = require('../src/main/workbench-home');

test('Codex 登记段只替换飞书缺陷启动工具，保留其他段', () => {
    const before = '[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.workbench-feishu-defect-agent]\ncommand = "old"\n[mcp_servers.workbench-feishu-defect-agent.env]\nA = "1"\n[profile]\nmodel = "m"\n';
    const after = tomlSection(before, 'workbench-feishu-defect-agent', 'command = "new"');
    assert.match(after, /\[mcp_servers\.other\]\ncommand = "x"/);
    assert.match(after, /\[profile\]\nmodel = "m"/);
    assert.equal((after.match(/workbench-feishu-defect-agent/g) || []).length, 1);
    assert.match(after, /\[mcp_servers\.workbench-feishu-defect-agent\]\ncommand = "new"\n$/);
    assert.equal(tomlSection('[mcp_servers.workbench-feishu-defect-agent]\ncommand = "a"\n', 'workbench-feishu-defect-agent', ''), '');
});

test('收件人映射只取当前消息应用和账号的条目', () => {
    const mapping = { app_id: 'cli_a', actors: { u1: { receive_id_type: 'open_id', receive_id: 'ou_abc' }, u2: { receive_id_type: 'email', receive_id: 'x' } } };
    assert.deepEqual(actorMapping(mapping, 'cli_a', 'u1'), { version: 1, app_id: 'cli_a', actors: { u1: { receive_id_type: 'open_id', receive_id: 'ou_abc' } } });
    assert.equal(actorMapping(mapping, 'cli_b', 'u1'), null);
    assert.equal(actorMapping(mapping, 'cli_a', 'u2'), null);
    assert.equal(actorMapping(null, 'cli_a', 'u1'), null);
    assert.equal(normalizeRepository('git@github.com:LuckyZen/WorldTourCasino.git'), 'github.com/luckyzen/worldtourcasino');
});

test('飞书缺陷能力随包发布 Skill、独立安装工具和团队绑定模板', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-defect-kit-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const home = path.join(dir, '.agent-workbench');
    await publishWorkbenchHome({ catalogRoot: path.join(__dirname, '..', 'src', 'capabilities'), home });
    const assets = path.join(home, 'catalog', 'feishu-defect-agent', '2.0.0', 'assets');
    for (const file of ['skill/feishu-defect-agent/SKILL.md', 'skill/feishu-defect-agent/scripts/defects.mjs', 'kit/feishu-defect-setup.cjs',
        'kit/installed-capability-runtime.cjs', 'kit/installed-dsh-bridge.cjs', 'kit/index.mjs', 'kit/feishu-defect-launcher.cjs', 'team-binding.json']) {
        await fs.access(path.join(assets, file));
    }
    const binding = JSON.parse(await fs.readFile(path.join(assets, 'team-binding.json'), 'utf8'));
    assert.equal(binding.repositories[0].path, '<当前工作树>');
    assert.doesNotMatch(JSON.stringify(binding), /\/Users\/|secret"\s*:/i);
    const { execFileSync } = require('node:child_process');
    const out = execFileSync(process.execPath, [path.join(assets, 'kit', 'feishu-defect-setup.cjs'), 'inspect', '--host', 'codex',
        '--worktree', path.join(__dirname, '..'), '--install-data', path.join(dir, 'install')], { encoding: 'utf8' });
    const result = JSON.parse(out);
    assert.equal(result.ok, true);
    assert.equal(result.installed, false);
    assert.deepEqual(result.reusable, []);
});
