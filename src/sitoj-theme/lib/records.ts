import { ContestModel, DomainModel, PERM, PRIV, type Handler } from 'hydrooj';
import { scopeFor, canSeeEventCode, canReviewCode } from './sharing';
import { verdicts } from './verdict';

// The list and the in-editor history offer the same actions. This only builds
// links. The detail handler rechecks the current policy on each request.
export async function readableRecords(h: Handler) {
    const d = h.response.body;
    const { tdoc: t, rdocs, all, allDomain } = d;
    const mixed = !!(all || allDomain);
    const shared = !mixed && h.user.hasPriv(PRIV.PRIV_USER_PROFILE) && scopeFor(h, t).open && h.user.hasPerm(PERM.PERM_VIEW_RECORD)
        && (!t || canSeeEventCode(h, t));
    const teacher = canReviewCode(h, t, mixed);
    const id = h.domain._id;
    const uid = h.user._id;
    const publicPractice = !t && id === 'system';
    const members = shared && !publicPractice
        ? new Set((await DomainModel.getMultiUserInDomain(id, { join: true, uid: { $in: [uid, ...rdocs.map(r => r.uid)] } })
            .project({ uid: 1 }).toArray()).map(m => m.uid)) : new Set<number>();
    return rdocs.filter(r => {
        if (r.contest && String(r.contest).startsWith('0'.repeat(23))) return uid === r.uid;
        if (mixed && r.domainId !== id) return false;
        if (!d.pdict?.[r.pid]?.docId && !t) return false;
        if (uid === r.uid || teacher) return true;
        return shared && !r.hackTarget && !r.files?.code
            && (publicPractice || (members.has(uid) && members.has(r.uid)));
    }).map(r => String(r._id));
}

export async function recordsPage(h: Handler) {
    const d = h.response.body;
    const { tdoc: t, rdocs, page, all, allDomain, filterTid, filterUidOrName, filterPid, filterStatus, filterLang } = d;
    const scope = scopeFor(h, t);
    const mixed = all || allDomain;
    const id = h.domain._id;
    const uid = h.user._id;
    const publicPractice = !t && id === 'system';
    const allowed = await readableRecords(h);
    const course = t && (t.rule === 'homework' ? '作业' : '比赛');
    const params = {
        ...(filterTid ? { tid: String(filterTid) } : {}),
        ...(filterUidOrName ? { uidOrName: String(filterUidOrName) } : {}),
        ...(filterPid ? { pid: String(filterPid) } : {}),
        ...(all ? { all: '1' } : {}), ...(allDomain ? { allDomain: '1' } : {}),
    };
    const href = (p: number) => h.url('record_main', { query: {
        ...params, page: p, ...(filterLang ? { lang: filterLang } : {}),
        ...(typeof filterStatus === 'number' ? { status: filterStatus } : {}),
    } });
    const canSeeAll = !t || ContestModel.canShowRecord.call(h, t, true);
    const reset = h.url('record_main', { query: t ? { tid: t.docId, ...(canSeeAll ? {} : { uidOrName: uid }) } : {} });
    const source = mixed ? '全部来源' : t ? course + ' · ' + t.title : publicPractice ? '公开练习' : '团队练习 · ' + h.domain.name;
    h.UiContext.sit.log = { allowed, source, mixed };
    h.UiContext.socketUrl = 'd/' + encodeURIComponent(id) + '/record-conn?' + new URLSearchParams(params).toString();
    h.UiContext.rids = rdocs.map(r => String(r._id));
    Object.assign(d, {
        page_name: 'record_main', source, reset, verdicts, scope: !mixed && scope.label,
        previous: page > 1 && href(page - 1),
        next: rdocs.length >= h.ctx.setting.get('pagination.record') && href(page + 1),
        back: t && h.url(t.rule === 'homework' ? 'homework_detail' : 'contest_detail', { tid: t.docId }),
    });
    h.response.template = 'sitoj_records.html';
}
