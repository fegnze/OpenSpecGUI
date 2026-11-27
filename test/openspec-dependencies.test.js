'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { OpenSpecDependencies } = require('../src/main/openspec-dependencies');

const packageName = '@fission-ai/openspec';
const baseline = { packageName, version: '2.2.0', node: '>=22.20.0', tools: ['claude', 'codex', 'dsh'],
    skills: ['openspec', 'openspec-propose'] };
const response = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });

async function repository(root, { declared = null, locked = declared, initialized = true } = {}) {
    await fs.mkdir(path.join(root, 'openspec'), { recursive: true });
    if (initialized) { await fs.writeFile(path.join(root, 'openspec', 'config.yaml'), 'schema: spec-driven\n'); }
    const devDependencies = declared ? { [packageName]: declared } : {};
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ devDependencies }));
    if (locked) {
        const packages = { '': { devDependencies },
            ['node_modules/' + packageName]: { version: locked, engines: { node: '>=20.19.0' } } };
        await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
    }
    return root;
}

async function installSkills(home, version, names = baseline.skills) {
    const skills = {};
    for (const name of names) {
        await fs.mkdir(path.join(home, '.agents', 'skills', name), { recursive: true });
        await fs.writeFile(path.join(home, '.agents', 'skills', name, 'SKILL.md'), '---\nname: ' + name + '\n---\n');
        skills[name] = { source: 'Fission-AI/OpenSpec', ref: 'v' + version };
    }
    await fs.writeFile(path.join(home, '.agents', '.skill-lock.json'), JSON.stringify({ version: 3, skills }));
    if (await fs.access(path.join(home, '.claude')).then(() => true, () => false)) {
        await fs.mkdir(path.join(home, '.claude', 'skills'), { recursive: true });
        await fs.rm(path.join(home, '.claude', 'skills', 'openspec'), { force: true });
        await fs.symlink(path.join(home, '.agents', 'skills', 'openspec'), path.join(home, '.claude', 'skills', 'openspec'));
    }
}

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-openspec-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    await fs.mkdir(path.join(home, '.claude'));
    const root = await repository(path.join(home, 'project'));
    const prefix = path.join(home, 'preferred');
    const bin = path.join(prefix, 'bin');
    const userBin = path.join(home, '.local', 'bin');
    const executables = new Map([[path.join(bin, 'node'), 'v22.23.5'], [path.join(bin, 'npm'), '10.9.4']]);
    const state = { prefix, deny: false, fail: false, skillFail: false, beforeInstall: async () => {} };
    const calls = [];
    const create = (dirs = [bin, userBin]) => new OpenSpecDependencies({
        home, baseline, pathValue: dirs.join(path.delimiter),
        async find(name, { baseDirs, fallbackDirs, accept }) {
            const dirs = [...new Set([...baseDirs, userBin, bin, ...fallbackDirs])];
            for (const dir of dirs) {
                const file = path.join(dir, name);
                if (executables.has(file) && await accept(file)) { return { file, dirs: [dir, ...dirs] }; }
            }
            return null;
        },
        async execute(cli, args, { home: executionHome, signal, cwd }) {
            assert.equal(executionHome, home);
            calls.push({ cli, args, cwd });
            if (signal.aborted) { return response(1); }
            if (args[0] === '--version') {
                const version = executables.get(cli.file);
                assert.ok(version);
                if (path.basename(cli.file) === 'openspec' && !cli.dirs.includes(bin)) { return response(127); }
                return response(0, version + '\n');
            }
            if (args[0] === 'prefix') { return response(0, state.prefix + '\n'); }
            if (args[0] === 'init') {
                assert.equal(path.basename(cli.file), 'openspec');
                assert.ok(cli.dirs.includes(bin), 'openspec 需要能找到 Node');
                if (state.skillFail) { return response(1, '', 'skills failed'); }
                await installSkills(home, executables.get(cli.file));
                if (args.includes('--force')) {
                    for (const name of await fs.readdir(path.join(cwd, '.claude', 'skills')).catch(() => [])) {
                        if (name.startsWith('openspec')) { await fs.rm(path.join(cwd, '.claude', 'skills', name), { recursive: true }); }
                    }
                    await fs.rm(path.join(cwd, '.claude', 'commands', 'opsx'), { recursive: true, force: true });
                }
                await fs.mkdir(path.join(cwd, 'openspec'), { recursive: true });
                await fs.writeFile(path.join(cwd, 'openspec', 'config.yaml'), 'schema: spec-driven\n', { flag: 'a' });
                return response(0);
            }
            if (args[0] === 'uninstall') {
                assert.deepEqual(args, ['uninstall', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', packageName]);
                const file = path.join(cwd, 'package.json');
                const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
                delete manifest.devDependencies[packageName];
                await fs.writeFile(file, JSON.stringify(manifest));
                await fs.rm(path.join(cwd, 'package-lock.json'));
                return response(0);
            }
            assert.equal(args[0], 'install');
            await state.beforeInstall(args);
            if (state.deny && args[3] === prefix) { return response(1, '', 'EACCES'); }
            if (state.fail) { return response(1, '', 'ECONNREFUSED'); }
            executables.set(path.join(args[3], 'bin', 'openspec'), args.at(-1).split('@').at(-1));
            return response(0);
        }
    });
    return { home, root, prefix, bin, userBin, executables, state, calls, create };
}

const npmInstalls = calls => calls.filter(({ args }) => args[0] === 'install').map(({ args }) => args);
const skillInstalls = calls => calls.filter(({ args }) => args[0] === 'init');

test('项目锁定旧版或自带 Skills 时生成迁移计划，确认后一键迁移到全局接入', async t => {
    const { home, root, bin, executables, calls, create } = await fixture(t);
    const managed = await create().check({ root });
    assert.equal(managed.version, '2.2.0');
    assert.deepEqual(managed.project, { status: 'managed', version: null, files: [] });
    assert.equal(managed.projectCli, null);
    assert.equal(managed.repoPlan, null);
    assert.equal(managed.skills.status, 'missing');

    const legacy = await repository(path.join(home, 'legacy'), { declared: '1.8.0' });
    await fs.mkdir(path.join(legacy, '.claude', 'skills', 'openspec-propose'), { recursive: true });
    await fs.mkdir(path.join(legacy, '.claude', 'skills', 'project-skill'), { recursive: true });
    await fs.mkdir(path.join(legacy, '.claude', 'commands', 'opsx'), { recursive: true });
    await fs.mkdir(path.join(legacy, '.agents'));
    await fs.symlink('../.claude/skills', path.join(legacy, '.agents', 'skills'));
    const stale = path.join(legacy, 'node_modules', packageName);
    await fs.mkdir(path.join(stale, 'bin'), { recursive: true });
    await fs.writeFile(path.join(stale, 'package.json'), JSON.stringify({ version: '1.8.0' }));
    await fs.writeFile(path.join(stale, 'bin', 'openspec.js'), '', { mode: 0o700 });
    await fs.mkdir(path.join(legacy, 'node_modules', '.bin'));
    await fs.symlink('../' + packageName + '/bin/openspec.js', path.join(legacy, 'node_modules', '.bin', 'openspec'));
    executables.set(path.join(bin, 'openspec'), '2.2.0');
    const service = create();
    const before = await service.check({ root: legacy });
    assert.deepEqual(before.project, { status: 'legacy', version: '1.8.0', files: ['.claude/commands/opsx', '.claude/skills/openspec-propose'] });
    assert.equal(before.action, 'migrate');
    assert.equal(before.canInstall, true);
    assert.equal(before.repoPlan.changes.length, 3);
    assert.match(before.repoPlan.changes[2].text, /package-lock\.json/);

    const unconfirmed = await service.install({ root: legacy });
    assert.equal(unconfirmed.confirmRequired, true);
    const stalePlan = await service.install({ root: legacy, plan: 'b'.repeat(64) });
    assert.match(stalePlan.message, /重新确认/);
    assert.equal(skillInstalls(calls).length + calls.filter(({ args }) => args[0] === 'uninstall').length, 0);

    const migrated = await service.install({ root: legacy, plan: before.repoPlan.fingerprint });
    assert.equal(migrated.ready, true, migrated.message);
    assert.equal(migrated.repoChanged, true);
    assert.deepEqual(migrated.project, { status: 'managed', version: null, files: [] });
    assert.ok(skillInstalls(calls)[0].args.includes('--force'));
    assert.equal(skillInstalls(calls)[0].cwd, await fs.realpath(legacy));
    assert.deepEqual(await fs.readdir(path.join(legacy, '.claude', 'skills')), ['project-skill']);
    await assert.rejects(fs.access(stale), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(legacy, 'node_modules', '.bin', 'openspec')), { code: 'ENOENT' });
    const again = await service.check({ root: legacy });
    assert.equal(again.repoPlan, null);
    assert.equal(again.canInstall, false);
    // 一键操作之外的项目特有残留，交给成员的 Agent 处理。
    assert.match(before.agentPrompt, new RegExp(legacy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(before.agentPrompt, /锁定 1\.8\.0/);
    assert.match(before.agentPrompt, /\.claude\/commands\/opsx/);
    assert.match(before.agentPrompt, /openspec init --scope global --tools claude,codex,dsh --force/);
    assert.ok(before.agentPrompt.length <= 8192);
    assert.match(migrated.agentPrompt, /已改用全局接入/);
});

test('仓库内 CLI 仅在锁定时单独报告，禁止从项目 PATH 别名解析工具', async t => {
    const { home, root, bin, executables, calls, create } = await fixture(t);
    await repository(root, { declared: '1.8.0' });
    const packageDir = path.join(root, 'node_modules', packageName);
    const projectBin = path.join(root, 'node_modules', '.bin');
    await fs.mkdir(packageDir, { recursive: true });
    await fs.mkdir(projectBin, { recursive: true });
    await fs.writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ version: '1.8.0' }));
    await fs.writeFile(path.join(packageDir, 'openspec'), '', { mode: 0o700 });
    await fs.symlink(path.join(packageDir, 'openspec'), path.join(projectBin, 'openspec'));
    const alias = path.join(home, 'project-path');
    await fs.symlink(projectBin, alias);
    executables.set(path.join(alias, 'openspec'), '2.2.0');
    const checked = await create([alias, projectBin, bin]).check({ root });
    assert.deepEqual(checked.projectCli, { status: 'ready', version: '1.8.0' });
    assert.equal(checked.cli.status, 'missing');
    assert.equal(checked.ready, false);
    assert.equal(checked.canInstall, true, '迁移前仍可先安装基线 CLI');
    assert.ok(calls.every(({ cli }) => !cli.dirs.includes(alias) && !cli.dirs.includes(projectBin)));
});

