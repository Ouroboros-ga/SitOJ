import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    canHideImportedForEvent,
    describeAntiLeakPolicy,
    isShareAllowed,
    mergeAutoUnhidePids,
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

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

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

test('mergeAutoUnhidePids merges existing and added pids intersected with homework pids and checks edit permission', () => {
    assert.deepEqual(
        mergeAutoUnhidePids([101, 102], '103, 102, 999', [102, 103, 104]),
        [102, 103],
    );
    // 编辑作业移除题目后，自动清理已移除的待公开题号
    assert.deepEqual(mergeAutoUnhidePids([101, 102], '', [102]), [102]);
    assert.deepEqual(mergeAutoUnhidePids([101], '200', []), []);

    assert.equal(canHideImportedForEvent(true, true), true);
    assert.equal(canHideImportedForEvent(false, true), false);
    assert.equal(canHideImportedForEvent(true, false), false);
});

test('publishing backend avoids cursor.count, enforces catalog permissions/rate-limit, and auto-unhides resiliently', async () => {
    const publishingSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/lib/publishing.ts'), 'utf-8');
    const publishClientSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/publish.ts'), 'utf-8');
    const publishTpl = readFileSync(resolve(repoRoot, 'src/sitoj-theme/templates/sitoj_publish.html'), 'utf-8');

    assert.ok(!publishingSrc.includes('cursor.count('), '禁止使用已移除的 cursor.count()');
    assert.ok(publishingSrc.includes('ProblemModel.count('), '应使用 ProblemModel.count() 独立计数');
    assert.ok(publishingSrc.includes("'sitoj_publish_catalog'"), 'PublishCatalogHandler 应接入限流');
    assert.ok(publishClientSrc.includes('currentSourceCanImport'), '选题器应消费 canImport 状态禁用不可引入按钮');
    assert.ok(publishClientSrc.includes('sessionImportedDocIds'), 'publish.ts 应跨重试保留本次会话已新引入的题号');
    assert.ok(publishClientSrc.includes('syncStep3SubmitState'), '第 3 步预览错误时应阻断提交');
    assert.ok(publishTpl.includes('{% if canHide %}'), '作业自动公开开关应对齐 canHide 权限');

    // 使用 stubbed hydrooj 运行时验证 PublishCatalogHandler、HomeworkEdit#post 与 HomeworkDetail#get 钩子
    const state = {
        rateLimits: [] as string[],
        countCalls: 0,
        editCalls: [] as Array<{ domainId: string; pid: number; patch: Record<string, unknown> }>,
        contestEdits: [] as Array<{ domainId: string; tid: string; patch: Record<string, unknown> }>,
        problems: new Map<number, { docId: number; hidden: boolean }>([
            [11, { docId: 11, hidden: true }],
            // 12 模拟已被删除，不应阻断 13 的公开
            [13, { docId: 13, hidden: true }],
        ]),
        tdoc: {
            docId: '65f000000000000000000001',
            pids: [11, 12, 13],
            sitojAutoUnhidePids: [10, 11],
            done: true,
        },
    };
    (globalThis as Record<string, unknown>).__sitojPubTestState = state;

    const stub = `
        const state = globalThis.__sitojPubTestState;
        export class Handler {
            async limitRate(op) { state.rateLimits.push(op); }
            checkPriv() {}
            checkPerm() {}
        }
        export class PermissionError extends Error {}
        export class ValidationError extends Error {}
        export class ObjectId {
            constructor(id) { this.id = String(id); }
            static isValid(v) { return /^[a-f0-9]{24}$/i.test(String(v)); }
            toString() { return this.id; }
        }
        export const PRIV = { PRIV_USER_PROFILE: 1 };
        export const PERM = {
            PERM_VIEW: 1n, PERM_VIEW_PROBLEM: 2n, PERM_VIEW_TRAINING: 4n,
            PERM_VIEW_PROBLEM_HIDDEN: 8n, PERM_EDIT_PROBLEM: 16n, PERM_EDIT_DOMAIN: 32n,
            PERM_CREATE_PROBLEM: 64n, PERM_CREATE_HOMEWORK: 128n, PERM_EDIT_HOMEWORK: 256n,
            PERM_CREATE_CONTEST: 512n, PERM_EDIT_CONTEST: 1024n, PERM_CREATE_TRAINING: 2048n, PERM_EDIT_TRAINING: 4096n,
        };
        export const STATUS = { STATUS_ACCEPTED: 1 };
        export const DomainModel = {
            get: async (id) => ({ _id: id, name: id, share: '*' }),
            getMulti: () => ({ project() { return this; }, toArray: async () => [] }),
            getDictUserByDomainId: async () => ({}),
        };
        export const UserModel = {
            getById: async () => null,
            listGroup: async () => [],
        };
        export const ProblemModel = {
            count: async () => { state.countCalls += 1; return 2; },
            getMulti: () => ({
                sort() { return this; },
                skip() { return this; },
                limit() { return this; },
                toArray: async () => [{ docId: 11, pid: 'P11', title: 'A+B', difficulty: 2, tag: ['入门'] }],
            }),
            get: async (_, pid) => state.problems.get(pid) || null,
            edit: async (domainId, pid, patch) => {
                state.editCalls.push({ domainId, pid, patch });
                const cur = state.problems.get(pid);
                if (cur && typeof patch.hidden === 'boolean') cur.hidden = patch.hidden;
            },
        };
        export const TrainingModel = {
            getMulti: () => ({ sort() { return this; }, limit() { return this; }, toArray: async () => [] }),
            getPids: () => [],
        };
        export const ContestModel = {
            get: async () => state.tdoc,
            edit: async (domainId, tid, patch) => {
                state.contestEdits.push({ domainId, tid: String(tid), patch });
                if (Array.isArray(patch.sitojAutoUnhidePids)) state.tdoc.sitojAutoUnhidePids = patch.sitojAutoUnhidePids;
            },
            isDone: (t) => Boolean(t.done),
        };
        export const RecordModel = { RECORD_GENERATE: '0', RECORD_PRETEST: '1', coll: { aggregate: () => ({ toArray: async () => [] }) } };
        export const moment = () => ({ tz: () => ({ format: () => '2026-12-26 12:00' }) });
    `;
    const reg = registerHooks({
        resolve(name, context, next) {
            if (name === 'hydrooj') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
            return next(name, context);
        },
    });
    try {
        const mod = await import(`../../src/sitoj-theme/lib/publishing.ts?t=${Date.now()}`);
        const hooks = new Map<string, Function>();
        mod.installPublishing({ Route() {}, on: (name: string, fn: Function) => hooks.set(name, fn) } as any);

        // 1) 验证 PublishCatalogHandler 使用 ProblemModel.count 且限流，且 trainings 模式拦截缺少 PERM_VIEW_PROBLEM
        const catalogHandler = new mod.PublishCatalogHandler();
        catalogHandler.domain = { _id: 'course1', name: '课程1' };
        catalogHandler.user = { _id: 2, hasPerm: (p: bigint) => p !== 2n }; // 缺少 PERM_VIEW_PROBLEM (2n)
        catalogHandler.request = { query: { mode: 'trainings', source: 'course1' } };
        catalogHandler.response = {};
        await catalogHandler.get();
        assert.equal(catalogHandler.response.status, 403);
        assert.ok(state.rateLimits.includes('sitoj_publish_catalog'));

        catalogHandler.user = { _id: 2, hasPerm: () => true };
        catalogHandler.request = { query: { mode: 'problems', source: 'course1', page: '1' } };
        catalogHandler.response = {};
        await catalogHandler.get();
        assert.equal(state.countCalls, 1);
        assert.equal(catalogHandler.response.body.total, 2);

        // 2) 验证 HomeworkEdit#post 合并 (既有 [10,11] ∪ 新增 [12,13,999]) ∩ tdoc.pids [11,12,13] => [11,12,13]
        await hooks.get('handler/after/HomeworkEdit#post')!({
            domain: { _id: 'course1' },
            user: { hasPerm: () => true },
            request: { body: { sitojAutoUnhidePids: '12,13,999' } },
            response: { redirect: '/d/course1/homework/65f000000000000000000001' },
        });
        assert.deepEqual(state.tdoc.sitojAutoUnhidePids, [11, 12, 13]);

        // 3) 验证 HomeworkDetail#get 并发调用仅执行一次且跳过已删题 12，公开 11 与 13 后清空清单
        const detailCtx = { domain: { _id: 'course1' }, response: { body: { tdoc: state.tdoc } } };
        await Promise.all([
            hooks.get('handler/after/HomeworkDetail#get')!(detailCtx),
            hooks.get('handler/after/HomeworkDetail#get')!(detailCtx),
        ]);
        assert.equal(state.problems.get(11)?.hidden, false);
        assert.equal(state.problems.get(13)?.hidden, false);
        assert.deepEqual(state.tdoc.sitojAutoUnhidePids, []);
        assert.equal(state.editCalls.length, 2);
    } finally {
        reg.deregister();
        delete (globalThis as Record<string, unknown>).__sitojPubTestState;
    }
});
