import { ContestModel, Handler, PERM, ProblemModel, STATUS, TrainingModel, moment } from 'hydrooj';
import { scopeFor } from './sharing';
import { memberships } from './dashboard';
import { cleanQuery } from './url-safe';

export const localDate = (date: Date) => moment(date).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm');

export function eventState(event: { beginAt: Date; endAt: Date; rule: string; penaltySince?: Date }, now: number) {
    const homework = event.rule === 'homework';
    if (event.endAt.getTime() <= now) return homework ? '已截止' : '已结束';
    if (event.beginAt.getTime() > now) return homework ? '未开始' : '即将开始';
    if (homework && event.penaltySince && event.penaltySince.getTime() <= now) return '补交中';
    return '进行中';
}

type CrossKind = 'homework' | 'contest' | 'training';

/**
 * 在全校 system 域下统一提供「作业 / 比赛 / 题单」跨团队聚合视图：
 * - 默认汇总当前用户已加入的全部团队（含全校公共），并附带来源团队标签；
 * - 支持一键切换「全部已加入团队 / 仅全校公共」以及直达任意已加入课程团队。
 */
export async function crossTeamCollection(h: Handler, kind: CrossKind) {
    const q = String(h.response.body?.q ?? h.request.query.q ?? '');
    const page = Math.max(1, Math.floor(Number(h.response.body?.page ?? h.request.query.page)) || 1);
    const perm = kind === 'homework'
        ? PERM.PERM_VIEW_HOMEWORK
        : kind === 'contest'
            ? PERM.PERM_VIEW_CONTEST
            : PERM.PERM_VIEW_TRAINING;
    const createPerm = kind === 'homework'
        ? PERM.PERM_CREATE_HOMEWORK
        : kind === 'contest'
            ? PERM.PERM_CREATE_CONTEST
            : PERM.PERM_CREATE_TRAINING;
    const titleMap = { homework: '作业', contest: '比赛', training: '题单' } as const;
    const createLabelMap = { homework: '布置作业', contest: '创建比赛', training: '新建题单' } as const;

    const courses = (await memberships(h)).filter((g) => g.user.hasPerm(perm));
    const now = Date.now();
    const take = 20;
    const phase = String(h.request.query.phase || '');
    const rule = String(h.request.query.rule || '');
    const nowAt = new Date(now);
    const search = q.trim().slice(0, 120);
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const limit = Math.min(10000, page * take + 1);

    const routeName = `${kind}_main`;
    const publicOnlyHref = h.url(routeName, { domainId: 'system', query: cleanQuery({ here: 1 }) });
    const allTeamsHref = h.url(routeName, { domainId: 'system' });

    if (kind === 'training') {
        const sections = await Promise.all(courses.map(async ({ id, name }) => {
            const plans = await TrainingModel.getMulti(id, {
                ...(search ? { title: new RegExp(escaped, 'i') } : {}),
            }).sort({ pin: -1, _id: -1 }).limit(limit).toArray();
            return plans.map((plan) => ({ plan, id, name: id === 'system' ? '全校公共' : name }));
        }));
        const allPlans = sections.flat().sort((a, b) =>
            (b.plan.pin || 0) - (a.plan.pin || 0) || String(b.plan.docId).localeCompare(String(a.plan.docId)));
        const selection = allPlans.slice((page - 1) * take, page * take);
        const statuses = (await Promise.all(courses.map(async ({ id }) => {
            const ids = selection.filter((r) => r.id === id).map((r) => r.plan.docId);
            if (!ids.length) return [];
            return TrainingModel.getMultiStatus(id, { uid: h.user._id, docId: { $in: ids } }).toArray();
        }))).flat();

        const items = selection.map(({ plan: t, id, name }) => {
            const s = statuses.find((item) => String(item.docId) === String(t.docId));
            const total = TrainingModel.getPids(t.dag).length;
            const done = s?.donePids?.length || 0;
            return {
                title: t.title,
                href: h.url('training_detail', { tid: t.docId, domainId: id }),
                group: name,
                total,
                done,
                meta: `${t.dag.length} 个章节`,
                state: !s?.enroll ? '未参加' : total && done >= total ? '已完成' : '进行中',
            };
        });

        const href = (n: number) => h.url(routeName, { query: cleanQuery({ ...(q ? { q } : {}), page: n }) });
        h.response.template = 'sitoj_collection.html';
        h.response.body = {
            page_name: routeName, kind, title: titleMap[kind], q, items,
            createLabel: createLabelMap[kind],
            create: h.user.hasPerm(createPerm) && h.url('training_create'),
            previous: page > 1 && href(page - 1),
            next: allPlans.length > page * take && href(page + 1),
            crossTeam: true,
            scopeTabs: [
                { label: '全部已加入团队', href: allTeamsHref, active: true },
                { label: '仅全校公共', href: publicOnlyHref, active: false },
            ],
            courses: courses
                .filter((g) => g.id !== 'system')
                .map((g) => ({ name: g.name, href: h.url(routeName, { domainId: g.id, query: cleanQuery({ here: 1 }) }) })),
        };
        return;
    }

    const homework = kind === 'homework';
    const match = homework
        ? {
            未开始: { beginAt: { $gt: nowAt } },
            进行中: { beginAt: { $lte: nowAt }, penaltySince: { $gt: nowAt } },
            补交中: { penaltySince: { $lte: nowAt }, endAt: { $gt: nowAt } },
            已截止: { endAt: { $lte: nowAt } },
        }
        : {
            即将开始: { beginAt: { $gt: nowAt } },
            进行中: { beginAt: { $lte: nowAt }, endAt: { $gt: nowAt } },
            已结束: { endAt: { $lte: nowAt } },
        };
    const allowedContestRules = Object.keys(ContestModel.RULES).filter((k) => !ContestModel.RULES[k].hidden);

    const sections = await Promise.all(courses.map(async ({ user, id, name }) => {
        const uid = user._id;
        const seeHidden = user.hasPerm(homework ? PERM.PERM_VIEW_HIDDEN_HOMEWORK : PERM.PERM_VIEW_HIDDEN_CONTEST);
        const ruleFilter = homework
            ? 'homework'
            : (rule && allowedContestRules.includes(rule) ? rule : { $in: allowedContestRules });
        const events = await ContestModel.getMulti(id, {
            rule: ruleFilter,
            ...(seeHidden ? {} : {
                $or: [
                    { owner: uid }, { maintainer: uid }, { assign: { $size: 0 } }, { assign: { $in: user.group || [] } },
                ],
            }),
            ...(Object.hasOwn(match, phase) ? match[phase as keyof typeof match] : {}),
            ...(search ? { title: new RegExp(escaped, 'i') } : {}),
        }).sort(homework ? { penaltySince: -1, endAt: -1, _id: -1 } : { beginAt: -1, _id: -1 }).limit(limit).toArray();
        return events.map((event) => ({ event, name: id === 'system' ? '全校公共' : name, id }));
    }));

    const results = sections.flat().sort((a, b) => (
        homework
            ? (+(b.event.penaltySince || b.event.endAt) - +(a.event.penaltySince || a.event.endAt) || +b.event.endAt - +a.event.endAt)
            : (+b.event.beginAt - +a.event.beginAt || +b.event.endAt - +a.event.endAt)
    ));
    const selection = results.slice((page - 1) * take, page * take);
    const statuses = (await Promise.all(courses.map(async ({ id }) => {
        const ids = selection.filter((r) => r.id === id).map((r) => r.event.docId);
        if (!ids.length) return [];
        return ContestModel.getMultiStatus(id, { uid: h.user._id, docId: { $in: ids } })
            .project({ docId: 1, detail: 1, penaltyScore: 1, score: 1, attend: 1, journal: { $slice: 1 } }).toArray();
    }))).flat();

    const items = selection.map(({ event: t, name, id }) => {
        const s = statuses.find((item) => String(item.docId) === String(t.docId));
        if (homework) {
            const done = t.pids.filter((pid) => s?.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED).length;
            return {
                title: t.title, href: h.url('homework_detail', { tid: t.docId, domainId: id }),
                group: name, total: t.pids.length, done, state: eventState(t, now),
                meta: '作业截止时间 ' + localDate(t.penaltySince || t.endAt)
                    + (t.penaltySince < t.endAt ? '　补交截止时间 ' + localDate(t.endAt) : ''),
                result: s?.journal?.length || Object.keys(s?.detail || {}).length ? `${s?.penaltyScore ?? s?.score ?? 0} 分` : '未提交',
                order: t.endAt.getTime() <= now ? Infinity : Math.max(+(t.penaltySince || t.endAt), now),
            };
        }
        return {
            title: t.title, href: h.url('contest_detail', { tid: t.docId, domainId: id }),
            group: name, total: 0, done: 0, state: eventState(t, now),
            meta: h.translate(ContestModel.RULES[t.rule]?.TEXT || t.rule) + '　' + localDate(t.beginAt) + ' 至 ' + localDate(t.endAt),
            result: ContestModel.isLocked(t) ? '已封榜' : s?.attend ? '已报名' : '',
            order: t.endAt.getTime() <= now ? Infinity : +t.beginAt,
        };
    }).sort((a, b) => a.order - b.order);

    const href = (n: number) => h.url(routeName, {
        query: cleanQuery({
            ...(q ? { q } : {}),
            page: n,
            ...(phase ? { phase } : {}),
            ...(rule ? { rule } : {}),
        }),
    });

    h.response.template = 'sitoj_collection.html';
    h.response.body = {
        page_name: routeName, kind, title: titleMap[kind], q, items, phase, rule,
        phases: Object.keys(match),
        rules: !homework ? allowedContestRules.map((key) => ({ key, name: h.translate(ContestModel.RULES[key].TEXT) })) : [],
        createLabel: createLabelMap[kind],
        create: h.user.hasPerm(createPerm) && h.url(kind + '_create'),
        reset: allTeamsHref,
        previous: page > 1 && href(page - 1),
        next: results.length > page * take && href(page + 1),
        crossTeam: true,
        scopeTabs: [
            { label: '全部已加入团队', href: allTeamsHref, active: true },
            { label: '仅全校公共', href: publicOnlyHref, active: false },
        ],
        courses: courses
            .filter((g) => g.id !== 'system')
            .map((g) => ({ name: g.name, href: h.url(routeName, { domainId: g.id, query: cleanQuery({ here: 1 }) }) })),
    };
}

