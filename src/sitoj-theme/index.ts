import { join } from 'node:path';
import {
    ContestModel, DomainModel, Handler, PERM, PRIV, ProblemModel, SettingModel, STATUS, UserModel, moment, type Context,
} from 'hydrooj';
import { activity, leaderboard, memberships, refreshBoards, tasks } from './lib/dashboard';
import { installStylesheet } from './lib/stylesheet';
import { canReviewCode, installSharing, scopeFor } from './lib/sharing';
import { pageFrame, teaches } from './lib/frame';
import { publishingPage } from './lib/publishing';
import { authoringPage, StatementPreviewHandler } from './lib/author';
import { readableRecords, recordsPage } from './lib/records';
import { memberPage } from './lib/members';
import { accountPage } from './lib/account';
import { publicProfile, statisticsPage } from './lib/details';
import { libraryPage } from './lib/library';
import { collection } from './lib/collections';
import { courseWork, eventPage, eventState, localDate, trainingPage, trainingEditor } from './lib/learning';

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
        [PERM.PERM_EDIT_DOMAIN, '团队代码共享', 'sitoj_sharing'],
        [PERM.PERM_EDIT_DOMAIN, '团队设置', 'domain_dashboard'],
    ];
    return links.filter(([perm]) => h.user.hasPerm(perm))
        .map(([, label, route]) => ({
            label, href: h.url(route, route === 'sitoj_training_bridge' ? { query: { targetType: 'homework' } } : {}),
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
                    grades: reviewing && this.url('sitoj_grade_export', { query: { tid: t.docId } }),
                    record: this.user.hasPerm(PERM.PERM_VIEW_RECORD) && this.url('record_main', { query: { tid: t.docId } }),
                    review: trouble?.count && this.user.hasPerm(PERM.PERM_VIEW_RECORD) ? {
                        ...trouble, href: this.url('record_main', { query: { tid: t.docId, pid: trouble.pid } }),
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

function editor(h: Handler) {
    const { pdoc, tdoc, mode, psdoc } = h.response.body;
    const config = pdoc?.config;
    if (!h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM) || !['normal', 'contest', 'correction'].includes(mode)
        || !Array.isArray(config?.langs) || ['objective', 'submit_answer'].includes(config.type)) return;
    const langs = (config.langs as string[]).filter(id => SettingModel.langs[id] && !SettingModel.langs[id].disabled
        && !SettingModel.langs[id].isBinary).map(id => ({ id, label: SettingModel.langs[id].display || id }));
    if (!langs.length) return;
    const pid = pdoc.docId;
    const query = mode === 'contest' ? { tid: tdoc.docId } : {};
    const scope = scopeFor(h, mode === 'contest' ? tdoc : undefined);
    const plan = String(h.request.query.plan || '');
    const chapter = Number(h.request.query.chapter);
    const hw = tdoc?.rule === 'homework';
    const link = tdoc ? h.url(hw ? 'homework_detail' : 'contest_problemlist', { tid: tdoc.docId })
        : /^[a-f\d]{24}$/i.test(plan) ? h.url('training_detail', { tid: plan,
            ...(Number.isSafeInteger(chapter) && chapter > 0 ? { anchor: 'node-' + chapter } : {}) }) : '';
    const canSee = !tdoc || mode === 'correction' || (ContestModel.canShowSelfRecord.call(h, tdoc)
        && ContestModel.canShowScoreboard.call(h, tdoc));
    const canShare = h.user.hasPerm(PERM.PERM_VIEW_RECORD) && canSee
        && (scope.open || canReviewCode(h, mode === 'contest' ? tdoc : undefined));
    const canRead = !tdoc && (h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION)
        || (h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION_ACCEPT) && psdoc?.status === STATUS.STATUS_ACCEPTED));
    return {
        pid, langs, lang: h.user.codeLang, scope: scope.label, pretest: ['default', 'remote_judge'].includes(config.type),
        origin: link || h.url('problem_main'), originLabel: tdoc ? hw ? '作业' : '比赛' : link ? '题单' : '题库',
        source: mode === 'correction' ? '赛后补题' : tdoc?.title || (h.domain._id === 'system' ? '公开练习' : h.domain.name),
        draftScope: String(tdoc?.docId || (link && plan) || ''),
        solution: canRead ? h.url('problem_solution', { pid }) : '',
        discussion: !tdoc && h.user.hasPerm(PERM.PERM_VIEW_DISCUSSION)
            ? h.url('discussion_node', { type: 'problem', name: pid }) : '',
        history: tdoc && mode === 'correction' && ContestModel.canShowScoreboard.call(h, tdoc)
            && ContestModel.canShowSelfRecord.call(h, tdoc)
            ? h.url('record_main', { query: { pid, tid: tdoc.docId,
                ...(scopeFor(h, tdoc).open || canReviewCode(h, tdoc) ? {} : { uidOrName: h.user._id }) } }) : '',
        post: h.url('problem_submit', { pid, query }),
        mine: canSee ? h.url('record_main', { query: { ...query, pid, uidOrName: h.user._id } }) : '',
        peers: canShare ? h.url('record_main', { query: { ...query, pid } }) : '',
    };
}

function announcement(h: Handler) {
    const columns = h.response.body.contents || [];
    return columns.some(c => c.sections?.some(([key]) => key === 'bulletin')) ? h.domain.bulletin : '';
}

async function startingPoints(h: Handler) {
    if (!h.user.hasPerm(PERM.PERM_VIEW_PROBLEM)) return [];
    const tasks = await ProblemModel.getMulti(h.domain._id, { hidden: { $ne: true } },
        ['pid', 'docId', 'title', 'difficulty']).sort({ difficulty: 1, docId: 1 }).limit(5).toArray();
    return tasks.map(p => ({
        pid: p.pid || p.docId, title: p.title, href: h.url('problem_detail', { pid: p.pid || p.docId }),
    }));
}

async function welcome(h: Handler) {
    h.response.body = {
        page_name: 'homepage', bulletin: announcement(h), starters: await startingPoints(h),
        login: h.url('user_login', { query: { redirect: h.url('homepage') } }),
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
        mine: h.url('record_main', { query: { uidOrName: h.user._id } }),
        problems: h.user.hasPerm(PERM.PERM_VIEW_PROBLEM) && h.url('problem_main'),
        teams: h.url('home_domain'),
    };
    h.response.template = 'sitoj_portal.html';
}

export async function apply(ctx: Context) {
    installStylesheet(ctx, join(__dirname, 'frontend'));
    installSharing(ctx);
    ctx.on('handler/after/RecordList#get', async (h: Handler) => {
        if (h.request.json && h.request.query.sitojHistory === '1' && Array.isArray(h.response.body?.rdocs)) {
            h.response.body.readable = await readableRecords(h);
        }
    });
    ctx.on('record/change', refreshBoards);
    ctx.Route('sitoj_teaching', '/teaching', TeachingHandler);
    ctx.Route('sitoj_preview', '/problem/preview-statement', StatementPreviewHandler);
    ctx.injectUI('DomainManage', 'sitoj_sharing', { family: 'SitOJ Tools', icon: 'setting' }, PERM.PERM_EDIT_DOMAIN);
    ctx.on('problem/list', async (query, h) => {
        const { state, star, keyword, topic, level } = h.request.query;
        if (typeof topic === 'string' && topic.trim()) {
            query.$and ||= [];
            query.$and.push({ tag: topic.trim().slice(0, 100) });
        }
        if (typeof level === 'string' && /^(?:[0-9]|10)$/.test(level)) {
            query.difficulty = +level || { $in: [0, undefined] };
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
            h.UiContext.sit = { page };
            await pageFrame(h, page, h.response.body?.page_name || page.split('.')[0]);
            if (page === 'main.html') await welcome(h);
            if (page === 'user_detail.html') publicProfile(h);
            if (page === 'problem_statistics.html') statisticsPage(h);
            if (page === 'problem_main.html') libraryPage(h);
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
            uid: h.user._id, team: h.domain.name, page, teams: h.url('home_domain'), home: h.url('homepage'),
            teaching: teaches(h.user) ? h.url('sitoj_teaching') : '',
            messages: h.url('home_messages'), mine: h.url('record_main', { query: { uidOrName: h.user._id } }),
            dark: h.url('set_theme', { theme: 'dark' }), light: h.url('set_theme', { theme: 'light' }),
            author: problem && h.user.hasPerm(PERM.PERM_CREATE_PROBLEM) ? {
                preview: h.url('problem_detail', { pid: problem.docId }),
                files: h.user.own(problem) || h.user.hasPerm(PERM.PERM_EDIT_PROBLEM)
                    ? h.url('problem_files', { pid: problem.docId }) : '',
                assign: h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK)
                    ? h.url('homework_create', { query: { sitoj_pids: problem.docId } }) : '',
            } : undefined,
            editor: page === 'problem_detail.html' ? editor(h) : undefined,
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
            if (page === 'training_main.html') await collection(h, 'training');
            if (page === 'contest_main.html') await collection(h, 'contest');
            if (page === 'homework_main.html') {
                if (h.domain._id === 'system' && !h.request.query.here && !h.request.query.group) await courseWork(h);
                else await collection(h, 'homework');
            }
            if (page === 'training_detail.html') await trainingPage(h);
            if (page === 'training_edit.html') await trainingEditor(h);
            if (page === 'problem_main.html') libraryPage(h);
            if (page === 'domain_user.html') await memberPage(h);
            if (page === 'record_main.html' && !h.request.query.fullStatus) await recordsPage(h);
            if (page === 'problem_edit.html') authoringPage(h);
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
        } catch (error) {
            // Keep Hydro's original page usable if the analytics database is unavailable.
            console.error('[sitoj-theme]', page, error);
        }
    });
}
