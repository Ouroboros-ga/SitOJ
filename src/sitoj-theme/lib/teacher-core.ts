import { isUserBannedInDomain, JOIN_METHOD_ALL, JOIN_METHOD_CODE, JOIN_METHOD_NONE, resolveSafeJoinRole, stripDomainPrefix, type DomainJoinSettingsLike } from './teams-core';

export interface TeacherTeamCapability {
    id: string;
    name: string;
    canTeach: boolean;
    canManageDomain: boolean;
    canCreateProblem?: boolean;
    canCreateTraining?: boolean;
    canCreateHomework?: boolean;
    canCreateContest?: boolean;
}

export interface TeacherSwitchTarget {
    id: string;
    name: string;
    current: boolean;
    href: string;
}

export type SettingsTab = 'basic' | 'sharing' | 'groups';

export interface TeamBasicSettingsInput {
    name?: unknown;
    bulletin?: unknown;
    shareMode?: unknown;
    shareCustom?: unknown;
    joinMethod?: unknown;
    joinCode?: unknown;
    joinRole?: unknown;
    joinGroup?: unknown;
    joinExpire?: unknown;
}

export interface ValidatedTeamBasicSettings {
    name: string;
    bulletin: string;
    share: string;
    _join: DomainJoinSettingsLike | null;
}

export interface MemberInlineUpdateInput {
    uid?: unknown;
    displayName?: unknown;
    groups?: unknown;
}

export interface MemberInlineContext {
    domainOwner: number;
    actorUid: number;
    targetExists: boolean;
    targetEntry?: { role?: string; join?: boolean } | null;
    validGroupNames: string[];
}

export interface RoleSummaryItem {
    id: string;
    label: string;
    description: string;
    count: number;
}

const VALID_SETTINGS_TABS = new Set<SettingsTab>(['basic', 'sharing', 'groups']);
const INVITE_CODE_RE = /^[a-zA-Z0-9]{4,64}$/;
const DOMAIN_ID_RE = /^[a-zA-Z]\w{3,31}$/;
const DATETIME_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

const MANAGE_DOMAIN_PATHS = new Set([
    '/domain/user',
    '/domain/group',
    '/domain/dashboard',
    '/domain/edit',
    '/domain/role',
    '/domain/permission',
    '/domain/join_applications',
    '/domain/settings',
    '/domain/code-sharing',
    '/domain/roster-sync',
    '/domain/grade-export',
    '/domain/training-to-contest',
]);

const MANAGE_LIST_PATHS = new Set(['/p', '/homework', '/contest', '/training']);

const RESOURCE_FALLBACKS: Array<[RegExp, string]> = [
    [/^\/p\/[^/]+(?:\/.*)?$/, '/p'],
    [/^\/homework\/[^/]+(?:\/.*)?$/, '/homework'],
    [/^\/contest\/[^/]+(?:\/.*)?$/, '/contest'],
    [/^\/training\/[^/]+(?:\/.*)?$/, '/training'],
    [/^\/record\/[^/]+(?:\/.*)?$/, '/record'],
];

export const ROLE_CATALOG: Record<string, { label: string; description: string }> = {
    root: { label: '负责人', description: '拥有本团队全部管理、出题、发布与成员管理权限。' },
    admin: { label: '管理员', description: '可管理团队成员、分组、设置、作业与比赛。' },
    teacher: { label: '教师', description: '可维护题目、题单、作业、比赛并查看学生提交。' },
    coach: { label: '教练', description: '可组织训练、维护题库与查看队内提交。' },
    setter: { label: '出题人', description: '可新建和编辑本团队题目、题单与测试数据。' },
    student: { label: '学生', description: '可浏览团队题库、完成题单与作业、参加团队比赛。' },
    member: { label: '成员', description: '可参与团队内部练习、题单与比赛。' },
    default: { label: '默认成员', description: '新加入成员的默认角色，具备常规练习与参赛权限。' },
    guest: { label: '访客', description: '未加入团队时的访问角色，课程与私有团队默认不可见。' },
    banned: { label: '已停用', description: '被停用的账号无法访问本团队内容，也不会被自助入队覆盖。' },
};

export function normalizeSettingsTab(raw: unknown): SettingsTab {
    const token = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return VALID_SETTINGS_TABS.has(token as SettingsTab) ? (token as SettingsTab) : 'basic';
}

