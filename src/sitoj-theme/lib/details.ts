import { type Handler, PERM, ProblemModel, SettingModel } from 'hydrooj';
import { distributions } from './statistics';
import { cleanQuery } from './url-safe';

export function statisticsPage(h: Handler) {
    const { pdoc, rsdocs, page, pcount, rscount, sort, direction, udict } = h.response.body;
    const lang = String(h.request.query.lang || '');
    const langs = Object.entries(SettingModel.langs).filter(([id, opt]) => !opt.disabled || id === lang)
        .map(([id, opt]) => ({ id, label: opt.display || id }));
    const link = (n: number) => h.url('problem_statistics', { pid: pdoc.docId, query: cleanQuery({
        page: n, sort, direction, ...(lang ? { lang } : {}),
    }) });
    const detail = h.user.hasPerm(PERM.PERM_VIEW_RECORD);
    const rows = rsdocs.map(r => ({
        ...r, user: udict[r.uid]?.uname || '用户 ' + r.uid,
        profile: h.url('user_detail', { uid: r.uid }), language: SettingModel.langs[r.lang]?.display || r.lang,
        href: detail && h.url('record_detail', { rid: r._id }),
    }));
    h.response.body = {
        page_name: 'sitoj_statistics', ...distributions(pdoc.stats), page, pcount, rscount,
        sort, direction, langs, lang, rows,
        unique: h.ctx.setting.get('record.statMode') === 'unique',
        filters: { time: '运行时间', memory: '内存占用', length: '代码长度', date: '提交时间' },
        previous: page > 1 && link(page - 1), next: page < pcount && link(page + 1),
        records: detail && h.url('record_main', { query: cleanQuery({ pid: pdoc.docId }) }),
    };
    h.response.template = 'sitoj_statistics.html';
}

// Other accounts have a team-scoped public page. Never reuse the owner's
// cross-team calendar, assigned tasks or private contact fields here.
export function publicProfile(h: Handler) {
    const { udoc, pdocs, psdocs, pdict } = h.response.body;
    const visible = pdocs.filter(p => p.docId && !p.hidden && ProblemModel.canViewBy(p, h.user));
    const topics = new Map<string, number>();
    for (const p of visible) for (const tag of p.tag || []) topics.set(tag, (topics.get(tag) || 0) + 1);
    const tags = [...topics].sort((a, b) => b[1] - a[1]).slice(0, 12)
        .map(([label, n]) => ({ label, n, href: h.url('problem_main', { query: cleanQuery({ topic: label }) }) }));
    const solutions = (psdocs || []).filter(s => pdict?.[s.parentId] && !pdict[s.parentId].hidden
        && ProblemModel.canViewBy(pdict[s.parentId], h.user)).map(s => ({
        title: pdict[s.parentId].title, href: h.url('problem_solution_detail', { pid: s.parentId, sid: s._id }),
    }));
    const pages = Math.max(Math.ceil(visible.length / 24), 1);
    const page = Math.min(pages, Math.max(1, Math.floor(Number(h.request.query.page)) || 1));
    const link = (n: number) => h.url('user_detail', { uid: udoc._id, query: cleanQuery({ page: n, view: 'public' }) });
    const problems = visible.slice((page - 1) * 24, page * 24).map(p => ({
        code: p.pid || 'P' + p.docId, title: p.title, href: h.url('problem_detail', { pid: p.docId }),
    }));
    h.response.body = {
        page_name: 'sitoj_public', name: udoc.uname, bio: udoc.bio, uid: udoc._id,
        display: h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO) && udoc.displayName,
        count: visible.length, tags, problems, solutions, page, pages,
        previous: page > 1 && link(page - 1), next: page < pages && link(page + 1),
        records: h.user.hasPerm(PERM.PERM_VIEW_RECORD) && h.url('record_main', { query: cleanQuery({ uidOrName: udoc._id }) }),
    };
    h.response.template = 'sitoj_public.html';
}
