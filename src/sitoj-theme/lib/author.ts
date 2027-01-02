import { createRequire } from 'node:module';
import { createHash, type Hash, randomUUID } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { type Context, Handler, OplogModel, PERM, PRIV, ProblemModel, SettingModel, StorageModel, Types, UserFacingError, ValidationError, Zip } from 'hydrooj';
import { comparisons, configYaml, readLimits, splitSample } from './author-core';
import { assertFileVersions, canStartAuthor, caseIssue, configStamp, type DataFile, exactFilename, inspectArchive, updateSnapshot, validateNames, zipLimits } from './author-data';
import { scopeFor } from './sharing';
import { cleanQuery } from './url-safe';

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

// Hydro converts before deleting, whereas its ZIP uploader only sanitizes.
// Accept a name only when both paths preserve its exact spelling.
function hydroFilename(name: string) {
    return exactFilename(name, Types.Filename, sanitize);
}

function inventory(data: { name: string; size: number; etag?: string; lastModified?: Date }[] = []): DataFile[] {
    return data.map(({ name, size, etag, lastModified }) => ({
        name, size, etag, lastModified: lastModified && new Date(lastModified).toISOString(),
    }));
}

function configuration(files: DataFile[], config: string) {
    const limits = basicLimits(files, config);
    return !limits ? null : files.some(f => /^config\.ya?ml$/.test(f.name))
        ? configYaml(limits.ms, limits.mb, limits.mode) : '';
}

async function digest(stream: AsyncIterable<Uint8Array>) {
    const hash = createHash('sha256');
    for await (const chunk of stream) hash.update(chunk);
    return hash.digest('hex');
}

function canCreateAndEdit(h: Handler) {
    return canStartAuthor(h.user.hasPerm(PERM.PERM_VIEW_PROBLEM), h.user.hasPerm(PERM.PERM_EDIT_PROBLEM_SELF),
        h.user.hasPerm(PERM.PERM_EDIT_PROBLEM));
}

async function archiveFiles(file: { filepath: string; size: number }, manual: string[], hashes?: Map<string, Hash>) {
    if (file.size > zipLimits.bytes) throw new Error('ZIP 文件不能超过 128 MB。');
    const zip = new Zip.ZipReader(new Zip.BlobReader(await openAsBlob(file.filepath)));
    try {
        return await inspectArchive(zip.getEntriesGenerator(), manual, hydroFilename, zipLimits, hashes && ((name, chunk) => {
            if (!hashes.has(name)) hashes.set(name, createHash('sha256'));
            hashes.get(name)!.update(chunk);
        }));
    } finally { await zip.close(); }
}

function namesFrom(value: string): string[] {
    const names = JSON.parse(value || '[]');
    if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) throw new Error('请检查测试文件清单。');
    return names;
}

function fileConflict(message: string) {
    const error = new UserFacingError();
    error.code = 409;
    error.msg = () => message;
    return error;
}

