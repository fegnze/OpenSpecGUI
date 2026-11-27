'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { DshRegistration, inspectDshPatch, planDshPatch } = require('./dsh-registration');
const { pluginPath, desktopPatchPath, installedEntry } = require('./dsh-host-adapter');
const { readTarget } = require('./installed-capability-files');

const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const digest = text => createHash('sha256').update(text).digest('hex');
const receiptPath = launcher => path.join(path.dirname(launcher), 'bridge.json');

async function supportFiles(userDataPath, node, scope, legacyUserDataPath) {
    const directory = path.join(userDataPath, 'agent-installations', scope + '-host');
    const launcher = path.join(directory, 'workbench-' + scope);
    const dispatcher = path.join(directory, 'installed-dsh-bridge.cjs');
    const legacy = scope === 'dsh' && legacyUserDataPath
        ? path.join(legacyUserDataPath, 'host-integration', 'bin', 'workbench-hook') : '';
    const materials = [
        ...(scope === 'dsh' ? [['index.mjs', pluginPath]] : []),
        ['installed-dsh-bridge.cjs', path.join(__dirname, 'installed-dsh-bridge.cjs')],
        ['installed-defect-startup.cjs', path.join(__dirname, 'installed-defect-startup.cjs')],
        ['workbench-hook.cjs', path.join(__dirname, 'workbench-hook.cjs')],
        ['feishu-document-tools.js', path.join(__dirname, 'feishu-document-tools.js')],
        ['feishu-wiki-tools.js', path.join(__dirname, 'feishu-wiki-tools.js')],
        ['google-drive-tools.js', path.join(__dirname, 'google-drive-tools.js')],
        ['google-drive-content-tools.js', path.join(__dirname, 'google-drive-content-tools.js')],
        ['google-docs-tools.js', path.join(__dirname, 'google-docs-tools.js')]
    ];
    const files = await Promise.all(materials.map(async ([name, source]) =>
        ({ path: path.join(directory, name), content: await fs.readFile(source, 'utf8'), mode: 0o600 })));
    const command = [node, dispatcher, userDataPath, legacy].map(quote).join(' ');
    files.push({ path: launcher, content: '#!/bin/sh\nunset NODE_OPTIONS NODE_PATH\nexec ' + command + ' "$@"\n', mode: 0o700 });
    return { files, launcher };
}

async function supportEdits(files) {
    const edits = [];
    for (const file of files) {
        const before = await readTarget(file.path);
        if (before.content !== file.content || before.mode !== file.mode) {
            edits.push({ path: file.path, before: before.content, after: file.content, mode: file.mode });
        }
    }
    return edits;
}

async function planBridge(userDataPath, node, scope, legacyUserDataPath) {
    const { files, launcher } = await supportFiles(userDataPath, node, scope, legacyUserDataPath);
    const registered = files.map(file => ({ path: file.path, digest: digest(file.content) }));
    if (scope === 'dsh') {
        files.push({ path: receiptPath(launcher), content: JSON.stringify(registered, null, 2) + '\n', mode: 0o600 });
    }
    return { edits: await supportEdits(files), launcher, files: registered };
}

async function inspectBridge(files, launcher) {
    for (const file of files) {
        const { content } = await readTarget(file.path);
        if (content === null || digest(content) !== file.digest) { return false; }
    }
    await fs.access(launcher, constants.X_OK);
    return true;
}

async function sharedBridgeFiles(launcher) {
    const { content, mode } = await readTarget(receiptPath(launcher));
    if (content === null) { return null; }
    const files = JSON.parse(content);
    const directory = path.dirname(launcher);
    if (mode !== 0o600 || !Array.isArray(files) || !files.some(file => file.path === launcher) ||
        files.some(file => typeof file?.path !== 'string' || path.dirname(file.path) !== directory ||
            !/^[a-f0-9]{64}$/.test(file.digest))) {
        throw new Error('共享 DeepSeek Harness 接入记录无法核验');
    }
    return files;
}

async function plan({ userDataPath, legacyUserDataPath = userDataPath, targetPath, node, previous, remove = false,
    keepRegistration = false, home, env = process.env }) {
    const entry = installedEntry(userDataPath);
    const oldIndependent = installedEntry(legacyUserDataPath);
    if (remove && !keepRegistration) {
        const current = await inspectDshPatch(previous.file, entry) === 'present' ? entry : previous.entry;
        // 旧桥接程序只读旧台账。恢复它会使独立台账已经解除的接入再次生效。
        const originalEntry = isDeepStrictEqual(previous.originalEntry, oldIndependent) ? null : previous.originalEntry;
        const result = await planDshPatch({ targetPath: previous.file, entry: current,
            previous: { ...previous, entry: current, originalEntry }, remove: true });
        return { edits: result.edits, dsh: null, evidence: [] };
    }
    if (remove && (legacyUserDataPath === userDataPath || !isDeepStrictEqual(previous?.entry, oldIndependent) ||
        await inspectDshPatch(previous.file, oldIndependent) !== 'present')) {
        return { edits: [], dsh: null, evidence: [] };
    }
    // 解除旧记录时先让共用入口识别独立台账的新解除记录。
    const target = targetPath || (remove ? previous.file : await desktopPatchPath(home, env));
    const sharesBridge = isDeepStrictEqual(previous?.entry, entry);
    const support = await planBridge(userDataPath, node, 'dsh', legacyUserDataPath);
    if (sharesBridge && previous.files) {
        // 多项能力共用同一入口。更新时以共享记录核对旧文件，避免覆盖用户改动。
        const installed = await sharedBridgeFiles(support.launcher) || previous.files;
        const intact = await inspectBridge(installed, support.launcher).catch(() => false);
        if (!intact && !isDeepStrictEqual(installed, support.files)) {
            throw new Error('共享 DeepSeek Harness 入口已变化，请恢复原接入文件后重试');
        }
    }
    const ledger = await new DshRegistration({ userDataPath: legacyUserDataPath }).readLedger();
    const legacyEntry = !sharesBridge && legacyUserDataPath !== userDataPath &&
        await inspectDshPatch(target, oldIndependent) === 'present' ? oldIndependent :
        ledger?.targetPath === target ? ledger.entry : null;
    const patch = await planDshPatch({ targetPath: target, entry, previous, legacyEntry });
    return {
        edits: [...support.edits, ...patch.edits],
        dsh: { ...patch.registration, files: support.files },
        evidence: patch.edits.length ? [] : [{ path: target, digest: digest((await readTarget(target)).content || '') }]
    };
}

async function inspect(record) {
    const checked = await inspectDshPatch(record.file, record.entry);
    if (checked !== 'present') { return 'DeepSeek Harness 未登记当前的独立能力插件'; }
    const launcher = record.entry.config.runnerPath;
    const installed = await sharedBridgeFiles(launcher) || record.files;
    if (!await inspectBridge(installed, launcher)) { return 'DeepSeek Harness 独立插件文件已缺失或变化'; }
    return '';
}

module.exports = { plan, inspect, planBridge, inspectBridge };
