import { Handler, MessageModel, moment } from 'hydrooj';

const titles: Record<string, string> = {
    user_register: '注册账号', user_register_with_code: '完成注册', user_register_mail_sent: '验证邮件已发送',
    user_lostpass: '找回密码', user_lostpass_with_code: '重置密码', user_lostpass_mail_sent: '重置邮件已发送',
    user_changemail_mail_sent: '确认新邮箱', user_delete_pending: '已申请注销账号',
    user_sudo: '验证身份', user_logout: '退出登录',
};

interface Notice {
    _id: { getTimestamp(): Date };
    from: number;
    flag: number;
    content: string;
}

/** Use only the inbox already assembled for the current account by Hydro. */
function inbox(h: Handler) {
    const entries: { sender: string; text: string; url: string; date: string; time: number }[] = [];
    const groups: Record<string, { udoc?: { uname?: string }; messages: Notice[] }> = h.response.body.messages;
    for (const thread of Object.values(groups || {})) {
        for (const msg of thread.messages) {
            if (msg.from === h.user._id) continue;
            let text = msg.content;
            let url = '';
            if (msg.flag & (MessageModel.FLAG_I18N | MessageModel.FLAG_RICHTEXT)) {
                try {
                    const data = JSON.parse(msg.content);
                    let target = data?.url;
                    if (typeof data?.message === 'string') {
                        // Discussion notices encode their destination as a positional parameter.
                        const index = data.message.match(/\{(\d+):link\}/)?.[1];
                        if (!target && index) target = data.params?.[index];
                        text = h.translate(data.message).replace(/\{(\d+)(:link)?\}/g,
                            (_, i, link) => link ? '讨论' : String(data.params?.[i] ?? ''));
                    }
                    if (typeof target === 'string' && /^\/(?![\/\\])/.test(target)) {
                        const link = new URL(target, 'https://sitoj.invalid');
                        if (link.origin === 'https://sitoj.invalid') url = link.pathname + link.search + link.hash;
                    }
                } catch { /* Older notices may be plain text. */ }
            }
            const time = msg._id.getTimestamp();
            entries.push({
                sender: msg.from === 1 ? '系统通知' : thread.udoc?.uname || '成员',
                text, url, date: moment(time).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm'), time: +time,
            });
        }
    }
    entries.sort((a, b) => b.time - a.time);
    const size = 25;
    const page = Math.max(1, Math.min(Math.ceil(entries.length / size), Math.floor(Number(h.request.query.page)) || 1));
    h.response.body = {
        page_name: 'sitoj_inbox', entries: entries.slice((page - 1) * size, page * size),
        previous: page > 1 && page - 1, next: entries.length > page * size && page + 1,
    };
    h.response.template = 'sitoj_inbox.html';
}

export function accountPage(h: Handler, template: string) {
    const key = template.replace(/\.html$/, '');
    if (key === 'home_messages') inbox(h);
    if (!Object.hasOwn(titles, key)) return;
    h.response.body = { ...h.response.body, page_name: key, actionTitle: titles[key] };
    h.response.template = 'sitoj_identity.html';
}
