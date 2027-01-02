import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { authorSession, authorTarget, composeSample, comparisons, configYaml, nextCase, readLimits, splitSample } from '../../src/sitoj-theme/lib/author-core.ts';

test('author limits round-trip with testlib checker names and Hydro units', () => {
    for (const mode of Object.keys(comparisons)) {
        assert.deepEqual(readLimits(configYaml('500', 512, mode)), { ms: 500, mb: 512, mode });
    }
    assert.match(configYaml(1500, 128, 'rcmp6'), /checker_type: testlib\nchecker: rcmp6/);
    assert.deepEqual(readLimits('time: 1.5s\nmemory: 1g\n'), { ms: 1500, mb: 1024, mode: 'default' });
    assert.deepEqual(readLimits(''), { ms: 1000, mb: 256, mode: 'default' });
});

test('reject injected values and preserve advanced configurations', () => {
    for (const n of [null, false, {}, [], '0', '01', '2.5', '1\ntype: remote_judge', '1e2', 60001, Infinity]) {
        assert.throws(() => configYaml(n, 128, 'default'));
        assert.throws(() => configYaml(1000, n, 'default'));
    }
    assert.throws(() => configYaml(1, 4097, 'strict'));
    for (const checker of ['constructor', 'toString', 'rcmp6\nchecker: other', 'other']) {
        assert.throws(() => configYaml(1, 256, checker));
    }
    for (const yaml of ['subtasks:\n  - score: 100', 'checker_type: testlib\nchecker: own.cpp',
        'time: 1s\ntime: 2s', 'time: ~', 'memory: 8g', 'memory: 32b', 'type: interactive']) assert.equal(readLimits(yaml), null);
});

test('edit reuses a trailing sample and leaves more complex statements intact', () => {
    const block = '\n\n## 样例\n\n```input1\na\n```\n\n```output1\nb\n```';
    assert.deepEqual(splitSample('描述' + block), { content: '描述', input: 'a', output: 'b', raw: block });
    assert.equal(splitSample('描述' + block + block).content, '描述' + block + block);
    assert.equal(nextCase(['1.in', '3.ans', '2.out']), 4);
});

test('retry changes from create to edit before the first upload and never disables fields', () => {
    const origin = 'https://localhost';
    const first = authorTarget('/d/x/p/P100/files', origin);
    assert.equal(first.edit, origin + '/d/x/p/P100/edit');
    const second = authorTarget(first.files, origin, 93);
    assert.equal(second.submit, origin + '/d/x/p/93/submit');
    assert.equal(second.config, origin + '/d/x/p/93/config?classic=1');
    assert.throws(() => authorTarget('//bad.test/p/1/files', origin));
    const js = readFileSync('src/sitoj-theme/frontend/author.ts', 'utf8');
    assert.ok(js.indexOf('await session.save(') < js.indexOf('await post(target.files, upload'));
    assert.match(js, /finally \{[\s\S]*?busy = false;[\s\S]*?b.disabled = false/);
    assert.doesNotMatch(js, /field\([^)]*\)\.disabled|setAttribute\('disabled'|innerHTML/);
    assert.match(js, /hidden: field\('hidden'\).checked \? 'on' : 'off'/);
});

test('failed lookup and repeated validation reuse the first creation, even after renumbering', async () => {
    const session = authorSession('https://localhost');
    const posts: string[] = [];
    const save = (id: number) => session.save('/problem/create', async url => {
        posts.push(url);
        return { url: '/d/x/p/P100/files' };
    }, async () => id, () => {});
    await assert.rejects(save(0));
    assert.equal(session.target?.edit, 'https://localhost/d/x/p/P100/edit');
    await save(22);
    await save(22);
    assert.deepEqual(posts, ['/problem/create', 'https://localhost/d/x/p/22/edit', 'https://localhost/d/x/p/22/edit']);
    assert.equal(session.target?.files, 'https://localhost/d/x/p/22/files');
});
test('unchanged sample fences, explicit empty values and significant whitespace round-trip', () => {
    for (const [input, output] of [['', ''], ['', '42  '], ['42', ''], ['\n  x  \n', ' y \n\n']]) {
        const raw = '\n\n### 样例\n\n```input23\n' + (input ? input + '\n' : '') + '```\n\n```output23\n'
            + (output ? output + '\n' : '') + '```\n';
        const source = '题面' + raw.replaceAll('\n', '\r\n');
        const sample = splitSample(source);
        assert.deepEqual([sample.input, sample.output], [input, output]);
        assert.equal(composeSample(sample, sample.content, input, output, true), source);
        assert.equal(composeSample(sample, sample.content, input, output, false), '题面');
        const created = splitSample(composeSample(splitSample('新题'), '新题', input, output, true));
        assert.ok(created.raw);
        assert.deepEqual([created.input, created.output], [input, output]);
    }
});
