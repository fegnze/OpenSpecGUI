'use strict';

/**
 * 把 prompt 能力发布到工作台主目录（默认 ~/.agent-workbench）。
 * 只有 records/ 由 Agent 写，其余内容只由工作台写；每个版本目录以临时目录加原子改名写入。
 */

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadPromptCapabilities, renderTemplate, supportedHosts, normalizeRepository, OPERATIONS } = require('../core/capability-declaration');
const { RECORD_SCHEMA, recordFileName, ACCESS_ID } = require('../core/capability-records');

const HOME_NAME = '.agent-workbench';
const INDEX_VERSION = 1;

function defaultHome() { return path.join(os.homedir(), HOME_NAME); }

/**
 * 提示词、区块和索引中给 Agent 看的主目录写法。位于用户主目录下时使用 ~ 开头的写法，
 * 由各宿主按自己的主目录解析，不写入具体用户的绝对路径。
 */
function displayHomeFor(home) {
    const user = os.homedir();
    return home === user || home.startsWith(user + path.sep) ? '~' + home.slice(user.length) : home;
}

function shown(displayHome, ...parts) { return [displayHome, ...parts].join('/'); }

// 渲染方式变化时递增，使已发布的同版本目录按新写法重新生成。
const RENDER_VERSION = 4;
const APP_VERSION = require('../../package.json').version;

// 摘要只反映能力内容和渲染方式；工作台版本不同但能力内容相同时，提示词仍可执行。
function digestOf(declaration, files, displayHome = '') {
    const hash = crypto.createHash('sha256');
    hash.update(RENDER_VERSION + '\0' + displayHome + '\0');
    hash.update(JSON.stringify(declaration));
    for (const key of Object.keys(files).sort()) { hash.update('\0' + key + '\0' + files[key]); }
    return hash.digest('hex');
}

function blockMarkers(id, version) {
    return { begin: '<!-- agent-workbench:' + id + ':begin v=' + version + ' -->', end: '<!-- agent-workbench:' + id + ':end -->' };
}

function recordTargets(displayHome, host, declaration) {
    const dir = shown(displayHome, 'records', host);
    if (declaration.scope.type !== 'repository') {
        return [{ label: '本机', file: dir + '/' + recordFileName(declaration.id, { type: 'generic' }), scope: { type: 'generic' } }];
    }
    return declaration.scope.repositories.map(repository => {
        const scope = { type: 'repository', repository: normalizeRepository(repository) };
        return { label: scope.repository, file: dir + '/' + recordFileName(declaration.id, scope), scope };
    });
}

/** 每份提示词开头统一插入的版本核对：执行机器上的工作台与提示词来源不一致时停止。 */
function versionGate({ displayHome, declaration, digest, appVersion }) {
    const index = shown(displayHome, 'catalog', 'index.json');
    return [
        '## 先核对版本（必做，第一步）',
        '',
        '本提示词由 Agent Workbench ' + appVersion + ' 生成：能力 ' + declaration.id + '，版本 ' + declaration.version + '，内容摘要 ' + digest + '。',
        '',
        '1. 读取 ' + index + '（~ 指当前用户的主目录）。',
        '2. 文件不存在时停止：告诉用户执行所在的机器尚未安装或启动过 Agent Workbench，不要执行后续任何步骤，也不要写记录。',
        '3. 在 capabilities 中找到 id 为 ' + declaration.id + ' 的条目，核对 version 和 digest 都与上面一致。',
        '4. 找不到该条目，或 version、digest 任一不一致时停止，不做任何改动，也不要写记录。告诉用户：执行所在机器的 Agent Workbench 为 <index.json 中的 workbenchVersion>（该能力版本 <实际版本>），本提示词来自 Agent Workbench ' + appVersion + '（能力版本 ' + declaration.version + '）。请把两边更新到同一版本，或在执行所在机器的 Agent Workbench 中重新复制提示词。',
        '5. 全部一致后，再继续下面的内容。',
        '',
        '---',
        '',
        ''
    ].join('\n');
}

