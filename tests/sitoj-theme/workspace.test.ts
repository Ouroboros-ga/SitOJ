import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    beginnerDiagnosis,
    compareOutputs,
    extractSamples,
    formatFileSize,
    formatMemoryKb,
    formatTimeMs,
    isNormalPretestVerdict,
    normalizeWsBase,
    parseCompileErrorLines,
    resolveProblemStatement,
    rewriteProblemFileLinks,
} from '../../src/sitoj-theme/lib/workspace-core';
import {
    commentPrefixForLang,
    detectHighlightLang,
    highlightCode,
} from '../../src/sitoj-theme/lib/code-highlight';
import { watchRecordLive, type WatchSocketLike } from '../../src/sitoj-theme/frontend/judge';
import { computeLineStart } from '../../src/sitoj-theme/frontend/code-editor';

const testDir = dirname(fileURLToPath(import.meta.url));
const themeDir = resolve(testDir, '../../src/sitoj-theme');

test('resolveProblemStatement handles plain markdown, multilingual JSON, and PDF/file fallback', () => {
    const plain = resolveProblemStatement('# A + B\n输入两个整数');
    assert.equal(plain.fallbackToClassic, false);
    assert.equal(plain.markdown, '# A + B\n输入两个整数');

    const multi = resolveProblemStatement(JSON.stringify({ en: '# English', zh: '# 中文题面' }), 'zh_CN');
    assert.equal(multi.fallbackToClassic, false);
    assert.equal(multi.lang, 'zh');
    assert.equal(multi.markdown, '# 中文题面');
    assert.deepEqual(multi.langs, ['en', 'zh']);

    const enChosen = resolveProblemStatement(JSON.stringify({ en: '# English', zh: '# 中文题面' }), 'en');
    assert.equal(enChosen.lang, 'en');
    assert.equal(enChosen.markdown, '# English');

    const pdf = resolveProblemStatement('file://statement.pdf');
    assert.equal(pdf.fallbackToClassic, true);

    const fileObj = resolveProblemStatement(JSON.stringify({ zh: { file: 'statement.pdf' } }));
    assert.equal(fileObj.fallbackToClassic, true);
});

test('extractSamples extracts multiple numbered samples, bare samples, and tilde fences', () => {
    const md = [
        '## 样例',
        '```input1',
        '1 2',
        '```',
        '```output1',
        '3',
        '```',
        '~~~input2',
        '10 20',
        '30 40',
        '~~~',
        '~~~output2',
        '30',
        '70',
        '~~~',
    ].join('\r\n');

    const samples = extractSamples(md);
    assert.equal(samples.length, 2);
    assert.deepEqual(samples[0], { id: '1', label: '样例 1', input: '1 2', output: '3' });
    assert.deepEqual(samples[1], { id: '2', label: '样例 2', input: '10 20\n30 40', output: '30\n70' });

    const bare = extractSamples('```input\n5\n```\n```output\n25\n```\n```input\n6\n```\n```output\n36\n```');
    assert.equal(bare.length, 2);
    assert.equal(bare[0].input, '5');
    assert.equal(bare[1].output, '36');
});

test('compareOutputs distinguishes exact match, whitespace-only diff, and content diff', () => {
    const exact = compareOutputs('1 2\n3 4\n', '1 2\r\n3 4\r\n');
    assert.equal(exact.status, 'exact');
    assert.equal(exact.diffCount, 0);
    assert.equal(exact.lines.every((l) => l.kind === 'same'), true);

    const ws = compareOutputs('hello\nworld', 'hello  \nworld');
    assert.equal(ws.status, 'whitespace');
    assert.equal(ws.diffCount, 1);
    assert.equal(ws.lines[0].kind, 'whitespace');
    assert.equal(ws.lines[1].kind, 'same');

    const diff = compareOutputs('10\n20\n30', '10\n21');
    assert.equal(diff.status, 'diff');
    assert.equal(diff.diffCount, 2);
    assert.equal(diff.lines[0].kind, 'same');
    assert.equal(diff.lines[1].kind, 'changed');
    assert.equal(diff.lines[2].kind, 'removed');

    const added = compareOutputs('ok', 'ok\nextra');
    assert.equal(added.status, 'diff');
    assert.equal(added.lines[1].kind, 'added');
});

