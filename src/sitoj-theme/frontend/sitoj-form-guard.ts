import {
    parseHydroErrorPayload,
    rateLimitHint,
    validateFormFields,
    type FormFieldSnapshot,
    type FormValidationContext,
    type FormValidationIssue,
} from './form-rules';

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const LINKED_FIELDS: Record<string, string[]> = {
    password: ['verifyPassword'],
    verifyPassword: ['password'],
    beginAtDate: ['penaltySinceDate', 'penaltySinceTime'],
    beginAtTime: ['penaltySinceDate', 'penaltySinceTime'],
    penaltySinceDate: ['penaltySinceTime'],
    penaltySinceTime: ['penaltySinceDate'],
    lock: ['contestDuration'],
    contestDuration: ['lock'],
    permission: ['assign'],
    file: ['code'],
    code: ['file'],
};

const ENHANCED_FORM_ATTR = 'data-sitoj-guarded';
const ERROR_CLASS = 'sitoj-field-error';
const INVALID_CLASS = 'sitoj-field-invalid';
const SHAKE_CLASS = 'sitoj-field-shake';
const TOAST_HOST_CLASS = 'sitoj-toast-host';
const TOAST_MAX_COUNT = 3;
const TOAST_DURATION_MS = 4500;

const SVG_NS = 'http://www.w3.org/2000/svg';

let listenersBound = false;
let observerBound = false;
let errorIdCounter = 0;
let announcerEl: HTMLDivElement | null = null;
let announceTimer: number | undefined;
let lastAnnouncedControl: Element | null = null;

const touchedControls = new WeakSet<Element>();
const flaggedControls = new WeakSet<Element>();
const submittingForms = new WeakSet<HTMLFormElement>();
const lastSubmitterByForm = new WeakMap<HTMLFormElement, HTMLElement>();
const shakeTimers = new WeakMap<HTMLElement, number>();

function getLocales(): Record<string, string> | undefined {
    const win = window as unknown as { LOCALES?: Record<string, string> };
    return win.LOCALES;
}

function getPageName(): string {
    return document.documentElement.dataset.page || '';
}

function createInlineIcon(kind: 'error' | 'success'): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', kind === 'error' ? 'sitoj-field-error__icon' : 'sitoj-toast__icon');

    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '6.5');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.4');
    svg.appendChild(circle);

    if (kind === 'error') {
        const line = document.createElementNS(SVG_NS, 'path');
        line.setAttribute('d', 'M8 4.6v4.1');
        line.setAttribute('stroke', 'currentColor');
        line.setAttribute('stroke-width', '1.5');
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);

        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', '8');
        dot.setAttribute('cy', '11.2');
        dot.setAttribute('r', '0.85');
        dot.setAttribute('fill', 'currentColor');
        svg.appendChild(dot);
    } else {
        const check = document.createElementNS(SVG_NS, 'path');
        check.setAttribute('d', 'M5.1 8.2l1.9 1.9 3.9-4');
        check.setAttribute('stroke', 'currentColor');
        check.setAttribute('stroke-width', '1.5');
        check.setAttribute('stroke-linecap', 'round');
        check.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(check);
    }

    return svg;
}

export function triggerShake(el: HTMLElement | null): void {
    if (!el) return;
    const prevTimer = shakeTimers.get(el);
    if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        shakeTimers.delete(el);
    }
    el.classList.remove(SHAKE_CLASS);
    // 强制重排以允许连续点击提交时重新触发抖动动画
    void el.offsetWidth;
    el.classList.add(SHAKE_CLASS);

    const cleanup = () => {
        el.classList.remove(SHAKE_CLASS);
        const active = shakeTimers.get(el);
        if (active !== undefined) {
            window.clearTimeout(active);
            shakeTimers.delete(el);
        }
    };
    el.addEventListener('animationend', cleanup, { once: true });
    const timer = window.setTimeout(cleanup, 450);
    shakeTimers.set(el, timer);
}

