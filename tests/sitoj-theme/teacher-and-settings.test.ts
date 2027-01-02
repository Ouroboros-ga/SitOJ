import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    buildRoleSummaries,
    buildTeacherSwitchList,
    filterValidGroupMemberUids,
    formatLocalDateTimeInput,
    mapTeacherPathForTeamSwitch,
    normalizeSettingsTab,
    parseLocalDateTime,
    validateGroupName,
    validateMemberInlineUpdate,
    validateTeamBasicSettings,
    type TeacherTeamCapability,
} from '../../src/sitoj-theme/lib/teacher-core';
import { JOIN_METHOD_ALL, JOIN_METHOD_CODE, JOIN_METHOD_NONE } from '../../src/sitoj-theme/lib/teams-core';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

test('mapTeacherPathForTeamSwitch preserves teacher subpages when authorized and falls back safely otherwise', () => {
    const adminTarget: TeacherTeamCapability = {
        id: 'c_2026_2',
        name: 'C++ 2 班',
        canTeach: true,
        canManageDomain: true,
        canCreateHomework: true,
        canCreateContest: true,
        canCreateProblem: true,
        canCreateTraining: true,
    };
    const setterOnlyTarget: TeacherTeamCapability = {
        id: 'c_setter',
        name: '出题组',
        canTeach: true,
        canManageDomain: false,
        canCreateHomework: false,
        canCreateContest: false,
        canCreateProblem: true,
        canCreateTraining: true,
    };
    const studentOnlyTarget: TeacherTeamCapability = {
        id: 'c_student',
        name: '旁听班',
        canTeach: false,
        canManageDomain: false,
    };

    // 有管理权限的课程团队保留子页与安全参数
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/teaching', {}, adminTarget), '/d/c_2026_2/teaching');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/domain/user', {}, adminTarget), '/d/c_2026_2/domain/user');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/domain/roster-sync', {}, adminTarget), '/d/c_2026_2/domain/roster-sync');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/domain/grade-export', {}, adminTarget), '/d/c_2026_2/domain/grade-export');
    assert.equal(
        mapTeacherPathForTeamSwitch('/d/c_1/domain/settings', { tab: 'groups' }, adminTarget),
        '/d/c_2026_2/domain/settings?tab=groups',
    );
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/homework/create', {}, adminTarget), '/d/c_2026_2/homework/create');
    assert.equal(
        mapTeacherPathForTeamSwitch('/d/c_1/homework/65f000000000000000000001/edit', {}, adminTarget),
        '/d/c_2026_2/homework?manage=1&here=1',
    );

    // 仅具备出题权限时：成员/设置/作业创建安全回退至 /teaching，但新建题目可保留
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/domain/settings', { tab: 'basic' }, setterOnlyTarget), '/d/c_setter/teaching');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/homework/create', {}, setterOnlyTarget), '/d/c_setter/teaching');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/problem/create', {}, setterOnlyTarget), '/d/c_setter/problem/create');

    // 无教学权限的目标团队安全回退至团队首页
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/domain/grade-export', {}, studentOnlyTarget), '/d/c_student');
    assert.equal(mapTeacherPathForTeamSwitch('/d/c_1/p', {}, studentOnlyTarget), '/d/c_student/p');

    // buildTeacherSwitchList 只列出可管理的教学团队与当前团队
    const list = buildTeacherSwitchList('/d/c_1/domain/user', {}, [adminTarget, setterOnlyTarget, studentOnlyTarget], 'c_2026_2');
    assert.deepEqual(list.map((t) => t.id), ['c_2026_2', 'c_setter']);
    assert.equal(list[0].current, true);
    assert.equal(list[0].href, '/d/c_2026_2/domain/user');
    assert.equal(list[1].href, '/d/c_setter/teaching');
});

test('validateTeamBasicSettings builds real Hydro _join payloads and enforces role/group/code rules', () => {
    assert.equal(normalizeSettingsTab('GROUPS'), 'groups');
    assert.equal(normalizeSettingsTab('unknown'), 'basic');

    // 关闭自行加入 -> _join 为 null
    const closed = validateTeamBasicSettings({
        name: '2026 算法设计 1 班',
        bulletin: '请按时提交每周作业',
        shareMode: 'none',
        joinMethod: JOIN_METHOD_NONE,
    }, { validRoleIds: ['default', 'student', 'teacher', 'banned'], validGroupNames: ['1 班'] });
    assert.equal(closed.ok, true);
    if (closed.ok) {
        assert.equal(closed.data._join, null);
        assert.equal(closed.data.share, '');
    }

    // 凭邀请码加入 + 有效期 + 默认分组 + 自定义外部引用
    const withCode = validateTeamBasicSettings({
        name: '2026 算法设计 1 班',
        bulletin: '欢迎',
        shareMode: 'custom',
        shareCustom: 'c_2026_2, system',
        joinMethod: JOIN_METHOD_CODE,
        joinCode: 'ALG2026',
        joinRole: 'student',
        joinGroup: '1 班',
        joinExpire: '2026-10-01T23:59',
    }, { validRoleIds: ['default', 'student', 'teacher', 'banned'], validGroupNames: ['1 班'], tzOffsetMinutes: 480 });
    assert.equal(withCode.ok, true);
    if (withCode.ok) {
        assert.equal(withCode.data.share, 'c_2026_2,system');
        assert.equal(withCode.data._join?.method, JOIN_METHOD_CODE);
        assert.equal(withCode.data._join?.code, 'ALG2026');
        assert.equal(withCode.data._join?.role, 'student');
        assert.equal(withCode.data._join?.group, '1 班');
        assert.ok(withCode.data._join?.expire instanceof Date);
        assert.equal(formatLocalDateTimeInput(withCode.data._join?.expire, 480), '2026-10-01T23:59');
    }

    // 拦截 banned 角色、非法邀请码、不存在的分组和非法日期
    const badRole = validateTeamBasicSettings({
        name: '测试班',
        joinMethod: JOIN_METHOD_ALL,
        joinRole: 'banned',
    }, { validRoleIds: ['default', 'banned'], validGroupNames: [] });
    assert.equal(badRole.ok, false);

    const badCode = validateTeamBasicSettings({
        name: '测试班',
        joinMethod: JOIN_METHOD_CODE,
        joinCode: 'ab!',
    }, { validRoleIds: ['default'], validGroupNames: [] });
    assert.equal(badCode.ok, false);

    const badGroup = validateTeamBasicSettings({
        name: '测试班',
        joinMethod: JOIN_METHOD_ALL,
        joinGroup: '不存在的组',
    }, { validRoleIds: ['default'], validGroupNames: ['1 班'] });
    assert.equal(badGroup.ok, false);

    assert.equal(parseLocalDateTime('2026-02-30T10:00'), 'invalid');
});

