import { DomainModel, Handler, PRIV, UserModel, type Context } from 'hydrooj';
import {
    extractJoinedDomainIds, filterDiscoverableTeams, isJoinSettingsActive, isUserBannedInDomain,
    JOIN_METHOD_ALL, JOIN_METHOD_CODE, normalizeDomainCandidate, resolveInviteCodeMatches,
    resolveSafeJoinRole, type DomainCandidate, type RawHydroDomainDoc,
} from './teams-core';
import { cleanQuery } from './url-safe';

type DomainModelWithHelpers = typeof DomainModel & {
    getJoinSettings?: (doc: unknown, role?: string) => unknown;
    setUserRole?: (domainId: string, uid: number, role: string, join?: boolean) => Promise<unknown>;
};

async function loadCandidateDomains(): Promise<DomainCandidate[]> {
    const rawDocs = await DomainModel.getMulti({ _id: { $ne: 'system' } })
        .project({ _id: 1, name: 1, bulletin: 1, owner: 1, _join: 1, roles: 1 })
        .toArray() as RawHydroDomainDoc[];
    const dm = DomainModel as DomainModelWithHelpers;
    return rawDocs.map((doc) => {
        let resolved = doc._join ?? null;
        if (!resolved && typeof dm.getJoinSettings === 'function') {
            try {
                resolved = dm.getJoinSettings(doc) as DomainCandidate['joinSettings'];
            } catch { /* fallback to _join */ }
        }
        return normalizeDomainCandidate(doc, resolved);
    });
}

async function applyUserJoinDomain(domain: DomainCandidate, uid: number) {
    const roles = await DomainModel.getRoles(domain as Parameters<typeof DomainModel.getRoles>[0]).catch(() => []);
    const validRoleIds = roles.length
        ? roles.map((r: { _id: string }) => r._id)
        : ['default', ...Object.keys(domain.roles || {})];
    const role = resolveSafeJoinRole(domain.joinSettings?.role, validRoleIds);

    const dm = DomainModel as DomainModelWithHelpers;
    if (typeof dm.setUserRole === 'function') {
        await dm.setUserRole(domain._id, uid, role, true);
    } else {
        await DomainModel.setUserInDomain(domain._id, uid, { role, join: true });
    }

    const groupName = domain.joinSettings?.group?.trim();
    if (groupName) {
        const groups = await UserModel.listGroup(domain._id);
        const existing = groups.find((g) => g.name === groupName);
        const nextUids = Array.from(new Set([...(existing?.uids || []), uid]));
        await UserModel.updateGroup(domain._id, groupName, nextUids);
    }
}

/**
 * 增强「我的团队」页面（home_domain.html）：
 * - 提供单邀请码一步入队入口
 * - 展示公开/可加入课程团队卡片列表，支持按课程名或简介搜索
 */
