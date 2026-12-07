'use strict';

/**
 * Agent 汇报的本机记录（record-v1）与工作台的状态判定。
 * 记录只描述本机状态，不作为安全边界。
 */

const crypto = require('node:crypto');
const { normalizeRepository, secretKeys } = require('./capability-declaration');

const RECORD_SCHEMA_VERSION = 1;
const ACCESS_ID = 'workbench-access';
const STATUS = Object.freeze({
    notInstalled: 'not-installed', achieved: 'achieved', upgrade: 'upgrade-available',
    notAchieved: 'not-achieved', abnormal: 'abnormal', notApplicable: 'not-applicable', unsupported: 'unsupported'
});
const STATUS_LABELS = Object.freeze({
    'not-installed': '未接入', achieved: '已接入', 'upgrade-available': '待升级',
    'not-achieved': '未达成', abnormal: '异常', 'not-applicable': '无需接入', unsupported: '不支持'
});

const RECORD_SCHEMA = Object.freeze({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Agent Workbench 本机记录 v1',
    type: 'object',
    required: ['schemaVersion', 'capabilityId', 'capabilityVersion', 'digest', 'host', 'scope', 'operation', 'result',
        'verification', 'placements', 'reportedAt'],
    properties: {
        schemaVersion: { const: RECORD_SCHEMA_VERSION },
        capabilityId: { type: 'string' },
        capabilityVersion: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+$' },
        digest: { type: 'string', description: '提示词中给出的能力内容摘要' },
        host: { enum: ['codex', 'claude', 'dsh'] },
        scope: {
            type: 'object', required: ['type'],
            properties: { type: { enum: ['generic', 'repository'] }, repository: { type: 'string' }, worktree: { type: 'string' } }
        },
        operation: { enum: ['access', 'upgrade', 'remove'] },
        result: { enum: ['achieved', 'not-achieved'] },
        verification: {
            type: 'array',
            items: {
                type: 'object', required: ['id', 'target', 'passed', 'evidence'],
                properties: { id: { type: 'string' }, target: { type: 'string' }, passed: { type: 'boolean' }, evidence: { type: 'string' } }
            }
        },
        placements: {
            type: 'array',
            items: {
                type: 'object', required: ['type', 'path'],
                properties: { type: { enum: ['context-block', 'hook', 'skill-dir'] }, path: { type: 'string' }, blockId: { type: 'string' } }
            }
        },
        reason: { type: 'string', description: '未达成时的原因' },
        reportedAt: { type: 'string', format: 'date-time' },
        member: { type: 'string' },
        machine: { type: 'string' }
    }
});

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function scopeKey(scope) {
    if (!scope || scope.type !== 'repository') { return ''; }
    const repo = normalizeRepository(scope.repository);
    return repo ? crypto.createHash('sha256').update(repo).digest('hex').slice(0, 12) : '';
}

function recordFileName(capabilityId, scope) {
    if (capabilityId === ACCESS_ID) { return '_access.json'; }
    const key = scopeKey(scope);
    return capabilityId + (key ? '@' + key : '') + '.json';
}

function secretsInRecord(value, prefix = '') {
    if (Array.isArray(value)) { return value.flatMap((item, index) => secretsInRecord(item, prefix + '[' + index + ']')); }
    if (!isObject(value)) { return []; }
    const own = secretKeys(Object.fromEntries(Object.keys(value).map(key => [key, null])), prefix);
    return [...own, ...Object.entries(value).flatMap(([key, item]) => secretsInRecord(item, prefix ? prefix + '.' + key : key))];
}