/** 每份提示词末尾统一追加的汇报约定。 */
function reportContract({ displayHome, host, declaration, digest, operation }) {
    const targets = recordTargets(displayHome, host, declaration);
    const lines = [
        '',
        '---',
        '',
        '## 汇报（必做，最后一步）',
        '',
        '完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。',
        '',
        '- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。',
        '- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。',
        '- 记录格式：' + shown(displayHome, 'schema', 'record-v1.json'),
        '- 记录位置：' + targets.map(target => target.label + ' → ' + target.file).join('；'),
        '- 固定字段：schemaVersion=1，capabilityId=' + declaration.id + '，capabilityVersion=' + declaration.version +
            '，digest=' + digest + '，host=' + host + '，operation=' + operation,
        '- scope：' + (declaration.scope.type === 'repository'
            ? '{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}' : '{"type":"generic"}'),
        '- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。',
        '- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。',
        '- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"' + declaration.id + '"}。',
        '- reportedAt：ISO 8601 时间。',
        '- 不得在记录中写入令牌、密钥或其他凭据。',
        '- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。',
        ''
    ];
    if (operation === 'remove') { lines.splice(9, 0, '解除时 verification 记录已删除的落位，result 为 achieved。', ''); }
    return lines.join('\n');
}

function renderCapability({ declaration, files }, { home, displayHome, hosts, appVersion }) {
    const digest = digestOf(declaration, files, displayHome);
    const versionDir = path.join(home, 'catalog', declaration.id, declaration.version);
    const shownDir = shown(displayHome, 'catalog', declaration.id, declaration.version);
    const output = { 'capability.json': JSON.stringify({ ...declaration, digest, publishedBy: appVersion }, null, 2) + '\n' };
    const base = {
        ...declaration.params,
        workbenchHome: displayHome,
        catalogIndex: shown(displayHome, 'catalog', 'index.json'),
        recordSchema: shown(displayHome, 'schema', 'record-v1.json'),
        docsDir: shownDir + '/docs',
        capability: { id: declaration.id, name: declaration.name, version: declaration.version, digest, dir: shownDir },
        legacyBlockPrefix: declaration.legacyBlockPrefix || '',
        repositories: declaration.scope.type === 'repository' ? declaration.scope.repositories.map(normalizeRepository).join('、') : ''
    };
    for (const doc of declaration.docs || []) {
        output[path.join('docs', path.basename(doc))] = renderTemplate(files[doc], base);
    }
    for (const host of supportedHosts(declaration, hosts)) {
        const params = { ...base, host: { id: host, ...hosts[host] } };
        if (declaration.block) {
            const markers = blockMarkers(declaration.blockId || declaration.id, declaration.version);
            params.blockContent = [markers.begin, renderTemplate(files[declaration.block], params).trim(), markers.end].join('\n');
            params.blockBegin = markers.begin.replace(/ v=.*$/, '');
            params.blockEnd = markers.end;
            output[path.join('blocks', host + '.md')] = params.blockContent + '\n';
        }
        for (const operation of OPERATIONS) {
            const text = versionGate({ displayHome, declaration, digest, appVersion }) +
                renderTemplate(files[declaration.prompts[operation]], params).trimEnd() + '\n' +
                reportContract({ displayHome, host, declaration, digest, operation });
            output[path.join('prompts', host, operation + '.md')] = text;
        }
    }
    return { digest, versionDir, output };
}

async function readJson(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

async function writeAtomic(file, content) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    await fs.writeFile(temp, content);
    await fs.rename(temp, file);
}

