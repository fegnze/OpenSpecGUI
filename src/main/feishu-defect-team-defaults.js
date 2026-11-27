'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const teamDefaults = Object.freeze({
    appId: 'cli_a95602d5d2385cc2',
    callbackUrl: 'https://ali-slots-res.me2zengame.com:1771/oauth/feishu/callback'
});
const teamRepository = /^(?:git@github\.com:|(?:https:\/\/|ssh:\/\/git@)github\.com\/)luckyzen\/worldtourcasino(?:\.git)?\/?$/i;

/** Match the team's repository identity, including linked worktrees. */
async function teamProjectLink(root) {
    try {
        const dotGit = await fs.lstat(path.join(root, '.git'));
        if (!dotGit.isDirectory() && !dotGit.isFile()) { return ''; }
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
        const { stdout } = await exec('/usr/bin/git', ['config', '--local', '--no-includes', '--get', 'remote.origin.url'],
            { cwd: root, env, timeout: 2000, maxBuffer: 4096 });
        return teamRepository.test(stdout.trim()) ? 'https://project.feishu.cn/lots/overview' : '';
    } catch { return ''; }
}

module.exports = { teamDefaults, teamProjectLink };
