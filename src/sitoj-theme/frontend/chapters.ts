import { chapterError, type Chapter } from '../lib/chapters';
import { element, explain, request } from './dom';
import { picker, type Problem } from './publish';

export function chapters() {
    const form = document.querySelector<HTMLFormElement>('[data-plan-edit]');
    if (!form) return;
    const dag = form.querySelector<HTMLTextAreaElement>('[name=dag]')!;
    const list = form.querySelector<HTMLElement>('[data-list]')!;
    const message = form.querySelector<HTMLElement>('[role=alert]')!;
    const save = form.querySelector<HTMLButtonElement>('[data-save-plan]')!;
    const source = form.querySelector<HTMLButtonElement>('[data-source]')!;
    const add = form.querySelector<HTMLButtonElement>('[data-add-chapter]')!;
    const dialog = document.querySelector<HTMLDialogElement>('.sj-plan-picker')!;
    const original = dialog.querySelector('.sj-picker')!.cloneNode(true);
    const data: Problem[] = JSON.parse(form.dataset.catalog || '[]');
    const catalog = new Map(data.map(p => [p.docId, p]));
    let items: Chapter[] = JSON.parse(dag.value);
    const newChapter = () => ({
        _id: Math.max(0, ...items.map(c => c._id)) + 1, title: '', pids: [], requireNids: [],
    });
    if (!items.length) items = [newChapter()];

    const warn = (text: string) => {
        message.textContent = text;
        message.hidden = !text;
        if (text) message.scrollIntoView({ block: 'nearest' });
    };
    const sync = () => {
        dag.value = JSON.stringify(items, null, 2);
        warn('');
    };
    const action = (label: string, fn: () => void, disabled = false) => {
        const btn = element('button', label, 'sj-btn');
        btn.type = 'button';
        btn.disabled = disabled;
        btn.onclick = fn;
        return btn;
    };
    const find = (id: number | string) => typeof id === 'number' ? catalog.get(id)
        : [...catalog.values()].find(p => p.pid === id);

    function choose(chapter: Chapter, index: number) {
        const choices = chapter.pids.map(id => find(id) || {
            docId: Number(id), pid: String(id), title: String(id), unavailable: true,
        });
        const container = original.cloneNode(true) as HTMLElement;
        // Each invocation owns its search results, even if a previous request is still resolving.
        dialog.querySelector('.sj-picker')!.replaceWith(container);
        dialog.querySelector('[data-picker-title]')!.textContent = chapter.title.split('\n')[0] || `第 ${index + 1} 章`;
        const note = dialog.querySelector<HTMLElement>('[role=status]')!;
        const confirm = dialog.querySelector<HTMLButtonElement>('[data-choose]')!;
        picker(container, { problems: form!.dataset.problems!, selected: choices }, () => {
            container.querySelector('[data-count]')!.textContent = choices.length + ' 道';
            if (!container.isConnected) return;
            confirm.disabled = !choices.length;
            note.textContent = choices.some(p => p.unavailable) ? '请核对未匹配的题号或重新选题。' : '';
        });
        confirm.onclick = () => {
            chapter.pids = choices.map(p => {
                if (p.unavailable && p.pid) return p.pid;
                catalog.set(p.docId, p);
                return p.docId;
            });
            dialog.close();
            sync();
            render();
        };
        dialog.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => dialog.close();
        dialog.showModal();
        container.querySelector<HTMLInputElement>('[data-search]')?.focus();
    }

    function render() {
        list.replaceChildren();
        items.forEach((chapter, index) => {
            const row = element('div', '', 'sj-chapter');
            const heading = element('div', '', 'sj-line');
            const controls = element('div', '', 'sj-line');
            const move = (delta: number) => {
                const adjacent = items[index + delta];
                if (delta < 0 ? chapter.requireNids.includes(adjacent._id) : adjacent.requireNids.includes(chapter._id)) {
                    warn('前置章节必须排在本章之前，请先调整前置章节。');
                    return;
                }
                items.splice(index, 1);
                items.splice(index + delta, 0, chapter);
                sync();
                render();
            };
            controls.append(action('上移', () => move(-1), index === 0),
                action('下移', () => move(1), index === items.length - 1),
                action('移除', () => {
                    if (items.some(c => c.requireNids.includes(chapter._id))) {
                        warn('其他章节依赖本章，请先调整前置章节。');
                        return;
                    }
                    if (!confirm(`移除「${chapter.title || '第 ' + (index + 1) + ' 章'}」？题库中的题目会保留。`)) return;
                    items.splice(index, 1);
                    sync();
                    render();
                }, items.length === 1));
            heading.append(element('b', `第 ${index + 1} 章`), controls);
            const name = element('label', '章节名称');
            const input = element('textarea', '');
            input.rows = Math.max(1, chapter.title.split('\n').length);
            input.required = true;
            input.value = chapter.title;
            input.placeholder = '输入章节名称，换行可添加说明';
            input.oninput = () => { chapter.title = input.value; sync(); };
            input.onchange = () => {
                list.querySelectorAll<HTMLElement>('[data-dependency]').forEach(el => {
                    if (Number(el.dataset.dependency) === chapter._id) el.textContent = input.value.split('\n')[0];
                });
            };
            name.append(input);
            row.append(heading, name);
            if (index) {
                const field = element('fieldset', '', 'sj-prereqs');
                field.append(element('legend', '前置章节（可选）'));
                for (const dep of items.slice(0, index)) {
                    const label = element('label', '');
                    const cb = element('input', '');
                    cb.type = 'checkbox';
                    cb.checked = chapter.requireNids.includes(dep._id);
                    const title = element('span', dep.title.split('\n')[0] || '未命名章节');
                    title.dataset.dependency = String(dep._id);
                    cb.onchange = () => {
                        chapter.requireNids = chapter.requireNids.filter(n => n !== dep._id);
                        if (cb.checked) chapter.requireNids.push(dep._id);
                        sync();
                    };
                    label.append(cb, title);
                    field.append(label);
                }
                row.append(field);
            }
            const tasks = element('div', '', 'sj-chapter-tasks');
            for (const id of chapter.pids) {
                const p = find(id);
                tasks.append(element('span', p ? (p.pid || '#' + p.docId) + '　' + p.title : String(id),
                    p?.unavailable ? 'sj-warm' : ''));
            }
            const select = action(chapter.pids.length ? '调整选题' : '选择题目', () => choose(chapter, index));
            select.classList.add('primary');
            tasks.append(select);
            row.append(tasks);
            list.append(row);
        });
    }

    add.onclick = () => {
        items.push(newChapter());
        sync();
        render();
        list.lastElementChild?.querySelector('textarea')?.focus();
    };
    const manual = form.querySelector<HTMLElement>('[data-dag]')!;
    function readSource() {
        try {
            const parsed = JSON.parse(dag.value);
            const error = chapterError(parsed);
            if (error) { warn(error); return false; }
            items = parsed;
            return true;
        } catch {
            warn('章节 JSON 格式有误，请检查后重试。');
            return false;
        }
    }
    source.onclick = () => {
        if (!manual.hidden && !readSource()) return;
        manual.hidden = !manual.hidden;
        list.hidden = add.hidden = !manual.hidden;
        source.setAttribute('aria-expanded', String(!manual.hidden));
        source.textContent = manual.hidden ? '编辑 JSON' : '返回章节编辑';
        warn('');
        if (manual.hidden) render();
        else dag.focus();
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled || (!manual.hidden && !readSource())) return;
        const error = chapterError(items);
        if (error) return warn(error);
        save.disabled = true;
        warn('');
        const hint = '暂时无法保存题单，请核对章节和题目编号后重试。';
        try {
            const res = await request(form.action, { method: 'POST', body: new FormData(form) }, hint);
            if (!res.url || new URL(res.url, location.href).origin !== location.origin) throw new Error(hint);
            location.assign(res.url);
        } catch (err) {
            warn(explain(err, hint));
            save.disabled = false;
        }
    };
    sync();
    render();
}
