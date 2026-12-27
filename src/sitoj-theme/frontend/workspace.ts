import type { Site } from './portal';
import { publish } from './publish';
import { author } from './author';
import { explain, request } from './dom';
import { records } from './records';
import { chapters } from './chapters';
import { historyList, submitCode } from './judge';

export interface Editor {
    pid: number;
    langs: { id: string; label: string }[];
    lang?: string;
    post: string;
    pretest: boolean;
    mine: string;
    peers: string;
    scope: string;
    source: string;
    origin: string;
    originLabel: string;
    draftScope: string;
    solution: string;
    discussion: string;
    history: string;
}

function coding(site: Site, editor: Editor) {
    const row = document.querySelector<HTMLElement>('.problem-content-container')?.closest<HTMLElement>('.row[data-sticky-parent]');
    if (!row) return;
    const section = document.createElement('section');
    section.className = 'sj sj-card sj-code';
    section.innerHTML = `<form method="post" data-sitoj-guard="off" data-sitoj-submit="native">
      <div class="sj-line">
        <h2>代码编辑器</h2>
        <div class="sj-line"><select name="lang" aria-label="编程语言"></select>
        <button type="button" class="sj-reset" data-reset title="重置代码" aria-label="重置代码"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4v6h6M4 10a8 8 0 1 1 2 8"/></svg></button></div>
      </div>
      <textarea class="sj-source" aria-label="代码" name="code" required spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off" placeholder="在这里编写代码"></textarea>
      <span class="sj-scope"></span>
      <div data-pretest>
        <div class="sj-line"><label for="sj-input">自定义输入</label><button class="sj-reset" type="button" data-fill>填入样例</button></div>
        <textarea name="input" id="sj-input" aria-label="自定义输入" spellcheck="false" rows="2"></textarea>
      </div>
      <div class="sj-line"><small role="status"></small><div class="sj-line">
        <button class="sj-btn" name="pretest" value="true">▷　试运行</button>
        <button class="sj-btn primary" data-sj-send>提交代码</button>
      </div></div>
      <div class="sj-output" data-results aria-live="polite" hidden></div>
    </form>`;
    const back = document.createElement('div');
    back.className = 'sj sj-line sj-back';
    back.innerHTML = `<div class="sj-line"><a></a><span></span></div><button type="button" class="sj-reset" data-expand aria-pressed="false">专注模式</button>`;
    const anchor = back.querySelector('a')!;
    anchor.textContent = '←　返回' + editor.originLabel;
    anchor.href = editor.origin;
    if (document.referrer && editor.originLabel === '题库') {
        const previous = new URL(document.referrer);
        if (previous.origin === location.origin && previous.pathname === anchor.pathname) {
            anchor.href = previous.href;
            if (history.length > 1) anchor.onclick = e => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                history.back();
            };
        }
    }
    back.querySelector('span')!.textContent = editor.source;
    row.before(back);
    const form = section.querySelector('form')!;
    form.action = editor.post;
    const lang = form.querySelector('select')!;
    const code = form.querySelector<HTMLTextAreaElement>('[name=code]')!;
    const input = form.querySelector<HTMLTextAreaElement>('[name=input]')!;
    const run = form.querySelector<HTMLButtonElement>('[name=pretest]')!;
    const feedback = form.querySelector('small')!;
    const focus = back.querySelector<HTMLButtonElement>('[data-expand]')!;
    section.querySelector('.sj-scope')!.textContent = '代码可见范围 · ' + editor.scope;
    section.querySelector<HTMLElement>('[data-pretest]')!.hidden = run.hidden = !editor.pretest;
    const fill = section.querySelector<HTMLButtonElement>('[data-fill]')!;
    const sample = () => row.querySelector<HTMLElement>('.problem-content pre code[class*="language-input"]')?.textContent || '';
    fill.hidden = !sample();
    fill.onclick = () => {
        if (!input.value || confirm('用样例替换当前输入？')) input.value = sample().replace(/\n$/, '');
        input.focus();
    };
    // Use the form's default submit type: Hydro's global [type=submit] click
    // timer conflates both actions for 5 s. The request lifecycle locks them.
    submitCode(form, feedback, run);
    row.addEventListener('click', e => {
        const button = (e.target as Element)?.closest('.scratchpad-fill-button');
        if (!button || document.documentElement.classList.contains('mode--scratchpad')) return;
        const sampleText = button.closest('.sample')?.querySelector('pre code')?.textContent;
        if (!sampleText || !editor.pretest) return;
        e.preventDefault();
        e.stopPropagation();
        if (!input.value || confirm('用样例替换当前输入？')) input.value = sampleText.replace(/\n$/, '');
        input.focus();
    }, true);
    const key = 'sitoj:draft:' + site.uid + ':' + editor.post + ':' + (editor.draftScope ? editor.draftScope + ':' : '');
    const drafts = new Map<string, string>();
    const read = (name: string) => {
        try { return drafts.get(name) ?? localStorage.getItem(key + name) ?? ''; }
        catch { return drafts.get(name) || ''; }
    };
    const last = read('preferred') || editor.lang;
    editor.langs.forEach(({ id, label }) => lang.add(new Option(label, id, false, id === last)));
    const restore = () => {
        code.value = read('code:' + lang.value);
        feedback.textContent = code.value ? '已恢复本机草稿' : '';
    };
    restore();
    lang.onchange = restore;
    code.oninput = () => {
        const name = 'code:' + lang.value;
        drafts.set(name, code.value);
        try {
            localStorage.setItem(key + 'preferred', lang.value);
            localStorage.setItem(key + name, code.value);
            feedback.textContent = '已保存到本机';
        } catch { feedback.textContent = '本机无法保存草稿'; }
    };
    section.querySelector<HTMLButtonElement>('[data-reset]')!.onclick = () => {
        if (code.value && !confirm('重置当前语言的代码？本机草稿也会清空。')) return;
        code.value = '';
        code.dispatchEvent(new Event('input'));
        feedback.textContent = '已重置';
        code.focus();
    };
    code.onkeydown = e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            form.requestSubmit(form.querySelector<HTMLButtonElement>('[data-sj-send]')!);
            return;
        }
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        code.setRangeText('    ', code.selectionStart, code.selectionEnd, 'end');
        code.dispatchEvent(new Event('input'));
    };
    focus.onclick = () => {
        const full = section.classList.toggle('sj-full');
        focus.setAttribute('aria-pressed', String(full));
        focus.textContent = full ? '退出专注' : '专注模式';
        document.body.classList.toggle('sj-lock', full);
        if (full) form.querySelector('h2')!.after(focus);
        else back.append(focus);
        code.focus();
    };
    section.addEventListener('keydown', e => {
        if (e.key === 'Escape' && section.classList.contains('sj-full')) focus.click();
    });
    row.classList.add('sj-workspace');
    const left = row.querySelector<HTMLElement>(':scope > .medium-9')!;
    left.after(section);
    const tabs = document.createElement('nav');
    tabs.className = 'sj sj-tabs sj-editor-tabs';
    tabs.setAttribute('aria-label', '题目');
    const content = Array.from(left.children) as HTMLElement[];
    const extra = document.createElement('div');
    extra.className = 'sj sj-history';
    extra.hidden = true;
    left.prepend(tabs);
    left.append(extra);
    const switchTab = (label: string, show?: (panel: HTMLDivElement) => void) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-pressed', String(!show));
        tabs.append(button);
        button.onclick = () => {
            for (const tab of Array.from(tabs.children)) tab.setAttribute('aria-pressed', String(tab === button));
            content.forEach(item => { item.hidden = !!show; });
            const panel = document.createElement('div');
            extra.replaceChildren(panel);
            extra.hidden = !show;
            show?.(panel);
        };
        return button;
    };
    switchTab('题目描述');
    const mine = switchTab('我的提交', pane => {
        if (editor.mine) void historyList(pane, editor.mine, site.uid, false);
        else pane.textContent = '暂未开放提交记录。';
    });
    switchTab('同学提交', pane => {
        if (editor.peers) void historyList(pane, editor.peers, site.uid, true);
        else pane.textContent = '同学提交未开放。' + editor.scope + '。';
    });
    if (editor.solution || editor.discussion || editor.history) switchTab('题解与讨论', pane => {
        for (const [href, label] of [[editor.solution, '查看题解'], [editor.discussion, '查看讨论'], [editor.history, '查看任务提交']]) {
            if (!href) continue;
            const a = document.createElement('a');
            a.className = 'sj-tool';
            a.textContent = label + '　›';
            a.href = href;
            pane.append(a);
        }
    });
    form.addEventListener('sj-judged', () => {
        if (mine.getAttribute('aria-pressed') === 'true') mine.click();
    });
    const more = row.querySelector<HTMLElement>(':scope > .medium-3');
    if (more) {
        const details = document.createElement('details');
        details.className = 'sj sj-more';
        const summary = document.createElement('summary');
        summary.textContent = '更多操作';
        details.append(summary);
        row.append(details);
        details.append(more);
    }
}

