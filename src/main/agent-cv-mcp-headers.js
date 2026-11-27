'use strict';

const { findProject, capabilities } = require('./workbench-hook.cjs');
const { ENDPOINT } = require('./cv-mcp-connection');

function selection(userData, host, cwd) {
    const project = host === 'claude' && findProject(cwd, userData);
    const binding = project && capabilities(project, host, userData).find(item => item.id === 'cv-test1' && item.kind === 'mcp');
    if (!binding) { throw new Error('请在工作台为当前工作树和 Claude Code 启用 CV 测试一服 MCP'); }
    return { root: project.rootPath, host };
}

async function execute(userData, services, host, input, signal) {
    signal.throwIfAborted();
    const ctx = selection(userData, host, input?.cwd);
    const registered = await services.cvClaudeRegistration.status(ctx);
    if (!registered.configured) { throw new Error('请先在工作台接入 Claude Code'); }
    const headers = await services.get(ctx).cvConnection.authorizationHeaders();
    if (selection(userData, host, input.cwd).root !== ctx.root) {
        throw new Error('当前工作树已变化');
    }
    signal.throwIfAborted();
    return headers;
}

function fromHost(userData, host) {
    if (process.env.CLAUDE_CODE_MCP_SERVER_NAME !== 'cv-test1' || process.env.CLAUDE_CODE_MCP_SERVER_URL !== ENDPOINT) {
        throw new Error('Claude Code MCP 服务配置不匹配');
    }
    const cwd = process.cwd();
    selection(userData, host, cwd);
    return require('./document-tool-broker').invoke(userData, { service: 'cv-mcp-headers', host, input: { cwd } },
        { timeoutMs: 8500 });
}

module.exports = { execute, fromHost };
