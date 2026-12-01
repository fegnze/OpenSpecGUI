'use strict';

var installDefectCli = require('./defect-cli-install').installDefectCli;

var MAX_IPC_PAYLOAD_BYTES = 65536;
var MAX_PROJECT_PATHS = 128;
var PROJECT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
var ARTIFACT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
var SOURCE_HASH_PATTERN = /^[a-f0-9]{64}$/;
var INSTANCE_ID_PATTERN = /^[a-f0-9]{32}$/;

function assertPayloadSize(request) {
    var serialized;
    try {
        serialized = JSON.stringify(request == null ? {} : request);
    } catch (error) {
        throw new Error('IPC 请求无法序列化');
    }
    if (Buffer.byteLength(serialized || '', 'utf8') > MAX_IPC_PAYLOAD_BYTES) {
        throw new Error('IPC 请求超过 payload 限制');
    }
}

function assertAllowedKeys(value, allowed, label) {
    Object.keys(value).forEach(function (key) {
        if (allowed.indexOf(key) === -1) {
            throw new Error(label + '包含未支持字段：' + key);
        }
    });
}

function requestObject(request, allowed, label) {
    assertPayloadSize(request);
    var value = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
    assertAllowedKeys(value, allowed, label);
    return value;
}

function requireString(value, label, maximum, pattern) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(label + '无效');
    }
    if (value.indexOf('\0') !== -1 || value.length > maximum) {
        throw new Error(label + '超过限制');
    }
    var normalized = value.trim();
    if (pattern && !pattern.test(normalized)) {
        throw new Error(label + '格式无效');
    }
    return normalized;
}

function normalizePaths(request) {
    var value = requestObject(request, ['path', 'paths'], '项目路径请求');
    if (Array.isArray(value.paths)) {
        if (value.paths.length > MAX_PROJECT_PATHS) {
            throw new Error('项目路径数量超过限制');
        }
        return value.paths.map(function (item) { return requireString(item, '项目路径', 4096); });
    }
    if (value.path) {
        return [requireString(value.path, '项目路径', 4096)];
    }
    return [];
}

function normalizeOptionalPath(request, label) {
    var value = requestObject(request, ['path'], label + '请求');
    return value.path ? requireString(value.path, label, 4096) : '';
}

function normalizeInitiativeRequest(request, includeArtifact) {
    var allowed = ['projectId', 'revision', 'providerId', 'initiativeId'];
    if (includeArtifact) { allowed = allowed.concat(['sourceHash', 'artifactId']); }
    var value = requestObject(request, allowed, 'Initiative 请求');
    var revision = value.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('工作区 revision 无效');
    }
    var normalized = {
        projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN),
        revision: revision,
        providerId: requireString(value.providerId, 'Provider ID', 63, IDENTIFIER_PATTERN),
        initiativeId: requireString(value.initiativeId, 'Initiative ID', 63, IDENTIFIER_PATTERN)
    };
    if (includeArtifact) {
        normalized.sourceHash = requireString(value.sourceHash, 'source hash', 64, SOURCE_HASH_PATTERN);
        normalized.artifactId = requireString(value.artifactId, '成果 ID', 128, ARTIFACT_ID_PATTERN);
    }
    return normalized;
}

function normalizeEmbeddedAppRequest(request) {
    var allowed = ['projectId', 'revision', 'providerId', 'initiativeId', 'location'];
    var value = requestObject(request, allowed, '独立 Initiative App 请求');
    var normalized = normalizeInitiativeRequest({
        projectId: value.projectId,
        revision: value.revision,
        providerId: value.providerId,
        initiativeId: value.initiativeId
    }, false);
    normalized.location = value.location ? requireString(value.location, '应用内位置', 2048, /^[^\\\0]+$/) : '';
    return normalized;
}

