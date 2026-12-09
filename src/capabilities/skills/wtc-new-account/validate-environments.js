'use strict';

/**
 * WTC Agent 建号能力（wtc-new-account）专属环境清单校验。
 * 通用清单结构校验由 src/core/capability-declaration.js 的 validateEnvironments 负责，
 * 本文件仅约束 WTC 建号所需的 product、mcp、page 与 defaults 业务字段。
 */

const { validateEnvironments: validateBaseEnvironments } = require('../../../core/capability-declaration');

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function nonEmpty(value) { return typeof value === 'string' && value.trim().length > 0; }

function validateWtcEnvironments(data) {
    const errors = validateBaseEnvironments(data);
    if (!isObject(data) || data.schema !== 1 || !Array.isArray(data.environments) || !data.environments.length) {
        return errors;
    }
    for (const [index, env] of data.environments.entries()) {
        if (!isObject(env)) { continue; }
        const label = '环境 #' + (index + 1);
        if (!/^[a-z]+$/.test(env.product || '')) { errors.push(label + ' 的 product 必须是小写字母（如 cv、dh）'); }
        if (!/^[a-z0-9][a-z0-9-]*$/.test(env.mcp || '')) { errors.push(label + ' 的 mcp（MCP 登记名）格式不正确'); }
        const page = env.page;
        if (!isObject(page) || !/^https?:\/\//.test(page.url || '') || !nonEmpty(page.serverLabel) ||
            (page.start !== undefined && !nonEmpty(page.start))) {
            errors.push(label + ' 的 page 需要 http(s) 的 url 和 serverLabel，start 可选');
        }
        const defaults = env.defaults;
        if (!isObject(defaults) || !Number.isInteger(defaults.newLevel) || defaults.newLevel < 1 || !Number.isInteger(defaults.chips) ||
            defaults.chips < 1 || !Number.isInteger(defaults.iapTotal) || defaults.iapTotal < 0 || !Number.isInteger(defaults.subjectId) || defaults.subjectId < 1) {
            errors.push(label + ' 的 defaults 需要整数 newLevel、chips、iapTotal、subjectId');
        }
    }
    return errors;
}

module.exports = validateWtcEnvironments;
module.exports.validateWtcEnvironments = validateWtcEnvironments;
