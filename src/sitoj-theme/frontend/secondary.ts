export function initScoreboard() {
    const root = document.querySelector<HTMLElement>('[data-board]');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    root.querySelector<HTMLButtonElement>('[data-board-print]')!.onclick = () => window.print();
    const query = root.querySelector<HTMLInputElement>('[data-find]');
    const group = root.querySelector<HTMLSelectElement>('[data-group]');
    if (!query || !group) return;
    const rows = Array.from(root.querySelectorAll<HTMLTableRowElement>('tr[data-search]'));
    const filter = () => {
        const text = query.value.trim().toLocaleLowerCase();
        let count = 0;
        for (const row of rows) {
            const match = !group.value || (group.value === 'star' ? !!row.querySelector('.star.activated')
                : group.value === 'rank' ? row.dataset.ranked === '1' : row.dataset.groups!.split(' ').includes(group.value));
            row.hidden = !match || !row.dataset.search!.toLocaleLowerCase().includes(text);
            if (!row.hidden) count++;
        }
        root.querySelector('[data-count]')!.textContent = '共 ' + count + ' 条';
        root.querySelector<HTMLElement>('[data-no-matches]')!.hidden = count > 0;
    };
    query.oninput = filter;
    group.onchange = filter;
    // Native Hydro owns the per-user star collection in IndexedDB.
    const observer = new MutationObserver(() => { if (group.value === 'star') filter(); });
    for (const star of root.querySelectorAll('.star')) observer.observe(star, { attributes: true, attributeFilter: ['class'] });
    filter();
}
