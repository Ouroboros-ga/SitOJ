import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    parseDateTimeMs,
    parseHydroErrorPayload,
    rateLimitHint,
    validateDate,
    validateDomainId,
    validateEmail,
    validateFloat,
    validateFormFields,
    validateInt,
    validateNumericArray,
    validatePassword,
    validatePositiveInt,
    validateProblemId,
    validateProblemIdList,
    validateTime,
    validateTitle,
    validateTrainingDag,
    validateUnsignedInt,
    validateUsername,
} from '../../src/sitoj-theme/frontend/form-rules';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

test('atomic validators align with HydroOJ backend constraints', () => {
    assert.equal(validateDomainId('cs2026'), null);
    assert.equal(validateDomainId('ab'), '团队 ID 长度需为 4~32 个字符。');
    assert.equal(validateDomainId('1abc'), '团队 ID 必须以英文字母开头，不能以数字或下划线开头。');
    assert.equal(validateDomainId('cs-2026'), '团队 ID 仅支持英文字母、数字和下划线（A-Z、a-z、0-9、_）。');
    assert.equal(validateDomainId(' cs2026 '), '团队 ID 首尾不能包含空格。');

    assert.equal(validateUsername('张三'), null);
    assert.equal(validateUsername('alice'), null);
    assert.ok(validateUsername('ab') !== null);

    assert.equal(validateEmail('student@sitoj.edu.cn'), null);
    assert.ok(validateEmail('not-an-email') !== null);

    assert.equal(validatePassword('123456'), null);
    assert.ok(validatePassword('12345') !== null);

    assert.equal(validateTitle('第一次作业'), null);
    assert.ok(validateTitle('   ') !== null);
    assert.ok(validateTitle('a'.repeat(65)) !== null);

    assert.equal(validateProblemId('1001'), null);
    assert.equal(validateProblemId('P1001'), null);
    assert.equal(validateProblemId('abc-a'), null);
    assert.ok(validateProblemId('bad id!') !== null);

    assert.equal(validateDate('2026-12-22'), null);
    assert.equal(validateDate('2026-2-5'), null);
    assert.ok(validateDate('2026-02-30') !== null);
    assert.ok(validateDate('2026-13-01') !== null);
    assert.ok(validateDate('26-01-01') !== null);

    assert.equal(validateTime('9:05'), null);
    assert.equal(validateTime('23:59'), null);
    assert.ok(validateTime('24:00') !== null);
    assert.ok(validateTime('12:60') !== null);
    assert.ok(parseDateTimeMs('2026-12-22', '10:00')! < parseDateTimeMs('2026-12-22', '12:00')!);

    assert.equal(validateInt('-5'), null);
    assert.equal(validateUnsignedInt('0'), null);
    assert.ok(validateUnsignedInt('-1') !== null);
    assert.equal(validatePositiveInt('10', 10), null);
    assert.ok(validatePositiveInt('0', 10) !== null);
    assert.ok(validatePositiveInt('11', 10) !== null);
    assert.equal(validateFloat('1.5', { gt: 0 }), null);
    assert.ok(validateFloat('0', { gt: 0 }) !== null);

    assert.equal(validateNumericArray('1, 2，3'), null);
    assert.ok(validateNumericArray('1, abc') !== null);
    assert.equal(validateProblemIdList('1001, 1002，P1003'), null);
    assert.ok(validateProblemIdList('') !== null);
    assert.ok(validateProblemIdList('1001, ???') !== null);

    assert.equal(validateTrainingDag('[{"title":"第一章","pids":[1001]}]'), null);
    assert.ok(validateTrainingDag('{bad json') !== null);
    assert.ok(validateTrainingDag('[]') !== null);
    assert.ok(validateTrainingDag('[{"title":"空章","pids":[]}]') !== null);
});

