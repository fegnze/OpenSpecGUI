'use strict';

/**
 * 一键接入 / 升级：交给任意一个 Agent，它检测本机已有的宿主，逐个完成本机入口和当前项目全部适用能力。
 * shown(...parts) 把工作台主目录下的路径写成提示词中的显示形式（以 ~ 开头）。
 */
function allHostsPrompt({ hosts, appVersion, shown }) {
    const index = shown('catalog', 'index.json');
    const rows = Object.entries(hosts).map(([id, info]) => {
        const detect = info.detect || { paths: [info.configDir], commands: [] };
        const signs = [
            ...detect.paths.map(item => '存在 `' + item + '`'),
            ...detect.commands.map(item => '命令 `' + item + '` 可运行（`command -v ' + item + '`）')
        ];
        return '| ' + id + ' | ' + info.name + ' | ' + signs.join(' 或 ') + ' | ' + info.contextFile + ' | ' + shown('records', id) + '/ |';
    });
    return [
        '# 一键接入 / 升级 Agent Workbench',
        '',
        '本提示词由 Agent Workbench ' + appVersion + ' 生成。你将检测这台机器上有哪些宿主 Agent，对存在的宿主逐个完成本机入口和当前项目全部适用能力的接入或升级，最后汇总。路径中的 ~ 指当前用户的主目录。',
        '',
        '## 1. 核对工作台',
        '',
        '读取 ' + index + '。文件不存在时停止，告诉用户这台机器尚未安装或启动过 Agent Workbench。workbenchVersion 不是 ' + appVersion + ' 时停止，告诉用户两边的版本，请在本机 Agent Workbench 中重新复制本提示词。',
        '',
        '## 2. 检测宿主',
        '',
        '| 宿主 id | 名称 | 判定为存在 | 入口文档 | 记录目录 |',
        '|---|---|---|---|---|',
        ...rows,
        '',
        '满足"判定为存在"任一条件的宿主都要处理，包括正在运行你的这个宿主。不存在的宿主跳过，并在汇总中写明"未安装"，不要为它们创建目录或文件。',
        '',
        '## 3. 逐个宿主处理',
        '',
        '按上表顺序，一次只处理一个宿主，处理完再开始下一个（几个宿主共用 ~/.agents/skills 等位置，不要并行写入）。对每个存在的宿主：',
        '',
        '1. 读取 ' + index + '，找到 id 为 `workbench-access` 的条目，取其 prompts 目录。',
        '2. 判断动作：该宿主的记录目录下已有入口记录，或其入口文档中已有 `<!-- agent-workbench:workbench-access:begin` 区块，读取 `<prompts 目录>/<宿主 id>/upgrade.md`；否则读取 `<prompts 目录>/<宿主 id>/access.md`。入口记录的文件名由索引中该条目的 recordFiles 给出。',
        '3. 按该提示词的全部内容执行，包括开头的版本核对、末尾的汇报，以及其中"同步当前项目的能力"：它会判断并处理当前项目中适用于该宿主的全部能力。',
        '',
        '你可以直接代为操作其他宿主的文件、配置和命令行（如 `codex mcp`、`claude mcp`），各宿主的提示词写的就是这些具体步骤。注意：',
        '',
        '- 不要启动其他宿主的 Agent，也不要使用跳过权限确认的参数。',
        '- 某一步只能在该宿主自己的会话里完成（需要重启宿主、宿主拒绝你写它的配置、需要在它的界面里授权）时，不要硬做：把该宿主和能力记为未达成并写明原因，其余继续，并在汇总中告诉用户"请在该宿主里复制它自己的升级提示词完成"。',
        '- 几个宿主共用的内容（全局 CLI、登录授权、共用的 Skills 目录）第一次处理时完成，之后的宿主按验证确认已就绪即可，不要重复安装。',
        '- 需要用户授权、登录或提供信息时，按各提示词的要求打开授权页并等待，不要先写未达成。',
        '- 一个宿主失败或被用户拒绝时，写好记录，继续下一个宿主。',
        '',
        '## 4. 汇总',
        '',
        '全部处理完后回复一张表：行为宿主（含未安装的），列为本机入口和当前项目的每项适用能力，单元格写动作（接入 / 升级 / 跳过）和结果（已接入 / 未达成及原因）；表后列出需要用户在某个宿主里自己完成的事项。写入的记录会让已打开的 Agent Workbench 自动刷新状态。',
        ''
    ].join('\n');
}

module.exports = { allHostsPrompt };
