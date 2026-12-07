'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const asar = require('@electron/asar');
const { verifyPackage } = require('./verify-package');
const { feedLocation, releaseFilename, selectRelease } = require('../src/main/app-update-feed');
const pkg = require('../package.json');

const architectures = ['arm64', 'x64'];
const project = path.join(__dirname, '..');
const out = path.join(project, 'out');

function releaseSettings(env) {
    const base = new URL(env.OPENSPEC_GUI_UPDATE_URL || 'about:blank');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
        throw new Error('OPENSPEC_GUI_UPDATE_URL 须为固定 HTTPS 基址。');
    }
    const identity = (env.OPENSPEC_GUI_SIGN_IDENTITY || '').trim();
    const profile = (env.OPENSPEC_GUI_NOTARY_PROFILE || '').trim();
    const notes = (env.OPENSPEC_GUI_RELEASE_NOTES || '').trim();
    const team = (/\(([A-Z0-9]{10})\)$/.exec(identity) || [])[1];
    // Developer ID：公证后对外分发。Apple Distribution：团队内部渠道，只签名不公证（首次安装需绕过 Gatekeeper，应用内更新不受影响）。
    const kind = /^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity) ? 'developer-id'
        : /^Apple Distribution: .+ \([A-Z0-9]{10}\)$/.test(identity) ? 'team-internal' : null;
    if (!kind || !notes || (kind === 'developer-id' && !profile)) {
        throw new Error('发行需要 OPENSPEC_GUI_SIGN_IDENTITY（Developer ID Application 并配 notarytool 钥匙串配置名，或团队内部渠道的 Apple Distribution）和更新说明。');
    }
    return { base: base.href.replace(/\/+$/, ''), identity, profile: kind === 'developer-id' ? profile : '', notes, kind, team };
}

/**
 * 更新器用旧版本的指定要求校验新包，所以每个版本都要带同一条要求。内部渠道只认 Apple 签发链和团队 ID，
 * 这样证书续期、换成同团队的 Developer ID 后仍能连续升级。
 */
function designatedRequirement(config) {
    return 'identifier "dev.openspec.gui" and anchor apple generic and certificate leaf[subject.OU] = "' + config.team + '"';
}

/** Electron Forge 的签名与公证配置。 */
function signingConfig(config) {
    if (config.kind === 'developer-id') {
        return { osxSign: { identity: config.identity }, osxNotarize: { keychainProfile: config.profile } };
    }
    // 开头的 = 让 codesign 把它当作要求文本而不是文件路径。
    const requirement = '=designated => ' + designatedRequirement(config);
    return { osxSign: { identity: config.identity, optionsForFile: filePath => (
        // 只给应用本体写入自定义指定要求；内部渠道不公证，不启用强化运行时。
        { hardenedRuntime: false, ...(path.basename(filePath) === pkg.productName + '.app' ? { requirements: requirement } : {}) }) } };
}

async function digest(stream) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of stream) hash.update(chunk);
    return hash.digest('hex');
}

function systemTool(command, args) {
    return execFileSync(command, args, { encoding: 'utf8', timeout: 300000 }).trim();
}

