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

export type ScoringSystemKey = 'homework' | 'acm' | 'score_contest';

export interface MixedScoringCategory {
    key: ScoringSystemKey;
    label: string;
    count: number;
}

export interface MixedScoringReport {
    hasMixedRules: boolean;
    categories: MixedScoringCategory[];
    warningTitle: string;
    warningDetail: string;
    conversionTip: string;
}

export interface WeightSummary {
    total: number;
    isUnity: boolean;
    label: string;
}

const SCORING_SYSTEM_LABELS: Record<ScoringSystemKey, string> = {
    homework: '作业（按得分计，含补交扣分）',
    acm: 'XCPC 比赛（按过题数计）',
    score_contest: 'OI / IOI / 乐多比赛（按比赛总分计）',
};

/**
 * 将 Hydro 赛制归类到计分体系，用于识别跨赛制混算风险。
 */
export function classifyScoringSystem(rule: string): ScoringSystemKey {
    const normalized = String(rule || '').trim().toLowerCase();
    if (normalized === 'homework') return 'homework';
    if (normalized === 'acm') return 'acm';
    return 'score_contest';
}

/**
 * 计算 N 项任务的均分权重，保留两位小数并确保总和精确为 1.00。
 */
export function computeEqualWeights(count: number): number[] {
    const n = Math.floor(count);
    if (!Number.isFinite(n) || n <= 0) return [];
    if (n === 1) return [1];
    const baseCents = Math.floor(100 / n);
    const remainder = 100 - baseCents * n;
    const weights: number[] = [];
    for (let i = 0; i < n; i += 1) {
        const cents = i >= n - remainder ? baseCents + 1 : baseCents;
        weights.push(cents / 100);
    }
    return weights;
}

/**
 * 汇总当前勾选任务的权重总和。
 */
export function summarizeWeightTotal(weights: number[]): WeightSummary {
    let sum = 0;
    for (const w of weights) {
        if (Number.isFinite(w) && w >= 0) sum += w;
    }
    const total = Math.round((sum + Number.EPSILON) * 100) / 100;
    const isUnity = Math.abs(total - 1) < 0.005;
    const label = total.toFixed(2);
    return { total, isUnity, label };
}

/**
 * 检测勾选的作业/比赛是否包含不同计分体系，生成面向教师的混算风险提示与折算建议。
 */
export function detectMixedScoringRules(
    contests: Array<{ title?: string; rule: string }>,
): MixedScoringReport {
    const counts = new Map<ScoringSystemKey, number>();
    for (const c of contests) {
        const key = classifyScoringSystem(c.rule);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    const categories: MixedScoringCategory[] = Array.from(counts.entries()).map(([key, count]) => ({
        key,
        label: SCORING_SYSTEM_LABELS[key],
        count,
    }));

    if (categories.length <= 1) {
        return {
            hasMixedRules: false,
            categories,
            warningTitle: '',
            warningDetail: '',
            conversionTip: '',
        };
    }

    const summaryText = categories.map((c) => `${c.label} × ${c.count} 场`).join('；');
    const includesAcm = counts.has('acm');
    const warningDetail = includesAcm
        ? `当前同时勾选了不同计分体系：${summaryText}。XCPC 比赛按「过题数（通常为个位数）」统计，而作业/OI 比赛按「得分（通常为数十至数百分）」统计，直接按相同权重相加会导致 XCPC 占比过低、总分失真。`
        : `当前同时勾选了不同计分体系：${summaryText}。不同场次的满分基准可能不同，直接相加容易造成某项占比偏高或偏低。`;
    const conversionTip = includesAcm
        ? '折算建议：若需合并计算，可按单题分值放大 XCPC 权重（例如 5 题制比赛每过 1 题折 20 分，则填权重 20；若再占总评 30%，则填 6），或分别导出后再统一折算为百分制。'
        : '折算建议：请按各场满分比例折算权重（例如 300 分制比赛折为百分制需乘 0.33），或分别导出后再汇总。';

    return {
        hasMixedRules: true,
        categories,
        warningTitle: '存在跨赛制混算风险',
        warningDetail,
        conversionTip,
    };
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
