'use strict';

const fs = require('node:fs/promises');

const appIdPattern = /^cli_[A-Za-z0-9]{1,64}$/;
const actorPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const openIdPattern = /^ou_[A-Za-z0-9]{1,128}$/;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

function normalizeMapping(value) {
    if (value?.version !== 1 || typeof value.app_id !== 'string' || !appIdPattern.test(value.app_id) || !isObject(value.actors)) {
        throw new Error('飞书收件人映射缺少有效的版本、应用和账号信息');
    }
    const entries = Object.entries(value.actors).sort(([left], [right]) => left.localeCompare(right, 'en'));
    const actors = Object.fromEntries(entries.map(([actor, entry]) => {
        if (!actorPattern.test(actor) || entry?.receive_id_type !== 'open_id' ||
            typeof entry.receive_id !== 'string' || !openIdPattern.test(entry.receive_id)) {
            throw new Error('飞书收件人映射含有无效的账号条目');
        }
        return [actor, { receive_id_type: 'open_id', receive_id: entry.receive_id }];
    }));
    return { version: 1, app_id: value.app_id, actors };
}

async function readBundledMapping(file) {
    try { return normalizeMapping(JSON.parse(await fs.readFile(file, 'utf8'))); }
    catch (error) {
        if (error.code === 'ENOENT') { return null; }
        throw new Error('应用内置的飞书收件人映射无法读取');
    }
}

module.exports = { normalizeMapping, readBundledMapping };
