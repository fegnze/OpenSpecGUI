'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parse } = require('smol-toml');
const { plan, inspect } = require('../src/main/installed-codex-skill-shadow');

async function fixture(t) {
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skill-shadow-')));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const root = path.join(home, 'project');
    const profile = path.join(home, 'custom-codex');
    const shared = path.join(root, '.claude/skills/example/SKILL.md');
    await fs.mkdir(path.dirname(shared), { recursive: true });
    await fs.mkdir(path.join(root, '.agents'));
    await fs.mkdir(profile);
    await fs.writeFile(shared, 'shared Skill');
    await fs.symlink('../.claude/skills', path.join(root, '.agents/skills'));
    return { context: { home, root, env: { CODEX_HOME: profile } }, shared,
        source: path.join(root, '.agents/skills/example/SKILL.md'), configFile: path.join(profile, 'config.toml') };
}

test('同名 Skill 只按工作树内的规范路径禁用，解除时保留原配置和用户后续修改', async t => {
    const { context, shared, source, configFile } = await fixture(t);
    const original = 'model = "fixture"\r\n[[skills.config]]\r\nname = "other"\r\nenabled = false # retain';
    await fs.writeFile(configFile, original);
    const result = await plan({ ...context, source });
    assert.equal(result.shadow.source, shared);
    assert.equal(result.edits[0].path, configFile);
    assert.equal(Array.from(parse(result.edits[0].after).skills.config).length, 2);
    await fs.writeFile(configFile, result.edits[0].after);
    assert.equal(await inspect(context, result.shadow), '');
    assert.deepEqual((await plan({ ...context, source, previous: result.shadow })).edits, []);
    const withoutLaterEdit = await plan({ ...context, previous: result.shadow, remove: true });
    assert.equal(withoutLaterEdit.edits[0].after, original);

    const userRule = '\r\n[[skills.config]]\r\nname = "example"\r\nenabled = true';
    await fs.appendFile(configFile, userRule);
    assert.match(await inspect(context, result.shadow), /重新启用/);
    const withoutWorkbenchRule = await plan({ ...context, previous: result.shadow, remove: true });
    assert.equal(withoutWorkbenchRule.edits[0].after, original + '\r\n' + userRule);
    assert.equal(await fs.readFile(shared, 'utf8'), 'shared Skill');
});

test('无法隔离工作树或保留内联配置时报告冲突', async t => {
    const { context, source, configFile } = await fixture(t);
    const external = path.join(context.home, 'SKILL.md');
    await fs.writeFile(external, 'user Skill');
    const original = '[skills]\nconfig = [{name = "other", enabled = false}]\n';
    await fs.writeFile(configFile, original);
    await assert.rejects(plan({ ...context, source: external }), /当前工作树外/);
    await assert.rejects(plan({ ...context, source }), /无法安全追加/);
    assert.equal(await fs.readFile(configFile, 'utf8'), original);
});
