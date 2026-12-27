import { element, link, request } from './dom';

interface Hit { id: string; label: string; url: string }

/** Search through the current team's standard, permission-scoped API. */
export function siteSearch() {
    const dialog = document.querySelector<HTMLDialogElement>('dialog.sj-search');
    if (!dialog?.showModal) return;
    const input = dialog.querySelector('input')!;
    const results = dialog.querySelector<HTMLElement>('[data-search-results]')!;
    const status = dialog.querySelector<HTMLElement>('[role=status]')!;
    const library = dialog.dataset.library!;
    const domain = encodeURIComponent(dialog.dataset.domain!);
    const base = library.replace(/\/p\/?$/, '');
    const more = dialog.querySelector<HTMLAnchorElement>('footer a')!;
    let timer: number;
    let version = 0;
    const group = (label: string, items: Hit[]) => {
        if (!items.length) return;
        results.append(element('h2', label));
        for (const item of items) {
            const a = link('', item.url);
            a.append(element('small', item.id), element('span', item.label), element('b', '›'));
            results.append(a);
        }
    };
    const load = async (query: string, ticket: number) => {
        const [problems, users] = await Promise.allSettled([
            request(library + '?' + new URLSearchParams({ q: query, limit: '10' })),
            request('/d/' + domain + '/api/users', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ args: { search: query }, projection: ['_id', 'uname'] }),
            }),
        ]);
        if (ticket !== version) return;
        const tasks = problems.status === 'fulfilled' && problems.value?.pdocs;
        const people = users.status === 'fulfilled' && users.value;
        if (Array.isArray(tasks)) group('题目', tasks.slice(0, 10).map(p => ({
            id: p.pid || 'P' + p.docId, label: p.title, url: library + '/' + encodeURIComponent(p.docId),
        })));
        if (Array.isArray(people)) group('用户', people.slice(0, 10).map(u => ({
            id: 'UID ' + u._id, label: u.uname, url: base + '/user/' + encodeURIComponent(u._id),
        })));
        const failed = [!Array.isArray(tasks) && '题目', !Array.isArray(people) && '用户'].filter(Boolean);
        if (failed.length) {
            status.textContent = failed.join('和') + '搜索暂时不可用。';
            const retry = element('button', '重试', 'sj-btn');
            retry.onclick = () => { input.focus(); search(); };
            status.append(retry);
        } else status.textContent = results.childElementCount ? '' : '没有匹配的题目或用户，请更换关键词。';
    };
    function search() {
        clearTimeout(timer);
        const ticket = ++version;
        const query = input.value.trim();
        results.replaceChildren();
        status.textContent = query ? '正在搜索…' : '输入题号、题目名称或用户名';
        more.href = query ? library + '?' + new URLSearchParams({ keyword: query }) : library;
        if (query) timer = window.setTimeout(() => void load(query, ticket), 280);
    }
    function open() {
        if (dialog.open) return dialog.close();
        if (document.querySelector('dialog[open]')) return;
        input.value = '';
        search();
        dialog.showModal();
        input.focus();
    }
    document.body.classList.add('sj-has-search');
    document.querySelectorAll<HTMLElement>('[data-site-search]').forEach(entry => {
        entry.onclick = e => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            open();
        };
    });
    window.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (!e.repeat) open();
        }
    }, true);
    input.addEventListener('input', e => { if (!(e as InputEvent).isComposing) search(); });
    input.addEventListener('compositionend', search);
    dialog.onclose = () => { clearTimeout(timer); version++; };
    dialog.querySelector('header button')!.addEventListener('click', () => dialog.close());
    dialog.onclick = e => {
        if (e.target === dialog) dialog.close();
    };
    dialog.onkeydown = e => {
        if (e.isComposing) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            dialog.close();
            return;
        }
        const items = Array.from(results.querySelectorAll('a'));
        if (e.key === 'Enter' && e.target === input) {
            e.preventDefault();
            items[0]?.click();
        }
        if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !items.length) return;
        e.preventDefault();
        const active = items.findIndex(a => a === document.activeElement);
        const next = active + (e.key === 'ArrowDown' ? 1 : -1);
        (items[next] || input).focus();
    };
}