/** 按 record-v1 校验一份记录；declaration 可选，用于核对每条目标状态是否都有验证结论。 */
function validateRecord(record, declaration) {
    const errors = [];
    if (!isObject(record)) { return ['记录必须是 JSON 对象']; }
    if (record.schemaVersion !== RECORD_SCHEMA_VERSION) { return ['记录格式版本不受支持：' + record.schemaVersion]; }
    for (const field of RECORD_SCHEMA.required) { if (record[field] === undefined) { errors.push('缺少字段 ' + field); } }
    if (errors.length) { return errors; }
    if (!/^\d+\.\d+\.\d+$/.test(record.capabilityVersion)) { errors.push('capabilityVersion 格式不正确'); }
    if (!['codex', 'claude', 'dsh'].includes(record.host)) { errors.push('host 不正确'); }
    if (!['access', 'upgrade', 'remove'].includes(record.operation)) { errors.push('operation 不正确'); }
    if (!['achieved', 'not-achieved'].includes(record.result)) { errors.push('result 不正确'); }
    if (!isObject(record.scope) || !['generic', 'repository'].includes(record.scope.type)) { errors.push('scope 不正确'); }
    else if (record.scope.type === 'repository' && !normalizeRepository(record.scope.repository)) { errors.push('scope.repository 缺失'); }
    if (Number.isNaN(Date.parse(record.reportedAt))) { errors.push('reportedAt 不是有效时间'); }
    if (!Array.isArray(record.verification)) { errors.push('verification 必须是数组'); }
    else {
        for (const item of record.verification) {
            if (!isObject(item) || typeof item.passed !== 'boolean' || typeof item.target !== 'string' ||
                typeof item.evidence !== 'string' || !item.evidence.trim()) {
                errors.push('验证结论需要 id、target、passed 和非空 evidence');
                break;
            }
        }
    }
    if (!Array.isArray(record.placements) || record.placements.some(item => !isObject(item) || typeof item.path !== 'string')) {
        errors.push('placements 格式不正确');
    }
    for (const key of secretsInRecord(record)) { errors.push('记录不得包含凭据字段：' + key); }
    if (!errors.length && declaration && record.operation !== 'remove' && record.result === 'achieved') {
        const covered = new Set(record.verification.filter(item => item.passed).map(item => item.target));
        for (const target of declaration.targetStates) {
            if (!covered.has(target.id)) { errors.push('目标状态 ' + target.id + ' 缺少通过的验证结论'); }
        }
    }
    return errors;
}

function compareVersions(left, right) {
    const a = String(left).split('.').map(Number);
    const b = String(right).split('.').map(Number);
    for (let i = 0; i < 3; i += 1) { if ((a[i] || 0) !== (b[i] || 0)) { return (a[i] || 0) - (b[i] || 0); } }
    return 0;
}

/**
 * 判定一项能力在一个宿主和作用范围上的状态。
 * probes 为只读探测结果 [{ id, ok, detail }]；recordErrors 为 validateRecord 的结果。
 */
function computeStatus({ declaration, record, recordErrors = [], probes = [], currentDigest }) {
    if (!record || record.operation === 'remove') { return { status: STATUS.notInstalled, reasons: [] }; }
    if (recordErrors.length) { return { status: STATUS.abnormal, reasons: recordErrors }; }
    if (record.result === 'not-achieved') {
        const failed = record.verification.filter(item => !item.passed).map(item => item.target + '：' + item.evidence);
        return { status: STATUS.notAchieved, reasons: record.reason ? [record.reason, ...failed] : failed };
    }
    const failed = probes.filter(probe => !probe.ok);
    if (failed.length) {
        // 探测可给出更具体的状态（如仓库迁移未完成为未达成）；未给出时视为异常。
        const status = failed.some(probe => !probe.status || probe.status === STATUS.abnormal) ? STATUS.abnormal : STATUS.notAchieved;
        return { status, reasons: failed.map(probe => probe.detail) };
    }
    if (compareVersions(record.capabilityVersion, declaration.version) < 0) {
        return { status: STATUS.upgrade, reasons: ['本机为 ' + record.capabilityVersion + '，当前版本 ' + declaration.version] };
    }
    // 版本相同但能力内容（提示词、随包文件）已更新：记录对应的是较早的内容，需要升级。
    if (currentDigest && record.digest !== currentDigest) {
        return { status: STATUS.upgrade, reasons: ['能力内容已更新（版本 ' + declaration.version + '），本机记录对应较早的内容，请用升级提示词重新对齐'] };
    }
    return { status: STATUS.achieved, reasons: [] };
}

module.exports = {
    RECORD_SCHEMA_VERSION, RECORD_SCHEMA, ACCESS_ID, STATUS, STATUS_LABELS,
    scopeKey, recordFileName, validateRecord, compareVersions, computeStatus
};