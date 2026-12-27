import { codeScope, type Sharing } from '../lib/practice';
import { penaltySchedule, scheduleError, shiftTime } from '../lib/schedule';
import { element, explain, request } from './dom';
import type { Site } from './portal';

export interface Problem {
    docId: number;
    pid?: string;
    title: string;
    difficulty?: number;
    tag?: string[];
    hidden?: boolean;
    unavailable?: boolean;
}

export interface Publisher {
    homework: boolean;
    editing: boolean;
    create: string;
    problems: string;
    policy: Sharing;
    selected: Problem[];
}

function row(problem: Problem, index?: number) {
    const item = element('div', '', 'sj-item sj-line');
    const info = element('div', '', 'sj-grow');
    const id = problem.pid || 'P' + problem.docId;
    const meta = [problem.hidden ? '已隐藏' : '', ...(problem.tag || [])].filter(Boolean);
    info.append(element('b', (index === undefined ? id : index + 1) + '　' + problem.title));
    if (meta.length && index === undefined) info.append(element('small', meta.join(' · ')));
    if (problem.unavailable) info.classList.add('sj-warm');
    item.append(info);
    return item;
}

export function picker(root: HTMLElement, data: Pick<Publisher, 'problems' | 'selected'>, refresh: () => void) {
    const input = root.querySelector<HTMLInputElement>('[data-search]')!;
    const catalog = root.querySelector<HTMLElement>('[data-options]')!;
    const selected = root.querySelector<HTMLElement>('[data-selected]')!;
    const pager = root.querySelector<HTMLElement>('.sj-pager')!;
    const previous = pager.querySelector<HTMLButtonElement>('[data-prev]')!;
    const next = pager.querySelector<HTMLButtonElement>('[data-next]')!;
    const choices = data.selected;
    let items: Problem[] = [];
    let page = 1;
    let revision = 0;
    const action = (label: string, fn: () => void, disabled = false, title = label) => {
        const button = element('button', label, 'sj-btn');
        button.type = 'button';
        button.disabled = disabled;
        button.setAttribute('aria-label', title);
        button.onclick = () => { fn(); draw(); };
        return button;
    };
    const draw = () => {
        catalog.replaceChildren();
        const ids = new Set(choices.map(c => c.docId));
        items.forEach(p => {
            const item = row(p);
            const already = ids.has(p.docId);
            item.append(action(already ? '已添加' : '添加', () => choices.push(p), already));
            catalog.append(item);
        });
        if (!items.length) catalog.append(element('p', '没有符合条件的题目。', 'sj-empty'));
        selected.replaceChildren();
        choices.forEach((p, i) => {
            const item = row(p, i);
            const move = (n: number) => choices.splice(i + n, 0, ...choices.splice(i, 1));
            const controls = element('div', '', 'sj-move');
            controls.append(action('↑', () => move(-1), i === 0, '上移' + p.title),
                action('↓', () => move(1), i === choices.length - 1, '下移' + p.title),
                action('移除', () => choices.splice(i, 1), false, '移除' + p.title));
            item.append(controls);
            selected.append(item);
        });
        if (!choices.length) selected.append(element('p', '还没有选题。', 'sj-empty'));
        refresh();
    };
    const load = async (target = 1) => {
        const id = ++revision;
        const url = new URL(data.problems, location.origin);
        url.searchParams.set('keyword', input.value.trim());
        url.searchParams.set('page', String(target));
        pager.hidden = true;
        catalog.replaceChildren(element('p', '正在加载题目…', 'sj-empty'));
        try {
            const res = await request(url.href, {}, '暂时无法加载题库，请重试。');
            if (id !== revision) return;
            items = res.pdocs || [];
            draw();
            page = target;
            previous.disabled = page <= 1;
            next.disabled = page >= res.ppcount;
            pager.querySelector('span')!.textContent = `${page} / ${res.ppcount}`;
            pager.hidden = !(res.ppcount > 1);
        } catch (err) {
            if (id === revision) catalog.textContent = explain(err, '暂时无法加载题库，请重试。');
        }
    };
    previous.onclick = () => load(page - 1);
    next.onclick = () => load(page + 1);
    root.querySelector<HTMLButtonElement>('[data-find]')!.onclick = () => load();
    input.onkeydown = e => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void load(); }
    };
    input.addEventListener('search', () => { if (!input.value) void load(); });
    draw();
    void load();
}

