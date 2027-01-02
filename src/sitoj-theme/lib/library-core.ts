/**
 * 题库全量标签统计、难度分层映射与轻量域级缓存纯逻辑。
 */

export interface DifficultyTier {
    id: string;
    label: string;
    rangeLabel: string;
    min: number;
    max: number;
}

export const DIFFICULTY_TIERS: readonly DifficultyTier[] = [
    { id: 'intro', label: '入门', rangeLabel: '1–2', min: 1, max: 2 },
    { id: 'basic', label: '基础', rangeLabel: '3–4', min: 3, max: 4 },
    { id: 'intermediate', label: '进阶', rangeLabel: '5–6', min: 5, max: 6 },
    { id: 'advanced', label: '提高', rangeLabel: '7–8', min: 7, max: 8 },
    { id: 'challenge', label: '挑战', rangeLabel: '9–10', min: 9, max: 10 },
    { id: 'unrated', label: '未定级', rangeLabel: '0', min: 0, max: 0 },
] as const;

export interface TopicStat {
    tag: string;
    count: number;
}

export type DifficultyQueryCondition =
    | number
    | { $in: Array<number | undefined | null> }
    | { $gte: number; $lte: number };

/**
 * 将 URL 中的 level 参数解析为 MongoDB 查询条件。
 * 兼容新分层键（intro / basic / intermediate / advanced / challenge / unrated）以及原有 0~10 数值。
 */
export function parseDifficultyFilter(rawLevel: unknown): DifficultyQueryCondition | null {
    const token = typeof rawLevel === 'string' ? rawLevel.trim().toLowerCase() : '';
    if (!token) return null;

    if (/^(?:[0-9]|10)$/.test(token)) {
        const n = Number(token);
        return n === 0 ? { $in: [0, undefined, null] } : n;
    }

    const tier = DIFFICULTY_TIERS.find((t) => t.id === token);
    if (!tier) return null;
    if (tier.id === 'unrated') {
        return { $in: [0, undefined, null] };
    }
    return { $gte: tier.min, $lte: tier.max };
}

/**
 * 将 0~10 数值难度转为学生易读的分层文案与样式等级。
 */
export function describeDifficulty(difficulty?: number | null): { tierId: string; label: string; shortLabel: string } {
    const n = typeof difficulty === 'number' && Number.isFinite(difficulty) ? Math.round(difficulty) : 0;
    if (n <= 0) return { tierId: 'unrated', label: '未定级', shortLabel: '未定级' };
    const clamped = Math.max(1, Math.min(10, n));
    const tier = DIFFICULTY_TIERS.find((t) => t.min > 0 && clamped >= t.min && clamped <= t.max) || DIFFICULTY_TIERS[0];
    return {
        tierId: tier.id,
        label: `${tier.label} · ${clamped}`,
        shortLabel: tier.label,
    };
}

/**
 * 从域内全量可见题目的 tag 数组聚合知识点频次（按题数降序，同频按中文/字母升序）。
 */
export function aggregateDomainTags(problemTagLists: Array<string[] | undefined | null>): TopicStat[] {
    const counts = new Map<string, number>();
    for (const list of problemTagLists) {
        if (!Array.isArray(list)) continue;
        const uniqueInProblem = new Set<string>();
        for (const raw of list) {
            if (typeof raw !== 'string') continue;
            const tag = raw.trim();
            if (!tag || uniqueInProblem.has(tag)) continue;
            uniqueInProblem.add(tag);
            counts.set(tag, (counts.get(tag) || 0) + 1);
        }
    }
    return Array.from(counts.entries())
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
}

export class DomainTagCache {
    private readonly store = new Map<string, { expires: number; tags: TopicStat[] }>();
    private readonly ttlMs: number;
    private readonly maxEntries: number;

    constructor(ttlMs = 300_000, maxEntries = 64) {
        this.ttlMs = ttlMs;
        this.maxEntries = maxEntries;
    }

    get(domainId: string, now = Date.now()): TopicStat[] | null {
        const hit = this.store.get(domainId);
        if (!hit) return null;
        if (hit.expires <= now) {
            this.store.delete(domainId);
            return null;
        }
        return hit.tags;
    }

    set(domainId: string, tags: TopicStat[], now = Date.now()): void {
        if (this.store.has(domainId)) {
            this.store.delete(domainId);
        } else if (this.store.size >= this.maxEntries) {
            const oldest = this.store.keys().next().value;
            if (oldest !== undefined) this.store.delete(oldest);
        }
        this.store.set(domainId, { expires: now + this.ttlMs, tags });
    }

    invalidate(domainId?: string): void {
        if (!domainId) {
            this.store.clear();
            return;
        }
        this.store.delete(domainId);
    }
}
