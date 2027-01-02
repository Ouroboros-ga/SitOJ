import {
    ContestModel,
    DomainModel,
    Handler,
    moment,
    ObjectId,
    PERM,
    PRIV,
    ProblemModel,
    STATUS,
    SystemModel,
    TrainingModel,
    UserModel,
} from 'hydrooj';
import type { Context } from 'hydrooj';

/** 过滤 undefined/null 查询键，避免 HydroOJ 5.1.1 server.ts 调用 .toString() 崩溃。 */
function cleanQuery(query: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        out[key] = value;
    }
    return out;
}
import {
    aggregateCourseGrades,
    detectMixedScoringRules,
    type ContestScoreEntry,
    type ContestSelection,
    type GradeUser,
} from './lib/grade';
import {
    buildRosterTemplateCsv,
    executeRosterSync,
    planRosterSync,
    type RosterExecutionResult,
    type RosterStore,
    type RosterSyncPlan,
} from './lib/roster';
import {
    buildInviteShareText,
    buildTeamCreationPlan,
    generateInviteCode,
} from './lib/team-wizard';
import {
    extractTrainingProblemEntries,
    isShareAllowed,
    parseBridgeBooleanFlag,
    planProblemTransfer,
    validateBridgeForm,
    type ProblemSummary,
    type TrainingProblemEntry,
} from './lib/training-bridge';

interface RequestPayload {
    domainId?: string;
    csv?: string;
    action?: string;
    defaultPassword?: string;
    tids?: string | string[];
    group?: string;
    [key: string]: unknown;
}

function extractPayload(handler: Handler, args?: RequestPayload): RequestPayload {
    const reqBody = (handler.request?.body as RequestPayload | undefined) ?? {};
    return { ...reqBody, ...(args ?? {}) };
}

async function applyRateLimit(handler: Handler, op: string, period: number, max: number) {
    const limiter = (handler as Handler & { limitRate?: (name: string, p: number, m: number) => Promise<void> }).limitRate;
    if (typeof limiter === 'function') {
        await limiter.call(handler, op, period, max);
    }
}

function createHydroRosterStore(): RosterStore {
    return {
        async findUserByStudentId(studentId: string) {
            const doc = await UserModel.getMulti({ studentId }).limit(1).next();
            if (!doc) return null;
            return {
                _id: doc._id,
                uname: doc.uname,
                mail: doc.mail,
                studentId: doc.studentId,
            };
        },
        async findUserByUsername(uname: string) {
            const doc = await UserModel.getByUname('system', uname);
            if (!doc) return null;
            return {
                _id: doc._id,
                uname: doc.uname,
                mail: doc.mail,
                studentId: doc.studentId,
            };
        },
        async findUserByEmail(mail: string) {
            const doc = await UserModel.getByEmail('system', mail);
            if (!doc) return null;
            return {
                _id: doc._id,
                uname: doc.uname,
                mail: doc.mail,
                studentId: doc.studentId,
            };
        },
        async createUser(email: string, username: string, password: string) {
            const uid = await UserModel.create(email, username, password);
            await UserModel.setById(uid, { studentId: username });
            return uid;
        },
        async setUserStudentId(uid: number, studentId: string) {
            await UserModel.setById(uid, { studentId });
        },
        async setUserInDomain(domainId: string, uid: number, params: { join: boolean; displayName: string }) {
            await DomainModel.setUserInDomain(domainId, uid, params);
        },
        async listDomainGroups(domainId: string) {
            const groups = await UserModel.listGroup(domainId);
            return groups.map((g) => ({
                name: g.name,
                uids: g.uids,
            }));
        },
        async updateDomainGroup(domainId: string, name: string, uids: number[]) {
            await UserModel.updateGroup(domainId, name, uids);
        },
    };
}

class RosterSyncHandler extends Handler {
    async prepare({ domainId }: { domainId: string }) {
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        this.domain = await DomainModel.get(domainId);
    }

    async get() {
        if (this.request?.query?.template === '1') {
            this.binary(buildRosterTemplateCsv(), 'sitoj-roster-template.csv');
            return;
        }
        this.response.template = 'sitoj_roster_sync.html';
        this.response.body = {
            page_name: 'sitoj_roster_sync',
            domain: this.domain,
            csv: '',
            defaultPassword: '',
            canCreateSystemUser: this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM),
            templateUrl: this.url('sitoj_roster_sync', { query: cleanQuery({ template: 1 }) }),
            plan: null as RosterSyncPlan | null,
            result: null as RosterExecutionResult | null,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
        await applyRateLimit(this, 'sitoj_roster_sync', 60, 20);
        const domainId = this.domain?._id ?? args.domainId ?? 'system';
        const payload = extractPayload(this, args);
        const csv = typeof payload.csv === 'string' ? payload.csv : '';
        const action = typeof payload.action === 'string' ? payload.action : 'preview';
        const defaultPassword = typeof payload.defaultPassword === 'string' ? payload.defaultPassword : '';
        const canCreateSystemUser = this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
        const store = createHydroRosterStore();

        let plan: RosterSyncPlan | null = null;
        let result: RosterExecutionResult | null = null;
        let errorMessage = '';

        try {
            plan = await planRosterSync(csv, store, {
                domainId,
                canCreateSystemUser,
                defaultPassword,
            });

            if (action === 'execute') {
                if (!plan.canExecute) {
                    errorMessage = '当前预览结果存在错误、权限不足或无有效数据，无法执行同步。';
                } else {
                    result = await executeRosterSync(plan, store, { defaultPassword });
                }
            }
        } catch (err) {
            errorMessage = err instanceof Error ? err.message : '处理花名册同步时发生未知错误';
        }

        this.response.template = 'sitoj_roster_sync.html';
        this.response.body = {
            page_name: 'sitoj_roster_sync',
            domain: this.domain,
            csv: result ? '' : csv,
            defaultPassword: result ? '' : defaultPassword,
            canCreateSystemUser,
            templateUrl: this.url('sitoj_roster_sync', { query: cleanQuery({ template: 1 }) }),
            plan: result ? null : plan,
            result,
            errorMessage,
        };
    }
}