function ensureToastHost(): HTMLDivElement {
    const existing = document.querySelector<HTMLDivElement>(`.${TOAST_HOST_CLASS}`);
    if (existing) return existing;
    const host = document.createElement('div');
    host.className = TOAST_HOST_CLASS;
    document.body.appendChild(host);
    return host;
}

export function showToast(message: string, variant: 'error' | 'success' = 'error'): void {
    if (typeof document === 'undefined' || !document.body) return;
    const host = ensureToastHost();

    while (host.children.length >= TOAST_MAX_COUNT) {
        host.removeChild(host.firstElementChild as Element);
    }

    const toast = document.createElement('div');
    toast.className = `sitoj-toast sitoj-toast--${variant}`;
    toast.setAttribute('role', variant === 'error' ? 'alert' : 'status');

    const icon = createInlineIcon(variant);
    icon.setAttribute('class', 'sitoj-toast__icon');
    toast.appendChild(icon);

    const text = document.createElement('span');
    text.className = 'sitoj-toast__text';
    text.textContent = message;
    toast.appendChild(text);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sitoj-toast__close';
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '×';
    toast.appendChild(closeBtn);

    let dismissed = false;
    let timer: number | undefined;

    const dismiss = () => {
        if (dismissed) return;
        dismissed = true;
        if (timer !== undefined) window.clearTimeout(timer);
        toast.classList.add('sitoj-toast--leaving');
        window.setTimeout(() => toast.remove(), 220);
    };

    const startTimer = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = window.setTimeout(dismiss, TOAST_DURATION_MS);
    };

    closeBtn.addEventListener('click', dismiss);
    toast.addEventListener('mouseenter', () => {
        if (timer !== undefined) window.clearTimeout(timer);
    });
    toast.addEventListener('mouseleave', startTimer);

    host.appendChild(toast);
    startTimer();
}

function isFormControl(el: Element | null | undefined): el is FormControl {
    if (!el) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
    if (tag === 'input') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') {
            return false;
        }
    }
    return true;
}

function shouldGuardForm(form: HTMLFormElement): boolean {
    const method = (form.getAttribute('method') || 'get').toLowerCase();
    if (method !== 'post') return false;
    if (form.getAttribute('data-sitoj-guard') === 'off') return false;
    if (form.getAttribute('target') === '_blank') return false;
    return true;
}

function shouldSubmitViaAjax(form: HTMLFormElement, submitter: HTMLElement | null): boolean {
    if (form.getAttribute('data-sitoj-submit') === 'native') return false;
    if (form.hasAttribute('captcha')) return false;
    if (submitter && submitter.getAttribute('value') === 'delete') return false;
    if (submitter && submitter.getAttribute('data-sitoj-submit') === 'native') return false;
    return true;
}

function ensureAnnouncer(): HTMLDivElement {
    if (announcerEl && document.body.contains(announcerEl)) return announcerEl;
    const div = document.createElement('div');
    div.className = 'sitoj-visually-hidden';
    div.setAttribute('aria-live', 'polite');
    div.setAttribute('aria-atomic', 'true');
    document.body.appendChild(div);
    announcerEl = div;
    return div;
}

function announceMessage(message: string, sourceEl?: Element): void {
    const region = ensureAnnouncer();
    if (announceTimer !== undefined) window.clearTimeout(announceTimer);
    region.textContent = '';
    lastAnnouncedControl = sourceEl ?? null;
    announceTimer = window.setTimeout(() => {
        region.textContent = message;
    }, 500);
}

