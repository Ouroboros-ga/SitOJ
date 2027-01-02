export type TargetEventType = 'contest' | 'homework';
export type ContestRule = 'acm' | 'oi' | 'ioi' | 'ledo' | 'strictioi';
export type BridgeHideScope = 'imported_only' | 'all' | 'none';

export interface TrainingNodeLike {
    _id?: number;
    title?: string;
    pids?: Array<number | string>;
}

export interface ProblemRef {
    domainId: string;
    pid: number;
}

export interface ProblemSummary {
    docId: number;
    pid?: string;
    title: string;
    hidden?: boolean;
    reference?: ProblemRef;
}

export interface TrainingProblemEntry {
    chapterTitle: string;
    docId: number;
    displayPid: string;
    title: string;
    hidden: boolean;
    reference?: ProblemRef;
}

export type TransferAction =
    | {
        action: 'reuse_same_domain';
        sourceDocId: number;
        sourceDisplayPid: string;
        title: string;
        targetDocId: number;
        targetDisplayPid: string;
        shouldHide: boolean;
        alreadyHidden: boolean;
    }
    | {
        action: 'reuse_existing_copy';
        sourceDocId: number;
        sourceDisplayPid: string;
        title: string;
        originDomainId: string;
        originDocId: number;
        targetDocId: number;
        targetDisplayPid: string;
        shouldHide: boolean;
        alreadyHidden: boolean;
    }
    | {
        action: 'copy_from_origin';
        sourceDocId: number;
        sourceDisplayPid: string;
        title: string;
        originDomainId: string;
        originDocId: number;
        hidden: boolean;
    };

export interface BridgeFormInput {
    tid?: string;
    selectedDocIds?: Array<string | number>;
    targetDomainId?: string;
    targetType?: string;
    rule?: string;
    title?: string;
    content?: string;
    beginAt?: string;
    beginAtDate?: string;
    beginAtTime?: string;
    durationHours?: string | number;
    endAt?: string;
    endAtDate?: string;
    endAtTime?: string;
    hideProblems?: boolean;
    hideScope?: string;
    autoHide?: boolean;
    assign?: string | string[];
    extensionDays?: string | number;
    penaltyFraction?: string | number;
    lockMinutes?: string | number;
    allowPrint?: boolean;
    allowViewCode?: boolean;
    allowTeam?: boolean;
}

export interface ValidatedBridgeForm {
    tid: string;
    selectedDocIds: number[];
    targetDomainId: string;
    targetType: TargetEventType;
    rule: ContestRule | 'homework';
    title: string;
    content: string;
    beginAtDate: string;
    beginAtTime: string;
    durationHours: number;
    endAtDate: string;
    endAtTime: string;
    hideProblems: boolean;
    hideScope: BridgeHideScope;
    autoHide: boolean;
    assign: string[];
    extensionDays: number;
    penaltyFraction: number;
    lockMinutes: number | null;
    allowPrint: boolean;
    allowViewCode: boolean;
    allowTeam: boolean;
}

const VALID_CONTEST_RULES: ContestRule[] = ['acm', 'oi', 'ioi', 'ledo', 'strictioi'];
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const TIME_RE = /^(\d{1,2}):(\d{2})$/;
const DATETIME_LOCAL_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/;

export function splitDateTimeLocal(raw?: string): { date: string; time: string } | null {
    if (!raw || typeof raw !== 'string') return null;
    const m = DATETIME_LOCAL_RE.exec(raw.trim());
    if (!m) return null;
    return { date: m[1], time: m[2] };
}

/**
 * 解析桥接表单布尔复选框：
 * - 网页表单（带 formMode === 'web'）未勾选时字段缺失，严格解析为 false；
 * - 旧版直接 API 调用（无 formMode 标记）字段缺省时沿用向后兼容默认值。
 */
