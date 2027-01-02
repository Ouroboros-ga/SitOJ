import { ContestModel, ContestScoreboardHiddenError, type Context, type Handler, ObjectId, PERM, SystemModel, Types, UserFacingError, UserModel, ValidationError } from 'hydrooj';
import {
    boardCsv, boardIdentity, boardPolicy, boardRows, boardVersion, clarificationAccess, containsLateRecord, currentProjection, detachBoard,
    exportCells, hasFrozenProjection, liveStatuses, projectBoard, scoreText, secondaryTemplate, validJuryReply, weightedScore,
} from './secondary-core';
import { verdict } from './verdict';
import { cleanQuery } from './url-safe';

export function guardEventForms(ctx: Context) {
    installBoardProtection(ctx);
    // Hydro handles CSRF and permission checks. Also bind a reply to the
    // current contest, even when a request is sent without our form marker.
    ctx.on('handler/before-operation/ContestClarification', async (h: Handler) => {
        const { operation } = h.request.body;
        const { tdoc } = h as Handler & { tdoc: any };
        if (!validJuryReply(operation, tdoc?.docId)) throw new ValidationError('operation');
        if (!h.user.own(tdoc)) h.checkPerm(PERM.PERM_EDIT_CONTEST);
        await h.limitRate('sitoj_jury', 60, 40, String(h.user._id));
        const { did } = h.args;
        if (!did) return;
        if (typeof did !== 'string' || !/^[a-f\d]{24}$/i.test(did)) throw new ValidationError('did');
        const doc = await ContestModel.getClarification(h.domain._id, new ObjectId(did));
        if (!doc || !validJuryReply(operation, tdoc.docId, doc)) throw new ValidationError('did');
    });
    ctx.on('handler/before-operation/ContestScoreboard', async (h: Handler) => {
        if (h.request.body.operation !== 'unlock') throw new ValidationError('operation');
        await h.limitRate('sitoj_unlock', 60, 5, String(h.user._id));
    });
}

async function replayBoard(h: Handler, t: any, body: any, privateInfo: boolean) {
    if (!['acm', 'oi', 'ioi', 'strictioi', 'ledo', 'homework'].includes(t.rule)) throw new Error();
    const rule = ContestModel.RULES[t.rule];
    const statuses = await ContestModel.getMultiStatus(h.domain._id, { docId: t.docId }).toArray();
    const { live, ordered } = liveStatuses(t, statuses, rule);
    // Hydro db.ranked consumes only toArray(). Feed the sorted in-memory
    // snapshot to the native renderer, retaining team and correction handling.
    const cursor = { toArray: async () => ordered } as Parameters<typeof rule.scoreboard>[4];
    const [rows, udict] = await rule.scoreboard({ isExport: false, showDisplayName: privateInfo },
        h.translate.bind(h), live, body.pdict, cursor);
    if (rows.length !== ordered.length + 1) throw new Error();
    if (t.rule === 'acm') {
        // The native first-accept lookup filters on the frozen accept count.
        // Rebuild the highlight using only the just-replayed cells instead.
        for (const [j, header] of rows[0].entries()) {
            if (header.type !== 'problem') continue;
            const accepted = rows.slice(1).map(row => row[j]).filter(c => c.score === 100 && c.raw);
            const first = accepted.reduce((min, c) => Math.min(min, +c.raw.getTimestamp()), Infinity);
            for (const cell of accepted) {
                cell.style = +cell.raw.getTimestamp() === first ? 'background-color: rgb(217, 240, 199);' : undefined;
            }
        }
    }
    body.tdoc = t;
    body.rows = rows;
    body.udict = udict;
}

