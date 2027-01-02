/**
 * 首页练习日历、待办任务与排行榜的性能止血纯逻辑：
 * - 轻量有界 TTL 缓存（支持按用户 / 按团队定向失效与并发合并）
 * - activity() 时间窗收窄（避免全历史无界扫描，同时覆盖当年日历与跨年连续天数）
 * - leaderboard() 稳定域级缓存键与内存集合过滤（彻底消除 500+ pid 拼入 $in 和缓存 key）
 */

import { calendar, DAY, dayStart, type RankEntry } from './practice';

interface CacheEntry<T> {
    expires: number;
    meta: Record<string, string | number>;
    value: Promise<T>;
}

export class BoundedAsyncCache<T> {
    private readonly map = new Map<string, CacheEntry<T>>();
    private readonly maxSize: number;
    private readonly defaultTtlMs: number;

    constructor(maxSize = 128, defaultTtlMs = 30_000) {
        this.maxSize = maxSize;
        this.defaultTtlMs = defaultTtlMs;
    }

    getOrLoad(
        key: string,
        meta: Record<string, string | number>,
        loader: () => Promise<T>,
        now = Date.now(),
        ttlMs = this.defaultTtlMs,
    ): Promise<T> {
        const hit = this.map.get(key);
        if (hit && hit.expires > now) {
            return hit.value;
        }
        if (hit) this.map.delete(key);

        if (this.map.size >= this.maxSize) {
            const oldest = this.map.keys().next().value;
            if (oldest !== undefined) this.map.delete(oldest);
        }

        const pending = Promise.resolve().then(loader);
        pending.catch(() => {
            if (this.map.get(key)?.value === pending) this.map.delete(key);
        });
        this.map.set(key, { expires: now + ttlMs, meta, value: pending });
        return pending;
    }

    invalidateWhere(predicate: (meta: Record<string, string | number>, key: string) => boolean): number {
        let removed = 0;
        for (const [key, entry] of this.map) {
            if (predicate(entry.meta, key)) {
                this.map.delete(key);
                removed += 1;
            }
        }
        return removed;
    }

    clear(): void {
        this.map.clear();
    }

    get size(): number {
        return this.map.size;
    }
}

/**
 * 计算 activity() MongoDB _id 下界时间戳（毫秒）：
 * - 首页/本年视图：覆盖本年 1 月 1 日与近 365 天中更早者（保障全年日历 + 跨年连续练习天数），消除全历史无界扫描；
 * - 历史年度查看：覆盖所选年度 1 月 1 日起至年底及前后缓冲，避免拉取不相关的其他年份。
 */
export function computeActivityWindowStart(now: number, selected?: string): number {
    const { today, focus } = calendar(now, selected);
    const todayStart = dayStart(today);
    const rolling365 = todayStart - 365 * DAY;
    const focusYearStart = dayStart(`${focus.slice(0, 4)}-01-01`);
    // 取两者更早值并留 1 天北京时间时区余量；若查看更早历史年份，则以所选年初为界
    return Math.min(rolling365, focusYearStart) - DAY;
}

/**
 * 生成排行榜稳定域级缓存键（不再拼接 500+ pid 列表）。
 */
export function buildLeaderboardCacheKey(domainId: string, period: 'week' | 'month' | 'all', startMs: number): string {
    return `${domainId}:${period}:${startMs}`;
}

export interface ProblemActivityRow {
    uid: number;
    pid: number;
    lastMs: number;
    firstAcMs: number | null;
}

/**
 * 将域级 (uid, pid) 聚合行按当前可见题目集合与（非 system 域的）成员集合汇总为榜单统计。
 * 彻底消除 500+ pid 与成员 uid 拼入 MongoDB $in 查询与缓存键的性能瓶颈。
 */
export function tallyLeaderboardRows(
    rows: ProblemActivityRow[],
    visiblePids: Set<number>,
    memberUids: Set<number> | null,
    startMs: number,
): RankEntry[] {
    const byUser = new Map<number, { tried: number; passed: number }>();
    for (const row of rows) {
        if (!visiblePids.has(row.pid)) continue;
        if (memberUids && !memberUids.has(row.uid)) continue;
        if (row.lastMs < startMs) continue;
        let bucket = byUser.get(row.uid);
        if (!bucket) {
            bucket = { tried: 0, passed: 0 };
            byUser.set(row.uid, bucket);
        }
        bucket.tried += 1;
        if (row.firstAcMs !== null && row.firstAcMs >= startMs) {
            bucket.passed += 1;
        }
    }
    return Array.from(byUser.entries()).map(([uid, counts]) => ({
        uid,
        tried: counts.tried,
        passed: counts.passed,
    }));
}
