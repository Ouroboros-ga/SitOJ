import {
    ContestModel, DomainModel, Handler, ObjectId, PERM, ProblemModel, RecordModel,
    STATUS, TrainingModel, UserModel, moment,
} from 'hydrooj';
import { calendar, dateKey, dayStart, rank, summarize, type Attempt, type RankEntry } from './practice';
import { pending } from './verdict';

const special = [RecordModel.RECORD_GENERATE, RecordModel.RECORD_PRETEST];
const localTime = (date: Date) => moment(date).tz('Asia/Shanghai').format('M 月 D 日 HH:mm');
const dayOf = { $dateToString: { format: '%Y-%m-%d', timezone: 'Asia/Shanghai', date: { $toDate: '$_id' } } };

interface DailyRecord {
    _id: { day: string; team: string; pid: number; event?: ObjectId };
    count: number;
    accepted: boolean;
}

export async function memberships(h: Handler) {
    const joined = await DomainModel.getDictUserByDomainId(h.user._id);
    const ids = Array.from(new Set(['system', h.domain._id, ...Object.keys(joined)]));
    const domains = await DomainModel.getMulti({ _id: { $in: ids } }).project({ _id: 1, name: 1 }).toArray();
    const groups = await Promise.all(domains.map(async (domain) => {
        const user = domain._id === h.domain._id ? h.user : await UserModel.getById(domain._id, h.user._id);
        if (!user?.hasPerm(PERM.PERM_VIEW)) return null;
        return { id: domain._id as string, name: domain.name as string, user };
    }));
    return groups.filter((item) => item !== null);
}
type Groups = Awaited<ReturnType<typeof memberships>>;

// Keep previous years for first-AC dates and streaks crossing New Year's Day.
export async function activity(h: Handler, groups: Groups, now: number) {
    const selected = h.response.template === 'user_detail.html' ? String(h.request.query.date || '') : '';
    const { focus } = calendar(now, selected);
    const daily = await RecordModel.coll.aggregate<DailyRecord>([
        { $match: { uid: h.user._id, domainId: { $in: groups.map(g => g.id) }, contest: { $nin: special }, hackTarget: { $exists: false } } },
        { $group: {
            _id: {
                team: '$domainId', pid: '$pid', event: '$contest',
                day: dayOf,
            },
            accepted: { $max: { $eq: ['$status', STATUS.STATUS_ACCEPTED] } },
            count: { $sum: 1 },
        } },
    ]).toArray();

    const data: Attempt[] = [];
    for (const group of groups) {
        const subset = daily.filter(r => r._id.team === group.id);
        if (!subset.length) continue;
        const pids = [...new Set(subset.map(r => r._id.pid))];
        const problems = await ProblemModel.getMulti(group.id, { docId: { $in: pids } },
            ['docId', 'title', 'hidden', 'reference', 'owner', 'maintainer']).toArray();
        const map = new Map(problems.map(p => [p.docId, p]));
        const events = subset.flatMap(r => r._id.event ? [r._id.event] : []);
        const eventDocs = events.length ? await ContestModel.getMulti(group.id, { docId: { $in: events } })
            .project({ docId: 1, allowTeam: 1, rule: 1 }).toArray() : [];
        const individual = new Map(eventDocs.filter(e => !e.allowTeam).map(e => [String(e.docId), e.rule]));
        for (const r of subset) {
            const { day: date, pid, event } = r._id;
            if (event && !individual.has(String(event))) continue;
            const problem = map.get(pid);
            const visible = problem && date === focus && ProblemModel.canViewBy(problem, group.user);
            data.push({
                date, count: r.count, accepted: r.accepted,
                key: problem?.reference ? `${problem.reference.domainId}/${problem.reference.pid}` : `${group.id}/${pid}`,
                title: visible ? problem.title : '练习记录',
                source: event ? group.name + (individual.get(String(event)) === 'homework' ? ' · 作业' : ' · 比赛')
                    : group.id === 'system' ? '公开练习' : group.name + ' · 练习',
                href: date !== focus ? '' : h.url(visible ? 'problem_detail' : 'record_main', {
                    domainId: group.id, ...(visible ? { pid } : {}),
                    query: { ...(event ? { tid: event } : {}), ...(!visible ? { pid, uidOrName: h.user._id } : {}) },
                }),
            });
        }
    }
    return summarize(data, now, selected);
}