export function publish(site: Site, data: Publisher) {
    const root = document.querySelector<HTMLElement>('.sj-publish');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    const find = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
    const button = (s: string) => find<HTMLButtonElement>(s);
    const form = find<HTMLFormElement>('#sj-publish');
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const value = (name: string) => field(name)?.value.trim() || '';
    const option = (name: string) => find(`[name=${name}] option:checked`).textContent;
    const forward = button('[data-forward]');
    const back = button('[data-back]');
    const clone = button('[data-clone]');
    const remove = button('[data-remove]');
    const feedback = find('.sj-feedback');
    const { homework, selected } = data;
    const kind = homework ? '作业' : '比赛';
    let step = 1;
    let busy = false;
    const message = (text = '', name?: string) => {
        feedback.hidden = !text;
        feedback.textContent = text;
        if (text) feedback.scrollIntoView({ block: 'nearest' });
        if (name) {
            const el = field(name);
            el.closest('details')?.setAttribute('open', '');
            el.focus();
        }
    };
    const days = () => +value('extensionDays');
    const end = () => homework ? shiftTime(value('due'), days() * 24) : shiftTime(value('start'), +value('duration'));
    const options = () => {
        root.querySelectorAll<HTMLElement>('[data-if]').forEach(el => {
            const condition = el.dataset.if;
            el.hidden = condition === 'late' ? !(days() > 0)
                : condition === 'custom' ? !days() || value('fraction') !== 'custom' : condition !== value('access');
            el.querySelectorAll<HTMLInputElement>('input,textarea,select').forEach(f => { f.disabled = el.hidden; });
        });
        find('[data-extended]').textContent = end() ? (homework ? '补交截止时间 ' : '结束时间 ') + end() : '';
    };
    const check = () => {
        if (!selected.length) return message('请至少选择一道题。');
        if (selected.some(p => p.unavailable)) return message('部分题目无法查看，请移除后重新选题。');
        if (step === 1) return true;
        if (!value('title')) return message('请填写' + kind + '名称。', 'title');
        if (!value('start')) return message('请填写开始时间。', 'start');
        if (value('access') === 'assign' && !value('assign')) return message('请填写分组或用户编号。', 'assign');
        if (value('access') === 'invite' && !value('code')) return message('请填写邀请码。', 'code');
        if (!value('content')) return message('请填写' + kind + '说明。', 'content');
        if (value('maintainer') && !/^\d+(?:\s*[,，]\s*\d+)*$/.test(value('maintainer'))) {
            return message('请使用逗号分隔用户编号。', 'maintainer');
        }
        [field('beginAtDate').value, field('beginAtTime').value] = value('start').split('T');
        if (homework) {
            const problem = scheduleError(value('start'), value('due'), days());
            if (problem || !value('extensionDays')) return message(problem || '请填写补交天数。', problem.includes('时间') ? 'due' : 'extensionDays');
            [field('penaltySinceDate').value, field('penaltySinceTime').value] = value('due').split('T');
            const penalty = value('fraction') === 'custom' ? penaltySchedule(value('rules')) : '0: ' + value('fraction');
            if (days() && !penalty) return message('每行填写不同的逾期小时数与 0 到 1 之间的计分系数。', 'rules');
            field('penaltyRules').value = penalty || '{}';
        } else {
            const duration = +value('duration');
            const personal = +value('contestDuration');
            const lock = +value('lock');
            if (!(duration > 0) || !end()) return message('比赛时长须大于 0。', 'duration');
            if (lock && personal) return message('封榜和个人限时只能设置一项。', 'lock');
            if (lock < 0 || lock >= duration * 60 || !Number.isInteger(lock)) return message('封榜时长须为小于比赛时长的非负整数。', 'lock');
            if (value('contestDuration') && (personal <= 0 || personal > duration)) {
                return message('个人限时须大于 0 且不超过比赛时长。', 'contestDuration');
            }
        }
        return true;
    };
    const preview = () => {
        const info = [site.team, value('access') === 'assign' ? value('assign') : option('access'),
            value('start').replace('T', ' ') + ' 开始'];
        const policy = { ...data.policy };
        if (homework) {
            info.push(value('due').replace('T', ' ') + ' 截止', '各题得分相加',
                days() ? end() + ' 补交截止，' + option('fraction') : '不允许补交');
            if (days() && value('fraction') === 'custom') {
                info.push(value('penaltyRules').split('\n').map(r => {
                    const [hour, k] = r.split(':');
                    return '满 ' + hour + ' 小时按 ' + Number((Number(k) * 100).toFixed(2)) + '% 计分';
                }).join('，'));
            }
        } else {
            info.push(end() + ' 结束', option('rule'));
            if (+value('lock')) info.push('结束前 ' + value('lock') + ' 分钟封榜');
            if (+value('contestDuration')) info.push('个人限时 ' + value('contestDuration') + ' 小时');
            if (field('allowPrint').checked) info.push('允许打印');
            if (field('allowTeam').checked) info.push('允许组队参赛');
            if (field('keepScoreboardHidden').checked) info.push('隐藏排行榜');
            policy.contest &&= field('allowViewCode').checked && !field('keepScoreboardHidden').checked;
        }
        find('[data-title]').textContent = value('title');
        find('[data-summary]').textContent = info.join('　·　');
        find('[data-notes]').textContent = value('content');
        const list = find('[data-sj-preview]');
        list.replaceChildren();
        selected.forEach((p, i) => {
            const line = row(p, i);
            if (p.difficulty) line.append(element('span', '难度 ' + p.difficulty, 'sj-tag'));
            list.append(line);
        });
        const scope = codeScope(homework ? 'homework' : 'contest', policy, false, days() > 0);
        find('[data-scope]').textContent = '代码可见范围 · ' + scope.label;
        const hide = field('autoHide')?.checked;
        const warns = [];
        if (hide) warns.push('发布后将隐藏所选题目，比赛结束后自动公开。');
        else if (selected.some(p => !p.hidden)) warns.push('部分题目已在题库公开，学生可能看到已有题解和练习提交。');
        if (!homework && policy.enabled && policy.contest && +value('lock')) warns.push('封榜期间不开放其他成员的代码。');
        find('[data-warning]').textContent = warns.join(' ');
    };
    const go = (target: number) => {
        if (busy || step === target || (target > step && !check())) return;
        if (step === 1 && target === 3) target = 2;
        step = target;
        if (step === 3) preview();
        message();
        root.querySelectorAll<HTMLElement>('[data-step]').forEach(el => { el.hidden = Number(el.dataset.step) !== step; });
        root.querySelectorAll<HTMLElement>('[data-go]').forEach(el => {
            if (Number(el.dataset.go) === step) el.setAttribute('aria-current', 'step');
            else el.removeAttribute('aria-current');
        });
        back.hidden = step === 1;
        find('[data-cancel]').hidden = step !== 1;
        if (clone) clone.hidden = step !== 3;
        forward.textContent = step === 1 ? '下一步　→' : step === 2 ? '预览' + kind : data.editing ? '保存修改' : '发布' + kind;
        window.scrollTo(0, 0);
        if (step === 2) field('title').focus({ preventScroll: true });
    };
    const save = async (mode: 'update' | 'delete' | 'clone') => {
        if (busy || (mode !== 'delete' && step !== 3)) return;
        if (mode === 'delete' && !confirm(`确认删除“${site.team}”的《${value('title')}》？关联提交将转为练习，文件也将被删除。此操作无法撤销。`)) return;
        if (mode === 'clone' && !confirm('在“' + site.team + '”另存一份新' + kind + '？')) return;
        const body = new URLSearchParams();
        if (mode !== 'delete') {
            new FormData(form).forEach((v, name) => {
                if (typeof v !== 'string' || ['start', 'due', 'rules', 'fraction', 'access'].includes(name)) return;
                body.set(name, ['assign', 'maintainer', 'langs'].includes(name) ? v.trim().replace(/\s*[,，]\s*/g, ',') : v);
            });
            if (field('allowTeam')?.checked) body.set('allowTeam', 'on');
        }
        body.set('operation', mode === 'delete' ? 'delete' : 'update');
        const hint = '暂时无法确认' + kind + '状态，请先返回列表核对。';
        busy = true;
        forward.disabled = true;
        try {
            const result = await request(mode === 'clone' ? data.create : form.action, { method: 'POST', body }, hint);
            if (!result.url || new URL(result.url, location.origin).origin !== location.origin) throw new Error(hint);
            location.assign(result.url);
        } catch (err) {
            message(explain(err, hint));
            busy = false;
            forward.disabled = false;
        }
    };
    picker(root, data, () => {
        field('pids').value = selected.map(p => p.docId).join(',');
        root.querySelectorAll('[data-count]').forEach(el => { el.textContent = selected.length + ' 道'; });
        message();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-go]').forEach(el => { el.onclick = () => go(Number(el.dataset.go)); });
    options();
    form.oninput = options;
    back.onclick = () => go(step - 1);
    if (clone) clone.onclick = () => save('clone');
    if (remove) remove.onclick = () => save('delete');
    form.onsubmit = e => {
        e.preventDefault();
        if (step < 3) go(step + 1);
        else void save('update');
    };
}
