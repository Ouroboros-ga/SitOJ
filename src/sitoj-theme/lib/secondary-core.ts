import { createHmac, randomBytes } from 'node:crypto';
import type { ScoreboardRow } from 'hydrooj';

export function secondaryTemplate(page: string, category?: string) {
    switch (page) {
    case 'home_settings.html': return ['account', 'preference'].includes(category || '') ? 'sitoj_home_settings.html' : '';
    case 'home_security.html':
    case 'problem_solution.html':
    case 'discussion_main_or_node.html':
    case 'discussion_detail.html':
    case 'discussion_edit.html':
    case 'discussion_create.html':
    case 'contest_problemlist.html':
    case 'contest_clarification.html': return 'sitoj_' + page;
    case 'contest_scoreboard.html':
    case 'homework_scoreboard.html': return 'sitoj_scoreboard.html';
    default: return '';
    }
}

export function discussionAccess(contest: boolean, accepted: boolean, read: boolean, afterPass: boolean, discuss: boolean) {
    return { solution: !contest && (read || (afterPass && accepted)), discussion: !contest && discuss };
}

export function scoreText(value: unknown) {
    // Hydro's two built-in ACM decorations are HTML. Translate them into plain
    // text. All other content, including extension output, stays autoescaped.
    return String(value ?? '').replace(/<span class="icon icon-check"><\/span>/g, '✓')
        .replace(/<span style="color:orange">\+(\d+)<\/span>/g, ' 待公布 $1').trim();
}

// Domain-separated keyed identifiers stay stable across refreshes and ranking changes.
const ephemeralKey = randomBytes(32);
export function boardIdentity(domain: string, contest: unknown, secret?: string) {
    const key = createHmac('sha256', secret || ephemeralKey)
        .update(JSON.stringify(['sitoj-scoreboard', domain, String(contest)])).digest();
    return (id: number) => 'm' + createHmac('sha256', key).update(String(id)).digest('hex').slice(0, 24);
}
type Participant = { mine?: boolean; uname?: string; displayName?: string; studentId?: string; teamMembers?: number[] };
export type Access = { uid: number; team?: number; all: boolean; privateInfo: boolean; locked: boolean };
export function boardRows(rows: ScoreboardRow[], users: Record<number, Participant>,
    groups: { name: string; uids: number[] }[], access: Access) {
    const membership = new Map<number, number[]>();
    groups.forEach((g, i) => {
        for (const uid of g.uids) {
            if (!membership.has(uid)) membership.set(uid, []);
            membership.get(uid)!.push(i);
        }
    });
    return rows.slice(1).map(row => {
        const uid = row.find(c => c.type === 'user')?.raw;
        const info = users[uid] || {};
        const mine = !!info.mine || uid === access.uid || (access.team !== undefined && uid === access.team);
        const ids = [uid, ...(info.teamMembers || [])];
        const groupIds = Array.from(new Set(ids.flatMap(id => membership.get(id) || [])));
        const identity = (id: number) => {
            const u = users[id] || {};
            if (!access.privateInfo && id !== access.uid && !u.mine) return publicAlias(id);
            return Array.from(new Set([u.uname, ...(access.privateInfo ? [u.displayName, u.studentId] : [])].filter(Boolean))).join(' · ');
        };
        const record = (c: { value: unknown; score?: number; raw?: unknown }) => ({
            value: scoreText(c.value), accepted: c.score === 100,
            rid: !access.locked && ((access.all && access.privateInfo) || mine) && c.raw ? String(c.raw) : '',
        });
        return {
            key: typeof uid === 'string' ? uid : fallbackId(uid),
            uid: access.privateInfo ? uid : undefined, mine, groupIds, ranked: String(row[0]?.value) !== '0',
            name: info.teamMembers && access.privateInfo ? info.displayName || info.uname : identity(uid),
            members: (info.teamMembers || []).map(identity).join('、'),
            search: [...ids.map(identity), ...groupIds.map(i => groups[i].name)].join(' '),
            cells: row.map((c, i) => ({
                kind: rows[0][i]?.type, value: c.type === 'user' ? identity(uid) : scoreText(c.value),
                records: c.type === 'records' && Array.isArray(c.raw) ? c.raw.map(record) : c.type === 'record' ? [record(c)] : [],
                first: !access.locked && c.type === 'record' && c.score === 100 && !!c.style,
            })),
        };
    });
}