function verifyVersions(raw: unknown, current: DataFile[], names: string[]) {
    if (!names.length) return;
    let baseline: DataFile[];
    try {
        baseline = JSON.parse(typeof raw === 'string' ? raw : '');
        if (!Array.isArray(baseline) || baseline.some(f => !f || typeof f.name !== 'string'
            || !Number.isSafeInteger(f.size))) throw new Error();
    } catch { throw fileConflict('缺少测试文件版本，请先保留草稿并刷新页面。'); }
    try { assertFileVersions(baseline, current, names); }
    catch (err) { throw fileConflict((err as Error).message); }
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
        const files = inventory(p?.data);
        const config = String(p?.config || '');
        const yaml = configuration(files, config);
        try {
            const added = namesFrom(manual);
            validateNames(added, hydroFilename);
            const removed = namesFrom(deleted);
            validateNames(removed, hydroFilename);
            const zip = this.request.files?.file;
            const archive = zip ? await archiveFiles(zip, added) : [];
            const incoming = [...archive, ...added.map(name => ({ name, size: 0 }))];
            const overlap = incoming.find(f => removed.includes(f.name));
            if (overlap) throw new Error('不能同时上传和移除文件：' + overlap.name);
            const current = { files, yaml, count: 0 };
            verifyVersions(this.request.body.fileBase, files, [...removed, ...incoming.map(f => f.name)]);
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
    const writes = new WeakMap<Handler, Map<string, string>>();
    // Serialize the version check and native mutation across Hydro processes.
    // The unique document ID is the lease key. An expired lease can be replaced
    // after a crash, and a late cleanup cannot release its successor's lease.
    const leases = new WeakMap<Handler, () => Promise<unknown>>();
    const release = async (h: Handler) => {
        const unlock = leases.get(h);
        if (unlock) {
            leases.delete(h);
            await unlock();
        }
    };
    ctx.on('handler/error/ProblemFiles', release);
    ctx.on('handler/finish/ProblemFiles#post', release);
    const checkWrite = async (h: Handler, names: string[], config = false) => {
        const { pdoc } = h as Handler & { pdoc: any };
        const locks = ctx.db.collection('lock');
        const owner = { _id: pdoc._id, key: 'sitoj.author/' + pdoc._id, daemonId: randomUUID() };
        try {
            await locks.updateOne({ _id: owner._id, key: owner.key, lockAt: { $lt: new Date(Date.now() - 600000) } },
                { $set: { key: owner.key, daemonId: owner.daemonId, lockAt: new Date() } }, { upsert: true });
        } catch (err) {
            if (err.code !== 11000) throw err;
            throw fileConflict('有其他窗口正在保存这道题的测试数据，请稍后重试。');
        }
        leases.set(h, () => locks.deleteOne(owner));
        const current = await ProblemModel.get(h.domain._id, pdoc.docId, ['data', 'config'], true);
        if (!current) throw new ValidationError('pid');
        const files = inventory(current.data);
        verifyVersions(h.request.body.fileBase, files, names);
        if (config && configStamp({ files, yaml: configuration(files, String(current.config || '')) }) !== h.request.body.configBase) {
            throw fileConflict('其他窗口已修改评测配置，请先保留草稿并刷新页面核对。');
        }
    };
    ctx.on('handler/before-operation/ProblemFiles', async (h: Handler) => {
        const { sjAuthor, operation, filename } = h.request.body;
        if (sjAuthor !== '1') return;
        if (operation === 'delete_files') {
            const { files, type } = h.request.body;
            if (type !== 'testdata') throw new ValidationError('type');
            try { validateNames(Array.isArray(files) ? files : [files], hydroFilename); }
            catch { throw new ValidationError('files'); }
            await checkWrite(h, Array.isArray(files) ? files : [files]);
            return;
        }
        if (operation !== 'upload_file' || h.request.body.type !== 'testdata') throw new ValidationError('operation');
        const file = h.request.files.file;
        if (!file || typeof filename !== 'string' || hydroFilename(filename) !== filename) throw new ValidationError('filename');
        if (/^config\.ya?ml$/i.test(filename)) {
            if (file.size > 256) throw new ValidationError('config');
            const yaml = await readFile(file.filepath, 'utf8');
            const limits = readLimits(yaml);
            if (!limits || configYaml(limits.ms, limits.mb, limits.mode) !== yaml) throw new ValidationError('config');
        } else if (filename.endsWith('.zip')) {
            const hashes = new Map<string, Hash>();
            try { await archiveFiles(file, namesFrom(h.request.body.manual), hashes); }
            catch { throw new ValidationError('zip'); }
            await checkWrite(h, [...hashes.keys()]);
            writes.set(h, new Map(Array.from(hashes, ([name, hash]) => [name, hash.digest('hex')])));
            return;
        } else {
            try { validateNames([filename], hydroFilename); }
            catch { throw new ValidationError('filename'); }
        }
        const hash = await digest(createReadStream(file.filepath));
        await checkWrite(h, [filename], /^config\.ya?ml$/i.test(filename));
        writes.set(h, new Map([[filename, hash]]));
    });
    ctx.on('handler/after/ProblemFiles#post', async (h: Handler) => {
        const hashes = writes.get(h);
        if (!hashes) return;
        const { pdoc } = h as Handler & { pdoc: { docId: number } };
        const current = await ProblemModel.get(h.domain._id, pdoc.docId, ['data'], true);
        const uploaded = inventory(current?.data).filter(f => hashes.has(f.name));
        if (uploaded.length !== hashes.size) throw new ValidationError('files');
        // Local Hydro ETags identify storage objects, not content. Verify the
        // exact bytes once, then use the confirmed versions on subsequent reads.
        for (let i = 0; i < uploaded.length; i += 8) {
            await Promise.all(uploaded.slice(i, i + 8).map(async ({ name }) => {
                const path = 'problem/' + h.domain._id + '/' + pdoc.docId + '/testdata/' + name;
                if (await digest(await StorageModel.get(path)) !== hashes.get(name)) throw new ValidationError('files');
            }));
        }
        h.response.body = { sjUploaded: uploaded };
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
        const version = inventory(p.data).find(f => f.name === name);
        const latest = await ProblemModel.get(h.domain._id, p.docId, ['data'], true);
        if (!version || !latest) throw new ValidationError('filename');
        verifyVersions(JSON.stringify([version]), inventory(latest.data), [name]);
        h.response.body = { version, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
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
    const existing = inventory(p?.data);
    const limits = p && !raw ? null : basicLimits(existing, String(raw?.config ?? ''));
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
        existing, yaml: configuration(existing, String(raw?.config ?? '')),
        read: !p || h.user.own(p) || h.user.hasPriv(PRIV.PRIV_READ_PROBLEM_DATA) || h.user.hasPerm(PERM.PERM_READ_PROBLEM_DATA),
        assign: h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK) ? h.url('homework_create') : '',
    };
    Object.assign(d, {
        page_name: p ? 'sitoj_problem_edit' : 'sitoj_problem_create', bodyText: sample.content, sample, limits, comparisons,
        canSubmit: !!langs.length && h.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM),
        langs, initialLang: langs.find(l => l.id === h.user.codeLang)?.id || langs[0]?.id,
        configLink: p && h.url('problem_config', { pid: p.docId, query: cleanQuery({ classic: 1 }) }),
        advanced: h.url(p ? 'problem_edit' : 'problem_create', { ...(p ? { pid: p.docId } : {}), query: cleanQuery({ classic: 1 }) }),
    });
    h.response.template = 'sitoj_author.html';
}
