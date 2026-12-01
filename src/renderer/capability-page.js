(function () {
    'use strict';

    /** 「Agent 配置」页面：本机接入与能力状态（提示词模式）。 */
    var active = null;

    function element(tag, text, className) {
        var node = document.createElement(tag);
        if (text !== undefined && text !== null) { node.textContent = text; }
        if (className) { node.className = className; }
        return node;
    }

    function workspace(options) {
        var root = element('section', null, 'cap-page');
        var header = element('header', null, 'collection-header cap-header');
        var heading = element('div');
        heading.append(element('span', options.projectName, 'project-context'), element('h1', 'Agent 配置'));
        var actions = element('div', null, 'collection-actions');
        var refreshButton = element('button', '刷新状态', 'secondary-command');
        refreshButton.type = 'button';
        actions.append(refreshButton);
        header.append(heading, actions);
        var promptSection = window.OpenSpecPromptCapabilities.create({ bridge: options.bridge });
        root.append(header, promptSection.root);
        options.page.replaceChildren(root);
        function refresh() { return promptSection.reload(); }
        refreshButton.addEventListener('click', refresh);
        return { root: root, refresh: refresh, promptSection: promptSection };
    }

    window.OpenSpecCapabilityPage = {
        show: function (options) {
            var key = JSON.stringify([options.view, options.projectId]);
            if (active && active.key === key && active.root.isConnected) {
                active.promptSection.reload();
                return;
            }
            active = workspace(options);
            active.key = key;
        },
        refresh: function () {
            if (active && active.root.isConnected) { return active.refresh(); }
        }
    };
}());