test('validateFormFields covers contest, homework, problem, domain, training, auth, and submit pages', () => {
    // contest_create: 缺标题、负时长、空题号、lock 与 contestDuration 冲突
    const contestIssues = validateFormFields({
        pageName: 'contest_create',
        fields: [
            { name: 'rule', tagName: 'select', type: 'select', value: 'acm' },
            { name: 'title', tagName: 'input', type: 'text', value: '' },
            { name: 'beginAtDate', tagName: 'input', type: 'text', value: '2026-02-30' },
            { name: 'beginAtTime', tagName: 'input', type: 'text', value: '09:00' },
            { name: 'duration', tagName: 'input', type: 'text', value: '-2' },
            { name: 'pids', tagName: 'input', type: 'text', value: '' },
            { name: 'content', tagName: 'textarea', type: 'textarea', value: '比赛说明' },
            { name: 'lock', tagName: 'input', type: 'text', value: '60' },
            { name: 'contestDuration', tagName: 'input', type: 'text', value: '3' },
        ],
    });
    const contestFields = new Set(contestIssues.map((i) => i.fieldName));
    assert.ok(contestFields.has('title'));
    assert.ok(contestFields.has('beginAtDate'));
    assert.ok(contestFields.has('duration'));
    assert.ok(contestFields.has('pids'));
    assert.ok(contestFields.has('lock'));

    // contest_create 合法通过
    assert.deepEqual(validateFormFields({
        pageName: 'contest_create',
        fields: [
            { name: 'rule', tagName: 'select', type: 'select', value: 'acm' },
            { name: 'title', tagName: 'input', type: 'text', value: '校内赛热身赛' },
            { name: 'beginAtDate', tagName: 'input', type: 'text', value: '2026-12-25' },
            { name: 'beginAtTime', tagName: 'input', type: 'text', value: '14:00' },
            { name: 'duration', tagName: 'input', type: 'text', value: '3' },
            { name: 'pids', tagName: 'input', type: 'text', value: '1001,1002' },
            { name: 'content', tagName: 'textarea', type: 'textarea', value: '欢迎参加' },
        ],
    }), []);

    // homework_create: 截止时间 <= 开始时间 & 负宽限天数
    const hwIssues = validateFormFields({
        pageName: 'homework_create',
        fields: [
            { name: 'title', tagName: 'input', type: 'text', value: '作业1' },
            { name: 'beginAtDate', tagName: 'input', type: 'text', value: '2026-12-22' },
            { name: 'beginAtTime', tagName: 'input', type: 'text', value: '12:00' },
            { name: 'penaltySinceDate', tagName: 'input', type: 'text', value: '2026-12-22' },
            { name: 'penaltySinceTime', tagName: 'input', type: 'text', value: '11:00' },
            { name: 'extensionDays', tagName: 'input', type: 'text', value: '-1' },
            { name: 'penaltyRules', tagName: 'textarea', type: 'textarea', value: '0: 100' },
            { name: 'pids', tagName: 'input', type: 'text', value: '1001' },
            { name: 'content', tagName: 'textarea', type: 'textarea', value: '请独立完成' },
        ],
    });
    assert.ok(hwIssues.some((i) => i.fieldName === 'penaltySinceDate'));
    assert.ok(hwIssues.some((i) => i.fieldName === 'extensionDays'));

    // problem_edit: 难度超范围、非法 pid；点击 delete 直接放行
    const probIssues = validateFormFields({
        pageName: 'problem_edit',
        fields: [
            { name: 'title', tagName: 'input', type: 'text', value: 'A+B' },
            { name: 'pid', tagName: 'input', type: 'text', value: 'bad pid!' },
            { name: 'difficulty', tagName: 'input', type: 'text', value: '11' },
            { name: 'content', tagName: 'textarea', type: 'textarea', value: '题面' },
        ],
    });
    assert.ok(probIssues.some((i) => i.fieldName === 'pid'));
    assert.ok(probIssues.some((i) => i.fieldName === 'difficulty'));
    assert.deepEqual(validateFormFields({
        pageName: 'problem_edit',
        submitterName: 'operation',
        submitterValue: 'delete',
        fields: [{ name: 'title', tagName: 'input', type: 'text', value: '' }],
    }), []);

    // domain_create
    const domainIssues = validateFormFields({
        pageName: 'domain_create',
        fields: [
            { name: 'id', tagName: 'input', type: 'text', value: '123' },
            { name: 'name', tagName: 'input', type: 'text', value: 'C语言课程' },
            { name: 'bulletin', tagName: 'textarea', type: 'textarea', value: '' },
        ],
    });
    assert.ok(domainIssues.some((i) => i.fieldName === 'id'));
    assert.ok(domainIssues.some((i) => i.fieldName === 'bulletin'));

    // training_create
    const trainingIssues = validateFormFields({
        pageName: 'training_create',
        fields: [
            { name: 'title', tagName: 'input', type: 'text', value: '入门训练' },
            { name: 'content', tagName: 'textarea', type: 'textarea', value: 'x'.repeat(501) },
            { name: 'description', tagName: 'textarea', type: 'textarea', value: '说明' },
            { name: 'dag', tagName: 'textarea', type: 'textarea', value: '[]' },
        ],
    });
    assert.ok(trainingIssues.some((i) => i.fieldName === 'content'));
    assert.ok(trainingIssues.some((i) => i.fieldName === 'dag'));

    // 登录弹窗（非 user_login 页面但 action=/login）
    const loginDialogIssues = validateFormFields({
        pageName: 'homepage',
        formAction: '/login',
        fields: [
            { name: 'uname', tagName: 'input', type: 'text', value: '' },
            { name: 'password', tagName: 'input', type: 'password', value: '123' },
        ],
    });
    assert.ok(loginDialogIssues.some((i) => i.fieldName === 'uname'));
    assert.ok(loginDialogIssues.some((i) => i.fieldName === 'password'));

    // 注册与重置密码
    const regIssues = validateFormFields({
        pageName: 'user_register_with_code',
        fields: [
            { name: 'uname', tagName: 'input', type: 'text', value: 'alice' },
            { name: 'password', tagName: 'input', type: 'password', value: 'abcdef' },
            { name: 'verifyPassword', tagName: 'input', type: 'password', value: 'abcdeg' },
        ],
    });
    assert.ok(regIssues.some((i) => i.fieldName === 'verifyPassword'));

    // problem_submit: 代码与文件二选一
    const submitEmpty = validateFormFields({
        pageName: 'problem_submit',
        fields: [
            { name: 'lang', tagName: 'select', type: 'select', value: 'cc.cc17' },
            { name: 'code', tagName: 'textarea', type: 'textarea', value: '   ' },
            { name: 'file', tagName: 'input', type: 'file', value: '', fileCount: 0 },
        ],
    });
    assert.ok(submitEmpty.some((i) => i.fieldName === 'code'));
    assert.deepEqual(validateFormFields({
        pageName: 'problem_submit',
        fields: [
            { name: 'lang', tagName: 'select', type: 'select', value: 'cc.cc17' },
            { name: 'code', tagName: 'textarea', type: 'textarea', value: '' },
            { name: 'file', tagName: 'input', type: 'file', value: 'main.cpp', fileCount: 1 },
        ],
    }), []);

    // 讨论回复空内容
    const replyIssues = validateFormFields({
        pageName: 'discussion_detail',
        submitterValue: 'reply',
        fields: [
            { name: 'content', tagName: 'textarea', type: 'textarea', value: '   ' },
        ],
    });
    assert.ok(replyIssues.some((i) => i.fieldName === 'content'));

    // 通用 HTML 约束：required select / number min / email
    const genericIssues = validateFormFields({
        pageName: 'domain_edit',
        fields: [
            { name: 'role', tagName: 'select', type: 'select', value: '', required: true, label: '默认角色' },
            { name: 'limit', tagName: 'input', type: 'number', value: '-5', min: '0', max: '100', label: '上限' },
            { name: 'contact', tagName: 'input', type: 'email', value: 'bad-mail', label: '联系邮箱' },
        ],
    });
    assert.ok(genericIssues.some((i) => i.fieldName === 'role'));
    assert.ok(genericIssues.some((i) => i.fieldName === 'limit'));
    assert.ok(genericIssues.some((i) => i.fieldName === 'contact'));
});

