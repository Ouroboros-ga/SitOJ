import { DomainModel, Handler, PRIV, UserModel, type Context } from 'hydrooj';
import {
    filterDiscoverableTeams, isJoinSettingsActive, JOIN_METHOD_ALL, JOIN_METHOD_CODE,
    resolveInviteCodeMatches, type DomainCandidate,
} from './teams-core';

async function loadCandidateDomains(): Promise<DomainCandidate[]> {
    return DomainModel.getMulti({ _id: { $ne: 'system' } })
        .project({ _id: 1, name: 1, bulletin: 1, owner: 1, joinSettings: 1 })
        .toArray();
}

async function applyUserJoinDomain(domain: DomainCandidate, uid: number) {
    const role = domain.joinSettings?.role || 'default';
    await DomainModel.setUserInDomain(domain._id, uid, { role, join: true });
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
    const joinedIds = new Set<string>(['system', ...Object.keys(joinedDict || {})]);
    const discoverable = filterDiscoverableTeams(allDomains, joinedIds, keyword).map((card) => ({
        ...card,
        enterHref: h.url('homepage', { domainId: card.id }),
        joinHref: h.url('domain_join', { query: { target: card.id } }),
    }));
    d.discoverTeams = discoverable;
    d.discoverQuery = keyword;
    d.quickJoinUrl = h.url('sitoj_team_join');
}

/**
 * 单邀请码直达入队与多候选团队确认处理器。
 */
export class QuickJoinTeamHandler extends Handler {
    private renderCandidates(candidates: DomainCandidate[], code: string, errorMessage = '') {
        this.response.template = 'domain_join.html';
        this.response.body = {
            page_name: 'domain_join',
            quickJoinMode: true,
            quickJoinUrl: this.url('sitoj_team_join'),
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

    async get() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const code = typeof this.request.query.code === 'string' ? this.request.query.code.trim() : '';
        if (!code) {
            this.renderCandidates([], '');
            return;
        }
        const domains = await loadCandidateDomains();
        const match = resolveInviteCodeMatches(domains, code);
        if (match.kind === 'multiple') {
            this.renderCandidates(match.domains, code);
            return;
        }
        if (match.kind === 'single') {
            this.renderCandidates([match.domain], code);
            return;
        }
        this.renderCandidates([], code, '邀请码无效或已过期，请联系团队管理员。');
    }

    async post() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const body = (this.request.body || {}) as Record<string, unknown>;
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const target = typeof body.target === 'string' ? body.target.trim() : '';
        const domains = await loadCandidateDomains();
        const joinedDict = await DomainModel.getDictUserByDomainId(this.user._id);

        const fail = (message: string, candidates: DomainCandidate[] = []) => {
            if (this.request.json) {
                this.response.status = 400;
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
                        url: this.url('sitoj_team_join', { query: { code } }),
                        multiple: true,
                    };
                    return;
                }
                this.renderCandidates(resolution.domains, code);
                return;
            }
            chosen = resolution.domain;
        }

        const alreadyJoined = Boolean(joinedDict && Object.hasOwn(joinedDict, chosen._id) && joinedDict[chosen._id]?.join);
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