function library() {
    const form = document.querySelector<HTMLFormElement>('.sj-library-controls');
    if (!form) return;
    const alert = document.querySelector<HTMLElement>('.sj-library .sj-feedback')!;
    const onlyFavorites = new URLSearchParams(location.search).get('star') === '1';
    // Hydro mounts an additional form on its own [data-star] containers.
    document.querySelectorAll<HTMLButtonElement>('.sj-library [data-sj-star]').forEach(btn => {
        btn.onclick = async () => {
            if (btn.disabled) return;
            const next = btn.getAttribute('aria-pressed') !== 'true';
            btn.disabled = true;
            alert.hidden = true;
            try {
                const body = new URLSearchParams({ operation: 'star', star: String(next) });
                await request(btn.dataset.sjStar!, { method: 'POST', body }, '暂时无法更新收藏，请重试。');
                btn.setAttribute('aria-pressed', String(next));
                btn.title = next ? '取消收藏' : '收藏';
                if (onlyFavorites && !next) location.reload();
            } catch (error) {
                alert.textContent = explain(error, '暂时无法更新收藏，请重试。');
                alert.hidden = false;
                btn.after(alert);
            } finally { btn.disabled = false; }
        };
    });
}

export function initWorkspace(site: Site) {
    if (site.author) {
        const bar = document.createElement('div');
        bar.className = 'sj sj-line sj-controls sj-author';
        const name = document.createElement('b');
        name.textContent = site.team;
        if (!document.querySelector('.sj-page-title')) bar.append(name);
        const link = (href: string, label: string) => {
            if (!href) return;
            const a = document.createElement('a');
            a.className = 'sj-btn';
            a.href = href;
            a.textContent = label;
            bar.append(a);
        };
        if (!document.querySelector('.sj-faculty')) link(site.teaching, '教师端');
        if (site.page !== 'problem_detail.html' && !document.querySelector('.sj-page-title')) link(site.author.preview, '查看题面');
        if (site.page !== 'problem_files.html') link(site.author.files, '测试数据');
        if (site.page !== 'problem_edit.html') link(site.author.assign, '加入作业');
        document.querySelector('#panel > .main > .row, .sj-faculty > .sj-panel > .row')?.before(bar);
    }
    if (site.editor) coding(site, site.editor);
    if (site.page === 'problem_main.html') library();
    if (site.page === 'training_edit.html') chapters();
    if (site.publisher) publish(site, site.publisher);
    if (site.authoring) author(site.authoring);
    records(site);
}
