import { Handler, PERM, PRIV } from 'hydrooj';
import { memberships } from './dashboard';
import { mapPathForDomainSwitch } from './teams-core';

// A personal training list is part of Hydro's default student permissions.
export function teaches(user: Pick<Handler['user'], 'hasPerm'>) {
    return [PERM.PERM_EDIT_DOMAIN, PERM.PERM_EDIT_PROBLEM, PERM.PERM_EDIT_TRAINING,
        PERM.PERM_EDIT_HOMEWORK, PERM.PERM_EDIT_CONTEST, PERM.PERM_CREATE_HOMEWORK,
        PERM.PERM_CREATE_CONTEST, PERM.PERM_CREATE_PROBLEM].some(p => user.hasPerm(p));
}

const titles: Record<string, string> = {
    problem_main: '题库', problem_edit: '编辑题目', problem_create: '新建题目', problem_import: '导入题目',
    problem_submit: '提交代码', problem_solution: '题解与讨论', problem_statistics: '题目统计',
    problem_hack: '提交挑战', problem_files: '题目文件', problem_config: '评测配置',
    homework_create: '布置作业', homework_edit: '编辑作业', training_create: '新建题单',
    training_edit: '编辑题单', training_files: '题单文件', contest_create: '创建比赛',
    contest_edit: '编辑比赛', contest_team: '参赛队伍', record_main: '提交记录', record_detail: '提交详情', sitoj_record: '提交详情',
    discussion_detail: '讨论详情', discussion_node: '讨论', discussion_main: '讨论',
    discussion_edit: '编辑讨论', discussion_create: '发起讨论', discussion_main_or_node: '讨论',
    domain_create: '创建团队', home_domain_create: '创建团队', user_detail: '个人资料',
    wiki_help: '使用帮助', about: '关于 SitOJ', status: '服务状态',
};

const teachingPages: Record<string, string> = {
    sitoj_portal: 'desk', sitoj_sharing: 'settings', sitoj_roster_sync: 'members', sitoj_grade_export: 'grades',
    sitoj_training_bridge: 'training', domain_user: 'members', domain_group: 'members',
    domain_dashboard: 'settings', domain_edit: 'settings', domain_role: 'settings',
    domain_join_applications: 'settings', domain_permission: 'settings',
    problem_edit: 'problem', problem_import: 'problem', problem_config: 'problem', problem_files: 'problem',
    homework_edit: 'homework', homework_files: 'homework', training_edit: 'training', training_files: 'training',
    contest_edit: 'contest', contest_manage: 'contest', contest_user: 'contest', contest_balloon: 'contest',
    contest_clarification: 'contest',
};

