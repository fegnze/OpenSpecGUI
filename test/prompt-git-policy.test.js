'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))).flat();
}

test('随包提示词、快照和同步提示词模板不得直接运行 git rebase，只能用 git pull --rebase', async () => {
    const root = path.join(__dirname, '..');
    const files = [path.join(root, 'src', 'main', 'workbench-home.js'),
        ...(await walk(path.join(root, 'src', 'capabilities'))).filter(file => /[\\/]prompts[\\/].*\.md$/.test(file) || /[\\/]blocks[\\/]/.test(file)),
        ...(await walk(path.join(root, 'src', 'capabilities', 'skills', 'git-commit', 'skill'))).filter(file => file.endsWith('.md') && !file.endsWith('NOTICE.md')),
        ...(await walk(path.join(__dirname, 'fixtures', 'prompt-snapshots'))).filter(file => file.endsWith('.md'))];
    assert.ok(files.length > 20);
    for (const file of files) {
        const text = await fs.readFile(file, 'utf8');
        assert.doesNotMatch(text, /git\s+rebase/i, path.relative(root, file) + ' 不得出现 git rebase');
    }
});