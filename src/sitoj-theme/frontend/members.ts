export function memberTools() {
    const panel = document.querySelector<HTMLElement>('.sj-members');
    if (!panel) return;
    const all = panel.querySelector<HTMLInputElement>('[data-member-all]')!;
    const query = panel.querySelector<HTMLInputElement>('[data-member-query]')!;
    const group = panel.querySelector<HTMLSelectElement>('[data-member-group]');
    const rows = Array.from(panel.querySelectorAll<HTMLElement>('tr[data-member]')).map(row => ({
        row, checkbox: row.querySelector<HTMLInputElement>('input')!,
        text: row.querySelector('td:nth-child(2)')!.textContent.toLowerCase() + ' ' + row.querySelector('td:nth-child(3)')!.textContent,
        groups: Array.from(row.querySelectorAll('[data-group]'), g => g.textContent),
    }));
    const summary = () => {
        const visible = rows.filter(r => !r.row.hidden);
        const selectable = visible.filter(r => !r.checkbox.disabled);
        const count = selectable.filter(r => r.checkbox.checked).length;
        all.checked = !!count && count === selectable.length;
        all.indeterminate = !!count && !all.checked;
        all.disabled = !selectable.length;
        panel.querySelector('[data-member-count]')!.textContent = `共 ${visible.length} 人`
            + (count ? `　已选 ${count} 人` : '');
        panel.querySelector<HTMLElement>('[data-no-members]')!.hidden = !!visible.length;
        panel.querySelectorAll<HTMLButtonElement>('.sj-actions button').forEach(btn => { btn.disabled = !count; });
    };
    const filter = () => {
        const term = query.value.trim().toLowerCase();
        for (const r of rows) {
            r.row.hidden = !r.text.includes(term) || (!!group?.value && !r.groups.includes(group.value));
            if (r.row.hidden) r.checkbox.checked = false;
        }
        summary();
    };
    query.addEventListener('input', filter);
    group?.addEventListener('change', filter);
    all.onchange = () => {
        for (const r of rows) r.checkbox.checked = !r.row.hidden && !r.checkbox.disabled && all.checked;
    };
    panel.addEventListener('change', summary);
    filter();
}
