import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    assertFileVersions, withDraftFiles, canStartAuthor, caseIssue, exactFilename, inspectArchive, saveTestData, matchesSnapshot, pendingRemovals, updateSnapshot, validateNames,
} from '../../src/sitoj-theme/lib/author-data.ts';

const read = (name: string) => readFileSync('src/sitoj-theme/' + name, 'utf8');
const pair = { input: '1.in', output: '1.out' };
const names = ['1.in', '1.out', 'config.yaml'];
test('all retained and incoming files must participate in the Hydro case projection', () => {
    assert.match(read('lib/author.ts'), /readSubtasksFromFiles\(names, cfg\)/);
    for (const extra of [['sample.in', 'sample.out'], ['2.in'], ['2.In', '2.Out'], ['1.ans']]) {
        const issue = caseIssue(names.concat(extra), [pair], true);
        for (const name of extra) assert.ok(issue.includes(name));
    }
    assert.equal(caseIssue(names, [pair], true), '');
    assert.match(caseIssue(names, [pair, { input: 'extra.in', output: '1.out' }], true), /extra\.in.*1\.out/);
    assert.equal(caseIssue(['sample.in', 'sample.ans'], [{ input: 'sample.in', output: 'sample.ans' }], false), '');
    assert.equal(caseIssue(['1.in'], [{ input: '1.in', output: '/dev/null' }], true), '');
    assert.match(caseIssue(names, [{ input: '1.in', output: 'missing.out' }], false), /missing\.out/);
    const source = read('frontend/author.ts');
    assert.ok(source.indexOf('await saveTestData') < source.indexOf('post(target.submit'));
});

