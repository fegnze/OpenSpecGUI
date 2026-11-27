'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installDefectCli, isDefectCliInstalling, isDefectCliInstallFailed } = require('../src/main/defect-cli-install');
const { findCli } = require('../src/main/local-cli');

const result = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });

async function fixture(t, provider) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-install-test-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const preferred = path.join(home, '.nvm', 'versions', 'node', 'v22.1.0');
    const preferredBin = path.join(preferred, 'bin');
    const localBin = path.join(home, '.local', 'bin');
    await fs.mkdir(preferredBin, { recursive: true });
    const calls = [];
    const state = { npm: true, present: false, executable: false, permissionDenied: false, broken: false, destination: preferredBin };
    const cli = provider === 'feishu' ? 'lark-cli' : 'meegle';
    const options = {
        home,
        async find(name) {
            if ((name === 'npm' && state.npm) || (name === cli && state.present)) {
                return { file: path.join(name === 'npm' ? preferredBin : state.destination, name), dirs: [preferredBin, localBin] };
            }
            return null;
        },
        async execute(found, args, execution) {
            assert.equal(execution.home, home);
            calls.push({ executable: path.basename(found.file), args });
            if (args[0] === '--version') { return state.executable ? result(0, '1.0.0') : result(1); }
            if (args[0] === 'prefix') { return result(0, preferred + '\n'); }
            if (state.permissionDenied && args[3] === preferred) { return result(1, '', 'EACCES'); }
            state.present = true;
            state.executable = !state.broken;
            state.destination = path.join(args[3], 'bin');
            return result(0);
        }
    };
    return { home, preferred, calls, state, options };
}

test('同一工具点击两次共享安装，完成后验证真实 CLI 入口', async t => {
    const { options, calls, preferred } = await fixture(t, 'feishu');
    const first = installDefectCli('feishu', options);
    assert.equal(isDefectCliInstalling('feishu'), true);
    assert.equal(installDefectCli('feishu', options), first);
    assert.deepEqual(await first, { installed: true });
    assert.equal(isDefectCliInstalling('feishu'), false);
    assert.deepEqual(calls.map(call => [call.executable, call.args[0]]), [['npm', 'prefix'], ['npm', 'install'], ['lark-cli', '--version']]);
    assert.deepEqual(calls[1].args.slice(0, 4), ['install', '--global', '--prefix', preferred]);
    assert.equal(calls[1].args.at(-1), '@larksuite/cli');
    assert.deepEqual(await installDefectCli('feishu', options), { installed: false });
    assert.equal(calls.filter(call => call.args[0] === 'install').length, 1);
});

test('npm 安装目录实际无写权限时，仅重试用户目录', async t => {
    const { options, calls, state, preferred, home } = await fixture(t, 'meegle');
    state.permissionDenied = true;
    await installDefectCli('meegle', options);
    const installs = calls.filter(call => call.args[0] === 'install');
    assert.deepEqual(installs.map(call => call.args[3]), [preferred, path.join(home, '.local')]);
    assert.ok(installs.every(call => call.args.at(-1) === '@lark-project/meegle'));
});

test('npm 成功但包装脚本无法启动时保留可重试状态', async t => {
    const { options, state, home, calls } = await fixture(t, 'feishu');
    state.broken = true;
    await assert.rejects(installDefectCli('feishu', options), /无法启动/);
    assert.equal(isDefectCliInstallFailed('feishu'), true);
    assert.equal(isDefectCliInstalling('feishu'), false);
    state.broken = false;
    await installDefectCli('feishu', options);
    assert.equal(isDefectCliInstallFailed('feishu'), false);
    assert.equal(calls.filter(call => call.args[0] === 'install').at(-1).args[3], path.join(home, '.local'));
});

test('普通检查跳过缺少二进制的 npm 入口，用户安装目录优先', async t => {
    const { home } = await fixture(t, 'feishu');
    const baseBin = path.join(home, 'system', 'bin');
    const packageRoot = path.join(home, 'system', 'lib', 'node_modules', '@larksuite', 'cli');
    const wrapper = path.join(packageRoot, 'scripts', 'run.js');
    await fs.mkdir(baseBin, { recursive: true });
    await fs.mkdir(path.dirname(wrapper), { recursive: true });
    await fs.writeFile(wrapper, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    await fs.symlink(wrapper, path.join(baseBin, 'lark-cli'));
    const options = { home, baseDirs: [baseBin] };
    assert.equal(await findCli('lark-cli', options), null);
    assert.equal((await findCli('lark-cli', { ...options, allowIncomplete: true })).file, path.join(baseBin, 'lark-cli'));
    const local = path.join(home, '.local', 'bin', 'lark-cli');
    await fs.mkdir(path.dirname(local), { recursive: true });
    await fs.writeFile(local, '#!/bin/sh\nprintf test\n', { mode: 0o700 });
    assert.equal((await findCli('lark-cli', options)).file, local);
});

test('固定安装目标外的值不会启动 npm，缺失 npm 会提示安装 Node.js', async t => {
    const { options, calls, state } = await fixture(t, 'meegle');
    state.npm = false;
    await assert.rejects(installDefectCli('constructor', options), /不支持的安装目标/);
    await assert.rejects(installDefectCli('meegle', options), /Node\.js/);
    assert.deepEqual(calls, []);
});
