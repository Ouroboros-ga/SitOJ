import {
    ContestModel, DomainModel, Handler, ObjectId, PERM, PRIV, ProblemModel, TrainingModel, UserModel, moment,
    type Context,
} from 'hydrooj';
import { extractTrainingProblemEntries, type ProblemSummary } from '../../sitoj-tools/lib/training-bridge';
import { memberships } from './dashboard';
import { invalidateLibraryTagCache, loadDomainTopicsById } from './library';
import { describeDifficulty, DIFFICULTY_TIERS, parseDifficultyFilter } from './library-core';
import { cleanQuery } from './url-safe';
import {
    canHideImportedForEvent,
    isShareAllowed,
    mergeAutoUnhidePids,
    parsePublishSelectionTokens,
    planMultiSourceImport,
} from './publishing-core';
import { policyOf } from './sharing';

const fields = ['title', 'pid', 'docId', 'difficulty', 'tag', 'hidden', 'owner', 'maintainer', 'reference'] as const;
const PAGE_SIZE = 20;

interface PickerSourceOption {
    id: string;
    name: string;
    isCurrent: boolean;
    isPublic: boolean;
    canReadProblems: boolean;
    canReadTrainings: boolean;
}

function toProblemSummary(doc: any): ProblemSummary {
    return {
        docId: doc.docId,
        pid: doc.pid || undefined,
        title: doc.title || `题目 ${doc.docId}`,
        hidden: Boolean(doc.hidden),
        reference: doc.reference
            ? { domainId: doc.reference.domainId, pid: doc.reference.pid }
            : undefined,
    };
}

function formatPickerProblem(doc: any, sourceDomainId: string, sourceDomainName: string) {
    const diff = describeDifficulty(doc.difficulty);
    return {
        docId: doc.docId as number,
        pid: doc.pid ? String(doc.pid) : undefined,
        title: String(doc.title || `题目 ${doc.docId}`),
        difficulty: typeof doc.difficulty === 'number' ? doc.difficulty : 0,
        difficultyLabel: diff.label,
        difficultyTier: diff.tierId,
        tag: Array.isArray(doc.tag) ? doc.tag : [],
        hidden: Boolean(doc.hidden),
        sourceDomainId,
        sourceDomainName,
        reference: doc.reference ? { domainId: doc.reference.domainId, pid: doc.reference.pid } : undefined,
    };
}

async function loadReadableSources(h: Handler): Promise<PickerSourceOption[]> {
    const targetDomainId = h.domain._id;
    const joined = await memberships(h);
    const domainIds = Array.from(new Set([targetDomainId, 'system', ...joined.map((g) => g.id)]));
    const domainDocs = await DomainModel.getMulti({ _id: { $in: domainIds } })
        .project({ _id: 1, name: 1, share: 1 })
        .toArray();
    const docMap = new Map(domainDocs.map((d: any) => [d._id as string, d]));

    const userMap = new Map(joined.map((g) => [g.id, g.user]));
    if (!userMap.has(targetDomainId)) userMap.set(targetDomainId, h.user);
    if (!userMap.has('system')) {
        const sysUser = await UserModel.getById('system', h.user._id).catch(() => null);
        if (sysUser) userMap.set('system', sysUser);
    }

    const sources: PickerSourceOption[] = [];
    for (const id of domainIds) {
        const ddoc = docMap.get(id);
        const u = userMap.get(id);
        if (!ddoc || !u || !u.hasPerm(PERM.PERM_VIEW)) continue;
        const canReadProblems = Boolean(u.hasPerm(PERM.PERM_VIEW_PROBLEM));
        const canReadTrainings = Boolean(u.hasPerm(PERM.PERM_VIEW_TRAINING));
        if (!canReadProblems && !canReadTrainings) continue;

        const isCurrent = id.toLowerCase() === targetDomainId.toLowerCase();
        const isSourceAdmin = Boolean(u.hasPerm(PERM.PERM_EDIT_DOMAIN));
        // 外部来源仅展示：system 公共总题库，或已授权 share 给当前团队 / 当前教师管理的题库团队
        if (!isCurrent && id !== 'system' && !isShareAllowed(ddoc.share, targetDomainId, isSourceAdmin, true)) {
            continue;
        }
        sources.push({
            id,
            name: id === 'system' ? '公共总题库（全校）' : String(ddoc.name || id),
            isCurrent,
            isPublic: id === 'system',
            canReadProblems,
            canReadTrainings,
        });
    }

    sources.sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (a.isPublic !== b.isPublic) return a.isPublic ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
    });
    return sources;
}

