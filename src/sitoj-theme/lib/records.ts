import { ContestModel, DomainModel, PERM, PRIV, SettingModel, moment, type Handler } from 'hydrooj';
import { scopeFor, canSeeEventCode, canReviewCode } from './sharing';
import { pending, verdict, verdicts } from './verdict';
import { beginnerDiagnosis, formatMemoryKb, formatTimeMs, normalizeWsBase, parseCompileErrorLines } from './workspace-core';
import { highlightCode } from './code-highlight';
import { cleanQuery } from './url-safe';

export interface EventFilterSource {
    docId: unknown;
    title: string;
    rule: string;
}

export interface SelectOption {
    value: string;
    label: string;
    selected: boolean;
}

/**
 * 构建提交记录页的「作业或比赛」与「编程语言」服务端下拉选项，兼容 URL 直接传入 tid/lang。
 */
export function buildRecordFilterOptions(
    events: EventFilterSource[],
    langsMap: Record<string, { display?: string; disabled?: boolean }>,
    selectedTid: unknown,
    selectedLang: unknown,
    currentTdoc?: EventFilterSource | null,
): { eventOptions: SelectOption[]; langOptions: SelectOption[] } {
    const tidStr = selectedTid ? String(selectedTid).trim() : '';
    const langStr = typeof selectedLang === 'string' ? selectedLang.trim() : '';

    const seenTid = new Set<string>();
    const eventOptions: SelectOption[] = [];
    for (const ev of events) {
        const id = String(ev.docId);
        if (!id || seenTid.has(id)) continue;
        seenTid.add(id);
        const kind = ev.rule === 'homework' ? '作业' : '比赛';
        eventOptions.push({
            value: id,
            label: `[${kind}] ${ev.title}`,
            selected: tidStr === id,
        });
    }
    if (tidStr && !seenTid.has(tidStr)) {
        const fallbackLabel = currentTdoc
            ? `[${currentTdoc.rule === 'homework' ? '作业' : '比赛'}] ${currentTdoc.title}`
            : `指定任务 (${tidStr.slice(0, 8)}…)`;
        eventOptions.unshift({
            value: tidStr,
            label: fallbackLabel,
            selected: true,
        });
    }

    const langOptions: SelectOption[] = [];
    const seenLang = new Set<string>();
    for (const [id, opt] of Object.entries(langsMap || {})) {
        if (!id || id.startsWith('_')) continue;
        if (opt?.disabled && id !== langStr) continue;
        seenLang.add(id);
        langOptions.push({
            value: id,
            label: opt?.display || id,
            selected: id === langStr,
        });
    }
    if (langStr && !seenLang.has(langStr)) {
        langOptions.unshift({
            value: langStr,
            label: langStr,
            selected: true,
        });
    }

    return { eventOptions, langOptions };
}

// The list and the in-editor history offer the same actions. This only builds
// links. The detail handler rechecks the current policy on each request.
export async function readableRecords(h: Handler) {
    const d = h.response.body;
    const { tdoc: t, rdocs, all, allDomain } = d;
    const mixed = !!(all || allDomain);
    const shared = !mixed && h.user.hasPriv(PRIV.PRIV_USER_PROFILE) && scopeFor(h, t).open && h.user.hasPerm(PERM.PERM_VIEW_RECORD)
        && (!t || canSeeEventCode(h, t));
    const teacher = canReviewCode(h, t, mixed);
    const id = h.domain._id;
    const uid = h.user._id;
    const publicPractice = !t && id === 'system';
    const members = shared && !publicPractice
        ? new Set((await DomainModel.getMultiUserInDomain(id, { join: true, uid: { $in: [uid, ...rdocs.map(r => r.uid)] } })
            .project({ uid: 1 }).toArray()).map(m => m.uid)) : new Set<number>();
    return rdocs.filter(r => {
        if (r.contest && String(r.contest).startsWith('0'.repeat(23))) return uid === r.uid;
        if (mixed && r.domainId !== id) return false;
        if (!d.pdict?.[r.pid]?.docId && !t) return false;
        if (uid === r.uid || teacher) return true;
        return shared && !r.hackTarget && !r.files?.code
            && (publicPractice || (members.has(uid) && members.has(r.uid)));
    }).map(r => String(r._id));
}

