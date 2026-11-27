'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function installedDataPath(home = os.homedir()) {
    return process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', 'Agent Capabilities')
        : path.join(home, '.local', 'share', 'agent-capabilities');
}

function run() {
    const skill = path.dirname(__dirname);
    const root = fs.realpathSync(path.resolve(skill, '../../..'));
    const hostFolder = path.basename(path.resolve(skill, '../..'));
    const host = { '.claude': 'claude', '.codex': 'codex', '.agents': 'codex', '.dsh': 'dsh' }[hostFolder];
    const id = path.basename(skill);
    if (!host || id !== 'feishu-defect-agent') { throw new Error('Skill 的宿主入口无效'); }
    const key = createHash('sha256').update(root).digest('hex');
    const directory = path.join(installedDataPath(), 'agent-installations', key, host, id);
    const active = path.join(directory, 'active.json');
    if (fs.realpathSync(active) !== active) { throw new Error('独立能力记录路径已变化'); }
    const record = JSON.parse(fs.readFileSync(active, 'utf8'));
    if (record.root !== root || record.host !== host || record.id !== id || !/^[a-f0-9]{64}$/.test(record.revision)) {
        throw new Error('当前宿主的独立能力安装不可用');
    }
    const snapshot = path.join(directory, record.revision, 'snapshot.json');
    const runtime = path.join(path.dirname(snapshot), 'installed-capability-runtime.cjs');
    const result = spawnSync(record.node, [runtime, snapshot, '--defect', ...process.argv.slice(2)], { stdio: 'inherit' });
    if (result.error) { throw result.error; }
    process.exitCode = result.status ?? 1;
}

if (require.main === module) {
    try { run(); }
    catch (error) {
        process.stderr.write(String(error.message) + '\n');
        process.exitCode = 1;
    }
}

module.exports = { installedDataPath };