test('rate limits are distinct from missing permissions, including Hydro 403 responses', () => {
    const hint = '操作过于频繁，请稍后重试。';
    const error = { name: 'OpcountExceededError', params: ['global', 5, 100] };
    assert.equal(rateLimitHint(403, error), hint);
    assert.equal(rateLimitHint(429), hint);
    assert.equal(rateLimitHint(403, { name: 'PermissionError' }), undefined);
    assert.equal(parseHydroErrorPayload({ error }).summary, hint);
    assert.equal(parseHydroErrorPayload({ error: 'Too frequent operations of {0}' }).summary, hint);
});

test('parseHydroErrorPayload translates ValidationError field aliases and common exceptions', () => {
    const single = parseHydroErrorPayload({
        error: { name: 'ValidationError', message: 'Field {0} validation failed.', params: ['title'] },
    });
    assert.equal(single.fieldErrors.length, 1);
    assert.equal(single.fieldErrors[0].fieldName, 'title');
    assert.ok(single.summary.includes('标题'));

    const mappedPair = parseHydroErrorPayload({
        error: { name: 'ValidationError', message: 'Field {0} or {1} validation failed.', params: ['endAtDate', 'endAtTime'] },
    });
    assert.deepEqual(mappedPair.fieldErrors.map((f) => f.fieldName), ['penaltySinceDate', 'penaltySinceTime']);

    const lockMapped = parseHydroErrorPayload({
        error: { name: 'ValidationError', message: 'Field {0} validation failed. ({2})', params: ['lockAt', null, '冲突'] },
    });
    assert.equal(lockMapped.fieldErrors[0].fieldName, 'lock');
    assert.ok(lockMapped.summary.includes('冲突'));

    const localized = parseHydroErrorPayload(
        { error: { name: 'CustomError', message: 'Hello {0}', params: ['SitOJ'] } },
        { 'Hello {0}': '你好 {0}' },
    );
    assert.equal(localized.summary, '你好 SitOJ');

    assert.ok(parseHydroErrorPayload({ error: { name: 'UserNotFoundError', message: 'User not found' } }).summary.includes('用户不存在'));
    assert.ok(parseHydroErrorPayload({ error: { name: 'InvalidPasswordError', message: 'Invalid password' } }).summary.includes('密码错误'));
    assert.ok(parseHydroErrorPayload({ error: { name: 'DomainAlreadyExistError', message: 'exists' } }).summary.includes('团队 ID 已存在'));
    assert.ok(parseHydroErrorPayload({ error: { name: 'CsrfTokenError', message: 'csrf' } }).summary.includes('安全校验失败'));

    // 业务错精确映射到对应表单字段
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'InvalidPasswordError', message: 'Invalid password' } }, undefined, ['uname', 'password']).fieldErrors.map((f) => f.fieldName),
        ['password'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'InvalidPasswordError', message: 'Invalid password' } }, undefined, ['current', 'password', 'verifyPassword']).fieldErrors.map((f) => f.fieldName),
        ['current'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'UserNotFoundError', message: 'not found' } }, undefined, ['mail']).fieldErrors.map((f) => f.fieldName),
        ['mail'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'VerifyPasswordError', message: 'mismatch' } }, undefined, ['password', 'verifyPassword']).fieldErrors.map((f) => f.fieldName),
        ['verifyPassword'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'DomainAlreadyExistError', message: 'exists' } }, undefined, ['id', 'name']).fieldErrors.map((f) => f.fieldName),
        ['id'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'ProblemAlreadyExistError', message: 'exists' } }, undefined, ['pid', 'title']).fieldErrors.map((f) => f.fieldName),
        ['pid'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'ProblemNotFoundError', message: 'missing' } }, undefined, ['pids', 'title']).fieldErrors.map((f) => f.fieldName),
        ['pids'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'InvalidJoinInvitationCodeError', message: 'bad code' } }, undefined, ['code']).fieldErrors.map((f) => f.fieldName),
        ['code'],
    );
    assert.deepEqual(
        parseHydroErrorPayload({ error: { name: 'FileTooLargeError', message: 'too large' } }, undefined, ['code', 'file']).fieldErrors.map((f) => f.fieldName),
        ['file'],
    );
    // 字段不在当前表单中时应回退为全局 Toast（fieldErrors 为空）
    assert.equal(
        parseHydroErrorPayload({ error: { name: 'ProblemNotFoundError', message: 'missing' } }, undefined, ['title']).fieldErrors.length,
        0,
    );
});