function extractLabelText(control: FormControl): string {
    const labels = (control as HTMLInputElement).labels;
    let raw = '';
    if (labels && labels.length > 0) {
        const clone = labels[0].cloneNode(true) as HTMLElement;
        clone.querySelectorAll('input, select, textarea, .sitoj-field-error, .help-text, .md-editor, .monaco-editor, .autocomplete-wrapper').forEach((n) => n.remove());
        raw = clone.textContent || '';
    } else {
        const item = control.closest('.form__item');
        const label = item?.querySelector('label');
        if (label) {
            const clone = label.cloneNode(true) as HTMLElement;
            clone.querySelectorAll('input, select, textarea, .sitoj-field-error, .help-text').forEach((n) => n.remove());
            raw = clone.textContent || '';
        }
    }
    return raw
        .replace(/[(*（]\s*(?:required|必填)\s*[)*）]/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function findVisibleWrapper(control: FormControl): HTMLElement | null {
    const item = control.closest('.form__item');
    const container = control.closest('.textbox-container, .textarea-container, .select-container, label.textbox.material') as HTMLElement | null;

    if (control.tagName.toLowerCase() === 'textarea') {
        const scope = container ?? item ?? control.parentElement;
        const editor = scope?.querySelector<HTMLElement>('.md-editor, .monaco-editor, .CodeMirror');
        if (editor) return editor;
    }

    const scope = container ?? item ?? control.parentElement;
    if (scope) {
        const ac = scope.querySelector<HTMLElement>('.autocomplete-wrapper');
        if (ac) return ac;
    }

    if (container && container.matches('label.textbox.material')) {
        return container;
    }

    return null;
}

function isElementVisible(el: HTMLElement): boolean {
    if (el.offsetParent === null) {
        const style = window.getComputedStyle(el);
        return style.position === 'fixed' && style.display !== 'none' && style.visibility !== 'hidden';
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

function linkErrorDescribedBy(control: FormControl, errorId: string | null): void {
    const existing = (control.getAttribute('aria-describedby') || '')
        .split(/\s+/)
        .filter((id) => id && !id.startsWith('sitoj-err-'));
    if (errorId) existing.push(errorId);
    if (existing.length > 0) control.setAttribute('aria-describedby', existing.join(' '));
    else control.removeAttribute('aria-describedby');
}

function findExistingErrorNode(control: FormControl): HTMLElement | null {
    const errId = control.getAttribute('data-sitoj-error-id');
    if (!errId) return null;
    return document.getElementById(errId);
}

function getFieldControls(form: HTMLFormElement, fieldName: string): FormControl[] {
    const result: FormControl[] = [];
    for (const el of Array.from(form.elements)) {
        if (isFormControl(el) && el.name === fieldName) {
            result.push(el);
        }
    }
    return result;
}

function clearFieldError(control: FormControl): void {
    const existing = findExistingErrorNode(control);
    if (existing) existing.remove();
    control.removeAttribute('data-sitoj-error-id');
    control.classList.remove(INVALID_CLASS, SHAKE_CLASS);
    control.setAttribute('aria-invalid', 'false');
    linkErrorDescribedBy(control, null);
    flaggedControls.delete(control);

    const wrapper = findVisibleWrapper(control);
    if (wrapper) wrapper.classList.remove(INVALID_CLASS, SHAKE_CLASS);

    if (lastAnnouncedControl === control) {
        if (announceTimer !== undefined) window.clearTimeout(announceTimer);
        if (announcerEl) announcerEl.textContent = '';
        lastAnnouncedControl = null;
    }
}

function renderFieldError(
    control: FormControl,
    message: string,
    options?: { shake?: boolean; announce?: boolean },
): void {
    let errNode = findExistingErrorNode(control);
    let errId = control.getAttribute('data-sitoj-error-id');
    if (!errNode || !errId) {
        errorIdCounter += 1;
        errId = `sitoj-err-${errorIdCounter}`;
        errNode = document.createElement('div');
        errNode.id = errId;
        errNode.className = ERROR_CLASS;
        errNode.setAttribute('data-for', control.name);
        control.setAttribute('data-sitoj-error-id', errId);
    }

    errNode.innerHTML = '';
    errNode.appendChild(createInlineIcon('error'));
    const text = document.createElement('span');
    text.textContent = message;
    errNode.appendChild(text);

    const wrapper = findVisibleWrapper(control);
    const anchor: HTMLElement = wrapper ?? control;
    if (anchor.parentNode) {
        anchor.parentNode.insertBefore(errNode, anchor.nextSibling);
    }

    control.classList.add(INVALID_CLASS);
    if (wrapper) wrapper.classList.add(INVALID_CLASS);
    control.setAttribute('aria-invalid', 'true');
    linkErrorDescribedBy(control, errId);
    flaggedControls.add(control);

    if (options?.shake) {
        triggerShake(anchor);
    }

    if (options?.announce) {
        const label = extractLabelText(control);
        announceMessage(label ? `${label}：${message}` : message, control);
    }
}

function focusControl(control: FormControl): void {
    const wrapper = findVisibleWrapper(control);
    if (isElementVisible(control)) {
        control.focus({ preventScroll: false });
        control.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
    }
    if (wrapper) {
        const innerFocusable = wrapper.querySelector<HTMLElement>(
            'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), [contenteditable="true"], .monaco-editor textarea',
        );
        if (innerFocusable && isElementVisible(innerFocusable)) {
            innerFocusable.focus({ preventScroll: false });
        } else {
            if (!wrapper.hasAttribute('tabindex')) wrapper.setAttribute('tabindex', '-1');
            wrapper.focus({ preventScroll: true });
        }
        wrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
    }
    const item = control.closest('.form__item') as HTMLElement | null;
    if (item) {
        item.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function collectFormSnapshot(form: HTMLFormElement, submitter?: HTMLElement | null): FormValidationContext {
    const fields: FormFieldSnapshot[] = [];
    for (const el of Array.from(form.elements)) {
        if (!isFormControl(el) || !el.name) continue;
        const tag = el.tagName.toLowerCase();
        const type = tag === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : tag;
        const inputEl = el as HTMLInputElement;
        const minLenAttr = el.getAttribute('minlength');
        const maxLenAttr = el.getAttribute('maxlength');
        fields.push({
            name: el.name,
            type,
            tagName: tag,
            value: el.value ?? '',
            required: el.hasAttribute('required'),
            disabled: el.disabled,
            readOnly: 'readOnly' in el ? Boolean((el as HTMLInputElement | HTMLTextAreaElement).readOnly) : false,
            min: el.getAttribute('min') ?? undefined,
            max: el.getAttribute('max') ?? undefined,
            minLength: minLenAttr !== null ? Number(minLenAttr) : undefined,
            maxLength: maxLenAttr !== null ? Number(maxLenAttr) : undefined,
            pattern: el.getAttribute('pattern') ?? undefined,
            label: extractLabelText(el),
            dataPickDate: el.hasAttribute('data-pick-date'),
            dataPickTime: el.hasAttribute('data-pick-time'),
            dataJson: el.hasAttribute('data-json'),
            dataYaml: el.hasAttribute('data-yaml'),
            fileCount: type === 'file' ? (inputEl.files?.length ?? 0) : undefined,
            checked: type === 'checkbox' || type === 'radio' ? inputEl.checked : undefined,
        });
    }

    return {
        pageName: getPageName(),
        formAction: form.getAttribute('action') || undefined,
        fields,
        submitterName: submitter?.getAttribute('name') || undefined,
        submitterValue: submitter?.getAttribute('value') || undefined,
    };
}

function getAvailableFieldNames(form: HTMLFormElement): string[] {
    const names = new Set<string>();
    for (const el of Array.from(form.elements)) {
        if (isFormControl(el) && el.name && !el.disabled) {
            names.add(el.name);
        }
    }
    return Array.from(names);
}

function validateAndRenderForm(
    form: HTMLFormElement,
    submitter: HTMLElement | null,
    shakeOnError = true,
): FormValidationIssue[] {
    const ctx = collectFormSnapshot(form, submitter);
    const issues = validateFormFields(ctx);
    const issueMap = new Map<string, string>();
    for (const issue of issues) {
        if (!issueMap.has(issue.fieldName)) {
            issueMap.set(issue.fieldName, issue.message);
        }
    }

    const handledNames = new Set<string>();
    for (const el of Array.from(form.elements)) {
        if (!isFormControl(el) || !el.name) continue;
        if (handledNames.has(el.name)) continue;
        handledNames.add(el.name);
        const msg = issueMap.get(el.name);
        if (msg) renderFieldError(el, msg, { shake: shakeOnError, announce: false });
        else clearFieldError(el);
    }

    if (issues.length > 0) {
        const firstControl = getFieldControls(form, issues[0].fieldName)[0];
        if (firstControl) focusControl(firstControl);
        else showToast(issues[0].message, 'error');
    }

    return issues;
}

function validateSingleFieldInForm(control: FormControl, announce: boolean): void {
    const form = control.form;
    if (!form || !shouldGuardForm(form) || !control.name) return;
    if (form.getAttribute('data-sitoj-submit') === 'native' && !form.hasAttribute('data-sitoj-validate')) return;

    const targetNames = new Set<string>([control.name]);
    for (const linked of LINKED_FIELDS[control.name] ?? []) {
        const linkedCtrl = getFieldControls(form, linked)[0];
        if (linkedCtrl && (touchedControls.has(linkedCtrl) || flaggedControls.has(linkedCtrl))) {
            targetNames.add(linked);
        }
    }

    const ctx = collectFormSnapshot(form);
    const issues = validateFormFields(ctx);
    const issueMap = new Map<string, string>();
    for (const issue of issues) {
        if (!issueMap.has(issue.fieldName)) issueMap.set(issue.fieldName, issue.message);
    }

    for (const name of targetNames) {
        const first = getFieldControls(form, name)[0];
        if (!first) continue;
        const msg = issueMap.get(name);
        if (msg) renderFieldError(first, msg, { shake: false, announce: announce && name === control.name });
        else clearFieldError(first);
    }
}

function buildRequestBody(form: HTMLFormElement, submitter: HTMLElement | null): FormData | URLSearchParams {
    const fd = new FormData(form);
    const subName = submitter?.getAttribute('name');
    if (subName && !fd.has(subName)) {
        fd.append(subName, submitter?.getAttribute('value') ?? '');
    }
    const enctype = (form.getAttribute('enctype') || '').toLowerCase();
    if (enctype === 'multipart/form-data') {
        return fd;
    }
    const params = new URLSearchParams();
    fd.forEach((value, key) => {
        if (typeof value === 'string') params.append(key, value);
    });
    return params;
}

function setSubmitButtonsBusy(form: HTMLFormElement, submitter: HTMLElement | null, busy: boolean): void {
    const targets: HTMLButtonElement[] = [];
    if (submitter && (submitter.tagName === 'BUTTON' || submitter.tagName === 'INPUT')) {
        targets.push(submitter as HTMLButtonElement);
    } else {
        form.querySelectorAll<HTMLButtonElement>('button[type="submit"], input[type="submit"]').forEach((btn) => {
            targets.push(btn);
        });
    }
    for (const btn of targets) {
        if (busy) {
            btn.dataset.sitojPrevDisabled = btn.disabled ? '1' : '0';
            btn.disabled = true;
            btn.classList.add('sitoj-btn-submitting');
        } else {
            btn.classList.remove('sitoj-btn-submitting');
            if (btn.dataset.sitojPrevDisabled !== '1') {
                btn.disabled = false;
            }
            delete btn.dataset.sitojPrevDisabled;
        }
    }
}

function triggerAttachmentDownload(blob: Blob, contentDisposition: string): void {
    let filename = 'download';
    const utf8Match = /filename\*=UTF-8''([^;\r\n]+)/i.exec(contentDisposition);
    const asciiMatch = /filename="([^"]+)"|filename=([^;\r\n]+)/i.exec(contentDisposition);
    if (utf8Match?.[1]) {
        try {
            filename = decodeURIComponent(utf8Match[1].trim());
        } catch {
            filename = utf8Match[1].trim();
        }
    } else if (asciiMatch?.[1] || asciiMatch?.[2]) {
        filename = (asciiMatch[1] || asciiMatch[2]).trim();
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function extractHtmlErrorText(html: string): string | null {
    try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const container = doc.querySelector('.error__container');
        if (!container) return null;
        const paragraphs = Array.from(container.querySelectorAll('p'))
            .map((p) => (p.textContent || '').trim())
            .filter((t) => t && !/^Technical Information|^技术信息|^Type:|^类型:|^Arguments:|^参数:/i.test(t));
        return paragraphs[0] || '请求校验失败，请检查填写内容后重试。';
    } catch {
        return null;
    }
}

async function submitFormViaAjax(form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
    if (submittingForms.has(form)) return;
    submittingForms.add(form);
    setSubmitButtonsBusy(form, submitter, true);

    const targetUrl = submitter?.getAttribute('formaction')
        || form.getAttribute('action')
        || window.location.href;
    let willNavigate = false;

    try {
        const body = buildRequestBody(form, submitter);
        const res = await fetch(targetUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                'X-Hydro-Inject': 'pagename',
            },
            body,
        });

        const disposition = res.headers.get('content-disposition') || '';
        if (res.ok && /attachment/i.test(disposition)) {
            const blob = await res.blob();
            triggerAttachmentDownload(blob, disposition);
            showToast('文件已生成并开始下载', 'success');
            return;
        }

        const limit = rateLimitHint(res.status);
        if (limit) {
            showToast(limit, 'error');
            return;
        }
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (!res.ok || (data && data.error)) {
                const parsed = parseHydroErrorPayload(data, getLocales(), getAvailableFieldNames(form));
                const matchedControls: FormControl[] = [];
                for (const fe of parsed.fieldErrors) {
                    const ctrl = getFieldControls(form, fe.fieldName)[0];
                    if (ctrl) {
                        renderFieldError(ctrl, fe.message, { shake: true, announce: false });
                        matchedControls.push(ctrl);
                    }
                }
                if (matchedControls.length > 0) {
                    focusControl(matchedControls[0]);
                } else {
                    showToast(parsed.summary, 'error');
                }
                return;
            }

            if (data && typeof data.url === 'string' && data.url) {
                willNavigate = true;
                const dest = new URL(data.url, window.location.href);
                if (dest.href === window.location.href) {
                    window.location.reload();
                } else {
                    window.location.assign(dest.href);
                }
                return;
            }

            const tplName = res.headers.get('x-hydro-template') || '';
            const msg = tplName.includes('mail_sent')
                ? '验证邮件已发送，请查收邮箱'
                : '保存成功';
            showToast(msg, 'success');
            return;
        }

        const text = await res.text();
        const htmlErr = extractHtmlErrorText(text);
        if (!res.ok || htmlErr) {
            showToast(htmlErr || `请求失败（HTTP ${res.status}），请稍后重试`, 'error');
            return;
        }

        willNavigate = true;
        window.location.reload();
    } catch {
        showToast('网络请求失败，请检查网络连接后重试', 'error');
    } finally {
        submittingForms.delete(form);
        if (!willNavigate) {
            setSubmitButtonsBusy(form, submitter, false);
        }
    }
}

function enhanceForm(form: HTMLFormElement): void {
    if (!shouldGuardForm(form)) return;
    if (form.getAttribute(ENHANCED_FORM_ATTR) === '1') return;
    form.setAttribute(ENHANCED_FORM_ATTR, '1');
    form.setAttribute('novalidate', '');

    for (const el of Array.from(form.elements)) {
        if (isFormControl(el) && !el.hasAttribute('aria-invalid')) {
            el.setAttribute('aria-invalid', 'false');
        }
    }

    // 拦截登录弹窗/登录页在 user_verify.page.ts 完成 2FA/WebAuthn 校验后直接调用的 form.submit()
    if (form.querySelector('[name="login_submit"]')) {
        form.submit = () => {
            const submitter = lastSubmitterByForm.get(form)
                ?? form.querySelector<HTMLElement>('[name="login_submit"]');
            const issues = validateAndRenderForm(form, submitter, true);
            if (issues.length > 0) return;
            void submitFormViaAjax(form, submitter);
        };
    }
}

function enhanceFormsWithin(root: ParentNode): void {
    if (root instanceof HTMLFormElement) {
        enhanceForm(root);
    }
    if ('querySelectorAll' in root) {
        root.querySelectorAll<HTMLFormElement>('form').forEach((form) => enhanceForm(form));
    }
}

function bindGlobalListeners(): void {
    if (listenersBound) return;
    listenersBound = true;

    document.addEventListener('focusin', (ev) => {
        const target = ev.target as Element | null;
        if (!isFormControl(target)) return;
        if (target.form) enhanceForm(target.form);
    }, true);

    document.addEventListener('blur', (ev) => {
        const target = ev.target as Element | null;
        if (!isFormControl(target) || !touchedControls.has(target)) return;
        validateSingleFieldInForm(target, true);
    }, true);

    document.addEventListener('change', (ev) => {
        const target = ev.target as Element | null;
        if (!isFormControl(target)) return;
        touchedControls.add(target);
        validateSingleFieldInForm(target, true);
    }, true);

    document.addEventListener('input', (ev) => {
        const target = ev.target as Element | null;
        if (!isFormControl(target)) return;
        touchedControls.add(target);
        if (flaggedControls.has(target) || target.getAttribute('aria-invalid') === 'true') {
            validateSingleFieldInForm(target, false);
        }
    }, true);

    // 挂载在 document.body 冒泡阶段：
    // 晚于 problem_edit.page.jsx 在目标按钮上的同步逻辑，早于 $(document) 上 form.page.ts 的 5 秒节流锁。
    document.body.addEventListener('click', (ev) => {
        if (ev.defaultPrevented) return;
        const target = ev.target as HTMLElement | null;
        const submitter = target?.closest('button[type="submit"], input[type="submit"], button:not([type])') as HTMLElement | null;
        if (!submitter) return;
        if (submitter.hasAttribute('formnovalidate') || submitter.getAttribute('value') === 'delete') return;

        const form = (submitter as HTMLButtonElement).form;
        if (!form || !shouldGuardForm(form)) return;
        if (form.getAttribute('data-sitoj-submit') === 'native' && !form.hasAttribute('data-sitoj-validate')) return;

        enhanceForm(form);
        lastSubmitterByForm.set(form, submitter);

        const issues = validateAndRenderForm(form, submitter, true);
        if (issues.length > 0) {
            ev.preventDefault();
            ev.stopPropagation();
        }
    });

    document.body.addEventListener('submit', (ev) => {
        if (ev.defaultPrevented) return;
        const form = ev.target as HTMLFormElement | null;
        if (!form || form.tagName !== 'FORM' || !shouldGuardForm(form)) return;
        enhanceForm(form);

        const submitEvent = ev as SubmitEvent;
        const submitter = (submitEvent.submitter as HTMLElement | null)
            ?? lastSubmitterByForm.get(form)
            ?? null;
        if (submitter && (submitter.hasAttribute('formnovalidate') || submitter.getAttribute('value') === 'delete')) {
            return;
        }
        if (form.getAttribute('data-sitoj-submit') === 'native' && !form.hasAttribute('data-sitoj-validate')) {
            return;
        }

        const issues = validateAndRenderForm(form, submitter, true);
        if (issues.length > 0) {
            ev.preventDefault();
            return;
        }

        if (shouldSubmitViaAjax(form, submitter)) {
            ev.preventDefault();
            void submitFormViaAjax(form, submitter);
        }
    });
}

function bindDynamicFormObserver(): void {
    if (observerBound || typeof MutationObserver === 'undefined') return;
    observerBound = true;
    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            for (const node of Array.from(mutation.addedNodes)) {
                if (node.nodeType === 1) {
                    enhanceFormsWithin(node as Element);
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

export function initSitOjFormGuard(): void {
    if (typeof document === 'undefined' || !document.body) return;
    const win = window as unknown as {
        SitOjFormGuard?: {
            triggerShake: typeof triggerShake;
            showToast: typeof showToast;
        };
    };
    win.SitOjFormGuard = { triggerShake, showToast };
    bindGlobalListeners();
    bindDynamicFormObserver();
    enhanceFormsWithin(document);
}
