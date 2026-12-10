'use strict';
/**
 * 把能力清单同步进产品下载介绍页 site/index.html 的表格。
 * 名称、类型、版本、范围取自 src/capabilities 下的声明；一句话作用写在下面的 BLURBS 里，
 * 新增能力缺少说明时直接报错，避免页面悄悄过期。
 * 用法：node scripts/build-site.js [--check]   （--check 只校验页面是否已是最新，不写文件）
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pageFile = path.join(root, 'site', 'index.html');

const BLURBS = {
    'workbench-access': '写入入口并公开能力索引',
    'portable-paths': '仓库文档只用相对路径',
    'openspec-driven-development': '团队基线 OpenSpec 2.2.0，规范驱动开发',
    'archive-synced-specs': '归档前先同步增量规范',
    'git-commit': '两批次提交推送，自带脚本与规则',
    'feishu-defect-agent': '接通飞书项目缺陷与代码工程',
    'wtc-new-account': '在测试环境建号并造高等级账号',
    'cv-test1': '管理测试环境数据与活动',
    'cv-test2': '管理 CV 测试二服数据与活动',
    'cv-test3': '管理 CV 测试三服数据与活动',
    'cv-test4': '管理 CV 测试四服数据与活动',
    'cv-simulator': '管理 CV 模拟服数据与活动',
    'dh-test': '管理 DoubleHit 测试服数据',
    'feishu': '官方 lark-cli 与官方 Skills',
    'google-drive': '官方 gws 与官方 Skills'
};
const KINDS = { rule: ['规则', 'rule', 0], skill: ['Skill', 'skill', 1], mcp: ['MCP', 'mcp', 2], tool: ['Tool', 'tool', 3] };

function escapeHtml(text) { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function readCapabilities() {
    const catalog = JSON.parse(fs.readFileSync(path.join(root, 'src', 'capabilities', 'catalog.json'), 'utf8'));
    return catalog.filter(entry => entry.delivery === 'prompt').map(entry => {
        const declaration = JSON.parse(fs.readFileSync(path.join(root, 'src', 'capabilities', entry.source), 'utf8'));
        if (!KINDS[declaration.kind]) { throw new Error('页面不认识的能力类型：' + declaration.kind); }
        if (!BLURBS[declaration.id]) { throw new Error('请在 scripts/build-site.js 的 BLURBS 中为新增能力补充一句话说明：' + declaration.id); }
        return { id: declaration.id, name: declaration.name, kind: declaration.kind, version: declaration.version,
            scope: declaration.scope.type === 'repository' ? 'WTC' : '通用', blurb: BLURBS[declaration.id] };
    }).sort((a, b) => KINDS[a.kind][2] === KINDS[b.kind][2] ? 0 : (a.id === 'workbench-access' ? -1 : b.id === 'workbench-access' ? 1 : 0));
}

function renderRows(capabilities) {
    // 规则在前，其余按 Skill、MCP、Tool；本机接入固定第一。
    const rank = item => (item.id === 'workbench-access' ? -1 : KINDS[item.kind][2]);
    const sorted = capabilities.slice().sort((a, b) => rank(a) - rank(b));
    return sorted.map(item => {
        const [label, cls] = KINDS[item.kind];
        return '    <tr><td class="n">' + escapeHtml(item.name) + '</td><td><span class="pill ' + cls + '">' + label + '</span></td><td class="v">' +
            item.version + '</td><td>' + item.scope + '</td><td>' + escapeHtml(item.blurb) + '</td></tr>';
    }).join('\n');
}

function build(html) {
    const capabilities = readCapabilities();
    const start = html.indexOf('<table id="cap-table">');
    if (start < 0) { throw new Error('页面中找不到 id="cap-table" 的表格'); }
    const headEnd = html.indexOf('</tr>', start) + '</tr>'.length;
    const end = html.indexOf('</table>', headEnd);
    let next = html.slice(0, headEnd) + '\n' + renderRows(capabilities) + '\n  ' + html.slice(end);
    next = next.replace(/(<span id="cap-count">)\d+(<\/span>)/, '$1' + capabilities.length + '$2');
    return next;
}

if (require.main === module) {
    const html = fs.readFileSync(pageFile, 'utf8');
    const next = build(html);
    if (process.argv.includes('--check')) {
        if (next !== html) { console.error('site/index.html 的能力清单与声明不一致，请运行 npm run site:build'); process.exit(1); }
        console.log('site/index.html 能力清单已是最新');
    } else if (next !== html) {
        fs.writeFileSync(pageFile, next);
        console.log('已更新 site/index.html 的能力清单');
    } else { console.log('site/index.html 无需更新'); }
}

module.exports = { build, readCapabilities, renderRows, BLURBS };
