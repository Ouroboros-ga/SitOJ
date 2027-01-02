import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    extractTrainingProblemEntries,
    isShareAllowed,
    parseBridgeBooleanFlag,
    planProblemTransfer,
    validateBridgeForm,
} from '../../src/sitoj-tools/lib/training-bridge';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

test('extractTrainingProblemEntries deduplicates across chapters while preserving order', () => {
    const dag = [
        { _id: 1, title: '第一章', pids: [1001, '1002'] },
        { _id: 2, title: '第二章', pids: [1002, 1003, 9999] },
    ];
    const pmap = {
        1001: { docId: 1001, pid: 'P1001', title: 'A+B', hidden: false },
        1002: { docId: 1002, pid: 'P1002', title: '二分查找', hidden: true },
        1003: { docId: 1003, title: '背包', hidden: false, reference: { domainId: 'bank', pid: 50 } },
    };
    const entries = extractTrainingProblemEntries(dag, pmap);
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((e) => e.docId), [1001, 1002, 1003]);
    assert.equal(entries[0].chapterTitle, '第一章');
    assert.equal(entries[1].hidden, true);
    assert.equal(entries[2].displayPid, '1003');
    assert.deepEqual(entries[2].reference, { domainId: 'bank', pid: 50 });
});

test('planProblemTransfer handles same-domain reuse and hiding', () => {
    const actions = planProblemTransfer({
        sourceDomainId: 'acm_team',
        targetDomainId: 'acm_team',
        selectedProblems: [
            { docId: 1, pid: 'A', title: '题A', hidden: false },
            { docId: 2, pid: 'B', title: '题B', hidden: true },
        ],
        existingTargetProblems: [],
        hideProblems: true,
    });
    assert.equal(actions.length, 2);
    assert.equal(actions[0].action, 'reuse_same_domain');
    if (actions[0].action === 'reuse_same_domain') assert.equal(actions[0].shouldHide, true);
    assert.equal(actions[1].action, 'reuse_same_domain');
    if (actions[1].action === 'reuse_same_domain') assert.equal(actions[1].shouldHide, false);
});

test('planProblemTransfer resolves chained references and reuses existing target copies idempotently', () => {
    const actions = planProblemTransfer({
        sourceDomainId: 'acm_team',
        targetDomainId: 'c_2026_1',
        selectedProblems: [
            { docId: 10, pid: 'T1', title: '原创题', hidden: true },
            { docId: 11, pid: 'T2', title: '引用题-目标已有', hidden: false, reference: { domainId: 'bank', pid: 77 } },
            { docId: 12, pid: 'T3', title: '引用题-目标未有', hidden: false, reference: { domainId: 'bank', pid: 88 } },
        ],
        existingTargetProblems: [
            { docId: 201, pid: 'C1', title: '已存在引用', hidden: false, reference: { domainId: 'bank', pid: 77 } },
        ],
        hideProblems: true,
    });
    assert.equal(actions[0].action, 'copy_from_origin');
    if (actions[0].action === 'copy_from_origin') {
        assert.equal(actions[0].originDomainId, 'acm_team');
        assert.equal(actions[0].originDocId, 10);
        assert.equal(actions[0].hidden, true);
    }

    assert.equal(actions[1].action, 'reuse_existing_copy');
    if (actions[1].action === 'reuse_existing_copy') {
        assert.equal(actions[1].targetDocId, 201);
        assert.equal(actions[1].shouldHide, true);
    }

    assert.equal(actions[2].action, 'copy_from_origin');
    if (actions[2].action === 'copy_from_origin') {
        assert.equal(actions[2].originDomainId, 'bank');
        assert.equal(actions[2].originDocId, 88);
        assert.equal(actions[2].hidden, true);
    }
});

test('isShareAllowed checks wildcard, whitelist, and current source admin', () => {
    assert.equal(isShareAllowed('*', 'c_2026_1', false, false), true);
    assert.equal(isShareAllowed('c_2026_1, c_2026_2', 'c_2026_2', false, false), true);
    assert.equal(isShareAllowed('c_2026_1', 'c_2026_2', false, false), false);
    assert.equal(isShareAllowed('', 'c_2026_2', false, true), false);
    assert.equal(isShareAllowed('', 'c_2026_2', true, true), true);
    assert.equal(isShareAllowed('', 'c_2026_2', true, false), false);
});

