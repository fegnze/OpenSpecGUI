'use strict';

function feishuRequest(input) {
    const { url, method, body } = input;
    if (typeof url !== 'string' || url.length > 512 || !url.startsWith('https://open.feishu.cn/')) {
        throw new Error('不支持此飞书消息请求');
    }
    if (new URL(url).href !== url) { throw new Error('不支持此飞书消息请求'); }
    const endpoint = url.slice('https://open.feishu.cn'.length);
    const chat = /^\/open-apis\/im\/v1\/chats\/oc_[A-Za-z0-9]+(?:\/members\/is_in_chat)?$/;
    const message = /^\/open-apis\/im\/v1\/messages\/om_[A-Za-z0-9]+$/;
    const send = /^\/open-apis\/im\/v1\/messages\?receive_id_type=(?:open_id|union_id|user_id|email|chat_id)$/;
    const person = /^\/open-apis\/contact\/v3\/users\/[A-Za-z0-9_@.-]+\?user_id_type=(?:union_id|user_id)$/;
    const email = '/open-apis/contact/v3/users/batch_get_id?user_id_type=open_id';
    if (method === 'GET' && body === undefined && (chat.test(endpoint) || message.test(endpoint) || person.test(endpoint))) {
        return { url, method };
    }

    const write = method === 'POST' && send.test(endpoint);
    const update = method === 'PATCH' && message.test(endpoint);
    const lookup = method === 'POST' && endpoint === email;
    if ((!write && !update && !lookup) || typeof body !== 'string' || Buffer.byteLength(body) > 30 * 1024) {
        throw new Error('不支持此飞书消息请求');
    }
    let data;
    try { data = JSON.parse(body); }
    catch { throw new Error('飞书消息请求格式无效'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { throw new Error('飞书消息请求格式无效'); }
    if (lookup) {
        if (Object.keys(data).length !== 2 || data.include_resigned !== false || !Array.isArray(data.emails) ||
            data.emails.length !== 1 || typeof data.emails[0] !== 'string' || data.emails[0].length > 320) {
            throw new Error('飞书收件人查询格式无效');
        }
    } else if (typeof data.content !== 'string' || (write ? Object.keys(data).length !== 4 ||
        data.msg_type !== 'interactive' || typeof data.receive_id !== 'string' || typeof data.uuid !== 'string' :
        Object.keys(data).length !== 1)) {
        throw new Error('飞书卡片请求格式无效');
    }
    return { url, method, body };
}

module.exports = { feishuRequest };
