'use strict';

/**
 * 声明范围内的只读探测：block、file-exists、command-version。
 * 路径只能来自声明和宿主资料，并且必须位于用户主目录内；命令无 shell、带超时，只读取版本号。
 * 探测从不修改文件，也不做安装或修复。
 */

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { PROBE_COMMANDS, renderTemplate } = require('../core/capability-declaration');

const TIMEOUT = 5000;

function expandHome(value, homeDir) {
    if (value === '~') { return homeDir; }
    return value.startsWith('~/') ? path.join(homeDir, value.slice(2)) : value;
}

/** 解析探测路径；越界时抛出错误。 */
function resolveProbePath(value, homeDir) {
    const file = path.resolve(expandHome(String(value), homeDir));
    const root = path.resolve(homeDir);
    if (file !== root && !file.startsWith(root + path.sep)) { throw new Error('探测路径超出允许范围：' + value); }
    return file;
}

function blockPattern(blockId) {
    const id = blockId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('<!--\\s*agent-workbench:' + id + ':begin\\s+v=(\\d+\\.\\d+\\.\\d+)\\s*-->[\\s\\S]*?<!--\\s*agent-workbench:' + id + ':end\\s*-->');
}

async function commandDirs(homeDir, pathValue) {
    const dirs = String(pathValue || '').split(path.delimiter).filter(Boolean);
    try {
        const nvm = path.join(homeDir, '.nvm', 'versions', 'node');
        const versions = (await fs.readdir(nvm)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        dirs.push(...versions.map(version => path.join(nvm, version, 'bin')));
    } catch { /* 未安装 nvm */ }
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin');
    return [...new Set(dirs)];
}

async function findCommand(name, homeDir, pathValue) {
    for (const dir of await commandDirs(homeDir, pathValue)) {
        const file = path.join(dir, name);
        try { await fs.access(file, fs.constants.X_OK); return { file, dirs: [dir] }; } catch { /* 继续查找 */ }
    }
    return null;
}

function readVersion(file, dirs, timeout) {
    return new Promise(resolve => {
        const env = { PATH: [...dirs, '/usr/bin', '/bin'].join(path.delimiter), HOME: os.homedir(), CI: 'true',
            OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1' };
        execFile(file, ['--version'], { env, timeout, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) => {
            if (error) { resolve({ error: error.killed ? '读取版本超时' : '无法运行：' + error.message }); return; }
            const match = String(stdout).match(/\d+\.\d+\.\d+/);
            resolve(match ? { version: match[0] } : { error: '无法识别版本输出' });
        });
    });
}

/**
 * 运行一项探测。context: { homeDir, host, hostInfo, declaration, params, record, pathValue, timeout }。
 * 返回 { id, ok, detail }。
 */
async function runProbe(check, context) {
    const { homeDir = os.homedir(), hostInfo, declaration, params = {}, record, pathValue = process.env.PATH,
        timeout = TIMEOUT } = context;
    const probe = check.probe;
    const result = (ok, detail) => ({ id: check.id, ok, detail });
    try {
        if (probe.type === 'block') {
            const file = resolveProbePath(probe.file ? renderTemplate(probe.file, params) : hostInfo.contextFile, homeDir);
            const blockId = probe.blockId || declaration.id;
            let text;
            try { text = await fs.readFile(file, 'utf8'); } catch { return result(false, '找不到 ' + file); }
            const match = text.match(blockPattern(blockId));
            if (!match) { return result(false, file + ' 中找不到区块 ' + blockId); }
            const expected = record ? record.capabilityVersion : declaration.version;
            return match[1] === expected ? result(true, '区块版本 ' + match[1]) :
                result(false, '区块版本为 ' + match[1] + '，记录为 ' + expected);
        }
        if (probe.type === 'file-exists') {
            const file = resolveProbePath(renderTemplate(probe.path, params), homeDir);
            try { await fs.access(file); return result(true, file + ' 存在'); } catch { return result(false, '找不到 ' + file); }
        }
        if (probe.type === 'command-version') {
            if (!PROBE_COMMANDS.includes(probe.command)) { return result(false, '不允许的探测命令：' + probe.command); }
            const expect = renderTemplate(probe.expect, params);
            const command = await findCommand(probe.command, homeDir, pathValue);
            if (!command) { return result(false, '找不到 ' + probe.command); }
            const { version, error } = await readVersion(command.file, command.dirs, timeout);
            if (error) { return result(false, probe.command + ' ' + error); }
            return version === expect || expect === '*' ? result(true, probe.command + ' ' + version) :
                result(false, probe.command + ' 为 ' + version + '，应为 ' + expect);
        }
        return result(false, '不支持的探测类型：' + probe.type);
    } catch (error) {
        return result(false, error.message);
    }
}

module.exports = { runProbe, resolveProbePath, blockPattern, findCommand };