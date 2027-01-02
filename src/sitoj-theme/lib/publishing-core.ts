import {
    isShareAllowed,
    planProblemTransfer,
    type ProblemSummary,
    type TransferAction,
} from '../../sitoj-tools/lib/training-bridge';

export { isShareAllowed, planProblemTransfer };
export type { ProblemSummary, TransferAction };

export interface ParsedSelectionToken {
    sourceDomainId: string;
    token: string;
}

export interface MultiSourceProblemInput {
    sourceDomainId: string;
    sourceDomainName: string;
    problem: ProblemSummary;
}

export interface MultiSourcePlannedItem {
    sourceDomainId: string;
    sourceDomainName: string;
    action: TransferAction;
}

export interface ExternalSourceCount {
    domainId: string;
    domainName: string;
    newCount: number;
    reuseCount: number;
}

export interface MultiSourceImportPlan {
    items: MultiSourcePlannedItem[];
    summary: {
        totalCount: number;
        sameDomainCount: number;
        reuseExistingCopyCount: number;
        newImportCount: number;
        externalSources: ExternalSourceCount[];
    };
}

export interface AntiLeakPolicyNotice {
    importNotice: string;
    visibilityNotice: string;
    warnings: string[];
}

/**
 * 解析 URL 查询参数中的预选题目列表：
 * - 支持纯题号/docId（如 `1001,1002`）配合可选 `sitoj_source`
 * - 支持带源团队前缀的跨团队令牌（如 `system:1001,bank:2002`）
 */
