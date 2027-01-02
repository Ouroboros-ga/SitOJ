import { element, explain, link, request } from './dom';
import { pending, verdict } from '../lib/verdict';
import {
    compareOutputs, formatMemoryKb, formatTimeMs, isNormalPretestVerdict,
    normalizeWsBase, parseCompileErrorLines,
    type CompileDiagnostic, type SampleCase,
} from '../lib/workspace-core';
import { highlightCode } from '../lib/code-highlight';

export interface JudgeResult {
    _id: string;
    status: number;
    score?: number;
    time?: number;
    memory?: number;
    code?: string;
    lang?: string;
    uid: number;
    progress?: number;
    compilerTexts?: (string | { message: string })[];
    testCases?: { status: number; message?: string; time?: number; memory?: number }[];
}

export interface BusyLock {
    isBusy(): boolean;
    setBusy(active: boolean): void;
}

export interface SubmitCodeOptions {
    wsBase?: string;
    busyLock?: BusyLock;
    getExpectedOutput?: () => string | null;
    onDiagnostics?: (diags: CompileDiagnostic[]) => void;
}

export interface WatchSocketLike {
    readyState: number;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onerror: (() => void) | null;
    close(): void;
}

export interface WatchLiveDeps {
    fetchRecord?: (href: string) => Promise<{ rdoc?: JudgeResult }>;
    createWebSocket?: (url: string) => WatchSocketLike;
    locationProto?: string;
    locationHost?: string;
    wsOpenState?: number;
    pollDelayMs?: (attempt: number, wsOpen: boolean) => number;
}

function renderWhitespaceVisible(text: string): string {
    return text.replace(/ /g, '·').replace(/\t/g, '→   ');
}

function renderDiffView(expected: string, actual: string): HTMLElement {
    const cmp = compareOutputs(expected, actual);
    const wrap = element('div', '', `sj-diff sj-diff--${cmp.status}`);
    const head = element('div', '', 'sj-line sj-diff-head');
    head.append(element('strong', cmp.summary));
    wrap.append(head);

    if (cmp.status === 'exact') {
        const pre = element('pre', actual || '（空输出）', 'sj-diff-pre');
        wrap.append(pre);
        return wrap;
    }

    const table = document.createElement('table');
    table.className = 'sj-diff-table';
    table.innerHTML = '<thead><tr><th>行</th><th>预期输出</th><th>实际输出</th></tr></thead>';
    const tbody = document.createElement('tbody');
    const maxRows = 40;
    for (const row of cmp.lines.slice(0, maxRows)) {
        const tr = document.createElement('tr');
        tr.className = `is-${row.kind}`;
        const tdLine = element('td', String(row.line), 'sj-diff-ln');
        const showWs = row.kind === 'whitespace';
        const tdExp = element('td', showWs ? renderWhitespaceVisible(row.expected) : row.expected, 'sj-diff-exp');
        const tdAct = element('td', showWs ? renderWhitespaceVisible(row.actual) : row.actual, 'sj-diff-act');
        tr.append(tdLine, tdExp, tdAct);
        tbody.append(tr);
    }
    if (cmp.lines.length > maxRows) {
        const tr = document.createElement('tr');
        const td = element('td', `… 其余 ${cmp.lines.length - maxRows} 行已省略`, 'sj-diff-more');
        td.colSpan = 3;
        tr.append(td);
        tbody.append(tr);
    }
    table.append(tbody);
    wrap.append(table);
    return wrap;
}