export function parseBridgeBooleanFlag(
    rawValue: unknown,
    isWebForm: boolean,
    legacyDefault: boolean,
): boolean {
    if (rawValue === undefined) {
        return isWebForm ? false : legacyDefault;
    }
    if (typeof rawValue === 'boolean') return rawValue;
    if (typeof rawValue === 'number') return rawValue !== 0;
    if (Array.isArray(rawValue)) {
        return rawValue.some((item) => parseBridgeBooleanFlag(item, isWebForm, false));
    }
    const token = String(rawValue).trim().toLowerCase();
    return token === '1' || token === 'on' || token === 'true';
}

export function extractTrainingProblemEntries(
    dag: TrainingNodeLike[] | undefined,
    problemMap: Record<number, ProblemSummary | undefined>,
): TrainingProblemEntry[] {
    const entries: TrainingProblemEntry[] = [];
    const seen = new Set<number>();
    const nodes = Array.isArray(dag) ? dag : [];

    for (const node of nodes) {
        const chapterTitle = (node?.title ?? '').trim() || '未命名章节';
        const pids = Array.isArray(node?.pids) ? node.pids : [];
        for (const rawPid of pids) {
            const docId = typeof rawPid === 'number' ? rawPid : Number.parseInt(String(rawPid), 10);
            if (!Number.isSafeInteger(docId) || docId <= 0 || seen.has(docId)) continue;
            seen.add(docId);

            const p = problemMap[docId];
            if (!p) continue;
            entries.push({
                chapterTitle,
                docId: p.docId,
                displayPid: p.pid || String(p.docId),
                title: p.title || `题目 ${p.docId}`,
                hidden: Boolean(p.hidden),
                reference: p.reference ? { domainId: p.reference.domainId, pid: p.reference.pid } : undefined,
            });
        }
    }

    return entries;
}

export function planProblemTransfer(options: {
    sourceDomainId: string;
    targetDomainId: string;
    selectedProblems: ProblemSummary[];
    existingTargetProblems: ProblemSummary[];
    hideProblems: boolean;
    hideImportedOnly?: boolean;
}): TransferAction[] {
    const {
        sourceDomainId,
        targetDomainId,
        selectedProblems,
        existingTargetProblems,
        hideProblems,
        hideImportedOnly = false,
    } = options;

    const hideExisting = hideProblems && !hideImportedOnly;
    const srcLower = sourceDomainId.toLowerCase();
    const tgtLower = targetDomainId.toLowerCase();
    const sameDomain = srcLower === tgtLower;

    const byOriginRef = new Map<string, ProblemSummary>();
    const byDirectDocId = new Map<number, ProblemSummary>();
    for (const tp of existingTargetProblems) {
        byDirectDocId.set(tp.docId, tp);
        if (tp.reference) {
            const key = `${tp.reference.domainId.toLowerCase()}::${tp.reference.pid}`;
            if (!byOriginRef.has(key)) byOriginRef.set(key, tp);
        }
    }

    const actions: TransferAction[] = [];
    for (const p of selectedProblems) {
        const sourceDisplayPid = p.pid || String(p.docId);
        if (sameDomain) {
            actions.push({
                action: 'reuse_same_domain',
                sourceDocId: p.docId,
                sourceDisplayPid,
                title: p.title,
                targetDocId: p.docId,
                targetDisplayPid: sourceDisplayPid,
                shouldHide: hideExisting && !p.hidden,
                alreadyHidden: Boolean(p.hidden),
            });
            continue;
        }

        const originDomainId = p.reference?.domainId ?? sourceDomainId;
        const originDocId = p.reference?.pid ?? p.docId;
        const originKey = `${originDomainId.toLowerCase()}::${originDocId}`;

        const existingCopy = byOriginRef.get(originKey)
            ?? (originDomainId.toLowerCase() === tgtLower ? byDirectDocId.get(originDocId) : undefined);

        if (existingCopy) {
            actions.push({
                action: 'reuse_existing_copy',
                sourceDocId: p.docId,
                sourceDisplayPid,
                title: p.title,
                originDomainId,
                originDocId,
                targetDocId: existingCopy.docId,
                targetDisplayPid: existingCopy.pid || String(existingCopy.docId),
                shouldHide: hideExisting && !existingCopy.hidden,
                alreadyHidden: Boolean(existingCopy.hidden),
            });
        } else {
            actions.push({
                action: 'copy_from_origin',
                sourceDocId: p.docId,
                sourceDisplayPid,
                title: p.title,
                originDomainId,
                originDocId,
                hidden: hideProblems,
            });
        }
    }

    return actions;
}

