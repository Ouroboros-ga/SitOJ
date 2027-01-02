/**
 * 团队（Domain）单邀请码入队解析、公开团队发现与切队路径保留映射纯逻辑。
 */

export const JOIN_METHOD_NONE = 0;
export const JOIN_METHOD_ALL = 1;
export const JOIN_METHOD_CODE = 2;

export interface DomainJoinSettingsLike {
    method?: number;
    code?: string;
    role?: string;
    group?: string;
    expire?: Date | string | number | null;
}

export interface RawHydroDomainDoc {
    _id: string;
    name: string;
    bulletin?: string;
    owner?: number;
    _join?: DomainJoinSettingsLike | null;
    joinSettings?: DomainJoinSettingsLike | null;
    roles?: Record<string, unknown>;
}

export interface DomainCandidate {
    _id: string;
    name: string;
    bulletin?: string;
    owner?: number;
    joinSettings?: DomainJoinSettingsLike | null;
    roles?: Record<string, unknown>;
}

export type InviteCodeResolution =
    | { kind: 'invalid' }
    | { kind: 'none' }
    | { kind: 'single'; domain: DomainCandidate }
    | { kind: 'multiple'; domains: DomainCandidate[] };

export interface DiscoverableTeamCard {
    id: string;
    name: string;
    summary: string;
    needsCode: boolean;
    joined: boolean;
}

/**
 * 将 HydroOJ 5.1.5 真实数据库文档（_join 字段）规范化为统一的 DomainCandidate。
 */
export function normalizeDomainCandidate(
    doc: RawHydroDomainDoc,
    resolvedJoinSettings?: DomainJoinSettingsLike | null,
): DomainCandidate {
    return {
        _id: doc._id,
        name: doc.name,
        bulletin: doc.bulletin,
        owner: doc.owner,
        joinSettings: resolvedJoinSettings ?? doc._join ?? doc.joinSettings ?? null,
        roles: doc.roles,
    };
}

/**
 * 从 DomainModel.getDictUserByDomainId 的结果中仅提取 join === true 的有效已加入团队 ID。
 * 已退队或被移出团队（join: false）的记录不计为已加入。
 */
export function extractJoinedDomainIds(
    joinedDict?: Record<string, { join?: boolean; role?: string } | null | undefined> | null,
): Set<string> {
    const ids = new Set<string>(['system']);
    if (!joinedDict) return ids;
    for (const [domainId, entry] of Object.entries(joinedDict)) {
        if (entry?.join === true) {
            ids.add(domainId);
        }
    }
    return ids;
}

/**
 * 判断用户在目标团队是否处于被封禁/停用状态（防止通过邀请码或公开加入覆盖封禁角色）。
 */
export function isUserBannedInDomain(
    entry?: { role?: string; join?: boolean } | null,
): boolean {
    if (!entry) return false;
    const role = typeof entry.role === 'string' ? entry.role.trim().toLowerCase() : '';
    return role === 'banned';
}

/**
 * 校验加入配置中的目标角色是否存在于团队角色表中，非法或 banned 角色回退为 default。
 */
export function resolveSafeJoinRole(
    desiredRole: unknown,
    validRoleIds: Iterable<string>,
): string {
    const valid = new Set(Array.from(validRoleIds).map((r) => String(r)));
    const candidate = typeof desiredRole === 'string' ? desiredRole.trim() : '';
    if (candidate && candidate.toLowerCase() !== 'banned' && valid.has(candidate)) {
        return candidate;
    }
    return valid.has('default') ? 'default' : (Array.from(valid).find((r) => r !== 'banned' && r !== 'guest') || 'default');
}

export function isJoinSettingsActive(settings?: DomainJoinSettingsLike | null, now = Date.now()): boolean {
    if (!settings) return false;
    const method = Number(settings.method ?? JOIN_METHOD_NONE);
    if (method !== JOIN_METHOD_ALL && method !== JOIN_METHOD_CODE) return false;
    if (method === JOIN_METHOD_CODE && !String(settings.code || '').trim()) return false;
    if (settings.expire) {
        const exp = new Date(settings.expire).getTime();
        if (Number.isFinite(exp) && exp <= now) return false;
    }
    return true;
}

/**
 * 仅凭单个邀请码自动解析可加入的目标团队。
 * - 若唯一命中：直接返回 single，可一步加入；
 * - 若多个团队复用同一邀请码：返回 multiple 供学生一键选择确认。
 */
export function resolveInviteCodeMatches(
    domains: DomainCandidate[],
    rawCode: unknown,
    now = Date.now(),
): InviteCodeResolution {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code || code.length > 64) return { kind: 'invalid' };

    const matches = domains.filter((d) => {
        if (!d || !d._id || d._id === 'system') return false;
        const js = d.joinSettings;
        if (!js || Number(js.method) !== JOIN_METHOD_CODE) return false;
        if (!isJoinSettingsActive(js, now)) return false;
        return String(js.code || '').trim() === code;
    });

    if (matches.length === 0) return { kind: 'none' };
    if (matches.length === 1) return { kind: 'single', domain: matches[0] };
    return {
        kind: 'multiple',
        domains: matches.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    };
}