/** Combine only homework visible to the viewer in each joined course. */
export async function courseWork(h: Handler) {
    return crossTeamCollection(h, 'homework');
}

export async function trainingEditor(h: Handler) {
    const d = h.response.body;
    const ids = d.tdoc ? TrainingModel.getPids(d.tdoc.dag) : [];
    const problems = ids.length ? await ProblemModel.getList(h.domain._id, ids,
        h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || h.user._id, false,
        ['title', 'pid', 'docId', 'hidden', 'owner', 'maintainer'], true) : {};
    d.catalog = ids.map(docId => {
        const p = problems[docId];
        return p?.docId ? { docId, title: p.title, pid: p.pid, hidden: !!p.hidden }
            : { docId, unavailable: true, title: '题目不可用' };
    });
    d.createLink = h.user.hasPerm(PERM.PERM_CREATE_PROBLEM) && h.url('problem_create');
    d.page_name = d.tdoc ? 'sitoj_training_edit' : 'sitoj_training_create';
    h.response.template = 'sitoj_training_edit.html';
}

export async function trainingPage(h: Handler) {
    const { tdoc, tsdoc, pdict, psdict, nsdict, ndict, pids, udict } = h.response.body;
    const own = !h.request.query.uid || Number(h.request.query.uid) === h.user._id;
    const mayAssign = h.user.hasPerm(PERM.PERM_EDIT_DOMAIN);
    const manage = h.user.own(tdoc) || h.user.hasPerm(PERM.PERM_EDIT_TRAINING);
    const faculty = mayAssign || h.user.hasPerm(PERM.PERM_EDIT_TRAINING);
    const progress = new Map<number, { problems: Set<number>; chapters: Set<number> }>();
    if (faculty) {
        const enrolled = await TrainingModel.getMultiStatus(h.domain._id, {
            docId: tdoc.docId, enroll: 1, uid: { $gt: 1 },
        }).project({ uid: 1 }).toArray();
        for (const e of enrolled) progress.set(e.uid, { problems: new Set(), chapters: new Set() });
        if (progress.size) {
            const passed = ProblemModel.getMultiStatus(h.domain._id, {
                uid: { $in: [...progress.keys()] }, docId: { $in: pids }, status: STATUS.STATUS_ACCEPTED,
            }).project({ uid: 1, docId: 1 });
            for await (const row of passed) progress.get(row.uid)?.problems.add(row.docId);
        }
    }
    let resume = '';
    const sections = tdoc.dag.map(node => {
        const state = nsdict[node._id];
        const open = manage || (!!tsdoc?.enroll && !state.isInvalid);
        let completed = 0;
        for (const learner of progress.values()) {
            if (TrainingModel.isDone(node, learner.chapters, learner.problems)) {
                learner.chapters.add(node._id);
                completed++;
            }
        }
        const rows = node.pids.map(pid => {
            const p = pdict[pid];
            const s = psdict[pid];
            const href = p?.docId && open ? h.url('problem_detail', { pid, query: cleanQuery({ plan: tdoc.docId, chapter: node._id }) }) : '';
            const passed = s?.status === STATUS.STATUS_ACCEPTED;
            if (own && !passed && !resume && href) resume = href;
            return {
                pid: p?.pid || pid, title: p?.docId ? p.title : '题目缺失或暂无权限', href, passed,
                state: passed ? '已通过' : s?.status ? '未通过' : '未尝试',
                record: s?.rid && h.url('record_detail', { rid: s.rid }), difficulty: p?.difficulty,
            };
        });
        return {
            id: node._id, name: node.title, rows, done: rows.filter(r => r.passed).length,
            blocked: state.isInvalid, complete: state.isDone, completed,
            missing: node.pids.filter(pid => !pdict[pid]?.docId).length,
            requires: node.requireNids?.filter(id => !nsdict[id]?.isDone).map(id => ndict[id]?.title || id).join('、'),
            assign: h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) && h.url('homework_create', {
                query: cleanQuery({ sitoj_pids: node.pids.join(','), sitoj_title: (node.title.split('\n')[0] + ' · 作业').slice(0, 96) }),
            }),
            bridge: mayAssign && h.url('sitoj_training_bridge', {
                query: cleanQuery({ tid: tdoc.docId, chapter: node._id, targetType: 'homework' }),
            }),
        };
    });
    if (h.request.query.resume === '1' && own && tsdoc?.enroll && resume) {
        h.response.redirect = resume;
        return;
    }
    h.response.body.study = {
        sections, own, manage, faculty, enrolled: progress.size, resume, total: pids.length, done: tsdoc?.donePids?.length || 0,
        users: Object.values(udict).map((user: { _id: number; uname: string; displayName?: string }) => ({
            id: user._id, name: user.displayName && h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO) ? user.displayName : user.uname,
            selected: user._id === Number(h.request.query.uid),
        })),
    };
    h.response.template = 'sitoj_training.html';
    h.response.body.page_name = 'training_detail';
}