function details(
    box: HTMLElement,
    record: JudgeResult,
    pretest: boolean,
    expectedOutput: string | null,
) {
    const compiler = record.compilerTexts?.map((t) => (typeof t === 'string' ? t : t.message)).join('\n');
    if (compiler) box.append(element('pre', compiler));
    const cases = record.testCases || [];
    if (!pretest && cases.length) {
        const strip = element('div', '', 'sj-checks');
        cases.forEach((t, j) => {
            const badge = element('span', '#' + (j + 1) + ' ' + verdict(t.status));
            badge.title = [formatTimeMs(t.time), formatMemoryKb(t.memory)].filter((v) => v !== '-').join(' / ');
            if (t.status === 1) badge.className = 'sj-ok';
            strip.append(badge);
        });
        box.append(strip);
    }
    if (pretest) {
        if (isNormalPretestVerdict(record.status)) {
            const actual = cases.map((t) => (typeof t.message === 'string' ? t.message : '')).join('\n');
            if (expectedOutput !== null) {
                box.append(renderDiffView(expectedOutput, actual));
            } else if (cases.length) {
                for (const t of cases) {
                    if (typeof t.message === 'string') box.append(element('pre', t.message || '无输出'));
                }
            }
        } else if (cases.length) {
            for (const t of cases) {
                if (typeof t.message === 'string' && t.message) box.append(element('pre', t.message));
            }
        }
    }
    if (record.status === 8) box.append(element('p', '请在提交详情中核对评测信息，或联系教师。'));
}

/**
 * 优先复用 Hydro 原生 WebSocket（record-detail-conn）实时接收判题更新，同时保留温和轮询兜底。
 * 当 WebSocket 先于轮询推送终态时，保存并返回终态记录（必要时补拉一次完整详情合并）。
 */
