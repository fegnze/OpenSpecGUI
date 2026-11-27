'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readTarget } = require('./installed-capability-files');

const launcher = 'scripts/run-installed.cjs';

function skillInstructions(content) {
    if (content.includes('workbench_feishu_defect_run')) { return content; }
    const command = '从当前工作树运行 `node "<Skill 所在目录>/' + launcher + '" doctor`，其中路径使用宿主发现的 Skill 目录。' +
        '后续命令沿用同一脚本，并把 `doctor` 换成对应子命令。运行器使用接入时保存的项目配置与本机凭据。';
    return content
        .replace(/(## 入口与按需资料\r?\n\r?\n)[^\r\n]*工作台[^\r\n]*/, '$1' + command)
        .replace('通过工作台入口运行', '通过本 Skill 的运行脚本执行')
        .replace('应用升级后也沿用这一入口和原编号。', '更新能力后沿用原编号。');
}

async function planSkillCopy({ file, id, snapshot, previous, remove }) {
    const directory = path.dirname(file);
    const prior = previous?.nativeFiles ?? (previous?.registration ? [previous.registration] : []);
    if (previous?.registration && previous.registration.file !== file) {
        throw new Error('接入文件路径已变化，请先解除旧接入');
    }
    const wanted = new Map();
    if (!remove) {
        for (const entry of snapshot.files) {
            const destination = path.resolve(directory, entry.path);
            if (!destination.startsWith(directory + path.sep)) { throw new Error('Skill 文件路径无效'); }
            const data = Buffer.from(entry.data, 'base64');
            const content = data.toString('utf8');
            if (!Buffer.from(content).equals(data)) { throw new Error('此 Skill 文件无法作为文本安装：' + entry.path); }
            wanted.set(destination, { content: id === 'feishu-defect-agent' && entry.path === 'SKILL.md'
                ? skillInstructions(content) : content, mode: entry.executable ? 0o700 : 0o600 });
        }
        if (id === 'feishu-defect-agent') {
            wanted.set(path.join(directory, launcher), { mode: 0o600,
                content: await fs.readFile(path.join(__dirname, 'installed-skill-command.cjs'), 'utf8') });
        }
    }
    const edits = [];
    const nativeFiles = [];
    const priorFiles = new Map(prior.map(entry => [entry.file, entry]));
    for (const target of new Set([...wanted.keys(), ...priorFiles.keys()])) {
        if (!target.startsWith(directory + path.sep)) { throw new Error('Skill 安装记录路径无效'); }
        const before = await readTarget(target);
        const old = priorFiles.get(target);
        const next = wanted.get(target);
        if (!next && old?.content !== before.content) { continue; }
        const owned = old?.content === before.content;
        const original = owned ? old.original : before.content;
        const originalMode = owned ? old.originalMode ?? before.mode : before.mode;
        const { content, mode } = next || { content: original, mode: originalMode };
        if (content !== before.content || (content !== null && mode !== before.mode)) {
            edits.push({ path: target, before: before.content, after: content, mode });
        }
        if (next) { nativeFiles.push({ file: target, content, mode, original, originalMode }); }
    }
    return { edits, nativeFiles, registration: nativeFiles.find(entry => entry.file === file) || null };
}

module.exports = { planSkillCopy };