function normalizeInstanceRequest(request, mode) {
    var allowed = mode === 'bounds' ? ['instanceId', 'bounds', 'visible'] : ['instanceId', 'visible'];
    var value = requestObject(request, allowed, '独立 Initiative App 实例请求');
    var normalized = {
        instanceId: requireString(value.instanceId, '应用实例 ID', 32, INSTANCE_ID_PATTERN)
    };
    if (mode === 'bounds') {
        var bounds = value.bounds && typeof value.bounds === 'object' && !Array.isArray(value.bounds) ? value.bounds : {};
        assertAllowedKeys(bounds, ['x', 'y', 'width', 'height'], '应用边界');
        ['x', 'y', 'width', 'height'].forEach(function (key) {
            if (typeof bounds[key] !== 'number' || !Number.isFinite(bounds[key]) || Math.abs(bounds[key]) > 100000) {
                throw new Error('应用边界无效');
            }
        });
        normalized.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
    if (value.visible !== undefined && typeof value.visible !== 'boolean') {
        throw new Error('应用可见状态无效');
    }
    normalized.visible = value.visible !== false;
    return normalized;
}

function normalizeDisposeRequest(request) {
    var value = requestObject(request, ['instanceId'], '独立 Initiative App 销毁请求');
    return value.instanceId ? requireString(value.instanceId, '应用实例 ID', 32, INSTANCE_ID_PATTERN) : '';
}

function normalizeFocusRequest(request) {
    var value = requestObject(request, ['instanceId'], '独立 Initiative App 聚焦请求');
    return requireString(value.instanceId, '应用实例 ID', 32, INSTANCE_ID_PATTERN);
}

function normalizeProjectIdRequest(request) {
    var value = requestObject(request, ['projectId'], '项目请求');
    return requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN);
}

function normalizeRelinkRequest(request) {
    var value = requestObject(request, ['projectId', 'path'], '重新关联请求');
    return {
        projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN),
        path: value.path ? requireString(value.path, '项目路径', 4096) : ''
    };
}

function normalizeAttachmentRequest(request, read) {
    var keys = ['projectId', 'revision', 'entityType', 'changeId'];
    var value = requestObject(request, read ? keys.concat(['id', 'offset']) : keys, '提案附件请求');
    if (!Number.isSafeInteger(value.revision) || value.revision < 0) { throw new Error('工作区 revision 无效'); }
    if (!['active', 'archive'].includes(value.entityType)) { throw new Error('提案类型无效'); }
    var result = { projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN),
        revision: value.revision, entityType: value.entityType,
        changeId: requireString(value.changeId, '提案 ID', 255, /^[A-Za-z0-9][A-Za-z0-9._-]*$/) };
    if (read) {
        if (!Number.isSafeInteger(value.offset) || value.offset < 0) { throw new Error('附件读取位置无效'); }
        result.id = requireString(value.id, '附件 ID', 36, PROJECT_ID_PATTERN);
        result.offset = value.offset;
    }
    return result;
}

function normalizeDocumentRequest(request) {
    var value = requestObject(request, ['projectId', 'revision', 'documentId'], '文档请求');
    var revision = value.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('工作区 revision 无效');
    }
    var documentId = requireString(value.documentId, '文档 ID', 1024, /^[^\\\0]+$/);
    if (documentId.charAt(0) === '/' || documentId.split('/').some(function (segment) {
        return !segment || segment === '.' || segment === '..';
    })) {
        throw new Error('文档 ID 格式无效');
    }
    return {
        projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN),
        revision: revision,
        documentId: documentId
    };
}

function normalizeArchiveRequest(request, mode) {
    var keys = ['projectId', 'revision', mode === 'prepare' ? 'changeId' : 'planId'];
    if (mode === 'commit') { keys.push('acceptedWarnings'); }
    var value = requestObject(request, keys, '归档请求');
    if (!Number.isSafeInteger(value.revision) || value.revision < 0) { throw new Error('工作区 revision 无效'); }
    var normalized = { projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN), revision: value.revision };
    if (mode === 'prepare') {
        normalized.changeId = requireString(value.changeId, 'Change ID', 200, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
        if (normalized.changeId === 'archive') { throw new Error('Change ID 无效'); }
    } else { normalized.planId = requireString(value.planId, '归档计划 ID', 48, /^[a-f0-9]{48}$/); }
    if (mode === 'commit') {
        if (!Array.isArray(value.acceptedWarnings) || value.acceptedWarnings.length > 256) { throw new Error('归档警告确认无效'); }
        normalized.acceptedWarnings = value.acceptedWarnings.map(function (id) { return requireString(id, '警告 ID', 160, /^[a-zA-Z0-9:._-]+$/); });
    }
    return normalized;
}