test('group management and member inline update enforce security boundaries', () => {
    assert.equal(validateGroupName('1 班', ['2 班']).ok, true);
    assert.equal(validateGroupName('12345', []).ok, false);
    assert.equal(validateGroupName('1班,2班', []).ok, false);
    assert.equal(validateGroupName('1 班', ['1 班']).ok, false);

    assert.deepEqual(filterValidGroupMemberUids(['10', '20', '999', '10', 'abc'], [10, 20, 30]), [10, 20]);

    // 正常修改成员显示名与分组
    const ok = validateMemberInlineUpdate(
        { uid: '12', displayName: '张三（计科 1 班）', groups: ['1 班', '实验组'] },
        {
            domainOwner: 1,
            actorUid: 2,
            targetExists: true,
            targetEntry: { role: 'student', join: true },
            validGroupNames: ['1 班', '2 班', '实验组'],
        },
    );
    assert.equal(ok.ok, true);
    if (ok.ok) {
        assert.equal(ok.data.uid, 12);
        assert.deepEqual(ok.data.groups, ['1 班', '实验组']);
    }

    // 禁止误改已封禁成员
    const banned = validateMemberInlineUpdate(
        { uid: 12, displayName: '试图解封', groups: [] },
        {
            domainOwner: 1,
            actorUid: 2,
            targetExists: true,
            targetEntry: { role: 'banned', join: false },
            validGroupNames: ['1 班'],
        },
    );
    assert.equal(banned.ok, false);

    // 禁止非负责人修改团队负责人
    const ownerBlocked = validateMemberInlineUpdate(
        { uid: 1, displayName: '篡改负责人', groups: [] },
        {
            domainOwner: 1,
            actorUid: 2,
            targetExists: true,
            targetEntry: { role: 'default', join: true },
            validGroupNames: ['1 班'],
        },
    );
    assert.equal(ownerBlocked.ok, false);

    // 角色统计
    const roles = buildRoleSummaries(
        ['default', 'student', 'teacher', 'guest'],
        [{ uid: 1, role: 'default' }, { uid: 2, role: 'student' }, { uid: 3, role: 'student' }],
        1,
    );
    assert.equal(roles.find((r) => r.id === 'root')?.count, 1);
    assert.equal(roles.find((r) => r.id === 'student')?.count, 2);
});

test('teacher layout eliminates double sidebar nesting and :has(#sitoj-grade-form) hack', () => {
    const basicHtml = readFileSync(resolve(repoRoot, 'src/sitoj-theme/templates/layout/basic.html'), 'utf-8');
    const domainBaseHtml = readFileSync(resolve(repoRoot, 'src/sitoj-theme/templates/domain_base.html'), 'utf-8');
    const teachingCss = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/teaching.css'), 'utf-8');
    const settingsHtml = readFileSync(resolve(repoRoot, 'src/sitoj-theme/templates/sitoj_settings.html'), 'utf-8');
    const membersHtml = readFileSync(resolve(repoRoot, 'src/sitoj-theme/templates/sitoj_members.html'), 'utf-8');

    assert.ok(basicHtml.includes('data-sj-faculty-switch'), '教师左栏顶部应提供全局快速切班选择器');
    assert.ok(!domainBaseHtml.includes('sj-nested'), 'domain_base.html 不得再嵌套 .sj-nested 二级侧栏');
    assert.ok(!teachingCss.includes(':has(#sitoj-grade-form)'), 'teaching.css 应彻底移除 :has(#sitoj-grade-form) hack');
    assert.ok(!teachingCss.includes(':has(#sitoj-bridge-form)'), 'teaching.css 应彻底移除 :has(#sitoj-bridge-form) hack');
    assert.ok(settingsHtml.includes('基础信息与入队') && settingsHtml.includes('代码共享规则') && settingsHtml.includes('分组与角色'));
    assert.ok(membersHtml.includes('同步花名册') && membersHtml.includes('管理分组') && membersHtml.includes('团队设置'));
});
