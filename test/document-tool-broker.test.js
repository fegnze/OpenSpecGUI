'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { listen } = require('../src/main/document-tool-broker');
const { callFeishuTool } = require('../src/main/feishu-document-tools');
const cvHeaders = require('../src/main/agent-cv-mcp-headers');
const { ENDPOINT } = require('../src/main/cv-mcp-connection');

test('宿主停止调用时，等待定位的文末批注不会继续提交', { timeout: 10000 }, async t => {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'document-tool-cancel-'));
    t.after(() => fs.rm(data, { recursive: true, force: true }));
    const entered = Promise.withResolvers();
    const done = Promise.withResolvers();
    const closed = Promise.withResolvers();
    let writes = 0;
    const driver = {
        withAccessToken: (_provider, operation) => operation({ accessToken: 'fixture', grantedScopes: ['docs:document.comment:create'] }),
        async request(_url, options) {
            if (options.method === 'POST') { writes++; return { data: { comment_id: 'fixture' } }; }
            entered.resolve();
            await closed.promise;
            return { data: { block: { block_type: 1, block_id: 'ExampleDoc123', children: ['ExampleBlock123'] } } };
        }
    };
    const server = await listen(data, async (_host, input, signal) => {
        signal.addEventListener('abort', closed.resolve, { once: true });
        try { return await callFeishuTool(driver, 'workbench_feishu_add_comment', input.arguments, signal); }
        finally { done.resolve(); }
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const socket = server.address();
    assert.equal(typeof socket, 'string');
    assert.equal((await fs.stat(path.dirname(socket))).mode & 0o777, 0o700);
    const request = http.request({ socketPath: socket, method: 'POST', path: '/call' });
    request.on('error', () => {});
    request.end(JSON.stringify({ host: 'dsh', input: { arguments: { document: 'ExampleDoc123', placement: 'document_end', text: '测试' } } }));
    await entered.promise;
    request.destroy();
    await done.promise;
    assert.equal(writes, 0);
});

test('Claude 动态请求头只对实际已绑定的工作树取凭据', { timeout: 10000 }, async t => {
    const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-claude-headers-')));
    const registered = new Set();
    const server = await listen(data, async (host, input, signal, service) => {
        assert.equal(service, 'cv-mcp-headers');
        return cvHeaders.execute(data, {
            cvClaudeRegistration: { status: async ctx => ({ configured: registered.has(ctx.root) }) },
            get: ctx => ({ cvConnection: { authorizationHeaders: async () => ({
                Authorization: 'Bearer fixture-' + path.basename(ctx.root)
            }) } })
        }, host, input, signal);
    });
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(data, { recursive: true, force: true });
    });
    const [first, second] = ['first', 'second'].map(name => path.join(data, name));
    await fs.mkdir(path.join(first, 'openspec'), { recursive: true });
    await fs.mkdir(path.join(second, 'openspec'), { recursive: true });
    const projects = { version: 1, projects: [{ rootPath: first, id: 'first' }, { rootPath: second, id: 'second' }] };
    await fs.writeFile(path.join(data, 'projects.json'), JSON.stringify(projects));
    await fs.mkdir(path.join(data, 'capabilities'));
    const registry = path.join(data, 'capabilities', 'registry.json');
    const id = 'cv-test1';
    const version = '1.0.0';
    const record = { id, kind: 'mcp', versions: [{ version, digest: 'a'.repeat(64), builtin: true }] };
    const store = bindings => fs.writeFile(registry, JSON.stringify({ schema: 2, records: [record], bindings }));
    await store([{ id, version, root: first, host: 'claude' }, { id, version, root: second, host: 'codex' }]);
    const env = { ...process.env, OPENSPEC_GUI_HOOK_USER_DATA: data,
        CLAUDE_CODE_MCP_SERVER_NAME: id, CLAUDE_CODE_MCP_SERVER_URL: ENDPOINT };
    const helper = (cwd, host = 'claude', overrides) => exec(process.execPath,
        [require.resolve('../src/main/workbench-hook.cjs'), '--cv-headers', host], { cwd, env: { ...env, ...overrides } });
    const read = async cwd => JSON.parse((await helper(cwd)).stdout);
    const denied = error => error.code === 1 && error.stdout === '' && /未取得授权/.test(error.stderr);
    await assert.rejects(helper(first), denied);
    registered.add(first);
    assert.deepEqual(await read(path.join(first, 'openspec')), { Authorization: 'Bearer fixture-first' });
    await assert.rejects(helper(second), denied);
    await assert.rejects(helper(first, 'codex'), denied);
    await assert.rejects(helper(first, 'claude', { CLAUDE_CODE_MCP_SERVER_URL: 'https://example.test' }), denied);
    await store([{ id, version, root: second, host: 'claude' }]);
    await assert.rejects(helper(first), denied);
    await assert.rejects(helper(second), denied);
    registered.add(second);
    assert.deepEqual(await read(second), { Authorization: 'Bearer fixture-second' });
});
