import { element, explain, link, request } from './dom';
import { pending, verdict } from '../lib/verdict';

interface Result {
    _id: string;
    status: number;
    score?: number;
    code?: string;
    lang?: string;
    uid: number;
    progress?: number;
    compilerTexts?: (string | { message: string })[];
    testCases?: { status: number; message?: string; time?: number }[];
}

function details(box: HTMLElement, record: Result, pretest: boolean) {
    const compiler = record.compilerTexts?.map(t => typeof t === 'string' ? t : t.message).join('\n');
    if (compiler) box.append(element('pre', compiler));
    const cases = record.testCases || [];
    if (!pretest && cases.length) {
        const strip = element('div', '', 'sj-checks');
        cases.forEach((t, j) => {
            const badge = element('span', '#' + (j + 1) + ' ' + verdict(t.status));
            badge.title = typeof t.time === 'number' ? Math.round(t.time) + ' ms' : '';
            if (t.status === 1) badge.className = 'sj-ok';
            strip.append(badge);
        });
        box.append(strip);
    }
    if (pretest) for (const t of cases) {
        if (typeof t.message === 'string') box.append(element('pre', t.message || '无输出'));
    }
    if (record.status === 8) box.append(element('p', '请在提交详情中核对评测信息，或联系教师。'));
}

export function submitCode(form: HTMLFormElement, status: HTMLElement, run: HTMLButtonElement) {
    let busy = false;
    const box = form.querySelector<HTMLElement>('[data-results]')!;
    const input = form.querySelector<HTMLTextAreaElement>('[name=input]')!;
    const code = form.querySelector<HTMLTextAreaElement>('[name=code]')!;
    const submit = form.querySelector<HTMLButtonElement>('[data-sj-send]')!;
    const active = (value: boolean) => {
        busy = value;
        run.disabled = submit.disabled = value;
        form.setAttribute('aria-busy', String(value));
    };
    const update = (text: string, href?: string) => {
        box.hidden = false;
        const top = element('div', '', 'sj-line');
        top.append(element('strong', text));
        if (href) top.append(link('提交详情　›', href));
        box.replaceChildren(top);
    };
    const watch = async (href: string, pretest: boolean) => {
        active(true);
        try {
            for (let i = 0; i < 45; i++) {
                const { rdoc }: { rdoc: Result } = await request(href);
                if (!rdoc || typeof rdoc.status !== 'number') {
                    update('已提交，暂未开放评测结果', href);
                    return;
                }
                const score = !pretest && !pending(rdoc.status) && typeof rdoc.score === 'number' ? `　${rdoc.score} 分` : '';
                const progress = pending(rdoc.status) && rdoc.progress ? `　${Math.round(rdoc.progress)}%` : '';
                update((pretest ? '试运行　' : '评测结果　') + verdict(rdoc.status) + score + progress, href);
                box.dataset.state = pending(rdoc.status) ? 'pending' : rdoc.status === 1 ? 'pass' : 'fail';
                if (!pending(rdoc.status)) {
                    details(box, rdoc, pretest);
                    form.dispatchEvent(new CustomEvent('sj-judged', { bubbles: true }));
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, Math.min(2000, 420 + 95 * i)));
            }
            update('评测尚未结束，可在提交详情中查看进度。', href);
        } catch (err) {
            update(explain(err, '连接中断，已保留本次提交。'), href);
            const retry = element('button', '重新获取结果', 'sj-btn');
            retry.type = 'button';
            retry.onclick = () => { if (!busy) void watch(href, pretest); };
            box.append(retry);
        } finally { active(false); }
    };
    form.onsubmit = async e => {
        e.preventDefault();
        if (busy) return;
        const pretest = e.submitter === run;
        if (!code.value.trim() || (pretest && !input.value)) {
            const noCode = !code.value.trim();
            status.textContent = noCode ? '请填写代码' : '请填写自定义输入';
            (noCode ? code : input).focus();
            return;
        }
        const body = new URLSearchParams({ lang: form.querySelector('select')!.value, code: code.value });
        if (pretest) {
            body.set('pretest', 'true');
            body.set('input', input.value);
        }
        active(true);
        box.dataset.state = 'pending';
        update(pretest ? '正在试运行…' : '正在提交…');
        requestAnimationFrame(() => box.scrollIntoView({ block: 'nearest' }));
        try {
            const data = await request(form.action, { method: 'POST', body });
            const next = new URL(data.url || '', location.origin);
            if (!data.url || next.origin !== location.origin) throw new Error('请在我的提交中核对本次提交。');
            if (data.rid) await watch(next.href, pretest);
            else {
                update('已提交，评测结果将在开放后显示。');
                box.append(link('返回任务', next.href));
            }
        } catch (err) {
            update(explain(err, '暂时无法确认结果，请先查看我的提交，避免重复提交。'));
        } finally { active(false); }
    };
}

// Only request source on demand, via the same authorized detail route as the record list.
export async function historyList(panel: HTMLElement, url: string, viewer: number, peers: boolean) {
    panel.replaceChildren(element('p', '正在加载提交记录…', 'sj-empty'));
    try {
        const directory = new URL(url, location.href);
        directory.searchParams.set('sitojHistory', '1');
        const data = await request(directory.href);
        if (!Array.isArray(data.rdocs)) throw new Error('暂时无法获取提交记录。');
        const readable = new Set<string>(data.readable || []);
        const records: Result[] = data.rdocs.filter((r: Result) => !peers || r.uid !== viewer);
        panel.replaceChildren();
        if (!records.length) panel.append(element('p', '暂无提交', 'sj-empty'));
        for (const r of records.slice(0, 12)) {
            const href = directory.pathname.replace(/\/$/, '') + '/' + r._id;
            const row = element('div', '', 'sj-line sj-history-line');
            const info = element('div', '', 'sj-grow');
            const author = data.udict?.[r.uid]?.uname || String(r.uid);
            info.append(link(verdict(r.status), href, r.status === 1 ? 'sj-ok' : ''));
            const stamp = new Date(parseInt(String(r._id).slice(0, 8), 16) * 1000)
                .toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
            info.append(element('small', [author, r.lang, stamp].filter(Boolean).join('　')));
            if (!readable.has(String(r._id))) {
                row.append(info, link('提交详情', href, 'sj-btn'));
                panel.append(row);
                continue;
            }
            const button = element('button', '查看代码', 'sj-btn');
            button.type = 'button';
            const body = element('div', '', 'sj-code-preview');
            body.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            button.onclick = async () => {
                body.hidden = !body.hidden;
                button.setAttribute('aria-expanded', String(!body.hidden));
                button.textContent = body.hidden ? '查看代码' : '收起代码';
                if (body.hidden) { body.replaceChildren(); return; }
                button.disabled = true;
                body.textContent = '正在加载代码…';
                try {
                    const result = await request(href);
                    body.replaceChildren(result.rdoc?.code ? element('pre', result.rdoc.code) : element('p', '该提交未开放代码。'));
                    body.append(link('提交详情　›', href));
                } catch (err) {
                    body.textContent = explain(err, '暂时无法获取代码，请重试。');
                } finally { button.disabled = false; }
            };
            row.append(info, button);
            panel.append(row, body);
        }
        panel.append(link('查看提交　›', url));
    } catch (err) {
        panel.replaceChildren(element('p', explain(err, '暂时无法获取提交记录，请重试。')), link('查看提交', url));
    }
}
