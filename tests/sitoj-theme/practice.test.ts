import assert from 'node:assert/strict';
import test from 'node:test';
import { calendar, dateKey, dayStart, summarize, rank, readSharing, codeScope, safeSource, type Attempt } from '../../src/sitoj-theme/lib/practice';

const now = Date.parse('2026-12-26T15:59:59Z');
const entry = (key: string, date: string, accepted = false, count = 1): Attempt =>
    ({ key, date, accepted, count, title: '练习', href: '/p' });

test('北京时间零点换日，周一和闰年按北京时间计算', () => {
    assert.equal(dateKey(now + 1000), '2026-12-27');
    assert.equal(calendar(now).week, '2026-12-21');
    assert.equal(calendar(dayStart('2026-01-01')).week, '2025-12-29');
    assert.equal(calendar(now, '2024-02-29').dates.length, 366);
    assert.equal(calendar(now, '2026-02-29').focus, '2026-12-26');
    assert.equal(calendar(now, '2027-01-01').focus, '2026-12-26');
});

test('同题引用与重复提交合并，失败不覆盖通过，首次通过只记一次', () => {
    const data = summarize([
        entry('system/1', '2026-12-26', true, 3),
        entry('system/1', '2026-12-26', false, 2),
        entry('system/1', '2026-12-25', true),
        entry('class/2', '2026-12-26', false),
        entry('class/3', '2026-12-26', true, 2),
        entry('system/4', '2025-01-01', true),
        entry('system/4', '2026-12-24', true),
    ], now);
    assert.deepEqual(data.current, {date:'2026-12-26', tried:3, passed:1, count:8});
    assert.deepEqual(data.detail.map(d => d.state), ['已通过', '未通过', '首次通过']);
    assert.equal(data.streak, 3);
    assert.equal(data.active, 3);
    assert.equal(data.tried, 4);
    assert.equal(data.passed, 2);
});

test('晚于首次通过的失败提交不改写过题状态，按原题合并时保留各个入口', () => {
    const data = summarize([
        entry('system/1', '2026-12-20', true),
        { ...entry('system/1', '2026-12-26'), href: '/p/1', source: '公开练习' },
        { ...entry('system/1', '2026-12-26', false, 2), href: '/d/a/p/2', source: 'A 班 · 作业' },
        entry('system/2', '2026-12-26', false),
        entry('system/2', '2026-12-27', true),
    ], now);
    assert.equal(data.detail[0].state, '已通过');
    assert.equal(data.detail[1].state, '未通过');
    assert.equal(data.current.tried, 2);
    assert.equal(data.current.passed, 0);
    assert.equal(data.detail[0].count, 3);
    assert.deepEqual(data.detail[0].origins, [
        { href: '/p/1', label: '公开练习' }, { href: '/d/a/p/2', label: 'A 班 · 作业' },
    ]);
});

test('空白日期也返回计数，历史年度不改变本周统计', () => {
    const data = summarize([entry('a', '2026-12-26', true)], now, '2024-01-02');
    assert.deepEqual(data.current, { date:'2024-01-02', tried:0, passed:0, count:0 });
    assert.equal(data.active, 0);
    assert.equal(data.tried, 1);
    assert.equal(data.detail.length, 0);
});

test('做题榜包括未通过，过题榜隐藏零值，同分并列', () => {
    const items = [
        { uid: 9, tried: 4, passed: 2 }, { uid: 3, tried: 3, passed: 2 },
        { uid: 2, tried: 2, passed: 1 }, { uid: 5, tried: 5, passed: 0 },
    ];
    assert.deepEqual(rank(items, 'passed').map(r => [r.uid,r.place]), [[3,1],[9,1],[2,3]]);
    assert.equal(rank(items,'tried')[0].uid,5);
});

test('同题按提交来源区分，团队默认关闭，关闭后历史记录也适用', () => {
    const policy = readSharing();
    assert.equal(safeSource('system'), 'public');
    assert.equal(safeSource('course'), 'team');
    assert.equal(safeSource('system', {rule:'homework'}), 'homework');
    assert.equal(safeSource('system', {rule:'acm'}), 'contest');
    assert.equal(codeScope('public', policy).open, true);
    assert.equal(codeScope('team', policy).open, false);
    assert.equal(codeScope('contest', { ...policy, contest:true }, true).open, false);
    assert.equal(codeScope('homework', { ...policy, homework:true }, true).open, false);
});

test('作业延长到补交截止，比赛到结束后才允许互看，分项可以单独关闭', () => {
    const policy = readSharing({ enabled:true, homework:true, contest:true });
    assert.equal(codeScope('team', policy).open,true);
    assert.equal(codeScope('homework', policy, false, true).label,'补交截止后本团队可见');
    assert.equal(codeScope('homework', policy, false, true).open,false);
    assert.equal(codeScope('contest', policy).open,false);
    assert.equal(codeScope('contest', policy,true).open,true);
    assert.equal(codeScope('homework', policy,true,true).open,true);
    assert.equal(codeScope('contest', {...policy,contest:false},true).open,false);
});
