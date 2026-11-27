'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { AgentInstallation } = require('../src/main/agent-installation');
const { CapabilityRegistry } = require('../src/main/capability-registry');
const { RuleUpdates } = require('../src/main/rule-updates');

test('基础规范自动更新只处理现有接入的较新版本，失败后可以重试', async t => {
    const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rule-updates-')));
    t.after(() => fs.rm(temporary, { recursive: true, force: true }));
    const project = { id: 'rule-project', rootPath: path.join(temporary, 'project') };
    const catalogRoot = path.join(temporary, 'catalog');
    const userDataPath = path.join(temporary, 'data');
    await Promise.all([fs.mkdir(project.rootPath), fs.mkdir(catalogRoot)]);
    const rule = { id: 'sample-rule', kind: 'rule', name: 'Sample Rule', source: 'rule.md', origin: 'Fixture' };
    const unopened = { ...rule, id: 'unopened-rule' };
    async function release(version, content) {
        await fs.writeFile(path.join(catalogRoot, 'rule.md'), content);
        await fs.writeFile(path.join(catalogRoot, 'catalog.json'), JSON.stringify(
            [rule, unopened].map(entry => ({ ...entry, version }))));
    }
    const capabilities = new CapabilityRegistry({ userDataPath, catalogRoot, getActive: () => project });
    let status = 'available';
    const installations = new AgentInstallation({
        home: temporary, userDataPath, installDataPath: path.join(temporary, 'installed'), capabilities,
        hosts: { inspectCapabilityHost: async () => ({ status, version: '1.0.0' }) }
    });
    const updates = new RuleUpdates();
    const request = { projectId: project.id, host: 'codex', capabilityId: rule.id };
    const document = path.join(project.rootPath, 'AGENTS.md');
    const inspect = async capabilityId => updates.annotate(
        await installations.inspect({ ...request, capabilityId })).entries[0];

    await release('1.0.0', '# Sample Rule\n\nFirst revision.\n');
    await assert.rejects(installations.preview({ ...request, action: 'update', automatic: true }),
        /当前接入没有可自动应用的基础规范更新/);
    const plan = await installations.preview({ ...request, action: 'install' });
    await installations.apply({ projectId: project.id, planId: plan.id });
    const original = await fs.readFile(document, 'utf8');
    assert.match(original, /First revision/);

    await release('2.0.0', '# Sample Rule\n\nSecond revision.\n');
    status = 'not-installed';
    await updates.update(project, installations);
    assert.equal(await fs.readFile(document, 'utf8'), original);
    const failed = await inspect(rule.id);
    assert.equal(failed.installedVersion, '1.0.0');
    assert.match(failed.automaticUpdateFailure, /安装或更新目标宿主/);

    status = 'available';
    await updates.update(project, installations);
    assert.match(await fs.readFile(document, 'utf8'), /Second revision/);
    assert.equal((await inspect(rule.id)).installedVersion, '2.0.0');
    assert.equal((await inspect(rule.id)).automaticUpdateFailure, undefined);
    assert.equal((await inspect(unopened.id)).installedVersion, null);
    assert.equal((await installations.inspect({ ...request, host: 'claude' })).entries[0].installedVersion, null);

    await release('1.0.0', '# Sample Rule\n\nFirst revision.\n');
    await updates.update(project, installations);
    assert.equal((await inspect(rule.id)).installedVersion, '2.0.0');
    assert.match(await fs.readFile(document, 'utf8'), /Second revision/);
});