export async function pageFrame(h: Handler, template: string, page: string) {
    const site = h.UiContext.sit;
    const key = template.replace(/\.html$/, '');
    const t = h.response.body?.tdoc;
    const p = h.response.body?.pdoc;
    const active = teachingPages[key] || (h.request.query.manage === '1' &&
        /^(problem|training|contest|homework)_main$/.test(key) ? key.split('_')[0] : '');

    // 为顶栏切队菜单预计算「保留当前模块路径」的跳转链接
    if (h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) {
        const currentPath = h.request.path || '/';
        const manageMode = Boolean(active);
        const domains = Array.isArray((h.user as { domains?: Array<{ _id: string; name: string }> }).domains)
            ? (h.user as { domains: Array<{ _id: string; name: string }> }).domains
            : [];
        const switchTargets: Record<string, string> = {
            system: mapPathForDomainSwitch(currentPath, {
                targetDomainId: 'system',
                canTeachTarget: h.domain._id === 'system' ? teaches(h.user) : false,
                canManageTarget: h.domain._id === 'system' ? h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) : false,
                manageMode,
            }),
        };
        for (const d of domains) {
            if (!d?._id || d._id === 'system') continue;
            switchTargets[d._id] = mapPathForDomainSwitch(currentPath, {
                targetDomainId: d._id,
                // 切往其他团队时不假定具有教学或管理权限，防止从教师工作台切到学生身份团队触发 403
                canTeachTarget: d._id === h.domain._id ? teaches(h.user) : false,
                canManageTarget: d._id === h.domain._id ? h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) : false,
                manageMode,
            });
        }
        site.teamSwitch = switchTargets;
    }

    if (active && site.teaching) {
        const items: [string, string, string, string, bigint?][] = [
            ['desk', '教学工作台', 'sitoj_teaching', 'grid'],
            ['problem', '题目管理', 'problem_main', 'book', PERM.PERM_VIEW_PROBLEM],
            ['homework', '作业管理', 'homework_main', '作业', PERM.PERM_VIEW_HOMEWORK],
            ['training', '题单管理', 'training_main', '题单', PERM.PERM_VIEW_TRAINING],
            ['contest', '比赛管理', 'contest_main', '比赛', PERM.PERM_VIEW_CONTEST],
            ['members', '成员管理', 'domain_user', 'users', PERM.PERM_EDIT_DOMAIN],
            ['grades', '成绩分析', 'sitoj_grade_export', 'chart', PERM.PERM_EDIT_DOMAIN],
            ['settings', '团队设置', 'sitoj_sharing', 'settings', PERM.PERM_EDIT_DOMAIN],
        ];
        site.faculty = items.filter(([, , , , permission]) => !permission || h.user.hasPerm(permission))
            .map(([area, label, route, icon]) => ({
                label, icon, current: active === area,
                href: h.url(route, route.endsWith('_main') ? { query: { manage: 1, here: 1 } } : {}),
            })).filter(a => a.href !== '#');
        if (key === 'sitoj_sharing' || key === 'sitoj_portal') {
            const teams = (await memberships(h)).filter(g => key === 'sitoj_sharing'
                ? g.user.hasPerm(PERM.PERM_EDIT_DOMAIN) : teaches(g.user));
            h.response.body.courses = teams.map(g => ({
                name: g.name, current: g.id === h.domain._id,
                href: h.url(key === 'sitoj_sharing' ? key : 'sitoj_teaching', { domainId: g.id }),
            }));
        }
    }
    const title = titles[page] || titles[key];
    if (!title) return;
    const actions: { label: string; href: string }[] = [];
    let parent: { label: string; href: string } | undefined;
    if (key === 'problem_import') {
        parent = { label: '题目管理', href: h.url('problem_main', { query: { manage: 1, here: 1 } }) };
    } else if (p?.docId && key.startsWith('problem_')) {
        parent = { label: p.title, href: h.url('problem_detail', { pid: p.docId, query: t ? { tid: t.docId } : {} }) };
    } else if (t?.docId && /^(training|contest|homework)/.test(key)) {
        parent = { label: t.title, href: h.url(key.split('_')[0] + '_detail', { tid: t.docId }) };
    } else if (key.startsWith('problem_') && key !== 'problem_main') {
        parent = { label: '题库', href: h.url('problem_main') };
    } else if (key === 'record_detail' || key === 'sitoj_record') {
        const r = h.response.body?.rdoc;
        parent = { label: '提交记录', href: h.url('record_main', { query: t ? { tid: t.docId } : {} }) };
        site.sourceName = t ? (t.rule === 'homework' ? '作业' : '比赛') + ' · ' + t.title
            : String(r?.contest) === '0'.repeat(24) ? '试运行'
                : r?.contest ? '任务提交' : h.domain._id === 'system' ? '公开练习' : '团队练习';
    } else if (key === 'record_main' && h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) {
        actions.push({ label: '我的提交', href: h.url('record_main', { query: {
            uidOrName: h.user._id, ...(t ? { tid: t.docId } : {}), ...(h.response.body.filterPid ? { pid: h.response.body.filterPid } : {}),
        } }) });
    } else if (key === 'problem_main') {
        if (h.user.hasPerm(PERM.PERM_CREATE_PROBLEM)) actions.push({ label: '新建题目', href: h.url('problem_create') });
        if (active === 'problem' && h.user.hasPerm(PERM.PERM_CREATE_PROBLEM)) {
            actions.push({ label: '导入题目', href: h.url('problem_import_hydro') });
        }
        if (h.user.hasPerm(PERM.PERM_VIEW_RECORD)) actions.push({ label: '查看提交', href: h.url('record_main') });
    }
    site.frame = { title: active === 'problem' && key === 'problem_main' ? '题目管理' : title,
        parent, actions, team: !['status', 'about', 'wiki_help', 'user_detail', 'domain_create'].includes(key) };
}
