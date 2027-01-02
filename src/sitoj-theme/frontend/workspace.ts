import type { Site } from './portal';
import { publish } from './publish';
import { author } from './author';
import { explain, request } from './dom';
import { records } from './records';
import { chapters } from './chapters';
import { historyList, runAllSamples, submitCode } from './judge';
import { mountCodeEditor } from './code-editor';
import type { SampleCase } from '../lib/workspace-core';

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
    samples?: SampleCase[];
    wsBase?: string;
}

function extractSamplesFromDom(root: ParentNode): SampleCase[] {
    const inputs = Array.from(root.querySelectorAll<HTMLElement>('.problem-content pre code[class*="language-input"]'));
    const outputs = Array.from(root.querySelectorAll<HTMLElement>('.problem-content pre code[class*="language-output"]'));
    const total = Math.max(inputs.length, outputs.length);
    const out: SampleCase[] = [];
    for (let i = 0; i < total; i += 1) {
        out.push({
            id: String(i + 1),
            label: `样例 ${i + 1}`,
            input: (inputs[i]?.textContent || '').replace(/\r\n/g, '\n').replace(/\n$/, ''),
            output: (outputs[i]?.textContent || '').replace(/\r\n/g, '\n').replace(/\n$/, ''),
        });
    }
    return out;
}

function bindBackLink(anchor: HTMLAnchorElement | null, originLabel: string) {
    if (!anchor || !document.referrer || originLabel !== '题库') return;
    try {
        const previous = new URL(document.referrer);
        if (previous.origin === location.origin && previous.pathname === anchor.pathname) {
            anchor.href = previous.href;
            if (history.length > 1) {
                anchor.onclick = (e) => {
                    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    history.back();
                };
            }
        }
    } catch { /* ignore invalid referrer */ }
}

function bindStarButtons(selector: string, reloadOnUnstar = false) {
    const alert = document.querySelector<HTMLElement>('.sj-library .sj-feedback');
    document.querySelectorAll<HTMLButtonElement>(selector).forEach((btn) => {
        if (btn.dataset.sjStarBound) return;
        btn.dataset.sjStarBound = '1';
        btn.onclick = async () => {
            if (btn.disabled) return;
            const next = btn.getAttribute('aria-pressed') !== 'true';
            btn.disabled = true;
            if (alert) alert.hidden = true;
            try {
                const body = new URLSearchParams({ operation: 'star', star: String(next) });
                await request(btn.dataset.sjStar!, { method: 'POST', body }, '暂时无法更新收藏，请重试。');
                btn.setAttribute('aria-pressed', String(next));
                btn.title = next ? '取消收藏' : '收藏';
                if (reloadOnUnstar && !next) location.reload();
            } catch (error) {
                if (alert) {
                    alert.textContent = explain(error, '暂时无法更新收藏，请重试。');
                    alert.hidden = false;
                    btn.after(alert);
                }
            } finally {
                btn.disabled = false;
            }
        };
    });
}

