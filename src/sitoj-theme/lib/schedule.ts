function parseLocal(local: string) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return NaN;
    const time = Date.parse(local + 'Z');
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 16) !== local) return NaN;
    return time;
}

/** Add time to a wall-clock value without applying the browser's own time zone. */
export function shiftTime(local: string, hours: number) {
    const date = new Date(parseLocal(local) + hours * 3600000);
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() <= 9999
        ? date.toISOString().slice(0, 16).replace('T', ' ') : '';
}

/** Hydro uses the largest matching hour threshold, not a succession of discounts. */
export function penaltySchedule(raw: string) {
    const entries = new Map<number, number>();
    for (const line of raw.trim().split(/\r?\n/)) {
        if (!line.trim()) continue;
        const row = /^\s*(['"]?)(\d+(?:\.\d+)?)\1\s*[:：]\s*(\d*\.?\d+)\s*$/.exec(line);
        if (!row || !Number.isFinite(+row[2]) || +row[3] > 1 || entries.has(+row[2])) return null;
        entries.set(+row[2], +row[3]);
    }
    if (!entries.size) return null;
    return Array.from(entries).sort(([a], [b]) => a - b)
        .map(([hours, rate]) => `${hours}: ${rate}`).join('\n');
}

export function scheduleError(start: string, due: string, days: number) {
    if (!Number.isFinite(parseLocal(start)) || !Number.isFinite(parseLocal(due))) return '请填写有效的开始时间和作业截止时间。';
    if (due <= start) return '截止时间须晚于开始时间。';
    if (!Number.isInteger(days) || days < 0 || !shiftTime(due, days * 24)) return '补交天数须为非负整数。';
    return '';
}