/**
 * 校验源团队是否允许将题目引入到目标团队：
 * - share 为 `*` 或包含 targetDomainId → 允许；
 * - 操作者本身是当前源团队管理员，且源题就是当前团队的原创题 → 允许导出到其管理的其他团队；
 * - 其他情况（例如第三方私有团队未授权）→ 拦截。
 */
export function isShareAllowed(
    shareField: string | undefined,
    targetDomainId: string,
    isSourceAdmin: boolean,
    isCurrentSourceDomain: boolean,
): boolean {
    if (isCurrentSourceDomain && isSourceAdmin) return true;
    const raw = (shareField ?? '').trim();
    if (!raw) return false;
    if (raw === '*') return true;
    const targetLower = targetDomainId.toLowerCase();
    return raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .includes(targetLower);
}

function isValidDate(val: string): boolean {
    const m = DATE_RE.exec(val.trim());
    if (!m) return false;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function isValidTime(val: string): boolean {
    const m = TIME_RE.exec(val.trim());
    if (!m) return false;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}

function toComparableMs(dateStr: string, timeStr: string): number | null {
    if (!isValidDate(dateStr) || !isValidTime(timeStr)) return null;
    const dm = DATE_RE.exec(dateStr.trim())!;
    const tm = TIME_RE.exec(timeStr.trim())!;
    return Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]));
}

