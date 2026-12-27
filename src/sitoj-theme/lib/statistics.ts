import { verdict } from './verdict';

const codes = { AC: 1, WA: 2, TLE: 3, MLE: 4, OLE: 5, RE: 6, CE: 7, SE: 8, HK: 11, IGN: 30, FE: 31 };

/** Hydro stores one result and one score bucket per evaluated submission. */
export function distributions(stats: Record<string, number> = {}) {
    const results: { label: string; count: number; pass: boolean }[] = [];
    const scores = [
        { label: '0 分', count: 0 }, { label: '1–39 分', count: 0 },
        { label: '40–59 分', count: 0 }, { label: '60–79 分', count: 0 },
        { label: '80–99 分', count: 0 }, { label: '100 分', count: 0 },
    ];
    for (const [key, count] of Object.entries(stats || {})) {
        if (!Number.isSafeInteger(count) || count < 1) continue;
        if (Object.hasOwn(codes, key)) {
            results.push({ label: verdict(codes[key as keyof typeof codes]), count, pass: key === 'AC' });
        } else if (/^s(\d{1,2}|100)$/.test(key)) {
            const n = Number(key.slice(1));
            scores[!n ? 0 : n < 40 ? 1 : n < 60 ? 2 : n < 80 ? 3 : n < 100 ? 4 : 5].count += count;
        }
    }
    results.sort((a, b) => +b.pass - +a.pass || b.count - a.count);
    return {
        results, scores, total: results.reduce((n, row) => n + row.count, 0),
        scored: scores.reduce((n, row) => n + row.count, 0),
    };
}
