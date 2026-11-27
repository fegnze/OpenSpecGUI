'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CvClaudeRegistration } = require('../src/main/cv-claude-registration');
const { ENDPOINT } = require('../src/main/cv-mcp-connection');

async function fixture(t) {
    const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-cv-registration-')));
    t.after(() => fs.rm(temporary, { recursive: true, force: true }));
    const home = path.join(temporary, 'home');
    const config = path.join(temporary, 'claude settings');
    const root = path.join(temporary, 'repository');
    const linkedRoot = path.join(temporary, 'linked worktree');
    const bin = path.join(temporary, 'bin');
    await Promise.all([home, config, root, bin].map(directory => fs.mkdir(directory)));
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'fixture');
    git('worktree', 'add', '-qb', 'linked', linkedRoot);
    const file = path.join(config, '.claude.json');
    const fakeCli = `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
const args = process.argv.slice(2);
if (args[0] === '--version') {
    const versionFile = path.join(path.dirname(file), 'version.txt');
    const version = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8') : '2.1.327 (Claude Code)';
    process.stdout.write(version + '\\n');
    process.exit(0);
}
const owner = ${JSON.stringify(root)};
const worktrees = [owner, ${JSON.stringify(linkedRoot)}];
assert.ok(worktrees.includes(process.cwd()));
if (fs.existsSync(path.join(path.dirname(file), 'fail'))) { process.exit(1); }
const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
const servers = settings.projects[owner].mcpServers;
if (args[1] === 'add-json') {
    assert.deepEqual(args, ['mcp', 'add-json', '--scope', 'local', 'cv-test1', '-']);
    assert.equal(servers['cv-test1'], undefined);
    servers['cv-test1'] = JSON.parse(fs.readFileSync(0, 'utf8'));
} else {
    assert.deepEqual(args, ['mcp', 'remove', '--scope', 'local', 'cv-test1']);
    delete servers['cv-test1'];
}
fs.writeFileSync(file, JSON.stringify(settings));
fs.appendFileSync(path.join(path.dirname(file), 'calls.log'), args[1] + '\\n');
`;
    const executable = path.join(bin, 'claude');
    await fs.writeFile(executable, fakeCli, { mode: 0o700 });
    const other = { type: 'stdio', command: 'fixture-tool' };
    const original = { ignored: true, projects: { [root]: { mcpServers: { other } } } };
    await fs.writeFile(file, JSON.stringify(original));
    const userDataPath = path.join(temporary, "workbench's data");
    const service = new CvClaudeRegistration({ userDataPath, home, env: { CLAUDE_CONFIG_DIR: config }, baseDirs: [bin] });
    return { config, executable, file, service, original, main: { root }, linked: { root: linkedRoot },
        settings: async () => JSON.parse(await fs.readFile(file, 'utf8')),
        calls: async () => (await fs.readFile(path.join(config, 'calls.log'), 'utf8')).trim().split('\n') };
}

test('按工作树记录一键接入，保留同一仓库的其他绑定和用户配置', async t => {
    const { service, main, linked, settings, original, calls } = await fixture(t);
    assert.equal((await service.status(main)).state, 'missing');
    assert.equal((await service.install(main)).state, 'configured');
    assert.equal((await service.install(main)).state, 'configured');
    const entry = (await settings()).projects[main.root].mcpServers['cv-test1'];
    assert.deepEqual(entry, { type: 'http', url: ENDPOINT,
        headersHelper: "'" + service.launcher.file.replace(/'/g, "'\\''") + "' --cv-headers claude" });
    assert.equal((await service.status(linked)).state, 'missing');
    assert.equal((await service.install(linked)).state, 'configured');
    assert.equal((await service.remove(main)).state, 'missing');
    assert.equal((await service.status(linked)).state, 'configured');
    assert.deepEqual(await calls(), ['add-json']);
    assert.deepEqual((await settings()).projects[main.root].mcpServers.other, original.projects[main.root].mcpServers.other);
    assert.equal((await service.remove(linked)).state, 'missing');
    assert.deepEqual(await settings(), original);
    assert.deepEqual(await calls(), ['add-json', 'remove']);
});

test('登记失败可重试，保留已有同名配置并恢复丢失的工作台入口', async t => {
    const { config, file, service, main, original, settings, calls } = await fixture(t);
    const conflicting = structuredClone(original);
    conflicting.projects[main.root].mcpServers['cv-test1'] = { type: 'http', url: 'https://example.invalid/mcp' };
    await fs.writeFile(file, JSON.stringify(conflicting));
    assert.equal((await service.status(main)).state, 'conflict');
    await assert.rejects(service.install(main), /同名 MCP/);
    await service.remove(main);
    assert.deepEqual(await settings(), conflicting);
    await fs.writeFile(file, JSON.stringify(original));
    await assert.rejects(service.install(main, async () => { throw new Error('绑定已变化'); }), /绑定已变化/);
    const fail = path.join(config, 'fail');
    await fs.writeFile(fail, '');
    await assert.rejects(service.install(main), /未完成 MCP 登记/);
    assert.equal((await service.status(main)).state, 'missing');
    await fs.unlink(fail);
    await service.install(main);
    await fs.unlink(service.launcher.file);
    assert.equal((await service.status(main)).state, 'missing');
    assert.equal((await service.install(main)).state, 'configured');
    assert.deepEqual(await calls(), ['add-json']);
});

test('CLI 缺失时允许解除本机引用，保留未经当前项目登记的 MCP 配置', async t => {
    const { service, main, linked, settings, calls, executable } = await fixture(t);
    assert.equal((await service.install(main)).state, 'configured');
    const registered = await settings();
    assert.equal((await service.remove(linked)).state, 'missing');
    assert.deepEqual(await settings(), registered);
    const hidden = executable + '.disabled';
    await fs.rename(executable, hidden);
    assert.equal((await service.status(main)).state, 'unavailable');
    assert.equal((await service.remove(main)).state, 'unavailable');
    await assert.rejects(service.install(main), { code: 'CV_CLAUDE_REGISTRATION_ERROR' });
    await fs.rename(hidden, executable);
    assert.equal((await service.status(main)).state, 'missing');
    await service.remove(main);
    assert.deepEqual(await settings(), registered);
    assert.deepEqual(await calls(), ['add-json']);
    assert.equal((await service.install(main)).state, 'configured');
});

test('一键接入在旧版 Claude Code 上提示更新且保留现有配置', async t => {
    const { service, main, config, settings, original, calls } = await fixture(t);
    const versionFile = path.join(config, 'version.txt');
    await fs.writeFile(versionFile, '2.1.84 (Claude Code)');
    assert.equal((await service.status(main)).state, 'missing');
    await assert.rejects(service.install(main), /更新到 2\.1\.85 或更高版本/);
    assert.deepEqual(await settings(), original);
    assert.equal(await service.launcher.state(), 'missing');
    await fs.writeFile(versionFile, '无法识别的测试输出');
    await assert.rejects(service.install(main), /无法检测 Claude Code 版本/);
    await fs.writeFile(versionFile, '2.1.85 (Claude Code)');
    assert.equal((await service.install(main)).state, 'configured');
    assert.deepEqual(await calls(), ['add-json']);
});
