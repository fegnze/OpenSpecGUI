'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { normalizeMapping } = require('../src/main/feishu-recipient-mapping');

const exec = promisify(execFile);
const snapshotPath = 'src/capabilities/feishu-recipient-mapping.json';
const mappingFile = '/Users/apple/Software/WTC-Lark-project-OAuth/identities.json';
const readCommand = [
    'set -e',
    `mapping='${mappingFile}'`,
    'test -f "$mapping"',
    'test ! -L "$mapping"',
    'test "$(stat -f %Lp "$mapping")" = 600',
    'test "$(stat -f %u "$mapping")" = "$(id -u)"',
    'exec cat "$mapping"'
].join('\n');

async function fetchSnapshot({ run = exec, home = os.homedir(),
    host = process.env.OPENSPEC_GUI_RECIPIENT_SSH_HOST || 'build-machine-1' } = {}) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(host)) {
        throw new Error('飞书收件人映射的构建 SSH 别名无效');
    }
    let result;
    try {
        result = await run('/usr/bin/ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ClearAllForwardings=yes',
            '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=yes', '-o',
            'UserKnownHostsFile=' + path.join(home, '.ssh', 'known_hosts'), host, readCommand], {
            encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024
        });
    } catch {
        throw new Error('打包前无法读取绑定站点的飞书收件人映射，请检查构建机 SSH 访问和站点的私有映射文件');
    }
    try { return normalizeMapping(JSON.parse(result.stdout)); }
    catch { throw new Error('绑定站点的飞书收件人映射格式无效'); }
}

async function writeSnapshot(buildPath, snapshot) {
    const normalized = normalizeMapping(snapshot);
    await fs.writeFile(path.join(buildPath, snapshotPath), JSON.stringify(normalized) + '\n', { mode: 0o600, flag: 'wx' });
}

module.exports = { fetchSnapshot, writeSnapshot, snapshotPath };