async function resolveInitialSelections(h: Handler, existingPids: number[] | undefined) {
    const currentDomainId = h.domain._id;
    const currentDomainName = h.domain.name || currentDomainId;

    if (existingPids) {
        const pdict = existingPids.length
            ? await ProblemModel.getList(
                currentDomainId,
                existingPids,
                h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || h.user._id,
                false,
                [...fields],
                true,
            )
            : {};
        return existingPids.map((docId) => {
            const p = pdict[docId];
            return p
                ? formatPickerProblem(p, currentDomainId, currentDomainName)
                : { docId, unavailable: true, title: '题目不可用', sourceDomainId: currentDomainId, sourceDomainName: currentDomainName };
        });
    }

    const parsed = parsePublishSelectionTokens(h.request.query.sitoj_pids, h.request.query.sitoj_source, currentDomainId);
    if (!parsed.length) return [];

    const bySource = new Map<string, string[]>();
    for (const item of parsed) {
        const list = bySource.get(item.sourceDomainId) || [];
        list.push(item.token);
        bySource.set(item.sourceDomainId, list);
    }

    const resolvedMap = new Map<string, ReturnType<typeof formatPickerProblem>>();
    const sourceNameMap = new Map<string, string>([[currentDomainId, currentDomainName]]);

    for (const [sourceDomainId, tokens] of bySource.entries()) {
        const [ddoc, sourceUser] = await Promise.all([
            sourceDomainId === currentDomainId ? Promise.resolve(h.domain) : DomainModel.get(sourceDomainId),
            sourceDomainId === currentDomainId ? Promise.resolve(h.user) : UserModel.getById(sourceDomainId, h.user._id),
        ]);
        if (!ddoc || !sourceUser || !sourceUser.hasPerm(PERM.PERM_VIEW) || !sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM)) {
            continue;
        }
        const sName = sourceDomainId === 'system' ? '公共总题库（全校）' : String(ddoc.name || sourceDomainId);
        sourceNameMap.set(sourceDomainId, sName);

        const named = tokens.filter((v) => !/^\d+$/.test(v));
        const legacy = named.length
            ? await ProblemModel.getMulti(sourceDomainId, { pid: { $in: named } }, ['pid', 'docId']).toArray()
            : [];
        const pidToDocId = new Map(legacy.map((p: any) => [String(p.pid), p.docId as number]));
        const docIds = Array.from(new Set(
            tokens.map((v) => pidToDocId.get(v) || Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0),
        ));
        if (!docIds.length) continue;

        const pdict = await ProblemModel.getList(
            sourceDomainId,
            docIds,
            sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || h.user._id,
            false,
            [...fields],
            true,
        );

        for (const token of tokens) {
            const docId = pidToDocId.get(token) || Number(token);
            const p = pdict[docId];
            if (p) {
                resolvedMap.set(`${sourceDomainId.toLowerCase()}::${token.toLowerCase()}`, formatPickerProblem(p, sourceDomainId, sName));
            }
        }
    }

    return parsed.map((item) => {
        const key = `${item.sourceDomainId.toLowerCase()}::${item.token.toLowerCase()}`;
        const hit = resolvedMap.get(key);
        if (hit) return hit;
        const numId = Number(item.token);
        return {
            docId: Number.isSafeInteger(numId) && numId > 0 ? numId : 0,
            pid: item.token,
            unavailable: true,
            title: '题目不可用',
            sourceDomainId: item.sourceDomainId,
            sourceDomainName: sourceNameMap.get(item.sourceDomainId) || item.sourceDomainId,
        };
    });
}

