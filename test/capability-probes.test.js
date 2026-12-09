'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runProbe, resolveProbePath } = require('../src/main/capability-probes');

async function home(t) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-probes-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

const declaration = { id: 'sample-rule', version: '1.2.0' };
const hostInfo = { contextFile: '~/.codex/AGENTS.md' };

async function writeTool(dir, name, body) {
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    await fs.writeFile(file, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    return file;
}

test('block 探测核对区块和版本，且不修改文件', async t => {
    const homeDir = await home(t);
    const file = path.join(homeDir, '.codex', 'AGENTS.md');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const content = '# 我的规则\n\n<!-- agent-workbench:sample-rule:begin v=1.2.0 -->\n- 规则\n<!-- agent-workbench:sample-rule:end -->\n';
    await fs.writeFile(file, content);
    const before = await fs.stat(file);
    const check = { id: 'V1', probe: { type: 'block' } };
    const record = { capabilityVersion: '1.2.0' };
    assert.equal((await runProbe(check, { homeDir, hostInfo, declaration, record })).ok, true);
    const older = await runProbe(check, { homeDir, hostInfo, declaration, record: { capabilityVersion: '1.1.0' } });
    assert.equal(older.ok, false);
    assert.match(older.detail, /区块版本为 1\.2\.0/);
    assert.equal(await fs.readFile(file, 'utf8'), content);
    assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs);
    await fs.writeFile(file, '# 我的规则\n');
    const missing = await runProbe(check, { homeDir, hostInfo, declaration, record });
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /找不到区块 sample-rule/);
});