// These hooks run outside the optional template switch, including classic,
// legacy, JSON, PJAX, and all view routes shared with homework.
function installBoardProtection(ctx: Context) {
    const requests = new WeakMap<Handler, { version: string; policy: ReturnType<typeof boardPolicy>; frozen: boolean }>();
    ctx.on('handler/error/ContestScoreboard', async (h: Handler) => { detachBoard(h.response); });
    ctx.on('handler/before/ContestScoreboard#get', async (h: Handler) => {
        const t = (h as Handler & { tdoc: any }).tdoc;
        try {
            const frozen = ContestModel.isLocked(t);
            const policy = boardPolicy(h.args.view ?? 'default', Types.Boolean[0](h.args.realtime),
                ContestModel.canViewHiddenScoreboard.call(h, t), h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO), frozen);
            requests.set(h, { version: boardVersion(t), policy, frozen });
            if (policy.projectDownload) h.args.view = 'default';
        } catch {
            detachBoard(h.response);
            throw new ContestScoreboardHiddenError(h.args.tid);
        }
        if (requests.get(h)!.policy.projectDownload) await h.limitRate('scoreboard_download', 60, 3);
    });
    ctx.on('handler/after/ContestScoreboard#get', async (h: Handler) => {
        const raw = detachBoard(h.response);
        let replaying = false;
        try {
            const state = requests.get(h);
            const t = (h as Handler & { tdoc: any }).tdoc;
            const current = await ContestModel.get(h.domain._id, t.docId);
            if (!state || !current || state.version !== boardVersion(current)
                || state.frozen !== ContestModel.isLocked(current)
                || !ContestModel.canShowScoreboard.call(h, current)) throw new Error();
            const { policy } = state;
            if (policy.realtime && !ContestModel.canViewHiddenScoreboard.call(h, current)) throw new Error();
            if (policy.realtime && state.frozen) {
                replaying = true;
                await replayBoard(h, current, raw.body, policy.privateInfo);
                replaying = false;
            }
            if (policy.view !== 'default' && !policy.projectDownload) {
                // Only an unfrozen, private-info-authorized native download reaches here.
                Object.assign(h.response, raw);
                return;
            }
            const assigned = t.rule === 'homework' && t.assign?.length
                ? new Set<number>([
                    ...(await UserModel.listGroup(h.domain._id, undefined, t.assign)).flatMap(g => g.uids),
                    // Hydro also treats a user's numeric ID as a personal group.
                    ...t.assign.filter(name => /^\d+$/.test(name)).map(Number),
                ])
                : undefined;
            let fresh = true;
            if (policy.locked && hasFrozenProjection(current.rule)) {
                const cursor = ContestModel.getMultiStatus(h.domain._id, { docId: current.docId });
                for await (const status of cursor) {
                    const expected = ContestModel.RULES[current.rule].stat(current, status.journal || []);
                    if (!currentProjection(status, expected)) { fresh = false; break; }
                }
            }
            const keys = SystemModel.get('session.keys');
            const mask = boardIdentity(h.domain._id, t.docId, Array.isArray(keys) ? keys[0] : keys);
            const team = (h as Handler & { team?: number }).team;
            const d = projectBoard(raw.body, { ...policy, uid: h.user._id, team }, assigned, fresh, mask);
            d.boardKey = mask(h.user._id);
            if (!policy.privateInfo) {
                if (d.tsdoc?.members) d.tsdoc = { ...d.tsdoc, members: d.tsdoc.members.map(mask) };
                if (d.tdoc.assign) d.tdoc = { ...d.tdoc, assign: d.tdoc.assign.filter(name => !/^\d+$/.test(name)) };
            }
            d.boardRealtime = policy.realtime;
            d.boardLocked = policy.locked;
            if (policy.projectDownload) {
                if (d.withheld) throw new Error();
                // Hydro's default group fetcher checks contest editing even on
                // homework. A homework teacher may have only homework rights.
                const roster = policy.privateInfo && t.rule === 'homework'
                    && (h.user.hasPerm(PERM.PERM_EDIT_HOMEWORK) || h.user.own(t, PERM.PERM_EDIT_HOMEWORK_SELF));
                const groups = roster ? await UserModel.listGroup(h.domain._id) : d.groups;
                const rows = exportCells(d.rows, policy.privateInfo ? { udict: d.udict, groups } : undefined,
                    { rule: t.rule, pdict: d.pdict });
                const file = policy.view === 'csv' ? boardCsv(rows)
                    : await h.renderHTML('contest_scoreboard_download_html.html', { rows, tdoc: t });
                h.binary(file, t.title + '.' + policy.view);
                return;
            }
            if (policy.restricted) {
                d.availableViews = Object.fromEntries(Object.entries(d.availableViews || {})
                    .filter(([id]) => ['default', 'csv', 'html'].includes(id)));
            }
            const modern = h.request.query.classic !== '1' && !h.session.legacy;
            // The upstream classic header hardcodes Ghost and drops realtime.
            // Keep the native table and page scripts, with the same checked export links.
            if (!modern && (policy.restricted || policy.realtime)) {
                scoreboard(h, d);
                raw.template = 'sitoj_scoreboard_classic.html';
            }
            if (!modern && !policy.privateInfo) {
                // Native user cells always render a profile link, even for an alias.
                d.rows = d.rows.map((row, i) => i ? row.map(cell => cell.type === 'user'
                    ? { type: 'string', value: cell.value } : cell) : row);
            }
            if (modern && h.args.pjax) scoreboard(h, d);
            Object.assign(h.response, { ...raw, body: d, pjax: modern ? 'partials/sj_scoreboard.html' : raw.pjax });
        } catch {
            detachBoard(h.response);
            if (replaying) {
                const error = new UserFacingError();
                error.msg = () => '暂时无法核对实时成绩，已暂停展示和导出。请关闭实时视图或稍后重试。';
                throw error;
            }
            throw new ContestScoreboardHiddenError(h.args.tid);
        }
    });
}