export function parsePublishSelectionTokens(
    rawPids: unknown,
    rawSourceDomain: unknown,
    currentDomainId: string,
): ParsedSelectionToken[] {
    if (typeof rawPids !== 'string' || !rawPids.trim()) return [];
    const defaultSource = typeof rawSourceDomain === 'string' && rawSourceDomain.trim()
        ? rawSourceDomain.trim()
        : currentDomainId;

    const rawTokens = rawPids.split(/[,，]/).map((v) => v.trim()).filter(Boolean);
    const out: ParsedSelectionToken[] = [];
    const seen = new Set<string>();

    for (const entry of rawTokens) {
        let sourceDomainId = defaultSource;
        let token = entry;
        const colonIdx = entry.indexOf(':');
        if (colonIdx > 0) {
            const prefix = entry.slice(0, colonIdx).trim();
            const rest = entry.slice(colonIdx + 1).trim();
            if (prefix && rest) {
                sourceDomainId = prefix;
                token = rest;
            }
        }
        const dedupKey = `${sourceDomainId.toLowerCase()}::${token.toLowerCase()}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        out.push({ sourceDomainId, token });
    }
    return out;
}

/**
 * 统一跨来源选题引用规划：
 * - 复用 `planProblemTransfer`，确保同源题在目标团队内幂等复用不重复建题；
 * - 将「新引入外部题的初始隐藏状态 (`hideImported`)」与「是否隐藏目标团队已有公开题 (`hideExistingTarget`)」解耦，
 *   避免误将公共题或目标团队已有公开题永久隐藏。
 */
export function planMultiSourceImport(options: {
    targetDomainId: string;
    items: MultiSourceProblemInput[];
    existingTargetProblems: ProblemSummary[];
    hideImported: boolean;
    hideExistingTarget?: boolean;
}): MultiSourceImportPlan {
    const {
        targetDomainId,
        items,
        existingTargetProblems,
        hideImported,
        hideExistingTarget = false,
    } = options;

    const plannedItems: MultiSourcePlannedItem[] = [];
    const sourceStats = new Map<string, ExternalSourceCount>();
    // 维护已规划的目标副本索引，防止一次发布从两个不同源团队选中指向同一原始题目的引用时重复建题
    const simulatedTargetProblems: ProblemSummary[] = [...existingTargetProblems];
    const simulatedNewOriginKeys = new Set<string>();

    let sameDomainCount = 0;
    let reuseExistingCopyCount = 0;
    let newImportCount = 0;

    for (const item of items) {
        const [rawAction] = planProblemTransfer({
            sourceDomainId: item.sourceDomainId,
            targetDomainId,
            selectedProblems: [item.problem],
            existingTargetProblems: simulatedTargetProblems,
            hideProblems: hideExistingTarget,
        });

        let action: TransferAction = rawAction;
        if (rawAction.action === 'copy_from_origin') {
            const originKey = `${rawAction.originDomainId.toLowerCase()}::${rawAction.originDocId}`;
            if (simulatedNewOriginKeys.has(originKey)) {
                // 已在本批次前序条目中安排引入，仍保留 copy_from_origin 供执行器通过同源缓存复用
                action = { ...rawAction, hidden: hideImported };
            } else {
                simulatedNewOriginKeys.add(originKey);
                action = { ...rawAction, hidden: hideImported };
                newImportCount += 1;
            }
            const stat = sourceStats.get(item.sourceDomainId) || {
                domainId: item.sourceDomainId,
                domainName: item.sourceDomainName,
                newCount: 0,
                reuseCount: 0,
            };
            stat.newCount += 1;
            sourceStats.set(item.sourceDomainId, stat);
        } else if (rawAction.action === 'reuse_existing_copy') {
            reuseExistingCopyCount += 1;
            const stat = sourceStats.get(item.sourceDomainId) || {
                domainId: item.sourceDomainId,
                domainName: item.sourceDomainName,
                newCount: 0,
                reuseCount: 0,
            };
            stat.reuseCount += 1;
            sourceStats.set(item.sourceDomainId, stat);
        } else {
            sameDomainCount += 1;
        }

        plannedItems.push({
            sourceDomainId: item.sourceDomainId,
            sourceDomainName: item.sourceDomainName,
            action,
        });
    }

    return {
        items: plannedItems,
        summary: {
            totalCount: plannedItems.length,
            sameDomainCount,
            reuseExistingCopyCount,
            newImportCount,
            externalSources: Array.from(sourceStats.values()),
        },
    };
}

/**
 * 统一发布防泄题预览文案，清晰告知：
 * 1. 将从哪些外部题库引入多少道题；
 * 2. 赛后/截止后自动公开（autoHide）语义；
 * 3. 原题库与当前团队已有公开题的可见性影响。
 */
export function describeAntiLeakPolicy(options: {
    homework: boolean;
    autoHide: boolean;
    newImportCount: number;
    reuseExternalCount: number;
    externalSourceNames: string[];
    hasVisibleLocalProblem: boolean;
    hasLock?: boolean;
    contestCodeOpen?: boolean;
}): AntiLeakPolicyNotice {
    const warnings: string[] = [];
    const sourceLabel = options.externalSourceNames.length
        ? options.externalSourceNames.join('、')
        : '外部题库';

    let importNotice = '';
    if (options.newImportCount > 0 || options.reuseExternalCount > 0) {
        const parts: string[] = [];
        if (options.newImportCount > 0) {
            parts.push(`将自动从外部题库（${sourceLabel}）引入 ${options.newImportCount} 道题目到当前团队`);
        }
        if (options.reuseExternalCount > 0) {
            parts.push(`另有 ${options.reuseExternalCount} 道外部题目将复用当前团队已有引用`);
        }
        importNotice = `${parts.join('，')}，不会改动源题库中原有题目的公开状态。`;
    }

    let visibilityNotice = '';
    if (options.homework) {
        if (options.newImportCount > 0 && options.autoHide) {
            visibilityNotice = `新引入的 ${options.newImportCount} 道外部题目在作业截止前将保持隐藏，截止后自动公开；当前团队已有公开题不受影响。`;
        } else if (options.newImportCount > 0) {
            visibilityNotice = `新引入的 ${options.newImportCount} 道外部题目将保持公开状态，学生可在题库直接浏览。`;
        }
        if (options.hasVisibleLocalProblem) {
            warnings.push('部分已选题目在当前团队题库处于公开状态，学生可能看到已有题解和练习提交。');
        }
    } else {
        if (options.autoHide) {
            visibilityNotice = '发布后将隐藏本场比赛题目，比赛结束后自动公开（源题库原题不受影响）。';
        } else if (options.hasVisibleLocalProblem || options.newImportCount > 0) {
            warnings.push('未开启赛前隐藏与赛后自动公开，公开题目在赛前可能已被查看或已有题解。');
        }
        if (options.contestCodeOpen && options.hasLock) {
            warnings.push('封榜期间不开放其他成员的代码。');
        }
    }

    return { importNotice, visibilityNotice, warnings };
}

/**
 * 合并作业待自动公开题号：
 * `(既有 sitojAutoUnhidePids ∪ 本次新增题号) ∩ 保存后的作业题目列表 tdoc.pids`
 * 确保编辑作业补充题目时不丢失历史待公开题、移除题目时不残留已删题号、拒绝非本作业题号。
 */
export function mergeAutoUnhidePids(
    existingPids: unknown,
    addedPids: unknown,
    currentHomeworkPids: unknown,
): number[] {
    const parseIds = (raw: unknown): number[] => {
        const list = Array.isArray(raw)
            ? raw
            : typeof raw === 'string'
                ? raw.split(/[,，\s]+/)
                : [];
        const out: number[] = [];
        for (const item of list) {
            const n = typeof item === 'number' ? item : Number.parseInt(String(item).trim(), 10);
            if (Number.isSafeInteger(n) && n > 0) out.push(n);
        }
        return out;
    };

    const allowed = new Set(parseIds(currentHomeworkPids));
    if (!allowed.size) return [];

    const merged: number[] = [];
    const seen = new Set<number>();
    for (const id of [...parseIds(existingPids), ...parseIds(addedPids)]) {
        if (allowed.has(id) && !seen.has(id)) {
            seen.add(id);
            merged.push(id);
        }
    }
    return merged;
}

/**
 * 校验是否允许将新引入外部题设为隐藏并在截止后自动公开（必须具备目标团队编辑题目权限）。
 */
export function canHideImportedForEvent(canEditProblem: boolean, requestedHide: boolean): boolean {
    return Boolean(canEditProblem && requestedHide);
}

