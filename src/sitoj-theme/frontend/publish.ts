import { codeScope, type Sharing } from '../lib/practice';
import { describeAntiLeakPolicy } from '../lib/publishing-core';
import { penaltySchedule, scheduleError, shiftTime } from '../lib/schedule';
import { element, explain, request } from './dom';
import type { Site } from './portal';

export interface Problem {
    docId: number;
    pid?: string;
    title: string;
    difficulty?: number;
    difficultyLabel?: string;
    tag?: string[];
    hidden?: boolean;
    unavailable?: boolean;
    sourceDomainId?: string;
    sourceDomainName?: string;
    reference?: { domainId: string; pid: number };
}

export interface PickerSource {
    id: string;
    name: string;
    isCurrent: boolean;
    isPublic: boolean;
    canReadProblems: boolean;
    canReadTrainings: boolean;
}

export interface Publisher {
    homework: boolean;
    editing: boolean;
    create: string;
    problems: string;
    catalogUrl?: string;
    resolveUrl?: string;
    currentDomainId?: string;
    currentDomainName?: string;
    canCreateProblem?: boolean;
    canHide?: boolean;
    sources?: PickerSource[];
    topics?: string[];
    difficultyTiers?: Array<{ id: string; label: string }>;
    policy: Sharing;
    selected: Problem[];
}

interface TrainingChapterGroup {
    index: number;
    chapterTitle: string;
    entries: Problem[];
}

interface ResolvePreviewSummary {
    totalCount: number;
    sameDomainCount: number;
    reuseExistingCopyCount: number;
    newImportCount: number;
    externalSources: Array<{ domainId: string; domainName: string; newCount: number; reuseCount: number }>;
}

function problemKey(p: Problem, currentDomainId: string): string {
    const src = (p.sourceDomainId || currentDomainId || '').toLowerCase();
    return `${src}::${p.docId}`;
}

function isExternalProblem(p: Problem, currentDomainId: string): boolean {
    if (!currentDomainId || !p.sourceDomainId) return false;
    return p.sourceDomainId.toLowerCase() !== currentDomainId.toLowerCase();
}

function row(problem: Problem, currentDomainId: string, index?: number) {
    const item = element('div', '', 'sj-item sj-line');
    const info = element('div', '', 'sj-grow');
    const id = problem.pid || 'P' + problem.docId;
    const external = isExternalProblem(problem, currentDomainId);
    const meta = [
        external ? `外部题库：${problem.sourceDomainName || problem.sourceDomainId}` : '',
        problem.difficultyLabel || (problem.difficulty ? `难度 ${problem.difficulty}` : ''),
        problem.hidden ? '已隐藏' : '',
        ...(problem.tag || []).slice(0, 4),
    ].filter(Boolean);
    info.append(element('b', (index === undefined ? id : index + 1) + '　' + problem.title));
    if (meta.length) info.append(element('small', meta.join(' · ')));
    if (problem.unavailable) info.classList.add('sj-warm');
    item.append(info);
    return item;
}