export async function publishingPage(h: Handler, homework: boolean) {
    const d = h.response.body;
    const t = d.tdoc;
    const [selected, groups, sources, domainTopics] = await Promise.all([
        resolveInitialSelections(h, t?.pids),
        UserModel.listGroup(h.domain._id, h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) ? undefined : h.user._id),
        loadReadableSources(h),
        loadDomainTopicsById(h.domain._id).catch(() => []),
    ]);
    const kind = homework ? 'homework' : 'contest';
    const zone = h.user.timeZone;
    const start = homework ? moment.tz(d.dateBeginText + ' ' + d.timeBeginText, 'YYYY-M-D H:mm', zone) : d.beginAt;
    const due = homework && moment.tz(d.datePenaltyText + ' ' + d.timePenaltyText, 'YYYY-M-D H:mm', zone);
    const preset = h.request.query.sitoj_title;
    const penalty = t?.penaltyRules || {};
    const one = Object.keys(penalty);
    const fraction = !one.length ? '1' : one.length === 1 && one[0] === '0' &&
        [1, 0.9, 0.8, 0.5].includes(penalty[0]) ? String(penalty[0]) : 'custom';
    const title = t ? '编辑' + (homework ? '作业' : '比赛') : homework ? '布置作业' : '创建比赛';

    h.UiContext.sit.frame = null;
    h.UiContext.sit.publisher = {
        homework,
        editing: !!t,
        policy: policyOf(h),
        problems: h.url('problem_main'),
        catalogUrl: h.url('sitoj_publish_catalog'),
        resolveUrl: h.url('sitoj_publish_resolve'),
        currentDomainId: h.domain._id,
        currentDomainName: h.domain.name,
        canCreateProblem: h.user.hasPerm(PERM.PERM_CREATE_PROBLEM),
        canHide: h.user.hasPerm(PERM.PERM_EDIT_PROBLEM),
        sources,
        topics: domainTopics.map((item) => item.tag),
        difficultyTiers: DIFFICULTY_TIERS.map((tier) => ({ id: tier.id, label: `${tier.label}（${tier.rangeLabel}）` })),
        create: h.user.hasPerm(homework ? PERM.PERM_CREATE_HOMEWORK : PERM.PERM_CREATE_CONTEST)
            ? h.url(kind + '_create') : '',
        selected,
    };

    Object.assign(d, {
        page_name: 'sitoj_publish',
        title,
        homework,
        kind: homework ? '作业' : '比赛',
        targetTitle: t?.title || (typeof preset === 'string' ? preset : ''),
        start: start.format('YYYY-MM-DDTHH:mm'),
        due: due && due.format('YYYY-MM-DDTHH:mm'),
        timeZone: zone === 'Asia/Shanghai' ? '北京时间' : zone,
        groups: groups.filter((g) => !Number.isSafeInteger(Number(g.name))).map((g) => g.name),
        fraction,
        defaultDays: t ? d.extensionDays : 0,
        access: t?.assign?.length ? 'assign' : t?._code ? 'invite' : 'public',
        lock: t?.lockAt ? Math.round((+t.endAt - +t.lockAt) / 60000) : '',
        canHide: h.user.hasPerm(PERM.PERM_EDIT_PROBLEM),
        canCreateProblem: h.user.hasPerm(PERM.PERM_CREATE_PROBLEM),
        sources,
        topics: domainTopics.map((item) => item.tag),
        difficultyTiers: DIFFICULTY_TIERS,
        createLink: h.user.hasPerm(PERM.PERM_CREATE_PROBLEM) && h.url('problem_create'),
        filesLink: t && h.url(homework ? 'homework_files' : 'contest_manage', { tid: t.docId }),
        cancelLink: t ? h.url(kind + '_detail', { tid: t.docId }) : h.url(kind + '_main', { query: cleanQuery({ manage: 1, here: 1 }) }),
    });
    h.response.template = 'sitoj_publish.html';
}