function scoreboard(h: Handler, d = h.response.body) {
    const { tdoc, rows, udict, availableViews, groups = [], withheld, boardLocked: locked } = d;
    const hw = tdoc.rule === 'homework';
    const privateInfo = h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
    const exports = Object.entries(availableViews || {}).filter(([id]) => id !== 'default'
        && (!locked || (!withheld && ['csv', 'html'].includes(id)))).map(([id, name]) => ({
        label: ['csv', 'html', 'ghost'].includes(id) ? id.toUpperCase() : h.translate(String(name)),
        href: h.url(hw ? 'homework_scoreboard_view' : 'contest_scoreboard_view', {
            tid: tdoc.docId, view: id,
            ...(d.boardRealtime && ['csv', 'html'].includes(id) ? { query: cleanQuery({ realtime: 1 }) } : {}),
        }),
    }));
    d.board = {
        locked, withheld, exports, privateInfo, frozen: ContestModel.isLocked(tdoc),
        key: d.boardKey,
        unlock: ContestModel.isLocked(tdoc) && ContestModel.isDone(tdoc) && h.user.own(tdoc),
        headers: withheld ? [] : (rows[0] || []).map(c => ({
            type: c.type, title: scoreText(c.value), pid: c.type === 'problem' ? c.raw : undefined,
        })),
        rows: withheld ? [] : boardRows(rows, udict, groups, {
            uid: h.user._id, team: (h as Handler & { team?: number }).team,
            all: h.user.own(tdoc) || ContestModel.canShowRecord.call(h, tdoc), privateInfo, locked,
        }),
    };
}

async function problemList(h: Handler) {
    const d = h.response.body;
    const { tdoc: t, event, pdict, psdict, canViewRecord } = d;
    let stats = {};
    // The problem-list projection contains no contest totals. Only use the
    // permitted scoreboard, never global problem counts or raw submissions.
    if (event.score && h.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD)
        && (!event.locked || hasFrozenProjection(t.rule))) {
        try {
            const [, rows, , totals] = await ContestModel.getScoreboard.call(h, h.domain._id, t.docId, {
                isExport: false, showDisplayName: false, ...(event.locked ? { lockAt: t.lockAt } : {}),
            });
            if (!event.locked || !containsLateRecord(rows, t.lockAt)) stats = totals;
        } catch (error) { console.warn('[sitoj-theme] contest statistics unavailable', error); }
    }
    d.tasks = t.pids.map(pid => {
        const status = psdict?.[pid];
        const visible = canViewRecord && status?.rid && d.rdict[status.rid];
        const verdictCode = t.rule === 'strictioi' && visible?.status != null ? status.status : visible?.status;
        const correction = canViewRecord && d.correction?.[pid];
        return {
            pid, title: pdict[pid]?.title, accepted: verdictCode === 1,
            state: !status?.rid ? '未尝试' : verdictCode != null ? verdict(verdictCode) : '已提交',
            max: d.showScore ? t.score?.[pid] ?? 100 : undefined,
            score: canViewRecord && status?.rid ? weightedScore(t.rule, t.score?.[pid], status, visible) : undefined,
            rid: visible?._id, correction: correction?.rid,
            totals: stats[pid] && [stats[pid].nAccept, stats[pid].nSubmit],
            config: pdict[pid]?.config,
        };
    });
    d.recent = canViewRecord ? (d.rdocs || []).map(r => ({
        rid: r._id, title: pdict[r.pid]?.title, state: r.status == null ? '已提交' : verdict(r.status),
        lang: r.lang, user: d.udict[r.uid]?.uname,
    })) : [];
}

export async function secondaryPage(h: Handler, page: string) {
    const d = h.response.body;
    const template = secondaryTemplate(page, d?.category);
    if (!template || !d) return;
    if (page === 'contest_problemlist.html' || page === 'contest_clarification.html') {
        if (!d.event) return;
        d.questions = clarificationAccess(page === 'contest_clarification.html', d.event.teacher,
            !!d.tsdoc?.attend, d.event.active);
        if (page === 'contest_problemlist.html') await problemList(h);
    }
    if (template === 'sitoj_scoreboard.html') {
        if (!d.event) return;
        scoreboard(h);
    }
    // Keep Hydro page names for native avatar, security, comment and vote scripts.
    d.page_name ||= page.split('.')[0];
    h.response.template = template;
}
