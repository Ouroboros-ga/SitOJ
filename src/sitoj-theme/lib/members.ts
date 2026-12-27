import { Handler, PERM, UserModel } from 'hydrooj';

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
    const [groups, users] = await Promise.all([
        UserModel.listGroup(h.domain._id),
        privateInfo && people.length ? UserModel.getMulti({ _id: { $in: people.map(m => m._id) } })
            .project({ _id: 1, studentId: 1 }).toArray() : [],
    ]);
    const studentIds = new Map(users.map(u => [u._id, u.studentId] as const));
    const byMember = new Map<number, string[]>();
    for (const group of groups) {
        for (const uid of group.uids) {
            const list = byMember.get(uid) || [];
            list.push(group.name);
            byMember.set(uid, list);
        }
    }
    const members = people.map(person => ({
        person, studentId: studentIds.get(person._id),
        groups: byMember.get(person._id) || [],
        role: person.role || 'default',
        fixed: person._id === h.domain.owner || person._id === h.user._id,
    }));
    h.response.body = {
        ...body, members, privateInfo, groupNames: groups.map(g => g.name), page_name: 'domain_user',
    };
    h.response.template = 'sitoj_members.html';
}
