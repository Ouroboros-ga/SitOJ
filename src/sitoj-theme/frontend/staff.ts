import { element, explain, request } from './dom';

interface PrintTask {
    _id: string;
    title: string;
    owner: number;
    content?: string;
    status: 'pending' | 'printing' | 'printed' | 'failed';
}

export function staffTools() {
    const area = document.querySelector<HTMLElement>('.sj-staff');
    if (!area || area.dataset.ready) return;
    area.dataset.ready = '1';
    const get = <T extends HTMLElement = HTMLElement>(s: string) => area.querySelector<T>(s)!;
    const message = get('.sj-feedback');
    const call = async (operation: string, args: Record<string, string> = {}) => request(location.href, {
        method: 'POST', body: new URLSearchParams({ ...args, operation }),
    }, '暂时无法完成操作，请刷新任务列表。');
    let busy = false;
    async function execute(fn: () => Promise<void>) {
        if (busy) return;
        busy = true;
        message.hidden = true;
        area.setAttribute('aria-busy', 'true');
        try { await fn(); } catch (err) {
            message.textContent = explain(err, '操作未完成，请刷新后核对任务状态。');
            message.hidden = false;
            message.scrollIntoView({ block: 'nearest' });
        } finally { busy = false; area.removeAttribute('aria-busy'); }
    }
    area.querySelectorAll<HTMLButtonElement>('[data-deliver]').forEach(btn => {
        btn.onclick = () => execute(async () => {
            await call('done', { balloon: btn.dataset.deliver! });
            location.reload();
        });
    });
    if (!get('[data-queue]')) return;
    const paper = get('[data-paper]');
    const allocate = get<HTMLButtonElement>('[data-allocate]');
    const labels = { pending: '待打印', printing: '打印中', printed: '已打印', failed: '打印失败' };
    const refresh = async () => {
        const { tasks, udict } = await call('get_print_task');
        const body = get('[data-print-list]');
        body.replaceChildren();
        const empty = get('[data-queue-empty]');
        empty.hidden = !!tasks.length;
        empty.textContent = '暂无打印任务';
        if (paper.dataset.task && !tasks.some(t => t._id === paper.dataset.task && t.status === 'printing')) {
            paper.hidden = true;
            paper.querySelector('pre')!.textContent = '';
            delete paper.dataset.task;
        }
        if (allocate) allocate.disabled = !!paper.dataset.task || !tasks.some(t => t.status === 'pending');
        tasks.forEach((task: PrintTask) => {
            const user = udict[task.owner];
            const row = element('tr', '');
            const status = element('td', labels[task.status] || '待处理', task.status === 'printed' ? 'sj-ok' : 'sj-warm');
            row.append(element('td', user?.displayName || user?.uname || String(task.owner)), element('td', task.title || '未命名文件'), status);
            if (allocate) {
                const actions = element('td', '');
                const update = (printed: boolean, text: string) => {
                    const button = element('button', text, 'sj-btn' + (printed ? ' primary' : ''));
                    button.type = 'button';
                    button.onclick = () => execute(async () => {
                        if (!printed && !confirm('将这份文件移回待打印列表？')) return;
                        await call('update_print_task', { taskId: task._id, status: printed ? 'printed' : 'pending' });
                        await refresh();
                    });
                    actions.append(button);
                };
                if (task.status === 'printing') update(true, '标记打印');
                if (task.status !== 'pending') update(false, task.status === 'printed' ? '重新排队' : '退回队列');
                row.append(actions);
            }
            body.append(row);
        });
    };
    get('[data-refresh]').onclick = () => execute(refresh);
    if (allocate) allocate.onclick = () => execute(async () => {
        const { task, udoc } = await call('allocate_print_task');
        if (task) {
            paper.hidden = false;
            paper.dataset.task = task._id;
            get('[data-paper] h2').textContent = (udoc?.displayName || udoc?.uname || task.owner) + ' · ' + (task.title || '未命名文件');
            get('[data-paper] pre').textContent = task.content;
        }
        await refresh();
    });
    get('[data-open-print]').onclick = () => {
        if (!paper.dataset.task) return;
        document.documentElement.classList.add('sj-printing');
        try { window.print(); } finally { document.documentElement.classList.remove('sj-printing'); }
    };
    const form = get<HTMLFormElement>('[data-print-request]');
    if (form) {
        const input = get<HTMLInputElement>('[name=file]');
        const text = get<HTMLTextAreaElement>('[name=content]');
        input.onchange = () => { text.disabled = !!input.files?.length; };
        form.onsubmit = e => {
            e.preventDefault();
            void execute(async () => {
                const file = input.files?.[0];
                if (!file && !text.value.trim()) throw new Error('请填写打印内容或选择文件。');
                if ((file || new Blob([text.value])).size > 1024 * 1024) throw new Error('打印内容不能超过 1 MB。');
                const body = new FormData(form);
                if (!file) body.delete('file');
                body.set('operation', 'print');
                await request(location.href, { method: 'POST', body }, '申请未完成，请检查打印内容和比赛时间。');
                form.reset();
                text.disabled = false;
                await refresh();
            });
        };
    }
    void execute(refresh);
}