function getRuleLabel(rule: string): string {
    const map: Record<string, string> = {
        homework: '作业',
        acm: 'XCPC',
        oi: 'OI',
        ioi: 'IOI',
        strictioi: 'IOI(Strict)',
        ledo: '乐多',
    };
    return map[rule] ?? rule;
}

class GradeExportHandler extends Handler {
    async prepare({ domainId }: { domainId: string }) {
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        this.domain = await DomainModel.get(domainId);
    }

    // This multi-activity export reads full statuses, never a frozen projection.
    private checkGradeAccess(tdoc: any) {
        if (!tdoc || !this.user.hasPerm(tdoc.rule === 'homework'
            ? PERM.PERM_VIEW_HOMEWORK_SCOREBOARD : PERM.PERM_VIEW_CONTEST_SCOREBOARD)
            || !ContestModel.canShowScoreboard.call(this, tdoc)
            || (ContestModel.isLocked(tdoc) && !ContestModel.canViewHiddenScoreboard.call(this, tdoc))) {
            throw new Error('所选成绩暂不可查看，请核对权限或等待解榜。');
        }
    }

    private async loadPageData(domainId: string) {
        const [contests, groups] = await Promise.all([
            ContestModel.getMulti(domainId, {}).sort({ beginAt: -1, _id: -1 }).toArray(),
            UserModel.listGroup(domainId),
        ]);

        const contestItems = contests.map((c: any) => ({
            id: c.docId.toHexString(),
            title: c.title,
            rule: c.rule,
            ruleLabel: getRuleLabel(c.rule),
            beginAt: c.beginAt,
            endAt: c.endAt,
        }));

        const groupNames = groups
            .map((g) => g.name)
            .filter((name) => !Number.isSafeInteger(+name));

        return { contestItems, groupNames, contests, groups };
    }