export function validateBridgeForm(
    input: BridgeFormInput,
): { ok: true; data: ValidatedBridgeForm } | { ok: false; error: string } {
    const tid = (input.tid ?? '').trim();
    if (!tid) return { ok: false, error: '请选择一个源题单。' };

    const rawIds = Array.isArray(input.selectedDocIds) ? input.selectedDocIds : [];
    const seen = new Set<number>();
    const selectedDocIds: number[] = [];
    for (const raw of rawIds) {
        const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
        if (Number.isSafeInteger(num) && num > 0 && !seen.has(num)) {
            seen.add(num);
            selectedDocIds.push(num);
        }
    }
    if (selectedDocIds.length === 0) {
        return { ok: false, error: '请至少勾选一道要纳入比赛/作业的题目。' };
    }

    const targetDomainId = (input.targetDomainId ?? '').trim();
    if (!targetDomainId) return { ok: false, error: '请选择目标团队。' };

    const targetType = input.targetType === 'homework' ? 'homework' : 'contest';
    let rule: ContestRule | 'homework' = 'homework';
    if (targetType === 'contest') {
        const rawRule = (input.rule ?? 'acm').trim() as ContestRule;
        if (!VALID_CONTEST_RULES.includes(rawRule)) {
            return { ok: false, error: '请选择有效的比赛赛制。' };
        }
        rule = rawRule;
    }

    const title = (input.title ?? '').trim();
    if (!title) return { ok: false, error: '请填写比赛或作业标题。' };
    if (title.length > 64) return { ok: false, error: '标题长度不能超过 64 个字符。' };

    const defaultContent = targetType === 'contest'
        ? '本场比赛题目来自题单，请按时独立作答。'
        : '本次作业题目来自题单，请按时独立完成。';
    const content = (input.content ?? '').trim() || defaultContent;

    // 兼容 datetime-local（beginAt / endAt）以及旧版分离字段（beginAtDate / beginAtTime）
    const splitBegin = splitDateTimeLocal(input.beginAt);
    const beginAtDate = splitBegin ? splitBegin.date : (input.beginAtDate ?? '').trim();
    const beginAtTime = splitBegin ? splitBegin.time : (input.beginAtTime ?? '').trim();
    const beginMs = toComparableMs(beginAtDate, beginAtTime);
    if (beginMs === null) {
        return { ok: false, error: '请填写有效的开始时间。' };
    }

    let durationHours = 2;
    const splitEnd = splitDateTimeLocal(input.endAt);
    let endAtDate = splitEnd ? splitEnd.date : (input.endAtDate ?? '').trim();
    let endAtTime = splitEnd ? splitEnd.time : (input.endAtTime ?? '').trim();
    let extensionDays = 0;
    let penaltyFraction = 1;
    let lockMinutes: number | null = null;

    if (targetType === 'contest') {
        const parsedDur = Number(input.durationHours);
        if (!Number.isFinite(parsedDur) || parsedDur <= 0 || parsedDur > 720) {
            return { ok: false, error: '请填写大于 0 且不超过 720 小时的比赛时长。' };
        }
        durationHours = parsedDur;
        endAtDate = '';
        endAtTime = '';

        const rawLock = input.lockMinutes !== undefined && input.lockMinutes !== null
            ? String(input.lockMinutes).trim()
            : '';
        if (rawLock !== '') {
            const parsedLock = Number(rawLock);
            if (!Number.isInteger(parsedLock) || parsedLock < 0 || parsedLock >= durationHours * 60) {
                return { ok: false, error: '封榜时长须为小于比赛时长的非负整数分钟。' };
            }
            lockMinutes = parsedLock > 0 ? parsedLock : null;
        }
    } else {
        const endMs = toComparableMs(endAtDate, endAtTime);
        if (endMs === null) {
            return { ok: false, error: '请填写有效的作业截止时间。' };
        }
        if (endMs <= beginMs) {
            return { ok: false, error: '截止时间须晚于开始时间。' };
        }

        const rawExt = input.extensionDays !== undefined && input.extensionDays !== null && String(input.extensionDays).trim() !== ''
            ? Number(input.extensionDays)
            : 0;
        if (!Number.isInteger(rawExt) || rawExt < 0 || rawExt > 365) {
            return { ok: false, error: '补交天数须为 0~365 之间的整数。' };
        }
        extensionDays = rawExt;

        const rawFrac = input.penaltyFraction !== undefined && input.penaltyFraction !== null && String(input.penaltyFraction).trim() !== ''
            ? Number(input.penaltyFraction)
            : 1;
        if (!Number.isFinite(rawFrac) || rawFrac < 0 || rawFrac > 1) {
            return { ok: false, error: '补交计分系数须在 0 到 1 之间。' };
        }
        penaltyFraction = rawFrac;
    }

    const rawAssign = Array.isArray(input.assign)
        ? input.assign.map((s) => String(s).trim()).filter(Boolean)
        : typeof input.assign === 'string'
            ? input.assign.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
            : [];
    const assign = Array.from(new Set(rawAssign));

    let hideScope: BridgeHideScope;
    if (input.hideScope === 'imported_only' || input.hideScope === 'all' || input.hideScope === 'none') {
        hideScope = input.hideScope;
    } else {
        hideScope = input.hideProblems === false ? 'none' : 'all';
    }
    const hideProblems = hideScope !== 'none';
    // 选择「保持原有可见范围 (none)」时强制关闭 autoHide，避免赛后意外公开原私有隐藏题
    const autoHide = hideScope === 'none'
        ? false
        : (input.autoHide !== undefined ? Boolean(input.autoHide) : hideProblems);

    return {
        ok: true,
        data: {
            tid,
            selectedDocIds,
            targetDomainId,
            targetType,
            rule,
            title,
            content,
            beginAtDate,
            beginAtTime,
            durationHours,
            endAtDate,
            endAtTime,
            hideProblems,
            hideScope,
            autoHide,
            assign,
            extensionDays,
            penaltyFraction,
            lockMinutes,
            allowPrint: Boolean(input.allowPrint),
            allowViewCode: input.allowViewCode !== false,
            allowTeam: Boolean(input.allowTeam),
        },
    };
}
