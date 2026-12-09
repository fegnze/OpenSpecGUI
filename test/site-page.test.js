'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build, readCapabilities, BLURBS } = require('../scripts/build-site');

const pageFile = path.join(__dirname, '..', 'site', 'index.html');

test('产品页的能力清单与 src/capabilities 的声明一致，改了声明需运行 npm run site:build', () => {
    const html = fs.readFileSync(pageFile, 'utf8');
    assert.equal(build(html), html);
});

test('每项能力都有页面说明，页面说明没有多余项', () => {
    const ids = readCapabilities().map(item => item.id).sort();
    assert.deepEqual(Object.keys(BLURBS).sort(), ids);
});

test('产品页引用的本地图片都存在，下载地址只指向团队发布站点', () => {
    const html = fs.readFileSync(pageFile, 'utf8');
    for (const [, src] of html.matchAll(/(?:src|href)="(images\/[^"]+)"/g)) {
        assert.ok(fs.existsSync(path.join(path.dirname(pageFile), src)), src);
    }
    const downloads = [...html.matchAll(/https:\/\/[^"'\s)]+\.zip/g)].map(match => match[0]);
    assert.ok(downloads.length >= 2);
    for (const url of downloads) { assert.ok(url.startsWith('https://ali-slots-res.me2zengame.com:8445/agent-workbench/darwin/'), url); }
});

test('产品页不含用户主目录的绝对路径，也不内联任何令牌', () => {
    const html = fs.readFileSync(pageFile, 'utf8');
    assert.doesNotMatch(html, /\/Users\/[a-z0-9_-]+\//i);
    assert.doesNotMatch(html, /Bearer\s|client_secret|api[_-]?key/i);
});