async function listVisibleEventsForFilter(h: Handler): Promise<EventFilterSource[]> {
    const domainId = h.domain._id;
    const uid = h.user._id;
    const userGroups = h.user.group || [];
    const results: EventFilterSource[] = [];

    const tasks: Promise<EventFilterSource[]>[] = [];
    if (h.user.hasPerm(PERM.PERM_VIEW_HOMEWORK)) {
        const seeHidden = h.user.hasPerm(PERM.PERM_VIEW_HIDDEN_HOMEWORK);
        tasks.push(
            ContestModel.getMulti(domainId, {
                rule: 'homework',
                ...(seeHidden ? {} : {
                    $or: [{ owner: uid }, { maintainer: uid }, { assign: { $size: 0 } }, { assign: { $in: userGroups } }],
                }),
            })
                .project({ docId: 1, title: 1, rule: 1, beginAt: 1 })
                .sort({ beginAt: -1 })
                .limit(35)
                .toArray(),
        );
    }
    if (h.user.hasPerm(PERM.PERM_VIEW_CONTEST)) {
        const seeHidden = h.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST);
        tasks.push(
            ContestModel.getMulti(domainId, {
                rule: { $ne: 'homework' },
                ...(seeHidden ? {} : {
                    $or: [{ owner: uid }, { maintainer: uid }, { assign: { $size: 0 } }, { assign: { $in: userGroups } }],
                }),
            })
                .project({ docId: 1, title: 1, rule: 1, beginAt: 1 })
                .sort({ beginAt: -1 })
                .limit(35)
                .toArray(),
        );
    }

    const batches = await Promise.all(tasks);
    for (const batch of batches) results.push(...batch);
    return results;
}

export async function recordsPage(h: Handler) {
    const d = h.response.body;
    const { tdoc: t, rdocs, page, all, allDomain, filterTid, filterUidOrName, filterPid, filterStatus, filterLang } = d;
    const scope = scopeFor(h, t);
    const mixed = all || allDomain;
    const id = h.domain._id;
    const uid = h.user._id;
    const publicPractice = !t && id === 'system';
    const [allowed, visibleEvents] = await Promise.all([
        readableRecords(h),
        listVisibleEventsForFilter(h).catch(() => [] as EventFilterSource[]),
    ]);
    const { eventOptions, langOptions } = buildRecordFilterOptions(
        visibleEvents,
        SettingModel.langs || {},
        filterTid,
        filterLang,
        t,
    );

    const course = t && (t.rule === 'homework' ? '作业' : '比赛');
    const params = {
        ...(filterTid ? { tid: String(filterTid) } : {}),
        ...(filterUidOrName ? { uidOrName: String(filterUidOrName) } : {}),
        ...(filterPid ? { pid: String(filterPid) } : {}),
        ...(all ? { all: '1' } : {}), ...(allDomain ? { allDomain: '1' } : {}),
    };
    const href = (p: number) => h.url('record_main', { query: cleanQuery({
        ...params, page: p, ...(filterLang ? { lang: filterLang } : {}),
        ...(typeof filterStatus === 'number' ? { status: filterStatus } : {}),
    }) });
    const canSeeAll = !t || ContestModel.canShowRecord.call(h, t, true);
    const reset = h.url('record_main', { query: cleanQuery(t ? { tid: t.docId, ...(canSeeAll ? {} : { uidOrName: uid }) } : {}) });
    const source = mixed ? '全部来源' : t ? course + ' · ' + t.title : publicPractice ? '公开练习' : '团队练习 · ' + h.domain.name;
    h.UiContext.sit.log = { allowed, source, mixed };
    h.UiContext.socketUrl = 'd/' + encodeURIComponent(id) + '/record-conn?' + new URLSearchParams(params).toString();
    h.UiContext.rids = rdocs.map(r => String(r._id));
    Object.assign(d, {
        page_name: 'record_main', source, reset, verdicts, scope: !mixed && scope.label,
        eventOptions, langOptions,
        previous: page > 1 && href(page - 1),
        next: rdocs.length >= h.ctx.setting.get('pagination.record') && href(page + 1),
        back: t && h.url(t.rule === 'homework' ? 'homework_detail' : 'contest_detail', { tid: t.docId }),
    });
    h.response.template = 'sitoj_records.html';
}

