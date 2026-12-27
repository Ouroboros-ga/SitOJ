import { serializeCsv } from './csv';

export interface GradeUser {
    uid: number;
    uname: string;
    studentId?: string;
    displayName?: string;
    groups: string[];
}

export interface ContestScoreEntry {
    uid: number;
    submitted?: boolean;
    completed?: number;
    score?: number;
    penaltyScore?: number;
    accept?: number;
}

export interface ContestSelection {
    contest: {
        id: string;
        title: string;
        rule: string;
        assign?: string[];
    };
    weight: number;
    statuses: ContestScoreEntry[];
}

export interface AggregateGradesInput {
    users: GradeUser[];
    selected: ContestSelection[];
    filterGroup?: string;
    roundDigits?: number;
    markUnsubmitted?: boolean;
}

export interface AggregateGradesResult {
    headers: string[];
    rows: Array<Array<string | number>>;
    csvContent: string;
    totalUsers: number;
    userIds: number[];
}

/**
 * 按 Hydro 赛制规则提取单场作业/比赛的有效成绩。
 */
export function extractContestScore(rule: string, entry?: ContestScoreEntry): number {
    if (!entry) return 0;
    if (rule === 'homework') {
        const raw = entry.penaltyScore ?? entry.score ?? 0;
        return Number.isFinite(raw) ? raw : 0;
    }
    if (rule === 'acm') {
        const raw = entry.accept ?? 0;
        return Number.isFinite(raw) ? raw : 0;
    }
    const raw = entry.score ?? 0;
    return Number.isFinite(raw) ? raw : 0;
}

function roundScore(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * 汇总域内多场作业与比赛成绩，支持自定义权重、用户组过滤并生成带 UTF-8 BOM 的 CSV。
 */
export function aggregateCourseGrades(input: AggregateGradesInput): AggregateGradesResult {
    if (input.selected.length === 0) {
        throw new Error('请至少选择一场作业或比赛');
    }

    const roundDigits = input.roundDigits ?? 2;
    for (const item of input.selected) {
        if (!Number.isFinite(item.weight) || item.weight < 0) {
            throw new Error(`场次「${item.contest.title}」的权重必须为非负数字`);
        }
    }

    const filterGroup = (input.filterGroup ?? '').trim();
    const filteredUsers = filterGroup
        ? input.users.filter((u) => u.groups.includes(filterGroup))
        : [...input.users];

    filteredUsers.sort((a, b) => {
        const sidA = (a.studentId ?? '').trim();
        const sidB = (b.studentId ?? '').trim();
        if (sidA && !sidB) return -1;
        if (!sidA && sidB) return 1;
        if (sidA && sidB && sidA !== sidB) {
            return sidA.localeCompare(sidB, 'en');
        }
        return a.uname.localeCompare(b.uname, 'en');
    });

    const statusMaps = input.selected.map((sel) => {
        const map = new Map<number, ContestScoreEntry>();
        for (const s of sel.statuses) {
            map.set(s.uid, s);
        }
        return map;
    });

    const contestHeaders = input.selected.map((sel) => {
        const label = sel.weight === 1 ? sel.contest.title : `${sel.contest.title} (×${sel.weight})`;
        return label;
    });
    const headers = ['学号', '用户名', '姓名/显示名', '分组', ...contestHeaders, '加权总分'];

    const rows: Array<Array<string | number>> = filteredUsers.map((user) => {
        let weightedTotal = 0;
        const scores = input.selected.map((sel, index) => {
            const entry = statusMaps[index].get(user.uid);
            // A group may have changed after submission. Keep earned scores,
            // but never count a student outside this assignment as missing.
            if (sel.contest.assign?.length && (!entry || entry.submitted === false) && !sel.contest.assign.some(
                group => group === String(user.uid) || user.groups.includes(group),
            )) return '未分配';
            if (input.markUnsubmitted && (!entry || entry.submitted === false)) return '未提交';
            const rawScore = roundScore(extractContestScore(sel.contest.rule, entry), roundDigits);
            weightedTotal += rawScore * sel.weight;
            return rawScore;
        });

        return [
            user.studentId ?? '',
            user.uname,
            user.displayName || user.uname,
            user.groups.join('; '),
            ...scores,
            roundScore(weightedTotal, roundDigits),
        ];
    });

    const csvContent = serializeCsv(headers, rows, { bom: true });

    return {
        headers,
        rows,
        csvContent,
        totalUsers: filteredUsers.length,
        userIds: filteredUsers.map(user => user.uid),
    };
}
