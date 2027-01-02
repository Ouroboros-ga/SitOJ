import {
    ContestModel, DomainModel, Handler, ObjectId, PERM, ProblemModel, RecordModel,
    STATUS, TrainingModel, UserModel, moment,
} from 'hydrooj';
import { calendar, dateKey, dayStart, rank, summarize, type Attempt, type RankEntry } from './practice';
import { pending } from './verdict';
import { cleanQuery } from './url-safe';
import {
    BoundedAsyncCache, buildLeaderboardCacheKey, computeActivityWindowStart, tallyLeaderboardRows,
    type ProblemActivityRow,
} from './dashboard-core';

const special = [RecordModel.RECORD_GENERATE, RecordModel.RECORD_PRETEST];
const localTime = (date: Date) => moment(date).tz('Asia/Shanghai').format('M 月 D 日 HH:mm');
const dayOf = { $dateToString: { format: '%Y-%m-%d', timezone: 'Asia/Shanghai', date: { $toDate: '$_id' } } };

interface DailyRecord {
    _id: { day: string; team: string; pid: number; event?: ObjectId };
    count: number;
    accepted: boolean;
}

interface RawBoardRow {
    _id: { uid: number; pid: number };
    last: ObjectId;
    first: ObjectId | null;
}

const activityCache = new BoundedAsyncCache<ReturnType<typeof summarize>>(200, 30_000);
const tasksCache = new BoundedAsyncCache<Task[]>(200, 20_000);
const boardCache = new BoundedAsyncCache<RankEntry[]>(48, 45_000);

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

/**
 * 练习日历聚合：
 * - 收窄查询时间窗口（本年 + 近 365 天，或所选历史年度），消除全历史无界全表扫描；
 * - 并发补齐各团队题目与活动元数据，增加用户级短期缓存并在提交变动时按用户失效。
 */
export async function activity(h: Handler, groups: Groups, now: number) {
    const selected = h.response.template === 'user_detail.html' ? String(h.request.query.date || '') : '';
    const { focus, today } = calendar(now, selected);
    const groupKey = groups.map((g) => g.id).sort().join(',');
    const cacheKey = `${h.user._id}:${today}:${focus}:${groupKey}`;

    return activityCache.getOrLoad(cacheKey, { uid: h.user._id, domainId: h.domain._id }, async () => {
        const windowStartMs = computeActivityWindowStart(now, selected);
        const minObjectId = ObjectId.createFromTime(Math.max(0, Math.floor(windowStartMs / 1000)));
        const daily = await RecordModel.coll.aggregate<DailyRecord>([
            {
                $match: {
                    uid: h.user._id,
                    domainId: { $in: groups.map((g) => g.id) },
                    _id: { $gte: minObjectId },
                    contest: { $nin: special },
                    hackTarget: { $exists: false },
                },
            },
            {
                $group: {
                    _id: {
                        team: '$domainId', pid: '$pid', event: '$contest',
                        day: dayOf,
                    },
                    accepted: { $max: { $eq: ['$status', STATUS.STATUS_ACCEPTED] } },
                    count: { $sum: 1 },
                },
            },
        ]).toArray();

        const perGroup = await Promise.all(groups.map(async (group) => {
            const subset = daily.filter((r) => r._id.team === group.id);
            if (!subset.length) return [] as Attempt[];
            const pids = [...new Set(subset.map((r) => r._id.pid))];
            const events = subset.flatMap((r) => (r._id.event ? [r._id.event] : []));
            const [problems, eventDocs] = await Promise.all([
                ProblemModel.getMulti(group.id, { docId: { $in: pids } },
                    ['docId', 'title', 'hidden', 'reference', 'owner', 'maintainer']).toArray(),
                events.length
                    ? ContestModel.getMulti(group.id, { docId: { $in: events } })
                        .project({ docId: 1, allowTeam: 1, rule: 1 }).toArray()
                    : Promise.resolve([]),
            ]);
            const map = new Map(problems.map((p) => [p.docId, p]));
            const individual = new Map(eventDocs.filter((e) => !e.allowTeam).map((e) => [String(e.docId), e.rule]));
            const out: Attempt[] = [];
            for (const r of subset) {
                const { day: date, pid, event } = r._id;
                if (event && !individual.has(String(event))) continue;
                const problem = map.get(pid);
                const visible = problem && date === focus && ProblemModel.canViewBy(problem, group.user);
                out.push({
                    date, count: r.count, accepted: r.accepted,
                    key: problem?.reference ? `${problem.reference.domainId}/${problem.reference.pid}` : `${group.id}/${pid}`,
                    title: visible ? problem.title : '练习记录',
                    source: event ? group.name + (individual.get(String(event)) === 'homework' ? ' · 作业' : ' · 比赛')
                        : group.id === 'system' ? '公开练习' : group.name + ' · 练习',
                    href: date !== focus ? '' : h.url(visible ? 'problem_detail' : 'record_main', {
                        domainId: group.id, ...(visible ? { pid } : {}),
                        query: cleanQuery({ ...(event ? { tid: event } : {}), ...(!visible ? { pid, uidOrName: h.user._id } : {}) }),
                    }),
                });
            }
            return out;
        }));

        return summarize(perGroup.flat(), now, selected);
    }, now);
}

