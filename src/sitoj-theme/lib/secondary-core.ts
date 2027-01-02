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

type Participant = { uname?: string; displayName?: string; studentId?: string; teamMembers?: number[] };
type Access = { uid: number; team?: number; all: boolean; privateInfo: boolean; locked: boolean };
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
        const mine = uid === access.uid || (access.team !== undefined && uid === access.team);
        const ids = [uid, ...(info.teamMembers || [])];
        const groupIds = Array.from(new Set(ids.flatMap(id => membership.get(id) || [])));
        const identity = (id: number) => {
            const u = users[id] || {};
            return Array.from(new Set([u.uname, ...(access.privateInfo ? [u.displayName, u.studentId] : [])].filter(Boolean))).join(' · ');
        };
        const record = (c: { value: unknown; score?: number; raw?: unknown }) => ({
            value: scoreText(c.value), accepted: c.score === 100,
            rid: !access.locked && (access.all || mine) && c.raw ? String(c.raw) : '',
        });
        return {
            uid, mine, groupIds, ranked: String(row[0]?.value) !== '0',
            name: info.teamMembers ? info.displayName || info.uname : identity(uid),
            members: (info.teamMembers || []).map(identity).join('、'),
            search: [...ids.map(identity), ...groupIds.map(i => groups[i].name)].join(' '),
            cells: row.map((c, i) => ({
                kind: rows[0][i]?.type, value: scoreText(c.value),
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
