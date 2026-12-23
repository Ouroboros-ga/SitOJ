import {
    ContestModel,
    DomainModel,
    Handler,
    PERM,
    PRIV,
    UserModel,
} from 'hydrooj';
import type { Context } from 'hydrooj';
import {
    aggregateCourseGrades,
    type ContestScoreEntry,
    type ContestSelection,
    type GradeUser,
} from './lib/grade';
import {
    executeRosterSync,
    planRosterSync,
    type RosterExecutionResult,
    type RosterStore,
    type RosterSyncPlan,
} from './lib/roster';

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
    domain: any;

    async prepare({ domainId }: { domainId: string }) {
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        this.domain = await DomainModel.get(domainId);
    }

    async get() {
        this.response.template = 'sitoj_roster_sync.html';
        this.response.body = {
            domain: this.domain,
            csv: '',
            defaultPassword: '',
            canCreateSystemUser: this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM),
            plan: null as RosterSyncPlan | null,
            result: null as RosterExecutionResult | null,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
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
            domain: this.domain,
            csv,
            defaultPassword,
            canCreateSystemUser,
            plan,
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
    domain: any;

    async prepare({ domainId }: { domainId: string }) {
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        this.domain = await DomainModel.get(domainId);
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
        this.response.template = 'sitoj_grade_export.html';
        this.response.body = {
            domain: this.domain,
            contests: contestItems,
            groups: groupNames,
            selectedGroup: '',
            selectedTids: [] as string[],
            weights: {} as Record<string, string>,
            errorMessage: '',
        };
    }

    async post(args: RequestPayload) {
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

        const selectedContests = rawTids
            .map((id) => contestById.get(id))
            .filter((c): c is any => Boolean(c));

        if (selectedContests.length === 0) {
            this.response.template = 'sitoj_grade_export.html';
            this.response.body = {
                domain: this.domain,
                contests: contestItems,
                groups: groupNames,
                selectedGroup: filterGroup,
                selectedTids: rawTids,
                weights,
                errorMessage: '请至少勾选一场作业或比赛后再导出。',
            };
            return;
        }

        try {
            const selected: ContestSelection[] = [];
            const uidSet = new Set<number>();

            const domainUsers = await DomainModel.getMultiUserInDomain(domainId, { join: true }).toArray();
            for (const du of domainUsers) {
                if (typeof du.uid === 'number' && du.uid > 0) uidSet.add(du.uid);
            }

            for (const tdoc of selectedContests) {
                const tidStr = tdoc.docId.toHexString();
                const rawWeight = payload[`weight_${tidStr}`];
                const weight = rawWeight === undefined || rawWeight === '' ? 1 : Number(rawWeight);

                const tsdocs = await ContestModel.getMultiStatus(domainId, { docId: tdoc.docId }).toArray();
                const statuses: ContestScoreEntry[] = [];
                for (const ts of tsdocs) {
                    if (typeof ts.uid === 'number' && ts.uid > 0) {
                        uidSet.add(ts.uid);
                        statuses.push({
                            uid: ts.uid,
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
                .map((uid) => {
                    const u = udict[uid];
                    if (!u) return null;
                    return {
                        uid,
                        uname: u.uname,
                        studentId: u.studentId || '',
                        displayName: u.displayName || u.uname,
                        groups: userGroupsMap.get(uid) ?? [],
                    };
                })
                .filter((u): u is GradeUser => u !== null);

            const result = aggregateCourseGrades({
                users: gradeUsers,
                selected,
                filterGroup,
                roundDigits: 2,
            });

            const dateStr = new Date().toISOString().slice(0, 10);
            const suffix = filterGroup ? `-${filterGroup}` : '';
            this.binary(result.csvContent, `${domainId}${suffix}-grades-${dateStr}.csv`);
        } catch (err) {
            this.response.template = 'sitoj_grade_export.html';
            this.response.body = {
                domain: this.domain,
                contests: contestItems,
                groups: groupNames,
                selectedGroup: filterGroup,
                selectedTids: rawTids,
                weights,
                errorMessage: err instanceof Error ? err.message : '导出成绩单失败',
            };
        }
    }
}

export async function apply(ctx: Context) {
    ctx.Route('sitoj_roster_sync', '/domain/roster-sync', RosterSyncHandler);
    ctx.Route('sitoj_grade_export', '/domain/grade-export', GradeExportHandler);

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