test('parseCompileErrorLines parses GCC, Java, and Python error line numbers cleanly', () => {
    const cpp = parseCompileErrorLines([
        'foo.cpp: In function \'int main()\':',
        'foo.cpp:12:5: error: expected \';\' before \'return\'',
        'foo.cpp:8:9: warning: unused variable \'x\' [-Wunused-variable]',
        'foo.cpp:12:5: error: expected \';\' before \'return\'',
    ]);
    assert.equal(cpp.length, 2);
    assert.deepEqual(cpp[0], { line: 8, column: 9, severity: 'warning', message: 'unused variable \'x\' [-Wunused-variable]' });
    assert.deepEqual(cpp[1], { line: 12, column: 5, severity: 'error', message: 'expected \';\' before \'return\'' });

    const py = parseCompileErrorLines([
        '  File "main.py", line 7',
        '    if x == 1',
        '            ^',
        'SyntaxError: expected \':\'',
    ]);
    assert.equal(py.length, 1);
    assert.equal(py[0].line, 7);
    assert.equal(py[0].severity, 'error');
    assert.match(py[0].message, /SyntaxError/);

    const java = parseCompileErrorLines(['Main.java:19: error: cannot find symbol']);
    assert.equal(java.length, 1);
    assert.equal(java[0].line, 19);
});

test('beginnerDiagnosis returns concise actionable hints for key OJ verdicts', () => {
    assert.equal(beginnerDiagnosis(1).level, 'ok');
    assert.equal(beginnerDiagnosis(20).level, 'pending');

    const wa = beginnerDiagnosis(2, { failedCaseIndex: 3 });
    assert.equal(wa.level, 'error');
    assert.ok(wa.title.includes('第 3 个测试点'));
    assert.ok(wa.hints.length >= 2);

    const ce = beginnerDiagnosis(7, { compilerTexts: ['main.cpp:14:2: error: missing semicolon'] });
    assert.ok(ce.title.includes('第 14 行'));

    assert.equal(beginnerDiagnosis(3).level, 'warn');
    assert.equal(beginnerDiagnosis(4).level, 'warn');
    assert.equal(beginnerDiagnosis(6).level, 'error');
    assert.equal(formatTimeMs(125.6), '126 ms');
    assert.equal(formatMemoryKb(2048), '2.0 MiB');
    assert.equal(formatMemoryKb(512), '512 KiB');
});

test('highlightCode tokenizes C++ and Python safely while escaping HTML', () => {
    assert.equal(detectHighlightLang('cc.cc17'), 'cpp');
    assert.equal(detectHighlightLang('py.py3'), 'python');
    assert.equal(commentPrefixForLang('py.py3'), '#');
    assert.equal(commentPrefixForLang('cc.cc17'), '//');

    const cppHtml = highlightCode('#include <iostream>\nint main() { return 0; }', 'cc.cc17');
    assert.ok(cppHtml.includes('&lt;iostream&gt;'), 'must escape < and >');
    assert.ok(cppHtml.includes('sj-tok-pre'));
    assert.ok(cppHtml.includes('sj-tok-type'));
    assert.ok(cppHtml.includes('sj-tok-kw'));
    assert.ok(cppHtml.includes('sj-tok-num'));

    const pyHtml = highlightCode('def f(x):\n    # comment\n    return "hi" + str(x)', 'py.py3');
    assert.ok(pyHtml.includes('sj-tok-kw'));
    assert.ok(pyHtml.includes('sj-tok-com'));
    assert.ok(pyHtml.includes('sj-tok-str'));
});

test('server-rendered problem and record templates keep classic fallback and accessibility hooks', () => {
    const problemTpl = readFileSync(resolve(themeDir, 'templates/sitoj_problem.html'), 'utf-8');
    const recordTpl = readFileSync(resolve(themeDir, 'templates/sitoj_record.html'), 'utf-8');

    assert.ok(problemTpl.includes('data-sj-workspace'));
    assert.ok(problemTpl.includes('data-editor-box'));
    assert.ok(problemTpl.includes('data-sample-pills'));
    assert.ok(problemTpl.includes('data-sj-star='));
    assert.ok(problemTpl.includes('p.additionalFiles'));
    assert.ok(!problemTpl.includes('一键'), '模板文案不得出现用语规范禁词「一键」');
    assert.doesNotMatch(problemTpl, /\sdata-star[\s=>]/);

    assert.ok(recordTpl.includes('data-sitoj-record='));
    assert.ok(recordTpl.includes('data-copy-code'));
    assert.ok(recordTpl.includes('r.classicHref'));
    assert.ok(recordTpl.includes('r.diagnosis'));
});

