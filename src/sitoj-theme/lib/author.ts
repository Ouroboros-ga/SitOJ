import { createRequire } from 'node:module';
import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { type Context, Handler, OplogModel, PERM, PRIV, ProblemModel, SettingModel, StorageModel, Types, ValidationError, Zip } from 'hydrooj';
import { comparisons, configYaml, readLimits, splitSample } from './author-core';
import { canStartAuthor, caseIssue, type DataFile, inspectArchive, updateSnapshot, validateNames, zipLimits } from './author-data';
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

// Resolve the same judge matcher and filename normalizer as the installed server.
const hydroRequire = createRequire(require.resolve('hydrooj/package.json'));
const { readSubtasksFromFiles } = hydroRequire('@hydrooj/common');
const { load } = hydroRequire('js-yaml');
const sanitize = hydroRequire('sanitize-filename');

function canCreateAndEdit(h: Handler) {
    return canStartAuthor(h.user.hasPerm(PERM.PERM_VIEW_PROBLEM), h.user.hasPerm(PERM.PERM_EDIT_PROBLEM_SELF),
        h.user.hasPerm(PERM.PERM_EDIT_PROBLEM));
}

async function archiveFiles(file: { filepath: string; size: number }, manual: string[]) {
    if (file.size > zipLimits.bytes) throw new Error('ZIP 文件不能超过 128 MB。');
    const zip = new Zip.ZipReader(new Zip.BlobReader(await openAsBlob(file.filepath)));
    try {
        return await inspectArchive(zip.getEntriesGenerator(), manual, sanitize);
    } finally { await zip.close(); }
}

function namesFrom(value: string): string[] {
    const names = JSON.parse(value || '[]');
    if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) throw new Error('请检查测试文件清单。');
    return names;
}

function checkCases(files: DataFile[], config: string) {
    const names = files.map(f => f.name);
    const cfg = load(config || '{}') || {};
    const explicit = cfg.cases?.length ? cfg.cases : (cfg.subtasks || []).flatMap(s => s.cases || []);
    const cases = explicit.length ? explicit : readSubtasksFromFiles(names, cfg).flatMap(s => s.cases);
    return { issue: caseIssue(names, cases, !explicit.length), count: cases.length };
}

// Read-only planning request. Repeat it without pending changes to verify the
// persisted inventory before submission and to recover from partial writes.
class AuthorPlanHandler extends Handler {
    async post() {
        const { sjAuthor, id, manual, deleted } = this.request.body;
        if (sjAuthor !== '1' || typeof id !== 'string') throw new ValidationError('request');
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        this.checkPerm(PERM.PERM_VIEW_PROBLEM);
        await this.limitRate('sitoj_author_plan', 60, 45, String(this.user._id));
        const p = id ? await ProblemModel.get(this.domain._id, id, ProblemModel.PROJECTION_PUBLIC, true) : null;
        if (id) {
            if (!p || p.reference || !ProblemModel.canViewBy(p, this.user)) throw new ValidationError('pid');
            if (!this.user.own(p, PERM.PERM_EDIT_PROBLEM_SELF)) this.checkPerm(PERM.PERM_EDIT_PROBLEM);
        } else {
            this.checkPerm(PERM.PERM_CREATE_PROBLEM);
            if (!canCreateAndEdit(this)) throw new ValidationError('permission');
        }
        const files = (p?.data || []).map(({ name, size, etag }) => ({ name, size, etag }));
        const config = String(p?.config || '');
        const limits = basicLimits(files, config);
        const yaml = !limits ? null : files.some(f => /^config\.ya?ml$/.test(f.name))
            ? configYaml(limits.ms, limits.mb, limits.mode) : '';
        try {
            const added = namesFrom(manual);
            validateNames(added, sanitize);
            if (added.some(n => !Types.Filename[1](n) || Types.Filename[0](n) !== n)) throw new Error('请检查文件名中的特殊字符。');
            const removed = namesFrom(deleted);
            const zip = this.request.files?.file;
            const archive = zip ? await archiveFiles(zip, added) : [];
            const incoming = [...archive, ...added.map(name => ({ name, size: 0 }))];
            const overlap = incoming.find(f => removed.includes(f.name));
            if (overlap) throw new Error('不能同时上传和移除文件：' + overlap.name);
            const current = { files, yaml, count: 0 };
            const planned = updateSnapshot(current, incoming, removed);
            let result = { count: 0, issue: '请在原版高级配置中核对测试点。' };
            try {
                if (!files.some(f => /^config\.ini$/i.test(f.name))) result = checkCases(planned.files, config);
            } catch { /* Keep the file inventory available even for a malformed existing configuration. */ }
            this.response.body = { files, yaml, archive, docId: p?.docId, ...result };
        } catch (err) {
            const message = err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '无法读取 ZIP 或测试文件，请检查文件是否完整。';
            this.response.body = { error: { message } };
        }
    }
}