test('configuration rollback, partial case writes and in-flight removals survive a failed request', () => {
    const a = { files: [{ name: 'config.yaml', size: 20, etag: 'v1' }], yaml: 'A', count: 0 };
    const b = updateSnapshot(a, [{ name: 'config.yaml', size: 20 }], [], 'B');
    assert.notEqual(b.yaml, a.yaml);
    assert.ok(!matchesSnapshot(b, a));
    const partial = updateSnapshot(b, [{ name: '1.in', size: 0 }]);
    assert.deepEqual(pendingRemovals(partial.files, new Set(['gone.in']), ['1.in', '1.out']), ['1.in']);
    assert.ok(!matchesSnapshot(b, partial));
    const rolledBack = updateSnapshot(partial, [{ name: 'config.yaml', size: 20 }], ['1.in'], 'A');
    assert.ok(!matchesSnapshot(rolledBack, a));
    assert.ok(matchesSnapshot(rolledBack, { ...a, files: [{ name: 'config.yaml', size: 20 }] }));
    assert.ok(!matchesSnapshot(a, { ...a, files: [{ ...a.files[0], etag: 'unexpected' }] }));
    const js = read('frontend/author.ts');
    assert.match(js, /form.addEventListener\('click'[\s\S]*?capture: true/);
    assert.match(js, /version !== revision \|\| discarded.size/);
    assert.match(js, /lockDeleting\(names\)[\s\S]*post\(target.files, remove[\s\S]*finally \{\s*lockDeleting\(\[\]\)/);
    assert.match(js, /if \(syncing && session.target\)[\s\S]*reconcile\(await plan\(\)\)/);
});

const sanitize = (name: string) => name.replace(/[?:]/g, '');
async function* archive(...items: [string, number, number?][]) {
    for (const [filename, uncompressedSize, actual = uncompressedSize] of items) {
        yield { filename, uncompressedSize, async getData(sink: WritableStream<Uint8Array>) {
            const writer = sink.getWriter();
            await writer.write(new Uint8Array(actual));
            await writer.close();
        } };
    }
}
test('ZIP validates original names, collisions and manual overrides before writing', async () => {
    for (const name of [' 1.in', '1.in ', 'a\n1.in', 'a\u00001.in', 'a?1.in', 'a:1.in', 'a/1.in', '..\\1.out', 'config.yaml']) {
        assert.throws(() => validateNames([name], sanitize));
    }
    await assert.rejects(inspectArchive(archive(['1.in', 1], ['1.IN', 0]), [], sanitize), /重名/);
    await assert.rejects(inspectArchive(archive(['1.in', 1]), ['1.in'], sanitize), /重名/);
    await assert.rejects(inspectArchive(archive(['1.in', 1], ['1.in', 1]), [], sanitize), /重名/);
    assert.deepEqual(await inspectArchive(archive(['1.in', 0], ['1.out', 1]), [], sanitize),
        [{ name: '1.in', size: 0 }, { name: '1.out', size: 1 }]);
});
test('ZIP caps entry count, declared and actual expanded bytes even for administrators', async () => {
    const limits = { files: 2, bytes: 10 };
    const check = (...args: Parameters<typeof archive>) => inspectArchive(archive(...args), [], sanitize, limits);
    await assert.rejects(check(['1.in', 0], ['1.out', 0], ['2.in', 0]), /数量/);
    await assert.rejects(check(['1.in', 8], ['1.out', 3]), /总大小/);
    await assert.rejects(check(['1.in', 8], ['1.out', 1, 3]), /总大小/);
    await assert.rejects(check(['1.in', 2, 1]), /不一致/);
    assert.doesNotMatch(read('lib/author.ts'), /PRIV_EDIT_SYSTEM/);
});
test('a create-only role uses the native editor and cannot start a multi-step save', () => {
    assert.equal(canStartAuthor(true, false, false), false);
    assert.equal(canStartAuthor(false, true, true), false);
    assert.equal(canStartAuthor(true, true, false), true);
    assert.equal(canStartAuthor(true, false, true), true);
    assert.match(read('lib/author.ts'), /handler\/before\/ProblemCreate#post[\s\S]*!canCreateAndEdit\(h\)/);
    assert.match(read('lib/author.ts'), /!p && !canCreateAndEdit\(h\)/);
});
test('ZIP, direct file names and deletions refuse Hydro-invalid and renamed filenames', async () => {
    const filename = (name: string) => exactFilename(name, [v => v.normalize('NFKC'), v => !v.includes('#')], sanitize);
    for (const name of ['1-a#.in', '2-Ａ.in']) {
        assert.throws(() => validateNames([name], filename), /文件名无效/);
        await assert.rejects(inspectArchive(archive([name, 1]), [], filename), /文件名无效/);
    }
    assert.equal(filename('2-A.in'), '2-A.in');
    const server = read('lib/author.ts');
    assert.match(server, /validateNames\(removed, hydroFilename\)/);
    assert.match(server, /delete_files[\s\S]*validateNames\(Array.isArray\(files\)[^\n]+hydroFilename/);
    assert.match(server, /inspectArchive\(zip.getEntriesGenerator\(\), manual, hydroFilename/);
});

const initial = { yaml: 'time: 1000ms', count: 2, files: [
    { name: 'config.yaml', size: 12, etag: 'v1' }, { name: '2.in', size: 3, etag: 'in1' },
    { name: '2.out', size: 2, etag: 'out1' },
] };
function workflow(overrides = {}) {
    const log: string[] = [];
    const options = {
        yaml: initial.yaml, deleted: [] as string[], uploads: [] as any[], check: false,
        unchanged() {}, committed() { log.push('commit'); },
        async save() { log.push('save'); return 'target'; },
        async upload() { log.push('upload'); return []; },
        async remove() { log.push('delete'); },
        async read() { log.push('read'); return initial; },
        ...overrides,
    };
    return { options, log };
}

test('ordinary save rejects a deletion-only orphan before writing and a post-write conflict before success', async () => {
    const { log, options } = workflow({ deleted: ['2.out'] });
    await assert.rejects(saveTestData(initial, { ...initial, issue: '未配对 2.in' }, options), /2.in/);
    assert.deepEqual(log, []);
    const ordinary = workflow({ read: async () => ({ ...initial, issue: '输出冲突 2.ans' }) });
    await assert.rejects(saveTestData(initial, initial, ordinary.options), /2.ans/);
    assert.deepEqual(ordinary.log, ['save']);
});

test('a stale configuration never overwrites a newer one even on a statement-only save', async () => {
    for (const check of [false, true]) {
        const { log, options } = workflow({ check });
        await assert.rejects(saveTestData(initial, { ...initial, yaml: 'time: 2000ms' }, options), /其他窗口/);
        const drift = updateSnapshot(initial, [{ ...initial.files[0], etag: 'v2' }]);
        await assert.rejects(saveTestData(initial, drift, options), /其他窗口/);
        assert.deepEqual(log, []);
    }
});

test('upload receipts detect same-size replacements and missing versions for single files and archives', async () => {
    const incoming = [{ name: '2.in', size: 3 }, { name: '2.out', size: 2 }];
    for (const [name, entries] of [['2.in', incoming.slice(0, 1)], ['pair.zip', incoming]] as const) {
        const uploads = [{ file: new File(['abc'], name), entries }];
        const receipt = entries.map(f => ({ ...f, etag: 'accepted', lastModified: 't1' }));
        for (const changes of [{ etag: 'changed' }, { lastModified: 't2' }]) {
            const read = async () => updateSnapshot(initial, receipt.map(f => ({ ...f, ...changes })));
            const { options } = workflow({ uploads, upload: async () => receipt, read });
            await assert.rejects(saveTestData(initial, initial, options), /已变化/);
        }
        const missing = workflow({ uploads, upload: async () => entries });
        await assert.rejects(saveTestData(initial, initial, missing.options), /版本/);
        const ok = workflow({ uploads, upload: async () => receipt, read: async () => updateSnapshot(initial, receipt) });
        const { actual } = await saveTestData(initial, initial, ok.options);
        assert.equal(actual.files.find(f => f.name === '2.in')?.etag, 'accepted');
    }
});

test('successful configuration write becomes the retry baseline even if a later deletion fails', async () => {
    let baseline = initial;
    const config = { name: 'config.yaml', size: 12, etag: 'v2' };
    const { options } = workflow({
        yaml: 'time: 2000ms', uploads: [{ file: new File([], config.name), entries: [config], config: true }],
        deleted: ['2.in', '2.out'], upload: async () => [config], committed: state => { baseline = state; },
        remove: async () => { throw new Error('删除失败'); },
    });
    await assert.rejects(saveTestData(initial, initial, options), /删除失败/);
    assert.equal(baseline.yaml, 'time: 2000ms');
    assert.equal(baseline.files[0].etag, 'v2');
    const retry = workflow({
        uploads: [{ file: new File([], config.name), entries: [config], config: true }],
        upload: async () => [initial.files[0]],
    });
    const { actual } = await saveTestData(baseline, baseline, retry.options);
    assert.equal(actual.yaml, initial.yaml);
});
test('same-length replacements block direct uploads, ZIP and deletes before any write', async () => {
    const entries = [{ name: '2.in', size: 3 }];
    const newer = updateSnapshot(initial, [{ ...initial.files[1], etag: 'in2' }]);
    for (const mutation of [
        { deleted: ['2.in', '2.out'] },
        { uploads: [{ file: new File(['abc'], '2.in'), entries }] },
        { uploads: [{ file: new File([], 'pair.zip'), entries: [...entries, initial.files[2]] }] },
    ]) {
        const { options, log } = workflow(mutation);
        await assert.rejects(saveTestData(initial, newer, options), /其他窗口.*2\.in.*草稿/);
        assert.deepEqual(log, []);
    }
    assert.throws(() => assertFileVersions(initial.files, [{ ...initial.files[1], lastModified: 'later' }], ['2.in']));
    assert.throws(() => assertFileVersions([], newer.files, ['2.in']));
    assert.throws(() => assertFileVersions(initial.files, [], ['2.in']));
    assert.doesNotThrow(() => assertFileVersions(initial.files, newer.files, ['2.out']));
    const remaining = withDraftFiles([], initial.files, new Set(['2.in']));
    assert.deepEqual(remaining, [initial.files[1]]);
});

test('size alone cannot authorize an overwrite, but an unchanged modification stamp can', () => {
    const legacy = [{ name: '2.in', size: 3 }];
    const stamped = [{ ...legacy[0], lastModified: '2026-01-01T12:30:00.123Z' }];
    assert.throws(() => assertFileVersions(legacy, legacy, ['2.in']), /无法确认.*2\.in/);
    assert.doesNotThrow(() => assertFileVersions(stamped, stamped, ['2.in']));
    assert.doesNotThrow(() => assertFileVersions(legacy, legacy, []));
});

test('a change between preflight and upload or deletion still conflicts against the original baseline', async () => {
    for (const deleting of [false, true]) {
        let writes = 0;
        const newer = updateSnapshot(initial, [{ ...initial.files[1], etag: 'in2' }]);
        const mutate = (names: string[], fileBase: string) => {
            assertFileVersions(JSON.parse(fileBase), newer.files, names);
            writes++;
        };
        const { options } = workflow(deleting ? {
            deleted: ['2.in', '2.out'], remove: async (_, names, base) => mutate(names, base),
        } : {
            uploads: [{ file: new File(['abc'], '2.in'), entries: [initial.files[1]] }],
            upload: async (_, file, index, base) => mutate([file.name], base),
        });
        await assert.rejects(saveTestData(initial, initial, options), /其他窗口.*2\.in/);
        assert.equal(writes, 0);
    }
});

test('unrelated saves do not adopt a new version under an open text editor', async () => {
    let baseline = initial;
    const newer = updateSnapshot(initial, [{ ...initial.files[1], etag: 'in2' }]);
    const { options } = workflow({ read: async () => newer, committed: state => { baseline = state; } });
    await saveTestData(baseline, newer, options);
    assert.equal(baseline.files[1].etag, 'in1');
    assert.throws(() => assertFileVersions(baseline.files, newer.files, ['2.in']));
});

test('legacy INI statements save without changing assessment data, while data edits and judging stay guarded', async () => {
    const legacy = { files: [{ name: 'config.ini', size: 99, etag: 'ini' }, initial.files[1]],
        count: 0, yaml: null, issue: '请在原版高级配置中核对测试点。' };
    const { log, options } = workflow({ yaml: null, read: async () => legacy });
    await saveTestData(legacy, legacy, options);
    assert.deepEqual(log, ['save']);
    for (const changes of [{ check: true }, { deleted: ['2.in'] }, { yaml: 'time: 2s' }]) {
        await assert.rejects(saveTestData(legacy, legacy, { ...options, ...changes }), /原版高级配置/);
    }
    assert.deepEqual(log, ['save']);
});