// Coalesce simultaneous home-page requests. Cache only numeric totals,
// never per-viewer fields, user profiles or links. The visible problem and
// membership lists are part of the key so changes take effect on the next read.
const boards = new Map<string, { domainId: string; expires: number; rows: Promise<RankEntry[]> }>();
// Refresh the affected team's boards on submission and verdict, including
// rejudges. Judge progress updates do not change practice totals.
export function refreshBoards(record: { domainId: string; status: number; contest?: unknown; hackTarget?: unknown }) {
    if (record.contest || record.hackTarget || (record.status !== STATUS.STATUS_WAITING && pending(record.status))) return;
    for (const [key, item] of boards) {
        if (record.domainId === item.domainId) boards.delete(key);
    }
}
function totals(filter: Record<string, unknown>, start: number, now: number) {
    const key = JSON.stringify([filter, start]);
    const cached = boards.get(key);
    if (cached && cached.expires > now) return cached.rows;
    const begin = ObjectId.createFromTime(start / 1000);
    const rows = RecordModel.coll.aggregate<RankEntry>([
        { $match: filter },
        { $group: { _id: { uid: '$uid', pid: '$pid' }, last: { $max: '$_id' },
            first: { $min: { $cond: [{ $eq: ['$status', STATUS.STATUS_ACCEPTED] }, '$_id', null] } } } },
        { $match: { last: { $gte: begin } } },
        { $group: { _id: '$_id.uid', tried: { $sum: 1 }, passed: { $sum: { $cond: [{ $gte: ['$first', begin] }, 1, 0] } } } },
        { $project: { uid: '$_id', tried: 1, passed: 1 } },
    ], { allowDiskUse: true }).toArray();
    rows.catch(() => { if (boards.get(key)?.rows === rows) boards.delete(key); });
    if (boards.size >= 16) boards.delete(boards.keys().next().value!);
    boards.set(key, { domainId: String(filter.domainId), expires: now + 30_000, rows });
    return rows;
}

// Competition rankings are separate. Public and team boards only count
// standalone submissions to currently visible problems in the selected domain.
export async function leaderboard(h: Handler, groups: Groups, now: number, compact = false) {
    const q = h.request.query;
    const metric = !compact && q.metric === 'tried' ? 'tried' : 'passed';
    const period = !compact && (q.period === 'month' || q.period === 'all') ? q.period : 'week';
    const scopes = groups.filter(g => g.user.hasPerm(PERM.PERM_VIEW_RANKING) && g.user.hasPerm(PERM.PERM_VIEW_PROBLEM));
    const target = scopes.find(g => g.id === (compact ? h.domain._id : q.team || h.domain._id))
        || (!compact && scopes.find(g => g.id === h.domain._id));
    if (!target) return null;
    const domainId = target.id;
    const visible = await ProblemModel.getMulti(domainId, { hidden: { $ne: true } }, ['docId']).toArray();
    const filter: Record<string, unknown> = { domainId, contest: null, hackTarget: { $exists: false },
        uid: { $gt: 1 }, pid: { $in: visible.map(p => p.docId) } };
    if (domainId !== 'system') {
        const users = await DomainModel.getMultiUserInDomain(domainId, { join: true, uid: { $gt: 1 } }).project({ uid: 1 }).toArray();
        filter.uid = { $in: users.map(u => u.uid) };
    }
    const start = period === 'all' ? 0 : dayStart(calendar(now)[period]);
    const results = await totals(filter, start, now);
    const sorted = rank(results, metric);
    const me = sorted.find(r => r.uid === h.user._id);
    const size = compact ? 5 : 50;
    const page = compact ? 1 : Math.max(1, Math.min(Math.ceil(sorted.length / size), Math.floor(Number(q.p)) || 1));
    const slice = sorted.slice((page - 1) * size, page * size);
    const users = await UserModel.getList(domainId, slice.map(r => r.uid));
    const url = (params: Record<string, unknown>) => h.url('ranking', { query: { team: domainId, period, metric, ...params } });
    return {
        metric, period, me, domainId, url: url({}), previous: page > 1 ? url({ p: page - 1 }) : '',
        next: sorted.length > size * page ? url({ p: page + 1 }) : '',
        scopes: scopes.map(g => ({ id: g.id, name: g.id === 'system' ? '全校' : g.name, active: g.id === domainId })),
        rows: slice.map(r => ({
            ...r, name: users[r.uid]?.uname || String(r.uid),
            href: r.uid === h.user._id || target.user.hasPerm(PERM.PERM_VIEW_RECORD)
                ? h.url('record_main', { domainId, query: { uidOrName: r.uid } }) : '',
        })),
    };
}