// 验证最终 ZIP 中实际会安装的内容。源 ZIP 只来自本机 Forge 构建。
async function verifyZip(zip, arch, config) {
    const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'openspec-gui-release-'));
    try {
        const bundleDir = path.join(temporary, pkg.productName + '-darwin-' + arch);
        await fsp.mkdir(bundleDir);
        systemTool('/usr/bin/ditto', ['-x', '-k', zip, bundleDir]);
        const { appPath, asarPath, recipientMappingDigest } = verifyPackage({ projectRoot: project, outputRoot: temporary, arch });
        const plist = path.join(appPath, 'Contents/Info.plist');
        const plistValue = key => systemTool('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]);
        const metadata = JSON.parse(asar.extractFile(asarPath, 'package.json'));
        if (plistValue('CFBundleIdentifier') !== 'dev.openspec.gui' ||
            plistValue('CFBundleShortVersionString') !== pkg.version ||
            metadata.version !== pkg.version || metadata.openspecGUIUpdateBaseURL !== config.base) {
            throw new Error('ZIP 内的应用标识、版本或更新地址不匹配。');
        }
        const binary = path.join(appPath, 'Contents/MacOS', pkg.productName);
        if (systemTool('/usr/bin/lipo', ['-archs', binary]) !== (arch === 'x64' ? 'x86_64' : 'arm64')) {
            throw new Error('ZIP 的 CPU 架构与目标目录不匹配。');
        }
        // 通过 Apple 的信任锚、Developer ID Application 证书扩展与团队 ID 验证签发者。
        const team = config.team || config.identity.match(/\(([A-Z0-9]{10})\)$/)[1];
        if (config.kind === 'team-internal') {
            // 内部渠道：Apple 签发链 + 团队 ID，并且包内嵌入的指定要求必须与约定一致（更新器据此校验后续版本）。
            systemTool('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=anchor apple generic and certificate leaf[subject.OU] = "' + team + '"', appPath]);
            const printed = execFileSync('/usr/bin/codesign', ['-d', '-r-', appPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            const match = /designated => (.+)/.exec(printed);
            // codesign 输出时会去掉可省略的引号，比较前统一去掉。
            const plain = text => text.replace(/"/g, '').trim();
            if (!match || plain(match[1]) !== plain(designatedRequirement({ team }))) {
                throw new Error('应用的指定要求与团队约定不一致，更新器将无法校验后续版本。');
            }
            return recipientMappingDigest;
        }
        const requirement = 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + team + '"';
        systemTool('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, appPath]);
        systemTool('/usr/bin/xcrun', ['stapler', 'validate', appPath]);
        return recipientMappingDigest;
    } finally {
        await fsp.rm(temporary, { recursive: true, force: true });
    }
}

async function remoteDigest(url) {
    const res = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(300000) });
    if (res.status !== 200 || !res.body) throw new Error('发行包下载检查失败，HTTP ' + res.status);
    return digest(res.body);
}

async function readIndex(file) {
    try {
        return JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

// 同一路径仅发布一次内容。断线后的重试可复用上一轮已经就绪的 ZIP。
async function exposeZip(source, destination, expected) {
    try {
        await fsp.link(source, destination);
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (await digest(fs.createReadStream(destination)) !== expected) {
            throw new Error('同版本的发行包已存在且内容不同，请递增版本号。');
        }
    }
}

/** 本地（或已挂载）静态目录：暂存区在发布目录内，保证硬链接和改名都在同一文件系统。 */
function localStore(root) {
    const lock = path.join(root, '.openspec-gui-release-lock');
    return {
        async begin() {
            await fsp.mkdir(root, { recursive: true });
            await fsp.mkdir(lock, { mode: 0o700 });
            return { staging: lock, finish: () => fsp.rm(lock, { recursive: true, force: true }) };
        },
        readIndex: arch => readIndex(path.join(root, 'darwin', arch, 'RELEASES.json')),
        async placeZip(arch, filename, copy, sha256) {
            const dir = path.join(root, 'darwin', arch);
            await fsp.mkdir(dir, { recursive: true });
            await exposeZip(copy, path.join(dir, filename), sha256);
        },
        async commitIndex(arch, staged) {
            const dir = path.join(root, 'darwin', arch);
            await fsp.mkdir(dir, { recursive: true });
            await fsp.rename(staged, path.join(dir, 'RELEASES.json'));
        }
    };
}

const REMOTE_HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REMOTE_PATH = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,200}$/;

/** OPENSPEC_GUI_RELEASE_SSH=<ssh 别名>:<相对主目录的发布目录>，如 build-machine-1:localResources/agent-workbench。 */
function parseRemote(value) {
    const match = /^([^:]+):(.+)$/.exec((value || '').trim());
    if (!match || !REMOTE_HOST.test(match[1]) || !REMOTE_PATH.test(match[2]) || match[2].split('/').includes('..') || match[2].startsWith('/')) {
        throw new Error('OPENSPEC_GUI_RELEASE_SSH 须为 <ssh 别名>:<相对主目录的发布目录>，目录只含字母、数字、点、横线、下划线和斜杠。');
    }
    return { host: match[1], dir: match[2].replace(/\/+$/, '') };
}

function sshExec(host, args, { input } = {}) {
    return new Promise((resolve, reject) => {
        const child = require('node:child_process').spawn('/usr/bin/ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
            '-o', 'ClearAllForwardings=yes', host, 'sh', '-s', '--', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', part => { stdout += part; });
        child.stderr.on('data', part => { stderr += part; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, stdout, stderr }));
        child.stdin.end(input || '');
    });
}

function scpUpload(host, local, remote) {
    return new Promise((resolve, reject) => {
        const child = require('node:child_process').spawn('/usr/bin/scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', local, host + ':' + remote], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', part => { stderr += part; });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve() : reject(new Error('上传失败：' + (stderr.trim() || 'scp 退出码 ' + code))));
    });
}

/**
 * 通过 SSH 发布到打包机的静态目录。ZIP 先传到临时名再改名，索引最后原子替换；
 * 同时只允许一个发布（远端 mkdir 加锁）。exec 与 upload 可注入，便于测试。
 */
function sshStore({ host, dir, exec = sshExec, upload = scpUpload }) {
    const arches = architectures.join(' ');
    const run = async (script, args, accept = [0]) => {
        const result = await exec(host, args, { input: script });
        if (!accept.includes(result.code)) {
            throw new Error('打包机操作失败（' + host + '）：' + (result.stderr.trim() || result.stdout.trim() || '退出码 ' + result.code));
        }
        return result;
    };
    return {
        async begin() {
            const lock = await run('d="$1"; for a in ' + arches + '; do mkdir -p "$d/darwin/$a"; done; if mkdir "$d/.release-lock" 2>/dev/null; then exit 0; fi; echo "$d/.release-lock" >&2; exit 3',
                [dir], [0, 3]);
            if (lock.code === 3) { throw new Error('打包机上已有发布在进行，或上次发布被中断；确认没有其他发布后删除 ' + host + ':' + dir + '/.release-lock 再重试。'); }
            const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'workbench-release-'));
            return { staging, finish: async () => {
                await fsp.rm(staging, { recursive: true, force: true });
                await run('rmdir "$1/.release-lock"', [dir]);
            } };
        },
        async readIndex(arch) {
            const result = await run('f="$1/darwin/$2/RELEASES.json"; [ -f "$f" ] || exit 4; cat "$f"', [dir, arch], [0, 4]);
            return result.code === 4 ? null : JSON.parse(result.stdout);
        },
        async placeZip(arch, filename, copy, sha256) {
            const target = dir + '/darwin/' + arch;
            const present = await run('f="$1/$2"; if [ -f "$f" ]; then shasum -a 256 "$f" | cut -d" " -f1; else echo NONE; fi', [target, filename]);
            const existing = present.stdout.trim();
            if (existing === sha256) { return; }
            if (existing !== 'NONE') { throw new Error('同版本的发行包已存在且内容不同，请递增版本号。'); }
            const part = '.' + filename + '.part';
            await upload(host, copy, target + '/' + part);
            const check = await run('f="$1/$2"; shasum -a 256 "$f" | cut -d" " -f1', [target, part]);
            if (check.stdout.trim() !== sha256) {
                await run('rm -f "$1/$2"', [target, part]);
                throw new Error('上传后的发行包摘要与本地不一致，已删除临时文件。');
            }
            await run('mv "$1/$2" "$1/$3"', [target, part, filename]);
        },
        async commitIndex(arch, staged) {
            const target = dir + '/darwin/' + arch;
            await upload(host, staged, target + '/.RELEASES.json.part');
            await run('mv -f "$1/.RELEASES.json.part" "$1/RELEASES.json"', [target]);
        }
    };
}

