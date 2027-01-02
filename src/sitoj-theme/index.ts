import { join } from 'node:path';
import {
    ContestModel, DomainModel, Handler, PERM, PRIV, ProblemModel, SettingModel, STATUS, UserModel, moment, type Context,
} from 'hydrooj';
import { activity, invalidateDomainBoards, leaderboard, memberships, refreshBoards, tasks } from './lib/dashboard';
import { guardEventForms, secondaryPage } from './lib/secondary';
import { installStylesheet } from './lib/stylesheet';
import { installSharing, scopeFor } from './lib/sharing';
import { cleanQuery } from './lib/url-safe';
import { pageFrame, teaches } from './lib/frame';
import { installPublishing, publishingPage } from './lib/publishing';
import { authoringPage, installAuthorHooks, StatementPreviewHandler } from './lib/author';
import { readableRecords, recordDetailPage, recordsPage } from './lib/records';
import { installMemberInlineTools, memberPage } from './lib/members';
import { installTeamSettings } from './lib/settings';
import { accountPage, installAccountEnhancements } from './lib/account';
import { publicProfile, statisticsPage } from './lib/details';
import { invalidateLibraryTagCache, libraryPage } from './lib/library';
import { parseDifficultyFilter } from './lib/library-core';
import { collection } from './lib/collections';
import { crossTeamCollection, eventPage, eventState, localDate, trainingPage, trainingEditor } from './lib/learning';
import { buildEditorContext, problemPage } from './lib/problem';
import { enhanceHomeDomainPage, installTeamJoin } from './lib/teams';

export const name = 'sitoj-theme';

function teacherLinks(h: Handler) {
    const links: [bigint, string, string][] = [
        [PERM.PERM_CREATE_PROBLEM, '新建题目', 'problem_create'],
        [PERM.PERM_CREATE_TRAINING, '新建题单', 'training_create'],
        [PERM.PERM_CREATE_HOMEWORK, '布置作业', 'homework_create'],
        [PERM.PERM_CREATE_CONTEST, '创建比赛', 'contest_create'],
        [PERM.PERM_EDIT_DOMAIN, '转为作业', 'sitoj_training_bridge'],
        [PERM.PERM_EDIT_DOMAIN, '花名册', 'sitoj_roster_sync'],
        [PERM.PERM_EDIT_DOMAIN, '成绩单', 'sitoj_grade_export'],
        [PERM.PERM_EDIT_DOMAIN, '团队设置', 'sitoj_settings'],
    ];
    return links.filter(([perm]) => h.user.hasPerm(perm))
        .map(([, label, route]) => ({
            label, href: h.url(route, route === 'sitoj_training_bridge' ? { query: cleanQuery({ targetType: 'homework' }) } : {}),
        })).filter(link => link.href !== '#');
}

// Use the team roster for homework, including students who have yet to claim it.
// Open school-wide tasks and competitions only have a participation list.
async function students(h: Handler) {
    const id = h.domain._id;
    const [members, roles, groups] = await Promise.all([
        DomainModel.getMultiUserInDomain(id, { join: true }).project({ uid: 1, role: 1 }).toArray(),
        DomainModel.getRoles(h.domain), UserModel.listGroup(id),
    ]);
    const staff = new Set(roles.filter(r => BigInt(r.perm)
        & (PERM.PERM_EDIT_DOMAIN | PERM.PERM_EDIT_HOMEWORK | PERM.PERM_EDIT_CONTEST)).map(r => r._id));
    const ids = members.filter(m => m.uid > 0 && m.uid !== h.domain.owner
        && m.role !== 'guest' && !staff.has(m.role || 'default')).map(m => m.uid as number);
    const groupsByName = new Map(groups.map(g => [g.name, g.uids]));
    return (assign?: string[]) => {
        if (!assign?.length) return new Set(ids);
        const recipients = new Set(assign.flatMap(g => groupsByName.get(g) || [Number(g)]));
        return new Set(ids.filter(uid => recipients.has(uid)));
    };
}

