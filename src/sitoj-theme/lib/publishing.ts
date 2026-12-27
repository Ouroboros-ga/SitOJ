import { PERM, ProblemModel, UserModel, moment, type Handler } from 'hydrooj';
import { policyOf } from './sharing';

const fields = ['title', 'pid', 'docId', 'difficulty', 'tag', 'hidden', 'owner', 'maintainer'] as const;

export async function publishingPage(h: Handler, homework: boolean) {
    const d = h.response.body;
    const t = d.tdoc;
    const raw = h.request.query.sitoj_pids;
    // New links carry document IDs. Resolve older bookmarks with display
    // IDs in the current problem library, then repeat the usual access check.
    const tokens = !t && typeof raw === 'string' ? raw.split(/[,，]/).map(v => v.trim()).filter(Boolean) : [];
    const named = tokens.filter(v => !/^\d+$/.test(v));
    const legacy = named.length ? await ProblemModel.getMulti(h.domain._id, {
        pid: { $in: named },
    }, ['pid', 'docId']).toArray() : [];
    const mapped = new Map(legacy.map(p => [p.pid, p.docId]));
    const ids = tokens.map(v => mapped.get(v) || Number(v));
    const pids: number[] = t?.pids || [...new Set(ids.filter(n => Number.isSafeInteger(n) && n > 0))];
    const [pdict, groups] = await Promise.all([
        ProblemModel.getList(h.domain._id, pids, h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || h.user._id,
            false, [...fields], true),
        UserModel.listGroup(h.domain._id, h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) ? undefined : h.user._id),
    ]);
    const kind = homework ? 'homework' : 'contest';
    const zone = h.user.timeZone;
    const start = homework ? moment.tz(d.dateBeginText + ' ' + d.timeBeginText, 'YYYY-M-D H:mm', zone) : d.beginAt;
    const due = homework && moment.tz(d.datePenaltyText + ' ' + d.timePenaltyText, 'YYYY-M-D H:mm', zone);
    const preset = h.request.query.sitoj_title;
    const penalty = t?.penaltyRules || {};
    const one = Object.keys(penalty);
    const fraction = !one.length ? '1' : one.length === 1 && one[0] === '0' &&
        [1, 0.9, 0.8, 0.5].includes(penalty[0]) ? String(penalty[0]) : 'custom';
    const title = t ? '编辑' + (homework ? '作业' : '比赛') : homework ? '布置作业' : '创建比赛';
    h.UiContext.sit.frame = null;
    h.UiContext.sit.publisher = {
        homework, editing: !!t, policy: policyOf(h), problems: h.url('problem_main'),
        create: h.user.hasPerm(homework ? PERM.PERM_CREATE_HOMEWORK : PERM.PERM_CREATE_CONTEST)
            ? h.url(kind + '_create') : '',
        selected: pids.map(docId => {
            const p = pdict[docId];
            return p ? { docId, title: p.title, pid: p.pid, difficulty: p.difficulty, tag: p.tag, hidden: !!p.hidden }
                : { docId, unavailable: true, title: '题目不可用' };
        }),
    };
    Object.assign(d, {
        page_name: 'sitoj_publish', title, homework, kind: homework ? '作业' : '比赛',
        targetTitle: t?.title || (typeof preset === 'string' ? preset : ''),
        start: start.format('YYYY-MM-DDTHH:mm'), due: due && due.format('YYYY-MM-DDTHH:mm'),
        timeZone: zone === 'Asia/Shanghai' ? '北京时间' : zone, groups: groups.map(g => g.name),
        fraction, defaultDays: t ? d.extensionDays : 0,
        access: t?.assign?.length ? 'assign' : t?._code ? 'invite' : 'public',
        lock: t?.lockAt ? Math.round((+t.endAt - +t.lockAt) / 60000) : '',
        canHide: h.user.hasPerm(PERM.PERM_EDIT_PROBLEM),
        createLink: h.user.hasPerm(PERM.PERM_CREATE_PROBLEM) && h.url('problem_create'),
        filesLink: t && h.url(homework ? 'homework_files' : 'contest_manage', { tid: t.docId }),
        cancelLink: t ? h.url(kind + '_detail', { tid: t.docId }) : h.url(kind + '_main', { query: { manage: 1, here: 1 } }),
    });
    h.response.template = 'sitoj_publish.html';
}