export function clarificationAccess(management: boolean, teacher: boolean, attending: boolean, active: boolean) {
    return { manage: management && teacher, ask: !management && attending && active };
}

// A stale projection can outlive a change to the freeze time. Withhold
// totals and ranks too if any visible record is newer than that cutoff.
export function containsLateRecord(rows: ScoreboardRow[], lockAt: Date) {
    const late = (rid: unknown) => {
        if (!rid) return false;
        const id = String(rid);
        return !/^[a-f\d]{24}$/i.test(id) || Number.parseInt(id.slice(0, 8), 16) * 1000 > lockAt.getTime();
    };
    return rows.slice(1).some(row => row.some(c => c.type === 'record' ? late(c.raw)
        : c.type === 'records' && (!Array.isArray(c.raw) || c.raw.some(r => late(r.raw)))));
}

// Only these Hydro 5.1.5 rules actually build a frozen display projection.
export function hasFrozenProjection(rule: string) {
    return ['acm', 'oi', 'ioi'].includes(rule);
}

export function validJuryReply(operation: unknown, authorizedId: unknown, doc?: { owner?: number; parentId?: unknown }) {
    return typeof operation === 'string' && operation === 'clarification' && !!authorizedId
        && (!doc || (!!doc.owner && String(doc.parentId) === String(authorizedId)));
}

export function weightedScore(rule: string, weight: number, aggregate: { score?: number; penaltyScore?: number },
    visible: { score?: number } | undefined) {
    if (visible?.score == null) return undefined;
    const score = rule === 'ledo' ? aggregate.penaltyScore : aggregate.score;
    if (score == null && (rule === 'ledo' || rule === 'strictioi')) return undefined;
    return ((score ?? visible.score) * (weight || 100)) / 100;
}

const fallbackId = boardIdentity('', '');
function publicAlias(uid: number | string) {
    const token = typeof uid === 'string' ? uid : fallbackId(uid);
    return '成员 ' + token.slice(1, 11).toUpperCase();
}

export function boardPolicy(view: unknown, realtime: boolean, hidden: boolean, privateInfo: boolean, frozen: boolean) {
    if (typeof view !== 'string' || !view || (realtime && !hidden)) throw new Error('榜单暂不可用');
    const locked = frozen && !realtime;
    const restricted = !privateInfo || frozen;
    if (restricted && !['default', 'csv', 'html'].includes(view)) throw new Error('该格式暂不可导出');
    // Native export rows omit record IDs and lose the distinction between
    // unsubmitted work and earned zero, even for a teacher.
    return { locked, privateInfo, view, realtime, restricted, projectDownload: view === 'csv' || view === 'html' };
}

export function boardVersion(t: { rule: string; docId: unknown; lockAt?: Date; unlocked?: boolean }) {
    return [String(t.docId), t.rule, t.lockAt?.getTime(), !!t.unlocked].join('/');
}

// Detach all response channels before validating. An exception in any later
// step must not allow the framework's error handler to render stale fragments.
export function detachBoard(response: any) {
    const { body, template, pjax, type, disposition } = response;
    Object.assign(response, { body: {}, template: null, pjax: null, type: '', disposition: null, redirect: null });
    return { body, template, pjax, type, disposition };
}

// Replay one read of the journal. Do not mutate the stored status or reuse
// a cached detail, total or ordering calculated under the freeze.
export function liveStatuses(tdoc: any, statuses: any[], rule: {
    stat(t: any, journal: any[]): any;
    statusSort: Record<string, 1 | -1>;
}) {
    const live = { ...tdoc, lockAt: undefined, unlocked: true };
    const order = Object.entries(rule.statusSort);
    const ordered = statuses.map(s => {
        if (!s.journal?.length && Object.keys(s.detail || {}).length) throw new Error('缺少提交记录');
        const journal = (s.journal || []).map(j => ({ ...j })).sort((a, b) =>
            a.rid.getTimestamp().getTime() - b.rid.getTimestamp().getTime());
        const stats = rule.stat(live, journal);
        if (order.some(([key]) => !Number.isFinite(stats[key]))) throw new Error('缺少实时合计');
        // Hydro 5.1.5 compares score and time for ties in the ACM renderer.
        if (live.rule === 'acm') stats.score = stats.accept;
        return { ...s, display: undefined, journal, ...stats };
    }).sort((a, b) => {
        for (const [key, direction] of order) {
            const delta = (a[key] - b[key]) * direction;
            if (delta) return delta;
        }
        return a.uid - b.uid;
    });
    return { live, ordered };
}

