import {
    DomainModel, Handler, MessageModel, PRIV, SystemModel, UserModel, moment, type Context,
} from 'hydrooj';
import {
    isEmailVerificationEnabled, resolveLoginIdentifier, validateQuickRegisterInput,
    type LoginLookupStore,
} from './account-core';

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

function createHydroLoginLookup(): LoginLookupStore {
    return {
        async findByUname(uname: string) {
            const doc = await UserModel.getByUname('system', uname);
            return doc ? { _id: doc._id, uname: doc.uname } : null;
        },
        async findByEmail(mail: string) {
            const doc = await UserModel.getByEmail('system', mail);
            return doc ? { _id: doc._id, uname: doc.uname } : null;
        },
        async findByStudentId(studentId: string) {
            const doc = await UserModel.getMulti({ studentId }).limit(1).next();
            return doc ? { _id: doc._id, uname: doc.uname } : null;
        },
    };
}

/**
 * 校内免邮件单步自主注册处理器：
 * - 仅在关闭 SMTP 邮件验证时生效；
 * - 一步校验并建号，同时写入 studentId（与花名册同步 100% 兼容）与真实姓名 displayName。
 */
export class SitojQuickRegisterHandler extends Handler {
    private renderForm(
        values: { uname?: string; studentId?: string; realName?: string; mail?: string; redirect?: string },
        errorMessage = '',
        errorField = '',
    ) {
        this.response.template = 'sitoj_identity.html';
        this.response.body = {
            page_name: 'user_register',
            actionTitle: titles.user_register,
            singleStepRegister: true,
            quickRegisterUrl: this.url('sitoj_register'),
            formValues: values,
            errorMessage,
            errorField,
            captcha: typeof (this as Handler & { renderCaptcha?: () => string }).renderCaptcha === 'function'
                ? (this as Handler & { renderCaptcha: () => string }).renderCaptcha()
                : '',
        };
    }

    async get() {
        this.checkPriv(PRIV.PRIV_REGISTER_USER);
        if (isEmailVerificationEnabled(SystemModel.get('smtp.user'), SystemModel.get('smtp.verify'))) {
            this.response.redirect = this.url('user_register');
            return;
        }
        this.renderForm({ redirect: String(this.request.query.redirect || '') });
    }

    async post() {
        this.checkPriv(PRIV.PRIV_REGISTER_USER);
        if (!SystemModel.get('server.login')) {
            this.renderForm({}, '系统当前已关闭内置账号注册。');
            return;
        }
        if (isEmailVerificationEnabled(SystemModel.get('smtp.user'), SystemModel.get('smtp.verify'))) {
            this.response.redirect = this.url('user_register');
            return;
        }

        const body = (this.request.body || {}) as Record<string, unknown>;
        const redirect = typeof body.redirect === 'string' && /^\/(?![/\\])/.test(body.redirect)
            ? body.redirect : '';
        const preserved = {
            uname: typeof body.uname === 'string' ? body.uname.trim() : '',
            studentId: typeof body.studentId === 'string' ? body.studentId.trim() : '',
            realName: typeof body.realName === 'string' ? body.realName.trim() : '',
            mail: typeof body.mail === 'string' ? body.mail.trim() : '',
            redirect,
        };

        if (typeof (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate === 'function') {
            await (this as Handler & { limitRate: (op: string, period: number, max: number) => Promise<void> })
                .limitRate('user_register', 60, 10);
        }

        // 若站点启用了验证码，调用 Hydro 原生校验
        const checkCaptcha = (this as Handler & { checkCaptcha?: () => Promise<void> }).checkCaptcha;
        if (typeof checkCaptcha === 'function') {
            try {
                await checkCaptcha.call(this);
            } catch {
                this.renderForm(preserved, '验证码错误或已过期，请重试。', 'captcha');
                return;
            }
        }

        const validation = validateQuickRegisterInput(body);
        if (!validation.ok || !validation.value) {
            this.renderForm(preserved, validation.error || '请检查填写内容。', validation.field || '');
            return;
        }

        const { uname, password, studentId, realName, mail, autoGeneratedMail } = validation.value;

        const existingByName = await UserModel.getByUname('system', uname);
        if (existingByName) {
            this.renderForm(preserved, '该用户名已被注册，请更换其他用户名。', 'uname');
            return;
        }

        if (studentId) {
            const existingBySid = await UserModel.getMulti({ studentId }).limit(1).next();
            if (existingBySid) {
                this.renderForm(
                    preserved,
                    '该学号已关联账号，请直接使用学号登录；如忘记密码请联系管理员。',
                    'studentId',
                );
                return;
            }
        }

        let finalMail = mail;
        const existingByMail = await UserModel.getByEmail('system', finalMail);
        if (existingByMail) {
            if (!autoGeneratedMail) {
                this.renderForm(preserved, '该邮箱已被注册，请更换邮箱或留空自动生成。', 'mail');
                return;
            }
            finalMail = `${uname.toLowerCase().replace(/[^a-z0-9_.-]/g, '_')}_${Date.now().toString(36)}@sitoj.local`;
        }

        const uid = await UserModel.create(finalMail, uname, password, undefined, this.request.ip);
        if (studentId) {
            await UserModel.setById(uid, { studentId });
        }
        if (realName) {
            await DomainModel.setUserInDomain('system', uid, { displayName: realName });
            if (this.domain?._id && this.domain._id !== 'system') {
                await DomainModel.setUserInDomain(this.domain._id, uid, { displayName: realName });
            }
        }

        this.session.uid = uid;
        this.session.sudo = Date.now();
        this.session.sudoArgs = {};
        this.response.redirect = redirect || this.url('homepage');
    }
}

export function installAccountEnhancements(ctx: Context) {
    ctx.Route('sitoj_register', '/register/sitoj', SitojQuickRegisterHandler);

    // 登录学号兜底：支持已写入 studentId 的自主注册账号直接用学号登录
    ctx.on('handler/before/UserLogin#post', async (h: Handler) => {
        const raw = h.args?.uname ?? h.request.body?.uname;
        if (typeof raw !== 'string' || !raw.trim()) return;
        const resolved = await resolveLoginIdentifier(raw, createHydroLoginLookup());
        if (resolved.resolvedByStudentId && resolved.identifier) {
            if (h.args && typeof h.args === 'object') {
                h.args.uname = resolved.identifier;
            }
            if (h.request.body && typeof h.request.body === 'object') {
                (h.request.body as Record<string, unknown>).uname = resolved.identifier;
            }
        }
    });
}

export function accountPage(h: Handler, template: string) {
    const key = template.replace(/\.html$/, '');
    if (key === 'home_messages') inbox(h);
    if (!Object.hasOwn(titles, key)) return;
    const emailVerifyOn = isEmailVerificationEnabled(SystemModel.get('smtp.user'), SystemModel.get('smtp.verify'));
    const singleStepRegister = key === 'user_register' && !emailVerifyOn;
    h.response.body = {
        ...h.response.body,
        page_name: key,
        actionTitle: titles[key],
        singleStepRegister,
        quickRegisterUrl: singleStepRegister ? h.url('sitoj_register') : '',
        formValues: h.response.body?.formValues || { redirect: String(h.request.query.redirect || '') },
    };
    h.response.template = 'sitoj_identity.html';
}