export class PublishCatalogHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const allowed = [
            PERM.PERM_CREATE_HOMEWORK, PERM.PERM_EDIT_HOMEWORK,
            PERM.PERM_CREATE_CONTEST, PERM.PERM_EDIT_CONTEST,
            PERM.PERM_CREATE_TRAINING, PERM.PERM_EDIT_TRAINING,
            PERM.PERM_EDIT_DOMAIN,
        ].some((p) => this.user.hasPerm(p));
        if (!allowed) this.checkPerm(PERM.PERM_CREATE_HOMEWORK);
    }

    async get() {
        const limiter = (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate;
        if (typeof limiter === 'function') {
            await limiter.call(this, 'sitoj_publish_catalog', 60, 60);
        }

        const mode = String(this.request.query.mode || 'problems').trim().toLowerCase();
        const sourceDomainId = String(this.request.query.source || this.domain._id).trim() || this.domain._id;
        const targetDomainId = this.domain._id;

        const [sourceDomain, sourceUser] = await Promise.all([
            sourceDomainId === targetDomainId ? Promise.resolve(this.domain) : DomainModel.get(sourceDomainId),
            sourceDomainId === targetDomainId ? Promise.resolve(this.user) : UserModel.getById(sourceDomainId, this.user._id),
        ]);

        if (!sourceDomain || !sourceUser || !sourceUser.hasPerm(PERM.PERM_VIEW)) {
            this.response.status = 403;
            this.response.body = { error: { message: '暂无权访问所选题库团队。' } };
            return;
        }

        const isExternal = sourceDomainId.toLowerCase() !== targetDomainId.toLowerCase();
        const sourceDomainName = sourceDomainId === 'system' ? '公共总题库（全校）' : String(sourceDomain.name || sourceDomainId);
        const isSourceAdmin = Boolean(sourceUser.hasPerm(PERM.PERM_EDIT_DOMAIN));
        const shareAllowed = !isExternal || isShareAllowed((sourceDomain as any).share, targetDomainId, isSourceAdmin, true);
        const canImport = !isExternal || (shareAllowed && this.user.hasPerm(PERM.PERM_CREATE_PROBLEM));

        if (mode === 'trainings') {
            if (!sourceUser.hasPerm(PERM.PERM_VIEW_TRAINING) || !sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM)) {
                this.response.status = 403;
                this.response.body = { error: { message: '暂无权查看该团队的题单与题目。' } };
                return;
            }
            const rawTrainings = await TrainingModel.getMulti(sourceDomainId, {}).sort({ pin: -1, _id: -1 }).limit(100).toArray();
            const trainings = rawTrainings.map((tr: any) => ({
                id: tr.docId.toHexString(),
                title: tr.title,
                problemCount: TrainingModel.getPids(tr.dag || []).length,
            }));

            const requestedTid = typeof this.request.query.tid === 'string' ? this.request.query.tid.trim() : '';
            const chosen = requestedTid ? rawTrainings.find((tr: any) => tr.docId.toHexString() === requestedTid) : rawTrainings[0];

            const chapters: Array<{
                index: number;
                chapterTitle: string;
                entries: ReturnType<typeof formatPickerProblem>[];
            }> = [];

            if (chosen) {
                const pids = TrainingModel.getPids(chosen.dag || [])
                    .map((x: any) => (typeof x === 'number' ? x : Number.parseInt(String(x), 10)))
                    .filter((x: number) => Number.isSafeInteger(x) && x > 0);
                const pdict = pids.length
                    ? await ProblemModel.getList(
                        sourceDomainId,
                        pids,
                        sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || this.user._id,
                        false,
                        [...fields],
                        true,
                    )
                    : {};
                const summaryMap: Record<number, ProblemSummary> = {};
                for (const [k, v] of Object.entries(pdict)) {
                    summaryMap[Number(k)] = toProblemSummary(v);
                }
                const entries = extractTrainingProblemEntries(chosen.dag || [], summaryMap);
                const byTitle = new Map<string, { index: number; chapterTitle: string; entries: ReturnType<typeof formatPickerProblem>[] }>();
                for (const entry of entries) {
                    const pdoc = pdict[entry.docId];
                    if (!pdoc) continue;
                    let group = byTitle.get(entry.chapterTitle);
                    if (!group) {
                        group = { index: chapters.length + 1, chapterTitle: entry.chapterTitle, entries: [] };
                        byTitle.set(entry.chapterTitle, group);
                        chapters.push(group);
                    }
                    group.entries.push(formatPickerProblem(pdoc, sourceDomainId, sourceDomainName));
                }
            }

            this.response.body = {
                mode: 'trainings',
                sourceDomainId,
                sourceDomainName,
                isExternal,
                canImport,
                shareBlockedReason: !shareAllowed
                    ? `来源团队「${sourceDomainName}」未允许当前团队引用题目。`
                    : (isExternal && !this.user.hasPerm(PERM.PERM_CREATE_PROBLEM) ? '当前团队缺少新建题目权限，无法引入外部题目。' : ''),
                trainings,
                selectedTid: chosen ? chosen.docId.toHexString() : '',
                chapters,
            };
            return;
        }

        if (!sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM)) {
            this.response.status = 403;
            this.response.body = { error: { message: '暂无权浏览该团队题库。' } };
            return;
        }

        const keyword = typeof this.request.query.keyword === 'string' ? this.request.query.keyword.trim().slice(0, 120) : '';
        const topic = typeof this.request.query.topic === 'string' ? this.request.query.topic.trim().slice(0, 100) : '';
        const level = typeof this.request.query.level === 'string' ? this.request.query.level.trim() : '';
        const page = Math.max(1, Number.parseInt(String(this.request.query.page || '1'), 10) || 1);

        const query: Record<string, any> = {};
        if (!sourceUser.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN)) {
            query.$or = [{ hidden: { $ne: true } }, { owner: this.user._id }, { maintainer: this.user._id }];
        }
        const andClauses: Record<string, any>[] = [];
        if (topic) andClauses.push({ tag: topic });
        const diffCondition = parseDifficultyFilter(level);
        if (diffCondition !== null) andClauses.push({ difficulty: diffCondition });
        if (keyword) {
            const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            const idNum = Number(keyword.replace(/^P/i, ''));
            andClauses.push({
                $or: [
                    { title: pattern },
                    { pid: pattern },
                    ...(Number.isSafeInteger(idNum) && idNum > 0 ? [{ docId: idNum }] : []),
                ],
            });
        }
        if (andClauses.length) query.$and = andClauses;

        const [total, rawDocs, topics] = await Promise.all([
            ProblemModel.count(sourceDomainId, query),
            ProblemModel.getMulti(sourceDomainId, query, [...fields])
                .sort({ docId: 1 })
                .skip((page - 1) * PAGE_SIZE)
                .limit(PAGE_SIZE)
                .toArray(),
            loadDomainTopicsById(sourceDomainId).catch(() => []),
        ]);

        const ppcount = Math.max(1, Math.ceil(total / PAGE_SIZE));
        this.response.body = {
            mode: 'problems',
            sourceDomainId,
            sourceDomainName,
            isExternal,
            canImport,
            shareBlockedReason: !shareAllowed
                ? `来源团队「${sourceDomainName}」未允许当前团队引用题目。`
                : (isExternal && !this.user.hasPerm(PERM.PERM_CREATE_PROBLEM) ? '当前团队缺少新建题目权限，无法引入外部题目。' : ''),
            page,
            ppcount,
            total,
            topics: topics.map((item) => item.tag),
            pdocs: rawDocs.map((doc: any) => formatPickerProblem(doc, sourceDomainId, sourceDomainName)),
        };
    }
}

