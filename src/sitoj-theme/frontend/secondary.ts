export type BoardFilter = { text: string; group: string };
const filters = new Map<string, BoardFilter>();
const stars = new Set<string>();

export function initScoreboard() {
    const host = document.querySelector<HTMLElement>('.sj-board-host');
    if (!host) return;
    if (!host.dataset.watching) {
        host.dataset.watching = '1';
        new MutationObserver(initScoreboard).observe(host, { childList: true });
    }
    const root = document.querySelector<HTMLElement>('[data-board]');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    root.querySelector<HTMLButtonElement>('[data-board-print]')!.onclick = () => window.print();
    const query = root.querySelector<HTMLInputElement>('[data-find]');
    const group = root.querySelector<HTMLSelectElement>('[data-group]');
    if (!query || !group) return;
    const key = root.dataset.board!;
    const previous = filters.get(key);
    if (previous) {
        query.value = previous.text;
        const option = Array.from(group.options).find(item => item.text === previous.group);
        if (option) group.value = option.value;
    }
    const rows = Array.from(root.querySelectorAll<HTMLTableRowElement>('tr[data-search]'));
    const filter = () => {
        filters.set(key, { text: query.value, group: group.selectedOptions[0]?.text });
        const text = query.value.trim().toLocaleLowerCase();
        let count = 0;
        for (const row of rows) {
            const match = !group.value || (group.value === 'star' ? !!row.querySelector('[aria-pressed="true"]')
                : group.value === 'rank' ? row.dataset.ranked === '1' : row.dataset.groups!.split(' ').includes(group.value));
            row.hidden = !match || !row.dataset.search!.toLocaleLowerCase().includes(text);
            if (!row.hidden) count++;
        }
        root.querySelector('[data-count]')!.textContent = '共 ' + count + ' 条';
        root.querySelector<HTMLElement>('[data-no-matches]')!.hidden = count > 0;
    };
    query.oninput = filter;
    group.onchange = filter;
    for (const star of root.querySelectorAll<HTMLButtonElement>('[data-board-star]')) {
        const id = 'sj-star/' + key + '/' + star.dataset.rowKey;
        try { if (localStorage.getItem(id) === '1') stars.add(id); } catch { /* session only */ }
        const paint = () => {
            star.setAttribute('aria-pressed', String(stars.has(id)));
            star.textContent = stars.has(id) ? '★' : '☆';
        };
        paint();
        star.onclick = () => {
            if (!stars.delete(id)) stars.add(id);
            try { localStorage.setItem(id, stars.has(id) ? '1' : '0'); } catch { /* session only */ }
            paint();
            filter();
        };
    }
    filter();
}
