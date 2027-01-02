import {
    DomainModel, Handler, PERM, PRIV, SystemModel, UserModel, moment, type Context,
} from 'hydrooj';
import { deleteDomainGroup, syncDomainJoinGroup, withDomainGroupLock } from './group-lock';
import { readSharing } from './practice';
import { policyOf } from './sharing';
import { cleanQuery } from './url-safe';
import {
    buildRoleSummaries, filterSafeJoinRoleIds, filterValidGroupMemberUids, formatLocalDateTimeInput,
    normalizeSettingsTab, ROLE_CATALOG, validateGroupCreationInput, validateGroupName, validateTeamBasicSettings,
    type SettingsTab,
} from './teacher-core';
import { JOIN_METHOD_NONE, type DomainJoinSettingsLike } from './teams-core';

interface BasicDraftOverride {
    name?: string;
    bulletin?: string;
    shareMode?: string;
    shareCustom?: string;
    joinMethod?: number;
    joinCode?: string;
    joinRole?: string;
    joinGroup?: string;
    joinExpire?: string;
}

interface GroupDraftOverride {
    groupName?: string;
    uids?: number[];
}

function resolveTimezoneOffsetMinutes(tz?: string): number {
    try {
        return moment().tz(tz || 'Asia/Shanghai').utcOffset();
    } catch {
        return 480;
    }
}

function buildPublicJoinUrls(domainId: string) {
    const rawBase = String(SystemModel.get('server.url') || '').trim();
    const base = rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase;
    const directPath = `/d/${encodeURIComponent(domainId)}/domain/join`;
    const quickPath = '/home/domain/join-by-code';
    return {
        directJoinUrl: base ? `${base}${directPath}` : directPath,
        quickJoinUrl: base ? `${base}${quickPath}` : quickPath,
    };
}

function getSafeRoleIdsForActor(
    h: Handler,
    roles: Array<{ _id: string; perm: bigint | number | string }>,
): string[] {
    const isSuperOrOwner = h.user._id === h.domain.owner || h.user.hasPriv(PRIV.PRIV_MANAGE_ALL_DOMAIN);
    const rawPerm = (h.user as { _perm?: bigint | number })._perm;
    let actorPerm: bigint | null = null;
    if (typeof rawPerm === 'bigint') {
        actorPerm = rawPerm;
    } else if (typeof rawPerm === 'number' && Number.isFinite(rawPerm)) {
        actorPerm = BigInt(rawPerm);
    } else {
        const userRole = roles.find((r) => r._id === (h.user as { role?: string }).role);
        if (userRole) {
            try {
                actorPerm = BigInt(userRole.perm);
            } catch {
                actorPerm = null;
            }
        }
    }
    return filterSafeJoinRoleIds(roles, {
        actorPerm,
        isSuperOrOwner,
        permEditDomainBit: PERM.PERM_EDIT_DOMAIN,
    });
}

