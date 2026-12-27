import assert from 'node:assert/strict';
import test from 'node:test';
import { chapterError, type Chapter } from '../../src/sitoj-theme/lib/chapters';
import { penaltySchedule, scheduleError, shiftTime } from '../../src/sitoj-theme/lib/schedule';
import { pending, verdict } from '../../src/sitoj-theme/lib/verdict';

test('跨年和闰日的补交截止时间按表单时区计算', () => {
    assert.equal(shiftTime('2026-12-31T23:30', 1.5), '2027-01-01 01:00');
    assert.equal(shiftTime('2024-02-28T23:59', 24), '2024-02-29 23:59');
    assert.equal(shiftTime('2026-02-29T08:00', 2), '');
    assert.equal(shiftTime('', 3), '');
    assert.equal(shiftTime('2026-12-31T23:00', Infinity), '');
});

test('作业截止不能与开始相同或更早，补交天数须为非负整数', () => {
    const start = '2026-12-26T08:00';
    const due = '2026-12-27T08:00';
    assert.equal(scheduleError(start, due, 0), '');
    assert.equal(scheduleError(start, due, 3), '');
    assert.match(scheduleError('', due, 2), /请填写/);
    assert.match(scheduleError(start, start, 1), /晚于/);
    assert.match(scheduleError(due, start, 1), /晚于/);
    for (const days of [-1, .5, NaN]) assert.match(scheduleError(start, due, days), /非负整数/);
});

test('补交系数支持小数阈值和中文冒号，拒绝重复阈值和无效系数', () => {
    assert.equal(penaltySchedule('24：0.5\n"0": 1\n0.5: .8'), '0: 1\n0.5: 0.8\n24: 0.5');
    assert.equal(penaltySchedule('0: 0'), '0: 0');
    for (const invalid of ['0: 1\n0.0: 0.8', '-1: 1', '1: 2', '0: -1', '"2: 0.5', 'abc', '']) {
        assert.equal(penaltySchedule(invalid), null);
    }
});

const first: Chapter = { _id: 3, title: '模拟', requireNids: [], pids: ['P1000', 2] };
const second: Chapter = { _id: 1, title: '数组', requireNids: [3], pids: [4, 5] };
test('章节按排列顺序检查依赖，不能引用尚未通过的后续章节或形成循环', () => {
    assert.equal(chapterError([first, second]), '');
    assert.match(chapterError([second, first]), /前置/);
    assert.match(chapterError([first, { ...second, requireNids: [1] }]), /前置/);
    assert.match(chapterError([first, { ...second, requireNids: [99] }]), /前置/);
    assert.match(chapterError([first, first]), /重复/);
});

test('新建题单按章提示缺失的名称、题目和题号', () => {
    assert.match(chapterError([]), /添加/);
    assert.match(chapterError([{ ...first, title: ' ' }]), /第 1 章的名称/);
    assert.match(chapterError([first, { ...second, pids: [] }]), /第 2 章选择题目/);
    assert.match(chapterError([{ ...first, pids: [0] }]), /题目编号/);
});

test('评测中间状态和最终结果在编辑器和提交记录中使用相同用语', () => {
    for (const code of [0, 20, 21, 22]) assert.ok(pending(code));
    for (const code of [1, 2, 3, 4, 5, 6, 7, 8, 9, 31]) assert.equal(pending(code), false);
    assert.equal(verdict(1), '已通过 AC');
    assert.equal(verdict(2), '答案错误 WA');
    assert.equal(verdict(7), '编译错误 CE');
    assert.equal(verdict(999), '暂无结果');
});
