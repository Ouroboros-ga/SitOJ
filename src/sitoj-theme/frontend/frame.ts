import { staffTools } from './staff';
import { memberTools } from './members';
import { siteSearch } from './search';
import { rateLimitHint } from './form-rules';
import { initTools } from './tools';

/** Keep permission-sensitive rendering on the server. Only enhance local controls here. */
export function initFrame() {
    const node = document.querySelector<HTMLElement>('#panel');
    if (!node || node.dataset.frame) return;
    node.dataset.frame = '1';
    staffTools();
    memberTools();
    siteSearch();
    initTools();
    const hamburger = node.querySelector<HTMLButtonElement>('.header__hamburger');
    if (hamburger) {
        const root = document.documentElement;
        const expanded = () => root.classList.contains('slideout-open');
        const sync = () => {
            hamburger.setAttribute('aria-expanded', String(expanded()));
            hamburger.setAttribute('aria-label', expanded() ? '关闭导航' : '打开导航');
        };
        hamburger.setAttribute('aria-controls', 'menu');
        sync();
        new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['class'] });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && expanded() && !document.querySelector('dialog[open]')) {
                hamburger.click();
                hamburger.focus();
            }
        });
    }
    // These labels are literals in Hydro's footer and Prism toolbar.
    const languages = node.querySelector('.footer [data-dropdown-target="#menu-footer-lang"] > span');
    languages?.childNodes.forEach(child => {
        if (child.nodeType === Node.TEXT_NODE && child.textContent.trim() === 'Language') child.textContent = ' 语言 ';
    });
    node.querySelectorAll<HTMLElement>('.footer .footer__extra-link-item').forEach(item => {
        if (/^Worker \d+,/.test(item.textContent.trim())) item.hidden = true;
    });
    const copyLabels = (container: Element) => {
        container.querySelectorAll('.toolbar .toolbar-item a').forEach(a => {
            if (a.textContent === 'Copy') a.textContent = '复制';
        });
    };
    copyLabels(node);
    new MutationObserver(changes => {
        for (const change of changes) {
            change.addedNodes.forEach(added => {
                if (added instanceof Element) copyLabels(added.tagName === 'A' ? added.parentElement || added : added);
            });
        }
    }).observe(node, { childList: true, subtree: true });
    const captions: Record<string, string> = {
        default: '默认成员', root: '负责人', admin: '管理员', student: '学生', teacher: '教师',
        guest: '访客', coach: '教练', 'Boy ♂': '男', 'Girl ♀': '女', Other: '其他',
    };
    node.querySelectorAll<HTMLOptionElement>('select[name=role] option,select[name=gender] option').forEach(opt => {
        const key = opt.textContent.trim();
        if (Object.hasOwn(captions, key)) {
            const value = opt.value;
            opt.textContent = captions[key];
            opt.value = value;
        }
    });
    const upload = node.querySelector<HTMLFormElement>('form.sj-send');
    if (upload) {
        const file = upload.querySelector<HTMLInputElement>('[name=file]');
        const code = upload.querySelector<HTMLTextAreaElement>('[name=code]');
        const remove = upload.querySelector<HTMLButtonElement>('[data-remove-file]');
        const warning = upload.querySelector<HTMLElement>('[role=alert]');
        const update = () => {
            remove.hidden = !file.files.length;
            warning.textContent = file.files.length && code?.value.trim()
                ? '请移除文件或清空输入框，只保留一种提交方式。' : '';
        };
        upload.addEventListener('input', update);
        remove.addEventListener('click', () => {
            file.value = '';
            update();
            file.focus();
        });
        upload.addEventListener('submit', (e) => {
            update();
            if (!file.files.length && !code?.value.trim()) {
                warning.textContent = code ? '请先填写内容或上传文件。' : '请先上传文件。';
            }
            if (warning.textContent) {
                e.preventDefault();
                (code || file).focus();
            } else {
                if (file.files.length && code) code.value = '';
                upload.querySelector<HTMLButtonElement>('button.primary').disabled = true;
            }
        });
        window.addEventListener('pageshow', () => {
            upload.querySelector<HTMLButtonElement>('button.primary').disabled = false;
            update();
        });
        update();
    }
    const event = document.documentElement.dataset.page || '';
    if (event === 'sitoj_import') {
        const form = node.querySelector<HTMLFormElement>('form.sj-package');
        const prefix = form.querySelector<HTMLInputElement>('[name=preferredPrefix]');
        const file = form.querySelector<HTMLInputElement>('[name=file]');
        const alert = form.querySelector<HTMLElement>('[role=alert]');
        const button = form.querySelector<HTMLButtonElement>('button.primary');
        const update = () => {
            const name = file.files[0]?.name;
            file.setCustomValidity(!name ? '请先选择题目包。' : /\.zip$/i.test(name) ? '' : '请选择 ZIP 格式的题目包。');
            prefix.setCustomValidity(prefix.validity.patternMismatch ? '题号前缀只能包含英文字母。' : '');
            alert.textContent = file.validationMessage || prefix.validationMessage;
            alert.hidden = !alert.textContent;
        };
        form.oninput = update;
        form.addEventListener('invalid', update, true);
        form.onsubmit = () => {
            button.disabled = true;
            button.textContent = '正在导入…';
        };
        window.addEventListener('pageshow', () => {
            button.disabled = false;
            button.textContent = '确认导入';
        });
    }
    // Schema descriptions are rendered verbatim by Hydro's async config editor.
    // Limit localization to the heading, leaving editable settings untouched.
    const settings = event === 'manage_config' && node.querySelector('#app');
    if (settings) {
        const labels = (window as Window & { LOCALES?: Record<string, string> }).LOCALES;
        const translate = () => settings.querySelectorAll('h2').forEach(heading => {
            const name = heading.textContent.trim();
            if (name !== 'Service worker optimization settings') return;
            const translated = labels?.[name];
            heading.textContent = translated && translated !== name ? translated : '离线缓存设置';
        });
        translate();
        new MutationObserver(translate).observe(settings, { childList: true, subtree: true, characterData: true });
    }
    if (event === 'problem_config') {
        const translate = () => node.querySelectorAll<HTMLElement>('.problem-config-allotment [role=tab]').forEach(tab => {
            const value = tab.textContent.trim();
            const error = value.match(/^Errors\((\d+)\)$/);
            if (value !== 'No Errors' && !error) return;
            const label = Array.from(tab.querySelectorAll('span')).reverse().find(s => s.textContent.trim() === value) || tab;
            label.textContent = error ? '配置错误（' + error[1] + '）' : '检查通过';
        });
        translate();
        new MutationObserver(translate).observe(node, { childList: true, subtree: true, characterData: true });
    }
    node.querySelectorAll<HTMLAnchorElement>('.sj-rail .menu__link').forEach(a => {
        if (a.pathname === location.pathname && !a.hash) {
            a.classList.add('active');
            a.setAttribute('aria-current', 'page');
        }
    });
    // Center the active tab horizontally without moving the document vertically.
    requestAnimationFrame(() => {
        node.querySelectorAll<HTMLElement>('.sj-teaching-rail nav,.sj-rail .menu,.sj-switch,.sj-tabs').forEach(nav => {
            const active = nav.querySelector<HTMLElement>('[aria-current],a.active');
            if (!active || nav.scrollWidth <= nav.clientWidth) return;
            nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left
                - (nav.clientWidth - active.clientWidth) / 2;
        });
    });
    const logs = node.querySelector('.sj-admin #messages');
    if (logs) {
        const text = new Map([
            ['Connection opened', '已连接到检查服务。'],
            ['Connection closed', '检查连接已关闭。'],
            ['SMTP account is not provided, email verification disabled', '尚未配置邮件账号，邮箱验证已停用。'],
            ["server.url isn't set", '尚未设置网站地址（server.url），请在系统设置中填写。'],
            ['IP header seems incorrect. Check dashboard>settings>server', '未能读取访问者 IP，请在系统设置中核对请求头。'],
        ]);
        const translate = () => logs.querySelectorAll('blockquote').forEach(note => {
            const label = text.get(note.textContent.trim().replace(/\s+/g, ' ').replace(/\.$/, ''));
            if (label) note.textContent = label;
        });
        translate();
        new MutationObserver(translate).observe(logs, { childList: true, subtree: true });
    }
    if (event.startsWith('homework_')) {
        node.querySelectorAll<HTMLAnchorElement>('.menu__link[href*="/scoreboard"]').forEach(a => {
            a.textContent = '作业成绩单';
        });
    }
    if (event === 'contest_clarification') {
        const send = node.querySelector<HTMLButtonElement>('#reply_or_broadcast button[type=submit]');
        if (send) send.textContent = '发送';
    }
    if (event === 'manage_user_import') {
        const send = node.querySelector<HTMLInputElement>('.sj-panel input[type=submit]');
        if (send) send.value = '确认导入';
    }
    const questions = node.querySelector('.section--clarifications');
    if (questions) {
        questions.id = 'questions';
        if (location.hash === '#questions') questions.scrollIntoView();
    }
    const countdown = node.querySelector<HTMLElement>('[data-countdown]');
    if (countdown) {
        const update = () => {
            const seconds = Math.max(0, Math.ceil((Number(countdown.dataset.countdown) - Date.now()) / 1000));
            const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
            countdown.textContent = seconds ? clock.map(n => String(n).padStart(2, '0')).join(':') : '请刷新页面';
            if (seconds && countdown.isConnected) setTimeout(update, 1000);
        };
        update();
    }
    const entry = node.querySelector<HTMLElement>('.sj-join, .sj-join-panel');
    if (entry) {
        if (entry.classList.contains('sj-join')) {
            entry.hidden = location.hash !== '#join';
        }
        node.querySelector('[data-join]')?.addEventListener('click', (e) => {
            e.preventDefault();
            if (entry.classList.contains('sj-join')) {
                entry.hidden = !entry.hidden;
                if (!entry.hidden) entry.querySelector('input')?.focus();
            } else {
                entry.scrollIntoView({ behavior: 'smooth', block: 'center' });
                entry.querySelector<HTMLInputElement>('input[name=code]')?.focus();
            }
        });
    }
    node.addEventListener('submit', e => {
        const form = e.target;
        if (form instanceof HTMLFormElement && form.dataset.confirm && !confirm(form.dataset.confirm)) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);
    const join = node.querySelector<HTMLFormElement>('form[data-sj-join]');
    if (join) join.addEventListener('submit', async e => {
        e.preventDefault();
        const button = join.querySelector('button')!;
        const message = join.querySelector<HTMLElement>('[role=alert]')!;
        if (button.disabled) return;
        button.disabled = true;
        message.hidden = true;
        try {
            const response = await fetch(join.action, {
                method: 'POST', body: new FormData(join), headers: { Accept: 'application/json' },
            });
            const data = response.status === 429 ? {} : await response.json();
            if (!response.ok || data.error) {
                const hint = data.error?.message && /[\u4e00-\u9fa5]/.test(data.error.message)
                    ? data.error.message
                    : data.error?.name?.includes('InvitationCode')
                        ? '邀请码无效或已过期，请联系团队管理员。'
                        : '暂时无法加入，请向教师确认加入条件。';
                message.textContent = rateLimitHint(response.status, data.error) || hint;
                message.hidden = false;
                join.querySelector<HTMLInputElement>('input[name=code]')?.focus();
                return;
            }
            if (data.multiple && Array.isArray(data.candidates)) {
                join.submit();
                return;
            }
            const next = new URL(data.url || '/home/domain', location.href);
            location.assign(next.origin === location.origin ? next.href : '/home/domain');
        } catch {
            message.textContent = '网络连接中断，请检查网络后重试。';
            message.hidden = false;
        } finally {
            button.disabled = false;
        }
    });
    // Wide grade sheets and system tables scroll locally. Leave editable grids,
    // markdown and Hydro's own responsive containers intact.
    node.querySelectorAll('table.data-table').forEach(table => {
        if (table.closest('.table-container,.sj-scroll,.typo,.data-table-container,.sj-table-wrap')) return;
        const wrap = document.createElement('div');
        wrap.className = 'sj-table-wrap';
        table.before(wrap);
        wrap.append(table);
    });
}