test('file-exists 探测使用预植入参数渲染路径', async t => {
    const homeDir = await home(t);
    await fs.mkdir(path.join(homeDir, '.agents', 'skills', 'openspec'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.agents', 'skills', 'openspec', 'SKILL.md'), 'x');
    const check = { id: 'V2', probe: { type: 'file-exists', path: '~/.agents/skills/{{skill}}/SKILL.md' } };
    assert.equal((await runProbe(check, { homeDir, declaration, params: { skill: 'openspec' } })).ok, true);
    assert.equal((await runProbe(check, { homeDir, declaration, params: { skill: 'missing' } })).ok, false);
});

test('越界路径被拒绝', async t => {
    const homeDir = await home(t);
    assert.throws(() => resolveProbePath('/etc/passwd', homeDir), /超出允许范围/);
    assert.throws(() => resolveProbePath('~/../outside', homeDir), /超出允许范围/);
    const result = await runProbe({ id: 'V3', probe: { type: 'file-exists', path: '/etc/hosts' } }, { homeDir, declaration });
    assert.equal(result.ok, false);
    assert.match(result.detail, /超出允许范围/);
});

test('command-version 读取版本并与预期比对', async t => {
    const homeDir = await home(t);
    const bin = path.join(homeDir, 'bin');
    await writeTool(bin, 'openspec', 'echo 2.2.0');
    const check = { id: 'V4', probe: { type: 'command-version', command: 'openspec', expect: '{{baselineVersion}}' } };
    const ok = await runProbe(check, { homeDir, declaration, params: { baselineVersion: '2.2.0' }, pathValue: bin });
    assert.deepEqual(ok, { id: 'V4', ok: true, detail: 'openspec 2.2.0' });
    const mismatch = await runProbe(check, { homeDir, declaration, params: { baselineVersion: '2.3.0' }, pathValue: bin });
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.detail, /应为 2\.3\.0/);
});

test('command-version 超时和不允许的命令', async t => {
    const homeDir = await home(t);
    const bin = path.join(homeDir, 'bin');
    await writeTool(bin, 'git', 'sleep 5');
    const slow = await runProbe({ id: 'V5', probe: { type: 'command-version', command: 'git', expect: '1.0.0' } },
        { homeDir, declaration, pathValue: bin, timeout: 200 });
    assert.equal(slow.ok, false);
    assert.match(slow.detail, /超时/);
    const denied = await runProbe({ id: 'V6', probe: { type: 'command-version', command: 'rm', expect: '1.0.0' } },
        { homeDir, declaration, pathValue: bin });
    assert.equal(denied.ok, false);
    assert.match(denied.detail, /不允许的探测命令/);
});
test('探测路径可引用宿主资料，版本期望为 * 时只要求输出版本号', async t => {
    const homeDir = await home(t);
    await fs.mkdir(path.join(homeDir, '.claude', 'skills', 'lark-doc'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.claude', 'skills', 'lark-doc', 'SKILL.md'), 'x');
    const check = { id: 'V7', probe: { type: 'file-exists', path: '{{host.skillsDir}}/lark-doc/SKILL.md' } };
    assert.equal((await runProbe(check, { homeDir, declaration, params: { host: { skillsDir: '~/.claude/skills' } } })).ok, true);
    assert.equal((await runProbe(check, { homeDir, declaration, params: { host: { skillsDir: '~/.agents/skills' } } })).ok, false);
    const bin = path.join(homeDir, 'bin');
    await writeTool(bin, 'lark-cli', 'echo lark-cli version 1.0.100');
    const any = await runProbe({ id: 'V8', probe: { type: 'command-version', command: 'lark-cli', expect: '*' } }, { homeDir, declaration, pathValue: bin });
    assert.deepEqual(any, { id: 'V8', ok: true, detail: 'lark-cli 1.0.100' });
});

test('mcp-server 只读探测支持三端配置与环境清单，不回显请求头或令牌', async t => {
    const homeDir = await home(t);
    const endpoint = 'https://slots-team-test-server-v0.me2zengame.com/social-server/mcp';
    const secretToken = 'super-secret-bearer-token-value';
    await fs.mkdir(path.join(homeDir, '.codex'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.codex', 'config.toml'),
        `[mcp_servers.cv-test1]\nurl = "${endpoint}"\nhttp_headers = { "Authorization" = "Bearer ${secretToken}" }\n`);
    await fs.writeFile(path.join(homeDir, '.claude.json'), JSON.stringify({
        mcpServers: { 'cv-test1': { type: 'http', url: endpoint, headers: { Authorization: 'Bearer ' + secretToken } } }
    }));
    await fs.mkdir(path.join(homeDir, '.dsh', 'profiles', 'desktop'), { recursive: true });
    await fs.writeFile(path.join(homeDir, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
        `- insert:\n    - id: agent-workbench-cv-test1\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: cv-test1\n        transport: streamable-http\n        url: ${endpoint}\n        headers:\n          Authorization: 'Bearer ${secretToken}'\n`);

    const check = { id: 'V1', probe: { type: 'mcp-server', serverName: '{{serverName}}', url: '{{endpoint}}' } };
    for (const [host, mcpConfig] of [
        ['codex', '~/.codex/config.toml'],
        ['claude', '~/.claude.json'],
        ['dsh', '~/.dsh/profiles/desktop/cordis.patch.yml']
    ]) {
        const res = await runProbe(check, {
            homeDir, host, hostInfo: { mcpConfig }, declaration, params: { serverName: 'cv-test1', endpoint }
        });
        assert.equal(res.ok, true, host + ': ' + res.detail);
        assert.ok(!res.detail.includes(secretToken), host + ' 不得泄露凭据');
    }

    const envCheck = { id: 'V2', probe: { type: 'mcp-server', fromEnvironments: true } };
    const envOk = await runProbe(envCheck, {
        homeDir, host: 'codex', hostInfo: { mcpConfig: '~/.codex/config.toml' }, declaration,
        environments: [{ id: 'cv-test1', enabled: true, mcp: 'cv-test1' }, { id: 'dh-test1', enabled: false, mcp: 'dh-test1' }]
    });
    assert.equal(envOk.ok, true);

    const missing = await runProbe(
        { id: 'V3', probe: { type: 'mcp-server', serverName: 'missing-mcp' } },
        { homeDir, host: 'claude', hostInfo: { mcpConfig: '~/.claude.json' }, declaration }
    );
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /找不到 MCP missing-mcp/);

    const wrongUrl = await runProbe(
        { id: 'V4', probe: { type: 'mcp-server', serverName: 'cv-test1', url: 'https://other.invalid/mcp' } },
        { homeDir, host: 'dsh', hostInfo: { mcpConfig: '~/.dsh/profiles/desktop/cordis.patch.yml' }, declaration }
    );
    assert.equal(wrongUrl.ok, false);
    assert.match(wrongUrl.detail, /地址为/);

    const escaped = await runProbe(
        { id: 'V5', probe: { type: 'mcp-server', serverName: 'cv-test1', file: '/etc/passwd' } },
        { homeDir, host: 'codex', hostInfo: { mcpConfig: '~/.codex/config.toml' }, declaration }
    );
    assert.equal(escaped.ok, false);
    assert.match(escaped.detail, /超出允许范围/);
});
