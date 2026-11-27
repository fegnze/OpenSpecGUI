'use strict';

const { valid, gt } = require('semver');

const hosts = ['codex', 'claude', 'dsh'];
const keyFor = (projectId, host, id) => JSON.stringify([projectId, host, id]);

function needsUpdate(installed, bundled) {
    return Boolean(valid(installed) && valid(bundled) && gt(bundled, installed));
}

class RuleUpdates {
    constructor() {
        this.failures = new Map();
    }

    async update(project, installations) {
        const rules = (await installations.capabilities.entries()).filter(item => item.kind === 'rule');
        for (const host of hosts) {
            const ctx = await installations.context({ projectId: project.id, host });
            for (const { id, version } of rules) {
                const key = keyFor(project.id, host, id);
                this.failures.delete(key);
                const request = { projectId: project.id, host, capabilityId: id, action: 'update', automatic: true };
                try {
                    const { record } = await installations.ledger(ctx, id);
                    if (record?.kind !== 'rule' || !needsUpdate(record.version, version)) { continue; }
                    const plan = await installations.preview(request);
                    await installations.apply({ projectId: project.id, planId: plan.id });
                } catch (error) {
                    this.failures.set(key, { version, reason: error.message });
                }
            }
        }
    }

    annotate(result) {
        return {
            ...result,
            entries: result.entries.map(entry => {
                const failure = this.failures.get(keyFor(result.projectId, result.host, entry.id));
                if (!failure || entry.type !== 'rule' || failure.version !== entry.availableVersion ||
                    !needsUpdate(entry.installedVersion, entry.availableVersion)) { return entry; }
                return { ...entry, automaticUpdateFailure: failure.reason };
            })
        };
    }
}

module.exports = { RuleUpdates };