function basicLimits(files: { name: string }[], config: string) {
    const configs = files.filter(f => /^config\.(ini|ya?ml)$/i.test(f.name));
    return configs.length > 1 || configs.some(f => !/^config\.ya?ml$/.test(f.name)) ? null : readLimits(config);
}

// Reuse Hydro's native editor, upload/delete operations and submission routes.
// Their prepare/post permission checks and Handler.init CSRF checks still run.
export function installAuthorHooks(ctx: Context) {
    ctx.Route('sitoj_author_plan', '/problem/author-plan', AuthorPlanHandler);
    ctx.on('handler/before/ProblemCreate#post', async (h: Handler) => {
        if (h.request.body.sjAuthor === '1' && !canCreateAndEdit(h)) throw new ValidationError('permission');
    });
    ctx.on('handler/before', async (h: Handler) => {
        if (h.request.method !== 'post' || h.request.body?.sjAuthor !== '1') return;
        h.checkPriv(PRIV.PRIV_USER_PROFILE);
        if (h.request.headers['x-sitoj-author'] !== '1') throw new ValidationError('request');
        await h.limitRate('sitoj_author', 60, 240, String(h.user._id));
    });
    ctx.on('handler/before-operation/ProblemFiles', async (h: Handler) => {
        const { sjAuthor, operation, filename } = h.request.body;
        if (sjAuthor !== '1') return;
        if (operation === 'delete_files') return;
        if (operation !== 'upload_file' || h.request.body.type !== 'testdata') throw new ValidationError('operation');
        const file = h.request.files.file;
        if (!file || typeof filename !== 'string' || !Types.Filename[1](filename) || Types.Filename[0](filename) !== filename) throw new ValidationError('filename');
        if (/^config\.ya?ml$/i.test(filename)) {
            if (file.size > 256) throw new ValidationError('config');
            const yaml = await readFile(file.filepath, 'utf8');
            const limits = readLimits(yaml);
            if (!limits || configYaml(limits.ms, limits.mb, limits.mode) !== yaml) throw new ValidationError('config');
        } else if (filename.endsWith('.zip')) {
            try { await archiveFiles(file, namesFrom(h.request.body.manual)); }
            catch { throw new ValidationError('zip'); }
        } else {
            try { validateNames([filename], sanitize); }
            catch { throw new ValidationError('filename'); }
        }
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
    if (h.request.query.advanced === '1' || p?.reference || (!p && !canCreateAndEdit(h))) return;
    const statements = JSON.parse(d.statementsJSON || '[]');
    // Keep the full Hydro statement editor for multilingual, PDF and HTML problems.
    if (statements.length > 1 || statements.some(s => s.file || !s.name?.endsWith('.md'))) return;
    const entry = statements[0];
    const sample = splitSample(entry?.content || '');
    const raw = p && await ProblemModel.get(h.domain._id, p.docId, ['config'], true);
    const limits = p && !raw ? null : basicLimits(p?.data || [], String(raw?.config ?? ''));
    const allowed = p?.config?.langs || h.domain.langs?.split(',').map(v => v.trim()).filter(Boolean);
    const labels = SettingModel.langs;
    const langs = Object.keys(labels).filter(id => !id.startsWith('_') && !labels[id].isBinary && !labels[id].disabled
        && !labels[id].remote && (allowed ? allowed.includes(id) : !labels[id].hidden))
        .map(id => ({ id, label: labels[id].display || id }));
    h.UiContext.sit.author = undefined;
    h.UiContext.sit.authoring = {
        preview: h.url('sitoj_preview'), plan: h.url('sitoj_author_plan'),
        sample: { input: sample.input, output: sample.output, raw: sample.raw },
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
