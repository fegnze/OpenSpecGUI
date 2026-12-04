'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRecord, computeStatus, recordFileName, STATUS, STATUS_LABELS, RECORD_SCHEMA } = require('../src/core/capability-records');

const declaration = {
    id: 'sample-rule', version: '1.2.0',
    targetStates: [{ id: 'T1', description: 'a' }, { id: 'T2', description: 'b' }]
};

function record(overrides = {}) {
    return {
        schemaVersion: 1, capabilityId: 'sample-rule', capabilityVersion: '1.2.0', digest: 'abc', host: 'codex',
        scope: { type: 'repository', repository: 'github.com/luckyzen/worldtourcasino', worktree: '/tmp/wtc' },
        operation: 'access', result: 'achieved',
        verification: [
            { id: 'V1', target: 'T1', passed: true, evidence: '区块存在' },
            { id: 'V2', target: 'T2', passed: true, evidence: 'openspec 2.2.0' }
        ],
        placements: [{ type: 'context-block', path: '~/.codex/AGENTS.md', blockId: 'sample-rule' }],
        reportedAt: '2026-12-01T03:00:00.000Z',
        ...overrides
    };
}

test('合格的记录通过校验', () => {
    assert.deepEqual(validateRecord(record(), declaration), []);
});

test('缺少字段、格式版本不符和含凭据字段时给出具体问题', () => {
    const missing = record();
    delete missing.digest;
    assert.ok(validateRecord(missing).includes('缺少字段 digest'));
    assert.deepEqual(validateRecord(record({ schemaVersion: 2 })), ['记录格式版本不受支持：2']);
    const secret = validateRecord(record({ placements: [{ type: 'hook', path: 'x', accessToken: 'y' }] }));
    assert.ok(secret.some(message => message.includes('记录不得包含凭据字段')));
});

test('声称已接入但缺少验证证据时判为异常', () => {
    const incomplete = record({ verification: [{ id: 'V1', target: 'T1', passed: true, evidence: 'ok' }] });
    const errors = validateRecord(incomplete, declaration);
    assert.deepEqual(errors, ['目标状态 T2 缺少通过的验证结论']);
    assert.equal(computeStatus({ declaration, record: incomplete, recordErrors: errors }).status, STATUS.abnormal);
    const emptyEvidence = record({ verification: [{ id: 'V1', target: 'T1', passed: true, evidence: ' ' }] });
    assert.ok(validateRecord(emptyEvidence).some(message => message.includes('非空 evidence')));
});

test('状态判定覆盖设计中的状态表', () => {
    const cases = [
        ['没有记录', { record: null }, STATUS.notInstalled],
        ['已解除', { record: record({ operation: 'remove' }) }, STATUS.notInstalled],
        ['未达成', { record: record({ result: 'not-achieved', verification: [{ id: 'V1', target: 'T1', passed: false, evidence: '缺少区块' }] }) }, STATUS.notAchieved],
        ['格式无效', { record: record(), recordErrors: ['缺少字段 digest'] }, STATUS.abnormal],
        ['探测与记录不符', { record: record(), probes: [{ id: 'V1', ok: false, detail: '区块缺失' }] }, STATUS.abnormal],
        ['版本落后', { record: record({ capabilityVersion: '1.1.9' }) }, STATUS.upgrade],
        ['已接入', { record: record(), probes: [{ id: 'V1', ok: true }] }, STATUS.achieved]
    ];
    for (const [name, input, expected] of cases) {
        assert.equal(computeStatus({ declaration, ...input }).status, expected, name);
    }
});

test('异常和未达成带上原因', () => {
    const result = computeStatus({ declaration, record: record(), probes: [{ id: 'V1', ok: false, detail: '区块缺失' }] });
    assert.deepEqual(result.reasons, ['区块缺失']);
    const failed = computeStatus({ declaration, record: record({ result: 'not-achieved', reason: 'CLI 未安装',
        verification: [{ id: 'V2', target: 'T2', passed: false, evidence: 'command not found' }] }) });
    assert.deepEqual(failed.reasons, ['CLI 未安装', 'T2：command not found']);
});

test('记录文件名按能力和仓库区分，本机接入使用固定文件名', () => {
    const scope = { type: 'repository', repository: 'git@github.com:LuckyZen/WorldTourCasino.git' };
    assert.equal(recordFileName('sample-rule', scope), recordFileName('sample-rule', { type: 'repository', repository: 'https://github.com/luckyzen/worldtourcasino' }));
    assert.match(recordFileName('sample-rule', scope), /^sample-rule@[0-9a-f]{12}\.json$/);
    assert.equal(recordFileName('sample-rule', { type: 'generic' }), 'sample-rule.json');
    assert.equal(recordFileName('workbench-access', { type: 'generic' }), '_access.json');
});

test('记录格式文件列出全部必填字段', () => {
    assert.ok(RECORD_SCHEMA.required.includes('verification'));
    assert.equal(RECORD_SCHEMA.properties.schemaVersion.const, 1);
});
test('探测给出未达成状态时采用该状态，未给出时视为异常', () => {
    const declaration = { id: 'x', version: '1.0.0', verification: [{ id: 'V1', target: 'T1' }] };
    const base = { schemaVersion: 1, capabilityId: 'x', capabilityVersion: '1.0.0', digest: 'd', host: 'codex', scope: { type: 'generic' },
        operation: 'access', result: 'achieved', verification: [{ id: 'V1', target: 'T1', passed: true, evidence: 'ok' }], placements: [], reportedAt: '2026-12-03T00:00:00Z' };
    const pending = computeStatus({ declaration, record: base, probes: [{ id: 'V1', ok: false, status: 'not-achieved', detail: '当前分支缺少主分支 classic_vegas 的仓库迁移' }] });
    assert.equal(pending.status, STATUS.notAchieved);
    assert.deepEqual(pending.reasons, ['当前分支缺少主分支 classic_vegas 的仓库迁移']);
    const mixed = computeStatus({ declaration, record: base, probes: [{ id: 'V1', ok: false, status: 'not-achieved', detail: 'a' }, { id: 'V2', ok: false, detail: 'b' }] });
    assert.equal(mixed.status, STATUS.abnormal);
    assert.equal(STATUS_LABELS.achieved, '已接入');
});

test('记录摘要与当前摘要不同时为待升级，未提供当前摘要时不比较', () => {
    const declaration = { id: 'x', version: '1.0.0', verification: [{ id: 'V1', target: 'T1' }] };
    const record = { schemaVersion: 1, capabilityId: 'x', capabilityVersion: '1.0.0', digest: 'old', host: 'codex', scope: { type: 'generic' },
        operation: 'access', result: 'achieved', verification: [{ id: 'V1', target: 'T1', passed: true, evidence: 'ok' }], placements: [], reportedAt: '2026-12-04T00:00:00Z' };
    assert.equal(computeStatus({ declaration, record, currentDigest: 'new' }).status, STATUS.upgrade);
    assert.equal(computeStatus({ declaration, record, currentDigest: 'old' }).status, STATUS.achieved);
    assert.equal(computeStatus({ declaration, record }).status, STATUS.achieved);
});
