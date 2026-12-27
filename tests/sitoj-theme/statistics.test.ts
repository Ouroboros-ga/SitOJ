import assert from 'node:assert/strict';
import test from 'node:test';
import { distributions } from '../../src/sitoj-theme/lib/statistics';
import { pending, verdict } from '../../src/sitoj-theme/lib/verdict';

test('题目统计按评测结果和分数分别计数，不重复累计', () => {
    const output = distributions({ AC: 2, WA: 3, CE: 1, s100: 2, s0: 3, s80: 1 });
    assert.equal(output.total, 6);
    assert.equal(output.scored, 6);
    assert.deepEqual(output.results.map(r => [r.label, r.count, r.pass]), [
        ['已通过 AC', 2, true], ['答案错误 WA', 3, false], ['编译错误 CE', 1, false],
    ]);
});

test('新题无分布时留空，百分制的相邻分段各自包含边界', () => {
    const empty = distributions();
    assert.equal(empty.total, 0);
    assert.equal(empty.scored, 0);
    const output = distributions({ s0: 1, s1: 1, s39: 1, s40: 1, s59: 1, s60: 1,
        s79: 1, s80: 1, s99: 1, s100: 1, s101: 2, random: 2, AC: -1, IGN: 0 });
    assert.deepEqual(output.scores.map(row => row.count), [1, 2, 2, 2, 2, 1]);
    assert.equal(output.total, 0);
    assert.equal(output.scored, 10);
});

test('排队、评测、编译和准备评测可以轮询，最终结果与未知状态停止轮询', () => {
    assert.deepEqual([0, 20, 21, 22, 1, 2, 7, 8, 99].filter(pending), [0, 20, 21, 22]);
    assert.equal(verdict(20), '评测中');
    assert.equal(verdict(99), '暂无结果');
});
