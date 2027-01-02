import assert from 'node:assert/strict';
import test from 'node:test';
import {
    describeAntiLeakPolicy,
    isShareAllowed,
    parsePublishSelectionTokens,
    planMultiSourceImport,
} from '../../src/sitoj-theme/lib/publishing-core';
import {
    buildUnifiedPublishWizardUrl,
    describeTeamWizardPreview,
    validateBridgeClientForm,
    validateGradeWeightInput,
    validateRosterCsvInput,
    validateTeamWizardFields,
} from '../../src/sitoj-theme/frontend/tools-core';

test('parsePublishSelectionTokens parses local, source-prefixed, and cross-domain tokens cleanly', () => {
    const local = parsePublishSelectionTokens('1001, P1002, 1001', '', 'c_2026_1');
    assert.deepEqual(local, [
        { sourceDomainId: 'c_2026_1', token: '1001' },
        { sourceDomainId: 'c_2026_1', token: 'P1002' },
    ]);

    const cross = parsePublishSelectionTokens('1001,bank:2005,1002', 'system', 'c_2026_1');
    assert.deepEqual(cross, [
        { sourceDomainId: 'system', token: '1001' },
        { sourceDomainId: 'bank', token: '2005' },
        { sourceDomainId: 'system', token: '1002' },
    ]);
});

test('planMultiSourceImport reuses existing copies idempotently without mutating existing public problems', () => {
    const plan = planMultiSourceImport({
        targetDomainId: 'c_2026_1',
        items: [
            {
                sourceDomainId: 'c_2026_1',
                sourceDomainName: 'C++ 1 班',
                problem: { docId: 10, pid: 'P10', title: '本班已有公开题', hidden: false },
            },
            {
                sourceDomainId: 'system',
                sourceDomainName: '公共总题库（全校）',
                problem: { docId: 100, pid: 'P100', title: '公共题-本班已引用', hidden: false },
            },
            {
                sourceDomainId: 'system',
                sourceDomainName: '公共总题库（全校）',
                problem: { docId: 101, pid: 'P101', title: '公共题-首次引入', hidden: false },
            },
            {
                sourceDomainId: 'bank',
                sourceDomainName: '算法题库',
                problem: { docId: 50, pid: 'B50', title: '链式引用同一公共题', hidden: false, reference: { domainId: 'system', pid: 101 } },
            },
        ],
        existingTargetProblems: [
            { docId: 201, pid: 'C100', title: '已引用副本', hidden: false, reference: { domainId: 'system', pid: 100 } },
        ],
        hideImported: true,
        hideExistingTarget: false,
    });

    assert.equal(plan.summary.totalCount, 4);
    assert.equal(plan.summary.sameDomainCount, 1);
    assert.equal(plan.summary.reuseExistingCopyCount, 1);
    // 链式引用指向同一 origin (system::101)，去重后仅计 1 道新引入
    assert.equal(plan.summary.newImportCount, 1);
    assert.equal(plan.items[0].action.action, 'reuse_same_domain');
    if (plan.items[0].action.action === 'reuse_same_domain') {
        assert.equal(plan.items[0].action.shouldHide, false);
    }
    assert.equal(plan.items[1].action.action, 'reuse_existing_copy');
    if (plan.items[1].action.action === 'reuse_existing_copy') {
        assert.equal(plan.items[1].action.targetDocId, 201);
        assert.equal(plan.items[1].action.shouldHide, false);
    }
    assert.equal(plan.items[2].action.action, 'copy_from_origin');
    if (plan.items[2].action.action === 'copy_from_origin') {
        assert.equal(plan.items[2].action.hidden, true);
    }

    // 校验跨团队共享授权
    assert.equal(isShareAllowed('*', 'c_2026_1', false, false), true);
    assert.equal(isShareAllowed('', 'c_2026_1', false, false), false);
});

test('describeAntiLeakPolicy clearly communicates external import count, autoHide, and public-problem risks', () => {
    const hwNotice = describeAntiLeakPolicy({
        homework: true,
        autoHide: true,
        newImportCount: 3,
        reuseExternalCount: 1,
        externalSourceNames: ['公共总题库（全校） 4 道'],
        hasVisibleLocalProblem: true,
    });
    assert.match(hwNotice.importNotice, /引入 3 道题目/);
    assert.match(hwNotice.importNotice, /复用当前团队已有引用/);
    assert.match(hwNotice.visibilityNotice, /截止后自动公开/);
    assert.equal(hwNotice.warnings.length, 1);

    const contestNotice = describeAntiLeakPolicy({
        homework: false,
        autoHide: true,
        newImportCount: 2,
        reuseExternalCount: 0,
        externalSourceNames: ['公共总题库（全校） 2 道'],
        hasVisibleLocalProblem: false,
        hasLock: true,
        contestCodeOpen: true,
    });
    assert.match(contestNotice.visibilityNotice, /比赛结束后自动公开/);
    assert.ok(contestNotice.warnings.some((w) => w.includes('封榜')));
});

test('modular tools-core helpers validate roster CSV, grade weights, team wizard, and unified bridge URL', () => {
    assert.equal(validateRosterCsvInput(''), '请先拖入 CSV 文件或在文本框中粘贴花名册内容。');
    assert.match(validateRosterCsvInput('20260001,"未闭合'), /未闭合/);
    assert.equal(validateRosterCsvInput('20260001,张三,1 班'), '');

    assert.equal(validateGradeWeightInput('0.5'), '');
    assert.notEqual(validateGradeWeightInput('-0.1'), '');
    assert.notEqual(validateGradeWeightInput(''), '');

    const wizBad = validateTeamWizardFields({
        name: '',
        domainId: 'system',
        enableInviteCode: true,
        inviteCode: '12',
    });
    assert.ok(wizBad.name && wizBad.domainId && wizBad.inviteCode);
    assert.equal(describeTeamWizardPreview({ preset: 'course', enableInviteCode: true, allowExternalShare: false }).join, '凭邀请码加入');

    const crossUrl = buildUnifiedPublishWizardUrl({
        sourceDomainId: 'system',
        targetDomainId: 'c_2026_1',
        targetType: 'homework',
        selectedDocIds: [101, 102],
        title: '第 1 周练习',
    });
    assert.ok(crossUrl.startsWith('/d/c_2026_1/homework/create?'));
    assert.ok(crossUrl.includes('sitoj_source=system'));
    assert.ok(crossUrl.includes('sitoj_pids=101%2C102'));

    const sameUrl = buildUnifiedPublishWizardUrl({
        sourceDomainId: 'c_2026_1',
        targetDomainId: 'c_2026_1',
        targetType: 'contest',
        selectedDocIds: [10],
    });
    assert.equal(sameUrl, '/d/c_2026_1/contest/create?sitoj_pids=10');

    assert.equal(validateBridgeClientForm({
        selectedCount: 2,
        title: '测试作业',
        targetType: 'homework',
        beginAt: '2026-12-20T10:00',
        endAt: '2026-12-19T10:00',
        durationHours: '2',
    })?.field, 'endAt');
    assert.equal(validateBridgeClientForm({
        selectedCount: 2,
        title: '测试比赛',
        targetType: 'contest',
        beginAt: '2026-12-20T10:00',
        endAt: '',
        durationHours: '2',
    }), null);
});
