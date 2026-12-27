import { Handler, PERM, PRIV, SettingModel, ValidationError } from 'hydrooj';
import { scopeFor } from './sharing';

export class StatementPreviewHandler extends Handler {
    async post() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (!this.user.hasPerm(PERM.PERM_EDIT_PROBLEM) && !this.user.hasPerm(PERM.PERM_EDIT_PROBLEM_SELF)) {
            this.checkPerm(PERM.PERM_CREATE_PROBLEM);
        }
        const { statement } = this.request.body;
        if (typeof statement !== 'string' || !statement.trim() || statement.length > 1024 * 1024) {
            throw new ValidationError('content');
        }
        this.response.body = { html: await this.renderHTML('partials/sj_statement.html', { statement }) };
    }
}

export function authoringPage(h: Handler) {
    const d = h.response.body;
    const p = d.pdoc;
    if (h.request.query.advanced === '1' || p?.reference) return;
    const statements = JSON.parse(d.statementsJSON || '[]');
    // Keep the full Hydro statement editor for multilingual, PDF and HTML problems.
    if (statements.length > 1 || statements.some(s => s.file || !s.name?.endsWith('.md'))) return;
    const entry = statements[0];
    const labels = SettingModel.langs;
    const langs = Object.keys(labels).filter(id => !id.startsWith('_') && !labels[id].isBinary && !labels[id].disabled)
        .map(id => ({ id, label: labels[id].display || id }));
    h.UiContext.sit.author = undefined;
    h.UiContext.sit.authoring = {
        preview: h.url('sitoj_preview'),
        entry, editing: !!p, scope: scopeFor(h).label,
        assign: !p && h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) && h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM)
            && langs.length ? h.url('homework_create') : '',
    };
    Object.assign(d, {
        page_name: p ? 'sitoj_problem_edit' : 'sitoj_problem_create', bodyText: entry?.content || '',
        langs, initialLang: langs.find(l => l.id === h.user.codeLang)?.id || langs[0]?.id,
        filesLink: p && h.url('problem_files', { pid: p.docId }),
        advanced: h.url(p ? 'problem_edit' : 'problem_create', { ...(p ? { pid: p.docId } : {}), query: { advanced: 1 } }),
    });
    h.response.template = 'sitoj_author.html';
}