function buildDomainUrl(domainId: string, subPath: string, query?: URLSearchParams): string {
    const prefix = domainId === 'system' ? '' : `/d/${encodeURIComponent(domainId)}`;
    const base = prefix ? (subPath === '/' ? prefix : `${prefix}${subPath}`) : subPath;
    const qs = query?.toString();
    return qs ? `${base}?${qs}` : base;
}

/**
 * 教师左栏全局快速切班路径映射：
 * - 优先保留当前所在的教师子页（工作台 / 成员 / 花名册 / 成绩单 / 团队设置 / 发布 / 管理列表）
 * - 严格按目标团队的真实权限决定是否保留，权限不足时安全回退到目标团队的 `/teaching` 或首页
 */
export function mapTeacherPathForTeamSwitch(
    currentPathname: string,
    currentQuery: Record<string, unknown>,
    target: TeacherTeamCapability,
): string {
    const sub = stripDomainPrefix(currentPathname);
    const fallbackHome = target.canTeach ? '/teaching' : '/';
    const outQuery = new URLSearchParams();

    if (sub === '/teaching') {
        return buildDomainUrl(target.id, target.canTeach ? '/teaching' : '/');
    }

    if (MANAGE_DOMAIN_PATHS.has(sub)) {
        if (!target.canManageDomain) {
            return buildDomainUrl(target.id, fallbackHome);
        }
        if (sub === '/domain/settings' && typeof currentQuery.tab === 'string') {
            const tab = normalizeSettingsTab(currentQuery.tab);
            if (tab !== 'basic') outQuery.set('tab', tab);
        }
        if (sub === '/domain/training-to-contest' && typeof currentQuery.targetType === 'string') {
            const tt = currentQuery.targetType.trim().toLowerCase();
            if (tt === 'homework' || tt === 'contest') outQuery.set('targetType', tt);
        }
        return buildDomainUrl(target.id, sub, outQuery);
    }

    if (sub === '/homework/create') {
        const ok = target.canCreateHomework ?? target.canTeach;
        return buildDomainUrl(target.id, ok ? '/homework/create' : fallbackHome);
    }
    if (sub === '/contest/create') {
        const ok = target.canCreateContest ?? target.canTeach;
        return buildDomainUrl(target.id, ok ? '/contest/create' : fallbackHome);
    }
    if (sub === '/problem/create' || sub === '/problem/import' || sub === '/problem/import/hydro') {
        const ok = target.canCreateProblem ?? target.canTeach;
        if (ok) return buildDomainUrl(target.id, sub);
        if (target.canTeach) {
            outQuery.set('manage', '1');
            outQuery.set('here', '1');
            return buildDomainUrl(target.id, '/p', outQuery);
        }
        return buildDomainUrl(target.id, '/');
    }
    if (sub === '/training/create') {
        const ok = target.canCreateTraining ?? target.canTeach;
        if (ok) return buildDomainUrl(target.id, '/training/create');
        if (target.canTeach) {
            outQuery.set('manage', '1');
            outQuery.set('here', '1');
            return buildDomainUrl(target.id, '/training', outQuery);
        }
        return buildDomainUrl(target.id, '/');
    }

    if (MANAGE_LIST_PATHS.has(sub)) {
        if (target.canTeach) {
            outQuery.set('manage', '1');
            outQuery.set('here', '1');
        }
        return buildDomainUrl(target.id, sub, outQuery);
    }

    for (const [pattern, listPath] of RESOURCE_FALLBACKS) {
        if (pattern.test(sub)) {
            if (target.canTeach && MANAGE_LIST_PATHS.has(listPath)) {
                outQuery.set('manage', '1');
                outQuery.set('here', '1');
            }
            return buildDomainUrl(target.id, listPath, outQuery);
        }
    }

    return buildDomainUrl(target.id, fallbackHome);
}

export function buildTeacherSwitchList(
    currentPathname: string,
    currentQuery: Record<string, unknown>,
    teams: TeacherTeamCapability[],
    currentDomainId: string,
): TeacherSwitchTarget[] {
    return teams
        .filter((t) => t.canTeach || t.id === currentDomainId)
        .map((t) => ({
            id: t.id,
            name: t.id === 'system' ? '全校' : t.name,
            current: t.id === currentDomainId,
            href: mapTeacherPathForTeamSwitch(currentPathname, currentQuery, t),
        }));
}

/**
 * 将表单中的 datetime-local（默认按北京时间 +08:00 解释，或使用传入偏移分钟数）解析为 Date。
 */