export function picker(
    root: HTMLElement,
    data: Pick<Publisher, 'problems' | 'selected' | 'catalogUrl' | 'currentDomainId' | 'sources'>,
    refresh: () => void,
) {
    const input = root.querySelector<HTMLInputElement>('[data-search]')!;
    const catalog = root.querySelector<HTMLElement>('[data-options]')!;
    const selected = root.querySelector<HTMLElement>('[data-selected]')!;
    const pager = root.querySelector<HTMLElement>('.sj-pager')!;
    const previous = pager.querySelector<HTMLButtonElement>('[data-prev]')!;
    const next = pager.querySelector<HTMLButtonElement>('[data-next]')!;

    const modeTabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-picker-mode]'));
    const sourceWrap = root.querySelector<HTMLElement>('[data-picker-source-wrap]');
    const sourceSelect = root.querySelector<HTMLSelectElement>('[data-picker-source]');
    const trainingWrap = root.querySelector<HTMLElement>('[data-picker-training-wrap]');
    const trainingSelect = root.querySelector<HTMLSelectElement>('[data-picker-training]');
    const filterWrap = root.querySelector<HTMLElement>('[data-picker-filters]');
    const topicSelect = root.querySelector<HTMLSelectElement>('[data-picker-topic]');
    const levelSelect = root.querySelector<HTMLSelectElement>('[data-picker-level]');
    const resetBtn = root.querySelector<HTMLButtonElement>('[data-picker-reset]');
    const noticeEl = root.querySelector<HTMLElement>('[data-picker-notice]');
    const externalCountBadge = root.querySelector<HTMLElement>('[data-external-count]');

    const currentDomainId = data.currentDomainId || '';
    const choices = data.selected;
    const useRichCatalog = Boolean(data.catalogUrl && modeTabs.length);

    let mode: 'local' | 'external' | 'training' = 'local';
    let items: Problem[] = [];
    let chapters: TrainingChapterGroup[] = [];
    let page = 1;
    let revision = 0;
    let currentSourceCanImport = true;

    const action = (label: string, fn: () => void, disabled = false, title = label) => {
        const button = element('button', label, 'sj-btn');
        button.type = 'button';
        button.disabled = disabled;
        button.setAttribute('aria-label', title);
        button.onclick = () => { fn(); draw(); };
        return button;
    };

    const addChoice = (p: Problem) => {
        const key = problemKey(p, currentDomainId);
        if (choices.some((c) => problemKey(c, currentDomainId) === key)) return;
        choices.push(p);
    };

    const removeChoice = (p: Problem) => {
        const key = problemKey(p, currentDomainId);
        const idx = choices.findIndex((c) => problemKey(c, currentDomainId) === key);
        if (idx >= 0) choices.splice(idx, 1);
    };

    const syncResetButton = () => {
        if (!resetBtn) return;
        const hasFilter = Boolean(input.value.trim() || topicSelect?.value || levelSelect?.value);
        resetBtn.hidden = !hasFilter;
    };

    const populateTopicOptions = (topics: string[]) => {
        if (!topicSelect) return;
        const current = topicSelect.value;
        topicSelect.replaceChildren();
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = '全部知识点';
        topicSelect.append(allOpt);
        for (const tag of topics) {
            const opt = document.createElement('option');
            opt.value = tag;
            opt.textContent = tag;
            if (tag === current) opt.selected = true;
            topicSelect.append(opt);
        }
    };

    const draw = () => {
        catalog.replaceChildren();
        const chosenKeys = new Set(choices.map((c) => problemKey(c, currentDomainId)));

        if (mode === 'training') {
            if (!chapters.length) {
                catalog.append(element('p', '当前题单暂无可选题目。', 'sj-empty'));
            } else {
                for (const group of chapters) {
                    const box = element('div', '', 'sj-picker-chapter');
                    const head = element('div', '', 'sj-line sj-picker-chapter__head');
                    const allSelected = group.entries.length > 0
                        && group.entries.every((p) => chosenKeys.has(problemKey(p, currentDomainId)));
                    const titleWrap = element('div', '');
                    titleWrap.append(
                        element('b', group.chapterTitle),
                        element('small', `（${group.entries.length} 题）`),
                    );
                    const batchBtn = action(
                        !currentSourceCanImport ? '不可引入' : allSelected ? '取消本章' : '全选本章',
                        () => {
                            if (!currentSourceCanImport) return;
                            if (allSelected) {
                                group.entries.forEach(removeChoice);
                            } else {
                                group.entries.forEach(addChoice);
                            }
                        },
                        group.entries.length === 0 || !currentSourceCanImport,
                        !currentSourceCanImport
                            ? '当前来源题库未允许引入题目'
                            : `${allSelected ? '取消选择' : '全选'}${group.chapterTitle}`,
                    );
                    head.append(titleWrap, batchBtn);
                    box.append(head);

                    for (const p of group.entries) {
                        const item = row(p, currentDomainId);
                        const already = chosenKeys.has(problemKey(p, currentDomainId));
                        const blocked = !already && !currentSourceCanImport;
                        item.append(action(
                            already ? '移除' : blocked ? '不可引入' : '添加',
                            () => {
                                if (already) removeChoice(p);
                                else if (currentSourceCanImport) addChoice(p);
                            },
                            blocked,
                        ));
                        box.append(item);
                    }
                    catalog.append(box);
                }
            }
        } else {
            items.forEach((p) => {
                const item = row(p, currentDomainId);
                const already = chosenKeys.has(problemKey(p, currentDomainId));
                const blocked = !already && !currentSourceCanImport;
                item.append(action(
                    already ? '已添加' : blocked ? '不可引入' : '添加',
                    () => { if (currentSourceCanImport) addChoice(p); },
                    already || blocked,
                ));
                catalog.append(item);
            });
            if (!items.length) catalog.append(element('p', '没有符合条件的题目。', 'sj-empty'));
        }

        selected.replaceChildren();
        choices.forEach((p, i) => {
            const item = row(p, currentDomainId, i);
            const move = (n: number) => choices.splice(i + n, 0, ...choices.splice(i, 1));
            const controls = element('div', '', 'sj-move');
            controls.append(
                action('↑', () => move(-1), i === 0, '上移' + p.title),
                action('↓', () => move(1), i === choices.length - 1, '下移' + p.title),
                action('移除', () => choices.splice(i, 1), false, '移除' + p.title),
            );
            item.append(controls);
            selected.append(item);
        });
        if (!choices.length) selected.append(element('p', '还没有选题。', 'sj-empty'));

        if (externalCountBadge) {
            const extCount = choices.filter((c) => isExternalProblem(c, currentDomainId)).length;
            externalCountBadge.hidden = extCount === 0;
            externalCountBadge.textContent = extCount > 0 ? `含外部题 ${extCount} 道` : '';
        }

        refresh();
    };

    const getActiveSourceId = (): string => {
        if (!sourceSelect) return currentDomainId;
        if (mode === 'local') return currentDomainId;
        return sourceSelect.value || currentDomainId;
    };

    const syncSourceOptions = () => {
        if (!sourceSelect || !sourceWrap) return;
        const options = Array.from(sourceSelect.options);
        if (mode === 'local') {
            sourceWrap.hidden = true;
            const localOpt = options.find((o) => o.dataset.isCurrent === '1');
            if (localOpt) sourceSelect.value = localOpt.value;
            return;
        }
        sourceWrap.hidden = false;
        let firstVisible: HTMLOptionElement | null = null;
        for (const opt of options) {
            const isCurrent = opt.dataset.isCurrent === '1';
            const canRead = mode === 'training' ? opt.dataset.canTrainings === '1' : opt.dataset.canProblems === '1';
            const visible = mode === 'external' ? (!isCurrent && canRead) : canRead;
            opt.hidden = !visible;
            opt.disabled = !visible;
            if (visible && !firstVisible) firstVisible = opt;
        }
        const selectedOpt = sourceSelect.options[sourceSelect.selectedIndex];
        if (!selectedOpt || selectedOpt.disabled) {
            if (firstVisible) sourceSelect.value = firstVisible.value;
        }
    };

    const showNotice = (text: string) => {
        if (!noticeEl) return;
        noticeEl.hidden = !text;
        noticeEl.textContent = text;
    };

    const load = async (target = 1, trainingTid?: string) => {
        const id = ++revision;
        syncResetButton();
        pager.hidden = true;
        showNotice('');
        catalog.replaceChildren(element('p', '正在加载题目…', 'sj-empty'));

        try {
            if (!useRichCatalog) {
                const url = new URL(data.problems, location.origin);
                url.searchParams.set('keyword', input.value.trim());
                if (topicSelect?.value) url.searchParams.set('topic', topicSelect.value);
                if (levelSelect?.value) url.searchParams.set('level', levelSelect.value);
                url.searchParams.set('page', String(target));
                const res = await request(url.href, {}, '暂时无法加载题库，请重试。');
                if (id !== revision) return;
                items = (res.pdocs || []).map((p: Problem) => ({
                    ...p,
                    sourceDomainId: currentDomainId || p.sourceDomainId,
                }));
                draw();
                page = target;
                previous.disabled = page <= 1;
                next.disabled = page >= res.ppcount;
                pager.querySelector('span')!.textContent = `${page} / ${res.ppcount}`;
                pager.hidden = !(res.ppcount > 1);
                return;
            }

            const url = new URL(data.catalogUrl!, location.origin);
            url.searchParams.set('source', getActiveSourceId());

            if (mode === 'training') {
                url.searchParams.set('mode', 'trainings');
                if (trainingTid) url.searchParams.set('tid', trainingTid);
                const res = await request(url.href, {}, '暂时无法加载题单，请重试。');
                if (id !== revision) return;
                currentSourceCanImport = res.canImport !== false;
                if (res.shareBlockedReason) showNotice(res.shareBlockedReason);
                else if (!currentSourceCanImport) showNotice('当前来源题库未允许引入题目，请先在源团队设置中配置外部引用权限。');
                if (trainingSelect) {
                    const list: Array<{ id: string; title: string; problemCount: number }> = res.trainings || [];
                    trainingSelect.replaceChildren();
                    if (!list.length) {
                        const emptyOpt = document.createElement('option');
                        emptyOpt.value = '';
                        emptyOpt.textContent = '该团队暂无题单';
                        trainingSelect.append(emptyOpt);
                    } else {
                        for (const tr of list) {
                            const opt = document.createElement('option');
                            opt.value = tr.id;
                            opt.textContent = `${tr.title}（共 ${tr.problemCount} 题）`;
                            if (tr.id === res.selectedTid) opt.selected = true;
                            trainingSelect.append(opt);
                        }
                    }
                }
                chapters = res.chapters || [];
                draw();
                return;
            }

            url.searchParams.set('mode', 'problems');
            if (input.value.trim()) url.searchParams.set('keyword', input.value.trim());
            if (topicSelect?.value) url.searchParams.set('topic', topicSelect.value);
            if (levelSelect?.value) url.searchParams.set('level', levelSelect.value);
            url.searchParams.set('page', String(target));

            const res = await request(url.href, {}, '暂时无法加载题库，请重试。');
            if (id !== revision) return;
            currentSourceCanImport = res.canImport !== false;
            if (res.shareBlockedReason) showNotice(res.shareBlockedReason);
            else if (!currentSourceCanImport) showNotice('当前来源题库未允许引入题目，请先在源团队设置中配置外部引用权限。');
            if (Array.isArray(res.topics) && target === 1 && !input.value.trim() && !topicSelect?.value && !levelSelect?.value) {
                populateTopicOptions(res.topics);
            }
            items = res.pdocs || [];
            draw();
            page = target;
            previous.disabled = page <= 1;
            next.disabled = page >= res.ppcount;
            pager.querySelector('span')!.textContent = `${page} / ${res.ppcount}`;
            pager.hidden = !(res.ppcount > 1);
        } catch (err) {
            if (id === revision) catalog.textContent = explain(err, '暂时无法加载题目，请重试。');
        }
    };

    const setMode = (nextMode: 'local' | 'external' | 'training') => {
        mode = nextMode;
        modeTabs.forEach((btn) => {
            btn.setAttribute('aria-selected', String(btn.dataset.pickerMode === mode));
        });
        syncSourceOptions();
        if (filterWrap) filterWrap.hidden = mode === 'training';
        if (trainingWrap) trainingWrap.hidden = mode !== 'training';
        if (topicSelect) topicSelect.value = '';
        if (levelSelect) levelSelect.value = '';
        input.value = '';
        void load(1);
    };

    modeTabs.forEach((btn) => {
        btn.onclick = () => {
            const targetMode = btn.dataset.pickerMode as 'local' | 'external' | 'training';
            if (targetMode && targetMode !== mode) setMode(targetMode);
        };
    });

    sourceSelect?.addEventListener('change', () => {
        if (topicSelect) topicSelect.value = '';
        if (levelSelect) levelSelect.value = '';
        void load(1);
    });
    trainingSelect?.addEventListener('change', () => {
        if (trainingSelect.value) void load(1, trainingSelect.value);
    });
    topicSelect?.addEventListener('change', () => void load(1));
    levelSelect?.addEventListener('change', () => void load(1));
    resetBtn?.addEventListener('click', () => {
        input.value = '';
        if (topicSelect) topicSelect.value = '';
        if (levelSelect) levelSelect.value = '';
        void load(1);
    });

    previous.onclick = () => void load(page - 1);
    next.onclick = () => void load(page + 1);
    root.querySelector<HTMLButtonElement>('[data-find]')!.onclick = () => void load(1);
    input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void load(1); }
    };
    input.addEventListener('search', () => { if (!input.value) void load(1); });

    draw();
    void load(1);
}