export class PublishResolveHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
    }

    async post() {
        const limiter = (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate;
        if (typeof limiter === 'function') {
            await limiter.call(this, 'sitoj_publish_resolve', 60, 30);
        }

        const targetDomainId = this.domain._id;
        const body = (this.request.body || {}) as Record<string, unknown>;
        const mode = body.mode === 'commit' ? 'commit' : 'preview';
        const kind = body.kind === 'contest' ? 'contest' : 'homework';
        const requestedHideImported = body.hideImported === true || body.hideImported === '1' || body.hideImported === 'true';
        // 仅当操作者具备目标团队编辑题目权限时，才允许以隐藏态引入新题（防止无权编辑者引入后无法自动公开）
        const hideImported = canHideImportedForEvent(this.user.hasPerm(PERM.PERM_EDIT_PROBLEM), requestedHideImported);

        const requiredPerm = kind === 'homework'
            ? (this.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) || this.user.hasPerm(PERM.PERM_EDIT_HOMEWORK))
            : (this.user.hasPerm(PERM.PERM_CREATE_CONTEST) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST));
        if (!requiredPerm) {
            this.response.status = 403;
            this.response.body = { error: { message: `当前团队缺少创建或编辑${kind === 'homework' ? '作业' : '比赛'}的权限。` } };
            return;
        }

        let rawItems: Array<{ domainId?: string; sourceDomainId?: string; docId?: number | string }> = [];
        if (Array.isArray(body.items)) {
            rawItems = body.items as typeof rawItems;
        } else if (typeof body.items === 'string') {
            try {
                const parsed = JSON.parse(body.items);
                if (Array.isArray(parsed)) rawItems = parsed;
            } catch {
                rawItems = [];
            }
        }

        const normalizedItems = rawItems
            .map((it) => ({
                sourceDomainId: String(it.sourceDomainId || it.domainId || targetDomainId).trim() || targetDomainId,
                docId: Number.parseInt(String(it.docId ?? ''), 10),
            }))
            .filter((it) => Number.isSafeInteger(it.docId) && it.docId > 0);

        if (!normalizedItems.length) {
            this.response.status = 400;
            this.response.body = { error: { message: '请至少选择一道题。' } };
            return;
        }
        if (normalizedItems.length > 200) {
            this.response.status = 400;
            this.response.body = { error: { message: '单次最多选择 200 道题目。' } };
            return;
        }

        const sourceIds = Array.from(new Set(normalizedItems.map((i) => i.sourceDomainId)));
        const sourceDomains = new Map<string, any>();
        const sourceUsers = new Map<string, any>();
        const sourceProblemMaps = new Map<string, Record<number, any>>();

        for (const sid of sourceIds) {
            const [sdom, suser] = await Promise.all([
                sid === targetDomainId ? Promise.resolve(this.domain) : DomainModel.get(sid),
                sid === targetDomainId ? Promise.resolve(this.user) : UserModel.getById(sid, this.user._id),
            ]);
            if (!sdom || !suser || !suser.hasPerm(PERM.PERM_VIEW) || !suser.hasPerm(PERM.PERM_VIEW_PROBLEM)) {
                this.response.status = 403;
                this.response.body = { error: { message: `暂无权读取来源团队「${sdom?.name || sid}」的题目。` } };
                return;
            }
            sourceDomains.set(sid, sdom);
            sourceUsers.set(sid, suser);

            const idsInSource = Array.from(new Set(
                normalizedItems.filter((i) => i.sourceDomainId === sid).map((i) => i.docId),
            ));
            const pdict = await ProblemModel.getList(
                sid,
                idsInSource,
                suser.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || this.user._id,
                false,
                [...fields],
                true,
            );
            sourceProblemMaps.set(sid, pdict);
        }

        const multiInputs = [];
        for (const item of normalizedItems) {
            const pdoc = sourceProblemMaps.get(item.sourceDomainId)?.[item.docId];
            if (!pdoc) {
                this.response.status = 400;
                this.response.body = { error: { message: `题目 #${item.docId} 不存在或无查看权限，请移除后重试。` } };
                return;
            }
            const sdom = sourceDomains.get(item.sourceDomainId);
            multiInputs.push({
                sourceDomainId: item.sourceDomainId,
                sourceDomainName: item.sourceDomainId === 'system' ? '公共总题库（全校）' : String(sdom?.name || item.sourceDomainId),
                problem: toProblemSummary(pdoc),
            });
        }

        const externalInputs = multiInputs.filter((i) => i.sourceDomainId.toLowerCase() !== targetDomainId.toLowerCase());
        let existingTargetProblems: ProblemSummary[] = [];
        const visibleTargetIds = new Set<number>();
        if (externalInputs.length > 0) {
            const originDomainIds = Array.from(new Set(
                externalInputs.map((i) => i.problem.reference?.domainId ?? i.sourceDomainId),
            ));
            const refDocs = await ProblemModel.getMulti(targetDomainId, {
                'reference.domainId': { $in: originDomainIds },
            } as any, [...fields]).toArray();
            const directOriginIds = externalInputs
                .filter((i) => (i.problem.reference?.domainId ?? i.sourceDomainId).toLowerCase() === targetDomainId.toLowerCase())
                .map((i) => i.problem.reference?.pid ?? i.problem.docId);
            const directDocs = directOriginIds.length
                ? Object.values(await ProblemModel.getList(targetDomainId, directOriginIds, true, false, [...fields], true))
                : [];
            // 保留不可见副本参与匹配，避免把它误判为待新建题目。
            for (const doc of [...refDocs, ...directDocs]) {
                existingTargetProblems.push(toProblemSummary(doc));
                if (ProblemModel.canViewBy(doc, this.user)) visibleTargetIds.add(doc.docId);
            }
        }

        const plan = planMultiSourceImport({
            targetDomainId,
            items: multiInputs,
            existingTargetProblems,
            hideImported,
            hideExistingTarget: false,
        });

        // 严格权限与跨团队 share 预检查（preview 与 commit 共用同一套红线）
        if (plan.items.some(({ action }) => action.action === 'reuse_existing_copy' && !visibleTargetIds.has(action.targetDocId))) {
            this.response.status = 403;
            this.response.body = { error: { message: '无权查看目标团队中待复用的题目，请重新选题。' } };
            return;
        }
        if (plan.summary.newImportCount > 0 && !this.user.hasPerm(PERM.PERM_CREATE_PROBLEM)) {
            this.response.status = 403;
            this.response.body = { error: { message: '引入外部题库题目需要当前团队的「新建题目」权限。' } };
            return;
        }

        const originDomainCache = new Map<string, any>();
        for (const planned of plan.items) {
            if (planned.action.action !== 'copy_from_origin') continue;
            const originId = planned.action.originDomainId;
            let originDoc = originDomainCache.get(originId);
            if (!originDoc) {
                originDoc = sourceDomains.get(originId) || await DomainModel.get(originId);
                originDomainCache.set(originId, originDoc);
            }
            if (!originDoc) {
                this.response.status = 400;
                this.response.body = { error: { message: `题目「${planned.action.title}」的原始来源团队「${originId}」不存在。` } };
                return;
            }
            const sourceUser = sourceUsers.get(planned.sourceDomainId);
            const isCurrentSource = originId.toLowerCase() === planned.sourceDomainId.toLowerCase();
            const isSourceAdmin = Boolean(sourceUser?.hasPerm(PERM.PERM_EDIT_DOMAIN));
            if (!isShareAllowed(originDoc.share, targetDomainId, isSourceAdmin, isCurrentSource)) {
                this.response.status = 403;
                this.response.body = {
                    error: {
                        message: `来源团队「${originDoc.name || originDoc._id}」尚未允许向当前团队引用题目。`,
                    },
                };
                return;
            }
        }

        if (mode === 'preview') {
            this.response.body = {
                ok: true,
                mode: 'preview',
                summary: plan.summary,
                items: plan.items.map((entry) => ({
                    sourceDomainId: entry.sourceDomainId,
                    sourceDomainName: entry.sourceDomainName,
                    sourceDocId: entry.action.sourceDocId,
                    title: entry.action.title,
                    action: entry.action.action,
                    targetDocId: entry.action.action === 'copy_from_origin' ? null : entry.action.targetDocId,
                    hidden: entry.action.action === 'copy_from_origin' ? entry.action.hidden : entry.action.alreadyHidden,
                })),
            };
            return;
        }

        // commit 模式：幂等执行跨团队 reference 复制，同一批次同源题仅复制一次
        const resolvedPids: number[] = [];
        const importedDocIds: number[] = [];
        const copiedByOrigin = new Map<string, number>();

        for (const planned of plan.items) {
            const act = planned.action;
            if (act.action === 'reuse_same_domain' || act.action === 'reuse_existing_copy') {
                resolvedPids.push(act.targetDocId);
            } else {
                const originKey = `${act.originDomainId.toLowerCase()}::${act.originDocId}`;
                let targetDocId = copiedByOrigin.get(originKey);
                if (!targetDocId) {
                    targetDocId = await ProblemModel.copy(
                        act.originDomainId,
                        act.originDocId,
                        targetDomainId,
                        undefined,
                        act.hidden,
                    );
                    copiedByOrigin.set(originKey, targetDocId);
                    importedDocIds.push(targetDocId);
                }
                resolvedPids.push(targetDocId);
            }
        }

        if (importedDocIds.length > 0) {
            invalidateLibraryTagCache(targetDomainId);
        }

        this.response.body = {
            ok: true,
            mode: 'commit',
            resolvedPids: Array.from(new Set(resolvedPids)),
            importedDocIds,
            summary: plan.summary,
        };
    }
}