/**
 * 在提交创建或终态判题变化时，定向失效对应团队排行榜与对应用户的首页日历/待办缓存。
 */
export function refreshBoards(record: { uid?: number; domainId: string; status: number; contest?: unknown; hackTarget?: unknown }) {
    if (typeof record.uid === 'number') {
        activityCache.invalidateWhere((meta) => meta.uid === record.uid);
        tasksCache.invalidateWhere((meta) => meta.uid === record.uid);
    }
    if (record.contest || record.hackTarget || (record.status !== STATUS.STATUS_WAITING && pending(record.status))) return;
    boardCache.invalidateWhere((meta) => meta.domainId === record.domainId);
}

export function invalidateDomainBoards(domainId?: string) {
    if (!domainId) {
        boardCache.clear();
        return;
    }
    boardCache.invalidateWhere((meta) => meta.domainId === domainId);
}

async function computeDomainLeaderboard(domainId: string, period: 'week' | 'month' | 'all', start: number, now: number) {
    const key = buildLeaderboardCacheKey(domainId, period, start);
    return boardCache.getOrLoad(key, { domainId }, async () => {
        const begin = ObjectId.createFromTime(Math.max(0, Math.floor(start / 1000)));
        const [visibleDocs, memberDocs, aggregated] = await Promise.all([
            ProblemModel.getMulti(domainId, { hidden: { $ne: true } }, ['docId']).toArray(),
            domainId === 'system'
                ? Promise.resolve(null)
                : DomainModel.getMultiUserInDomain(domainId, { join: true, uid: { $gt: 1 } }).project({ uid: 1 }).toArray(),
            RecordModel.coll.aggregate<RawBoardRow>([
                {
                    $match: {
                        domainId,
                        contest: null,
                        hackTarget: { $exists: false },
                        uid: { $gt: 1 },
                    },
                },
                {
                    $group: {
                        _id: { uid: '$uid', pid: '$pid' },
                        last: { $max: '$_id' },
                        first: { $min: { $cond: [{ $eq: ['$status', STATUS.STATUS_ACCEPTED] }, '$_id', null] } },
                    },
                },
                ...(start > 0 ? [{ $match: { last: { $gte: begin } } }] : []),
            ], { allowDiskUse: true }).toArray(),
        ]);

        const visiblePids = new Set<number>(visibleDocs.map((p: { docId: number }) => p.docId));
        const memberUids = memberDocs ? new Set<number>(memberDocs.map((u: { uid: number }) => u.uid)) : null;

        const rows: ProblemActivityRow[] = aggregated.map((row) => ({
            uid: row._id.uid,
            pid: row._id.pid,
            lastMs: row.last.getTimestamp().getTime(),
            firstAcMs: row.first ? row.first.getTimestamp().getTime() : null,
        }));

        return tallyLeaderboardRows(rows, visiblePids, memberUids, start);
    }, now);
}