class TeachingHandler extends Handler {
    async get() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const links = teacherLinks(this);
        if (!teaches(this.user)) this.checkPerm(PERM.PERM_EDIT_DOMAIN);
        const domain = this.domain._id;
        const events = [];
        const now = Date.now();
        for (const homework of [true, false]) {
            if (!this.user.hasPerm(homework ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST)) continue;
            const manage = this.user.hasPerm(homework ? PERM.PERM_EDIT_HOMEWORK : PERM.PERM_EDIT_CONTEST);
            const recent = await ContestModel.getMulti(domain, {
                rule: homework ? 'homework' : { $ne: 'homework' },
                ...(manage ? {} : { owner: this.user._id }),
            }).sort({ beginAt: -1 }).limit(10).toArray();
            const recipients = homework && recent.length && domain !== 'system' ? await students(this) : null;
            const participants = await ContestModel.getMultiStatus(domain, {
                docId: { $in: recent.map(t => t.docId) }, attend: 1,
            }).project({ docId: 1, uid: 1, detail: 1, journal: { $slice: 1 } }).toArray();
            for (const t of recent) {
                const assigned = recipients?.(t.assign);
                const stats = participants.filter(s => String(s.docId) === String(t.docId)
                    && (!assigned || assigned.has(s.uid) || s.journal?.length || Object.keys(s.detail || {}).length));
                for (const s of stats) assigned?.add(s.uid);
                const done = stats.filter(s => t.pids.length && t.pids.every(pid =>
                    s.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED)).length;
                const submitted = stats.filter(s => s.journal?.length || Object.keys(s.detail || {}).length).length;
                const phase = eventState(t, now);
                const reviewing = this.user.hasPerm(PERM.PERM_EDIT_DOMAIN);
                const trouble = t.pids.map((pid, index) => ({
                    index: index + 1, pid, count: stats.filter(s => s.detail?.[pid]
                        && s.detail[pid].status !== STATUS.STATUS_ACCEPTED).length,
                })).sort((a, b) => b.count - a.count)[0];
                events.push({
                    title: t.title, kind: homework ? '作业' : '比赛', done, total: assigned?.size ?? stats.length,
                    unit: t.allowTeam ? '队' : '人',
                    phase, submitted, active: phase === '进行中' || phase === '补交中',
                    sort: +t.beginAt, end: localDate(phase === '补交中' ? t.endAt : t.penaltySince || t.endAt),
                    grades: reviewing && this.url('sitoj_grade_export', { query: cleanQuery({ tid: t.docId }) }),
                    record: this.user.hasPerm(PERM.PERM_VIEW_RECORD) && this.url('record_main', { query: cleanQuery({ tid: t.docId }) }),
                    review: trouble?.count && this.user.hasPerm(PERM.PERM_VIEW_RECORD) ? {
                        ...trouble, href: this.url('record_main', { query: cleanQuery({ tid: t.docId, pid: trouble.pid }) }),
                    } : null,
                    href: this.url(homework ? 'homework_detail' : 'contest_detail', { tid: t.docId }),
                });
            }
        }
        this.response.template = 'sitoj_portal.html';
        events.sort((a, b) => Number(b.active) - Number(a.active) || b.sort - a.sort);
        this.response.body = {
            page_name: 'sitoj_teaching', mode: 'teaching', links, events,
            active: events.filter(e => e.active).length,
            unfinished: events.filter(e => e.active && e.kind === '作业').reduce((n, e) => n + e.total - e.done, 0),
        };
    }
}

function announcement(h: Handler) {
    const columns = h.response.body.contents || [];
    return columns.some(c => c.sections?.some(([key]) => key === 'bulletin')) ? h.domain.bulletin : '';
}

async function startingPoints(h: Handler) {
    if (!h.user.hasPerm(PERM.PERM_VIEW_PROBLEM)) return [];
    const items = await ProblemModel.getMulti(h.domain._id, { hidden: { $ne: true } },
        ['pid', 'docId', 'title', 'difficulty']).sort({ difficulty: 1, docId: 1 }).limit(5).toArray();
    return items.map(p => ({
        pid: p.pid || p.docId, title: p.title, href: h.url('problem_detail', { pid: p.pid || p.docId }),
    }));
}

