import { explain, request } from './dom';

export function memberTools() {
    const panel = document.querySelector<HTMLElement>('.sj-members');
    if (!panel || panel.dataset.membersBound) return;
    panel.dataset.membersBound = '1';

    const all = panel.querySelector<HTMLInputElement>('[data-member-all]')!;
    const query = panel.querySelector<HTMLInputElement>('[data-member-query]')!;
    const group = panel.querySelector<HTMLSelectElement>('[data-member-group]');
    const feedback = panel.querySelector<HTMLElement>('[data-member-feedback]');
    const inlineUpdateUrl = panel.dataset.inlineUpdateUrl || '';

    const extractRowData = (row: HTMLElement) => ({
        row,
        checkbox: row.querySelector<HTMLInputElement>('td:first-child input[type=checkbox]')!,
        text: (row.querySelector('td:nth-child(2)')?.textContent || '').toLowerCase()
            + ' ' + (row.querySelector('td:nth-child(3)')?.textContent || '').toLowerCase(),
        groups: Array.from(row.querySelectorAll('[data-group]'), g => g.textContent || ''),
    });

    let rows = Array.from(panel.querySelectorAll<HTMLElement>('tr[data-member]')).map(extractRowData);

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

    // 行内快速调整成员显示名与分组（使用原生 <dialog> 弹窗，不触碰角色与封禁状态）
    const dialog = panel.querySelector<HTMLDialogElement>('[data-member-edit-dialog]');
    const editForm = dialog?.querySelector<HTMLFormElement>('[data-member-edit-form]');
    const dialogError = dialog?.querySelector<HTMLElement>('[data-dialog-error]');
    const dialogSave = dialog?.querySelector<HTMLButtonElement>('[data-dialog-save]');
    let editingRow: HTMLElement | null = null;

    if (dialog && editForm && inlineUpdateUrl) {
        const closeDialog = () => {
            dialog.close();
            editingRow = null;
        };
        dialog.querySelector('[data-dialog-close]')?.addEventListener('click', closeDialog);
        dialog.querySelector('[data-dialog-cancel]')?.addEventListener('click', closeDialog);

        panel.addEventListener('click', (ev) => {
            const btn = (ev.target as Element)?.closest<HTMLButtonElement>('[data-member-edit]');
            if (!btn) return;
            const tr = btn.closest<HTMLElement>('tr[data-member]');
            if (!tr) return;
            editingRow = tr;
            const uid = tr.dataset.uid || '';
            const uname = tr.dataset.uname || '';
            const displayName = tr.dataset.displayName || '';
            let memberGroups: string[] = [];
            try {
                memberGroups = JSON.parse(tr.dataset.memberGroups || '[]');
            } catch {
                memberGroups = [];
            }

            const titleEl = dialog.querySelector('[data-dialog-member-title]');
            if (titleEl) titleEl.textContent = `调整成员资料 · ${displayName || uname}`;
            (editForm.elements.namedItem('uid') as HTMLInputElement).value = uid;
            (editForm.elements.namedItem('displayName') as HTMLInputElement).value = displayName;
            editForm.querySelectorAll<HTMLInputElement>('input[name="groups"]').forEach((cb) => {
                cb.checked = memberGroups.includes(cb.value);
            });
            if (dialogError) {
                dialogError.hidden = true;
                dialogError.textContent = '';
            }
            dialog.showModal();
            (editForm.elements.namedItem('displayName') as HTMLInputElement).focus();
        });

        editForm.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            if (!editingRow || !dialogSave || dialogSave.disabled) return;
            const uid = (editForm.elements.namedItem('uid') as HTMLInputElement).value;
            const displayName = (editForm.elements.namedItem('displayName') as HTMLInputElement).value.trim();
            const chosenGroups = Array.from(
                editForm.querySelectorAll<HTMLInputElement>('input[name="groups"]:checked'),
                (cb) => cb.value,
            );
            const params = new URLSearchParams();
            params.set('uid', uid);
            params.set('displayName', displayName);
            for (const g of chosenGroups) params.append('groups', g);

            dialogSave.disabled = true;
            if (dialogError) dialogError.hidden = true;
            try {
                const res = await request(inlineUpdateUrl, { method: 'POST', body: params }, '暂时无法保存成员资料，请重试。');
                const updatedName = typeof res.displayName === 'string' ? res.displayName : displayName;
                const updatedGroups: string[] = Array.isArray(res.groups) ? res.groups : chosenGroups;
                const uname = editingRow.dataset.uname || '';

                editingRow.dataset.displayName = updatedName;
                editingRow.dataset.memberGroups = JSON.stringify(updatedGroups);
                const displayEl = editingRow.querySelector<HTMLElement>('[data-member-display]');
                if (displayEl) displayEl.textContent = updatedName || uname;
                const groupCell = editingRow.querySelector<HTMLElement>('[data-member-group-cell]');
                if (groupCell) {
                    groupCell.replaceChildren();
                    if (updatedGroups.length) {
                        for (const g of updatedGroups) {
                            const span = document.createElement('span');
                            span.dataset.group = '';
                            span.textContent = g;
                            groupCell.append(span);
                        }
                    } else {
                        groupCell.textContent = '—';
                    }
                }
                rows = Array.from(panel.querySelectorAll<HTMLElement>('tr[data-member]')).map(extractRowData);
                filter();
                if (feedback) {
                    feedback.hidden = true;
                    feedback.textContent = '';
                }
                closeDialog();
            } catch (err) {
                if (dialogError) {
                    dialogError.textContent = explain(err, '保存失败，请核对后重试。');
                    dialogError.hidden = false;
                }
            } finally {
                dialogSave.disabled = false;
            }
        });
    }

    filter();
}