// Competition rankings are separate. Public and team boards only count
// standalone submissions to currently visible problems in the selected domain.
export async function leaderboard(h: Handler, groups: Groups, now: number, compact = false) {
    const q = h.request.query;
    const metric = !compact && q.metric === 'tried' ? 'tried' : 'passed';
    const period = !compact && (q.period === 'month' || q.period === 'all') ? q.period : 'week';
    const scopes = groups.filter((g) => g.user.hasPerm(PERM.PERM_VIEW_RANKING) && g.user.hasPerm(PERM.PERM_VIEW_PROBLEM));
    const target = scopes.find((g) => g.id === (compact ? h.domain._id : q.team || h.domain._id))
        || (!compact && scopes.find((g) => g.id === h.domain._id));
    if (!target) return null;
    const domainId = target.id;
    const start = period === 'all' ? 0 : dayStart(calendar(now)[period]);
    const results = await computeDomainLeaderboard(domainId, period, start, now);
    const sorted = rank(results, metric);
    const me = sorted.find((r) => r.uid === h.user._id);
    const size = compact ? 5 : 50;
    const page = compact ? 1 : Math.max(1, Math.min(Math.ceil(sorted.length / size), Math.floor(Number(q.p)) || 1));
    const slice = sorted.slice((page - 1) * size, page * size);
    const users = await UserModel.getList(domainId, slice.map((r) => r.uid));
    const url = (params: Record<string, unknown>) => h.url('ranking', { query: cleanQuery({ team: domainId, period, metric, ...params }) });
    return {
        metric, period, me, domainId, url: url({}), previous: page > 1 ? url({ p: page - 1 }) : '',
        next: sorted.length > size * page ? url({ p: page + 1 }) : '',
        scopes: scopes.map((g) => ({ id: g.id, name: g.id === 'system' ? '全校' : g.name, active: g.id === domainId })),
        rows: slice.map((r) => ({
            ...r, name: users[r.uid]?.uname || String(r.uid),
            href: r.uid === h.user._id || target.user.hasPerm(PERM.PERM_VIEW_RECORD)
                ? h.url('record_main', { domainId, query: cleanQuery({ uidOrName: r.uid }) }) : '',
        })),
    };
}

type EventStatus = NonNullable<Awaited<ReturnType<typeof ContestModel.getStatus>>>;
type Task = {
    title: string; group: string; kind: string; href: string; time: string; sort: number;
    total: number; done: number; resume?: string; urgent?: boolean;
};

/**
 * 首页待办任务聚合：
 * - 消除按已加入团队串行循环 N+1 查询，改为团队间完全并发 + 域内单次批量查询作业/比赛/题单；
 * - 配合用户级短期缓存（20s）与提交变更自动失效。
 */