async function welcome(h: Handler) {
    h.response.body = {
        page_name: 'homepage', bulletin: announcement(h), starters: await startingPoints(h),
        login: h.url('user_login', { query: cleanQuery({ redirect: h.url('homepage') }) }),
    };
    h.response.template = 'sitoj_welcome.html';
}

async function portal(h: Handler, mode: 'home' | 'profile' | 'ranking') {
    const now = Date.now();
    const groups = await memberships(h);
    const inTeam = mode === 'home' && h.domain._id !== 'system';
    const [practice, board, todo] = await Promise.all([
        mode !== 'ranking' && activity(h, groups, now),
        mode !== 'profile' && leaderboard(h, groups, now, mode === 'home'),
        mode === 'home' && tasks(h, inTeam ? groups.filter(g => g.id === h.domain._id) : groups, now),
    ]);
    if (!board && mode === 'ranking') return;
    const taught = groups.find(g => teaches(g.user));
    if (taught && !h.UiContext.sit.teaching) {
        h.UiContext.sit.teaching = h.url('sitoj_teaching', { domainId: taught.id });
    }
    const time = moment(now).tz('Asia/Shanghai');
    const hour = time.hour();
    const today = time.format('M 月 D 日') + '　星期' + '日一二三四五六'[time.day()];
    const remaining = todo ? todo.filter(t => t.urgent).reduce((n, t) => n + t.total - t.done, 0) : 0;
    const primary = todo && (todo.find(t => t.urgent) || todo.find(t => t.resume) || todo[0]);
    const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
    const starters = mode === 'home' && todo && !todo.length ? await startingPoints(h) : [];
    h.UiContext.sit.frame = null;
    h.response.body = {
        page_name: 'sitoj_' + mode, mode, practice, board, todo, primary, greeting, today, remaining, starters,
        inTeam, bulletin: mode === 'home' && announcement(h), scope: inTeam && scopeFor(h).label,
        records: inTeam && h.user.hasPerm(PERM.PERM_VIEW_RECORD) && h.url('record_main'),
        profile: h.url('user_detail', { uid: h.user._id }),
        mine: h.url('record_main', { query: cleanQuery({ uidOrName: h.user._id }) }),
        problems: h.user.hasPerm(PERM.PERM_VIEW_PROBLEM) && h.url('problem_main'),
        teams: h.url('home_domain'),
    };
    h.response.template = 'sitoj_portal.html';
}