async function writeVersion(versionDir, digest, appVersion, output) {
    const existing = await readJson(path.join(versionDir, 'capability.json'));
    if (existing && existing.digest === digest && existing.publishedBy === appVersion) { return false; }
    const parent = path.dirname(versionDir);
    await fs.mkdir(parent, { recursive: true });
    const staging = await fs.mkdtemp(path.join(parent, '.staging-'));
    try {
        for (const [name, content] of Object.entries(output)) {
            const file = path.join(staging, name);
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(file, content);
        }
        if (existing) {
            const old = versionDir + '.old-' + crypto.randomBytes(4).toString('hex');
            await fs.rename(versionDir, old);
            await fs.rename(staging, versionDir);
            await fs.rm(old, { recursive: true, force: true });
        } else {
            await fs.rename(staging, versionDir);
        }
        return true;
    } catch (error) {
        await fs.rm(staging, { recursive: true, force: true });
        throw error;
    }
}

function indexEntry(declaration, digest, hosts, displayHome) {
    return {
        id: declaration.id, name: declaration.name, kind: declaration.kind, version: declaration.version, digest,
        summary: declaration.summary, whenToUse: declaration.whenToUse, strength: declaration.strength,
        scope: declaration.scope.type === 'repository'
            ? { type: 'repository', repositories: declaration.scope.repositories.map(normalizeRepository) } : { type: 'generic' },
        hosts: supportedHosts(declaration, hosts),
        detail: shown(displayHome, 'catalog', declaration.id, declaration.version, 'capability.json'),
        prompts: shown(displayHome, 'catalog', declaration.id, declaration.version, 'prompts')
    };
}

/**
 * 发布全部 prompt 能力。声明不合格时抛出错误，主目录保持上一份内容。
 * 返回 { home, written: [id@version], capabilities }。
 */
async function publishWorkbenchHome({ catalogRoot, home = defaultHome(), displayHome = displayHomeFor(home), appVersion = APP_VERSION }) {
    const { hosts, capabilities } = await loadPromptCapabilities(catalogRoot);
    const rendered = capabilities.map(item => ({ item, ...renderCapability(item, { home, displayHome, hosts, appVersion }) }));
    const written = [];
    for (const entry of rendered) {
        if (await writeVersion(entry.versionDir, entry.digest, appVersion, entry.output)) {
            written.push(entry.item.declaration.id + '@' + entry.item.declaration.version);
        }
    }
    await writeAtomic(path.join(home, 'schema', 'record-v1.json'), JSON.stringify(RECORD_SCHEMA, null, 2) + '\n');
    await fs.mkdir(path.join(home, 'records'), { recursive: true });
    for (const host of Object.keys(hosts)) { await fs.mkdir(path.join(home, 'records', host), { recursive: true }); }
    const index = {
        schemaVersion: INDEX_VERSION,
        workbenchVersion: appVersion,
        workbenchHome: displayHome,
        accessCapability: ACCESS_ID,
        capabilities: rendered.map(entry => indexEntry(entry.item.declaration, entry.digest, hosts, displayHome))
    };
    const indexFile = path.join(home, 'catalog', 'index.json');
    const nextIndex = JSON.stringify(index, null, 2) + '\n';
    let currentIndex = null;
    try { currentIndex = await fs.readFile(indexFile, 'utf8'); } catch { currentIndex = null; }
    if (currentIndex !== nextIndex) { await writeAtomic(indexFile, nextIndex); }
    return {
        home, hosts, written,
        capabilities: rendered.map(entry => ({ declaration: entry.item.declaration, digest: entry.digest, versionDir: entry.versionDir }))
    };
}

async function readPublishedPrompt({ home = defaultHome(), id, version, host, operation }) {
    if (!OPERATIONS.includes(operation)) { throw new Error('不支持的提示词类型'); }
    return fs.readFile(path.join(home, 'catalog', id, version, 'prompts', host, operation + '.md'), 'utf8');
}

module.exports = { HOME_NAME, defaultHome, displayHomeFor, publishWorkbenchHome, readPublishedPrompt, blockMarkers, recordTargets, digestOf };