import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    canStartAuthor, caseIssue, inspectArchive, matchesSnapshot, pendingRemovals, updateSnapshot, validateNames,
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
    assert.ok(source.indexOf('before.issue') < source.indexOf('await session.save'));
    assert.ok(source.indexOf('actual.issue') < source.indexOf('post(target.submit'));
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
    assert.ok(matchesSnapshot(rolledBack, a));
    assert.ok(!matchesSnapshot(a, { ...a, files: [{ ...a.files[0], etag: 'unexpected' }] }));
    const js = read('frontend/author.ts');
    assert.match(js, /form.addEventListener\('click'[\s\S]*?capture: true/);
    assert.match(js, /version !== revision \|\| discarded.size/);
    assert.match(js, /await post\(target.files, upload[^\n]+\n\s*saved = updateSnapshot/);
    assert.match(js, /if \(syncing && session.target\)[\s\S]*reconcile\(await plan\(\)\)/);
    assert.match(js, /!matchesSnapshot\(expected, actual\)[\s\S]*post\(target.submit/);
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