function enhanceServerWorkspace(site: Site, editor: Editor, shell: HTMLElement) {
    const section = shell.querySelector<HTMLElement>('[data-sj-editor-panel]');
    const form = section?.querySelector<HTMLFormElement>('form');
    if (!section || !form) return;

    const backAnchor = shell.querySelector<HTMLAnchorElement>('[data-sj-back]');
    bindBackLink(backAnchor, editor.originLabel);
    bindStarButtons('[data-sj-star]');

    const lang = form.querySelector<HTMLSelectElement>('select[name=lang]')!;
    const code = form.querySelector<HTMLTextAreaElement>('textarea[name=code]')!;
    const input = form.querySelector<HTMLTextAreaElement>('textarea[name=input]')!;
    const run = form.querySelector<HTMLButtonElement>('button[name=pretest]')!;
    const feedback = form.querySelector<HTMLElement>('[data-editor-feedback]') || form.querySelector('small')!;
    const focus = shell.querySelector<HTMLButtonElement>('[data-expand]');
    const editorBox = form.querySelector<HTMLElement>('[data-editor-box]');
    const cursorEl = form.querySelector<HTMLElement>('[data-cursor-pos]');
    const ceBanner = form.querySelector<HTMLElement>('[data-ce-banner]');

    const samples = editor.samples?.length ? editor.samples : extractSamplesFromDom(shell);
    let activeSampleIndex: number | null = samples.length ? 0 : null;

    const pillsWrap = form.querySelector<HTMLElement>('[data-sample-pills]');
    const expectedPreview = form.querySelector<HTMLElement>('[data-expected-preview]');
    const expectedText = form.querySelector<HTMLElement>('[data-expected-text]');

    const selectSample = (idx: number | null) => {
        activeSampleIndex = idx;
        pillsWrap?.querySelectorAll<HTMLButtonElement>('[data-sample-idx]').forEach((btn) => {
            const isTarget = idx === null
                ? btn.dataset.sampleIdx === 'custom'
                : btn.dataset.sampleIdx === String(idx);
            btn.classList.toggle('is-active', isTarget);
        });
        if (idx !== null && samples[idx]) {
            input.value = samples[idx].input;
            if (expectedPreview && expectedText) {
                expectedText.textContent = samples[idx].output;
                expectedPreview.hidden = !samples[idx].output;
            }
        } else if (expectedPreview) {
            expectedPreview.hidden = true;
        }
    };

    pillsWrap?.addEventListener('click', (e) => {
        const btn = (e.target as Element)?.closest<HTMLButtonElement>('[data-sample-idx]');
        if (!btn) return;
        const raw = btn.dataset.sampleIdx;
        if (raw === 'custom') {
            selectSample(null);
            input.focus();
            return;
        }
        const parsed = Number(raw);
        if (Number.isInteger(parsed) && samples[parsed]) {
            selectSample(parsed);
        }
    });

    input.addEventListener('input', () => {
        if (activeSampleIndex !== null && samples[activeSampleIndex] && input.value !== samples[activeSampleIndex].input) {
            selectSample(null);
        }
    });

    const codeEditor = mountCodeEditor(editorBox, code, lang, cursorEl, ceBanner);

    const submitBtn = form.querySelector<HTMLButtonElement>('[data-sj-send]')!;
    const runAllBtn = form.querySelector<HTMLButtonElement>('[data-run-all]');
    let workspaceBusy = false;
    const busyLock = {
        isBusy: () => workspaceBusy,
        setBusy(value: boolean) {
            workspaceBusy = value;
            run.disabled = submitBtn.disabled = value;
            if (runAllBtn) runAllBtn.disabled = value;
            form.setAttribute('aria-busy', String(value));
        },
    };

    if (runAllBtn && samples.length >= 2) {
        runAllBtn.onclick = () => {
            if (busyLock.isBusy()) return;
            void runAllSamples(form, samples, editor.wsBase, (diags) => codeEditor.setDiagnostics(diags), busyLock);
        };
    }

    submitCode(form, feedback, run, {
        wsBase: editor.wsBase,
        busyLock,
        getExpectedOutput: () => (activeSampleIndex !== null && samples[activeSampleIndex] ? samples[activeSampleIndex].output : null),
        onDiagnostics: (diags) => codeEditor.setDiagnostics(diags),
    });

    // 兼容题面内样例块的「填入试运行」按钮
    shell.addEventListener('click', (e) => {
        const button = (e.target as Element)?.closest('.scratchpad-fill-button');
        if (!button || !editor.pretest) return;
        const sampleText = button.closest('.sample')?.querySelector('pre code')?.textContent;
        if (!sampleText) return;
        e.preventDefault();
        e.stopPropagation();
        const cleaned = sampleText.replace(/\r\n/g, '\n').replace(/\n$/, '');
        const matchedIdx = samples.findIndex((s) => s.input === cleaned);
        if (matchedIdx !== -1) selectSample(matchedIdx);
        else {
            selectSample(null);
            input.value = cleaned;
        }
        input.focus();
    }, true);

    // 本机草稿保存与恢复
    const key = 'sitoj:draft:' + site.uid + ':' + editor.post + ':' + (editor.draftScope ? editor.draftScope + ':' : '');
    const drafts = new Map<string, string>();
    const read = (name: string) => {
        try { return drafts.get(name) ?? localStorage.getItem(key + name) ?? ''; }
        catch { return drafts.get(name) || ''; }
    };
    const last = read('preferred') || editor.lang;
    if (last && Array.from(lang.options).some((opt) => opt.value === last)) {
        lang.value = last;
    }
    const restore = () => {
        code.value = read('code:' + lang.value);
        feedback.textContent = code.value ? '已恢复本机草稿' : '';
        codeEditor.refresh();
    };
    restore();
    lang.onchange = restore;
    code.addEventListener('input', () => {
        const name = 'code:' + lang.value;
        drafts.set(name, code.value);
        try {
            localStorage.setItem(key + 'preferred', lang.value);
            localStorage.setItem(key + name, code.value);
            feedback.textContent = '已保存到本机';
        } catch {
            feedback.textContent = '本机无法保存草稿';
        }
    });

    form.querySelector<HTMLButtonElement>('[data-reset]')?.addEventListener('click', () => {
        if (code.value && !confirm('重置当前语言的代码？本机草稿也会清空。')) return;
        code.value = '';
        codeEditor.setDiagnostics([]);
        code.dispatchEvent(new Event('input'));
        feedback.textContent = '已重置';
        code.focus();
    });

    code.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            form.requestSubmit(form.querySelector<HTMLButtonElement>('[data-sj-send]')!);
        }
    });

    // 专注模式切换
    if (focus) {
        const toolbar = focus.parentElement;
        focus.onclick = () => {
            const full = section.classList.toggle('sj-full');
            focus.setAttribute('aria-pressed', String(full));
            focus.textContent = full ? '退出专注' : '专注模式';
            document.body.classList.toggle('sj-lock', full);
            if (full) form.querySelector('h2')!.after(focus);
            else toolbar?.prepend(focus);
            code.focus();
            codeEditor.refresh();
        };
        section.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && section.classList.contains('sj-full')) focus.click();
        });
    }

    // 左侧题面 / 我的提交 / 同学提交 / 题解与讨论 Tab 切换
    const tabs = shell.querySelector<HTMLElement>('[data-sj-problem-tabs]');
    const statementEl = shell.querySelector<HTMLElement>('[data-sj-statement]');
    const historyEl = shell.querySelector<HTMLElement>('[data-sj-history]');
    if (tabs && statementEl && historyEl) {
        const activateTab = (tabName: string) => {
            tabs.querySelectorAll<HTMLButtonElement>('button[data-tab]').forEach((btn) => {
                btn.setAttribute('aria-pressed', String(btn.dataset.tab === tabName));
            });
            const isStatement = tabName === 'statement';
            statementEl.hidden = !isStatement;
            historyEl.hidden = isStatement;
            if (isStatement) return;
            const pane = document.createElement('div');
            historyEl.replaceChildren(pane);
            if (tabName === 'mine') {
                if (editor.mine) void historyList(pane, editor.mine, site.uid, false);
                else pane.textContent = '暂未开放提交记录。';
            } else if (tabName === 'peers') {
                if (editor.peers) void historyList(pane, editor.peers, site.uid, true);
                else pane.textContent = '同学提交未开放。' + editor.scope + '。';
            } else if (tabName === 'discuss') {
                for (const [href, label] of [
                    [editor.solution, '查看题解'],
                    [editor.discussion, '查看讨论'],
                    [editor.history, '查看任务提交'],
                ]) {
                    if (!href) continue;
                    const a = document.createElement('a');
                    a.className = 'sj-tool';
                    a.textContent = label + '　›';
                    a.href = href;
                    pane.append(a);
                }
            }
        };

        tabs.addEventListener('click', (e) => {
            const btn = (e.target as Element)?.closest<HTMLButtonElement>('button[data-tab]');
            if (!btn?.dataset.tab) return;
            activateTab(btn.dataset.tab);
        });

        form.addEventListener('sj-judged', () => {
            const mineBtn = tabs.querySelector<HTMLButtonElement>('button[data-tab="mine"]');
            if (mineBtn?.getAttribute('aria-pressed') === 'true') activateTab('mine');
        });
    }
}

function library() {
    const form = document.querySelector<HTMLFormElement>('.sj-library-controls');
    if (!form) return;
    const onlyFavorites = new URLSearchParams(location.search).get('star') === '1';
    // Hydro mounts an additional form on its own [data-star] containers.
    bindStarButtons('.sj-library [data-sj-star]', onlyFavorites);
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

    const problemShell = document.querySelector<HTMLElement>('[data-sitoj-problem]');
    if (problemShell && site.editor) {
        enhanceServerWorkspace(site, site.editor, problemShell);
    } else if (problemShell) {
        bindBackLink(problemShell.querySelector<HTMLAnchorElement>('[data-sj-back]'), problemShell.querySelector<HTMLAnchorElement>('[data-sj-back]')?.dataset.originLabel || '');
        bindStarButtons('[data-sj-star]');
    }

    if (site.page === 'problem_main.html') library();
    if (site.page === 'training_edit.html') chapters();
    if (site.publisher) publish(site, site.publisher);
    if (site.authoring) author(site.authoring);
    records(site);
}
