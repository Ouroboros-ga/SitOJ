import { element, link } from './dom';
import { parsePrefillParams } from './ux-helpers-core';

// Hydro still serves its native creation page from /home/domain/create.
function enhanceDomainCreatePage() {
    const host = document.querySelector<HTMLElement>('.main .section__body');
    if (!host || host.querySelector('[data-team-wizard]')) return;
    const box = element('div', '', 'sj sj-notice');
    box.dataset.teamWizard = '1';
    const row = element('div', '', 'sj-line');
    row.append(element('span', '按团队类型设置成员权限和邀请码'),
        link('使用创建向导', '/team/create', 'sj-btn'));
    box.append(row);
    host.prepend(box);
}

// Preserve incoming selection links if the native form is used. Modern
// publication pages resolve these tokens and their source teams server-side.
function prefillNativeEvent() {
    if (document.querySelector('.sj-publish')) return;
    const data = parsePrefillParams(location.search);
    const form = document.querySelector<HTMLInputElement>('form [name=pids]')?.form;
    if (!data || !form || form.dataset.sjPrefilled) return;
    form.dataset.sjPrefilled = '1';
    for (const key of ['pids', 'title'] as const) {
        const input = form.elements.namedItem(key) as HTMLInputElement | null;
        if (!input || input.value.trim() || !data[key]) continue;
        input.value = data[key];
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

export function initSitOjUxHelper() {
    if (typeof document === 'undefined' || !document.body) return;
    const page = document.documentElement.dataset.page;
    if (page === 'domain_create' || page === 'home_domain_create') enhanceDomainCreatePage();
    if (page === 'contest_create' || page === 'homework_create') prefillNativeEvent();
}