/**
 * 格式化 Hydro 测试点消息，支持字符串或带 {0}/{1} 占位符的 { message, params } 对象。
 */
export function formatJudgeMessage(
    raw: unknown,
    translate?: (key: string) => string,
): string {
    if (typeof raw === 'string') return raw;
    if (!raw || typeof raw !== 'object') return '';
    const obj = raw as { message?: unknown; params?: unknown };
    if (typeof obj.message !== 'string' || !obj.message) return '';
    const base = typeof translate === 'function' ? translate(obj.message) || obj.message : obj.message;
    if (!Array.isArray(obj.params) || !obj.params.length) return base;
    return base.replace(/\{(\d+)\}/g, (match, idxStr) => {
        const idx = Number(idxStr);
        return idx >= 0 && idx < obj.params.length && obj.params[idx] !== undefined && obj.params[idx] !== null
            ? String(obj.params[idx])
            : match;
    });
}

/**
 * 重构提交详情页（sitoj_record.html）：
 * 严格承接 lib/sharing.ts 已经鉴权过滤后的 rdoc（绝不绕过共享权限重读源码）。
 */
export function recordDetailPage(h: Handler) {
    const d = h.response.body;
    const { rdoc, pdoc, udoc, tdoc } = d || {};
    if (!rdoc) return;

    const rid = String(rdoc._id);
    const statusCode = typeof rdoc.status === 'number' ? rdoc.status : 0;
    const isPending = pending(statusCode);
    const isPretest = String(rdoc.contest || '') === '0'.repeat(24);
    const rawCases: Array<{
        id?: number;
        subtaskId?: number;
        status: number;
        time?: number;
        memory?: number;
        score?: number;
        message?: string | { message?: string; params?: unknown[] };
    }> = Array.isArray(rdoc.testCases) ? rdoc.testCases : [];
    const translator = typeof h.translate === 'function' ? h.translate.bind(h) : undefined;

    let failedCaseIndex: number | undefined;
    const cases = rawCases.map((tc, index) => {
        const num = typeof tc.id === 'number' && tc.id > 0 ? tc.id : index + 1;
        if (!failedCaseIndex && tc.status !== 1) failedCaseIndex = num;
        const msg = formatJudgeMessage(tc.message, translator);
        return {
            index: num,
            subtaskId: tc.subtaskId,
            status: tc.status,
            statusText: verdict(tc.status),
            stateClass: tc.status === 1 ? 'sj-ok' : pending(tc.status) ? 'sj-pending' : 'sj-fail',
            time: formatTimeMs(tc.time),
            memory: formatMemoryKb(tc.memory),
            score: typeof tc.score === 'number' ? tc.score : null,
            message: msg,
        };
    });

    const compilerTexts: string[] = Array.isArray(rdoc.compilerTexts)
        ? rdoc.compilerTexts.map((item: unknown) =>
            typeof item === 'string' ? item : String((item as { message?: string })?.message || ''),
        ).filter(Boolean)
        : [];
    const compilerOutput = compilerTexts.join('\n');
    const compileDiagnostics = parseCompileErrorLines(compilerTexts);
    const diagnosis = beginnerDiagnosis(statusCode, {
        compilerTexts,
        failedCaseIndex,
        score: typeof rdoc.score === 'number' ? rdoc.score : undefined,
    });

    const submitAt = rdoc.judgeAt || (typeof rdoc._id?.getTimestamp === 'function' ? rdoc._id.getTimestamp() : null);
    const submitTime = submitAt
        ? moment(submitAt).tz('Asia/Shanghai').format('YYYY-MM-DD HH:mm:ss')
        : '';

    const langLabel = SettingModel.langs?.[rdoc.lang]?.display || rdoc.lang || '-';
    const sourceName = tdoc
        ? (tdoc.rule === 'homework' ? '作业' : '比赛') + ' · ' + tdoc.title
        : isPretest
            ? '试运行'
            : rdoc.contest
                ? '任务提交'
                : h.domain._id === 'system' ? '公开练习' : '团队练习 · ' + h.domain.name;
    const scopeLabel = rdoc.contest && !tdoc ? '仅本人可见' : scopeFor(h, tdoc).label;

    const rawCode = typeof rdoc.code === 'string' ? rdoc.code : '';
    const codeLines = rawCode ? rawCode.replace(/\r\n/g, '\n').split('\n') : [];
    const highlightedCode = rawCode ? highlightCode(rawCode, rdoc.lang) : '';
    const errorLineSet = new Set(compileDiagnostics.map((item) => item.line));

    // sharing.ts 在共享给同学看文本代码时会标记 sitSharedText = true，不开放原文件下载
    const canDownload = !h.UiContext?.sitSharedText && !!(rawCode || rdoc.files?.code);
    const canRejudge = h.user.hasPerm(PERM.PERM_REJUDGE);
    const canCancel = isPending && h.user.hasPerm(PERM.PERM_REJUDGE);

    const problemHref = pdoc?.docId
        ? h.url('problem_detail', { pid: pdoc.docId, query: cleanQuery(tdoc ? { tid: tdoc.docId } : {}) })
        : '';
    const userHref = udoc?._id ? h.url('user_detail', { uid: udoc._id }) : '';
    const recordsHref = h.url('record_main', {
        query: cleanQuery({
            ...(pdoc?.docId ? { pid: pdoc.docId } : {}),
            ...(tdoc ? { tid: tdoc.docId } : {}),
        }),
    });
    const classicHref = h.url('record_detail', { rid, query: cleanQuery({ classic: 1 }) });
    const downloadHref = canDownload ? h.url('record_detail', { rid, query: cleanQuery({ download: 'true' }) }) : '';
    const rawSocket = h.UiContext.socketUrl || ('/d/' + encodeURIComponent(h.domain._id) + '/record-detail-conn?rid=' + encodeURIComponent(rid));
    const wsBase = normalizeWsBase(rawSocket);
    const wsUrl = `${wsBase}?rid=${encodeURIComponent(rid)}`;

    d.sitojRecord = {
        rid,
        statusCode,
        statusText: verdict(statusCode),
        isPending,
        isPretest,
        stateClass: statusCode === 1 ? 'pass' : isPending ? 'pending' : 'fail',
        score: typeof rdoc.score === 'number' ? rdoc.score : null,
        progress: typeof rdoc.progress === 'number' ? Math.round(rdoc.progress) : null,
        time: formatTimeMs(rdoc.time),
        memory: formatMemoryKb(rdoc.memory),
        lang: rdoc.lang || '',
        langLabel,
        codeLength: rawCode ? `${rawCode.length} B` : (rdoc.codeLength ? `${rdoc.codeLength} B` : '-'),
        submitTime,
        sourceName,
        scopeLabel,
        problemTitle: pdoc ? `${pdoc.pid || 'P' + pdoc.docId}　${pdoc.title}` : `题目 #${rdoc.pid}`,
        problemHref,
        authorName: udoc?.displayName && h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO)
            ? `${udoc.displayName} (${udoc.uname})`
            : (udoc?.uname || `用户 ${rdoc.uid}`),
        userHref,
        recordsHref,
        classicHref,
        downloadHref,
        canRejudge,
        canCancel,
        diagnosis,
        compilerOutput,
        compileDiagnostics,
        cases,
        hasCode: !!rawCode,
        rawCode,
        highlightedCode,
        codeLineCount: codeLines.length,
        errorLines: Array.from(errorLineSet),
        hasAttachmentOnly: !rawCode && !!rdoc.files?.code,
    };

    if (h.UiContext?.sit) {
        h.UiContext.sit.recordDetail = {
            rid,
            isPending,
            wsUrl,
            detailUrl: h.url('record_detail', { rid }),
        };
    }

    d.page_name = 'record_detail';
    h.response.template = 'sitoj_record.html';
}
