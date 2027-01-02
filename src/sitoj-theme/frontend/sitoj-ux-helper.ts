import { showToast } from './sitoj-form-guard';
import {
    buildTrainingBridgeUrl,
    extractDomainPrefix,
    extractTrainingIdFromPath,
    formatAndValidateDagJson,
    parsePrefillParams,
    TRAINING_DAG_TEMPLATES,
} from './ux-helpers-core';

const INJECTED_ATTR = 'data-sitoj-ux-injected';

function getPageName(): string {
    return document.documentElement.dataset.page || '';
}

function dispatchValueEvents(el: HTMLInputElement | HTMLTextAreaElement): void {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

function appendHintAfterControl(control: HTMLElement, key: string, nodes: Array<Node | string>): void {
    if (control.parentElement?.querySelector(`[data-sitoj-hint="${key}"]`)) return;
    const hint = makeEl('p', 'sitoj-field-hint');
    hint.setAttribute('data-sitoj-hint', key);
    for (const node of nodes) {
        hint.append(node);
    }
    const anchor = control.closest('.textbox-container, .textarea-container, .autocomplete-wrapper') ?? control;
    if (anchor.parentNode) {
        anchor.parentNode.insertBefore(hint, anchor.nextSibling);
    }
}

function enhanceDomainCreatePage(): void {
    const host = document.querySelector<HTMLElement>('.main .section__body, .section__body');
    if (host && !host.querySelector(`[${INJECTED_ATTR}="domain-create-callout"]`)) {
        const callout = makeEl('div', 'sitoj-callout sitoj-callout--info sitoj-mb-md');
        callout.setAttribute(INJECTED_ATTR, 'domain-create-callout');

        const content = makeEl('div', 'sitoj-callout__content');
        const title = makeEl('strong', 'sitoj-callout__title', '按类型创建团队');
        const desc = makeEl('p', 'sitoj-callout__desc', '选择团队类型后可设置成员权限和邀请码。');
        content.append(title, desc);

        const actions = makeEl('div', 'sitoj-callout__actions');
        const link = makeEl('a', 'sitoj-btn sitoj-btn--primary sitoj-btn--sm', '创建团队');
        link.href = '/team/create';
        actions.appendChild(link);

        callout.append(content, actions);
        host.prepend(callout);
    }

    const idInput = document.querySelector<HTMLInputElement>('form input[name="id"]');
    if (idInput) {
        const code = makeEl('code', 'sitoj-code', 'c_2026_1');
        appendHintAfterControl(idInput, 'domain-id', [
            '格式示例：',
            code,
            '（4~32 位，以英文字母开头，仅含字母、数字与下划线）',
        ]);
    }
}

function canManageCurrentTraining(): boolean {
    if (document.querySelector('a[href*="/training/"][href*="/edit"]')) return true;
    if (document.querySelector('a[href*="/domain/dashboard"]')) return true;
    if (document.querySelector('a[href*="/domain/training-to-contest"]')) return true;
    const win = window as unknown as {
        UiContext?: { tdoc?: { owner?: number }; canEdit?: boolean };
        UserContext?: { _id?: number; priv?: number };
    };
    if (win.UiContext?.canEdit) return true;
    if (
        typeof win.UiContext?.tdoc?.owner === 'number'
        && typeof win.UserContext?._id === 'number'
        && win.UiContext.tdoc.owner === win.UserContext._id
    ) {
        return true;
    }
    return false;
}

function enhanceTrainingDetailPage(): void {
    if (document.querySelector('[data-view="training"]')) return;
    const tid = extractTrainingIdFromPath(window.location.pathname);
    if (!tid) return;
    if (!canManageCurrentTraining()) return;
    if (document.querySelector(`[${INJECTED_ATTR}="training-bridge-panel"]`)) return;

    const { prefix } = extractDomainPrefix(window.location.pathname);
    const sidebar = document.querySelector<HTMLElement>('.medium-3.columns, .columns.medium-3');
    const panel = makeEl('div', 'section sitoj-bridge-panel');
    panel.setAttribute(INJECTED_ATTR, 'training-bridge-panel');

    const header = makeEl('div', 'section__header');
    const title = makeEl('h2', 'section__title', '从本题单发起');
    header.appendChild(title);

    const body = makeEl('div', 'section__body sitoj-bridge-panel__body');
    const desc = makeEl('p', 'sitoj-bridge-panel__desc', '选择章节和题目，预览后发布。');

    const actions = makeEl('div', 'sitoj-bridge-panel__actions');
    const contestBtn = makeEl('a', 'sitoj-btn sitoj-btn--primary sitoj-btn--block', '转为比赛');
    contestBtn.href = buildTrainingBridgeUrl(prefix, tid, 'contest');
    const hwBtn = makeEl('a', 'sitoj-btn sitoj-btn--secondary sitoj-btn--block', '转为作业');
    hwBtn.href = buildTrainingBridgeUrl(prefix, tid, 'homework');

    actions.append(contestBtn, hwBtn);
    body.append(desc, actions);
    panel.append(header, body);

    if (sidebar) {
        sidebar.prepend(panel);
    } else {
        const mainSection = document.querySelector<HTMLElement>('.section');
        if (mainSection?.parentNode) {
            mainSection.parentNode.insertBefore(panel, mainSection);
        }
    }
}

function enhanceEventCreateOrEditPage(page: string): void {
    const { prefix } = extractDomainPrefix(window.location.pathname);
    const isCreate = page === 'contest_create' || page === 'homework_create';

    if (isCreate) {
        const prefill = parsePrefillParams(window.location.search);
        if (prefill && !document.body.hasAttribute('data-sitoj-prefilled')) {
            document.body.setAttribute('data-sitoj-prefilled', '1');
            const pidsInput = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
                'form input[name="pids"], form textarea[name="pids"]',
            );
            const titleInput = document.querySelector<HTMLInputElement>('form input[name="title"]');
            let applied = false;
            if (pidsInput && prefill.pids) {
                pidsInput.value = prefill.pids;
                dispatchValueEvents(pidsInput);
                applied = true;
            }
            if (titleInput && prefill.title && !titleInput.value.trim()) {
                titleInput.value = prefill.title;
                dispatchValueEvents(titleInput);
            }
            if (applied && prefill.pidCount > 0) {
                showToast(`已加入 ${prefill.pidCount} 道题目，请核对后发布。`, 'success');
            }
        }
    }

    const pidsField = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'form input[name="pids"], form textarea[name="pids"]',
    );
    if (pidsField) {
        const bridgeLink = makeEl('a', 'sitoj-inline-link', '从题单选择');
        bridgeLink.href = `${prefix}/domain/training-to-contest`;
        appendHintAfterControl(pidsField, 'event-pids', [
            '多道题用英文逗号分隔，也可先 ',
            bridgeLink,
            '。',
        ]);
    }
}

