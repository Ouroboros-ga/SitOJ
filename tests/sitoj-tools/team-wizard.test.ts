import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildInviteShareText,
    buildTeamCreationPlan,
    generateInviteCode,
    HYDRO_PERM,
    validateInviteCode,
    validateTeamId,
} from '../../src/sitoj-tools/lib/team-wizard';

test('validateTeamId enforces HydroOJ domain ID rules and blocks system', () => {
    assert.equal(validateTeamId('c_2026_1'), null);
    assert.equal(validateTeamId('acmTeam'), null);
    assert.ok(validateTeamId('') !== null);
    assert.ok(validateTeamId(' c_2026 ') !== null);
    assert.ok(validateTeamId('system') !== null);
    assert.ok(validateTeamId('SYSTEM') !== null);
    assert.ok(validateTeamId('abc') !== null);
    assert.ok(validateTeamId('1team') !== null);
    assert.ok(validateTeamId('c-2026') !== null);
});

test('validateInviteCode and generateInviteCode work as expected', () => {
    assert.equal(validateInviteCode('Abc12345'), null);
    assert.ok(validateInviteCode('123') !== null);
    assert.ok(validateInviteCode('bad-code') !== null);
    const code = generateInviteCode(8);
    assert.equal(code.length, 8);
    assert.equal(validateInviteCode(code), null);
});

test('buildTeamCreationPlan configures course preset as private with student and default roles', () => {
    const res = buildTeamCreationPlan({
        domainId: 'c_2026_1',
        name: '2026秋 C语言1班',
        preset: 'course',
        enableInviteCode: true,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.plan.isPrivate, true);
    assert.equal(res.plan.share, '');
    assert.ok(res.plan.roles !== null);
    assert.equal(res.plan.roles!.guest, HYDRO_PERM.PERM_NONE);
    // default 与 student 同步授权，保证花名册同步与邀请码加入均立即可用。
    assert.equal(res.plan.roles!.default, res.plan.roles!.student);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_VIEW) !== 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_SUBMIT_PROBLEM) !== 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_ATTEND_HOMEWORK) !== 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_VIEW_TRAINING) !== 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_CREATE_PROBLEM) === 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_VIEW_PROBLEM_HIDDEN) === 0n);
    assert.ok((res.plan.roles!.student & HYDRO_PERM.PERM_EDIT_DOMAIN) === 0n);

    assert.ok(res.plan.joinSettings !== null);
    assert.equal(res.plan.joinSettings!.method, 2);
    assert.equal(res.plan.joinSettings!.role, 'student');
    assert.ok(res.plan.joinSettings!.code && res.plan.joinSettings!.code.length === 8);
    assert.ok(res.plan.bulletin.includes('2026秋 C语言1班'));
});

test('buildTeamCreationPlan configures team preset strictly private and non-shareable', () => {
    const res = buildTeamCreationPlan({
        domainId: 'acm_team',
        name: 'ACM 集训队',
        preset: 'team',
        enableInviteCode: false,
        allowExternalShare: true,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.plan.isPrivate, true);
    assert.equal(res.plan.share, '', '集训/出题组预设必须强制禁止外部引用防泄题');
    assert.equal(res.plan.joinSettings, null);
    assert.equal(res.plan.roles!.guest, HYDRO_PERM.PERM_NONE);
    assert.ok((res.plan.roles!.setter & HYDRO_PERM.PERM_CREATE_PROBLEM) !== 0n);
    assert.ok((res.plan.roles!.setter & HYDRO_PERM.PERM_VIEW_PROBLEM_HIDDEN) !== 0n);
    assert.ok((res.plan.roles!.setter & HYDRO_PERM.PERM_CREATE_CONTEST) !== 0n);
    assert.ok((res.plan.roles!.setter & HYDRO_PERM.PERM_CREATE_TRAINING) !== 0n);
    assert.ok((res.plan.roles!.member & HYDRO_PERM.PERM_CREATE_PROBLEM) === 0n);
});

test('buildTeamCreationPlan configures public preset and invite share text', () => {
    const res = buildTeamCreationPlan({
        domainId: 'open_dp',
        name: 'DP 公开练习',
        preset: 'public',
        enableInviteCode: false,
        allowExternalShare: true,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.plan.isPrivate, false);
    assert.equal(res.plan.roles, null);
    assert.equal(res.plan.share, '*');
    assert.deepEqual(res.plan.joinSettings, {
        method: 1,
        role: 'default',
        group: '',
        expire: null,
    });

    const msg = buildInviteShareText('C语言1班', 'http://10.12.0.194:23333/d/c_2026_1/domain/join', 'AbCd1234');
    assert.ok(msg.includes('C语言1班'));
    assert.ok(msg.includes('AbCd1234'));
});
