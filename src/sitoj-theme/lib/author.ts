import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { type Context, Handler, OplogModel, PERM, PRIV, ProblemModel, SettingModel, StorageModel, ValidationError, Zip } from 'hydrooj';
import { comparisons, configYaml, readLimits, splitSample } from './author-core';
import { scopeFor } from './sharing';

export class StatementPreviewHandler extends Handler {
    async post() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (!this.user.hasPerm(PERM.PERM_EDIT_PROBLEM) && !this.user.hasPerm(PERM.PERM_EDIT_PROBLEM_SELF)) {
            this.checkPerm(PERM.PERM_CREATE_PROBLEM);
        }
        await this.limitRate('sitoj_statement_preview', 60, 60, String(this.user._id));
        const { statement } = this.request.body;
        if (typeof statement !== 'string' || !statement.trim() || statement.length > 1024 * 1024) {
            throw new ValidationError('content');
        }
        this.response.body = { html: await this.renderHTML('partials/sj_statement.html', { statement }) };
    }
}

// Reuse Hydro's native editor, upload/delete operations and submission routes.
// Their prepare/post permission checks and Handler.init CSRF checks still run.
export function installAuthorHooks(ctx: Context) {
    ctx.on('handler/before', async (h: Handler) => {
        if (h.request.method !== 'post' || h.request.body?.sjAuthor !== '1') return;
        h.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (h.request.headers['x-sitoj-author'] !== '1') throw new ValidationError('request');
        await h.limitRate('sitoj_author', 60, 240, String(h.user._id));
    });
    ctx.on('handler/before-operation/ProblemFiles', async (h: Handler) => {
        const { sjAuthor, operation, filename } = h.request.body;
        if (sjAuthor !== '1' || operation !== 'upload_file') return;
        const file = h.request.files.file;
        if (!file || typeof filename !== 'string') throw new ValidationError('filename');
        if (/^config\.ya?ml$/i.test(filename)) {
            if (file.size > 256) throw new ValidationError('config');
            const yaml = await readFile(file.filepath, 'utf8');
            const limits = readLimits(yaml);
            if (!limits || configYaml(limits.ms, limits.mb, limits.mode) !== yaml) throw new ValidationError('config');
        } else if (filename.endsWith('.zip')) {
            // Inspect names before the native uploader expands anything. In particular,
            // an archive must never replace an existing custom judge configuration.
            const zip = new Zip.ZipReader(new Zip.BlobReader(await openAsBlob(file.filepath)));
            try {
                const files = (await zip.getEntries()).filter(item => !item.directory);
                if (!files.length || files.some(item => !/^[^/\\]+\.(in|out|ans)$/i.test(item.filename))) {
                    throw new ValidationError('zip');
                }
            } finally { await zip.close(); }
        } else if (!/^[^/\\]+\.(in|out|ans)$/i.test(filename)) throw new ValidationError('filename');
    });
    // Read a single small text file on demand. Never embed private test data in UiContext.
    ctx.on('handler/after/ProblemFiles#get', async (h: Handler) => {
        const name = h.request.query.sjCase;
        if (!h.request.json || typeof name !== 'string' || h.request.query.classic === '1') return;
        const { pdoc: p, tdoc } = h.response.body;
        h.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (!p || tdoc || p.reference || !/^[^/\\]+\.(in|out|ans)$/i.test(name)
            || !p.data?.some(f => f.name === name && f.size <= 65536)) throw new ValidationError('filename');
        if (!h.user.own(p, PERM.PERM_EDIT_PROBLEM_SELF)) h.checkPerm(PERM.PERM_EDIT_PROBLEM);
        if (!h.user.own(p) && !h.user.hasPriv(PRIV.PRIV_READ_PROBLEM_DATA)) h.checkPerm(PERM.PERM_READ_PROBLEM_DATA);
        await h.limitRate('sitoj_case', 60, 100, String(h.user._id));
        const target = 'problem/' + p.domainId + '/' + p.docId + '/testdata/' + name;
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of await StorageModel.get(target)) {
            size += chunk.length;
            if (size > 65536) throw new ValidationError('size');
            chunks.push(Buffer.from(chunk));
        }
        await OplogModel.log(h, 'download.problem.single', { target, size });
        h.response.body = { text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
    });
}

export async function authoringPage(h: Handler) {
    const d = h.response.body;
    const p = d.pdoc;
    if (h.request.query.advanced === '1' || p?.reference) return;
    const statements = JSON.parse(d.statementsJSON || '[]');
    // Keep the full Hydro statement editor for multilingual, PDF and HTML problems.
    if (statements.length > 1 || statements.some(s => s.file || !s.name?.endsWith('.md'))) return;
    const entry = statements[0];
    const sample = splitSample(entry?.content || '');
    const raw = p && await ProblemModel.get(h.domain._id, p.docId, ['config'], true);
    const configs = (p?.data || []).filter(f => /^config\.(ini|ya?ml)$/i.test(f.name));
    const custom = (p && !raw) || configs.length > 1 || configs.some(f => !/^config\.ya?ml$/.test(f.name));
    const limits = custom ? null : readLimits(String(raw?.config ?? ''));
    const allowed = p?.config?.langs || h.domain.langs?.split(',').map(v => v.trim()).filter(Boolean);
    const labels = SettingModel.langs;
    const langs = Object.keys(labels).filter(id => !id.startsWith('_') && !labels[id].isBinary && !labels[id].disabled
        && !labels[id].remote && (allowed ? allowed.includes(id) : !labels[id].hidden))
        .map(id => ({ id, label: labels[id].display || id }));
    h.UiContext.sit.author = undefined;
    h.UiContext.sit.authoring = {
        preview: h.url('sitoj_preview'),
        entry: entry && { ...entry, content: undefined }, scope: scopeFor(h).label,
        files: p ? h.url('problem_files', { pid: p.docId }) : '',
        existing: (p?.data || []).map(({ name, size }) => ({ name, size })),
        read: !p || h.user.own(p) || h.user.hasPriv(PRIV.PRIV_READ_PROBLEM_DATA) || h.user.hasPerm(PERM.PERM_READ_PROBLEM_DATA),
        assign: h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) ? h.url('homework_create') : '',
    };
    Object.assign(d, {
        page_name: p ? 'sitoj_problem_edit' : 'sitoj_problem_create', bodyText: sample.content, sample, limits, comparisons,
        canSubmit: !!langs.length && h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM),
        langs, initialLang: langs.find(l => l.id === h.user.codeLang)?.id || langs[0]?.id,
        configLink: p && h.url('problem_config', { pid: p.docId, query: { classic: 1 } }),
        advanced: h.url(p ? 'problem_edit' : 'problem_create', { ...(p ? { pid: p.docId } : {}), query: { classic: 1 } }),
    });
    h.response.template = 'sitoj_author.html';
}
