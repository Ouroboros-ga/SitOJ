import { PERM, ProblemModel, STATUS, type Handler } from 'hydrooj';
import {
    aggregateDomainTags, describeDifficulty, DIFFICULTY_TIERS, DomainTagCache, type TopicStat,
} from './library-core';
import { cleanQuery } from './url-safe';

const tagCache = new DomainTagCache(300_000, 64);

export function invalidateLibraryTagCache(domainId?: string) {
    tagCache.invalidate(domainId);
}

export async function loadDomainTopicsById(domainId: string): Promise<TopicStat[]> {
    const cached = tagCache.get(domainId);
    if (cached) return cached;

    const docs = await ProblemModel.getMulti(domainId, { hidden: { $ne: true } }, ['tag']).toArray();
    const stats = aggregateDomainTags(docs.map((p: { tag?: string[] }) => p.tag));
    tagCache.set(domainId, stats);
    return stats;
}

async function loadDomainTopics(h: Handler): Promise<TopicStat[]> {
    return loadDomainTopicsById(h.domain._id);
}

export async function libraryPage(h: Handler) {
    const d = h.response.body;
    if (!d.pdocs || h.request.query.advanced === '1') return;
    const params = h.request.query;
    const own = (value: unknown) => typeof value === 'string' ? value.trim() : '';
    const query = {
        keyword: own(params.keyword), topic: own(params.topic), level: own(params.level),
        state: own(params.state), star: params.star === '1' ? '1' : '', sort: d.sort,
    };
    const manage = !!h.UiContext.sit.faculty;
    // Honor Hydro category links while keeping old search expressions editable.
    const extra = (d.qs || '').replace(/(?:^|\s)difficulty:(\d+)\b/, (_, n) => { query.level ||= n; return ''; })
        .replace(/(?:^|\s)category:([^\s]+)/, (_, tag) => { query.topic ||= tag; return ''; }).trim();
    query.keyword ||= extra;
    const url = (patch: Record<string, unknown>) => h.url('problem_main', {
        query: cleanQuery({ ...(manage ? { manage: 1 } : {}), ...patch }, { omitEmpty: true }),
    });
    const clean = Object.fromEntries(Object.entries(query).filter(([, v]) => !!v));

    const domainTopics = await loadDomainTopics(h).catch(() => {
        const fallback = new Map<string, number>();
        for (const p of d.pdocs) {
            for (const text of p.tag || []) fallback.set(text, (fallback.get(text) || 0) + 1);
        }
        return Array.from(fallback.entries()).map(([tag, count]) => ({ tag, count }));
    });

    const items = d.pdocs.map((p: {
        docId: number;
        pid?: string;
        title: string;
        hidden?: boolean;
        difficulty?: number;
        tag?: string[];
        nAccept?: number;
        nSubmit?: number;
        owner?: number;
        maintainer?: number[];
    }) => {
        const status = d.psdict?.[p.docId];
        const pid = p.pid || p.docId;
        const canEdit = manage && (h.user.own(p, PERM.PERM_EDIT_PROBLEM_SELF) || h.user.hasPerm(PERM.PERM_EDIT_PROBLEM));
        const passed = status?.status === STATUS.STATUS_ACCEPTED;
        const diff = describeDifficulty(p.difficulty);
        const tags = (p.tag || []).map((text: string) => ({
            text,
            href: url({ ...clean, topic: text, page: undefined }),
        }));
        return {
            pid, title: p.title, hidden: p.hidden, difficulty: p.difficulty,
            difficultyLabel: diff.label, difficultyTier: diff.tierId,
            tags, star: !!status?.star,
            state: passed ? '已通过' : status?.status ? '未通过' : '未尝试',
            accepted: p.nAccept || 0, submissions: p.nSubmit || 0,
            href: h.url('problem_detail', { pid }), edit: canEdit && h.url('problem_edit', { pid }),
            files: canEdit && h.url('problem_files', { pid }),
            assign: manage && h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) &&
                h.url('homework_create', { query: cleanQuery({ sitoj_pids: p.docId }) }),
        };
    });

    const quickTopics = domainTopics.slice(0, 12).map((t) => ({
        tag: t.tag,
        count: t.count,
        active: query.topic === t.tag,
        href: url({ ...clean, topic: query.topic === t.tag ? undefined : t.tag, page: undefined }),
    }));

    const quickTiers = DIFFICULTY_TIERS.map((tier) => ({
        ...tier,
        active: query.level === tier.id,
        href: url({ ...clean, level: query.level === tier.id ? undefined : tier.id, page: undefined }),
    }));

    const hasFilters = Boolean(query.keyword || query.topic || query.level || query.state || query.star);

    h.response.body = {
        page_name: 'sitoj_library', items, query, manage, count: d.pcount, page: d.page, pages: d.ppcount,
        reset: url({}), hasFilters,
        topics: domainTopics.map((t) => t.tag),
        topicStats: domainTopics,
        quickTopics,
        difficultyTiers: quickTiers,
        advanced: url({ advanced: 1 }),
        previous: d.page > 1 && url({ ...clean, page: d.page - 1 }),
        next: d.page < d.ppcount && url({ ...clean, page: d.page + 1 }),
        states: [['', '全部状态'], ['new', '未尝试'], ['wrong', '错题本'], ['passed', '已通过']]
            .map(([id, label]) => ({ id, label, href: url({ ...clean, state: id, page: undefined }) })),
    };
    h.response.template = 'sitoj_library.html';
}
