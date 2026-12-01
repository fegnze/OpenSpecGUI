'use strict';

/**
 * 用户级 Skills 目录中的飞书缺陷启动器：按当前工作目录所在的 Git 工作树和 Skill 所在宿主目录，
 * 找到 Agent Workbench 能力生成的独立安装并转发子命令。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

function installedDataPath(home = os.homedir()) {
    return process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Agent Capabilities')
        : path.join(home, '.local', 'share', 'agent-capabilities');
}

function run() {
    const skill = path.dirname(__dirname);
    const hostFolder = path.basename(path.dirname(path.dirname(skill)));
    const host = process.env.AGENT_WORKBENCH_HOST || { '.claude': 'claude', '.agents': 'codex', '.codex': 'codex' }[hostFolder];
    if (!host) { throw new Error('无法识别 Skill 所在的宿主'); }
    let root;
    try { root = fs.realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); }
    catch { throw new Error('请在已接入飞书缺陷的 Git 工作树中运行'); }
    const directory = path.join(installedDataPath(), 'agent-installations', createHash('sha256').update(root).digest('hex'), host, 'feishu-defect-agent');
    const record = JSON.parse(fs.readFileSync(path.join(directory, 'active.json'), 'utf8'));
    if (record.removed || record.root !== root || record.host !== host || !/^[a-f0-9]{64}$/.test(record.revision)) {
        throw new Error('当前工作树尚未为此宿主接入飞书缺陷，请在 Agent Workbench 同步能力');
    }
    const snapshot = path.join(directory, record.revision, 'snapshot.json');
    const runtime = path.join(path.dirname(snapshot), 'installed-capability-runtime.cjs');
    const result = spawnSync(record.node, [runtime, snapshot, '--defect', ...process.argv.slice(2)], { stdio: 'inherit' });
    if (result.error) { throw result.error; }
    process.exitCode = result.status ?? 1;
}

try { run(); }
catch (error) {
    process.stderr.write(String(error.message) + '\n');
    process.exitCode = 1;
}
