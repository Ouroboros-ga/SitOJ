import { codeScope, type Source } from '../lib/practice';
import { initWorkspace, type Editor } from './workspace';
import type { Publisher } from './publish';
import type { Authoring } from './author';

export interface Site {
    uid: number;
    team: string;
    page: string;
    home: string;
    teams: string;
    teaching: string;
    messages: string;
    mine: string;
    dark: string;
    light: string;
    editor?: Editor;
    publisher?: Publisher;
    authoring?: Authoring;
    log?: { allowed: string[] };
    author?: { preview: string; files: string; assign: string };
    scope?: string;
    sourceName?: string;
    teamSwitch?: Record<string, string>;
    recordDetail?: { rid: string; isPending: boolean; wsUrl?: string; detailUrl: string };
}
const symbols: Record<string, string> = {
    streak: 'M12 2Q13 7 7 11Q5 8 6 6C-1 14 5 22 12 22S24 14 18 7L17 11Q17 5 12 2ZM12 22Q6 19 12 13Q18 19 12 22Z',
    bell: 'M12 3a6 6 0 0 0-6 6q0 6-3 8h18q-3-2-3-8a6 6 0 0 0-6-6M10 20q2 3 4 0',
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    book: 'M12 6q-5-4-10-1v14q5-3 10 1 5-4 10-1V5q-5-3-10 1v14',
    users: 'M14 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4a4 4 0 0 1 0 7M17 14q5 1 5 7',
    chart: 'M3 3v18h18M8 16v-5m5 5V6m5 10v-3',
    settings: 'M3 6h5m4 0h9M3 18h9m4 0h5M3 12h12m4 0h2M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M19 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    eye: 'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    code: 'M7 8l-5 4 5 4M17 8l5 4-5 4M14 3l-4 18',
    calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4M8 14h1m3 0h1m3 0h1M8 17h1m3 0h1',
    tasks: 'm3 6 2 2 3-4m-5 9 2 2 3-4m-5 8 2 2 3-4M12 6h9m-9 7h9m-9 6h9',
    比赛: 'M6 3h12v6a6 6 0 0 1-12 0ZM6 5H2q0 7 5 7m11-7h4q0 7-5 7M12 15v6m-5 0h10',
    作业: 'M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12v-6M2 8h4m-4 4h4m-4 4h4M10 15l1-4 8-8 3 3-8 8Z',
    题单: 'm2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
};

function icon(key: string) {
    return `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[key] || ''}"/></svg>`;
}


interface Day { date: string; tried: number; passed: number }
function calendar(root: HTMLElement) {
    const grid = root.querySelector<HTMLElement>('.sj-grid')!;
    const scroll = grid.parentElement!;
    const days: Day[] = JSON.parse(root.dataset.days!);
    if (!days.length) return;
    const offset = (new Date(days[0].date).getUTCDay() + 6) % 7;
    const selected = Math.max(0, days.findIndex(d => d.date === root.dataset.focus));
    const tip = document.createElement('div');
    tip.className = 'sj-tip';
    tip.role = 'tooltip';
    tip.hidden = true;
    document.body.append(tip);
    const close = () => { tip.hidden = true; };
    const show = (cell: HTMLElement) => {
        const rect = cell.getBoundingClientRect();
        tip.textContent = cell.getAttribute('aria-label');
        tip.hidden = false;
        const w = tip.offsetWidth / 2;
        tip.style.left = Math.max(w + 6, Math.min(innerWidth - w - 6, rect.left + rect.width / 2)) + 'px';
        tip.style.top = (rect.top > 56 ? rect.top - tip.offsetHeight - 9 : rect.bottom + 9) + 'px';
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    const label = (value: string, col: number, row: number) => {
        const el = document.createElement('span');
        el.textContent = value;
        el.style.gridArea = row + ' / ' + col;
        grid.append(el);
    };
    const cells = days.map((day, i) => {
        const col = Math.floor((offset + i) / 7) + 1;
        if (day.date.endsWith('-01')) label(Number(day.date.slice(5, 7)) + '月', col, 1);
        const el = document.createElement('a');
        el.href = root.dataset.profile + '?date=' + day.date;
        el.style.gridArea = (2 + (offset + i) % 7) + ' / ' + col;
        el.tabIndex = i === selected ? 0 : -1;
        el.setAttribute('aria-label', `${day.date}　做题数 ${day.tried} 道　过题数 ${day.passed} 道`);
        if (i === selected) el.setAttribute('aria-current', 'date');
        el.onmouseenter = el.onfocus = () => show(el);
        el.onmouseleave = el.onblur = close;
        el.onkeydown = e => {
            if (e.key === 'Escape') return close();
            const shift = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 } as Record<string, number>)[e.key];
            if (!shift || !cells[i + shift]) return;
            e.preventDefault();
            el.tabIndex = -1;
            const next = cells[i + shift];
            next.tabIndex = 0;
            next.focus();
            requestAnimationFrame(() => show(next));
        };
        grid.append(el);
        return el;
    });
    const buttons = root.querySelectorAll<HTMLButtonElement>('[data-metric]');
    function paint(metric: 'tried' | 'passed') {
        cells.forEach((cell, i) => {
            const count = days[i][metric];
            cell.dataset.level = String(count >= 7 ? 4 : count >= 4 ? 3 : count >= 2 ? 2 : count);
        });
        buttons.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.metric === metric)));
        cells.forEach((cell, i) => { cell.href = root.dataset.profile + '?date=' + days[i].date + '&metric=' + metric; });
    }
    buttons.forEach(btn => { btn.onclick = () => paint(btn.dataset.metric === 'passed' ? 'passed' : 'tried'); });
    paint(new URLSearchParams(location.search).get('metric') === 'passed' ? 'passed' : 'tried');
    const align = () => {
        const date = cells.find(cell => cell.tabIndex === 0) || cells[selected];
        scroll.scrollLeft += date.getBoundingClientRect().left - scroll.getBoundingClientRect().left - scroll.clientWidth * .7;
    };
    requestAnimationFrame(align);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(align).observe(scroll);
}