test('一键安装覆盖 PATH 中旧 CLI，在项目内安装全局 Skills 并复查', async t => {
    const { root, prefix, bin, executables, calls, create } = await fixture(t);
    executables.set(path.join(bin, 'openspec'), '1.8.0');
    const service = create();
    const before = await service.check({ root });
    assert.equal(before.cli.status, 'mismatch');
    assert.equal(before.node.required, '>=22.20.0');
    assert.match(before.message, /团队基线 2\.2\.0/);
    const after = await service.install({ root });
    assert.equal(after.ready, true, after.message);
    assert.equal(after.canInstall, false);
    assert.deepEqual(after.cli, { status: 'ready', version: '2.2.0', path: path.join(bin, 'openspec') });
    assert.deepEqual(after.skills, { status: 'ready', version: '2.2.0' });
    await service.install({ root });
    assert.deepEqual(npmInstalls(calls), [
        ['install', '--global', '--prefix', prefix, '--registry=https://registry.npmjs.org/', '--ignore-scripts',
            '--engine-strict', '--no-audit', '--no-fund', packageName + '@2.2.0']
    ]);
    const skills = skillInstalls(calls);
    assert.equal(skills.length, 1);
    assert.deepEqual(skills[0].args, ['init', '--scope', 'global', '--tools', 'claude,codex,dsh', '--no-animation']);
    assert.equal(after.action, 'install');
    assert.equal(skills[0].cwd, await fs.realpath(root));
});

