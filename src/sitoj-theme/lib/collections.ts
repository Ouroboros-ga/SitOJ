import { ContestModel, Handler, PERM, STATUS, TrainingModel, moment } from 'hydrooj';

type ListKind = 'homework' | 'contest' | 'training';
const titles = { homework: '作业', contest: '比赛', training: '题单' };
const controls = {
    homework: ['布置作业', PERM.PERM_CREATE_HOMEWORK],
    contest: ['创建比赛', PERM.PERM_CREATE_CONTEST],
    training: ['新建题单', PERM.PERM_CREATE_TRAINING],
} as const;
const format = (time: Date) => moment(time).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm');

// Keep Hydro's authorized result set, pagination, groups and contest types.
export async function collection(h: Handler, kind: ListKind) {
    const { tdocs, page, tpcount, q, groups, group, rule, tsdict } = h.response.body;
    const [createLabel, permission] = controls[kind];
    const manage = !!h.UiContext.sit.faculty;
    const query = { ...(q && { q }), ...(group && { group }), ...(rule && { rule }), ...(manage && { manage: 1 }),
        ...(kind === 'homework' && { here: 1 }) };
    const link = (n: number) => h.url(kind + '_main', { query: { ...query, page: n } });
    const statuses = tsdict || Object.fromEntries((await ContestModel.getMultiStatus(h.domain._id, {
        uid: h.user._id, docId: { $in: tdocs.map(t => t.docId) },
    }).project({ docId: 1, detail: 1, score: 1, penaltyScore: 1, journal: { $slice: 1 } })
        .toArray()).map(s => [String(s.docId), s]));
    const now = new Date();
    const items = tdocs.map(t => {
        const status = statuses[String(t.docId)];
        const href = h.url(kind + '_detail', { tid: t.docId });
        if (kind === 'training') {
            const total = TrainingModel.getPids(t.dag).length;
            const done = status?.donePids?.length || 0;
            return {
                title: t.title, href, total, done, meta: t.dag.length + ' 个章节',
                state: !status?.enroll ? '未参加' : total && done >= total ? '已完成' : '进行中',
            };
        }
        const homework = kind === 'homework';
        const future = t.beginAt > now;
        const ended = t.endAt <= now;
        const late = homework && t.penaltySince <= now && !ended;
        const state = ended ? (homework ? '已截止' : '已结束')
            : future ? (homework ? '未开始' : '即将开始') : late ? '补交中' : '进行中';
        const meta = homework ? '作业截止时间 ' + format(t.penaltySince || t.endAt)
            + (t.penaltySince < t.endAt ? '　补交截止时间 ' + format(t.endAt) : '')
            : h.translate(ContestModel.RULES[t.rule].TEXT) + '　' + format(t.beginAt) + ' 至 ' + format(t.endAt);
        const total = homework ? t.pids.length : 0;
        const done = homework ? t.pids.filter(pid => status?.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED).length : 0;
        const result = homework ? !status?.journal?.length && !Object.keys(status?.detail || {}).length
            ? '未提交' : `${status?.penaltyScore ?? status?.score ?? 0} 分`
            : ContestModel.isLocked(t) ? '已封榜' : status?.attend ? '已报名' : '';
        return { title: t.title, state, href, meta, done, total, result };
    });
    h.response.template = 'sitoj_collection.html';
    h.response.body = {
        page_name: kind + '_main', kind, title: titles[kind], items, q, groups, group, rule, createLabel, manage,
        reset: h.url(kind + '_main', { query: { ...(kind === 'homework' && { here: 1 }), ...(manage && { manage: 1 }) } }),
        rules: kind === 'contest' ? Object.keys(ContestModel.RULES).filter(k => !ContestModel.RULES[k].hidden)
            .map(key => ({ key, name: h.translate(ContestModel.RULES[key].TEXT) })) : [],
        create: h.user.hasPerm(permission) && h.url(kind + '_create'),
        previous: page > 1 ? link(page - 1) : '', next: page < tpcount ? link(page + 1) : '',
        original: h.url(kind + '_main', { query: { ...query, page, classic: 1 } }),
    };
}
