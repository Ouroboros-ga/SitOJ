import { discussionAccess } from './secondary-core';
import { ContestModel, Handler, PERM, PRIV, SettingModel, STATUS } from 'hydrooj';
import { canReviewCode, scopeFor } from './sharing';
import {
    extractSamples, formatFileSize, formatMemoryKb, formatTimeMs,
    resolveProblemStatement, rewriteProblemFileLinks, type SampleCase,
} from './workspace-core';
import { describeDifficulty } from './library-core';
import { cleanQuery } from './url-safe';

export interface EditorContext {
    pid: number;
    langs: { id: string; label: string }[];
    lang?: string;
    post: string;
    pretest: boolean;
    mine: string;
    peers: string;
    scope: string;
    source: string;
    origin: string;
    originLabel: string;
    draftScope: string;
    solution: string;
    discussion: string;
    history: string;
    samples: SampleCase[];
    wsBase: string;
}

export interface ProblemActionItem {
    label: string;
    href: string;
    emphasis?: boolean;
}

export interface SitojProblemView {
    pid: string | number;
    docId: number;
    title: string;
    hidden: boolean;
    statement: string;
    statementLang: string;
    statementLangs: { id: string; href: string; active: boolean }[];
    timeLimit: string;
    memoryLimit: string;
    difficulty: string;
    difficultyTier: string;
    tags: { text: string; href: string }[];
    accepted: number;
    submissions: number;
    state: '已通过' | '未通过' | '未尝试';
    starred: boolean;
    canStar: boolean;
    starAction: string;
    samples: SampleCase[];
    additionalFiles: { name: string; size: string; href: string }[];
    origin: string;
    originLabel: string;
    source: string;
    classicHref: string;
    primaryActions: ProblemActionItem[];
    menuActions: ProblemActionItem[];
    hasEditor: boolean;
    loginHref: string;
    submitHref: string;
    contestLockedHint: string;
    canSeeMine: boolean;
    canSeePeers: boolean;
    canSeeDiscuss: boolean;
    editor?: EditorContext;
}

export function buildEditorContext(h: Handler, samples: SampleCase[] = []): EditorContext | undefined {
    const { pdoc, tdoc, mode, psdoc } = h.response.body;
    const config = pdoc?.config;
    if (!h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM) || !['normal', 'contest', 'correction'].includes(mode)
        || !Array.isArray(config?.langs) || ['objective', 'submit_answer'].includes(config.type)) return undefined;
    const langs = (config.langs as string[])
        .filter((id) => SettingModel.langs[id] && !SettingModel.langs[id].disabled && !SettingModel.langs[id].isBinary)
        .map((id) => ({ id, label: SettingModel.langs[id].display || id }));
    if (!langs.length) return undefined;
    const pid = pdoc.docId;
    const query = mode === 'contest' ? { tid: tdoc.docId } : {};
    const scope = scopeFor(h, mode === 'contest' ? tdoc : undefined);
    const plan = String(h.request.query.plan || '');
    const chapter = Number(h.request.query.chapter);
    const hw = tdoc?.rule === 'homework';
    const link = tdoc
        ? h.url(hw ? 'homework_detail' : 'contest_problemlist', { tid: tdoc.docId })
        : /^[a-f\d]{24}$/i.test(plan)
            ? h.url('training_detail', {
                tid: plan,
                ...(Number.isSafeInteger(chapter) && chapter > 0 ? { anchor: 'node-' + chapter } : {}),
            })
            : '';
    const canSee = !tdoc || mode === 'correction' || (ContestModel.canShowSelfRecord.call(h, tdoc)
        && ContestModel.canShowScoreboard.call(h, tdoc));
    const canShare = h.user.hasPerm(PERM.PERM_VIEW_RECORD) && canSee
        && (scope.open || canReviewCode(h, mode === 'contest' ? tdoc : undefined));
    const access = discussionAccess(!!tdoc, psdoc?.status === STATUS.STATUS_ACCEPTED,
        h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION), h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION_ACCEPT),
        h.user.hasPerm(PERM.PERM_VIEW_DISCUSSION));

    return {
        pid,
        langs,
        lang: h.user.codeLang,
        scope: scope.label,
        pretest: ['default', 'remote_judge'].includes(config.type),
        origin: link || h.url('problem_main'),
        originLabel: tdoc ? (hw ? '作业' : '比赛') : link ? '题单' : '题库',
        source: mode === 'correction' ? '赛后补题' : tdoc?.title || (h.domain._id === 'system' ? '公开练习' : h.domain.name),
        draftScope: String(tdoc?.docId || (link && plan) || ''),
        solution: access.solution ? h.url('problem_solution', { pid }) : '',
        discussion: access.discussion
            ? h.url('discussion_node', { type: 'problem', name: pid }) : '',
        history: tdoc && mode === 'correction' && ContestModel.canShowScoreboard.call(h, tdoc)
            && ContestModel.canShowSelfRecord.call(h, tdoc)
            ? h.url('record_main', {
                query: cleanQuery({
                    pid,
                    tid: tdoc.docId,
                    ...(scopeFor(h, tdoc).open || canReviewCode(h, tdoc) ? {} : { uidOrName: h.user._id }),
                }),
            }) : '',
        post: h.url('problem_submit', { pid, query: cleanQuery(query) }),
        mine: canSee ? h.url('record_main', { query: cleanQuery({ ...query, pid, uidOrName: h.user._id }) }) : '',
        peers: canShare ? h.url('record_main', { query: cleanQuery({ ...query, pid }) }) : '',
        samples,
        wsBase: '/d/' + encodeURIComponent(h.domain._id) + '/record-detail-conn',
    };
}