async function distribute({ root, store = localStore(root), sourceZip, version, config, verify = verifyZip, checkDownload }) {
    const { staging, finish } = await store.begin();
    try {
        const pending = [];
        let mappingDigest;
        for (const arch of architectures) {
            const previous = await store.readIndex(arch);
            const feed = feedLocation(config.base, arch);
            if (previous && selectRelease(previous, version, arch, feed)) {
                throw new Error('更新索引已有更高版本。');
            }
            const filename = releaseFilename(version, arch);
            const copy = path.join(staging, filename);
            await fsp.copyFile(sourceZip(arch), copy);
            const currentMappingDigest = await verify(copy, arch, config);
            if (arch === architectures[0]) { mappingDigest = currentMappingDigest; }
            else if (currentMappingDigest !== mappingDigest) { throw new Error('两个架构的飞书收件人映射快照不一致。'); }
            const sha256 = await digest(fs.createReadStream(copy));
            const url = config.base + '/darwin/' + arch + '/' + filename;
            const updateTo = { name: pkg.productName + ' ' + version, version, arch, sha256, url,
                notes: config.notes, pub_date: new Date().toISOString() };
            const existing = previous && previous.currentRelease === version;
            if (existing && !previous.releases.some(r => r.version === version &&
                r.updateTo.sha256 === sha256 && r.updateTo.url === url && r.updateTo.notes === config.notes)) {
                throw new Error('索引中已有该版本的其他发行内容。');
            }
            const next = { currentRelease: version, releases: [{ version, updateTo }] };
            selectRelease(next, version, arch, feed);
            const stagedIndex = path.join(staging, arch + '.json');
            await fsp.writeFile(stagedIndex, JSON.stringify(next, null, 2) + '\n');
            pending.push({ arch, copy, filename, stagedIndex, sha256, url, existing });
        }
        for (const item of pending) {
            await store.placeZip(item.arch, item.filename, item.copy, item.sha256);
            if (checkDownload && await checkDownload(item.url) !== item.sha256) {
                throw new Error('线上 ZIP 的 SHA-256 与发行包不匹配。');
            }
        }
        for (const item of pending) {
            if (!item.existing) await store.commitIndex(item.arch, item.stagedIndex);
        }
    } finally {
        await finish();
    }
}

