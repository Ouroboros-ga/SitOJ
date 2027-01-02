import { ContestModel, type Context, type Handler, ObjectId, PERM, ValidationError } from 'hydrooj';
import { boardRows, clarificationAccess, containsLateRecord, hasFrozenProjection, scoreText, secondaryTemplate } from './secondary-core';
import { verdict } from './verdict';

export function guardEventForms(ctx: Context) {
    // Hydro handles CSRF and permission checks. Also bind a reply to the
    // current contest, even when a request is sent without our form marker.
    ctx.on('handler/before-operation/ContestClarification', async (h: Handler) => {
        if (h.args.operation !== 'clarification') return;
        await h.limitRate('sitoj_jury', 60, 40, String(h.user._id));
        const { did, tid } = h.args;
        if (!did) return;
        if (typeof did !== 'string' || !/^[a-f\d]{24}$/i.test(did)) throw new ValidationError('did');
        const doc = await ContestModel.getClarification(h.domain._id, new ObjectId(did));
        if (!doc?.owner || String(doc.parentId) !== String(tid)) throw new ValidationError('did');
    });
    ctx.on('handler/before-operation/ContestScoreboard', async (h: Handler) => {
        if (h.args.operation === 'unlock') await h.limitRate('sitoj_unlock', 60, 5, String(h.user._id));
    });
}

function scoreboard(h: Handler) {
    const d = h.response.body;
    const { tdoc, event, rows, udict, availableViews, groups = [] } = d;
    const canViewHidden = ContestModel.canViewHiddenScoreboard.call(h, tdoc);
    const realtime = canViewHidden && ['true', '1', 'on'].includes(h.request.query.realtime);
    const locked = event.locked && !realtime;
    const withheld = locked && (!hasFrozenProjection(tdoc.rule) || containsLateRecord(rows, tdoc.lockAt));
    const privateInfo = h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
    const exports = Object.entries(availableViews || {}).filter(([id]) => id !== 'default'
        && (!locked || (!withheld && ['csv', 'html'].includes(id)))).map(([id, name]) => ({
        label: ['csv', 'html', 'ghost'].includes(id) ? id.toUpperCase() : h.translate(String(name)),
        href: h.url(event.hw ? 'homework_scoreboard_view' : 'contest_scoreboard_view', { tid: tdoc.docId, view: id }),
    }));
    d.board = {
        locked, withheld, exports, privateInfo,
        unlock: event.locked && event.ended && h.user.own(tdoc),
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
            const [, , , totals] = await ContestModel.getScoreboard.call(h, h.domain._id, t.docId, {
                isExport: false, showDisplayName: false, ...(event.locked ? { lockAt: t.lockAt } : {}),
            });
            stats = totals;
        } catch (error) { console.warn('[sitoj-theme] contest statistics unavailable', error); }
    }
    d.tasks = t.pids.map(pid => {
        const status = psdict?.[pid];
        const visible = canViewRecord && status?.rid && d.rdict[status.rid];
        const correction = canViewRecord && d.correction?.[pid];
        return {
            pid, title: pdict[pid]?.title, accepted: visible?.status === 1,
            state: !status?.rid ? '未尝试' : visible?.status != null ? verdict(visible.status) : '已提交',
            max: d.showScore ? t.score?.[pid] ?? 100 : undefined,
            score: visible?.score != null ? status.penaltyScore ?? (t.score?.[pid] ?? 100) * visible.score / 100 : undefined,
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
