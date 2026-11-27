'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const systemBins = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

/** Finder does not inherit a login shell. Never resolve tooling in the active project. */
async function findCli(name, { home = os.homedir(), baseDirs = systemBins, fallbackDirs = [], allowIncomplete = false, accept } = {}) {
    if (!['meegle', 'lark-cli', 'codex', 'claude', 'dsh', 'npm', 'node', 'openspec'].includes(name)) { throw new Error('不支持的命令行工具'); }
    const versions = path.join(home, '.nvm', 'versions', 'node');
    const entries = await fs.readdir(versions, { withFileTypes: true }).catch(() => []);
    const nvm = entries.filter(e => e.isDirectory() && /^v\d+\.\d+\.\d+$/.test(e.name))
        .map(e => e.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .map(v => path.join(versions, v, 'bin'));
    const userBin = path.join(home, '.local', 'bin');
    const defectTool = name === 'meegle' || name === 'lark-cli';
    const standardDirs = defectTool ? [userBin, ...baseDirs] : [...baseDirs, userBin];
    const dirs = name === 'dsh' ? fallbackDirs : [...standardDirs, path.join(home, '.volta', 'bin'), ...nvm, ...fallbackDirs];
    for (const dir of dirs) {
        const file = path.join(dir, name);
        try {
            if (!(await fs.stat(file)).isFile()) { continue; }
            await fs.access(file, constants.X_OK);
            if (name === 'lark-cli' && !allowIncomplete) {
                const launcher = await fs.realpath(file);
                const packageLauncher = path.join('node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
                // 官方 npm 入口在二进制缺失时会自行下载，发现过程只检查文件。
                if (launcher.endsWith(path.sep + packageLauncher)) {
                    const binary = path.join(path.dirname(launcher), '..', 'bin', 'lark-cli');
                    if (!(await fs.stat(binary)).isFile()) { continue; }
                    await fs.access(binary, constants.X_OK);
                }
            }
            if (accept && !await accept(file)) { continue; }
            return { file, dirs: [...new Set([dir, ...dirs, ...systemBins])] };
        } catch { /* Try the next installation. */ }
    }
    return null;
}

module.exports = { findCli };