    async get({ domainId }: { domainId: string }) {
        const { contestItems, groupNames } = await this.loadPageData(domainId);
        const picked = contestItems.find(c => c.id === this.request.query.tid);
        this.response.template = 'sitoj_grade_export.html';
        this.response.body = {
            page_name: 'sitoj_grade_export',
            domain: this.domain,
            contests: contestItems,
            groups: groupNames,
            selectedGroup: '',
            selectedTids: picked ? [picked.id] : [],
            weights: {} as Record<string, string>,
            mixedRuleWarning: null,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
        await applyRateLimit(this, 'sitoj_grade_export', 60, 30);
        const domainId = this.domain?._id ?? args.domainId ?? 'system';
        const payload = extractPayload(this, args);
        const filterGroup = typeof payload.group === 'string' ? payload.group.trim() : '';
        const rawTids = Array.isArray(payload.tids)
            ? payload.tids.map((x) => String(x))
            : (payload.tids ? [String(payload.tids)] : []);

        const { contestItems, groupNames, contests, groups } = await this.loadPageData(domainId);
        const contestById = new Map<string, any>();
        for (const c of contests) {
            contestById.set(c.docId.toHexString(), c);
        }

        const weights: Record<string, string> = {};
        for (const c of contestItems) {
            const rawWeight = payload[`weight_${c.id}`];
            if (rawWeight !== undefined && rawWeight !== null && String(rawWeight).trim() !== '') {
                weights[c.id] = String(rawWeight).trim();
            }
        }

        const selectedContests = Array.from(new Set(rawTids))
            .map((id) => contestById.get(id))
            .filter((c): c is any => Boolean(c));

        if (selectedContests.length === 0) {
            this.response.template = 'sitoj_grade_export.html';
            this.response.body = {
                page_name: 'sitoj_grade_export',
                domain: this.domain,
                contests: contestItems,
                groups: groupNames,
                selectedGroup: filterGroup,
                selectedTids: rawTids,
                weights,
                mixedRuleWarning: null,
                errorMessage: '请至少勾选一场作业或比赛后再导出。',
            };
            return;
        }

        try {
            const selected: ContestSelection[] = [];
            const uidSet = new Set<number>();

            const domainUsers = await DomainModel.getMultiUserInDomain(domainId, { join: true })
                .project({ uid: 1, role: 1 }).toArray();
            const staff = new Set((await DomainModel.getRoles(this.domain))
                .filter(r => BigInt(r.perm) & (PERM.PERM_EDIT_DOMAIN | PERM.PERM_EDIT_HOMEWORK | PERM.PERM_EDIT_CONTEST))
                .map(r => r._id));
            for (const du of domainUsers) {
                if (du.uid === this.domain.owner || du.role === 'guest' || staff.has(du.role || 'default')) continue;
                if (typeof du.uid === 'number' && du.uid > 0) uidSet.add(du.uid);
            }

            for (const tdoc of selectedContests) {
                this.checkGradeAccess(tdoc);
                const tidStr = tdoc.docId.toHexString();
                const rawWeight = payload[`weight_${tidStr}`];
                const weight = rawWeight === undefined || rawWeight === '' ? 1 : Number(rawWeight);

                const tsdocs = await ContestModel.getMultiStatus(domainId, { docId: tdoc.docId })
                    .project({ uid: 1, score: 1, penaltyScore: 1, accept: 1, detail: 1, journal: { $slice: 1 } }).toArray();
                const statuses: ContestScoreEntry[] = [];
                for (const ts of tsdocs) {
                    if (typeof ts.uid === 'number' && ts.uid > 0) {
                        if (ts.journal?.length || Object.keys(ts.detail || {}).length) uidSet.add(ts.uid);
                        statuses.push({
                            uid: ts.uid,
                            submitted: !!ts.journal?.length || !!Object.keys(ts.detail || {}).length,
                            completed: tdoc.pids.filter((pid: number) => ts.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED).length,
                            score: ts.score,
                            penaltyScore: ts.penaltyScore,
                            accept: ts.accept,
                        });
                    }
                }

                selected.push({
                    contest: {
                        id: tidStr,
                        title: tdoc.title,
                        rule: tdoc.rule,
                        assign: tdoc.assign,
                    },
                    weight,
                    statuses,
                });
            }

            const allUids = Array.from(uidSet);
            const udict = allUids.length > 0 ? await UserModel.getList(domainId, allUids) : {};

            const userGroupsMap = new Map<number, string[]>();
            for (const g of groups) {
                if (Number.isSafeInteger(+g.name)) continue;
                for (const uid of g.uids) {
                    const list = userGroupsMap.get(uid) ?? [];
                    list.push(g.name);
                    userGroupsMap.set(uid, list);
                }
            }

            const gradeUsers: GradeUser[] = allUids
                .map((uid, index): GradeUser | null => {
                    const u = udict[uid];
                    if (!u) return null;
                    const identified = uid === this.user._id || this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
                    const alias = '成员 ' + (index + 1);
                    return {
                        uid,
                        uname: identified ? u.uname : alias,
                        studentId: identified ? u.studentId || '' : '',
                        displayName: identified ? u.displayName || u.uname : alias,
                        groups: userGroupsMap.get(uid) ?? [],
                    };
                })
                .filter((u): u is GradeUser => u !== null);

            const result = aggregateCourseGrades({
                users: gradeUsers,
                selected,
                filterGroup,
                roundDigits: 2,
                markUnsubmitted: true,
            });

            const current = await ContestModel.getMulti(domainId, {
                docId: { $in: selectedContests.map(t => t.docId) },
            }).toArray();
            const byId = new Map(current.map(t => [String(t.docId), t]));
            for (const t of selectedContests) this.checkGradeAccess(byId.get(String(t.docId)));

            if (payload.action === 'preview') {
                const columns = selected.map((item, i) => {
                    const entries = new Map(item.statuses.map(s => [s.uid, s]));
                    const total = selectedContests[i].pids.length;
                    const students = result.userIds.filter((_, row) => result.rows[row][i + 4] !== '未分配')
                        .map(id => entries.get(id));
                    const submitted = students.filter(s => s?.submitted).length;
                    const complete = students.filter(s => total && s?.completed === total).length;
                    return {
                        label: result.headers[i + 4], id: item.contest.id, total, entries,
                        submitted, complete, assigned: students.length, missed: students.length - submitted,
                        percent: students.length ? Math.round(100 * complete / students.length) : 0,
                    };
                });
                const rows = result.rows.map((row, i) => ({
                    id: row[0], name: row[2], account: row[1], total: row[row.length - 1],
                    cells: columns.map((c, j) => ({
                        score: row[j + 4], completed: c.entries.get(result.userIds[i])?.completed || 0,
                        total: c.total, href: typeof row[j + 4] === 'number' && this.user.hasPerm(PERM.PERM_VIEW_RECORD)
                            && (result.userIds[i] === this.user._id || this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO))
                            ? this.url('record_main', { query: cleanQuery({ uidOrName: result.userIds[i], tid: c.id }) }) : '',
                    })),
                }));
                this.response.template = 'sitoj_grade_export.html';
                this.response.body = {
                    page_name: 'sitoj_grade_export',
                    domain: this.domain, contests: contestItems, groups: groupNames,
                    selectedGroup: filterGroup, selectedTids: rawTids, weights,
                    mixedRuleWarning: detectMixedScoringRules(selectedContests.map((c: any) => ({ title: c.title, rule: c.rule }))),
                    preview: { columns: columns.map(({ entries, ...rest }) => rest), rows, total: result.totalUsers },
                };
                return;
            }
            const dateStr = moment().tz('Asia/Shanghai').format('YYYY-MM-DD');
            const suffix = filterGroup ? `-${filterGroup}` : '';
            this.binary(result.csvContent, `${domainId}${suffix}-grades-${dateStr}.csv`);
        } catch (err) {
            this.response.template = 'sitoj_grade_export.html';
            this.response.body = {
                page_name: 'sitoj_grade_export',
                domain: this.domain,
                contests: contestItems,
                groups: groupNames,
                selectedGroup: filterGroup,
                selectedTids: rawTids,
                weights,
                mixedRuleWarning: null,
                errorMessage: err instanceof Error ? err.message : '导出成绩单失败',
            };
        }
    }
}

class TeamWizardHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_CREATE_DOMAIN);
    }

    private buildJoinUrl(domainId: string): string {
        const rawBase = String(SystemModel.get('server.url') || '').trim();
        const path = `/d/${domainId}/domain/join`;
        if (!rawBase) return path;
        const base = rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase;
        return `${base}${path}`;
    }

    async get() {
        this.response.template = 'sitoj_team_wizard.html';
        this.response.body = {
            draft: {
                domainId: '',
                name: '',
                preset: 'course',
                bulletin: '',
                enableInviteCode: true,
                inviteCode: generateInviteCode(8),
                allowExternalShare: false,
            },
            createdResult: null,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
        await applyRateLimit(this, 'sitoj_team_wizard', 60, 10);
        const payload = extractPayload(this, args);
        const enableInviteCode = payload.enableInviteCode === '1'
            || payload.enableInviteCode === 'on'
            || payload.enableInviteCode === true;
        const allowExternalShare = payload.allowExternalShare === '1'
            || payload.allowExternalShare === 'on'
            || payload.allowExternalShare === true;

        // Hydro fills args.domainId with the current team, including on /team/create.
        const requestedId = payload.newTeamId ?? (this.request.body as RequestPayload)?.domainId;
        const form = {
            domainId: typeof requestedId === 'string' ? requestedId : '',
            name: typeof payload.name === 'string' ? payload.name : '',
            preset: typeof payload.preset === 'string' ? payload.preset : 'course',
            bulletin: typeof payload.bulletin === 'string' ? payload.bulletin : '',
            enableInviteCode,
            inviteCode: typeof payload.inviteCode === 'string' ? payload.inviteCode : '',
            allowExternalShare,
        };

        const built = buildTeamCreationPlan(form);
        if (built.ok === false) {
            this.response.template = 'sitoj_team_wizard.html';
            this.response.body = {
                draft: form,
                createdResult: null,
                errorMessage: built.error,
            };
            return;
        }

        const { plan } = built;
        try {
            const existing = await DomainModel.get(plan.domainId);
            if (existing) {
                this.response.template = 'sitoj_team_wizard.html';
                this.response.body = {
                    draft: form,
                    createdResult: null,
                    errorMessage: `团队 ID「${plan.domainId}」已被占用，请更换其他 ID。`,
                };
                return;
            }

            await DomainModel.add(plan.domainId, this.user._id, plan.name, plan.bulletin);
            if (plan.roles) {
                await DomainModel.setRoles(plan.domainId, plan.roles);
            }
            await DomainModel.edit(plan.domainId, {
                _join: plan.joinSettings,
                share: plan.share,
            } as any);

            const joinUrl = this.buildJoinUrl(plan.domainId);
            const inviteCode = plan.joinSettings?.code || '';
            const inviteShareText = inviteCode
                ? buildInviteShareText(plan.name, joinUrl, inviteCode)
                : '';

            this.response.template = 'sitoj_team_wizard.html';
            this.response.body = {
                draft: {
                    domainId: '',
                    name: '',
                    preset: plan.preset,
                    bulletin: '',
                    enableInviteCode: plan.preset === 'course',
                    inviteCode: generateInviteCode(8),
                    allowExternalShare: false,
                },
                createdResult: {
                    domainId: plan.domainId,
                    name: plan.name,
                    presetLabel: plan.presetLabel,
                    isPrivate: plan.isPrivate,
                    share: plan.share,
                    inviteCode,
                    joinUrl,
                    inviteShareText,
                    teamUrl: `/d/${plan.domainId}`,
                    rosterUrl: `/d/${plan.domainId}/domain/roster-sync`,
                    settingsUrl: `/d/${plan.domainId}/domain/settings`,
                    problemUrl: `/d/${plan.domainId}/p`,
                    trainingCreateUrl: `/d/${plan.domainId}/training/create`,
                },
                errorMessage: '',
            };
        } catch (err) {
            this.response.template = 'sitoj_team_wizard.html';
            this.response.body = {
                draft: form,
                createdResult: null,
                errorMessage: err instanceof Error ? err.message : '创建团队时发生未知错误',
            };
        }
    }
}

type BridgeEntry = Omit<TrainingProblemEntry, 'reference'> & {
    checked: boolean;
    reference?: { domainId: string };
};

class TrainingBridgeHandler extends Handler {
    async prepare({ domainId }: { domainId: string }) {
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        this.domain = await DomainModel.get(domainId);
    }