export async function watchRecordLive(
    href: string,
    rid: string,
    wsBase: string | undefined,
    onUpdate: (rdoc: JudgeResult) => void,
    deps: WatchLiveDeps = {},
): Promise<JudgeResult | null> {
    let finished = false;
    let finalRecord: JudgeResult | null = null;
    let wsCompleted = false;
    let ws: WatchSocketLike | null = null;
    let wakeResolve: (() => void) | null = null;

    const fetchRecord = deps.fetchRecord || ((u: string) => request(u));
    const wsOpenState = deps.wsOpenState ?? (typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1);

    const wake = () => {
        if (wakeResolve) {
            const fn = wakeResolve;
            wakeResolve = null;
            fn();
        }
    };

    const closeWs = () => {
        if (!ws) return;
        try { ws.close(); } catch { /* ignore */ }
        ws = null;
    };

    const normalizedBase = normalizeWsBase(wsBase);
    const wsFactory = deps.createWebSocket || (typeof WebSocket !== 'undefined' ? (u: string) => new WebSocket(u) : null);
    if (wsFactory && normalizedBase && rid) {
        try {
            const proto = deps.locationProto || (typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:');
            const host = deps.locationHost || (typeof location !== 'undefined' ? location.host : '');
            // Hydro sends rendered HTML fragments by default. Request the record for sample comparison.
            const wsUrl = `${proto}//${host}${normalizedBase}?rid=${encodeURIComponent(rid)}&noTemplate=1`;
            ws = wsFactory(wsUrl);
            ws.onmessage = (ev) => {
                if (finished) return;
                try {
                    const msg = JSON.parse(String(ev.data || '{}'));
                    if (msg && msg.rdoc && typeof msg.rdoc.status === 'number') {
                        onUpdate(msg.rdoc);
                        if (!pending(msg.rdoc.status)) {
                            finalRecord = msg.rdoc;
                            wsCompleted = true;
                            finished = true;
                            closeWs();
                        }
                    }
                } catch {
                    // 非 JSON 帧或仅含 HTML 片段时，立刻触发一次轻量状态拉取
                }
                wake();
            };
            ws.onerror = () => closeWs();
        } catch {
            ws = null;
        }
    }

    try {
        for (let i = 0; i < 45 && !finished; i += 1) {
            const { rdoc } = await fetchRecord(href);
            if (!rdoc || typeof rdoc.status !== 'number') {
                return finalRecord;
            }
            onUpdate(rdoc);
            if (!pending(rdoc.status)) {
                finalRecord = rdoc;
                finished = true;
                return finalRecord;
            }
            if (finished) break;
            const wsOpen = Boolean(ws && ws.readyState === wsOpenState);
            const delayMs = deps.pollDelayMs
                ? deps.pollDelayMs(i, wsOpen)
                : (wsOpen ? 2500 : Math.min(2000, 420 + 95 * i));
            await new Promise<void>((resolve) => {
                wakeResolve = resolve;
                setTimeout(() => {
                    if (wakeResolve === resolve) wakeResolve = null;
                    resolve();
                }, delayMs);
            });
        }

        // 若 WebSocket 推送的终态帧缺少完整测试点或编译输出，补拉一次权威记录并融合
        if (wsCompleted && finalRecord && !finalRecord.testCases?.length && !finalRecord.compilerTexts?.length) {
            try {
                const fresh = await fetchRecord(href);
                if (fresh?.rdoc && typeof fresh.rdoc.status === 'number') {
                    finalRecord = { ...finalRecord, ...fresh.rdoc };
                    onUpdate(finalRecord);
                }
            } catch {
                // 网络抖动时仍保留 WS 终态记录
            }
        }
        return finalRecord;
    } finally {
        finished = true;
        closeWs();
    }
}

export async function runAllSamples(
    form: HTMLFormElement,
    samples: SampleCase[],
    wsBase: string | undefined,
    onDiagnostics?: (diags: CompileDiagnostic[]) => void,
    busyLock?: BusyLock,
) {
    if (busyLock?.isBusy()) return;
    const box = form.querySelector<HTMLElement>('[data-results]')!;
    const code = form.querySelector<HTMLTextAreaElement>('[name=code]')!;
    const lang = form.querySelector<HTMLSelectElement>('select[name=lang]')!;
    if (!code.value.trim()) {
        box.hidden = false;
        box.dataset.state = 'fail';
        box.replaceChildren(element('strong', '请先填写代码后再试运行样例'));
        code.focus();
        return;
    }

    busyLock?.setBusy(true);
    try {
        box.hidden = false;
        box.dataset.state = 'pending';
        const summary = element('strong', `正在依次试运行 ${samples.length} 组样例…`);
        const list = element('div', '', 'sj-batch-samples');
        box.replaceChildren(summary, list);
        onDiagnostics?.([]);

        let passed = 0;
        let failed = 0;

        for (const s of samples) {
            const card = element('div', '', 'sj-batch-item');
            const head = element('div', '', 'sj-line');
            const title = element('b', s.label);
            const badge = element('span', '运行中…');
            head.append(title, badge);
            card.append(head);
            list.append(card);

            try {
                const body = new URLSearchParams({
                    lang: lang.value,
                    code: code.value,
                    pretest: 'true',
                    input: s.input,
                });
                const data = await request(form.action, { method: 'POST', body });
                const next = new URL(data.url || '', location.origin);
                if (!data.url || next.origin !== location.origin || !data.rid) {
                    throw new Error('试运行未返回记录编号');
                }
                const finalRecord = await watchRecordLive(next.href, String(data.rid), wsBase, () => {});
                if (!finalRecord) {
                    badge.textContent = '评测超时，请在提交详情查看';
                    badge.className = 'sj-warm';
                    failed += 1;
                    continue;
                }
                if (!isNormalPretestVerdict(finalRecord.status)) {
                    if (finalRecord.status === 7) {
                        onDiagnostics?.(parseCompileErrorLines(finalRecord.compilerTexts));
                    }
                    badge.textContent = verdict(finalRecord.status);
                    badge.className = 'sj-warm';
                    const compiler = finalRecord.compilerTexts?.map((t) => (typeof t === 'string' ? t : t.message)).join('\n');
                    if (compiler) card.append(element('pre', compiler));
                    failed += 1;
                    if (finalRecord.status === 7) break;
                    continue;
                }
                const actual = (finalRecord.testCases || []).map((t) => (typeof t.message === 'string' ? t.message : '')).join('\n');
                const cmp = compareOutputs(s.output, actual);
                if (cmp.status === 'exact') {
                    passed += 1;
                    badge.textContent = '通过';
                    badge.className = 'sj-ok';
                } else {
                    failed += 1;
                    badge.textContent = cmp.status === 'whitespace' ? '格式差异' : '输出不符';
                    badge.className = 'sj-warm';
                    card.append(renderDiffView(s.output, actual));
                }
            } catch (err) {
                failed += 1;
                badge.textContent = explain(err, '试运行失败');
                badge.className = 'sj-warm';
                break;
            }
        }

        summary.textContent = failed === 0
            ? `全部 ${samples.length} 组样例试运行通过`
            : `样例试运行完成：通过 ${passed} / ${samples.length} 组`;
        box.dataset.state = failed === 0 ? 'pass' : 'fail';
    } finally {
        busyLock?.setBusy(false);
    }
}

export function submitCode(
    form: HTMLFormElement,
    status: HTMLElement,
    run: HTMLButtonElement,
    options: SubmitCodeOptions = {},
) {
    let localBusy = false;
    const box = form.querySelector<HTMLElement>('[data-results]')!;
    const input = form.querySelector<HTMLTextAreaElement>('[name=input]')!;
    const code = form.querySelector<HTMLTextAreaElement>('[name=code]')!;
    const submit = form.querySelector<HTMLButtonElement>('[data-sj-send]')!;
    const isBusy = () => options.busyLock ? options.busyLock.isBusy() : localBusy;
    const active = (value: boolean) => {
        localBusy = value;
        if (options.busyLock) options.busyLock.setBusy(value);
        else {
            run.disabled = submit.disabled = value;
            form.setAttribute('aria-busy', String(value));
        }
    };
    const update = (text: string, href?: string) => {
        box.hidden = false;
        const top = element('div', '', 'sj-line');
        top.append(element('strong', text));
        if (href) top.append(link('提交详情　›', href));
        box.replaceChildren(top);
    };
    const watch = async (href: string, rid: string, pretest: boolean, expectedOutput: string | null) => {
        active(true);
        try {
            let lastRecord: JudgeResult | null = null;
            const finalRecord = await watchRecordLive(href, rid, options.wsBase, (rdoc) => {
                lastRecord = rdoc;
                const score = !pretest && !pending(rdoc.status) && typeof rdoc.score === 'number' ? `　${rdoc.score} 分` : '';
                const progress = pending(rdoc.status) && rdoc.progress ? `　${Math.round(rdoc.progress)}%` : '';
                const metrics = !pending(rdoc.status) && !pretest
                    ? [formatTimeMs(rdoc.time), formatMemoryKb(rdoc.memory)].filter((v) => v !== '-').join(' / ')
                    : '';
                const suffix = metrics ? `　${metrics}` : '';
                update((pretest ? '试运行　' : '评测结果　') + verdict(rdoc.status) + score + progress + suffix, href);
                box.dataset.state = pending(rdoc.status) ? 'pending' : rdoc.status === 1 ? 'pass' : 'fail';
            });
            if (!finalRecord) {
                if (!lastRecord) {
                    update('已提交，暂未开放评测结果', href);
                } else {
                    update('评测尚未结束，可在提交详情中查看进度。', href);
                }
                return;
            }
            const diags = finalRecord.status === 7 ? parseCompileErrorLines(finalRecord.compilerTexts) : [];
            options.onDiagnostics?.(diags);
            details(box, finalRecord, pretest, expectedOutput);
            if (pretest) {
                if (!isNormalPretestVerdict(finalRecord.status)) {
                    box.dataset.state = 'fail';
                } else if (expectedOutput !== null) {
                    const actual = (finalRecord.testCases || []).map((t) => (typeof t.message === 'string' ? t.message : '')).join('\n');
                    const cmp = compareOutputs(expectedOutput, actual);
                    box.dataset.state = cmp.status === 'exact' ? 'pass' : 'fail';
                }
            }
            form.dispatchEvent(new CustomEvent('sj-judged', { bubbles: true }));
        } catch (err) {
            update(explain(err, '连接中断，已保留本次提交。'), href);
            const retry = element('button', '重新获取结果', 'sj-btn');
            retry.type = 'button';
            retry.onclick = () => { if (!isBusy()) void watch(href, rid, pretest, expectedOutput); };
            box.append(retry);
        } finally { active(false); }
    };
    form.onsubmit = async (e) => {
        e.preventDefault();
        if (isBusy()) return;
        const pretest = e.submitter === run;
        if (!code.value.trim() || (pretest && !input.value)) {
            const noCode = !code.value.trim();
            status.textContent = noCode ? '请填写代码' : '请填写测试输入';
            (noCode ? code : input).focus();
            return;
        }
        const expectedOutput = pretest ? (options.getExpectedOutput?.() ?? null) : null;
        const body = new URLSearchParams({ lang: form.querySelector<HTMLSelectElement>('select[name=lang]')!.value, code: code.value });
        if (pretest) {
            body.set('pretest', 'true');
            body.set('input', input.value);
        }
        active(true);
        options.onDiagnostics?.([]);
        box.dataset.state = 'pending';
        update(pretest ? '正在试运行…' : '正在提交…');
        requestAnimationFrame(() => box.scrollIntoView({ block: 'nearest' }));
        try {
            const data = await request(form.action, { method: 'POST', body });
            const next = new URL(data.url || '', location.origin);
            if (!data.url || next.origin !== location.origin) throw new Error('请在我的提交中核对本次提交。');
            if (data.rid) await watch(next.href, String(data.rid), pretest, expectedOutput);
            else {
                update('已提交，评测结果将在开放后显示。');
                box.append(link('返回任务', next.href));
            }
        } catch (err) {
            update(explain(err, '暂时无法确认结果，请先查看我的提交，避免重复提交。'));
        } finally { active(false); }
    };
}

async function copyText(text: string, btn: HTMLButtonElement) {
    const prev = btn.textContent || '复制代码';
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            const tmp = document.createElement('textarea');
            tmp.value = text;
            tmp.style.position = 'fixed';
            tmp.style.opacity = '0';
            document.body.append(tmp);
            tmp.select();
            document.execCommand('copy');
            tmp.remove();
        }
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = prev; }, 1600);
    } catch {
        btn.textContent = '复制失败';
        setTimeout(() => { btn.textContent = prev; }, 1600);
    }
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
        const records: JudgeResult[] = data.rdocs.filter((r: JudgeResult) => !peers || r.uid !== viewer);
        panel.replaceChildren();
        if (!records.length) panel.append(element('p', '暂无提交', 'sj-empty'));
        for (const r of records.slice(0, 15)) {
            const href = directory.pathname.replace(/\/$/, '') + '/' + r._id;
            const row = element('div', '', 'sj-line sj-history-line');
            const info = element('div', '', 'sj-grow');
            const headLine = element('div', '', 'sj-history-head');
            headLine.append(link(verdict(r.status), href, r.status === 1 ? 'sj-ok' : pending(r.status) ? '' : 'sj-warm'));
            if (typeof r.score === 'number') {
                headLine.append(element('span', `${r.score} 分`, 'sj-history-score'));
            }
            const timeText = formatTimeMs(r.time);
            const memText = formatMemoryKb(r.memory);
            if (timeText !== '-') headLine.append(element('span', timeText, 'sj-history-metric'));
            if (memText !== '-') headLine.append(element('span', memText, 'sj-history-metric'));
            info.append(headLine);

            const author = data.udict?.[r.uid]?.uname || String(r.uid);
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
                    const source = result.rdoc?.code;
                    if (source) {
                        const tools = element('div', '', 'sj-line sj-code-preview-bar');
                        const copyBtn = element('button', '复制代码', 'sj-btn');
                        copyBtn.type = 'button';
                        copyBtn.onclick = () => void copyText(source, copyBtn);
                        tools.append(copyBtn, link('提交详情　›', href));
                        const pre = document.createElement('pre');
                        const codeTag = document.createElement('code');
                        codeTag.innerHTML = highlightCode(source, r.lang);
                        pre.append(codeTag);
                        body.replaceChildren(tools, pre);
                    } else {
                        body.replaceChildren(element('p', '该提交未开放代码。'), link('提交详情　›', href));
                    }
                } catch (err) {
                    body.textContent = explain(err, '暂时无法获取代码，请重试。');
                } finally { button.disabled = false; }
            };
            row.append(info, button);
            panel.append(row, body);
        }
        panel.append(link('查看全部提交　›', url));
    } catch (err) {
        panel.replaceChildren(element('p', explain(err, '暂时无法获取提交记录，请重试。')), link('查看提交', url));
    }
}