test('全局 Skills 版本不符或缺少 Claude 链接时只重装 Skills，失败可重试', async t => {
    const { home, root, bin, executables, state, calls, create } = await fixture(t);
    executables.set(path.join(bin, 'openspec'), '2.2.0');
    await installSkills(home, '2.1.1');
    const service = create();
    const outdated = await service.check({ root });
    assert.deepEqual(outdated.skills, { status: 'mismatch', version: '2.1.1' });
    assert.equal(outdated.action, 'upgrade');
    state.skillFail = true;
    const failed = await service.install({ root });
    assert.equal(failed.installFailed, true);
    assert.match(failed.message, /skills failed/);
    assert.equal(failed.canInstall, true);
    state.skillFail = false;
    assert.equal((await service.install({ root })).ready, true);
    await fs.rm(path.join(home, '.claude', 'skills', 'openspec'));
    assert.equal((await service.check({ root })).skills.status, 'incomplete');
    assert.equal(npmInstalls(calls).length, 0);
    const missingConfig = await repository(path.join(home, 'uninitialized'), { initialized: false });
    const uninitialized = await service.check({ root: missingConfig });
    assert.equal(uninitialized.ready, false);
    assert.equal(uninitialized.action, 'init');
    assert.equal(uninitialized.canInstall, true);
    const initialized = await service.install({ root: missingConfig, plan: uninitialized.repoPlan.fingerprint });
    assert.equal(initialized.ready, true);
    assert.ok(!skillInstalls(calls).at(-1).args.includes('--force'));
    await fs.access(path.join(missingConfig, 'openspec', 'config.yaml'));
});

