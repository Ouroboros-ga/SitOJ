import assert from 'node:assert/strict';
import test from 'node:test';
import {
    aggregateCourseGrades,
    computeEqualWeights,
    detectMixedScoringRules,
    extractContestScore,
    summarizeWeightTotal,
} from '../../src/sitoj-tools/lib/grade';

test('extractContestScore handles homework, acm, oi/ioi, and missing status', () => {
    assert.equal(extractContestScore('homework', undefined), 0);
    assert.equal(extractContestScore('homework', { uid: 1, score: 100, penaltyScore: 85 }), 85);
    assert.equal(extractContestScore('homework', { uid: 1, score: 90 }), 90);
    assert.equal(extractContestScore('acm', { uid: 1, accept: 4, score: 400 }), 4);
    assert.equal(extractContestScore('oi', { uid: 1, score: 260, accept: 2 }), 260);
});

test('aggregateCourseGrades filters by group, applies weights without float drift, and sorts by studentId', () => {
    const result = aggregateCourseGrades({
        users: [
            { uid: 1, uname: '20260002', studentId: '20260002', displayName: '李四', groups: ['class1'] },
            { uid: 2, uname: '20260001', studentId: '20260001', displayName: '张三', groups: ['class1', 'acm'] },
            { uid: 3, uname: 'audit01', studentId: '', displayName: '旁听生', groups: ['class2'] },
        ],
        selected: [
            {
                contest: { id: 'hw1', title: '第一次作业', rule: 'homework' },
                weight: 0.1,
                statuses: [
                    { uid: 1, score: 100, penaltyScore: 80 },
                    { uid: 2, score: 100, penaltyScore: 95 },
                ],
            },
            {
                contest: { id: 'c1', title: '期中测试', rule: 'oi' },
                weight: 0.2,
                statuses: [
                    { uid: 2, score: 200 },
                ],
            },
        ],
        filterGroup: 'class1',
    });

    assert.equal(result.totalUsers, 2);
    assert.deepEqual(result.headers, [
        '学号',
        '用户名',
        '姓名/显示名',
        '分组',
        '第一次作业 (×0.1)',
        '期中测试 (×0.2)',
        '加权总分',
    ]);

    // 按学号升序：20260001 排在 20260002 之前；20260001 = 95*0.1 + 200*0.2 = 49.5
    assert.deepEqual(result.rows[0], ['20260001', '20260001', '张三', 'class1; acm', 95, 200, 49.5]);
    assert.deepEqual(result.rows[1], ['20260002', '20260002', '李四', 'class1', 80, 0, 8]);
    assert.equal(result.csvContent.startsWith('\uFEFF'), true);
});

test('成绩预览与导出区分未分配、未提交和零分，保留已换组成员的历史得分', () => {
    const result = aggregateCourseGrades({
        users: [
            { uid: 4, uname: 'D', groups: ['B'] },
            { uid: 1, uname: 'A', groups: ['A'] },
            { uid: 3, uname: 'C', groups: ['B'] },
            { uid: 2, uname: 'B', groups: ['A'] },
        ],
        markUnsubmitted: true,
        selected: [
            {
                contest: { id: 'first', title: '基础作业', rule: 'homework', assign: ['A'] },
                weight: 0.5, statuses: [
                    { uid: 1, submitted: true, score: 0 },
                    { uid: 2, submitted: false, score: 0 },
                    { uid: 3, submitted: false },
                    { uid: 4, submitted: true, score: 90, penaltyScore: 72 },
                ],
            },
            { contest: { id: 'individual', title: '个人加练', rule: 'homework', assign: ['3'] }, weight: 1, statuses: [] },
        ],
    });
    assert.deepEqual(result.userIds, [1, 2, 3, 4]);
    assert.deepEqual(result.rows.map(row => row.slice(4)), [
        [0, '未分配', 0], ['未提交', '未分配', 0], ['未分配', '未提交', 0], [72, '未分配', 36],
    ]);
    assert.match(result.csvContent, /未分配,未提交,0/);
    assert.match(result.csvContent, /72,未分配,36/);
});

test('aggregateCourseGrades rejects empty contest selection or negative weight', () => {
    assert.throws(
        () => aggregateCourseGrades({ users: [], selected: [] }),
        /至少选择一场/,
    );
    assert.throws(
        () => aggregateCourseGrades({
            users: [],
            selected: [{ contest: { id: '1', title: 'Test', rule: 'oi' }, weight: -1, statuses: [] }],
        }),
        /非负数字/,
    );
});

test('computeEqualWeights and summarizeWeightTotal keep exact unity sum without float drift', () => {
    assert.deepEqual(computeEqualWeights(0), []);
    assert.deepEqual(computeEqualWeights(1), [1]);
    assert.deepEqual(computeEqualWeights(4), [0.25, 0.25, 0.25, 0.25]);
    const three = computeEqualWeights(3);
    assert.deepEqual(three, [0.33, 0.33, 0.34]);
    const sum = summarizeWeightTotal(three);
    assert.equal(sum.total, 1);
    assert.equal(sum.isUnity, true);
    assert.equal(sum.label, '1.00');
});

test('detectMixedScoringRules flags homework + XCPC/OI mixes and stays silent for uniform rules', () => {
    const uniform = detectMixedScoringRules([
        { title: '作业 1', rule: 'homework' },
        { title: '作业 2', rule: 'homework' },
    ]);
    assert.equal(uniform.hasMixedRules, false);

    const mixedAcm = detectMixedScoringRules([
        { title: '第一次作业', rule: 'homework' },
        { title: '周末选拔赛', rule: 'acm' },
    ]);
    assert.equal(mixedAcm.hasMixedRules, true);
    assert.match(mixedAcm.warningDetail, /过题数/);
    assert.match(mixedAcm.conversionTip, /折算建议/);

    const mixedOi = detectMixedScoringRules([
        { title: '第一次作业', rule: 'homework' },
        { title: '期中测试', rule: 'oi' },
    ]);
    assert.equal(mixedOi.hasMixedRules, true);
    assert.equal(mixedOi.categories.length, 2);
});
