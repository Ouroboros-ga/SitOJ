import { rateLimitHint } from './form-rules';

export async function request(url: string, init: RequestInit = {}, hint = '请求未完成，请检查提交记录和题目要求。') {
    const dest = new URL(url, location.origin);
    if (dest.origin !== location.origin) throw new Error('请从当前团队重新进入题目。');
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    const response = await fetch(dest, {
        ...init, headers, cache: 'no-store',
        signal: init.signal ?? (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(18000) : undefined),
    });
    if (response.status === 401 || response.redirected) throw new Error('请重新登录后再试。');
    const data = response.status === 429 ? {} : await response.json();
    if (!response.ok || data.error) {
        const limit = rateLimitHint(response.status, data?.error);
        if (limit) throw new Error(limit);
        if (response.status === 403) throw new Error('暂无访问权限，请核对团队和开放时间。');
        const message = data.error?.message;
        throw new Error(typeof message === 'string' && /[\u4e00-\u9fa5]/.test(message)
            ? message : hint);
    }
    return data;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className = '') {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = className;
    return el;
}
export function link(text: string, href: string, className = '') {
    const a = element('a', text, className);
    a.href = href;
    return a;
}
export function explain(error: unknown, hint: string) {
    return error instanceof Error && error.constructor === Error ? error.message : hint;
}