// A missing display can still leave a cached total or rank on the status.
export function currentProjection(stored: any, expected: any) {
    for (const key of ['accept', 'time', 'score']) {
        if (key in expected && (stored[key] ?? 0) !== expected[key]) return false;
    }
    const display = stored.display || {};
    const fields = ['rid', 'score', 'status', 'npending', 'time', 'real', 'penalty', 'naccept'];
    return Object.keys(display).length === Object.keys(expected.display).length
        && Object.entries(expected.display).every(([pid, cell]) => display[pid]
            && fields.every(key => String(display[pid][key]) === String(cell[key])));
}

export function projectBoard(d: any, access: Pick<Access, 'uid' | 'team' | 'locked' | 'privateInfo'>,
    assigned?: Set<number>, fresh = true, mask = boardIdentity(d.tdoc?.domainId, d.tdoc?.docId)) {
    const { rows, udict, tdoc } = d;
    if (!Array.isArray(rows) || !Array.isArray(rows[0]) || !udict || !d.pdict) throw new Error('榜单数据不完整');
    if (access.locked && (!fresh || !hasFrozenProjection(tdoc.rule) || !Number.isFinite(tdoc.lockAt?.getTime())
        || containsLateRecord(rows, tdoc.lockAt))) {
        return { ...d, rows: [[]], udict: {}, pdict: {}, groups: [], availableViews: {}, withheld: true };
    }
    const people: Record<string, any> = {};
    const rowKey = (id: number) => access.privateInfo ? id : mask(id);
    for (const [key, u] of Object.entries(udict) as [string, any][]) {
        const id = Number(key);
        const token = rowKey(id);
        people[token] = access.privateInfo ? u : {
            uname: id === access.uid ? u.uname : publicAlias(token),
            mine: id === access.uid || id === access.team,
            teamMembers: u.teamMembers?.map(rowKey),
        };
    }
    const groups = access.privateInfo ? d.groups : (d.groups || [])
        .filter(g => !/^\d+$/.test(g.name))
        .map(g => ({ name: g.name, uids: g.uids.filter(id => Object.hasOwn(udict, id)).map(rowKey) }));
    const projected = rows.map((row: ScoreboardRow, i: number) => {
        if (!i) return row;
        const uid = row.find(c => c.type === 'user')?.raw;
        const submitted = row.some(c => c.type === 'record' && c.raw);
        const missing = !submitted && assigned && !assigned.has(uid) ? '未分配' : '未提交';
        return row.map((c, j) => {
            if (c.type === 'user') {
                const token = rowKey(uid);
                return { type: 'user', raw: token, value: people[token]?.uname || publicAlias(token) };
            }
            if (tdoc.rule === 'homework' && ((!submitted && rows[0][j]?.type === 'total_score')
                || (c.type === 'record' && !c.raw))) return { type: c.type, value: missing };
            // H:MM discards seconds. Preserve the elapsed time of visible
            // submissions before removing IDs, never a pending submission.
            const timed = tdoc.rule === 'homework' || (tdoc.rule === 'acm' && c.score === 100);
            const seconds = timed && c.type === 'record' && c.raw?.getTimestamp && tdoc.beginAt
                ? Math.floor((+c.raw.getTimestamp() - +tdoc.beginAt) / 1000) : undefined;
            if (access.locked && (c.type === 'record' || c.type === 'records')) {
                return { type: 'record', value: scoreText(c.value), score: c.score, seconds };
            }
            const anonymous = !access.privateInfo && uid !== access.uid && uid !== access.team;
            if (seconds !== undefined) return { ...c, raw: anonymous ? undefined : c.raw, seconds };
            if (anonymous) {
                // Record detail pages contain a profile link. Keep the result,
                // including paired corrections, without exposing its lookup ID.
                if (c.type === 'record') return { ...c, raw: undefined };
                if (c.type === 'records') return { ...c, raw: c.raw.map(({ value, score }) => ({ value, score })) };
            }
            return c;
        });
    });
    return { ...d, rows: projected, udict: people, groups, withheld: false };
}

function secondsFromClock(clock?: string) {
    if (!clock || !/^\d+:\d\d(?::\d\d)?$/.test(clock)) return '';
    const [hours, minutes, seconds = 0] = clock.split(':').map(Number);
    return String(hours * 3600 + minutes * 60 + seconds);
}