test('validateBridgeForm validates contest and homework inputs', () => {
    const contestOk = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001', '1002'],
        targetDomainId: 'c_2026_1',
        targetType: 'contest',
        rule: 'acm',
        title: '第一周模拟赛',
        beginAtDate: '2026-12-25',
        beginAtTime: '14:00',
        durationHours: '2.5',
        hideProblems: true,
    });
    assert.equal(contestOk.ok, true);

    const hwBad = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001'],
        targetDomainId: 'c_2026_1',
        targetType: 'homework',
        title: '第一周作业',
        beginAtDate: '2026-12-25',
        beginAtTime: '14:00',
        endAtDate: '2026-12-25',
        endAtTime: '13:00',
    });
    assert.equal(hwBad.ok, false);

    const hwOk = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001', '1001'],
        targetDomainId: 'c_2026_1',
        targetType: 'homework',
        title: '第一周作业',
        beginAtDate: '2026-12-25',
        beginAtTime: '14:00',
        endAtDate: '2026-12-30',
        endAtTime: '23:59',
    });
    assert.equal(hwOk.ok, true);
    if (hwOk.ok) {
        assert.deepEqual(hwOk.data.selectedDocIds, [1001]);
        assert.equal(hwOk.data.rule, 'homework');
    }

    // datetime-local + 完整分组/补交/封榜/hideScope 配置校验
    const modernHw = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001'],
        targetDomainId: 'c_2026_1',
        targetType: 'homework',
        title: '第二周作业',
        beginAt: '2026-12-25T08:00',
        endAt: '2026-12-30T23:59',
        assign: '1 班, 2 班',
        extensionDays: '3',
        penaltyFraction: '0.8',
        hideScope: 'imported_only',
        autoHide: true,
    });
    assert.equal(modernHw.ok, true);
    if (modernHw.ok) {
        assert.equal(modernHw.data.beginAtDate, '2026-12-25');
        assert.equal(modernHw.data.endAtTime, '23:59');
        assert.deepEqual(modernHw.data.assign, ['1 班', '2 班']);
        assert.equal(modernHw.data.extensionDays, 3);
        assert.equal(modernHw.data.penaltyFraction, 0.8);
        assert.equal(modernHw.data.hideScope, 'imported_only');
    }

    const badLock = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001'],
        targetDomainId: 'c_2026_1',
        targetType: 'contest',
        rule: 'acm',
        title: '封榜越界测试',
        beginAt: '2026-12-25T14:00',
        durationHours: '2',
        lockMinutes: '120',
    });
    assert.equal(badLock.ok, false);

    // hideImportedOnly 仅隐藏新引入的外部题，不误改目标团队已有公开题
    const importedOnlyActions = planProblemTransfer({
        sourceDomainId: 'system',
        targetDomainId: 'c_2026_1',
        selectedProblems: [
            { docId: 10, pid: 'P10', title: '已有公开引用', hidden: false },
            { docId: 11, pid: 'P11', title: '新引入题', hidden: false },
        ],
        existingTargetProblems: [
            { docId: 300, pid: 'C10', title: '已有公开引用', hidden: false, reference: { domainId: 'system', pid: 10 } },
        ],
        hideProblems: true,
        hideImportedOnly: true,
    });
    assert.equal(importedOnlyActions[0].action, 'reuse_existing_copy');
    if (importedOnlyActions[0].action === 'reuse_existing_copy') {
        assert.equal(importedOnlyActions[0].shouldHide, false);
    }
    assert.equal(importedOnlyActions[1].action, 'copy_from_origin');
    if (importedOnlyActions[1].action === 'copy_from_origin') {
        assert.equal(importedOnlyActions[1].hidden, true);
    }
});

test('parseBridgeBooleanFlag distinguishes web unchecked checkboxes from legacy API defaults and hideScope=none disables autoHide', () => {
    // 网页表单未勾选 -> 严格为 false
    assert.equal(parseBridgeBooleanFlag(undefined, true, true), false);
    assert.equal(parseBridgeBooleanFlag('1', true, false), true);
    assert.equal(parseBridgeBooleanFlag('on', true, false), true);
    assert.equal(parseBridgeBooleanFlag('0', true, true), false);
    // 旧直接 API 调用字段缺省 -> 保留兼容默认值
    assert.equal(parseBridgeBooleanFlag(undefined, false, true), true);
    assert.equal(parseBridgeBooleanFlag(undefined, false, false), false);

    // hideScope='none' 强制关闭 autoHide，防止赛后意外公开原本隐藏的题目
    const noHideRes = validateBridgeForm({
        tid: '65f000000000000000000001',
        selectedDocIds: ['1001'],
        targetDomainId: 'c_2026_1',
        targetType: 'contest',
        rule: 'acm',
        title: '公开题练习赛',
        beginAt: '2026-12-25T14:00',
        durationHours: '2',
        hideScope: 'none',
        autoHide: true,
        allowViewCode: false,
    });
    assert.equal(noHideRes.ok, true);
    if (noHideRes.ok) {
        assert.equal(noHideRes.data.hideProblems, false);
        assert.equal(noHideRes.data.autoHide, false);
        assert.equal(noHideRes.data.allowViewCode, false);
    }
});

test('sitoj-tools bridge SSR state, package peerDependency, and grade-export rate-limit/errors are aligned', () => {
    const bridgeTpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates/sitoj_training_bridge.html'), 'utf-8');
    assert.ok(bridgeTpl.includes('name="formMode" value="web"'), '桥接表单应携带 formMode=web 显式标记');
    assert.ok(bridgeTpl.includes('{% set isHw = draft.targetType == \'homework\' %}'), '桥接页应按目标类型正确输出 SSR hidden/disabled 状态');
    assert.ok(bridgeTpl.includes("{{ '预览并发布作业' if isHw else '预览并发布比赛' }}"), '桥接页按钮文案应在 SSR 阶段与目标类型一致');

    const toolsPkg = JSON.parse(readFileSync(resolve(repoRoot, 'src/sitoj-tools/package.json'), 'utf-8'));
    assert.ok(toolsPkg.peerDependencies?.['sitoj-theme'], 'sitoj-tools/package.json 应声明对 sitoj-theme 的配套依赖');

    const toolsIndex = readFileSync(resolve(repoRoot, 'src/sitoj-tools/index.ts'), 'utf-8');
    assert.ok(toolsIndex.includes("applyRateLimit(this, 'sitoj_grade_export'"), 'GradeExportHandler.post 应接入限流');
    assert.ok(toolsIndex.includes('autoUnhideCandidates'), 'TrainingBridgeHandler 作业模式应追踪新隐藏题号以支持截止后自动公开');
});
