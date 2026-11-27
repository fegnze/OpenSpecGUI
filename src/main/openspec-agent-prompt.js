'use strict';

const LIMIT = 7600;

function describe(entry) {
    if (!entry) { return '未检查'; }
    const labels = { ready: '可用', missing: '未安装', mismatch: '版本不匹配', unavailable: '不可用', 'path-required': '不在 PATH',
        incomplete: '不完整' };
    return (entry.version ? entry.version + ' ' : '') + (labels[entry.status] || entry.status);
}

/**
 * 生成可复制给成员自己 Agent 的接入/升级提示词。确定性步骤由工作台一键完成，
 * 提示词负责项目特有的残留：自写脚本、规则文档、治理规范中对旧接入的引用。
 */
function openspecAgentPrompt({ root, snapshot, baseline }) {
    const version = snapshot.version || baseline.version;
    const project = snapshot.project || {};
    const files = (project.files || []).slice(0, 20);
    const lines = [
        '请帮我把这个仓库接入 Agent Workbench 统一管理的 OpenSpec，并清理项目自带的旧接入。',
        '',
        '## 背景',
        '- 仓库根目录：' + root,
        '- 团队基线：OpenSpec ' + version + '（npm 安装需要 Node.js ' + baseline.node + '）。CLI 和官方 Skills 安装在本机全局：Skills 在 ~/.agents/skills/，Claude Code 通过 ~/.claude/skills/ 中的链接读取。',
        '- 项目不再锁定 OpenSpec 版本，也不提交官方生成的 Skills 或 commands。OpenSpec 2.x 已移除 /opsx:* 命令：Claude Code 和 DeepSeek Harness 用 /openspec 路由或 /openspec-propose、/openspec-apply-change、/openspec-archive-change 等独立 Skill，Codex 用 $openspec 或 $openspec-*。',
        '',
        '## 工作台检查结果',
        '- 本机 OpenSpec CLI：' + describe(snapshot.cli) + '；全局 Skills：' + describe(snapshot.skills) +
            '；Node.js：' + describe(snapshot.node) + '；npm：' + describe(snapshot.npm),
        '- 项目：' + (project.status === 'legacy' ? '仍自带接入' + (project.version ? '（锁定 ' + project.version + '）' : '') :
            project.status === 'managed' ? '已改用全局接入' : '无法确定'),
        files.length ? '- 仓库内残留的官方生成文件：' + files.join('、') + ((project.files || []).length > files.length ? ' 等' : '') : null,
        snapshot.message ? '- 工作台提示：' + snapshot.message : null,
        '',
        '## 请按顺序处理',
        '1. 运行 `openspec --version`，结果应为 ' + version + '。不一致时停下来，请我在 Agent Workbench「能力绑定 → 使用 OpenSpec 进行规范驱动开发 → OpenSpec 依赖」点击一键安装或一键升级，不要自行改动全局安装。',
        '2. package.json 仍声明 @fission-ai/openspec 时移除它，并用项目的包管理器只同步锁文件（npm 用 `npm uninstall --package-lock-only --ignore-scripts @fission-ai/openspec`）。',
        '3. 在仓库根目录运行 `openspec init --scope global --tools claude,codex,dsh --force --no-animation`。它会把 Skills 装到全局，并删除仓库内未被改动的官方生成文件。官方保留的已改动文件，逐个说明差异后再决定删除或迁入项目规则。',
        '4. 搜索并修正仓库中对旧接入的引用，包括 `/opsx:`、`upgrade:openspec`、`openspec update`、`generatedBy`、旧版本号' +
            (project.version ? ' ' + project.version : '') + '、`node_modules/.bin/openspec`、`.claude/commands/opsx`、`.openspec-target`，以及检查这些文件、锁定版本或生成清单的自写脚本、测试、npm scripts、CI 和 AGENTS.md / CLAUDE.md / README。只依赖旧接入的治理脚本可以删除；仍有用的检查改为调用全局 `openspec`。',
        '5. 项目规则或 openspec/specs 中的治理规范要求这类变更走 OpenSpec 流程时，先用 /openspec-propose（Codex 用 $openspec-propose）创建 Change，并同步修订相关规范，再修改。',
        '6. 运行项目的 OpenSpec 检查（例如 `npm run check:openspec`，或 `openspec validate --all --strict --no-interactive`），如实报告结果。区分本次引入的问题和 2.x 更严格校验暴露的既有问题。',
        '7. 不要提交或推送，不要修改除第 3 步官方命令外的用户全局配置。最后列出全部改动，等待我审阅；提示我回到工作台点击一键检查，确认显示「依赖已就绪」，再开启宿主新会话。'
    ].filter(line => line !== null);
    const text = lines.join('\n');
    return text.length > LIMIT ? text.slice(0, LIMIT) : text;
}

module.exports = { openspecAgentPrompt };