const activeAutoUnhideLocks = new Set<string>();

export function installPublishing(ctx: Context) {
    ctx.Route('sitoj_publish_catalog', '/domain/publish/catalog', PublishCatalogHandler);
    ctx.Route('sitoj_publish_resolve', '/domain/publish/resolve', PublishResolveHandler);

    // 作业创建/保存后合并待自动公开题号：(既有 ∪ 新增) ∩ 保存后的 tdoc.pids
    ctx.on('handler/after/HomeworkEdit#post', async (h: Handler) => {
        if (!h.user.hasPerm(PERM.PERM_EDIT_PROBLEM)) return;
        const redirectUrl = String(h.response.redirect || h.response.body?.url || '');
        const match = /\/homework\/([a-f0-9]{24})/i.exec(redirectUrl);
        if (!match || !ObjectId.isValid(match[1])) return;
        const tid = new ObjectId(match[1]);
        const rawIncoming = typeof h.request.body?.sitojAutoUnhidePids === 'string'
            ? h.request.body.sitojAutoUnhidePids
            : '';
        try {
            const tdoc = await ContestModel.get(h.domain._id, tid) as (
                NonNullable<Awaited<ReturnType<typeof ContestModel.get>>> & { sitojAutoUnhidePids?: number[] }
            ) | null;
            if (!tdoc) return;
            const existing = Array.isArray(tdoc.sitojAutoUnhidePids) ? tdoc.sitojAutoUnhidePids : [];
            if (!existing.length && !rawIncoming.trim()) return;
            const merged = mergeAutoUnhidePids(existing, rawIncoming, tdoc.pids);
            const changed = merged.length !== existing.length || merged.some((id, idx) => id !== existing[idx]);
            if (changed) {
                await ContestModel.edit(h.domain._id, tid, { sitojAutoUnhidePids: merged } as any);
            }
        } catch {
            // 非关键扩展字段写入失败时不影响作业创建主流程
        }
    });

    // 作业（含补交期）结束后，按 domainId:docId 加进程内去重锁安全自动公开待公开题目（单题容错，避免删题死循环）
    ctx.on('handler/after/HomeworkDetail#get', async (h: Handler) => {
        const tdoc = h.response.body?.tdoc as (NonNullable<Awaited<ReturnType<typeof ContestModel.get>>> & { sitojAutoUnhidePids?: number[] }) | undefined;
        if (!tdoc || !Array.isArray(tdoc.sitojAutoUnhidePids) || !tdoc.sitojAutoUnhidePids.length) return;
        if (!ContestModel.isDone(tdoc)) return;
        const domainId = h.domain._id;
        const lockKey = `${domainId}:${String(tdoc.docId)}`;
        if (activeAutoUnhideLocks.has(lockKey)) return;
        activeAutoUnhideLocks.add(lockKey);
        try {
            const fresh = await ContestModel.get(domainId, tdoc.docId) as (typeof tdoc) | null;
            if (!fresh || !Array.isArray(fresh.sitojAutoUnhidePids) || !fresh.sitojAutoUnhidePids.length) return;
            if (!ContestModel.isDone(fresh)) return;

            const remaining: number[] = [];
            let unhiddenAny = false;
            for (const pid of fresh.sitojAutoUnhidePids) {
                try {
                    const pdoc = await ProblemModel.get(domainId, pid);
                    if (!pdoc) continue; // 题目已被删除，直接从待公开清单移除
                    if (pdoc.hidden) {
                        await ProblemModel.edit(domainId, pid, { hidden: false });
                        unhiddenAny = true;
                    }
                } catch {
                    // 单题暂时写失败时保留该题重试，不阻塞其余题目公开
                    remaining.push(pid);
                }
            }
            await ContestModel.edit(domainId, fresh.docId, { sitojAutoUnhidePids: remaining } as any);
            if (unhiddenAny) invalidateLibraryTagCache(domainId);
        } catch {
            // 静默忽略并发或临时异常，不影响作业详情页正常浏览
        } finally {
            activeAutoUnhideLocks.delete(lockKey);
        }
    });
}