export function initPortal() {
    if (document.documentElement.dataset.sitReady) return;
    const raw = (window as any).UiContext;
    const ui = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const site: Site = ui?.sit;
    if (!site) return;
    document.documentElement.dataset.sitReady = '1';
    document.querySelectorAll<HTMLElement>('.sj [data-symbol]').forEach(el => { el.innerHTML = icon(el.dataset.symbol!); });
    document.querySelectorAll<HTMLElement>('.sj-calendar').forEach(calendar);
    const filters = document.querySelectorAll<HTMLButtonElement>('.sj [data-filter]');
    filters.forEach(btn => {
        btn.onclick = () => {
            filters.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
            let count = 0;
            document.querySelectorAll<HTMLElement>('.sj [data-kind]').forEach(item => {
                item.hidden = btn.dataset.filter !== '全部' && (btn.dataset.filter === '作业') !== (item.dataset.kind === '作业');
                if (!item.hidden) count++;
            });
            document.querySelector<HTMLElement>('.sj [data-empty]')!.hidden = !!count;
        };
    });
    document.querySelectorAll<HTMLSelectElement>('[data-view=ranking] .sj-controls select').forEach(select => {
        select.onchange = () => select.form!.querySelector<HTMLButtonElement>('[aria-pressed=true]')!.click();
    });
    const sharing = document.querySelector<HTMLFormElement>('form[data-sharing]');
    if (sharing) {
        const enabled = sharing.querySelector<HTMLInputElement>('[name=enabled]')!;
        const preview = document.querySelector<HTMLDialogElement>('[data-student-dialog]')!;
        const state = sharing.querySelector<HTMLElement>('[data-save-state]')!;
        const render = () => {
            const fields = new FormData(sharing);
            const config = { enabled: enabled.checked, homework: fields.get('homework') === 'after',
                contest: fields.get('contest') === 'after' };
            sharing.querySelector<HTMLElement>('[data-enabled-label]')!.textContent = enabled.checked ? '已开启' : '已关闭';
            sharing.querySelectorAll('select').forEach(s => { s.closest('label')!.hidden = !enabled.checked; });
            const viewer = preview.querySelector<HTMLElement>('[data-viewer]')!;
            viewer.replaceChildren();
            document.querySelectorAll<HTMLTableRowElement>('tr[data-source]').forEach(row => {
                const source = row.dataset.source as Source;
                const current = codeScope(source, config);
                const after = codeScope(source, config, true);
                row.cells[1].textContent = current.label;
                row.cells[2].textContent = after.label;
                const desc = document.createElement('div');
                desc.className = 'sj-line sj-item';
                const label = document.createElement('b');
                label.textContent = row.cells[0].textContent;
                const info = document.createElement('span');
                info.textContent = current.open ? '可查看代码' : after.open ? current.label : '同学提交未开放';
                if (current.open) info.className = 'sj-ok';
                desc.append(label, info);
                viewer.append(desc);
            });
        };
        sharing.onchange = () => { render(); state.textContent = '有未保存的更改'; };
        render();
        document.querySelector<HTMLButtonElement>('[data-student-preview]')!.onclick = () => preview.showModal();
        preview.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => preview.close();
        const dialog = document.querySelector<HTMLDialogElement>('[data-sharing-dialog]')!;
        const approve = dialog.querySelector<HTMLButtonElement>('[data-approve]')!;
        let confirmed = false;
        dialog.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => dialog.close();
        approve.onclick = () => {
            dialog.close();
            confirmed = true;
            sharing.requestSubmit(sharing.querySelector<HTMLButtonElement>('[name=confirm]')!);
            confirmed = false;
        };
        sharing.onsubmit = (event) => {
            if (confirmed) return;
            event.preventDefault();
            const closing = !enabled.checked && sharing.dataset.enabled === 'yes';
            const team = sharing.dataset.sharing;
            dialog.querySelector('h2')!.textContent = closing ? '关闭团队代码共享？' : '保存共享设置？';
            dialog.querySelector('p')!.textContent = closing
                ? `${team}的成员将无法查看其他成员的代码，包括历史提交。本人和授权教师仍可查看。`
                : `${team}的共享设置将同时应用于历史提交。公开练习不受影响。`;
            approve.textContent = closing ? '确认关闭' : '确认保存';
            dialog.showModal();
        };
    }
    if (ui.sitSharedText) document.querySelectorAll('a[href*="download=true"]').forEach(a => a.remove());
    initWorkspace(site);
}
