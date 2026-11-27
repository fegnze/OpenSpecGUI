'use strict';

var crypto = require('node:crypto');
var fs = require('node:fs');
var path = require('node:path');
var isDeepStrictEqual = require('node:util').isDeepStrictEqual;
var asar = require('@electron/asar');
var normalizeMapping = require('../src/main/feishu-recipient-mapping').normalizeMapping;
var snapshotPath = require('./package-recipient-mapping').snapshotPath;

var SUPPORTED_ARCHITECTURES = new Set(['arm64', 'x64']);
var SOURCE_EXTENSIONS = new Set(['.css', '.html', '.js', '.cjs', '.mjs', '.svg']);
var PRODUCT_MARK = path.join('renderer', 'assets', 'product-mark.png');
var PRODUCT_NAME = require('../package.json').productName;

function verificationError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
}

function collectProductionSourceFiles(sourceRoot) {
    var files = [];

    function collect(directory) {
        fs.readdirSync(directory, { withFileTypes: true }).sort(function (left, right) {
            return left.name.localeCompare(right.name);
        }).forEach(function (entry) {
            var target = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                collect(target);
                return;
            }
            var relative = path.relative(sourceRoot, target);
            if (entry.isFile() && (SOURCE_EXTENSIONS.has(path.extname(entry.name)) ||
                relative === PRODUCT_MARK || relative.startsWith('capabilities' + path.sep))) {
                files.push(target);
            }
        });
    }

    collect(sourceRoot);
    return files;
}

function sourceDigest(entries) {
    var digest = crypto.createHash('sha256');
    entries.forEach(function (entry) {
        digest.update(entry.relativePath);
        digest.update('\0');
        digest.update(entry.content);
        digest.update('\0');
    });
    return digest.digest('hex');
}

function resolvePackagePaths(options) {
    var projectRoot = path.resolve(options.projectRoot || path.resolve(__dirname, '..'));
    var outputRoot = path.resolve(options.outputRoot || path.join(projectRoot, 'out'));
    var productName = options.productName || PRODUCT_NAME;
    var outputDirectory = productName + '-darwin-' + options.arch;
    var appPath = path.join(outputRoot, outputDirectory, productName + '.app');

    return {
        projectRoot: projectRoot,
        appPath: appPath,
        asarPath: path.join(appPath, 'Contents', 'Resources', 'app.asar')
    };
}

function recipientMappingDigest(asarPath) {
    var data;
    try {
        if (asar.statFile(asarPath, snapshotPath).unpacked) { throw new Error('unpacked'); }
        data = asar.extractFile(asarPath, snapshotPath);
        var snapshot = JSON.parse(data);
        if (!isDeepStrictEqual(snapshot, normalizeMapping(snapshot))) { throw new Error('unexpected fields'); }
    } catch {
        throw verificationError('RECIPIENT_MAPPING_INVALID', '应用包缺少有效的飞书收件人映射快照。');
    }
    return crypto.createHash('sha256').update(data).digest('hex');
}

function verifyPackage(options) {
    options = options || {};
    var arch = options.arch;
    if (!SUPPORTED_ARCHITECTURES.has(arch)) {
        throw verificationError('ARCH_UNSUPPORTED', 'Unsupported macOS architecture: ' + String(arch));
    }

    var packagePaths = resolvePackagePaths(options);
    if (!fs.existsSync(packagePaths.appPath)) {
        throw verificationError('APP_MISSING', 'Missing ' + arch + ' application bundle: ' + packagePaths.appPath);
    }
    if (!fs.existsSync(packagePaths.asarPath)) {
        throw verificationError('ASAR_MISSING', 'Missing ' + arch + ' app.asar: ' + packagePaths.asarPath);
    }

    var sourceRoot = path.join(packagePaths.projectRoot, 'src');
    if (!fs.existsSync(sourceRoot)) {
        throw verificationError('SOURCE_MISSING', 'Missing production source directory: ' + sourceRoot);
    }

    var sourceEntries = collectProductionSourceFiles(sourceRoot).map(function (sourcePath) {
        var relativePath = path.relative(packagePaths.projectRoot, sourcePath).split(path.sep).join('/');
        return {
            relativePath: relativePath,
            content: fs.readFileSync(sourcePath)
        };
    });
    if (sourceEntries.length === 0) {
        throw verificationError('SOURCE_EMPTY', 'No production sources found under: ' + sourceRoot);
    }

    sourceEntries.forEach(function (entry) {
        var packagedContent;
        try {
            packagedContent = asar.extractFile(packagePaths.asarPath, entry.relativePath);
        } catch (error) {
            throw verificationError('SOURCE_MISSING_FROM_ASAR', arch + ' package is missing ' + entry.relativePath + ': ' + error.message);
        }
        if (entry.relativePath === 'src/main/dsh-plugin/index.mjs' &&
            !asar.statFile(packagePaths.asarPath, entry.relativePath).unpacked) {
            throw verificationError('DSH_PLUGIN_PACKED', 'DeepSeek Harness requires its module outside app.asar.');
        }
        if (!entry.content.equals(packagedContent)) {
            throw verificationError('SOURCE_MISMATCH', arch + ' package source differs from workspace: ' + entry.relativePath);
        }
    });

    return {
        arch: arch,
        appPath: packagePaths.appPath,
        asarPath: packagePaths.asarPath,
        sourceFileCount: sourceEntries.length,
        sourceDigest: sourceDigest(sourceEntries),
        recipientMappingDigest: recipientMappingDigest(packagePaths.asarPath)
    };
}

function parseArguments(argumentsList) {
    var options = {};
    for (var index = 0; index < argumentsList.length; index += 1) {
        var argument = argumentsList[index];
        if (argument === '--arch' || argument === '--project-root' || argument === '--output-root') {
            var value = argumentsList[index + 1];
            if (!value) {
                throw verificationError('ARGUMENT_VALUE_MISSING', 'Expected a value after ' + argument);
            }
            options[argument.slice(2).replace(/-([a-z])/g, function (_, letter) {
                return letter.toUpperCase();
            })] = value;
            index += 1;
        } else {
            throw verificationError('ARGUMENT_UNKNOWN', 'Unknown argument: ' + argument);
        }
    }
    return options;
}

if (require.main === module) {
    try {
        var result = verifyPackage(parseArguments(process.argv.slice(2)));
        console.log('Verified ' + result.arch + ' package at ' + result.appPath + ' (' + result.sourceFileCount + ' source files, sha256 ' + result.sourceDigest + ').');
    } catch (error) {
        console.error('Package verification failed: ' + error.message);
        process.exitCode = 1;
    }
}

module.exports = {
    collectProductionSourceFiles: collectProductionSourceFiles,
    parseArguments: parseArguments,
    resolvePackagePaths: resolvePackagePaths,
    verifyPackage: verifyPackage
};