export function publish(site: Site, data: Publisher) {
    const root = document.querySelector<HTMLElement>('.sj-publish');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    const find = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
    const button = (s: string) => find<HTMLButtonElement>(s);
    const form = find<HTMLFormElement>('#sj-publish');
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const value = (name: string) => field(name)?.value.trim() || '';
    const option = (name: string) => find(`[name=${name}] option:checked`).textContent;
    const forward = button('[data-forward]');
    const back = button('[data-back]');
    const clone = button('[data-clone]');
    const remove = button('[data-remove]');
    const feedback = find('.sj-feedback');
    const hwImportPolicyWrap = root.querySelector<HTMLElement>('[data-hw-import-policy]');
    const importSummaryEl = root.querySelector<HTMLElement>('[data-import-summary]');

    const { homework, selected } = data;
    const currentDomainId = data.currentDomainId || '';
    const kind = homework ? '作业' : '比赛';
    let step = 1;
    let busy = false;
    let previewChecking = false;
    let lastPreviewPlan: ResolvePreviewSummary | null = null;
    let lastPreviewError = '';
    // 跨提交重试保留本次会话中已新引入的外部题目编号，避免重试命中 reuse_existing_copy 时丢失自动公开标记
    const sessionImportedDocIds = new Set<number>();

    const hasExternalSelected = () => selected.some((p) => isExternalProblem(p, currentDomainId));
    const canUseAutoHide = () => Boolean(data.canHide && field('autoHide')?.checked);
    const syncStep3SubmitState = () => {
        if (step !== 3) {
            forward.disabled = busy;
            if (clone) clone.disabled = busy;
            return;
        }
        const blocked = busy || previewChecking || Boolean(lastPreviewError);
        forward.disabled = blocked;
        if (clone) clone.disabled = blocked;
    };

    const message = (text = '', name?: string) => {
        feedback.hidden = !text;
        feedback.textContent = text;
        if (text) feedback.scrollIntoView({ block: 'nearest' });
        if (name) {
            const el = field(name);
            el.closest('details')?.setAttribute('open', '');
            el.focus();
        }
    };

    const days = () => +value('extensionDays');
    const end = () => homework ? shiftTime(value('due'), days() * 24) : shiftTime(value('start'), +value('duration'));
    const options = () => {
        root.querySelectorAll<HTMLElement>('[data-if]').forEach((el) => {
            const condition = el.dataset.if;
            el.hidden = condition === 'late' ? !(days() > 0)
                : condition === 'custom' ? !days() || value('fraction') !== 'custom' : condition !== value('access');
            el.querySelectorAll<HTMLInputElement>('input,textarea,select').forEach((f) => { f.disabled = el.hidden; });
        });
        const extLabel = root.querySelector<HTMLElement>('[data-extended]');
        if (extLabel) extLabel.textContent = end() ? (homework ? '补交截止时间 ' : '结束时间 ') + end() : '';
        if (hwImportPolicyWrap) {
            hwImportPolicyWrap.hidden = !hasExternalSelected();
        }
    };

    const check = () => {
        if (!selected.length) return message('请至少选择一道题。');
        if (selected.some((p) => p.unavailable)) return message('部分题目无法查看，请移除后重新选题。');
        if (step === 1) return true;
        if (!value('title')) return message('请填写' + kind + '名称。', 'title');
        if (!value('start')) return message('请填写开始时间。', 'start');
        if (value('access') === 'assign' && !value('assign')) return message('请填写分组或用户编号。', 'assign');
        if (value('access') === 'invite' && !value('code')) return message('请填写邀请码。', 'code');
        if (!value('content')) return message('请填写' + kind + '说明。', 'content');
        if (value('maintainer') && !/^\d+(?:\s*[,，]\s*\d+)*$/.test(value('maintainer'))) {
            return message('请使用逗号分隔用户编号。', 'maintainer');
        }
        [field('beginAtDate').value, field('beginAtTime').value] = value('start').split('T');
        if (homework) {
            const problem = scheduleError(value('start'), value('due'), days());
            if (problem || !value('extensionDays')) {
                return message(problem || '请填写补交天数。', problem.includes('时间') ? 'due' : 'extensionDays');
            }
            [field('penaltySinceDate').value, field('penaltySinceTime').value] = value('due').split('T');
            const penalty = value('fraction') === 'custom' ? penaltySchedule(value('rules')) : '0: ' + value('fraction');
            if (days() && !penalty) return message('每行填写不同的逾期小时数与 0 到 1 之间的计分系数。', 'rules');
            field('penaltyRules').value = penalty || '{}';
        } else {
            const duration = +value('duration');
            const personal = +value('contestDuration');
            const lock = +value('lock');
            if (!(duration > 0) || !end()) return message('比赛时长须大于 0。', 'duration');
            if (lock && personal) return message('封榜和个人限时只能设置一项。', 'lock');
            if (lock < 0 || lock >= duration * 60 || !Number.isInteger(lock)) {
                return message('封榜时长须为小于比赛时长的非负整数。', 'lock');
            }
            if (value('contestDuration') && (personal <= 0 || personal > duration)) {
                return message('个人限时须大于 0 且不超过比赛时长。', 'contestDuration');
            }
        }
        return true;
    };

    const callResolve = async (resolveMode: 'preview' | 'commit') => {
        if (!data.resolveUrl) return null;
        const hideImported = canUseAutoHide();
        const body = new URLSearchParams();
        body.set('mode', resolveMode);
        body.set('kind', homework ? 'homework' : 'contest');
        body.set('hideImported', hideImported ? '1' : '0');
        body.set('items', JSON.stringify(selected.map((p) => ({
            sourceDomainId: p.sourceDomainId || currentDomainId,
            docId: p.docId,
        }))));
        return request(data.resolveUrl, { method: 'POST', body }, '无法校验跨团队题目引用权限，请稍后重试。');
    };

    const renderAntiLeakSummary = () => {
        const autoHide = canUseAutoHide();
        const policy = { ...data.policy };
        if (!homework) {
            policy.contest &&= Boolean(field('allowViewCode')?.checked) && !Boolean(field('keepScoreboardHidden')?.checked);
        }

        const localVisible = selected.some((p) => !isExternalProblem(p, currentDomainId) && !p.hidden);
        const externalSelected = selected.filter((p) => isExternalProblem(p, currentDomainId));
        const fallbackSourceNames = Array.from(new Set(externalSelected.map((p) => p.sourceDomainName || p.sourceDomainId || '外部题库')));

        const newImportCount = lastPreviewPlan ? lastPreviewPlan.newImportCount : externalSelected.length;
        const reuseExternalCount = lastPreviewPlan ? lastPreviewPlan.reuseExistingCopyCount : 0;
        const sourceNames = lastPreviewPlan?.externalSources.length
            ? lastPreviewPlan.externalSources.map((s) => `${s.domainName} ${s.newCount + s.reuseCount} 道`)
            : fallbackSourceNames;

        const notices = describeAntiLeakPolicy({
            homework,
            autoHide,
            newImportCount,
            reuseExternalCount,
            externalSourceNames: sourceNames,
            hasVisibleLocalProblem: localVisible,
            hasLock: !homework && +value('lock') > 0,
            contestCodeOpen: !homework && policy.enabled && policy.contest,
        });

        if (importSummaryEl) {
            const lines = [notices.importNotice, notices.visibilityNotice].filter(Boolean);
            importSummaryEl.hidden = !lines.length;
            importSummaryEl.textContent = lines.join(' ');
        }

        const warns = [...notices.warnings];
        if (lastPreviewError) warns.unshift(lastPreviewError);
        find('[data-warning]').textContent = warns.join(' ');
    };

    const preview = async () => {
        const info = [
            site.team,
            value('access') === 'assign' ? value('assign') : option('access'),
            value('start').replace('T', ' ') + ' 开始',
        ];
        const policy = { ...data.policy };
        if (homework) {
            info.push(
                value('due').replace('T', ' ') + ' 截止',
                '各题得分相加',
                days() ? end() + ' 补交截止，' + option('fraction') : '不允许补交',
            );
            if (days() && value('fraction') === 'custom') {
                info.push(value('penaltyRules').split('\n').map((r) => {
                    const [hour, k] = r.split(':');
                    return '满 ' + hour + ' 小时按 ' + Number((Number(k) * 100).toFixed(2)) + '% 计分';
                }).join('，'));
            }
        } else {
            info.push(end() + ' 结束', option('rule'));
            if (+value('lock')) info.push('结束前 ' + value('lock') + ' 分钟封榜');
            if (+value('contestDuration')) info.push('个人限时 ' + value('contestDuration') + ' 小时');
            if (field('allowPrint')?.checked) info.push('允许打印');
            if (field('allowTeam')?.checked) info.push('允许组队参赛');
            if (field('keepScoreboardHidden')?.checked) info.push('隐藏排行榜');
            policy.contest &&= Boolean(field('allowViewCode')?.checked) && !Boolean(field('keepScoreboardHidden')?.checked);
        }

        find('[data-title]').textContent = value('title');
        find('[data-summary]').textContent = info.join('　·　');
        find('[data-notes]').textContent = value('content');
        const list = find('[data-sj-preview]');
        list.replaceChildren();
        selected.forEach((p, i) => {
            const line = row(p, currentDomainId, i);
            if (p.difficultyLabel || p.difficulty) {
                line.append(element('span', p.difficultyLabel || ('难度 ' + p.difficulty), 'sj-tag'));
            }
            list.append(line);
        });
        const scope = codeScope(homework ? 'homework' : 'contest', policy, false, days() > 0);
        find('[data-scope]').textContent = '代码可见范围 · ' + scope.label;

        lastPreviewPlan = null;
        lastPreviewError = '';
        previewChecking = false;
        renderAntiLeakSummary();
        syncStep3SubmitState();

        if (hasExternalSelected() && data.resolveUrl) {
            previewChecking = true;
            syncStep3SubmitState();
            try {
                const res = await callResolve('preview');
                if (res?.summary) {
                    lastPreviewPlan = res.summary as ResolvePreviewSummary;
                }
            } catch (err) {
                lastPreviewError = explain(err, '外部题目引入校验未通过，请返回上一步调整选题或检查源团队外部引用权限。');
                message(lastPreviewError);
            } finally {
                previewChecking = false;
                renderAntiLeakSummary();
                syncStep3SubmitState();
            }
        }
    };

    const go = (target: number) => {
        if (busy || step === target || (target > step && !check())) return;
        if (step === 1 && target === 3) target = 2;
        step = target;
        if (step !== 3) {
            previewChecking = false;
            lastPreviewError = '';
        }
        message();
        root.querySelectorAll<HTMLElement>('[data-step]').forEach((el) => { el.hidden = Number(el.dataset.step) !== step; });
        root.querySelectorAll<HTMLElement>('[data-go]').forEach((el) => {
            if (Number(el.dataset.go) === step) el.setAttribute('aria-current', 'step');
            else el.removeAttribute('aria-current');
        });
        back.hidden = step === 1;
        find('[data-cancel]').hidden = step !== 1;
        if (clone) clone.hidden = step !== 3;
        forward.textContent = step === 1 ? '下一步　→' : step === 2 ? '预览' + kind : data.editing ? '保存修改' : '发布' + kind;
        syncStep3SubmitState();
        if (step === 3) void preview();
        window.scrollTo(0, 0);
        if (step === 2) field('title').focus({ preventScroll: true });
    };

    const save = async (mode: 'update' | 'delete' | 'clone') => {
        if (busy || (mode !== 'delete' && (step !== 3 || previewChecking || lastPreviewError))) {
            if (mode !== 'delete' && lastPreviewError) message(lastPreviewError);
            return;
        }
        if (mode === 'delete' && !confirm(`确认删除“${site.team}”的《${value('title')}》？关联提交将转为练习，文件也将被删除。此操作无法撤销。`)) return;
        if (mode === 'clone' && !confirm('在“' + site.team + '”另存一份新' + kind + '？')) return;

        const hint = '暂时无法确认' + kind + '状态，请先返回列表核对。';
        busy = true;
        syncStep3SubmitState();

        try {
            let finalPids = selected.map((p) => p.docId);
            let autoUnhidePids: number[] = [];

            if (mode !== 'delete' && hasExternalSelected()) {
                if (!data.resolveUrl) throw new Error('当前环境不支持跨团队自动引用，请先将题目引入当前团队。');
                const resolved = await callResolve('commit');
                if (!Array.isArray(resolved?.resolvedPids) || !resolved.resolvedPids.length) {
                    throw new Error('外部题目引用未返回有效题号，请稍后重试。');
                }
                finalPids = resolved.resolvedPids;
                if (Array.isArray(resolved.importedDocIds)) {
                    for (const id of resolved.importedDocIds) {
                        if (Number.isSafeInteger(id) && id > 0) sessionImportedDocIds.add(id);
                    }
                }
                if (homework && canUseAutoHide()) {
                    const finalSet = new Set(finalPids);
                    autoUnhidePids = Array.from(sessionImportedDocIds).filter((id) => finalSet.has(id));
                }
            }

            field('pids').value = finalPids.join(',');
            if (field('sitojAutoUnhidePids')) {
                field('sitojAutoUnhidePids').value = autoUnhidePids.join(',');
            }

            const body = new URLSearchParams();
            if (mode !== 'delete') {
                new FormData(form).forEach((v, name) => {
                    if (typeof v !== 'string' || ['start', 'due', 'rules', 'fraction', 'access'].includes(name)) return;
                    if (homework && name === 'autoHide') return;
                    body.set(name, ['assign', 'maintainer', 'langs'].includes(name) ? v.trim().replace(/\s*[,，]\s*/g, ',') : v);
                });
                if (field('allowTeam')?.checked) body.set('allowTeam', 'on');
            }
            body.set('operation', mode === 'delete' ? 'delete' : 'update');

            const result = await request(mode === 'clone' ? data.create : form.action, { method: 'POST', body }, hint);
            if (!result.url || new URL(result.url, location.origin).origin !== location.origin) throw new Error(hint);
            location.assign(result.url);
        } catch (err) {
            message(explain(err, hint));
            busy = false;
            syncStep3SubmitState();
        }
    };

    picker(root, data, () => {
        field('pids').value = selected.map((p) => p.docId).join(',');
        root.querySelectorAll('[data-count]').forEach((el) => { el.textContent = selected.length + ' 道'; });
        options();
        message();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((el) => { el.onclick = () => go(Number(el.dataset.go)); });
    options();
    form.oninput = options;
    back.onclick = () => go(step - 1);
    if (clone) clone.onclick = () => save('clone');
    if (remove) remove.onclick = () => save('delete');
    form.onsubmit = (e) => {
        e.preventDefault();
        if (step < 3) go(step + 1);
        else void save('update');
    };
}