export function eventPage(h: Handler, page: string) {
    if (page === 'contest_print.html') {
        h.response.body.tsdoc = (h as Handler & { tsdoc?: object }).tsdoc;
    }
    const { tdoc: t, tsdoc: s, pdict, psdict } = h.response.body;
    if (!t?.rule || !t.beginAt || !t.endAt) return;
    const hw = t.rule === 'homework';
    const route = hw ? 'homework' : 'contest';
    const now = Date.now();
    const ended = ContestModel.isDone(t);
    const active = ContestModel.isOngoing(t, s);
    const upcoming = ContestModel.isNotStarted(t);
    const scope = scopeFor(h, t);
    const canSee = ContestModel.canShowSelfRecord.call(h, t);
    const teacher = h.user.own(t) || h.user.hasPerm(hw ? PERM.PERM_EDIT_HOMEWORK : PERM.PERM_EDIT_CONTEST);
    const finish = Math.min(+t.endAt, s?.endAt ? +s.endAt : Infinity,
        s?.startAt && t.duration ? +s.startAt + t.duration * 3600000 : Infinity);
    const tid = t.docId;
    const url = (name: string) => h.url(route + '_' + name, { tid });
    const rows = !pdict || !hw ? [] : t.pids.map(pid => {
        const p = pdict[pid];
        const result = canSee && s?.detail?.[pid];
        const last = psdict?.[pid];
        const passed = result?.status === STATUS.STATUS_ACCEPTED;
        const href = p?.docId ? h.url('problem_detail', { pid, query: cleanQuery(teacher && !s?.attend && !ended ? {} : { tid }) }) : '';
        return {
            label: p?.pid || pid, title: p?.title || '题目缺失或暂无权限', href, passed,
            state: passed ? '已通过' : last ? (canSee ? '未通过' : '已提交') : '未尝试',
            score: result?.penaltyScore ?? result?.score, record: last?.rid && h.url('record_detail', { rid: last.rid }),
        };
    });
    const canList = ended || (s?.attend && !upcoming);
    h.response.body.event = {
        title: t.title, hw, teacher, upcoming, ended, active, state: eventState(t, now), label: scope.label,
        early: !ended && !upcoming && !active && s?.attend,
        locked: ContestModel.isLocked(t), start: localDate(t.beginAt), end: localDate(t.endAt),
        cutoff: hw && localDate(t.penaltySince || t.endAt), extension: hw && t.penaltySince < t.endAt,
        timer: !hw && (upcoming ? +t.beginAt : active ? finish : 0),
        rows, done: rows.filter(r => r.passed).length, resume: active && s?.attend && rows.find(r => !r.passed && r.href)?.href,
        canOpenTask: ended || !!s?.startAt,
        result: canSee && (s?.journal?.length || Object.keys(s?.detail || {}).length)
            ? `${s?.penaltyScore ?? s?.score ?? 0} 分` : '未提交',
        list: h.url(route + '_main'), detail: url('detail'), problems: !hw && canList && url('problemlist'),
        score: ContestModel.canShowScoreboard.call(h, t) && url('scoreboard'),
        print: !hw && t.allowPrint && (s?.attend || teacher) && url('print'),
        records: (s?.attend || teacher || ended) && canSee && h.url('record_main', {
            query: cleanQuery({ tid, ...(teacher || scope.open ? {} : { uidOrName: h.user._id }) }),
        }),
        staff: !hw && teacher && url('manage'),
        balloons: !hw && teacher && url('balloon'),
        questions: !hw && teacher && url('clarification'),
        roster: !hw && teacher && url('user'),
        grades: hw && h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) && h.url('sitoj_grade_export', { query: cleanQuery({ tid }) }),
    };
    if (page === 'homework_detail.html' || page === 'contest_detail.html') {
        if (hw && h.request.query.resume === '1' && h.response.body.event.resume && h.response.body.event.canOpenTask) {
            h.response.redirect = h.response.body.event.resume;
            return;
        }
        h.response.template = 'sitoj_event.html';
        h.response.body.page_name = route + '_detail';
    }
    if (page === 'contest_print.html' || page === 'contest_balloon.html') {
        const print = page === 'contest_print.html';
        h.response.body.page_name = print ? 'sitoj_print' : 'sitoj_balloon';
        h.response.body.print = print;
        h.response.body.classic = h.url(print ? 'contest_print' : 'contest_balloon', { tid, query: cleanQuery({ classic: 1 }) });
        h.response.template = 'sitoj_staff.html';
    }
}