test('frontend guard integration stays dependency-free and follows accessibility rules', () => {
    const pageEntry = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-theme.page.ts'), 'utf-8');
    const guardSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-form-guard.ts'), 'utf-8');
    const cssSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-theme.css'), 'utf-8');
    const rosterTpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates/sitoj_roster_sync.html'), 'utf-8');
    const gradeTpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates/sitoj_grade_export.html'), 'utf-8');

    assert.ok(pageEntry.includes("import { initSitOjFormGuard } from './sitoj-form-guard';"));
    assert.ok(pageEntry.includes('initSitOjFormGuard()'));

    assert.ok(!guardSrc.includes("from 'vj/"));
    assert.ok(guardSrc.includes("Accept: 'application/json'"));
    assert.ok(guardSrc.includes("'novalidate'"));
    assert.ok(guardSrc.includes("'aria-invalid'"));
    assert.ok(guardSrc.includes('form.submit = () =>'));
    assert.ok(guardSrc.includes('sitoj-field-shake'));
    assert.ok(guardSrc.includes('sitoj-toast'));
    assert.ok(guardSrc.includes('MutationObserver'));
    assert.ok(!guardSrc.includes('sitoj-form-summary'), '应彻底移除旧的顶部大红框');

    assert.ok(!cssSrc.includes('sitoj-form-summary'), '样式中应彻底移除旧的顶部大红框');
    assert.ok(cssSrc.includes('@keyframes sitoj-shake'));
    assert.ok(cssSrc.includes('.sitoj-field-shake'));
    assert.ok(cssSrc.includes('.sitoj-field-invalid'));
    assert.ok(cssSrc.includes('.sitoj-toast'));
    assert.ok(cssSrc.includes('prefers-reduced-motion'));
    assert.ok(cssSrc.includes(':user-invalid'));
    assert.ok(cssSrc.includes('.sitoj-visually-hidden'));

    const toolsSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/tools.ts'), 'utf-8');

    assert.ok(rosterTpl.includes('data-sitoj-submit="native"'));
    assert.ok(rosterTpl.includes('data-sj-tool="roster-sync"'));
    assert.ok(!rosterTpl.includes('sitoj-form-summary'), '花名册页应彻底移除旧的顶部大红框');
    assert.ok(gradeTpl.includes('data-sitoj-submit="native"'));
    assert.ok(gradeTpl.includes('data-sj-tool="grade-export"'));
    assert.ok(!gradeTpl.includes('sitoj-form-summary'), '成绩导出页应彻底移除旧的顶部大红框');
    assert.ok(gradeTpl.includes('sitoj-grade-table-wrap'));
    assert.ok(gradeTpl.includes('sitoj-selected-count'));
    assert.ok(toolsSrc.includes('triggerShake'), '模块化教务工具脚本应复用 sitoj-form-guard 的 triggerShake 反馈');
    assert.ok(toolsSrc.includes('sitoj-field-shake'), '模块化教务工具脚本应清理 sitoj-field-shake 状态');
});