function homeworkValues(cell: ScoreboardRow[number] & { seconds?: number }) {
    const [scores, clock] = scoreText(cell.value).split('\n');
    if (scores === '未提交' || scores === '未分配') return [scores, scores, ''];
    const [adjusted, original] = scores.split(/\s*\/\s*/);
    const seconds = cell.seconds ?? secondsFromClock(clock);
    return [adjusted, String(cell.score ?? original ?? adjusted), String(seconds)];
}

export function exportCells(rows: ScoreboardRow[], teacher?: {
    udict: Record<number, Participant & { school?: string; mail?: string }>;
    groups?: { name: string; uids: number[] }[];
}, context?: { rule: string; pdict: Record<number, { title?: string }> }) {
    // Expand only columns containing a paired result. Every row has the same
    // width, including participants who never attempted a correction.
    const paired = new Set<number>();
    for (const row of rows.slice(1)) row.forEach((cell, j) => {
        if (cell.type === 'records') paired.add(j);
    });
    const homework = context?.rule === 'homework';
    const columns = rows[0].map(header => {
        const title = header.type === 'problem' ? context?.pdict?.[header.raw]?.title : '';
        return [scoreText(header.value), title].filter(Boolean).join(' ');
    });
    return rows.map((row, i) => row.flatMap((cell, j) => {
        const kind = rows[0][j].type;
        const title = columns[j];
        const value = scoreText(cell.value);
        let values = [i ? value : title];
        if (homework && kind === 'total_score') {
            if (!i) values = ['折后总分', '原始总分'];
            else if (value === '未分配' || value === '未提交') values = [value, value];
            else {
                const total = row.reduce((sum, c, k) => {
                    if (rows[0][k].type !== 'problem') return sum;
                    const score = Number(homeworkValues(c)[1]);
                    return sum + (Number.isFinite(score) ? score : 0);
                }, 0);
                values = [value, String(total)];
            }
        } else if (homework && kind === 'time') {
            values = [!i ? '总用时（秒）' : Number.isFinite(cell.raw) ? String(cell.raw) : secondsFromClock(value)];
        } else if (homework && kind === 'problem') {
            values = !i ? [title + ' · 折后分', title + ' · 原始分', title + ' · 用时（秒）'] : homeworkValues(cell);
        } else if (kind === 'solved') {
            const [solved, clock] = value.split('\n');
            values = !i ? ['通过题数', '总用时（含罚时，秒）'] : [solved, secondsFromClock(cell.hover || clock)];
        } else if (context?.rule === 'acm' && kind === 'problem') {
            const [result, clock] = value.split('\n');
            const attempts = Number(/^[+-](\d+)/.exec(result)?.[1] || 0);
            const elapsed = (cell as { seconds?: number }).seconds ?? secondsFromClock(clock);
            values = !i ? [title + ' · 通过', title + ' · 用时（秒）', title + ' · 罚时（分钟）', title + ' · 待公布']
                : [cell.score === 100 ? '1' : '0', String(elapsed), String(attempts * 20),
                    /待公布 (\d+)/.exec(result)?.[1] || '0'];
        } else if (cell.type === 'user' && teacher) {
            if (!i) values.push('邮箱', '学校', '姓名', '学号', '分组');
            else {
                const person = teacher.udict[cell.raw] || {};
                const ids = [cell.raw, ...(person.teamMembers || [])];
                const groups = (teacher.groups || []).filter(g => !/^\d+$/.test(g.name)
                    && ids.some(id => g.uids.includes(id))).map(g => g.name);
                values.push(person.mail || '', person.school || '', person.displayName || '', person.studentId || '', groups.join('、'));
            }
        } else if (paired.has(j)) {
            if (!i) values = [values[0] + ' · 正式成绩', values[0] + ' · 赛后补题'];
            else if (cell.type === 'records') values = [scoreText(cell.raw[0]?.value), scoreText(cell.raw[1]?.value)];
            else values.push('');
        }
        return values.map(value => ({ type: 'string', value: scoreText(value) }));
    }));
}

export function boardCsv(rows: ReturnType<typeof exportCells>) {
    return '\ufeff' + rows.map(row => row.map(({ value }) => {
        const text = /^[=+@-]/.test(value) ? "'" + value : value;
        return '"' + text.replace(/"/g, '""') + '"';
    }).join(',')).join('\r\n');
}