function summarizeBulletin(bulletin?: string): string {
    if (!bulletin) return '';
    const plain = bulletin
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_`~|-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return plain.length > 96 ? `${plain.slice(0, 96)}…` : plain;
}

/**
 * 构建可发现/可加入团队卡片列表，支持按团队名、ID 或简介搜索。
 */
export function filterDiscoverableTeams(
    domains: DomainCandidate[],
    joinedIds: Set<string>,
    keyword?: string,
    now = Date.now(),
): DiscoverableTeamCard[] {
    const q = (keyword || '').trim().toLowerCase();
    return domains
        .filter((d) => d && d._id && d._id !== 'system' && isJoinSettingsActive(d.joinSettings, now))
        .filter((d) => {
            if (!q) return true;
            return (
                d.name.toLowerCase().includes(q)
                || d._id.toLowerCase().includes(q)
                || (d.bulletin || '').toLowerCase().includes(q)
            );
        })
        .map((d) => ({
            id: d._id,
            name: d.name,
            summary: summarizeBulletin(d.bulletin),
            needsCode: Number(d.joinSettings?.method) === JOIN_METHOD_CODE,
            joined: joinedIds.has(d._id),
        }))
        .sort((a, b) => Number(a.joined) - Number(b.joined) || Number(a.needsCode) - Number(b.needsCode) || a.name.localeCompare(b.name, 'zh-CN'));
}

// 跨团队通用的模块列表/工作台路径（切队后可安全保留）
const PRESERVED_EXACT_PATHS = new Set([
    '/p',
    '/record',
    '/homework',
    '/contest',
    '/training',
    '/ranking',
    '/discussion',
    '/teaching',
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

// 需要目标团队具备教学/管理权限的路径
const TEACHING_ONLY_PATHS = new Set([
    '/teaching',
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

// 具体资源详情路径 -> 平滑回退到目标团队对应列表页
const DETAIL_FALLBACKS: Array<[RegExp, string]> = [
    [/^\/p\/[^/]+(?:\/.*)?$/, '/p'],
    [/^\/record\/[^/]+(?:\/.*)?$/, '/record'],
    [/^\/homework\/[^/]+(?:\/.*)?$/, '/homework'],
    [/^\/contest\/[^/]+(?:\/.*)?$/, '/contest'],
    [/^\/training\/[^/]+(?:\/.*)?$/, '/training'],
    [/^\/discuss\/[^/]+(?:\/.*)?$/, '/discussion'],
];

/**
 * 剥离 URL 路径中的 /d/<domainId> 前缀，得到模块相对路径。
 */
export function stripDomainPrefix(pathname: string): string {
    const clean = (pathname || '/').split(/[?#]/)[0] || '/';
    const stripped = clean.replace(/^\/d\/[^/]+(?=\/|$)/, '');
    if (!stripped || stripped === '/') return '/';
    return stripped.length > 1 ? stripped.replace(/\/+$/, '') : stripped;
}

export interface SwitchPathOptions {
    targetDomainId: string;
    canTeachTarget?: boolean;
    canManageTarget?: boolean;
    manageMode?: boolean;
}

/**
 * 顶栏切队时计算目标 URL：
 * - 通用列表模块保留同模块路径；
 * - 教师管理路径仅在目标团队具备对应权限时保留，否则平滑回退到首页；
 * - 跨团队不存在的资源详情页（题目/记录/作业/比赛/题单 ID）平滑回退到目标团队对应列表页。
 */
export function mapPathForDomainSwitch(
    currentPathname: string,
    opts: SwitchPathOptions,
): string {
    const sub = stripDomainPrefix(currentPathname);
    let mapped = '/';

    if (PRESERVED_EXACT_PATHS.has(sub)) {
        if (TEACHING_ONLY_PATHS.has(sub)) {
            if (sub === '/teaching') {
                mapped = opts.canTeachTarget ? '/teaching' : '/';
            } else {
                mapped = opts.canManageTarget ? sub : '/';
            }
        } else {
            mapped = sub;
        }
    } else {
        for (const [pattern, fallback] of DETAIL_FALLBACKS) {
            if (pattern.test(sub)) {
                mapped = fallback;
                break;
            }
        }
    }

    const prefix = opts.targetDomainId === 'system'
        ? ''
        : `/d/${encodeURIComponent(opts.targetDomainId)}`;
    const base = prefix ? (mapped === '/' ? prefix : `${prefix}${mapped}`) : mapped;

    // 教师端管理列表切队时保留 manage=1&here=1
    if (
        opts.manageMode
        && opts.canTeachTarget
        && ['/p', '/homework', '/contest', '/training'].includes(mapped)
    ) {
        return `${base}?manage=1&here=1`;
    }
    return base;
}