export async function tasks(h: Handler, groups: Groups, now: number) {
    const uid = h.user._id;
    const scopeKey = groups.map((g) => g.id).sort().join(',');
    const cacheKey = `${uid}:${h.domain._id}:${scopeKey}`;

    return tasksCache.getOrLoad(cacheKey, { uid, domainId: h.domain._id }, async () => {
        const publicRules = Object.keys(ContestModel.RULES).filter((k) => !ContestModel.RULES[k].hidden);

        const perDomain = await Promise.all(groups.map(async ({ id: domainId, name: group, user }) => {
            const domainItems: Task[] = [];
            const canHw = user.hasPerm(PERM.PERM_VIEW_HOMEWORK);
            const canContest = user.hasPerm(PERM.PERM_VIEW_CONTEST);
            const canTraining = user.hasPerm(PERM.PERM_VIEW_TRAINING);
            if (!canHw && !canContest && !canTraining) return domainItems;

            const userGroupDocs = (canHw || canContest) ? await UserModel.listGroup(domainId, uid) : [];
            const userGroups = userGroupDocs.map((g) => g.name);

            const [hwEvents, contestEvents, enrolledTrainings] = await Promise.all([
                canHw
                    ? ContestModel.getMulti(domainId, {
                        rule: 'homework',
                        endAt: { $gt: new Date(now) },
                        ...(user.hasPerm(PERM.PERM_VIEW_HIDDEN_HOMEWORK) ? {} : {
                            $or: [{ owner: uid }, { maintainer: uid }, { assign: { $in: userGroups } }, { assign: { $size: 0 } }],
                        }),
                    }).sort({ endAt: 1 }).toArray()
                    : Promise.resolve([]),
                canContest
                    ? ContestModel.getMulti(domainId, {
                        rule: { $in: publicRules },
                        endAt: { $gt: new Date(now) },
                        ...(user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST) ? {} : {
                            $or: [{ owner: uid }, { maintainer: uid }, { assign: { $in: userGroups } }, { assign: { $size: 0 } }],
                        }),
                    }).sort({ endAt: 1 }).toArray()
                    : Promise.resolve([]),
                canTraining
                    ? TrainingModel.getMultiStatus(domainId, { uid, enroll: 1 }).toArray()
                    : Promise.resolve([]),
            ]);

            const allEvents = [...hwEvents, ...contestEvents];
            const [eventStatuses, trainingPlans] = await Promise.all([
                allEvents.length
                    ? ContestModel.getMultiStatus(domainId, {
                        docId: { $in: allEvents.map((t) => t.docId) },
                        $or: [{ uid }, { members: uid }],
                    }).project<EventStatus>({ docId: 1, detail: 1, attend: 1, startAt: 1, endAt: 1 }).toArray()
                    : Promise.resolve([]),
                enrolledTrainings.length
                    ? TrainingModel.getList(domainId, enrolledTrainings.map((e) => e.docId))
                    : Promise.resolve({} as Record<string, { title: string; dag: unknown[] }>),
            ]);

            const statusMap = new Map(eventStatuses.map((s) => [String(s.docId), s]));
            for (const event of allEvents) {
                const homework = event.rule === 'homework';
                const status = statusMap.get(String(event.docId));
                if (status && ContestModel.isDone(event, status)) continue;
                const done = event.pids.filter((pid) => status?.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED).length;
                if (homework && done && done === event.pids.length) continue;
                const upcoming = event.beginAt.getTime() > now;
                const deadline = (homework && event.penaltySince) || event.endAt;
                const late = homework && deadline.getTime() <= now;
                const when = upcoming ? event.beginAt : late ? event.endAt : deadline;
                const resume = homework && status?.attend && status.startAt && ContestModel.isOngoing(event, status)
                    ? h.url('homework_detail', { domainId, tid: event.docId, query: cleanQuery({ resume: 1 }) }) : '';
                domainItems.push({
                    title: event.title, kind: homework ? '作业' : '比赛', group,
                    href: h.url(homework ? 'homework_detail' : 'contest_detail', { domainId, tid: event.docId }),
                    resume, urgent: homework && !upcoming && dateKey(+when) === dateKey(now),
                    done, total: event.pids.length, sort: when.getTime(),
                    time: localTime(when) + (upcoming ? ' 开始' : late ? ' 补交截止' : homework ? ' 截止' : ' 结束'),
                });
            }

            for (const status of enrolledTrainings) {
                const plan = trainingPlans[String(status.docId)];
                if (!plan) continue;
                const total = TrainingModel.getPids(plan.dag).length;
                const done = status.donePids?.length || 0;
                if (total && done >= total) continue;
                domainItems.push({
                    title: plan.title, kind: '题单', group, done, total, time: '进行中', sort: Infinity,
                    resume: h.url('training_detail', { domainId, tid: status.docId, query: cleanQuery({ resume: 1 }) }),
                    href: h.url('training_detail', { domainId, tid: status.docId }),
                });
            }

            return domainItems;
        }));

        return perDomain.flat().sort((a, b) => a.sort - b.sort);
    }, now);
}