function enhanceTrainingEditPage(): void {
    const dagField = document.querySelector<HTMLTextAreaElement>('form textarea[name="dag"]');
    if (!dagField) return;
    if (document.querySelector(`[${INJECTED_ATTR}="dag-helper"]`)) return;

    const helper = makeEl('div', 'sitoj-dag-helper');
    helper.setAttribute(INJECTED_ATTR, 'dag-helper');

    const bar = makeEl('div', 'sitoj-dag-helper__bar');
    const title = makeEl('span', 'sitoj-dag-helper__title', '题单章节 JSON 快捷助手');
    const btnGroup = makeEl('div', 'sitoj-dag-helper__actions');

    const singleBtn = makeEl('button', 'sitoj-btn sitoj-btn--secondary sitoj-btn--sm', '插入单章节模板');
    singleBtn.type = 'button';
    const multiBtn = makeEl('button', 'sitoj-btn sitoj-btn--secondary sitoj-btn--sm', '插入双章节模板');
    multiBtn.type = 'button';
    const formatBtn = makeEl('button', 'sitoj-btn sitoj-btn--secondary sitoj-btn--sm', '格式化并校验');
    formatBtn.type = 'button';

    btnGroup.append(singleBtn, multiBtn, formatBtn);
    bar.append(title, btnGroup);

    const hint = makeEl('p', 'sitoj-dag-helper__hint');
    hint.append(
        '字段说明：',
        makeEl('code', 'sitoj-code', '_id'),
        ' 章节编号 · ',
        makeEl('code', 'sitoj-code', 'title'),
        ' 章节标题 · ',
        makeEl('code', 'sitoj-code', 'requireNids'),
        ' 前置章节数组 · ',
        makeEl('code', 'sitoj-code', 'pids'),
        ' 题目数字编号数组。',
    );

    helper.append(bar, hint);

    const anchor = dagField.closest('.textarea-container') ?? dagField;
    if (anchor.parentNode) {
        anchor.parentNode.insertBefore(helper, anchor);
    }

    const bindTemplateButton = (btn: HTMLButtonElement, defaultLabel: string, template: string) => {
        let confirmTimer: number | undefined;
        let armed = false;

        const reset = () => {
            armed = false;
            btn.textContent = defaultLabel;
            btn.classList.remove('sitoj-btn--warn-confirm');
            if (confirmTimer !== undefined) {
                window.clearTimeout(confirmTimer);
                confirmTimer = undefined;
            }
        };

        btn.addEventListener('click', () => {
            const current = dagField.value.trim();
            const isBuiltin = current === '' || current === TRAINING_DAG_TEMPLATES.single || current === TRAINING_DAG_TEMPLATES.multi;
            if (!isBuiltin && !armed) {
                armed = true;
                btn.textContent = '再次点击确认替换';
                btn.classList.add('sitoj-btn--warn-confirm');
                confirmTimer = window.setTimeout(reset, 4000);
                return;
            }
            reset();
            dagField.value = template;
            dispatchValueEvents(dagField);
            dagField.focus();
            showToast('已填入标准题单章节模板，请替换其中的示例题号', 'success');
        });
    };

    bindTemplateButton(singleBtn, '插入单章节模板', TRAINING_DAG_TEMPLATES.single);
    bindTemplateButton(multiBtn, '插入双章节模板', TRAINING_DAG_TEMPLATES.multi);

    formatBtn.addEventListener('click', () => {
        const res = formatAndValidateDagJson(dagField.value);
        if (res.ok === false) {
            showToast(res.error, 'error');
            dagField.focus();
            return;
        }
        dagField.value = res.formatted;
        dispatchValueEvents(dagField);
        showToast(`JSON 校验通过：共 ${res.chapterCount} 个章节、${res.problemCount} 道题目`, 'success');
    });
}

export function initSitOjUxHelper(): void {
    if (typeof document === 'undefined' || !document.body) return;
    const page = getPageName();
    if (!page) return;

    if (page === 'domain_create' || page === 'home_domain_create') {
        enhanceDomainCreatePage();
    } else if (page === 'training_detail') {
        enhanceTrainingDetailPage();
    } else if (
        page === 'contest_create'
        || page === 'homework_create'
        || page === 'contest_edit'
        || page === 'homework_edit'
    ) {
        enhanceEventCreateOrEditPage(page);
    } else if (page === 'training_create' || page === 'training_edit') {
        enhanceTrainingEditPage();
    }
}