export async function apply(ctx: Context) {
    installStylesheet(ctx, join(__dirname, 'frontend'));
    installSharing(ctx);
    // 显式紧跟 installSharing 之后注册同事件钩子，确保先执行 sharing.ts 的源码鉴权与 sitSharedText 标记，再生成 sitoj_record 视图
    ctx.on('handler/after/RecordDetail#get', (h: Handler) => {
        if (h.request.json || h.request.query.classic === '1' || h.session.legacy) return;
        h.UiContext.sit ||= { page: 'record_detail.html' };
        recordDetailPage(h);
    });
    installAccountEnhancements(ctx);
    installTeamJoin(ctx);
    installTeamSettings(ctx);
    installMemberInlineTools(ctx);
    installPublishing(ctx);

    ctx.on('handler/after/RecordList#get', async (h: Handler) => {
        if (h.request.json && h.request.query.sitojHistory === '1' && Array.isArray(h.response.body?.rdocs)) {
            h.response.body.readable = await readableRecords(h);
        }
    });
    ctx.on('record/change', refreshBoards);

    // 题目新增/修改/导入/删除后失效当前域的题库标签与排行榜缓存
    const invalidateDomain = (h: Handler) => {
        const domainId = h?.domain?._id;
        invalidateLibraryTagCache(domainId);
        invalidateDomainBoards(domainId);
    };
    ctx.on('handler/after/ProblemCreate#post', invalidateDomain);
    ctx.on('handler/after/ProblemEdit#post', invalidateDomain);
    ctx.on('handler/after/ProblemImport#post', invalidateDomain);
    ctx.on('handler/after/ProblemDetail#post', invalidateDomain);
    ctx.on('handler/after/ProblemMain#post', invalidateDomain);

    ctx.Route('sitoj_teaching', '/teaching', TeachingHandler);
    installAuthorHooks(ctx);
    guardEventForms(ctx);
    ctx.Route('sitoj_preview', '/problem/preview-statement', StatementPreviewHandler);
    ctx.on('problem/list', async (query, h) => {
        const { state, star, keyword, topic, level } = h.request.query;
        if (typeof topic === 'string' && topic.trim()) {
            query.$and ||= [];
            query.$and.push({ tag: topic.trim().slice(0, 100) });
        }
        const diffCondition = parseDifficultyFilter(level);
        if (diffCondition !== null) {
            query.difficulty = diffCondition;
        }
        if (typeof keyword === 'string' && keyword.trim()) {
            // Apply the title filter before pagination, including when Hydro's
            // full-text provider cannot combine text with category tokens.
            const term = keyword.trim().slice(0, 120);
            const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            const id = Number(term.replace(/^P/i, ''));
            query.$and ||= [];
            query.$and.push({ $or: [
                { title: pattern }, { pid: pattern },
                ...(Number.isSafeInteger(id) ? [{ docId: id }] : []),
            ] });
        }
        if (!h.user.hasPriv(PRIV.PRIV_USER_PROFILE) ||
            (!['passed', 'wrong', 'new'].includes(String(state)) && star !== '1')) return;
        const statuses = await ProblemModel.getMultiStatus(h.domain._id, { uid: h.user._id })
            .project({ docId: 1, status: 1, star: 1 }).toArray();
        const ids = statuses.filter(s => (star !== '1' || s.star) && (state === 'passed'
            ? s.status === STATUS.STATUS_ACCEPTED : state === 'wrong' ? s.status && s.status !== STATUS.STATUS_ACCEPTED : true));
        query.$and ||= [];
        if (state !== 'new' || star === '1') query.$and.push({ docId: { $in: ids.map(s => s.docId) } });
        if (state === 'new') {
            query.$and.push({ docId: { $nin: statuses.filter(s => s.status).map(s => s.docId) } });
        }
    });
    ctx.on('handler/after', async (h: Handler) => {
        const page = h.response.template;
        if (!page || h.request.json || h.request.query.classic === '1' || h.session.legacy) return;
        if (page.startsWith('user_') || page === 'home_messages.html') accountPage(h, page);
        if (page === 'wiki_help.html') {
            h.response.body = { page_name: 'wiki_help' };
            h.response.template = 'sitoj_help.html';
        }
        if (!h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) {
            h.UiContext.sit = { ...(h.UiContext.sit || {}), page };
            await pageFrame(h, page, h.response.body?.page_name || page.split('.')[0]);
            if (/^(homework|contest)_(problemlist|scoreboard|clarification)\.html$/.test(page)) eventPage(h, page);
            await secondaryPage(h, page);
            if (page === 'main.html') await welcome(h);
            if (page === 'user_detail.html') publicProfile(h);
            if (page === 'problem_statistics.html') statisticsPage(h);
            if (page === 'problem_main.html') await libraryPage(h);
            if (page === 'problem_detail.html') problemPage(h);
            if (page === 'training_main.html') await collection(h, 'training');
            if (page === 'contest_main.html') await collection(h, 'contest');
            if (page === 'homework_main.html') await collection(h, 'homework');
            if (page === 'ranking.html') {
                const board = await leaderboard(h, [{ id: h.domain._id, name: h.domain.name, user: h.user }], Date.now());
                h.response.body = { page_name: 'sitoj_ranking', mode: 'ranking', board };
                h.response.template = 'sitoj_portal.html';
            }
            return;
        }
        const problem = ['problem_detail.html', 'problem_files.html', 'problem_config.html', 'problem_edit.html'].includes(page)
            && !h.response.body?.tdoc && h.response.body?.pdoc;
        h.UiContext.sit = {
            ...(h.UiContext.sit || {}),
            uid: h.user._id, team: h.domain.name, page, teams: h.url('home_domain'), home: h.url('homepage'),
            teaching: teaches(h.user) ? h.url('sitoj_teaching') : '',
            messages: h.url('home_messages'), mine: h.url('record_main', { query: cleanQuery({ uidOrName: h.user._id }) }),
            dark: h.url('set_theme', { theme: 'dark' }), light: h.url('set_theme', { theme: 'light' }),
            author: problem && h.user.hasPerm(PERM.PERM_CREATE_PROBLEM) ? {
                preview: h.url('problem_detail', { pid: problem.docId }),
                files: h.user.own(problem) || h.user.hasPerm(PERM.PERM_EDIT_PROBLEM)
                    ? h.url('problem_files', { pid: problem.docId }) : '',
                assign: h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK)
                    ? h.url('homework_create', { query: cleanQuery({ sitoj_pids: problem.docId }) }) : '',
            } : undefined,
            editor: page === 'problem_detail.html' ? buildEditorContext(h) : undefined,
            scope: page === 'record_detail.html' && h.response.body?.rdoc &&
                (h.response.body.rdoc.contest && !h.response.body.tdoc
                    ? '仅本人可见' : scopeFor(h, h.response.body.tdoc).label),
        };
        try {
            await pageFrame(h, page, h.response.body?.page_name || page.split('.')[0]);
            if (page === 'main.html') await portal(h, 'home');
            if (page === 'user_detail.html' && h.response.body?.isSelfProfile && h.request.query.view !== 'public') await portal(h, 'profile');
            else if (page === 'user_detail.html') publicProfile(h);
            if (page === 'problem_statistics.html') statisticsPage(h);
            if (page === 'ranking.html') await portal(h, 'ranking');

            const isCrossSystem = h.domain._id === 'system'
                && !h.request.query.here
                && !h.request.query.group
                && h.request.query.manage !== '1';
            if (page === 'training_main.html') {
                if (isCrossSystem) await crossTeamCollection(h, 'training');
                else await collection(h, 'training');
            }
            if (page === 'contest_main.html') {
                if (isCrossSystem) await crossTeamCollection(h, 'contest');
                else await collection(h, 'contest');
            }
            if (page === 'homework_main.html') {
                if (isCrossSystem) await crossTeamCollection(h, 'homework');
                else await collection(h, 'homework');
            }

            if (page === 'training_detail.html') await trainingPage(h);
            if (page === 'training_edit.html') await trainingEditor(h);
            if (page === 'problem_main.html') await libraryPage(h);
            if (page === 'problem_detail.html') problemPage(h);
            if (page === 'domain_user.html') await memberPage(h);
            if (page === 'home_domain.html') await enhanceHomeDomainPage(h);
            if (page === 'record_main.html' && !h.request.query.fullStatus) await recordsPage(h);
            if (page === 'problem_edit.html') await authoringPage(h);
            if (page === 'problem_import.html' && !h.response.body?.type) {
                h.response.template = 'sitoj_import.html';
                h.response.body = { page_name: 'sitoj_import' };
            }
            if (page === 'problem_submit.html') {
                const { pdoc, tdoc, langRange } = h.response.body;
                const type = pdoc.config?.type;
                const fileOnly = type === 'submit_answer';
                const objective = type === 'objective';
                const langs = Object.entries(langRange).filter(([id]) => SettingModel.langs[id]
                    && !SettingModel.langs[id].disabled).map(([id, label]) => ({ id, label }));
                if (fileOnly || objective || langs.length) {
                    const title = fileOnly || objective ? '提交答案' : '提交代码';
                    h.UiContext.sit.frame.title = title;
                    h.response.body = {
                        page_name: fileOnly || objective ? 'sitoj_answer' : 'sitoj_submit', title, langs, fileOnly, objective,
                        source: tdoc?.title || (h.domain._id === 'system' ? '公开练习' : h.domain.name),
                        scope: scopeFor(h, tdoc).label,
                    };
                    h.response.template = 'sitoj_submit.html';
                }
            }
            if (page === 'homework_edit.html' || page === 'contest_edit.html') {
                await publishingPage(h, page === 'homework_edit.html');
            }
            if (/^(homework|contest)_(detail|problemlist|scoreboard|manage|user|clarification|balloon|files|print)\.html$/.test(page)) {
                eventPage(h, page);
            }
            await secondaryPage(h, page);
        } catch (error) {
            // Keep Hydro's original page usable if the analytics database is unavailable.
            console.error('[sitoj-theme]', page, error);
        }
    });
}