export function parseLocalDateTime(raw: unknown, tzOffsetMinutes = 480): Date | null | 'invalid' {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return null;
    const m = DATETIME_LOCAL_RE.exec(text);
    if (!m) return 'invalid';
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] ? Number(m[6]) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
        return 'invalid';
    }
    const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
        utcCheck.getUTCFullYear() !== year
        || utcCheck.getUTCMonth() !== month - 1
        || utcCheck.getUTCDate() !== day
    ) {
        return 'invalid';
    }
    return new Date(utcCheck.getTime() - tzOffsetMinutes * 60_000);
}

export function formatLocalDateTimeInput(date?: Date | string | number | null, tzOffsetMinutes = 480): string {
    if (!date) return '';
    const d = new Date(date);
    if (!Number.isFinite(d.getTime())) return '';
    const shifted = new Date(d.getTime() + tzOffsetMinutes * 60_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
        + `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

/**
 * 过滤可配置为「加入后默认角色」的安全角色列表：
 * - 强制排除 root、guest、banned
 * - 强制排除包含 PERM_EDIT_DOMAIN（团队管理）权限的高危角色
 * - 强制排除超出当前操作者自身权限集合的角色，防止通过开放入队间接提权
 */
export function filterSafeJoinRoleIds(
    roles: Array<{ _id: string; perm: bigint | number | string }>,
    options: {
        actorPerm?: bigint | null;
        isSuperOrOwner?: boolean;
        permEditDomainBit: bigint;
    },
): string[] {
    const forbiddenNames = new Set(['root', 'guest', 'banned']);
    const out: string[] = [];
    for (const role of roles) {
        const id = String(role._id || '').trim();
        if (!id || forbiddenNames.has(id.toLowerCase())) continue;
        let rolePerm = 0n;
        try {
            rolePerm = BigInt(role.perm ?? 0);
        } catch {
            continue;
        }
        // 绝不允许通过自助加入直接授予团队管理权限
        if ((rolePerm & options.permEditDomainBit) !== 0n) continue;
        // 非超级管理员/团队负责人时，目标角色权限必须是操作者权限的子集
        if (!options.isSuperOrOwner && typeof options.actorPerm === 'bigint') {
            if ((rolePerm & ~options.actorPerm) !== 0n) continue;
        }
        out.push(id);
    }
    return out;
}

/**
 * 分组重命名或删除后，同步调整 domain._join.group，防止后续邀请码入队重新复活已删除的旧分组。
 */
export function syncJoinGroupAfterMutation(
    currentJoin: DomainJoinSettingsLike | null | undefined,
    mutation: { type: 'rename'; oldName: string; newName: string } | { type: 'delete'; name: string },
): { changed: boolean; _join: DomainJoinSettingsLike | null } {
    if (!currentJoin || typeof currentJoin.group !== 'string' || !currentJoin.group.trim()) {
        return { changed: false, _join: currentJoin ?? null };
    }
    if (mutation.type === 'rename' && currentJoin.group === mutation.oldName) {
        return { changed: true, _join: { ...currentJoin, group: mutation.newName } };
    }
    if (mutation.type === 'delete' && currentJoin.group === mutation.name) {
        return { changed: true, _join: { ...currentJoin, group: '' } };
    }
    return { changed: false, _join: currentJoin };
}

/**
 * 校验并构造「团队基础信息与入队」配置，输出可直接写入 HydroOJ 5.1.5 `domain` 集合的字段（含真实 `_join` 字段）。
 */
export function validateTeamBasicSettings(
    input: TeamBasicSettingsInput,
    options: {
        validRoleIds: string[];
        validGroupNames: string[];
        tzOffsetMinutes?: number;
    },
): { ok: true; data: ValidatedTeamBasicSettings } | { ok: false; error: string; field?: string } {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return { ok: false, error: '请填写团队名称。', field: 'name' };
    if (name.length > 64) return { ok: false, error: '团队名称长度不能超过 64 个字符。', field: 'name' };

    const bulletin = typeof input.bulletin === 'string' ? input.bulletin.trim() : '';
    if (bulletin.length > 10_000) {
        return { ok: false, error: '团队简介与公告内容过长，请精简至 10000 字以内。', field: 'bulletin' };
    }

    const shareMode = typeof input.shareMode === 'string' ? input.shareMode.trim() : 'none';
    let share = '';
    if (shareMode === 'all') {
        share = '*';
    } else if (shareMode === 'custom') {
        const rawCustom = typeof input.shareCustom === 'string' ? input.shareCustom : '';
        const tokens = rawCustom.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
        if (!tokens.length) {
            return { ok: false, error: '请填写允许引用题目的团队 ID，多个用逗号分隔。', field: 'shareCustom' };
        }
        for (const token of tokens) {
            if (token !== 'system' && !DOMAIN_ID_RE.test(token)) {
                return { ok: false, error: `团队 ID「${token}」格式无效。`, field: 'shareCustom' };
            }
        }
        share = Array.from(new Set(tokens)).join(',');
    } else if (shareMode !== 'none') {
        return { ok: false, error: '题目引用策略无效。', field: 'shareMode' };
    }

    const method = Number(input.joinMethod ?? JOIN_METHOD_NONE);
    if (method !== JOIN_METHOD_NONE && method !== JOIN_METHOD_ALL && method !== JOIN_METHOD_CODE) {
        return { ok: false, error: '请选择有效的加入方式。', field: 'joinMethod' };
    }

    if (method === JOIN_METHOD_NONE) {
        return { ok: true, data: { name, bulletin, share, _join: null } };
    }

    const code = typeof input.joinCode === 'string' ? input.joinCode.trim() : '';
    if (method === JOIN_METHOD_CODE) {
        if (!code) return { ok: false, error: '开启邀请码加入时，请填写邀请码。', field: 'joinCode' };
        if (!INVITE_CODE_RE.test(code)) {
            return { ok: false, error: '邀请码仅支持 4~64 位英文字母和数字。', field: 'joinCode' };
        }
    }

    const blockedJoinRoles = new Set(['guest', 'banned', 'root']);
    const assignableRoles = options.validRoleIds.filter((r) => !blockedJoinRoles.has(r.toLowerCase()));
    const desiredRole = typeof input.joinRole === 'string' ? input.joinRole.trim() : '';
    if (desiredRole && (blockedJoinRoles.has(desiredRole.toLowerCase()) || !assignableRoles.includes(desiredRole))) {
        return { ok: false, error: '所选默认加入角色无效、权限过高或不允许分配。', field: 'joinRole' };
    }
    const role = resolveSafeJoinRole(desiredRole || 'default', assignableRoles);

    const joinGroup = typeof input.joinGroup === 'string' ? input.joinGroup.trim() : '';
    if (joinGroup && !options.validGroupNames.includes(joinGroup)) {
        return { ok: false, error: `默认分组「${joinGroup}」不存在，请先在分组管理中创建。`, field: 'joinGroup' };
    }

    const parsedExpire = parseLocalDateTime(input.joinExpire, options.tzOffsetMinutes ?? 480);
    if (parsedExpire === 'invalid') {
        return { ok: false, error: '邀请有效期格式无效，请重新选择日期和时间。', field: 'joinExpire' };
    }

    const _join: DomainJoinSettingsLike = method === JOIN_METHOD_CODE
        ? { method: JOIN_METHOD_CODE, code, role, group: joinGroup, expire: parsedExpire }
        : { method: JOIN_METHOD_ALL, role, group: joinGroup, expire: parsedExpire };

    return { ok: true, data: { name, bulletin, share, _join } };
}

/**
 * 校验教学分组名称，避免纯数字（会被 Hydro 当作 UID）与分隔符冲突。
 */
export function validateGroupName(
    rawName: unknown,
    existingNames: Iterable<string> = [],
): { ok: true; name: string } | { ok: false; error: string } {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) return { ok: false, error: '请填写分组名称。' };
    if (name.length > 32) return { ok: false, error: '分组名称长度不能超过 32 个字符。' };
    if (/[,，\r\n]/.test(name)) return { ok: false, error: '分组名称不能包含逗号或换行。' };
    if (Number.isSafeInteger(Number(name))) {
        return { ok: false, error: '分组名称不能为纯数字，建议改为如「1 班」或「A 组」。' };
    }
    const existingSet = new Set(Array.from(existingNames));
    if (existingSet.has(name)) {
        return { ok: false, error: `分组「${name}」已存在。` };
    }
    return { ok: true, name };
}

/**
 * 校验新建分组参数：HydroOJ 5.1.5 不支持无成员空分组，必须至少选择 1 名有效团队成员。
 */
export function validateGroupCreationInput(
    rawName: unknown,
    requestedUids: unknown,
    options: { existingNames: Iterable<string>; validDomainMemberUids: Iterable<number> },
): { ok: true; name: string; uids: number[] } | { ok: false; error: string } {
    const nameCheck = validateGroupName(rawName, options.existingNames);
    if (nameCheck.ok === false) return nameCheck;
    const uids = filterValidGroupMemberUids(requestedUids, options.validDomainMemberUids);
    if (uids.length === 0) {
        return { ok: false, error: '新建分组请至少选择 1 名初始成员。' };
    }
    return { ok: true, name: nameCheck.name, uids };
}

/**
 * 仅保留确实属于当前团队的有效成员 UID，防止表单篡改注入跨团队或无效编号。
 */
export function filterValidGroupMemberUids(
    requested: unknown,
    validDomainMemberUids: Iterable<number>,
): number[] {
    const allowed = new Set<number>(validDomainMemberUids);
    const rawList = Array.isArray(requested)
        ? requested
        : typeof requested === 'string'
            ? requested.split(/[,，\s]+/)
            : requested !== undefined && requested !== null
                ? [requested]
                : [];
    const out: number[] = [];
    const seen = new Set<number>();
    for (const item of rawList) {
        const uid = typeof item === 'number' ? item : Number.parseInt(String(item).trim(), 10);
        if (Number.isSafeInteger(uid) && uid > 0 && allowed.has(uid) && !seen.has(uid)) {
            seen.add(uid);
            out.push(uid);
        }
    }
    return out;
}

/**
 * 校验成员管理行内修改（仅允许修改团队内显示名与分组，严格保护负责人与封禁状态）。
 */
export function validateMemberInlineUpdate(
    input: MemberInlineUpdateInput,
    ctx: MemberInlineContext,
): { ok: true; data: { uid: number; displayName: string; groups: string[] } } | { ok: false; error: string } {
    const uid = typeof input.uid === 'number' ? input.uid : Number.parseInt(String(input.uid ?? '').trim(), 10);
    if (!Number.isSafeInteger(uid) || uid <= 0) {
        return { ok: false, error: '成员编号无效。' };
    }
    if (!ctx.targetExists) {
        return { ok: false, error: '该用户不是当前团队成员。' };
    }
    if (uid === ctx.domainOwner && ctx.actorUid !== ctx.domainOwner) {
        return { ok: false, error: '不能修改团队负责人的资料。' };
    }
    if (isUserBannedInDomain(ctx.targetEntry)) {
        return { ok: false, error: '该成员处于已停用状态，不能通过快捷编辑修改。' };
    }
    if (ctx.targetEntry?.join !== true && uid !== ctx.domainOwner) {
        return { ok: false, error: '该用户尚未加入当前团队，无法调整资料或分组。' };
    }

    const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
    if (displayName.length > 40) {
        return { ok: false, error: '团队内显示名不能超过 40 个字符。' };
    }
    if (/[\r\n]/.test(displayName)) {
        return { ok: false, error: '团队内显示名不能包含换行。' };
    }

    const validGroupSet = new Set(ctx.validGroupNames.filter((g) => !Number.isSafeInteger(Number(g))));
    const rawGroups = Array.isArray(input.groups)
        ? input.groups
        : typeof input.groups === 'string'
            ? input.groups.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
            : [];
    const groups: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawGroups) {
        const name = String(raw).trim();
        if (!name || seen.has(name)) continue;
        if (!validGroupSet.has(name)) {
            return { ok: false, error: `分组「${name}」不存在。` };
        }
        seen.add(name);
        groups.push(name);
    }

    return { ok: true, data: { uid, displayName, groups } };
}

export function buildRoleSummaries(
    roleIds: string[],
    members: Array<{ uid: number; role?: string }>,
    domainOwner: number,
): RoleSummaryItem[] {
    const counts = new Map<string, number>();
    for (const m of members) {
        const roleId = m.uid === domainOwner ? 'root' : (m.role || 'default');
        counts.set(roleId, (counts.get(roleId) || 0) + 1);
    }
    const ordered = Array.from(new Set(['root', ...roleIds]));
    return ordered
        .filter((id) => id !== 'guest' || (counts.get('guest') || 0) > 0)
        .map((id) => {
            const meta = ROLE_CATALOG[id] || { label: id, description: '团队自定义角色。' };
            return {
                id,
                label: meta.label,
                description: meta.description,
                count: counts.get(id) || 0,
            };
        });
}