async function run(mode) {
    if (!['build', 'publish'].includes(mode)) throw new Error('使用 build 或 publish。');
    const config = releaseSettings(process.env);
    const version = pkg.version;
    const stage = path.join(out, 'release', version);
    if (mode === 'build') {
        const result = spawnSync('npm', ['exec', '--', 'electron-forge', 'make', '--platform=darwin', '--arch=' + architectures.join(',')], {
            cwd: project, stdio: 'inherit', env: { ...process.env, OPENSPEC_GUI_RELEASE_BUILD: '1' }
        });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error('macOS 发行包构建失败');
        await distribute({ root: stage, version, config, sourceZip: arch => path.join(out, 'make/zip/darwin', arch,
            pkg.productName + '-darwin-' + arch + '-' + version + '.zip') });
        console.log('发行候选已验证 ' + stage);
    } else {
        const sourceZip = arch => path.join(stage, 'darwin', arch, releaseFilename(version, arch));
        if (process.env.OPENSPEC_GUI_RELEASE_SSH) {
            // 发布到打包机：ZIP 和索引通过 SSH 上传，线上地址仍用 OPENSPEC_GUI_UPDATE_URL 校验。
            const remote = parseRemote(process.env.OPENSPEC_GUI_RELEASE_SSH);
            await distribute({ store: sshStore(remote), version, config, checkDownload: remoteDigest, sourceZip });
        } else {
            const webroot = process.env.OPENSPEC_GUI_RELEASE_WEBROOT;
            if (!webroot || !path.isAbsolute(webroot) || !(await fsp.stat(webroot)).isDirectory()) {
                throw new Error('发布需要 OPENSPEC_GUI_RELEASE_SSH（如 build-machine-1:localResources/agent-workbench），或指向已挂载静态站点目录的 OPENSPEC_GUI_RELEASE_WEBROOT。');
            }
            await distribute({ root: webroot, version, config, checkDownload: remoteDigest, sourceZip });
        }
        console.log('两个架构均已发布 ' + version);
    }
}

if (require.main === module) run(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
module.exports = { releaseSettings, signingConfig, designatedRequirement, distribute, digest, localStore, sshStore, parseRemote };