export class TeamSettingsHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
    }

    private async enforceRateLimit() {
        const limiter = (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate;
        if (typeof limiter === 'function') {
            await limiter.call(this, 'sitoj_domain_settings', 60, 30);
        }
    }

    private async loadSettingsView(
        activeTab: SettingsTab,
        feedback?: {
            saved?: string;
            error?: string;
            basicDraft?: BasicDraftOverride;
            groupDraft?: GroupDraftOverride;
        },
    ) {
        const domainId = this.domain._id;
        const freshDomain = (await DomainModel.get(domainId)) || this.domain;
        this.domain = freshDomain;

        const [roles, rawGroups, domainUsers] = await Promise.all([
            DomainModel.getRoles(freshDomain),
            UserModel.listGroup(domainId),
            DomainModel.getMultiUserInDomain(domainId, { join: true }).project({ uid: 1, role: 1, displayName: 1 }).toArray(),
        ]);

        const groups = rawGroups.filter((g) => !Number.isSafeInteger(Number(g.name)));
        const memberUids = Array.from(new Set(
            domainUsers.map((m) => m.uid).filter((uid): uid is number => typeof uid === 'number' && uid > 0),
        ));
        const privateInfo = this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
        const [udict, privateUsers] = await Promise.all([
            memberUids.length ? UserModel.getList(domainId, memberUids) : Promise.resolve({} as Record<number, any>),
            privateInfo && memberUids.length
                ? UserModel.getMulti({ _id: { $in: memberUids } }).project({ _id: 1, studentId: 1 }).toArray()
                : Promise.resolve([]),
        ]);
        const studentIdMap = new Map(privateUsers.map((u: any) => [u._id as number, String(u.studentId || '')]));

        const members = domainUsers
            .filter((du) => typeof du.uid === 'number' && du.uid > 0 && udict[du.uid])
            .map((du) => {
                const u = udict[du.uid];
                const roleId = du.uid === freshDomain.owner ? 'root' : (du.role || 'default');
                return {
                    uid: du.uid as number,
                    uname: String(u.uname || ''),
                    displayName: String(du.displayName || u.displayName || u.uname || ''),
                    studentId: studentIdMap.get(du.uid) || '',
                    role: roleId,
                    roleLabel: ROLE_CATALOG[roleId]?.label || roleId,
                };
            })
            .sort((a, b) => (a.studentId || a.uname).localeCompare(b.studentId || b.uname, 'zh-CN'));
        const memberMap = new Map(members.map((m) => [m.uid, m]));

        const groupCards = groups.map((g) => {
            const uids = g.uids.filter((uid) => memberMap.has(uid));
            return {
                name: g.name,
                uids,
                count: uids.length,
                members: uids.map((uid) => memberMap.get(uid)!),
            };
        }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

        const rawJoin = (freshDomain as { _join?: DomainJoinSettingsLike | null })._join ?? null;
        const joinMethod = Number(rawJoin?.method ?? JOIN_METHOD_NONE);
        const tzOffset = resolveTimezoneOffsetMinutes(this.user.timeZone);
        const shareStr = String((freshDomain as { share?: string }).share || '').trim();
        const shareMode = !shareStr ? 'none' : shareStr === '*' ? 'all' : 'custom';

        const safeRoleIds = getSafeRoleIdsForActor(this, roles as Array<{ _id: string; perm: bigint | number | string }>);
        const assignableRoles = safeRoleIds.map((id) => ({ id, label: ROLE_CATALOG[id]?.label || id }));

        const roleSummaries = buildRoleSummaries(
            roles.map((r: { _id: string }) => r._id),
            domainUsers.map((du) => ({ uid: du.uid as number, role: du.role })),
            freshDomain.owner,
        );

        const urls = buildPublicJoinUrls(domainId);
        const draft = feedback?.basicDraft;
        const effectiveJoinMethod = draft?.joinMethod !== undefined ? draft.joinMethod : joinMethod;
        const effectiveJoinCode = draft?.joinCode !== undefined ? draft.joinCode : String(rawJoin?.code || '');
        const effectiveName = draft?.name !== undefined ? draft.name : (freshDomain.name || '');
        const inviteCode = effectiveJoinMethod === 2 ? effectiveJoinCode : '';
        const inviteShareText = inviteCode
            ? `请登录 SitOJ 后打开链接加入「${effectiveName || freshDomain.name}」团队：${urls.directJoinUrl} ，团队邀请码：${inviteCode}`
            : '';

        const savedMessages: Record<string, string> = {
            basic: '团队基础信息与入队设置已保存。',
            sharing: '团队代码共享设置已保存。',
            group_created: '已创建新分组。',
            group_renamed: '已重命名分组。',
            group_deleted: '已删除分组。',
            group_members: '已更新分组成员。',
            group_emptied: '已清空成员，空分组已同步移除。',
        };

        this.response.template = 'sitoj_settings.html';
        this.response.body = {
            page_name: 'sitoj_settings',
            activeTab,
            savedMessage: feedback?.saved ? (savedMessages[feedback.saved] || '已保存。') : '',
            errorMessage: feedback?.error || '',
            sharing: policyOf(this),
            sharingSaved: feedback?.saved === 'sharing',
            basic: {
                name: effectiveName,
                bulletin: draft?.bulletin !== undefined ? draft.bulletin : (freshDomain.bulletin || ''),
                shareMode: draft?.shareMode !== undefined ? draft.shareMode : shareMode,
                shareCustom: draft?.shareCustom !== undefined ? draft.shareCustom : (shareMode === 'custom' ? shareStr : ''),
                joinMethod: effectiveJoinMethod,
                joinCode: effectiveJoinCode,
                joinRole: draft?.joinRole !== undefined ? draft.joinRole : String(rawJoin?.role || (safeRoleIds[0] || 'default')),
                joinGroup: draft?.joinGroup !== undefined ? draft.joinGroup : String(rawJoin?.group || ''),
                joinExpire: draft?.joinExpire !== undefined ? draft.joinExpire : formatLocalDateTimeInput(rawJoin?.expire, tzOffset),
                directJoinUrl: urls.directJoinUrl,
                quickJoinUrl: urls.quickJoinUrl,
                inviteShareText,
            },
            groupDraft: {
                groupName: feedback?.groupDraft?.groupName || '',
                uids: feedback?.groupDraft?.uids || [],
            },
            assignableRoles,
            groupNames: groupCards.map((g) => g.name),
            groupCards,
            members,
            privateInfo,
            roleSummaries,
            isSystemDomain: domainId === 'system',
            tabLinks: {
                basic: this.url('sitoj_settings', { query: cleanQuery({ tab: 'basic' }) }),
                sharing: this.url('sitoj_settings', { query: cleanQuery({ tab: 'sharing' }) }),
                groups: this.url('sitoj_settings', { query: cleanQuery({ tab: 'groups' }) }),
            },
            classicLinks: {
                dashboard: this.url('domain_dashboard', { query: cleanQuery({ classic: 1 }) }),
                roles: this.url('domain_role', { query: cleanQuery({ classic: 1 }) }),
                permissions: this.url('domain_permission', { query: cleanQuery({ classic: 1 }) }),
            },
        };
    }

    async get() {
        const activeTab = normalizeSettingsTab(this.request.query.tab);
        const saved = typeof this.request.query.saved === 'string' ? this.request.query.saved : '';
        await this.loadSettingsView(activeTab, { saved });
    }

    async post() {
        await this.enforceRateLimit();
        const domainId = this.domain._id;
        const body = (this.request.body || {}) as Record<string, unknown>;
        const op = typeof body.operation === 'string' ? body.operation.trim() : '';

        if (op === 'save_sharing' || body.confirm === 'save') {
            const sitojSharing = readSharing({
                enabled: body.enabled === 'on' || body.enabled === '1',
                homework: body.homework === 'after',
                contest: body.contest === 'after',
            });
            await DomainModel.edit(domainId, { sitojSharing } as Parameters<typeof DomainModel.edit>[1]);
            this.response.redirect = this.url('sitoj_settings', { query: cleanQuery({ tab: 'sharing', saved: 'sharing' }) });
            return;
        }

        if (op === 'save_basic') {
            if (domainId === 'system') {
                await this.loadSettingsView('basic', { error: '全校主站基础信息请在系统管理中调整。' });
                return;
            }
            const [roles, rawGroups] = await Promise.all([
                DomainModel.getRoles(this.domain),
                UserModel.listGroup(domainId),
            ]);
            const safeRoleIds = getSafeRoleIdsForActor(this, roles as Array<{ _id: string; perm: bigint | number | string }>);
            const validGroupNames = rawGroups
                .map((g) => g.name)
                .filter((name) => !Number.isSafeInteger(Number(name)));
            const tzOffset = resolveTimezoneOffsetMinutes(this.user.timeZone);
            const parsedJoinMethod = Number(body.joinMethod ?? JOIN_METHOD_NONE);
            const basicDraft: BasicDraftOverride = {
                name: typeof body.name === 'string' ? body.name : '',
                bulletin: typeof body.bulletin === 'string' ? body.bulletin : '',
                shareMode: typeof body.shareMode === 'string' ? body.shareMode : 'none',
                shareCustom: typeof body.shareCustom === 'string' ? body.shareCustom : '',
                joinMethod: Number.isFinite(parsedJoinMethod) ? parsedJoinMethod : JOIN_METHOD_NONE,
                joinCode: typeof body.joinCode === 'string' ? body.joinCode : '',
                joinRole: typeof body.joinRole === 'string' ? body.joinRole : '',
                joinGroup: typeof body.joinGroup === 'string' ? body.joinGroup : '',
                joinExpire: typeof body.joinExpire === 'string' ? body.joinExpire : '',
            };
            const validated = validateTeamBasicSettings(basicDraft, {
                validRoleIds: safeRoleIds,
                validGroupNames,
                tzOffsetMinutes: tzOffset,
            });

            if (validated.ok === false) {
                await this.loadSettingsView('basic', { error: validated.error, basicDraft });
                return;
            }

            await DomainModel.edit(domainId, {
                name: validated.data.name,
                bulletin: validated.data.bulletin,
                share: validated.data.share,
                _join: validated.data._join,
            } as Parameters<typeof DomainModel.edit>[1]);
            this.response.redirect = this.url('sitoj_settings', { query: cleanQuery({ tab: 'basic', saved: 'basic' }) });
            return;
        }

        if (op === 'create_group') {
            const rawGroupName = typeof body.groupName === 'string' ? body.groupName : '';
            const outcome = await withDomainGroupLock(domainId, async () => {
                const [rawGroups, domainUsers] = await Promise.all([
                    UserModel.listGroup(domainId),
                    DomainModel.getMultiUserInDomain(domainId, { join: true }).project({ uid: 1 }).toArray(),
                ]);
                const validMemberUids = domainUsers.map((u) => u.uid as number);
                const check = validateGroupCreationInput(rawGroupName, body.uids, {
                    existingNames: rawGroups.map((g) => g.name),
                    validDomainMemberUids: validMemberUids,
                });
                if (check.ok === false) {
                    return {
                        ok: false as const,
                        error: check.error,
                        draftUids: filterValidGroupMemberUids(body.uids, validMemberUids),
                    };
                }
                await UserModel.updateGroup(domainId, check.name, check.uids);
                return { ok: true as const };
            });

            if (outcome.ok === false) {
                await this.loadSettingsView('groups', {
                    error: outcome.error,
                    groupDraft: { groupName: rawGroupName, uids: outcome.draftUids },
                });
                return;
            }
            this.response.redirect = this.url('sitoj_settings', { query: cleanQuery({ tab: 'groups', saved: 'group_created' }) });
            return;
        }

        if (op === 'rename_group') {
            const oldName = typeof body.oldGroupName === 'string' ? body.oldGroupName.trim() : '';
            const outcome = await withDomainGroupLock(domainId, async () => {
                const rawGroups = await UserModel.listGroup(domainId);
                const current = rawGroups.find((g) => g.name === oldName);
                if (!current || Number.isSafeInteger(Number(oldName))) {
                    return { ok: false as const, error: '原分组不存在，请刷新后重试。' };
                }
                const check = validateGroupName(body.newGroupName, rawGroups.map((g) => g.name));
                if (check.ok === false) {
                    return { ok: false as const, error: check.error };
                }
                if (!current.uids.length) {
                    return { ok: false as const, error: '原分组已无成员，无法重命名。' };
                }
                await UserModel.updateGroup(domainId, check.name, current.uids);
                await deleteDomainGroup(domainId, oldName);
                await syncDomainJoinGroup(domainId, { type: 'rename', oldName, newName: check.name });
                return { ok: true as const };
            });

            if (outcome.ok === false) {
                await this.loadSettingsView('groups', { error: outcome.error });
                return;
            }
            this.response.redirect = this.url('sitoj_settings', { query: cleanQuery({ tab: 'groups', saved: 'group_renamed' }) });
            return;
        }

        if (op === 'delete_group') {
            const targetName = typeof body.groupName === 'string' ? body.groupName.trim() : '';
            const outcome = await withDomainGroupLock(domainId, async () => {
                const rawGroups = await UserModel.listGroup(domainId);
                if (!rawGroups.some((g) => g.name === targetName) || Number.isSafeInteger(Number(targetName))) {
                    return { ok: false as const, error: '目标分组不存在。' };
                }
                await deleteDomainGroup(domainId, targetName);
                await syncDomainJoinGroup(domainId, { type: 'delete', name: targetName });
                return { ok: true as const };
            });

            if (outcome.ok === false) {
                await this.loadSettingsView('groups', { error: outcome.error });
                return;
            }
            this.response.redirect = this.url('sitoj_settings', { query: cleanQuery({ tab: 'groups', saved: 'group_deleted' }) });
            return;
        }

        if (op === 'update_group_members') {
            const targetName = typeof body.groupName === 'string' ? body.groupName.trim() : '';
            const outcome = await withDomainGroupLock(domainId, async () => {
                const [rawGroups, domainUsers] = await Promise.all([
                    UserModel.listGroup(domainId),
                    DomainModel.getMultiUserInDomain(domainId, { join: true }).project({ uid: 1 }).toArray(),
                ]);
                if (!rawGroups.some((g) => g.name === targetName) || Number.isSafeInteger(Number(targetName))) {
                    return { ok: false as const, error: '目标分组不存在。' };
                }
                const validUids = filterValidGroupMemberUids(body.uids, domainUsers.map((u) => u.uid as number));
                if (validUids.length === 0) {
                    await deleteDomainGroup(domainId, targetName);
                    await syncDomainJoinGroup(domainId, { type: 'delete', name: targetName });
                    return { ok: true as const, emptied: true };
                }
                await UserModel.updateGroup(domainId, targetName, validUids);
                return { ok: true as const, emptied: false };
            });

            if (outcome.ok === false) {
                await this.loadSettingsView('groups', { error: outcome.error });
                return;
            }
            this.response.redirect = this.url('sitoj_settings', {
                query: cleanQuery({ tab: 'groups', saved: outcome.emptied ? 'group_emptied' : 'group_members' }),
            });
            return;
        }

        await this.loadSettingsView('basic', { error: '未知设置操作，请刷新后重试。' });
    }
}

export function installTeamSettings(ctx: Context) {
    ctx.Route('sitoj_settings', '/domain/settings', TeamSettingsHandler);
    ctx.injectUI('DomainManage', 'sitoj_settings', { family: 'SitOJ Tools', icon: 'setting' }, PERM.PERM_EDIT_DOMAIN);
}
