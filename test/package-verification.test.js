'use strict';

var assert = require('node:assert/strict');
var fs = require('node:fs');
var fsPromises = require('node:fs/promises');
var os = require('node:os');
var path = require('node:path');
var test = require('node:test');
var asar = require('@electron/asar');
var verifier = require('../scripts/verify-package');
var mapping = require('../scripts/package-recipient-mapping');
var fixtureMapping = { version: 1, app_id: 'cli_fixture',
    actors: { member: { receive_id_type: 'open_id', receive_id: 'ou_fixture' } } };

function productMarkPath(projectRoot) {
    return path.join(projectRoot, 'src', 'renderer', 'assets', 'product-mark.png');
}

async function createFixturePackage(snapshot = fixtureMapping) {
    var projectRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'openspec-gui-package-source-'));
    var outputRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'openspec-gui-package-output-'));
    var appPath = path.join(outputRoot, 'Agent Workbench-darwin-arm64', 'Agent Workbench.app');
    var asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');

    await fsPromises.mkdir(path.join(projectRoot, 'src', 'main'), { recursive: true });
    await fsPromises.mkdir(path.join(projectRoot, 'src', 'renderer', 'assets'), { recursive: true });
    await fsPromises.writeFile(path.join(projectRoot, 'src', 'main', 'index.js'), 'module.exports = "main";\n');
    await fsPromises.writeFile(path.join(projectRoot, 'src', 'renderer', 'app.js'), 'module.exports = "renderer";\n');
    await fsPromises.writeFile(path.join(projectRoot, 'src', 'renderer', 'styles.css'), 'body { color: #000; }\n');
    await fsPromises.writeFile(productMarkPath(projectRoot), Buffer.from([137, 80, 78, 71]));
    await fsPromises.mkdir(path.dirname(asarPath), { recursive: true });
    if (snapshot) {
        await fsPromises.mkdir(path.dirname(path.join(projectRoot, mapping.snapshotPath)), { recursive: true });
        await fsPromises.writeFile(path.join(projectRoot, mapping.snapshotPath), JSON.stringify(snapshot));
    }
    await asar.createPackage(projectRoot, asarPath);
    if (snapshot) { await fsPromises.unlink(path.join(projectRoot, mapping.snapshotPath)); }

    return {
        projectRoot: projectRoot,
        outputRoot: outputRoot,
        asarPath: asarPath,
        cleanup: async function () {
            await fsPromises.rm(projectRoot, { recursive: true, force: true });
            await fsPromises.rm(outputRoot, { recursive: true, force: true });
        }
    };
}

test('验证脚本接受与当前工作区一致的架构包', async function () {
    var fixture = await createFixturePackage();
    try {
        var result = verifier.verifyPackage({ arch: 'arm64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        assert.equal(result.arch, 'arm64');
        assert.equal(result.sourceFileCount, 4);
        assert.match(result.sourceDigest, /^[a-f0-9]{64}$/);
        assert.match(result.recipientMappingDigest, /^[a-f0-9]{64}$/);
    } finally {
        await fixture.cleanup();
    }
});

test('验证脚本要求干净的随包收件人映射快照', async function (t) {
    var missing = await createFixturePackage(null);
    t.after(missing.cleanup);
    var extra = await createFixturePackage({ ...fixtureMapping, app_secret: 'should-not-be-packaged' });
    t.after(extra.cleanup);
    for (var fixture of [missing, extra]) {
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'arm64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'RECIPIENT_MAPPING_INVALID' });
    }
});

test('打包只从经严格主机校验的绑定站点读取并写入最小快照', async function (t) {
    var buildPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'openspec-gui-package-mapping-'));
    t.after(() => fsPromises.rm(buildPath, { recursive: true, force: true }));
    var snapshot = await mapping.fetchSnapshot({ home: buildPath, host: 'fixture-host', async run(command, args, options) {
        assert.equal(command, '/usr/bin/ssh');
        assert.ok(args.includes('BatchMode=yes'));
        assert.ok(args.includes('StrictHostKeyChecking=yes'));
        assert.ok(args.includes('UserKnownHostsFile=' + path.join(buildPath, '.ssh', 'known_hosts')));
        assert.equal(args.at(-2), 'fixture-host');
        assert.match(args.at(-1), /WTC-Lark-project-OAuth\/identities\.json/);
        assert.equal(options.timeout, 15000);
        return { stdout: JSON.stringify({ ...fixtureMapping, extra_field: 'removed-from-output' }) };
    } });
    assert.deepEqual(snapshot, fixtureMapping);
    var snapshotFile = path.join(buildPath, mapping.snapshotPath);
    await fsPromises.mkdir(path.dirname(snapshotFile), { recursive: true });
    await mapping.writeSnapshot(buildPath, snapshot);
    assert.deepEqual(JSON.parse(await fsPromises.readFile(snapshotFile)), fixtureMapping);
    assert.equal((await fsPromises.stat(snapshotFile)).mode & 0o777, 0o600);
    await assert.rejects(mapping.writeSnapshot(buildPath, snapshot), { code: 'EEXIST' });
    await assert.rejects(mapping.fetchSnapshot({ async run() { throw new Error('fixture private values'); } }), {
        message: /无法读取绑定站点/
    });
    await assert.rejects(mapping.fetchSnapshot({ async run() { return { stdout: '{}' }; } }), {
        message: /格式无效/
    });
});

test('验证脚本拒绝与当前工作区不一致的旧包', async function () {
    var fixture = await createFixturePackage();
    try {
        await fsPromises.writeFile(path.join(fixture.projectRoot, 'src', 'renderer', 'app.js'), 'module.exports = "updated";\n');
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'arm64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'SOURCE_MISMATCH' });
    } finally {
        await fixture.cleanup();
    }
});

test('验证脚本拒绝包含旧侧栏图标的应用包', async function () {
    var fixture = await createFixturePackage();
    try {
        await fsPromises.writeFile(productMarkPath(fixture.projectRoot), Buffer.from([137, 80, 78, 72]));
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'arm64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'SOURCE_MISMATCH' });
    } finally {
        await fixture.cleanup();
    }
});

test('验证脚本拒绝缺失的应用包', async function () {
    var fixture = await createFixturePackage();
    try {
        await fsPromises.rm(path.dirname(path.dirname(path.dirname(fixture.asarPath))), { recursive: true, force: true });
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'arm64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'APP_MISSING' });
    } finally {
        await fixture.cleanup();
    }
});

test('验证脚本拒绝错误或不支持的目标架构', async function () {
    var fixture = await createFixturePackage();
    try {
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'x64', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'APP_MISSING' });
        assert.throws(function () {
            verifier.verifyPackage({ arch: 'universal', projectRoot: fixture.projectRoot, outputRoot: fixture.outputRoot });
        }, { code: 'ARCH_UNSUPPORTED' });
    } finally {
        await fixture.cleanup();
    }
});

test('验证脚本要求明确的架构参数', function () {
    assert.throws(function () {
        verifier.verifyPackage(verifier.parseArguments([]));
    }, { code: 'ARCH_UNSUPPORTED' });
    assert.deepEqual(verifier.parseArguments(['--arch', 'arm64']), { arch: 'arm64' });
});
