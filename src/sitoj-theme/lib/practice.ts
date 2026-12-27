// 北京时间日期采用 ISO 文本，浏览器本地时区不参与分组。
export const DAY = 86_400_000;
export function dateKey(time: number) {
    return new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
}
export function dayStart(key: string) {
    return Date.parse(key + 'T00:00:00+08:00');
}
export function calendar(now: number, selected?: string) {
    const today = dateKey(now);
    const focus = selected && /^\d{4}-\d\d-\d\d$/.test(selected) && selected <= today
        && Number.isFinite(dayStart(selected)) && dateKey(dayStart(selected)) === selected
        && selected >= '2000-01-01' ? selected : today;
    const start = dayStart(focus.slice(0, 4) + '-01-01');
    const stop = Math.min(dayStart(today) + DAY, dayStart((Number(focus.slice(0, 4)) + 1) + '-01-01'));
    const monday = dayStart(today) - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
    const dates: string[] = [];
    for (let t = start; t < stop; t += DAY) dates.push(dateKey(t));
    return { today, focus, dates, week: dateKey(monday), month: today.slice(0, 7) + '-01' };
}

export interface Attempt {
    date: string;
    key: string;
    count: number;
    accepted: boolean;
    title: string;
    href: string;
    source?: string;
}

export function summarize(attempts: Attempt[], now: number, selected?: string) {
    const { today, focus, dates, week } = calendar(now, selected);
    const first = new Map<string, string>();
    const byDate = new Map<string, Map<string, Attempt>>();
    const origins = new Map<string, Map<string, string>>();
    for (const item of attempts) {
        if (item.date > today) continue;
        if (item.date === focus && item.source && item.href) {
            const links = origins.get(item.key) || new Map<string, string>();
            links.set(item.href, item.source);
            origins.set(item.key, links);
        }
        if (item.accepted && (!first.has(item.key) || first.get(item.key)! > item.date)) {
            first.set(item.key, item.date);
        }
        const day = byDate.get(item.date) ?? new Map<string, Attempt>();
        const prev = day.get(item.key);
        day.set(item.key, { ...item, accepted: item.accepted || !!prev?.accepted, count: (prev?.count ?? 0) + item.count });
        byDate.set(item.date, day);
    }
    const totals = new Set<string>();
    for (const [date, entries] of byDate) {
        if (date >= week) for (const key of entries.keys()) totals.add(key);
    }
    const days = dates.map((date) => {
        const items = Array.from(byDate.get(date)?.values() || []);
        return {
            date, tried: items.length, passed: items.filter((item) => first.get(item.key) === date).length,
            count: items.reduce((sum, item) => sum + item.count, 0),
        };
    });
    let streak = 0;
    while (byDate.has(dateKey(dayStart(today) - streak * DAY))) streak++;
    return {
        today, focus, active: days.filter((d) => d.tried).length, days, streak,
        tried: totals.size, passed: [...first.values()].filter((d) => d >= week).length,
        current: days.find((d) => d.date === focus)!,
        detail: [...(byDate.get(focus)?.values() ?? [])].map((item) => ({
            ...item,
            origins: Array.from(origins.get(item.key) || [], ([href, label]) => ({ href, label })),
            state: first.get(item.key) === focus ? '首次通过' : first.has(item.key) && first.get(item.key)! < focus ? '已通过' : '未通过',
        })),
    };
}

export interface RankEntry { uid: number; tried: number; passed: number }
export function rank(rows: RankEntry[], metric: 'passed' | 'tried') {
    let place = 0;
    const sorted = rows.filter((r) => r[metric] > 0).sort((a, b) => b[metric] - a[metric] || a.uid - b.uid);
    return sorted.map((row, i) => {
        if (!i || sorted[i - 1][metric] !== row[metric]) place = i + 1;
        return { ...row, place };
    });
}

export interface Sharing {
    enabled: boolean;
    homework: boolean;
    contest: boolean;
}
export type Source = 'public' | 'team' | 'homework' | 'contest';
export function readSharing(value?: Partial<Sharing>): Sharing {
    return { enabled: value?.enabled === true, homework: value?.homework === true, contest: value?.contest === true };
}

export function codeScope(source: Source, policy: Sharing, ended = false, extension = false) {
    if (source === 'public') return { label: '全校登录用户可见', open: true };
    if (!policy.enabled || (source !== 'team' && !policy[source])) {
        return { label: source === 'contest' ? '仅本人和裁判可见' : '仅本人和授权教师可见', open: false };
    }
    if (source === 'team' || ended) return { label: '仅本团队可见', open: true };
    const deadline = source === 'contest' ? '比赛结束' : extension ? '补交截止' : '作业截止';
    return { label: deadline + '后本团队可见', open: false };
}

export function safeSource(domain: string, event?: { rule: string }): Source {
    if (event) return event.rule === 'homework' ? 'homework' : 'contest';
    return domain === 'system' ? 'public' : 'team';
}
