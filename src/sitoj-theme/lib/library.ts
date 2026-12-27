import { PERM, STATUS, type Handler } from 'hydrooj';

export function libraryPage(h: Handler) {
    const d = h.response.body;
    if (!d.pdocs || h.request.query.advanced === '1') return;
    const params = h.request.query;
    const own = (value: unknown) => typeof value === 'string' ? value.trim() : '';
    const query = {
        keyword: own(params.keyword), topic: own(params.topic), level: own(params.level),
        state: own(params.state), star: params.star === '1' ? '1' : '', sort: d.sort,
    };
    const manage = !!h.UiContext.sit.faculty;
    // Honor Hydro category links while keeping old search expressions editable.
    const extra = (d.qs || '').replace(/(?:^|\s)difficulty:(\d+)\b/, (_, n) => { query.level ||= n; return ''; })
        .replace(/(?:^|\s)category:([^\s]+)/, (_, tag) => { query.topic ||= tag; return ''; }).trim();
    query.keyword ||= extra;
    const url = (patch: Record<string, unknown>) => h.url('problem_main', {
        query: { ...(manage ? { manage: 1 } : {}), ...patch },
    });
    const clean = Object.fromEntries(Object.entries(query).filter(([, v]) => !!v));
    const topics = new Set<string>();
    const items = d.pdocs.map(p => {
        const status = d.psdict?.[p.docId];
        const pid = p.pid || p.docId;
        const canEdit = manage && (h.user.own(p, PERM.PERM_EDIT_PROBLEM_SELF) || h.user.hasPerm(PERM.PERM_EDIT_PROBLEM));
        const passed = status?.status === STATUS.STATUS_ACCEPTED;
        const tags = (p.tag || []).map((text: string) => {
            topics.add(text);
            return { text, href: url({ ...clean, topic: text }) };
        });
        return {
            pid, title: p.title, hidden: p.hidden, difficulty: p.difficulty, tags, star: !!status?.star,
            state: passed ? '已通过' : status?.status ? '未通过' : '未尝试',
            accepted: p.nAccept || 0, submissions: p.nSubmit || 0,
            href: h.url('problem_detail', { pid }), edit: canEdit && h.url('problem_edit', { pid }),
            files: canEdit && h.url('problem_files', { pid }),
            assign: manage && h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) &&
                h.url('homework_create', { query: { sitoj_pids: p.docId } }),
        };
    });
    h.response.body = {
        page_name: 'sitoj_library', items, query, manage, count: d.pcount, page: d.page, pages: d.ppcount,
        reset: url({}), topics: Array.from(topics), advanced: url({ advanced: 1 }),
        previous: d.page > 1 && url({ ...clean, page: d.page - 1 }),
        next: d.page < d.ppcount && url({ ...clean, page: d.page + 1 }),
        states: [['', '全部状态'], ['new', '未尝试'], ['wrong', '错题本'], ['passed', '已通过']]
            .map(([id, label]) => ({ id, label, href: url({ ...clean, state: id }) })),
    };
    h.response.template = 'sitoj_library.html';
}
