import { DomainModel, Handler, PERM, PRIV, UserModel, type Context } from 'hydrooj';
import { deleteDomainGroup, syncDomainJoinGroup, withDomainGroupLock } from './group-lock';
import { validateMemberInlineUpdate } from './teacher-core';
import { isUserBannedInDomain } from './teams-core';
import { cleanQuery } from './url-safe';

interface Member {
    _id: number;
    uname: string;
    displayName?: string;
    role?: string;
    join: boolean;
}

/** Enrich only the rows Hydro has already returned to this team administrator. */
export async function memberPage(h: Handler) {
    const body = h.response.body;
    const people = Object.values(body.rudocs as Record<string, Member[]>).flat();
    const privateInfo = h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
    const [rawGroups, users] = await Promise.all([
        UserModel.listGroup(h.domain._id),
        privateInfo && people.length ? UserModel.getMulti({ _id: { $in: people.map(m => m._id) } })
            .project({ _id: 1, studentId: 1 }).toArray() : [],
    ]);
    const groups = rawGroups.filter(g => !Number.isSafeInteger(Number(g.name)));
    const studentIds = new Map(users.map(u => [u._id, u.studentId] as const));
    const byMember = new Map<number, string[]>();
    for (const group of groups) {
        for (const uid of group.uids) {
            const list = byMember.get(uid) || [];
            list.push(group.name);
            byMember.set(uid, list);
        }
    }
    const members = people.map(person => {
        const isOwner = person._id === h.domain.owner;
        const isBanned = isUserBannedInDomain({ role: person.role, join: person.join });
        const joined = person.join === true || isOwner;
        return {
            person,
            studentId: studentIds.get(person._id),
            groups: byMember.get(person._id) || [],
            role: person.role || 'default',
            fixed: isOwner || person._id === h.user._id,
            isBanned,
            canInlineEdit: joined && (!isOwner || person._id === h.user._id) && !isBanned,
        };
    });
    h.response.body = {
        ...body,
        members,
        privateInfo,
        groupNames: groups.map(g => g.name).sort((a, b) => a.localeCompare(b, 'zh-CN')),
        page_name: 'domain_user',
        inlineUpdateUrl: h.url('sitoj_member_inline'),
        rosterSyncUrl: h.url('sitoj_roster_sync'),
        groupsManageUrl: h.url('sitoj_settings', { query: cleanQuery({ tab: 'groups' }) }),
        settingsUrl: h.url('sitoj_settings'),
    };
    h.response.template = 'sitoj_members.html';
}

export class MemberInlineUpdateHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
    }

    async post() {
        const limiter = (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate;
        if (typeof limiter === 'function') {
            await limiter.call(this, 'sitoj_member_inline', 60, 60);
        }

        const domainId = this.domain._id;
        const body = (this.request.body || {}) as Record<string, unknown>;
        const targetUid = Number.parseInt(String(body.uid ?? '').trim(), 10);

        const [duList, initialGroups] = await Promise.all([
            Number.isSafeInteger(targetUid) && targetUid > 0
                ? DomainModel.getMultiUserInDomain(domainId, { uid: targetUid }).project({ uid: 1, role: 1, join: 1 }).limit(1).toArray()
                : Promise.resolve([]),
            UserModel.listGroup(domainId),
        ]);
        const targetEntry = duList[0] || null;
        const initialValidGroupNames = initialGroups
            .map(g => g.name)
            .filter(name => !Number.isSafeInteger(Number(name)));

        const precheck = validateMemberInlineUpdate({
            uid: body.uid,
            displayName: body.displayName,
            groups: body.groups,
        }, {
            domainOwner: this.domain.owner,
            actorUid: this.user._id,
            targetExists: Boolean(targetEntry),
            targetEntry,
            validGroupNames: initialValidGroupNames,
        });

        const fail = (message: string) => {
            if (this.request.json) {
                this.response.status = 400;
                this.response.body = { error: { message } };
                return;
            }
            this.response.redirect = this.url('domain_user');
        };

        if (precheck.ok === false) {
            fail(precheck.error);
            return;
        }

        const { uid, displayName } = precheck.data;
        // 1) 先更新团队内显示名（绝不传入 role 或 join 字段，防止越权提权或误改封禁状态）
        await DomainModel.setUserInDomain(domainId, uid, { displayName });

        // 2) 按 domainId 串行加锁，在锁内重读最新分组列表再写回，消除并发整组覆盖导致的 Lost Update
        const groupOutcome = await withDomainGroupLock(domainId, async () => {
            const latestRawGroups = await UserModel.listGroup(domainId);
            const validGroups = latestRawGroups.filter(g => !Number.isSafeInteger(Number(g.name)));
            const validatedInLock = validateMemberInlineUpdate({
                uid: body.uid,
                displayName: body.displayName,
                groups: body.groups,
            }, {
                domainOwner: this.domain.owner,
                actorUid: this.user._id,
                targetExists: Boolean(targetEntry),
                targetEntry,
                validGroupNames: validGroups.map(g => g.name),
            });
            if (validatedInLock.ok === false) {
                return { ok: false as const, error: validatedInLock.error };
            }

            const nextGroups = validatedInLock.data.groups;
            const nextGroupSet = new Set(nextGroups);
            const removedGroups: string[] = [];
            const remainingGroups: string[] = [];

            for (const group of validGroups) {
                const hasNow = group.uids.includes(uid);
                const shouldHave = nextGroupSet.has(group.name);
                if (hasNow === shouldHave) {
                    remainingGroups.push(group.name);
                    continue;
                }
                const updatedUids = shouldHave
                    ? Array.from(new Set([...group.uids, uid]))
                    : group.uids.filter(id => id !== uid);
                if (updatedUids.length === 0) {
                    await deleteDomainGroup(domainId, group.name);
                    await syncDomainJoinGroup(domainId, { type: 'delete', name: group.name });
                    removedGroups.push(group.name);
                } else {
                    await UserModel.updateGroup(domainId, group.name, updatedUids);
                    remainingGroups.push(group.name);
                }
            }

            remainingGroups.sort((a, b) => a.localeCompare(b, 'zh-CN'));
            return { ok: true as const, groups: nextGroups, removedGroups, remainingGroups };
        });

        if (groupOutcome.ok === false) {
            fail(groupOutcome.error);
            return;
        }

        if (this.request.json) {
            this.response.body = {
                ok: true,
                uid,
                displayName,
                groups: groupOutcome.groups,
                removedGroups: groupOutcome.removedGroups,
                remainingGroups: groupOutcome.remainingGroups,
            };
            return;
        }
        this.response.redirect = this.url('domain_user');
    }
}

export function installMemberInlineTools(ctx: Context) {
    ctx.Route('sitoj_member_inline', '/domain/member/inline-update', MemberInlineUpdateHandler);
}