type EventStatus = NonNullable<Awaited<ReturnType<typeof ContestModel.getStatus>>>;
type Task = {
    title: string; group: string; kind: string; href: string; time: string; sort: number;
    total: number; done: number; resume?: string; urgent?: boolean;
};

export async function tasks(h: Handler, groups: Groups, now: number) {
    const items: Task[] = [];
    const uid = h.user._id;
    // Respect assignment groups even when building the cross-course overview.
    for (const { id: domainId, name: group, user } of groups) {
        const groups = (await UserModel.listGroup(domainId, uid)).map(g => g.name);
        for (const homework of [true, false]) {
            if (!user.hasPerm(homework ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST)) continue;
            const seeHidden = user.hasPerm(homework ? PERM.PERM_VIEW_HIDDEN_HOMEWORK : PERM.PERM_VIEW_HIDDEN_CONTEST);
            const events = await ContestModel.getMulti(domainId, {
                rule: homework ? 'homework' : { $in: Object.keys(ContestModel.RULES).filter(k => !ContestModel.RULES[k].hidden) },
                endAt: { $gt: new Date(now) },
                ...(seeHidden ? {} : { $or: [{ owner: uid }, { maintainer: uid }, { assign: { $in: groups } }, { assign: { $size: 0 } }] }),
            }).sort({ endAt: 1 }).toArray();
            if (!events.length) continue;
            const entries = await ContestModel.getMultiStatus(domainId, {
                docId: { $in: events.map(t => t.docId) }, $or: [{ uid }, { members: uid }],
            }).project<EventStatus>({ docId: 1, detail: 1, attend: 1, startAt: 1, endAt: 1 }).toArray();
            const statuses = new Map(entries.map(s => [String(s.docId), s]));
            for (const event of events) {
                const status = statuses.get(String(event.docId));
                if (status && ContestModel.isDone(event, status)) continue;
                const done = event.pids.filter(pid => status?.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED).length;
                if (homework && done && done === event.pids.length) continue;
                const upcoming = event.beginAt.getTime() > now;
                const deadline = homework && event.penaltySince || event.endAt;
                const late = homework && deadline.getTime() <= now;
                const when = upcoming ? event.beginAt : late ? event.endAt : deadline;
                const resume = homework && status?.attend && status.startAt && ContestModel.isOngoing(event, status)
                    ? h.url('homework_detail', { domainId, tid: event.docId, query: { resume: 1 } }) : '';
                items.push({
                    title: event.title, kind: homework ? '作业' : '比赛', group,
                    href: h.url(homework ? 'homework_detail' : 'contest_detail', { domainId, tid: event.docId }),
                    resume, urgent: homework && !upcoming && dateKey(+when) === dateKey(now),
                    done, total: event.pids.length, sort: when.getTime(),
                    time: localTime(when) + (upcoming ? ' 开始' : late ? ' 补交截止' : homework ? ' 截止' : ' 结束'),
                });
            }
        }
        if (!user.hasPerm(PERM.PERM_VIEW_TRAINING)) continue;
        const enrolled = await TrainingModel.getMultiStatus(domainId, { uid, enroll: 1 }).toArray();
        if (!enrolled.length) continue;
        const plans = await TrainingModel.getList(domainId, enrolled.map(e => e.docId));
        for (const status of enrolled) {
            const plan = plans[String(status.docId)];
            if (!plan) continue;
            const total = TrainingModel.getPids(plan.dag).length;
            const done = status.donePids?.length || 0;
            if (total && done >= total) continue;
            items.push({ title: plan.title, kind: '题单', group, done, total, time: '进行中', sort: Infinity,
                resume: h.url('training_detail', { domainId, tid: status.docId, query: { resume: 1 } }),
                href: h.url('training_detail', { domainId, tid: status.docId }) });
        }
    }
    return items.sort((a, b) => a.sort - b.sort);
}