test('problem statement rewrites file:// links, skips code fences, and falls back on embedded @[pdf]/@[html]', () => {
    assert.equal(resolveProblemStatement('题目说明\n@[pdf](file://desc.pdf)').fallbackToClassic, true);
    assert.equal(resolveProblemStatement('![ok](file://a.png)\n@[html](file://b.html)').fallbackToClassic, true);

    const md = [
        '![图示](file://fig1.png)',
        '[下载大样例](file://sample.zip)',
        '<img src="file://diagram.svg">',
        '```cpp',
        '// file://not-rewritten.png',
        '```',
    ].join('\n');
    const rewritten = rewriteProblemFileLinks(md, (f) => `/p/1001/file/${f}?type=additional_file`);
    assert.ok(rewritten.includes('![图示](/p/1001/file/fig1.png?type=additional_file)'));
    assert.ok(rewritten.includes('[下载大样例](/p/1001/file/sample.zip?type=additional_file)'));
    assert.ok(rewritten.includes('<img src="/p/1001/file/diagram.svg?type=additional_file">'));
    assert.ok(rewritten.includes('// file://not-rewritten.png'));
    assert.equal(formatFileSize(1536), '1.5 KiB');
});

test('watchRecordLive returns final record when WebSocket finishes ahead of polling and normalizes wsBase', async () => {
    assert.equal(normalizeWsBase('d/system/record-detail-conn?rid=abc'), '/d/system/record-detail-conn');
    assert.equal(normalizeWsBase('/d/c1/record-detail-conn'), '/d/c1/record-detail-conn');
    assert.equal(isNormalPretestVerdict(1), true);
    assert.equal(isNormalPretestVerdict(2), true);
    assert.equal(isNormalPretestVerdict(3), false); // TLE
    assert.equal(isNormalPretestVerdict(6), false); // RE
    assert.equal(isNormalPretestVerdict(7), false); // CE

    let capturedWsUrl = '';
    let socketRef: WatchSocketLike | null = null;
    let pollCount = 0;
    const updates: number[] = [];

    const result = await watchRecordLive(
        '/record/abc123',
        'abc123',
        'd/system/record-detail-conn?rid=abc123',
        (r) => updates.push(r.status),
        {
            locationProto: 'ws:',
            locationHost: '10.12.0.194:23333',
            wsOpenState: 1,
            pollDelayMs: () => 500,
            createWebSocket(url) {
                capturedWsUrl = url;
                socketRef = {
                    readyState: 1,
                    onmessage: null,
                    onerror: null,
                    close() { this.readyState = 3; },
                };
                return socketRef;
            },
            async fetchRecord() {
                pollCount += 1;
                if (pollCount === 1) {
                    // 第一次轮询仍为评测中，随即模拟 WS 抢先推送终态（不含 testCases）
                    setTimeout(() => {
                        socketRef?.onmessage?.({
                            data: JSON.stringify({
                                rdoc: { _id: 'abc123', status: 1, score: 100, uid: 2 },
                            }),
                        });
                    }, 15);
                    return { rdoc: { _id: 'abc123', status: 20, progress: 50, uid: 2 } };
                }
                // 终态补拉返回完整 testCases
                return {
                    rdoc: {
                        _id: 'abc123',
                        status: 1,
                        score: 100,
                        uid: 2,
                        testCases: [{ status: 1, message: '42', time: 12 }],
                    },
                };
            },
        },
    );

    assert.equal(capturedWsUrl, 'ws://10.12.0.194:23333/d/system/record-detail-conn?rid=abc123&noTemplate=1');
    assert.ok(result !== null, 'WS 终态不得返回 null');
    assert.equal(result.status, 1);
    assert.equal(result.testCases?.[0]?.message, '42');
    assert.ok(updates.includes(20) && updates.includes(1));
});

test('computeLineStart handles empty first line at cursor position 0 without IndexSizeError', () => {
    assert.equal(computeLineStart('\nint main() {}', 0), 0);
    assert.equal(computeLineStart('', 0), 0);
    assert.equal(computeLineStart('\nint main() {}', 1), 1);
    assert.equal(computeLineStart('abc\ndef', 5), 4);
});