/**
 * 服务端直出双栏做题工作区，消除客户端运行时重写 Hydro 9+3 布局造成的闪烁与跳动。
 * 对非 Markdown 题面（PDF/HTML）、客观题、提交答案题及 ?classic=1 保持 Hydro 原生模板。
 */
export function problemPage(h: Handler): boolean {
    const d = h.response.body;
    const { pdoc, tdoc, psdoc, mode } = d || {};
    if (!pdoc) return false;
    const config = pdoc.config || {};
    if (['objective', 'submit_answer'].includes(config.type)) return false;

    const preferredLang = typeof h.request.query.lang === 'string'
        ? h.request.query.lang
        : (h.user as { viewLang?: string }).viewLang;
    // Hydro 5.1.5 stores new statements separately and clears pdoc.content.
    // Preserve native file tabs and non-Markdown renderers.
    let content: unknown = pdoc.content;
    if (Array.isArray(d.statements) && d.statements.length) {
        const byLanguage = new Map<string, string>();
        for (const entry of d.statements) {
            if (!entry.lang || byLanguage.has(entry.lang) || entry.file
                || !/\.md$/i.test(entry.name) || typeof entry.content !== 'string') return false;
            byLanguage.set(entry.lang, entry.content);
        }
        content = Object.fromEntries(byLanguage);
    }
    const resolved = resolveProblemStatement(content, d.activeLang || preferredLang);
    if (resolved.fallbackToClassic) return false;

    const samples = extractSamples(resolved.markdown);
    const signed = h.user.hasPriv(PRIV.PRIV_USER_PROFILE);
    const editorData = signed ? buildEditorContext(h, samples) : undefined;
    if (h.UiContext?.sit) {
        h.UiContext.sit.editor = editorData;
        // 题目管理操作已统一收口到题面顶部操作栏，避免重复注入顶部 author 条
        h.UiContext.sit.author = undefined;
    }

    const pid = pdoc.docId;
    const displayPid = pdoc.pid || 'P' + pid;
    const buildAdditionalFileUrl = (filename: string) => h.url('problem_file_download', {
        pid,
        filename,
        query: cleanQuery({ type: 'additional_file', ...(tdoc ? { tid: tdoc.docId } : {}) }),
    });
    const renderedStatement = rewriteProblemFileLinks(resolved.markdown, buildAdditionalFileUrl);
    const additionalFiles = Array.isArray(pdoc.additional_file)
        ? pdoc.additional_file
            .filter((f: { name?: unknown }) => typeof f?.name === 'string' && f.name.trim())
            .map((f: { name: string; size?: number }) => ({
                name: f.name,
                size: formatFileSize(f.size),
                href: buildAdditionalFileUrl(f.name),
            }))
        : [];
    const hw = tdoc?.rule === 'homework';
    const plan = String(h.request.query.plan || '');
    const chapter = Number(h.request.query.chapter);
    const originLink = tdoc
        ? h.url(hw ? 'homework_detail' : 'contest_problemlist', { tid: tdoc.docId })
        : /^[a-f\d]{24}$/i.test(plan)
            ? h.url('training_detail', {
                tid: plan,
                ...(Number.isSafeInteger(chapter) && chapter > 0 ? { anchor: 'node-' + chapter } : {}),
            })
            : h.url('problem_main');
    const originLabel = tdoc ? (hw ? '作业' : '比赛') : /^[a-f\d]{24}$/i.test(plan) ? '题单' : '题库';
    const source = mode === 'correction' ? '赛后补题' : tdoc?.title || (h.domain._id === 'system' ? '公开练习' : h.domain.name);

    const canEdit = h.user.own(pdoc, PERM.PERM_EDIT_PROBLEM_SELF) || h.user.hasPerm(PERM.PERM_EDIT_PROBLEM);
    const canViewRecord = h.user.hasPerm(PERM.PERM_VIEW_RECORD);
    const canViewStat = !tdoc && h.user.hasPerm(PERM.PERM_VIEW_PROBLEM);

    const primaryActions: ProblemActionItem[] = [];
    const menuActions: ProblemActionItem[] = [];

    if (!editorData) {
        const access = discussionAccess(!!tdoc, psdoc?.status === STATUS.STATUS_ACCEPTED,
            h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION), h.user.hasPerm(PERM.PERM_VIEW_PROBLEM_SOLUTION_ACCEPT),
            h.user.hasPerm(PERM.PERM_VIEW_DISCUSSION));
        if (access.solution) primaryActions.push({ label: '题解', href: h.url('problem_solution', { pid }) });
        if (access.discussion) primaryActions.push({ label: '讨论', href: h.url('discussion_node', { type: 'problem', name: pid }) });
    }
    if (canViewStat) {
        primaryActions.push({ label: '题目统计', href: h.url('problem_statistics', { pid }) });
    }
    if (canViewRecord && (!tdoc || ContestModel.canShowSelfRecord.call(h, tdoc))) {
        primaryActions.push({
            label: '提交记录',
            href: h.url('record_main', {
                query: cleanQuery({
                    pid,
                    ...(tdoc ? { tid: tdoc.docId } : {}),
                }),
            }),
        });
    }
    if (canEdit) {
        menuActions.push({ label: '编辑题目', href: h.url('problem_edit', { pid }) });
        menuActions.push({ label: '测试数据 / 文件', href: h.url('problem_files', { pid }) });
        menuActions.push({ label: '评测配置', href: h.url('problem_config', { pid }) });
    }
    if (!tdoc && h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK)) {
        menuActions.push({
            label: '加入作业',
            href: h.url('homework_create', { query: cleanQuery({ sitoj_pids: pid }) }),
        });
    }
    if (signed && h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM)) {
        menuActions.push({
            label: '独立提交页',
            href: h.url('problem_submit', { pid, query: cleanQuery(mode === 'contest' && tdoc ? { tid: tdoc.docId } : {}) }),
        });
    }

    const classicQuery = cleanQuery({ ...h.request.query, classic: 1 });
    const classicHref = h.url('problem_detail', { pid, query: classicQuery });
    menuActions.push({ label: '原版界面', href: classicHref });

    const diffInfo = describeDifficulty(pdoc.difficulty);
    const passed = psdoc?.status === STATUS.STATUS_ACCEPTED;
    const state: '已通过' | '未通过' | '未尝试' = passed ? '已通过' : psdoc?.status ? '未通过' : '未尝试';

    const showTags = !tdoc && (h.user.hasPerm(PERM.PERM_VIEW_PROBLEM) && (pdoc.tag?.length || 0) > 0);
    const tags = showTags
        ? (pdoc.tag as string[]).map((text) => ({
            text,
            href: h.url('problem_main', { query: cleanQuery({ topic: text }) }),
        }))
        : [];

    const statementLangs = resolved.langs.length > 1
        ? resolved.langs.map((id) => ({
            id,
            active: id === resolved.lang,
            href: h.url('problem_detail', { pid, query: cleanQuery({ ...h.request.query, lang: id }) }),
        }))
        : [];

    let contestLockedHint = '';
    if (!signed) {
        contestLockedHint = '登录后可在线编写、试运行并提交代码。';
    } else if (!editorData) {
        if (tdoc && mode !== 'contest' && mode !== 'correction') {
            contestLockedHint = hw ? '请先在作业页领取或确认作业开放时间后再提交。' : '当前比赛未处于可提交状态。';
        } else {
            contestLockedHint = '当前题目或账号暂未开放代码提交。';
        }
    }

    const view: SitojProblemView = {
        pid: displayPid,
        docId: pid,
        title: pdoc.title,
        hidden: !!pdoc.hidden,
        statement: renderedStatement,
        statementLang: resolved.lang,
        statementLangs,
        timeLimit: formatTimeMs(typeof config.timeMax === 'number' ? config.timeMax : config.timeMin),
        memoryLimit: formatMemoryKb(typeof config.memoryMax === 'number' ? config.memoryMax * 1024 : undefined),
        difficulty: diffInfo.label,
        difficultyTier: diffInfo.tierId,
        tags,
        accepted: pdoc.nAccept || 0,
        submissions: pdoc.nSubmit || 0,
        state,
        starred: !!psdoc?.star,
        canStar: signed && !tdoc,
        starAction: h.url('problem_detail', { pid }),
        samples,
        additionalFiles,
        origin: originLink,
        originLabel,
        source,
        classicHref,
        primaryActions,
        menuActions,
        hasEditor: !!editorData,
        loginHref: h.url('user_login', { query: cleanQuery({ redirect: h.url('problem_detail', { pid, query: cleanQuery(h.request.query) }) }) }),
        submitHref: h.url('problem_submit', { pid, query: cleanQuery(mode === 'contest' && tdoc ? { tid: tdoc.docId } : {}) }),
        contestLockedHint,
        canSeeMine: !!editorData?.mine,
        canSeePeers: !!editorData?.peers,
        canSeeDiscuss: !!(editorData?.solution || editorData?.discussion || editorData?.history),
        editor: editorData,
    };

    d.sitojProblem = view;
    d.page_name = 'problem_detail';
    h.response.template = 'sitoj_problem.html';
    return true;
}