export async function enhanceHomeDomainPage(h: Handler) {
    if (!h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
    const d = h.response.body || {};
    const keyword = typeof h.request.query.q === 'string' ? h.request.query.q.trim() : '';
    const [allDomains, joinedDict] = await Promise.all([
        loadCandidateDomains(),
        DomainModel.getDictUserByDomainId(h.user._id),
    ]);
    const joinedIds = extractJoinedDomainIds(joinedDict);
    const discoverable = filterDiscoverableTeams(allDomains, joinedIds, keyword).map((card) => ({
        ...card,
        enterHref: h.url('homepage', { domainId: card.id }),
        joinHref: h.url('domain_join', { query: cleanQuery({ target: card.id }) }),
    }));
    d.discoverTeams = discoverable;
    d.discoverQuery = keyword;
    d.quickJoinUrl = h.url('sitoj_team_join', { domainId: 'system' });
}

/**
 * 单邀请码直达入队与多候选团队确认处理器：
 * - noCheckPermView = true：避免从私有域跳转触发 403
 * - get()/post() 均实施限流，且 GET 不再暴露单邀请码对应的私有团队元信息
 */
export class QuickJoinTeamHandler extends Handler {
    noCheckPermView = true;

    private renderCandidates(candidates: DomainCandidate[], code: string, errorMessage = '') {
        this.response.template = 'domain_join.html';
        this.response.body = {
            page_name: 'domain_join',
            quickJoinMode: true,
            quickJoinUrl: this.url('sitoj_team_join', { domainId: 'system' }),
            code,
            errorMessage,
            candidates: candidates.map((d) => ({
                id: d._id,
                name: d.name,
                bulletin: d.bulletin || '',
                needsCode: Number(d.joinSettings?.method) === JOIN_METHOD_CODE,
            })),
        };
    }

    private async enforceRateLimit() {
        const limiter = (this as Handler & { limitRate?: (op: string, period: number, max: number) => Promise<void> }).limitRate;
        if (typeof limiter === 'function') {
            await limiter.call(this, 'domain_join', 60, 10);
        }
    }

    async get() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        await this.enforceRateLimit();
        // 不在 GET 中根据 ?code= 暴露私有团队元信息，统一由 POST 表单校验与加入
        this.renderCandidates([], '');
    }

    async post() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        await this.enforceRateLimit();

        const body = (this.request.body || {}) as Record<string, unknown>;
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const target = typeof body.target === 'string' ? body.target.trim() : '';
        const domains = await loadCandidateDomains();

        const fail = (message: string, candidates: DomainCandidate[] = [], status = 400) => {
            if (this.request.json) {
                this.response.status = status;
                this.response.body = { error: { name: 'InvalidJoinInvitationCodeError', message } };
                return;
            }
            this.renderCandidates(candidates, code, message);
        };

        let chosen: DomainCandidate | null = null;
        if (target) {
            const candidate = domains.find((d) => d._id === target);
            if (!candidate || !isJoinSettingsActive(candidate.joinSettings)) {
                fail('该团队暂未开放加入，请联系团队管理员。');
                return;
            }
            const method = Number(candidate.joinSettings?.method);
            if (method === JOIN_METHOD_CODE && String(candidate.joinSettings?.code || '').trim() !== code) {
                fail('邀请码无效或已过期，请联系团队管理员。', [candidate]);
                return;
            }
            if (method !== JOIN_METHOD_ALL && method !== JOIN_METHOD_CODE) {
                fail('该团队暂未开放加入，请联系团队管理员。');
                return;
            }
            chosen = candidate;
        } else {
            const resolution = resolveInviteCodeMatches(domains, code);
            if (resolution.kind === 'invalid' || resolution.kind === 'none') {
                fail('邀请码无效或已过期，请联系团队管理员。');
                return;
            }
            if (resolution.kind === 'multiple') {
                if (this.request.json) {
                    this.response.body = {
                        multiple: true,
                        candidates: resolution.domains.map((d) => ({ id: d._id, name: d.name })),
                    };
                    return;
                }
                this.renderCandidates(resolution.domains, code);
                return;
            }
            chosen = resolution.domain;
        }

        // Hydro 的已加入团队字典会过滤 join: false，退队不应清除封禁。
        const existingEntry = await DomainModel.getMultiUserInDomain(chosen._id, { uid: this.user._id })
            .project({ role: 1, join: 1 }).next();
        if (isUserBannedInDomain(existingEntry)) {
            fail('当前账号已被该团队停用，请联系团队管理员。', [], 403);
            return;
        }

        const alreadyJoined = existingEntry?.join === true;
        if (!alreadyJoined) {
            await applyUserJoinDomain(chosen, this.user._id);
        }

        const nextUrl = this.url('homepage', { domainId: chosen._id });
        if (this.request.json) {
            this.response.body = { url: nextUrl, domainId: chosen._id };
            return;
        }
        this.response.redirect = nextUrl;
    }
}

export function installTeamJoin(ctx: Context) {
    ctx.Route('sitoj_team_join', '/home/domain/join-by-code', QuickJoinTeamHandler);
}