test('权限回退后正确识别不在生效 PATH 的 CLI', async t => {
    const { home, root, prefix, bin, userBin, state, calls, create } = await fixture(t);
    state.deny = true;
    const service = create([bin]);
    const checked = await service.install({ root });
    assert.equal(checked.ready, false);
    assert.equal(checked.canInstall, false);
    assert.equal(checked.cli.status, 'path-required');
    assert.ok(checked.message.includes(userBin));
    assert.deepEqual(calls.filter(({ args }) => args[0] === 'install').map(({ args }) => args[3]), [
        prefix, path.join(home, '.local')
    ]);
    const fixed = await create().check({ root });
    assert.equal(fixed.cli.status, 'ready');
    assert.equal(fixed.skills.status, 'missing');
    assert.equal((await create().install({ root })).ready, true);
    assert.equal(npmInstalls(calls).length, 2, 'PATH 修复后只补装 Skills');
});

test('使用已发现的 Node 探测自定义 npm 前缀中的 CLI', async t => {
    const { home, root, bin, executables, state, create } = await fixture(t);
    const customPrefix = path.join(home, 'custom');
    state.prefix = customPrefix;
    const alternate = path.join(customPrefix, 'bin', 'openspec');
    const service = create([]);
    assert.equal((await service.check({ root })).cli.status, 'missing');
    assert.equal((await service.install({ root })).cli.status, 'path-required');
    assert.equal(executables.get(alternate), '2.2.0');
    const fixed = create([path.dirname(alternate), bin]);
    assert.equal((await fixed.check({ root })).cli.status, 'ready');
    assert.equal((await fixed.install({ root })).ready, true);
});

test('项目内安装前缀包括用户前缀的符号链接均被禁止', async t => {
    const { home, root, state, calls, create } = await fixture(t);
    state.prefix = path.join(root, 'prefix');
    await fs.symlink(root, path.join(home, '.local'));
    const snapshot = await create().install({ root });
    assert.equal(snapshot.canInstall, false);
    assert.match(snapshot.message, /未找到项目目录之外/);
    assert.ok(!calls.some(({ args }) => args[0] === 'install'));
});

test('缺少 npm 或 Node 版本不符时给出可执行前置要求', async t => {
    const { root, bin, executables, create } = await fixture(t);
    const service = create();
    executables.delete(path.join(bin, 'npm'));
    const noNpm = await service.install({ root });
    assert.equal(noNpm.npm.status, 'missing');
    assert.match(noNpm.message, /修复 npm/);
    assert.equal(noNpm.canInstall, false);
    executables.set(path.join(bin, 'node'), '18.0.0');
    const oldNode = await service.install({ root });
    assert.equal(oldNode.node.status, 'mismatch');
    assert.match(oldNode.message, />=22\.20\.0/);
});

test('同项目合并请求、不同项目串行安装，失败后可重新检查及重试', async t => {
    const { home, root, state, calls, create } = await fixture(t);
    const other = await repository(path.join(home, 'other'));
    const service = create();
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    state.beforeInstall = async () => { started.resolve(); await gate.promise; };
    const first = service.install({ root });
    assert.equal(first, service.install({ root }));
    const second = service.install({ root: other });
    await started.promise;
    assert.equal((await service.check({ root: other })).installing, true);
    assert.equal(npmInstalls(calls).length, 1);
    gate.resolve();
    assert.equal((await first).ready, true);
    assert.equal((await second).ready, true);
    assert.equal(npmInstalls(calls).length, 1, '第二个项目复用已安装的基线');
    state.beforeInstall = async () => {};
    state.fail = true;
    const fresh = await fixture(t);
    fresh.state.fail = true;
    const failed = await fresh.create().install({ root: fresh.root });
    assert.equal(failed.installFailed, true);
    assert.equal(failed.installing, false);
    assert.equal(failed.canInstall, true);
    fresh.state.fail = false;
    assert.equal((await fresh.create().install({ root: fresh.root })).ready, true);
});
