import { pending, verdict, verdicts } from '../lib/verdict';
import { normalizeWsBase } from '../lib/workspace-core';
import { element, link } from './dom';
import { watchRecordLive } from './judge';
import type { Site } from './portal';

const raw: Record<number, string> = {
    0: 'Waiting', 1: 'Accepted', 2: 'Wrong Answer', 3: 'Time Exceeded', 4: 'Memory Exceeded',
    5: 'Output Exceeded', 6: 'Runtime Error', 7: 'Compile Error', 8: 'System Error',
    9: 'Cancelled', 10: 'Unknown Error', 11: 'Hacked', 20: 'Running', 21: 'Compiling',
    22: 'Fetched', 30: 'Ignored', 31: 'Format Error', 32: 'Hack Successful', 33: 'Hack Unsuccessful',
};
const translated = new Map(Object.entries(raw).map(([status, text]) => [text, verdicts[Number(status)]]));

function localize(node: Element) {
    const translate = (el: Element) => {
        for (const text of Array.from(el.childNodes)) {
            if (text.nodeType !== Node.TEXT_NODE) continue;
            const label = translated.get(text.textContent?.trim() || '');
            if (label) text.textContent = ' ' + label;
        }
    };
    if (node.matches('.record-status--text')) translate(node);
    node.querySelectorAll('.record-status--text').forEach(translate);
}

async function copyString(text: string, btn: HTMLButtonElement) {
    const prev = btn.textContent || '复制';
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

function enhanceRecordDetailPage(site: Site, detailRoot: HTMLElement) {
    const rawCodeEl = detailRoot.querySelector<HTMLTextAreaElement>('[data-raw-code]');
    const copyCodeBtn = detailRoot.querySelector<HTMLButtonElement>('[data-copy-code]');
    if (copyCodeBtn && rawCodeEl) {
        copyCodeBtn.onclick = () => void copyString(rawCodeEl.value, copyCodeBtn);
    }

    detailRoot.querySelectorAll<HTMLButtonElement>('[data-copy-target]').forEach((btn) => {
        btn.onclick = () => {
            const target = document.getElementById(btn.dataset.copyTarget || '');
            if (target?.textContent) void copyString(target.textContent, btn);
        };
    });

    if (location.hash === '#source') {
        const sourceCard = detailRoot.querySelector('#source');
        if (sourceCard) requestAnimationFrame(() => sourceCard.scrollIntoView({ block: 'start' }));
    }

    const meta = site.recordDetail;
    if (meta?.isPending && meta.rid && meta.detailUrl) {
        const verdictEl = detailRoot.querySelector<HTMLElement>('[data-record-verdict]');
        const progressEl = detailRoot.querySelector<HTMLElement>('[data-record-progress]');
        const wsBase = normalizeWsBase(meta.wsUrl);
        void watchRecordLive(meta.detailUrl, meta.rid, wsBase, (rdoc) => {
            if (verdictEl) verdictEl.textContent = verdict(rdoc.status);
            if (progressEl && typeof rdoc.progress === 'number') {
                progressEl.textContent = `${Math.round(rdoc.progress)}%`;
            }
            if (!pending(rdoc.status)) {
                location.reload();
            }
        });
    }
}

export function records(site: Site) {
    const main = document.querySelector('main');
    if (!main) return;
    localize(main);

    const detailRoot = main.querySelector<HTMLElement>('[data-sitoj-record]');
    if (detailRoot) {
        enhanceRecordDetailPage(site, detailRoot);
        return;
    }

    const ids = new Set(site.log?.allowed || []);
    const annotate = (row: HTMLTableRowElement) => {
        const status = row.querySelector<HTMLAnchorElement>('a.record-status--text');
        if (!status || row.querySelector('.sj-open-record') || !ids.has(row.dataset.rid || '')) return;
        const cell = status.closest('td');
        if (cell) cell.append(link('查看代码', status.href + '#source', 'sj-open-record'));
    };
    const table = main.querySelector('.sj-records .sj-scroll');
    table?.querySelectorAll<HTMLTableRowElement>('tr[data-rid]').forEach(annotate);
    if (site.scope || site.sourceName) {
        const code = main.querySelector<HTMLElement>('pre.line-numbers > code')?.closest<HTMLElement>('.section');
        const container = main.querySelector('.row');
        if (code) {
            code.id = 'source';
            if (location.hash === '#source') requestAnimationFrame(() => code.scrollIntoView({ block: 'start' }));
        }
        const label = document.createElement('div');
        label.className = 'sj sj-visibility sj-record-scope';
        if (site.sourceName) label.append(element('b', site.sourceName));
        label.append(element('span', site.scope ? '代码可见范围　' + site.scope : '登录后查看代码可见范围'));
        if (code) label.append(link('查看代码　↓', '#source'));
        else if (site.scope && !main.querySelector('a[href*="download=true"]')) label.append('代码未开放');
        container?.before(label);
    }
    const live = table || main.querySelector('#status')?.parentElement;
    if (live) new MutationObserver(changes => {
        for (const change of changes) {
            const parent = change.target instanceof Element ? change.target : change.target.parentElement;
            const row = parent?.closest<HTMLTableRowElement>('tr[data-rid]');
            if (row) {
                localize(row);
                if (table) annotate(row);
                continue;
            }
            if (parent?.matches('.record-status--text')) localize(parent);
            for (const node of Array.from(change.addedNodes)) if (node instanceof Element) {
                localize(node);
                if (table && node instanceof HTMLTableRowElement) annotate(node);
                else if (table) node.querySelectorAll<HTMLTableRowElement>('tr[data-rid]').forEach(annotate);
            }
        }
    }).observe(live, { childList: true, characterData: true, subtree: true });
}
