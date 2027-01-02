import { DomainModel, Handler, PERM, PRIV, UserModel, type Context } from 'hydrooj';
import { validateMemberInlineUpdate } from './teacher-core';
import { isUserBannedInDomain } from './teams-core';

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
        return {
            person,
            studentId: studentIds.get(person._id),
            groups: byMember.get(person._id) || [],
            role: person.role || 'default',
            fixed: isOwner || person._id === h.user._id,
            isBanned,
            canInlineEdit: (!isOwner || person._id === h.user._id) && !isBanned,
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
        groupsManageUrl: h.url('sitoj_settings', { query: { tab: 'groups' } }),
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

        const [duList, rawGroups] = await Promise.all([
            Number.isSafeInteger(targetUid) && targetUid > 0
                ? DomainModel.getMultiUserInDomain(domainId, { uid: targetUid }).project({ uid: 1, role: 1, join: 1 }).limit(1).toArray()
                : Promise.resolve([]),
            UserModel.listGroup(domainId),
        ]);
        const targetEntry = duList[0] || null;
        const validGroups = rawGroups.filter(g => !Number.isSafeInteger(Number(g.name)));

        const validated = validateMemberInlineUpdate({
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

        if (validated.ok === false) {
            if (this.request.json) {
                this.response.status = 400;
                this.response.body = { error: { message: validated.error } };
                return;
            }
            this.response.redirect = this.url('domain_user');
            return;
        }

        const { uid, displayName, groups: nextGroups } = validated.data;
        // 仅更新团队内显示名，绝不传入 role 或 join 字段，防止越权提权或误改封禁状态
        await DomainModel.setUserInDomain(domainId, uid, { displayName });

        const nextGroupSet = new Set(nextGroups);
        for (const group of validGroups) {
            const hasNow = group.uids.includes(uid);
            const shouldHave = nextGroupSet.has(group.name);
            if (hasNow === shouldHave) continue;
            const updatedUids = shouldHave
                ? Array.from(new Set([...group.uids, uid]))
                : group.uids.filter(id => id !== uid);
            await UserModel.updateGroup(domainId, group.name, updatedUids);
        }

        if (this.request.json) {
            this.response.body = {
                ok: true,
                uid,
                displayName,
                groups: nextGroups,
            };
            return;
        }
        this.response.redirect = this.url('domain_user');
    }
}

export function installMemberInlineTools(ctx: Context) {
    ctx.Route('sitoj_member_inline', '/domain/member/inline-update', MemberInlineUpdateHandler);
}