    private toProblemSummary(doc: any): ProblemSummary {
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

    private async loadEligibleTargetDomains(currentDomainId: string) {
        const dict = await DomainModel.getDictUserByDomainId(this.user._id);
        const ids = Array.from(new Set([currentDomainId, ...Object.keys(dict || {})]));
        const items: Array<{
            id: string;
            name: string;
            isCurrent: boolean;
            canCreateProblem: boolean;
            canCreateContest: boolean;
            canCreateHomework: boolean;
        }> = [];

        for (const id of ids) {
            const [ddoc, dudoc] = await Promise.all([
                DomainModel.get(id),
                UserModel.getById(id, this.user._id),
            ]);
            if (!ddoc || !dudoc) continue;
            const canCreateContest = Boolean(dudoc.hasPerm(PERM.PERM_CREATE_CONTEST));
            const canCreateHomework = Boolean(dudoc.hasPerm(PERM.PERM_CREATE_HOMEWORK));
            if (!canCreateContest && !canCreateHomework) continue;
            items.push({
                id: ddoc._id,
                name: ddoc.name || ddoc._id,
                isCurrent: ddoc._id.toLowerCase() === currentDomainId.toLowerCase(),
                canCreateProblem: Boolean(dudoc.hasPerm(PERM.PERM_CREATE_PROBLEM)),
                canCreateContest,
                canCreateHomework,
            });
        }

        items.sort((a, b) => (a.isCurrent === b.isCurrent ? a.id.localeCompare(b.id) : (a.isCurrent ? -1 : 1)));
        return items;
    }

    private groupEntriesByChapter(entries: BridgeEntry[]) {
        const groups: Array<{
            chapterTitle: string;
            index: number;
            entries: BridgeEntry[];
        }> = [];
        const byTitle = new Map<string, {
            chapterTitle: string;
            index: number;
            entries: BridgeEntry[];
        }>();
        for (const entry of entries) {
            let group = byTitle.get(entry.chapterTitle);
            if (!group) {
                group = {
                    chapterTitle: entry.chapterTitle,
                    index: groups.length + 1,
                    entries: [],
                };
                byTitle.set(entry.chapterTitle, group);
                groups.push(group);
            }
            group.entries.push(entry);
        }
        return groups;
    }

    private async loadBridgeContext(domainId: string, requestedTid?: string, checkedDocIds?: number[]) {
        const [rawTrainings, targetDomains] = await Promise.all([
            TrainingModel.getMulti(domainId, {}).toArray(),
            this.loadEligibleTargetDomains(domainId),
        ]);

        const trainings = rawTrainings.map((t: any) => ({
            id: t.docId.toHexString(),
            title: t.title,
            problemCount: TrainingModel.getPids(t.dag || []).length,
            raw: t,
        }));

        let selected = trainings[0] ?? null;
        if (requestedTid) {
            const matched = trainings.find((t) => t.id === requestedTid);
            if (matched) selected = matched;
        }

        let problemEntries: BridgeEntry[] = [];
        if (selected) {
            const pids = TrainingModel.getPids(selected.raw.dag || [])
                .map((x: any) => (typeof x === 'number' ? x : Number.parseInt(String(x), 10)))
                .filter((x: number) => Number.isSafeInteger(x) && x > 0);
            const pdict = pids.length > 0 ? await ProblemModel.getList(domainId, pids, true, false) : {};
            const summaryMap: Record<number, ProblemSummary> = {};
            for (const [k, v] of Object.entries(pdict)) {
                summaryMap[Number(k)] = this.toProblemSummary(v);
            }
            const checkedSet = checkedDocIds ? new Set(checkedDocIds) : null;
            problemEntries = extractTrainingProblemEntries(selected.raw.dag || [], summaryMap).map((entry) => ({
                ...entry,
                // 表单只展示来源团队，原题号可能在该团队不可见。
                reference: entry.reference ? { domainId: entry.reference.domainId } : undefined,
                checked: checkedSet ? checkedSet.has(entry.docId) : true,
            }));
        }

        const chapterGroups = this.groupEntriesByChapter(problemEntries);
        const groupsByDomain: Record<string, string[]> = {};
        await Promise.all(targetDomains.map(async (td) => {
            const rawGroups = await UserModel.listGroup(td.id).catch(() => []);
            groupsByDomain[td.id] = rawGroups
                .map((g) => g.name)
                .filter((name) => !Number.isSafeInteger(Number(name)));
        }));
        return { trainings, selected, problemEntries, chapterGroups, targetDomains, groupsByDomain };
    }

    private buildDefaultTimes() {
        const tz = this.user.timeZone || 'Asia/Shanghai';
        const begin = moment().tz(tz).add(1, 'hour').startOf('hour');
        const end = begin.clone().add(7, 'days').hour(23).minute(59);
        return {
            beginAt: begin.format('YYYY-MM-DDTHH:mm'),
            beginAtDate: begin.format('YYYY-MM-DD'),
            beginAtTime: begin.format('HH:mm'),
            endAt: end.format('YYYY-MM-DDTHH:mm'),
            endAtDate: end.format('YYYY-MM-DD'),
            endAtTime: end.format('HH:mm'),
        };
    }

    async get({ domainId }: { domainId: string }) {
        const queryTid = typeof this.request?.query?.tid === 'string' ? this.request.query.tid.trim() : '';
        const rawTargetType = typeof this.request?.query?.targetType === 'string'
            ? this.request.query.targetType.trim().toLowerCase()
            : '';
        const targetType = rawTargetType === 'homework' ? 'homework' : 'contest';
        const titleSuffix = targetType === 'homework' ? '作业' : '比赛';
        const { trainings, selected, problemEntries, chapterGroups, targetDomains, groupsByDomain } = await this.loadBridgeContext(domainId, queryTid);
        const chapterId = String(this.request.query.chapter || '');
        const chapter = chapterId && selected?.id === queryTid
            ? selected.raw.dag?.find(node => String(node._id) === chapterId) : null;
        if (chapterId) {
            const ids = new Set(chapter?.pids || []);
            for (const entry of problemEntries) entry.checked = ids.has(entry.docId);
        }
        const times = this.buildDefaultTimes();

        this.response.template = 'sitoj_training_bridge.html';
        this.response.body = {
            page_name: 'sitoj_training_bridge',
            domain: this.domain,
            trainings: trainings.map(({ id, title, problemCount }) => ({ id, title, problemCount })),
            selectedTid: selected?.id || '',
            problemEntries,
            chapterGroups,
            targetDomains,
            groupsByDomain,
            draft: {
                targetDomainId: domainId,
                targetType,
                rule: 'acm',
                title: selected ? `${chapter?.title?.split('\n')[0] || selected.title} - ${titleSuffix}` : '',
                content: '',
                beginAt: times.beginAt,
                beginAtDate: times.beginAtDate,
                beginAtTime: times.beginAtTime,
                durationHours: '2',
                endAt: times.endAt,
                endAtDate: times.endAtDate,
                endAtTime: times.endAtTime,
                assign: '',
                extensionDays: '0',
                penaltyFraction: '0.8',
                lockMinutes: '',
                allowPrint: false,
                allowViewCode: true,
                allowTeam: false,
                hideScope: 'imported_only',
                autoHide: true,
                hideProblems: true,
            },
            createdEvent: null,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
        await applyRateLimit(this, 'sitoj_training_bridge', 60, 20);
        const domainId = this.domain?._id ?? args.domainId ?? 'system';
        const payload = extractPayload(this, args);
        const requestedTid = typeof payload.tid === 'string' ? payload.tid.trim() : '';
        const rawSelected = Array.isArray(payload.selectedDocIds)
            ? payload.selectedDocIds.map((x) => String(x))
            : (payload.selectedDocIds ? [String(payload.selectedDocIds)] : []);
        const selectedDocIdsParsed = rawSelected
            .map((x) => Number.parseInt(x, 10))
            .filter((x) => Number.isSafeInteger(x) && x > 0);
        const isWebForm = payload.formMode === 'web';
        const hideProblems = parseBridgeBooleanFlag(payload.hideProblems, isWebForm, true);
        const hideScope = typeof payload.hideScope === 'string' ? payload.hideScope.trim() : '';
        const effectiveScope = hideScope || (hideProblems ? 'all' : 'none');
        const autoHide = effectiveScope === 'none'
            ? false
            : parseBridgeBooleanFlag(payload.autoHide, isWebForm, true);
        const allowPrint = parseBridgeBooleanFlag(payload.allowPrint, isWebForm, false);
        const allowViewCode = parseBridgeBooleanFlag(payload.allowViewCode, isWebForm, true);
        const allowTeam = parseBridgeBooleanFlag(payload.allowTeam, isWebForm, false);

        const formView = {
            targetDomainId: typeof payload.targetDomainId === 'string' ? payload.targetDomainId.trim() : domainId,
            targetType: typeof payload.targetType === 'string' ? payload.targetType : 'contest',
            rule: typeof payload.rule === 'string' ? payload.rule : 'acm',
            title: typeof payload.title === 'string' ? payload.title : '',
            content: typeof payload.content === 'string' ? payload.content : '',
            beginAt: typeof payload.beginAt === 'string' ? payload.beginAt : '',
            beginAtDate: typeof payload.beginAtDate === 'string' ? payload.beginAtDate : '',
            beginAtTime: typeof payload.beginAtTime === 'string' ? payload.beginAtTime : '',
            durationHours: typeof payload.durationHours === 'string' || typeof payload.durationHours === 'number'
                ? String(payload.durationHours)
                : '2',
            endAt: typeof payload.endAt === 'string' ? payload.endAt : '',
            endAtDate: typeof payload.endAtDate === 'string' ? payload.endAtDate : '',
            endAtTime: typeof payload.endAtTime === 'string' ? payload.endAtTime : '',
            assign: typeof payload.assign === 'string' ? payload.assign : '',
            extensionDays: typeof payload.extensionDays === 'string' || typeof payload.extensionDays === 'number'
                ? String(payload.extensionDays)
                : '0',
            penaltyFraction: typeof payload.penaltyFraction === 'string' || typeof payload.penaltyFraction === 'number'
                ? String(payload.penaltyFraction)
                : '0.8',
            lockMinutes: typeof payload.lockMinutes === 'string' || typeof payload.lockMinutes === 'number'
                ? String(payload.lockMinutes)
                : '',
            allowPrint,
            allowViewCode,
            allowTeam,
            hideScope: hideScope || (hideProblems ? 'all' : 'none'),
            autoHide,
            hideProblems,
        };

        const ctxData = await this.loadBridgeContext(domainId, requestedTid, selectedDocIdsParsed);
        const renderError = (errorMessage: string) => {
            this.response.template = 'sitoj_training_bridge.html';
            this.response.body = {
                page_name: 'sitoj_training_bridge',
                domain: this.domain,
                trainings: ctxData.trainings.map(({ id, title, problemCount }) => ({ id, title, problemCount })),
                selectedTid: ctxData.selected?.id || requestedTid,
                problemEntries: ctxData.problemEntries,
                chapterGroups: ctxData.chapterGroups,
                targetDomains: ctxData.targetDomains,
                groupsByDomain: ctxData.groupsByDomain,
                draft: formView,
                createdEvent: null,
                errorMessage,
            };
        };

        const validated = validateBridgeForm({
            tid: requestedTid,
            selectedDocIds: rawSelected,
            targetDomainId: formView.targetDomainId,
            targetType: formView.targetType,
            rule: formView.rule,
            title: formView.title,
            content: formView.content,
            beginAt: formView.beginAt,
            beginAtDate: formView.beginAtDate,
            beginAtTime: formView.beginAtTime,
            durationHours: formView.durationHours,
            endAt: formView.endAt,
            endAtDate: formView.endAtDate,
            endAtTime: formView.endAtTime,
            assign: formView.assign,
            extensionDays: formView.extensionDays,
            penaltyFraction: formView.penaltyFraction,
            lockMinutes: formView.lockMinutes,
            allowPrint: formView.allowPrint,
            allowViewCode: formView.allowViewCode,
            allowTeam: formView.allowTeam,
            hideScope: hideScope || undefined,
            autoHide: isWebForm || payload.autoHide !== undefined ? autoHide : undefined,
            hideProblems,
        });
        if (validated.ok === false) {
            renderError(validated.error);
            return;
        }

        const data = validated.data;
        if (!ObjectId.isValid(data.tid)) {
            renderError('源题单 ID 无效。');
            return;
        }

        try {
            const targetDomain = await DomainModel.get(data.targetDomainId);
            if (!targetDomain) {
                renderError(`目标团队「${data.targetDomainId}」不存在。`);
                return;
            }
            const targetUser = await UserModel.getById(data.targetDomainId, this.user._id);
            if (!targetUser) {
                renderError('无法校验目标团队权限。');
                return;
            }

            if (data.targetType === 'contest' && !targetUser.hasPerm(PERM.PERM_CREATE_CONTEST)) {
                renderError(`你在目标团队「${targetDomain.name}」没有创建比赛的权限。`);
                return;
            }
            if (data.targetType === 'homework' && !targetUser.hasPerm(PERM.PERM_CREATE_HOMEWORK)) {
                renderError(`你在目标团队「${targetDomain.name}」没有创建作业的权限。`);
                return;
            }

            const sameDomain = domainId.toLowerCase() === data.targetDomainId.toLowerCase();
            if (!sameDomain && !targetUser.hasPerm(PERM.PERM_CREATE_PROBLEM)) {
                renderError(`跨团队创建需要你在目标团队「${targetDomain.name}」拥有创建题目权限。`);
                return;
            }

            const selectedMap = await ProblemModel.getList(domainId, data.selectedDocIds, true, false);
            const selectedProblems: ProblemSummary[] = data.selectedDocIds
                .map((id) => selectedMap[id])
                .filter(Boolean)
                .map((doc) => this.toProblemSummary(doc));

            if (!selectedProblems.length || selectedProblems.length !== data.selectedDocIds.length) {
                renderError('部分题目无法查看，请刷新页面后重新选题。');
                return;
            }

            const existingTargetProblems: ProblemSummary[] = [];
            const visibleTargetIds = new Set<number>();
            if (!sameDomain) {
                const fields = ['docId', 'pid', 'title', 'hidden', 'owner', 'maintainer', 'reference'] as const;
                const originDomainIds = Array.from(new Set(
                    selectedProblems.map((p) => p.reference?.domainId ?? domainId),
                ));
                const refDocs = await ProblemModel.getMulti(data.targetDomainId, {
                    'reference.domainId': { $in: originDomainIds },
                } as any, [...fields]).toArray();
                const directOriginIds = selectedProblems
                    .filter((p) => (p.reference?.domainId ?? domainId).toLowerCase() === data.targetDomainId.toLowerCase())
                    .map((p) => p.reference?.pid ?? p.docId);
                const directDocs = directOriginIds.length > 0
                    ? Object.values(await ProblemModel.getList(data.targetDomainId, directOriginIds, true, false, [...fields], true))
                    : [];
                for (const doc of [...refDocs, ...directDocs]) {
                    existingTargetProblems.push(this.toProblemSummary(doc));
                    if (ProblemModel.canViewBy(doc, targetUser)) visibleTargetIds.add(doc.docId);
                }
            }

            const actions = planProblemTransfer({
                sourceDomainId: domainId,
                targetDomainId: data.targetDomainId,
                selectedProblems,
                existingTargetProblems,
                hideProblems: data.hideProblems,
                hideImportedOnly: data.hideScope === 'imported_only',
            });

            // 匹配后再校验整批，避免把不可见引用当成新题或提前写入其他题目。
            if (actions.some((act) => act.action === 'reuse_existing_copy' && !visibleTargetIds.has(act.targetDocId))) {
                renderError('无权查看目标团队中待复用的题目，请重新选题。');
                return;
            }

            // 预检查所有需要跨团队引用的源团队 share 策略，失败则提前中止，避免部分复制。
            const originDomainCache = new Map<string, any>();
            for (const act of actions) {
                if (act.action !== 'copy_from_origin') continue;
                let originDoc = originDomainCache.get(act.originDomainId);
                if (!originDoc) {
                    originDoc = await DomainModel.get(act.originDomainId);
                    originDomainCache.set(act.originDomainId, originDoc);
                }
                if (!originDoc) {
                    renderError(`题目「${act.title}」的原始来源团队「${act.originDomainId}」不存在。`);
                    return;
                }
                const isCurrentSource = act.originDomainId.toLowerCase() === domainId.toLowerCase();
                const isSourceAdmin = Boolean(this.user.hasPerm(PERM.PERM_EDIT_DOMAIN));
                if (!isShareAllowed(originDoc.share, data.targetDomainId, isSourceAdmin, isCurrentSource)) {
                    renderError(`源团队「${originDoc.name || originDoc._id}」尚未允许将题目引入到「${targetDomain.name}」。请先在该源团队资料中配置“允许引用的团队”。`);
                    return;
                }
            }

            const canEditTargetProblem = Boolean(targetUser.hasPerm(PERM.PERM_EDIT_PROBLEM));
            const targetIds = new Set<number>();
            const autoUnhideCandidates = new Set<number>();
            const resolvedByOrigin = new Map<string, { docId: number; displayPid: string; hidden: boolean }>();
            const mappings: Array<{
                sourceDisplayPid: string;
                title: string;
                targetDisplayPid: string;
                statusLabel: string;
                hidden: boolean;
            }> = [];

            for (const act of actions) {
                const originKey = act.action === 'reuse_same_domain'
                    ? `${domainId.toLowerCase()}::${act.targetDocId}`
                    : `${act.originDomainId.toLowerCase()}::${act.originDocId}`;
                let target = resolvedByOrigin.get(originKey);
                let statusLabel = '复用已有引用';
                if (!target) {
                    if (act.action !== 'copy_from_origin') {
                        const hide = act.shouldHide && canEditTargetProblem;
                        if (hide && !targetIds.has(act.targetDocId)) {
                            await ProblemModel.edit(data.targetDomainId, act.targetDocId, { hidden: true });
                            autoUnhideCandidates.add(act.targetDocId);
                        }
                        target = { docId: act.targetDocId, displayPid: act.targetDisplayPid, hidden: act.alreadyHidden || hide };
                        if (act.action === 'reuse_same_domain') statusLabel = '直接复用';
                    } else {
                        const createHidden = act.hidden && (!data.autoHide || canEditTargetProblem);
                        const newDocId = await ProblemModel.copy(
                            act.originDomainId,
                            act.originDocId,
                            data.targetDomainId,
                            undefined,
                            createHidden,
                        );
                        const newDoc = await ProblemModel.get(data.targetDomainId, newDocId);
                        if (createHidden && canEditTargetProblem) autoUnhideCandidates.add(newDocId);
                        target = {
                            docId: newDocId,
                            displayPid: newDoc?.pid || String(newDocId),
                            hidden: Boolean(newDoc?.hidden ?? createHidden),
                        };
                        statusLabel = '新引入题目';
                    }
                    resolvedByOrigin.set(originKey, target);
                }
                targetIds.add(target.docId);
                mappings.push({
                    sourceDisplayPid: act.sourceDisplayPid,
                    title: act.title,
                    targetDisplayPid: target.displayPid,
                    statusLabel,
                    hidden: target.hidden,
                });
            }
            const targetPids = Array.from(targetIds);

            const tz = this.user.timeZone || 'Asia/Shanghai';
            const beginAt = moment.tz(`${data.beginAtDate} ${data.beginAtTime}`, 'YYYY-MM-DD HH:mm', tz);
            if (!beginAt.isValid()) {
                renderError('开始时间解析失败，请检查日期和时间格式。');
                return;
            }

            let newTid: ObjectId;
            if (data.targetType === 'homework') {
                const dueAt = moment.tz(`${data.endAtDate} ${data.endAtTime}`, 'YYYY-MM-DD HH:mm', tz);
                if (!dueAt.isValid() || !dueAt.isAfter(beginAt)) {
                    renderError('截止时间须晚于开始时间。');
                    return;
                }
                const finalEndAt = data.extensionDays > 0
                    ? dueAt.clone().add(data.extensionDays, 'days')
                    : dueAt;
                const penaltyRules = data.extensionDays > 0 ? { 0: data.penaltyFraction } : {};
                const autoUnhidePids = data.autoHide && canEditTargetProblem
                    ? Array.from(autoUnhideCandidates)
                    : [];
                newTid = await ContestModel.add(
                    data.targetDomainId,
                    data.title,
                    data.content,
                    this.user._id,
                    'homework',
                    beginAt.toDate(),
                    finalEndAt.toDate(),
                    targetPids,
                    false,
                    {
                        penaltySince: dueAt.toDate(),
                        penaltyRules,
                        assign: data.assign,
                        ...(autoUnhidePids.length ? { sitojAutoUnhidePids: autoUnhidePids } : {}),
                    } as any,
                );
            } else {
                const endAt = beginAt.clone().add(Math.round(data.durationHours * 60), 'minutes');
                const lockAt = data.lockMinutes ? endAt.clone().subtract(data.lockMinutes, 'minutes').toDate() : undefined;
                newTid = await ContestModel.add(
                    data.targetDomainId,
                    data.title,
                    data.content,
                    this.user._id,
                    data.rule,
                    beginAt.toDate(),
                    endAt.toDate(),
                    targetPids,
                    false,
                    {
                        assign: data.assign,
                        allowPrint: data.allowPrint,
                        allowViewCode: data.allowViewCode,
                        allowTeam: data.allowTeam,
                        autoHide: data.autoHide && canEditTargetProblem,
                        ...(lockAt ? { lockAt } : {}),
                    } as any,
                );
            }

            const tidStr = newTid.toHexString();
            const basePath = data.targetType === 'homework'
                ? `/d/${data.targetDomainId}/homework/${tidStr}`
                : `/d/${data.targetDomainId}/contest/${tidStr}`;

            this.response.template = 'sitoj_training_bridge.html';
            this.response.body = {
                page_name: 'sitoj_training_bridge',
                domain: this.domain,
                trainings: ctxData.trainings.map(({ id, title, problemCount }) => ({ id, title, problemCount })),
                selectedTid: ctxData.selected?.id || requestedTid,
                problemEntries: ctxData.problemEntries,
                chapterGroups: ctxData.chapterGroups,
                targetDomains: ctxData.targetDomains,
                groupsByDomain: ctxData.groupsByDomain,
                draft: formView,
                createdEvent: {
                    targetType: data.targetType,
                    title: data.title,
                    targetDomainName: targetDomain.name || targetDomain._id,
                    viewUrl: basePath,
                    editUrl: `${basePath}/edit`,
                    mappings,
                },
                errorMessage: '',
            };
        } catch (err) {
            renderError(err instanceof Error ? err.message : '创建比赛/作业时发生未知错误');
        }
    }
}

export async function apply(ctx: Context) {
    ctx.Route('sitoj_roster_sync', '/domain/roster-sync', RosterSyncHandler);
    ctx.Route('sitoj_grade_export', '/domain/grade-export', GradeExportHandler);
    ctx.Route('sitoj_team_wizard', '/team/create', TeamWizardHandler);
    ctx.Route('sitoj_training_bridge', '/domain/training-to-contest', TrainingBridgeHandler);

    ctx.injectUI(
        'UserDropdown',
        'sitoj_team_wizard',
        { icon: 'add', displayName: 'sitoj_team_wizard' },
        PRIV.PRIV_CREATE_DOMAIN,
    );
    ctx.injectUI(
        'DomainManage',
        'sitoj_team_wizard',
        { family: 'SitOJ Tools', icon: 'add' },
        PRIV.PRIV_CREATE_DOMAIN,
    );
    ctx.injectUI(
        'DomainManage',
        'sitoj_training_bridge',
        { family: 'SitOJ Tools', icon: 'trophy' },
        PERM.PERM_EDIT_DOMAIN,
    );
    ctx.injectUI(
        'DomainManage',
        'sitoj_roster_sync',
        { family: 'SitOJ Tools', icon: 'user' },
        PERM.PERM_EDIT_DOMAIN,
    );
    ctx.injectUI(
        'DomainManage',
        'sitoj_grade_export',
        { family: 'SitOJ Tools', icon: 'chart' },
        PERM.PERM_EDIT_DOMAIN,
    );
}