function registerIpc(options) {
    var ipcMain = options.ipcMain;
    var dialog = options.dialog;
    var clipboard = options.clipboard;
    var service = options.service;
    var windowProvider = options.windowProvider;
    var embeddedAppHost = options.embeddedAppHost;

    function assertTrustedRenderer(event) {
        var window = windowProvider();
        if (!window || window.isDestroyed && window.isDestroyed() || !event || event.sender !== window.webContents || window.webContents.mainFrame && event.senderFrame !== window.webContents.mainFrame) {
            throw new Error('IPC 调用来源无效');
        }
    }

    if (options.promptCapabilities) {
        var promptCapabilities = options.promptCapabilities;
        ipcMain.handle('prompt-capabilities:list', function (event, request) {
            assertTrustedRenderer(event);
            requestObject(request, [], '能力目录请求');
            return promptCapabilities.list();
        });
        ipcMain.handle('prompt-capabilities:detail', function (event, request) {
            assertTrustedRenderer(event);
            var value = requestObject(request, ['id'], '能力详情请求');
            return promptCapabilities.detail({ id: requireString(value.id, '能力 ID', 64, IDENTIFIER_PATTERN) });
        });
        ipcMain.handle('prompt-capabilities:prompt', function (event, request) {
            assertTrustedRenderer(event);
            var value = requestObject(request, ['id', 'host', 'operation'], '提示词请求');
            return promptCapabilities.prompt({
                id: requireString(value.id, '能力 ID', 64, IDENTIFIER_PATTERN),
                host: requireString(value.host, '宿主', 16, /^(codex|claude|dsh)$/),
                operation: requireString(value.operation, '提示词类型', 16, /^(access|upgrade|remove)$/)
            });
        });
        ipcMain.handle('prompt-capabilities:copy', async function (event, request) {
            assertTrustedRenderer(event);
            var value = requestObject(request, ['id', 'host', 'operation'], '提示词请求');
            var result = await promptCapabilities.prompt({
                id: requireString(value.id, '能力 ID', 64, IDENTIFIER_PATTERN),
                host: requireString(value.host, '宿主', 16, /^(codex|claude|dsh)$/),
                operation: requireString(value.operation, '提示词类型', 16, /^(access|upgrade|remove)$/)
            });
            options.clipboard.writeText(result.text);
            return { ok: true, length: result.text.length };
        });
    }
    if (options.agentInstallation) {
        var installationOperations = {
            inspect: ['projectId', 'host', 'capabilityId'],
            preview: ['projectId', 'host', 'capabilityId', 'action'],
            apply: ['projectId', 'planId']
        };
        Object.entries(installationOperations).forEach(function (entry) {
            ipcMain.handle('agent-install:' + entry[0], function (event, request) {
                assertTrustedRenderer(event);
                var value = requestObject(request, entry[1], '宿主能力接入');
                requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN);
                if (entry[0] === 'apply') { requireString(value.planId, '计划 ID', 48, /^[a-f0-9]{48}$/); }
                if (entry[0] !== 'apply' && !['codex', 'claude', 'dsh'].includes(value.host)) { throw new Error('宿主无效'); }
                if (value.capabilityId !== undefined || entry[0] === 'preview') {
                    requireString(value.capabilityId, '能力 ID', 63, IDENTIFIER_PATTERN);
                }
                if (entry[0] === 'inspect' && options.inspectInstallations) { return options.inspectInstallations(value); }
                return options.agentInstallation[entry[0]](value);
            });
        });
    }
    if (options.capabilities) {
        var capabilityOperations = {
            list: ['projectId', 'host'],
            rename: ['id', 'name', 'expectedName', 'host', 'projectId'],
            preview: ['operation', 'id', 'version', 'scope', 'host', 'projectId'],
            apply: ['planId', 'projectId']
        };
        Object.entries(capabilityOperations).forEach(function (entry) {
            ipcMain.handle('capabilities:' + entry[0], function (event, request) {
                assertTrustedRenderer(event);
                var value = requestObject(request, entry[1], '能力接入请求');
                if (value.projectId != null) { requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN); }
                if (entry[0] === 'apply') { requireString(value.planId, '计划 ID', 48, /^[a-f0-9]{48}$/); }
                return options.capabilities[entry[0]](value);
            });
        });
    }
    if (options.projectServices) {
        ipcMain.handle('capabilities:defect-config', async function (event, request) {
            assertTrustedRenderer(event);
            var accountActions = {
                'lookup-project': 'lookupProject',
                'check-project-account': 'checkProjectAccount',
                'authorize-project-account': 'authorizeProjectAccount'
            };
            var action = request && request.action;
            var accountAction = typeof action === 'string' && Object.hasOwn(accountActions, action) ? accountActions[action] : null;
            var adoptArea = action === 'adopt-project-settings' ? 'project' : action === 'adopt-notification-settings' ? 'notifications' : null;
            var fields = action === 'save-settings' ? ['revision','values','projectLink','useTeamProjectLink'] : ['authorize', 'install-cli'].includes(action) ? ['provider'] : [];
            if (adoptArea) { fields = ['sourceHost']; }
            if (action === 'save-notification-app') { fields = ['revision', 'appId', 'appSecret', 'useTeamDefault']; }
            if (action === 'save-recipient-mapping') { fields = ['revision', 'callbackUrl', 'useTeamDefault']; }
            if (action === 'open-recipient-mapping') { fields = ['revision']; }
            if (accountAction) { fields = action === 'lookup-project' ? ['query','projectHost','profile'] : ['projectHost','profile']; }
            var value = requestObject(request, ['projectId','host','action'].concat(fields), '飞书缺陷项目设置');
            for (var flag of ['useTeamProjectLink', 'useTeamDefault']) {
                if (value[flag] !== undefined && typeof value[flag] !== 'boolean') { throw new Error('团队预设选项无效'); }
            }
            if (!accountAction && !adoptArea && !['read-settings', 'save-settings', 'check-auth', 'authorize', 'cancel-feishu-authorization', 'install-cli',
                'read-notification-settings', 'save-notification-app', 'save-recipient-mapping', 'open-recipient-mapping'].includes(action)) {
                throw new Error('未知的飞书缺陷项目设置操作');
            }
            var id = requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN);
            var sourceHost = adoptArea && requireString(value.sourceHost, '配置来源宿主', 6, /^(codex|claude|dsh)$/);
            if (action === 'install-cli' && !['meegle', 'feishu'].includes(value.provider)) { throw new Error('不支持安装此工具'); }
            var ctx = await options.capabilities.configurationScope(value, 'feishu-defect-agent');
            if (action === 'install-cli') { return installDefectCli(value.provider); }
            var projectOnly = accountAction || adoptArea === 'project' || action === 'read-settings' || action === 'save-settings' ||
                action === 'cancel-feishu-authorization' || (action === 'authorize' && value.provider === 'meegle');
            var defectOptions = { migrateNotifications: !projectOnly, allowUnavailableNotifications: action === 'check-auth' };
            var scoped = await options.projectServices.defect(ctx, defectOptions);
            if (accountAction) {
                var account = { projectHost: requireString(value.projectHost, '项目服务域名', 253),
                    profile: value.profile == null ? undefined : value.profile === '' ? '' : requireString(value.profile, 'Meegle 凭证档案', 128) };
                if (action === 'lookup-project') { account.query = requireString(value.query, '项目查询条件', 2048); }
                var result = await scoped.defectAuth[accountAction](id, account, ctx.bindingVersion);
                await checkConfiguration();
                return result;
            }
            var projectForm = { bindingVersion: ctx.bindingVersion, projectForm: true };
            async function checkConfiguration() {
                var current = await options.capabilities.configurationScope(value, 'feishu-defect-agent');
                if (current.root !== ctx.root || current.bindingVersion !== ctx.bindingVersion) {
                    throw new Error('当前项目或能力版本已变化，请重新打开设置');
                }
            }
            async function readSettings(area, services = scoped) {
                var result = area === 'project' ? await services.defectBinding.readSettings(id, projectForm) :
                    await services.defectNotifications.settings(ctx.bindingVersion);
                var migrationHosts = services.migration?.[area];
                return migrationHosts?.length ? { ...result, migrationHosts } : result;
            }
            function requireResolved(area) {
                if (scoped.migration?.[area]?.length) { throw new Error('请先选择要沿用的宿主配置'); }
            }
            if (action === 'read-settings') { return readSettings('project'); }
            if (action === 'read-notification-settings') { return readSettings('notifications'); }
            if (adoptArea) {
                return options.capabilities.enqueue(async function () {
                    await options.projectServices.adoptDefectSettings(ctx, adoptArea, sourceHost, checkConfiguration);
                    return readSettings(adoptArea, await options.projectServices.defect(ctx, defectOptions));
                });
            }
            if (value.action === 'save-settings') {
                requireResolved('project');
                var revision = requireString(value.revision, '配置版本', 128);
                var projectLink = value.projectLink === undefined || value.projectLink === '' ? value.projectLink :
                    requireString(value.projectLink, '飞书项目链接', 2048);
                if (!value.values || typeof value.values !== 'object' || Array.isArray(value.values)) { throw new Error('缺陷设置表单无效'); }
                return options.capabilities.enqueue(async function () {
                    await checkConfiguration();
                    return scoped.defectBinding.saveSettings(id, revision, value.values,
                        { ...projectForm, projectLink, useTeamProjectLink: value.useTeamProjectLink });
                });
            }
            if (['save-notification-app', 'save-recipient-mapping', 'open-recipient-mapping'].includes(action)) {
                requireResolved('notifications');
                var noticeRevision = requireString(value.revision, '消息设置版本', 128);
                if (action === 'open-recipient-mapping') {
                    return scoped.defectNotifications.openMapping(noticeRevision, checkConfiguration);
                }
                var noticeContext = { bindingVersion: ctx.bindingVersion, check: checkConfiguration };
                if (action === 'save-notification-app') {
                    return scoped.defectNotifications.saveApp({ revision: noticeRevision,
                        appId: requireString(value.appId, '飞书 App ID', 128), appSecret: value.appSecret,
                        useTeamDefault: value.useTeamDefault }, noticeContext);
                }
                return scoped.defectNotifications.saveCallback({ revision: noticeRevision, callbackUrl: value.callbackUrl,
                    useTeamDefault: value.useTeamDefault }, noticeContext);
            }
            if (value.action === 'check-auth') {
                return scoped.defectAuth.check(id, ctx.bindingVersion, { notificationsUnavailable: scoped.notificationsUnavailable });
            }
            if (value.action === 'cancel-feishu-authorization') { return scoped.defectAuth.cancelFeishuAuthorization(id, ctx.bindingVersion); }
            if (!['meegle','feishu'].includes(value.provider)) { throw new Error('未知的缺陷授权提供方'); }
            if (value.provider === 'feishu') {
                requireResolved('notifications');
                return scoped.defectAuth.authorize(id, value.provider, ctx.bindingVersion, checkConfiguration);
            }
            return scoped.defectAuth.authorize(id, value.provider, ctx.bindingVersion);
        });
    }
    if (options.projectServices) {
        var pendingConfigurationChecks = new Map();
        function connectionConfiguration(value) {
            var target = value.host === undefined ? { ...value, host: 'codex' } : value;
            return options.capabilities.configurationScope(target, value.provider);
        }
        // 同一配置的授权和取消共用正在进行的校验，按收到请求的顺序交给连接服务。
        function authorizationConfiguration(value) {
            var key = JSON.stringify([value.projectId, value.host, value.provider]);
            if (!pendingConfigurationChecks.has(key)) {
                var check = connectionConfiguration(value)
                    .finally(function () { pendingConfigurationChecks.delete(key); });
                pendingConfigurationChecks.set(key, check);
            }
            return pendingConfigurationChecks.get(key);
        }

        ['authorizeWiki','bindWikiRoot','unbindWikiRoot'].forEach(function (operation) {
            ipcMain.handle('connections:' + operation, async function (event, request) {
                assertTrustedRenderer(event);
                var value = requestObject(request, operation === 'bindWikiRoot' ? ['projectId','url'] : ['projectId'], '飞书 Wiki 请求');
                var target = { projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN), provider: 'feishu' };
                var url = operation === 'bindWikiRoot' ? requireString(value.url, '飞书 Wiki 节点链接', 2048) : null;
                var ctx = operation === 'authorizeWiki' ? await authorizationConfiguration(target) : await connectionConfiguration(target);
                var check = async function () {
                    if ((await connectionConfiguration(target)).root !== ctx.root) { throw new Error('当前项目已变化'); }
                };
                return options.projectServices.projectWiki(ctx, operation, url, check);
            });
        });

        ipcMain.handle('connections:authorizeGoogleDriveContent', async function (event, request) {
            assertTrustedRenderer(event);
            var value = requestObject(request, ['projectId'], 'Google Drive 授权请求');
            var target = { projectId: requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN), provider: 'google-drive' };
            var ctx = await authorizationConfiguration(target);
            var check = async function () {
                if ((await connectionConfiguration(target)).root !== ctx.root) { throw new Error('当前项目已变化'); }
            };
            return options.projectServices.projectDocumentConnection(ctx, target.provider, 'authorizeGoogleDriveContent', null, check);
        });

        ['status','connect','cancelAuthorization','reuse','verify','disconnect','install'].forEach(function (operation) {
            ipcMain.handle('connections:' + operation, async function (event, request) {
                assertTrustedRenderer(event);
                var configure = operation === 'connect' || operation === 'reuse';
                var value = requestObject(request, ['projectId','host','provider'].concat(configure ? ['settings'] : []), '连接请求');
                requireString(value.projectId, '项目 ID', 36, PROJECT_ID_PATTERN);
                if (!['cv-test1','feishu','google-drive'].includes(value.provider)) { throw new Error('未知连接'); }
                var oauth = value.provider !== 'cv-test1';
                var projectConnection = value.host === undefined;
                if (!oauth && operation === 'cancelAuthorization') { throw new Error('只有文档服务支持取消浏览器授权'); }
                if (operation === 'install' && (oauth || value.host !== 'claude')) { throw new Error('当前宿主不支持此接入操作'); }
                if (projectConnection && operation === 'reuse') { throw new Error('项目连接沿用同一工作树的配置'); }
                if (!oauth && projectConnection) {
                    var cvSettings;
                    if (operation === 'connect') {
                        cvSettings = requestObject(value.settings, ['token', 'useTeamDefault', 'sourceHost'], 'MCP 令牌设置');
                        if (Object.keys(cvSettings).length !== 1 || !(
                            (typeof cvSettings.token === 'string' && cvSettings.token.length <= 8192) ||
                            cvSettings.useTeamDefault === true || ['codex', 'claude', 'dsh'].includes(cvSettings.sourceHost)
                        )) { throw new Error('MCP 令牌设置无效'); }
                    }
                    var runProjectConnection = async function () {
                        var projectScope = await connectionConfiguration(value);
                        var checkProject = async function () {
                            if ((await connectionConfiguration(value)).root !== projectScope.root) { throw new Error('当前项目已变化'); }
                        };
                        var result = await options.projectServices.projectCvConnection(projectScope, operation, cvSettings, checkProject);
                        await checkProject();
                        return result;
                    };
                    if (operation === 'status' || !options.agentInstallation) { return runProjectConnection(); }
                    // 令牌变更与独立副本接入按同一队列提交。
                    return options.agentInstallation.enqueue(runProjectConnection);
                }
                var settings;
                if (configure) {
                    if (operation === 'connect' && (!value.settings || typeof value.settings !== 'object' || Array.isArray(value.settings))) {
                        throw new Error('认证参数无效');
                    }
                    var fields;
                    if (operation === 'reuse') { fields = value.provider === 'feishu' ? ['documentId'] : []; }
                    else if (oauth && Object.keys(value.settings).length === 0) { fields = []; }
                    else { fields = value.provider === 'cv-test1' ? ['token'] : value.provider === 'feishu' ? ['clientId','clientSecret','documentId'] : ['clientId','clientSecret']; }
                    settings = requestObject(value.settings, projectConnection && fields.length ? fields.concat('clientIdSource') : fields, '认证参数');
                    fields.forEach(function (field) {
                        if (typeof settings[field] !== 'string' || settings[field].length > 8192) { throw new Error('认证参数无效'); }
                    });
                    if (settings.clientIdSource !== undefined && !['team', 'override'].includes(settings.clientIdSource)) {
                        throw new Error('OAuth 应用配置来源无效');
                    }
                }
                if (!oauth && value.host === 'claude' && ['connect','reuse','install','disconnect'].includes(operation)) {
                    return options.capabilities.enqueue(async function () {
                        var checkBinding = function () {
                            return operation === 'install' ? options.capabilities.requireBinding(value, value.provider) :
                                options.capabilities.configurationScope(value, value.provider);
                        };
                        var selected = await checkBinding();
                        return options.projectServices.connection(selected, value.provider, operation, settings, checkBinding);
                    });
                }
                var ctx = oauth && (operation === 'connect' || operation === 'cancelAuthorization')
                    ? await authorizationConfiguration(value) : await connectionConfiguration(value);
                var result = projectConnection
                    ? await options.projectServices.projectDocumentConnection(ctx, value.provider, operation, settings)
                    : await options.projectServices.connection(ctx, value.provider, operation, settings);
                await connectionConfiguration(value);
                return result;
            });
        });
    }

    ipcMain.handle('projects:list', function () {
        return service.listProjects();
    });

    ipcMain.handle('projects:add', async function (event, request) {
        var paths = normalizePaths(request);
        if (!paths.length) {
            var selected = await dialog.showOpenDialog(windowProvider(), {
                title: '添加本地项目',
                buttonLabel: '添加项目',
                properties: ['openDirectory', 'createDirectory']
            });
            if (selected.canceled || !selected.filePaths.length) {
                return { canceled: true };
            }
            paths = selected.filePaths;
        }
        return Object.assign({ canceled: false }, await service.addProjects(paths));
    });

    ipcMain.handle('projects:scan', async function (event, request) {
        var parentPath = normalizeOptionalPath(request, '扫描路径');
        if (!parentPath) {
            var selected = await dialog.showOpenDialog(windowProvider(), {
                title: '扫描本地项目',
                buttonLabel: '扫描此目录',
                properties: ['openDirectory']
            });
            if (selected.canceled || !selected.filePaths.length) {
                return { canceled: true, candidates: [] };
            }
            parentPath = selected.filePaths[0];
        }
        return { canceled: false, parentPath: parentPath, candidates: await service.scanProjects(requireString(parentPath, '扫描路径', 4096)) };
    });

    ipcMain.handle('projects:select', function (event, request) {
        var projectId = normalizeProjectIdRequest(request);
        var result = service.selectProject(projectId);
        if (!options.updateProjectRules) { return result; }
        return result.then(async function (selection) {
            await options.updateProjectRules(projectId);
            return selection;
        });
    });

    ipcMain.handle('projects:remove', function (event, request) {
        return service.removeProject(normalizeProjectIdRequest(request));
    });

    ipcMain.handle('projects:relink', async function (event, request) {
        var normalized = normalizeRelinkRequest(request);
        var projectId = normalized.projectId;
        var rootPath = normalized.path;
        if (!rootPath) {
            var selected = await dialog.showOpenDialog(windowProvider(), {
                title: '重新关联本地项目',
                buttonLabel: '关联此目录',
                properties: ['openDirectory']
            });
            if (selected.canceled || !selected.filePaths.length) {
                return { canceled: true };
            }
            rootPath = selected.filePaths[0];
        }
        return { canceled: false, registry: await service.relinkProject(projectId, requireString(rootPath, '项目路径', 4096)) };
    });

    ipcMain.handle('attachments:list', function (event, request) {
        assertTrustedRenderer(event);
        return service.listAttachments(normalizeAttachmentRequest(request, false));
    });
    ipcMain.handle('attachments:read', function (event, request) {
        assertTrustedRenderer(event);
        return service.readAttachment(normalizeAttachmentRequest(request, true));
    });

    ipcMain.handle('workspace:load', function () {
        return service.loadWorkspace(false);
    });

    ipcMain.handle('workspace:refresh', function () {
        return service.loadWorkspace(true);
    });

    ipcMain.handle('workspace:check-updates', function () {
        return service.checkForUpdates();
    });

    ipcMain.handle('documents:read', function (event, request) {
        return service.readDocument(normalizeDocumentRequest(request));
    });

    ipcMain.handle('changes:prepare-archive', function (event, request) {
        assertTrustedRenderer(event);
        return service.prepareArchive(normalizeArchiveRequest(request, 'prepare'));
    });
    ipcMain.handle('changes:commit-archive', function (event, request) {
        assertTrustedRenderer(event);
        return service.commitArchive(normalizeArchiveRequest(request, 'commit'));
    });
    ipcMain.handle('changes:discard-archive', function (event, request) {
        assertTrustedRenderer(event);
        return service.discardArchive(normalizeArchiveRequest(request, 'discard'));
    });

    ipcMain.handle('initiatives:load', function (event, request) {
        return service.loadInitiative(normalizeInitiativeRequest(request, false));
    });

    ipcMain.handle('initiatives:read-artifact', function (event, request) {
        return service.readInitiativeArtifact(normalizeInitiativeRequest(request, true));
    });

    if (embeddedAppHost) {
        ipcMain.handle('initiative-app:mount', function (event, request) {
            assertTrustedRenderer(event);
            return embeddedAppHost.mount(normalizeEmbeddedAppRequest(request));
        });

        ipcMain.handle('initiative-app:update-bounds', function (event, request) {
            assertTrustedRenderer(event);
            return embeddedAppHost.updateBounds(normalizeInstanceRequest(request, 'bounds'));
        });

        ipcMain.handle('initiative-app:set-visible', function (event, request) {
            assertTrustedRenderer(event);
            return embeddedAppHost.setVisible(normalizeInstanceRequest(request, 'visible'));
        });

        ipcMain.handle('initiative-app:focus', function (event, request) {
            assertTrustedRenderer(event);
            return embeddedAppHost.focus(normalizeFocusRequest(request));
        });

        ipcMain.handle('initiative-app:dispose', function (event, request) {
            assertTrustedRenderer(event);
            return embeddedAppHost.dispose(normalizeDisposeRequest(request));
        });
    }

    ipcMain.handle('clipboard:write', function (event, request) {
        var value = requestObject(request, ['text'], '剪贴板请求');
        var text = requireString(value.text, '剪贴板文本', 8192);
        clipboard.writeText(text);
        return { ok: true };
    });
}

module.exports = {
    MAX_IPC_PAYLOAD_BYTES: MAX_IPC_PAYLOAD_BYTES,
    assertPayloadSize: assertPayloadSize,
    normalizeDocumentRequest: normalizeDocumentRequest,
    normalizeEmbeddedAppRequest: normalizeEmbeddedAppRequest,
    normalizeFocusRequest: normalizeFocusRequest,
    normalizeInstanceRequest: normalizeInstanceRequest,
    normalizePaths: normalizePaths,
    normalizeInitiativeRequest: normalizeInitiativeRequest,
    registerIpc: registerIpc,
    requireString: requireString
};
