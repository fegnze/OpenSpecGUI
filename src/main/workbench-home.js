'use strict';

/**
 * 把 prompt 能力发布到工作台主目录（默认 ~/.agent-workbench）。
 * 只有 records/ 由 Agent 写，其余内容只由工作台写；每个版本目录以临时目录加原子改名写入。
 */

const { allHostsPrompt } = require('./all-hosts-prompt');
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
const RENDER_VERSION = 9;
const APP_VERSION = require('../../package.json').version;

// 摘要只反映能力内容和渲染方式；工作台版本不同但能力内容相同时，提示词仍可执行。
function digestOf(declaration, files, displayHome = '', assets = {}) {
    const hash = crypto.createHash('sha256');
    hash.update(RENDER_VERSION + '\0' + displayHome + '\0');
    hash.update(JSON.stringify(declaration));
    for (const key of Object.keys(files).sort()) { hash.update('\0' + key + '\0' + files[key]); }
    for (const key of Object.keys(assets).sort()) { hash.update('\0asset:' + key + '\0'); hash.update(assets[key]); }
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

/** 每个宿主一份的同步提示词：Agent 现场读取索引和记录，一次处理当前项目的全部适用能力。 */
function syncPrompt({ displayHome, host, hostInfo, appVersion, embedded = false }) {
    const index = shown(displayHome, 'catalog', 'index.json');
    const records = shown(displayHome, 'records', host);
    const head = embedded ? [
        '# 同步当前项目的能力',
        '',
        '本机入口完成并汇报后，继续一次处理当前项目中适用于 ' + hostInfo.name + ' 的其余全部能力：只对需要的能力执行接入或升级，其余跳过，最后汇总结果。能力索引为 ' + index + '。',
        ''
    ] : [
        '# 同步 Agent Workbench 能力（' + hostInfo.name + '）',
        '',
        '本提示词由 Agent Workbench ' + appVersion + ' 生成。你将一次处理当前项目中适用于 ' + hostInfo.name + ' 的全部能力：只对需要的能力执行接入或升级，其余跳过，最后汇总结果。路径中的 ~ 指当前用户的主目录。',
        '',
        '## 1. 核对工作台',
        '',
        '读取 ' + index + '。文件不存在时停止，告诉用户这台机器尚未安装或启动过 Agent Workbench。workbenchVersion 不是 ' + appVersion + ' 时停止，告诉用户两边的版本，请在本机 Agent Workbench 中复制本机入口的升级提示词。',
        ''
    ];
    const lines = [
        ...head,
        '## 2. 确定仓库',
        '',
        '在当前工作目录运行 `git remote get-url origin`，把结果规范为仓库标识：小写，去掉协议、认证信息（@ 之前的部分）和 .git 后缀，并把 `host:owner/repo` 写成 `host/owner/repo`，例如 `github.com/luckyzen/worldtourcasino`。不在 Git 仓库中或没有 origin 时，仓库标识为空。',
        '',
        '有 origin 时，接着运行 `git fetch origin`；当前分支有 upstream（`git rev-parse --abbrev-ref @{u}` 成功）时，再运行 `git pull --rebase --autostash`，让本机代码和远端引用都是最新。无关的未提交改动会被自动收起并在拉取后还原，不需要成员处理，也不要因此停下。只允许用 `git pull --rebase` 更新分支：不要单独运行 rebase 命令（包括 `--abort`、`--continue`、`--skip`），不要使用会产生合并提交的拉取。遇到真实冲突时不要自行裁决，也不要尝试恢复或继续：保持现场，用 `git status` 和 `git diff --name-only --diff-filter=U` 列出冲突文件，告诉成员当前状态（拉取停在冲突处的，由成员处理后自行继续；提示 `Applying autostash resulted in conflicts` 的，改动安全地保存在 `git stash list` 的最新条目中），把依赖最新代码的能力记为未达成，并且不要继续这些能力的仓库步骤。没有 upstream、游离 HEAD 或获取失败（离线、无权限）时，跳过拉取并在汇总中注明"代码或远端信息可能不是最新"，不要执行需要推送的步骤。不要强制推送。',
        '',
        '## 3. 筛选适用能力',
        '',
        '从索引的 capabilities 中选出同时满足以下条件的能力：',
        '',
        '- hosts 包含 `' + host + '`；',
        '- scope.type 为 generic，或 scope.repositories 包含当前仓库标识。',
        '',
        embedded ? '跳过 `workbench-access`（刚刚已处理）。处理顺序：strength 为 resident、enforced、on-demand 的能力。'
            : '处理顺序：先 `workbench-access`，再 strength 为 resident、enforced、on-demand 的能力。',
        '',
        '## 4. 判断每项的动作',
        '',
        '记录文件：通用能力取 recordFiles["*"]，绑定仓库的能力取 recordFiles[当前仓库标识]，位于 ' + records + '/ 下。',
        '',
        '| 情况 | 动作 |',
        '|---|---|',
        '| 记录不存在，或 operation 为 remove | 接入（access） |',
        '| 记录的 capabilityVersion 低于索引中的 version，或记录的 digest 与索引中的 digest 不同，或 result 为 not-achieved | 升级（upgrade） |',
        '| strength 为 resident，但 ' + hostInfo.contextFile + ' 中找不到 `<!-- agent-workbench:<能力 id>:begin v=<索引中的 version> -->` | 升级（upgrade） |',
        '| 其余情况 | 跳过 |',
        '',
        '## 5. 逐项执行',
        '',
        '对每项需要处理的能力，读取 `<该能力的 prompts>/' + host + '/<access 或 upgrade>.md`（prompts 字段给出目录），按其中的全部内容执行，包括开头的版本核对和末尾的汇报。',
        '',
        '- 一项失败或被用户拒绝时，按该提示词的要求写好记录，继续处理下一项。',
        '- 不要合并或省略各能力自己的步骤，也不要处理未列入适用范围的能力。',
        '- 同步本身不单独写记录。',
        '',
        '## 6. 汇总',
        '',
        '处理完后回复一张表：能力名称、版本、动作（接入 / 升级 / 跳过）、结果（已接入 / 未达成及原因）。写入的记录会让已打开的 Agent Workbench 自动刷新状态。',
        ''
    ];
    let section = 0;
    return lines.map(line => (/^## \d+\. /.test(line) ? line.replace(/^## \d+\./, '## ' + (++section) + '.') : line)).join('\n');
}

/** 每份提示词末尾统一追加的汇报约定。 */
function reportContract({ displayHome, host, declaration, digest, operation, followUp = false }) {
    const targets = recordTargets(displayHome, host, declaration);
    const lines = [
        '',
        '---',
        '',
        followUp ? '## 汇报本机入口（必做）' : '## 汇报（必做，最后一步）',
        '',
        followUp ? '本机入口完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后继续下面的「同步当前项目的能力」。'
            : '完成后，无论成功与否，都按记录格式写入一份 JSON 记录，然后再回复用户。',
        '',
        '- 路径中的 ~ 指当前用户的主目录，不要换成其他用户的绝对路径。目录不存在时先创建。',
        '- 无法写入记录时（例如受沙箱限制），在回复中说明原因，并附上完整的记录 JSON，请用户放到上述位置。',
        '- 记录格式：' + shown(displayHome, 'schema', 'record-v1.json'),
        '- 记录位置：' + targets.map(target => target.label + ' → ' + target.file).join('；'),
        '- 固定字段：schemaVersion=1，capabilityId=' + declaration.id + '，capabilityVersion=' + declaration.version +
            '，digest=' + digest + '，host=' + host + '，operation=' + operation,
        '- scope：' + (declaration.scope.type === 'repository'
            ? '{"type":"repository","repository":"<上面对应的仓库标识>","worktree":"<执行时的工作树路径>"}' : '{"type":"generic"}'),
        '- 需要用户授权、登录或提供信息时，先打开授权页或明确提示用户操作，等待用户完成并复核后再写记录；不要先写未达成再让用户事后处理。只有用户明确表示本轮无法完成或等待超时，才记为 not-achieved。',
        '- result：所有目标状态都通过验证时为 achieved，否则为 not-achieved 并在 reason 中说明原因。',
        '- verification：每条验证标准一项，写明 id、target、passed 和 evidence（实际看到的结果）。',
        '- placements：实际写入的位置，如 {"type":"context-block","path":"<文件>","blockId":"' + declaration.id + '"}。',
        '- reportedAt：写入记录时运行 `date -u +%Y-%m-%dT%H:%M:%SZ` 得到的当前时间，不要估算或沿用其他记录的时间。',
        '- 不得在记录中写入令牌、密钥或其他凭据。',
        '- 写入记录即通知 Agent Workbench，已打开的工作台会自动刷新状态，无需其他操作。',
        ''
    ];
    if (operation === 'remove') { lines.splice(9, 0, '解除时 verification 记录已删除的落位，result 为 achieved。', ''); }
    return lines.join('\n');
}

/** 环境清单渲染成提示词中的表格，供 Agent 和成员核对。 */
function environmentsTable(environments) {
    const rows = environments.map(env => '| ' + [env.id, env.name, env.product, env.enabled ? '启用' : '未启用', env.mcp, env.page.url,
        env.page.serverLabel, env.defaults.subjectId].join(' | ') + ' |');
    return ['| 环境 id | 名称 | 产品 | 状态 | MCP 登记名 | 页面地址 | 选服标签 | 默认关卡 |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

function renderCapability({ declaration, files, environments, assets = {} }, { home, displayHome, hosts, appVersion }) {
    const digest = digestOf(declaration, files, displayHome, assets);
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
        ...(environments ? {
            environmentsTable: environmentsTable(environments),
            enabledMcps: environments.filter(env => env.enabled).map(env => '`' + env.mcp + '`').join('、'),
            environmentCount: String(environments.length)
        } : {}),
        repositories: declaration.scope.type === 'repository' ? declaration.scope.repositories.map(normalizeRepository).join('、') : ''
    };
    for (const [name, content] of Object.entries(assets)) { output[path.join('assets', ...name.split('/'))] = content; }
    for (const doc of declaration.docs || []) {
        output[path.join('docs', path.basename(doc))] = renderTemplate(files[doc], base);
    }
    for (const host of supportedHosts(declaration, hosts)) {
        const hostParams = { ...base, host: { id: host, ...hosts[host] } };
        // 接入方式中的说明文字也可引用参数，先按本宿主渲染。
        const placement = Object.fromEntries(Object.entries(declaration.hosts[host])
            .map(([key, value]) => [key, typeof value === 'string' ? renderTemplate(value, hostParams) : value]));
        const params = { ...hostParams, placement };
        if (declaration.block) {
            const markers = blockMarkers(declaration.blockId || declaration.id, declaration.version);
            params.blockContent = [markers.begin, renderTemplate(files[declaration.block], params).trim(), markers.end].join('\n');
            params.blockBegin = markers.begin.replace(/ v=.*$/, '');
            params.blockEnd = markers.end;
            output[path.join('blocks', host + '.md')] = params.blockContent + '\n';
        }
        for (const operation of OPERATIONS) {
            // 本机入口的接入和升级提示词包含同步：入口完成后，一次处理当前项目的其余全部适用能力。
            const followUp = declaration.id === ACCESS_ID && operation !== 'remove';
            const text = versionGate({ displayHome, declaration, digest, appVersion }) +
                renderTemplate(files[declaration.prompts[operation]], params).trimEnd() + '\n' +
                reportContract({ displayHome, host, declaration, digest, operation, followUp }) +
                (followUp ? '\n' + syncPrompt({ displayHome, host, hostInfo: hosts[host], appVersion, embedded: true }) : '');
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
            // assets/private 下是随包团队凭据，只允许本人读取。
            const isPrivate = name.split(path.sep).slice(0, 2).join('/') === 'assets/private';
            await fs.writeFile(file, content, isPrivate ? { mode: 0o600 } : undefined);
            if (isPrivate) { await fs.chmod(file, 0o600); }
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
        recordFiles: declaration.scope.type === 'repository'
            ? Object.fromEntries(declaration.scope.repositories.map(repo => {
                const scope = { type: 'repository', repository: normalizeRepository(repo) };
                return [scope.repository, recordFileName(declaration.id, scope)];
            }))
            : { '*': recordFileName(declaration.id, { type: 'generic' }) },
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
    for (const [host, hostInfo] of Object.entries(hosts)) {
        const file = path.join(home, 'catalog', 'sync', host + '.md');
        const next = syncPrompt({ displayHome, host, hostInfo, appVersion });
        let current = null;
        try { current = await fs.readFile(file, 'utf8'); } catch { current = null; }
        if (current !== next) { await writeAtomic(file, next); }
    }
    {
        const file = path.join(home, 'catalog', 'sync', 'all.md');
        const next = allHostsPrompt({ hosts, appVersion, shown: (...parts) => shown(displayHome, ...parts) });
        let current = null;
        try { current = await fs.readFile(file, 'utf8'); } catch { current = null; }
        if (current !== next) { await writeAtomic(file, next); }
    }
    const indexFile = path.join(home, 'catalog', 'index.json');
    const nextIndex = JSON.stringify(index, null, 2) + '\n';
    let currentIndex = null;
    try { currentIndex = await fs.readFile(indexFile, 'utf8'); } catch { currentIndex = null; }
    if (currentIndex !== nextIndex) { await writeAtomic(indexFile, nextIndex); }
    return {
        home, hosts, written,
        capabilities: rendered.map(entry => ({ declaration: entry.item.declaration, digest: entry.digest, versionDir: entry.versionDir, environments: entry.item.environments || null }))
    };
}

async function readSyncPrompt({ home = defaultHome(), host }) {
    if (!/^[a-z]+$/.test(host || '')) { throw new Error('宿主无效'); }
    return fs.readFile(path.join(home, 'catalog', 'sync', host + '.md'), 'utf8');
}

async function readPublishedPrompt({ home = defaultHome(), id, version, host, operation }) {
    if (!OPERATIONS.includes(operation)) { throw new Error('不支持的提示词类型'); }
    return fs.readFile(path.join(home, 'catalog', id, version, 'prompts', host, operation + '.md'), 'utf8');
}

module.exports = { HOME_NAME, defaultHome, displayHomeFor, readSyncPrompt, publishWorkbenchHome, readPublishedPrompt, blockMarkers, recordTargets, digestOf };