const assert = require('node:assert/strict');
const { test } = require('node:test');
const { api, request, visit, event } = require('./hydro.cjs');

test('A · 私有团队的访客免邮件注册，学号可忽略大小写登录，重号时不选择任何账号', async () => {
    const { UserModel: users, DomainModel: teams } = api;
    const body = { uname: 'maple', studentId: 'Ab.2027', realName: '林同学', password: 'local-only', verifyPassword: 'local-only' };
    const { session } = await visit('/register/sitoj', { uid: 0, body });
    const user = await users.getByEmail('system', 'ab.2027@sitoj.local');
    assert.equal(user.uname, 'maple');
    assert.equal(session.uid, user._id);
    assert.equal((await teams.getDictUserByDomainId(user._id)).system.displayName, '林同学');
    assert.equal(await teams.getMultiUserInDomain('alpha', { uid: user._id }).next(), null);
    async function login(uname) {
        const h = await request('/login', { uid: 0, body: { uname } });
        await event('handler/before/UserLogin#post', h);
        return users.getByUname('alpha', h.args.uname);
    }
    assert.equal((await login('aB.2027'))._id, user._id);
    assert.equal(await login('aBX2027'), null);
    await users.setById(2, { studentId: 'AB.2027' });
    assert.equal(await login('ab.2027'), null);
});

test('A · 存量用户名占用学号时保留草稿，启用验证码时 GET 和 POST 均转原生注册', async () => {
    const body = { uname: 'student', studentId: 'Teacher', password: 'local-only', verifyPassword: 'local-only' };
    const register = body => visit('/register/sitoj', { uid: 0, body });
    const { response } = await register(body);
    assert.equal(response.body.errorField, 'studentId');
    assert.equal(response.body.formValues.uname, 'student');
    assert.doesNotMatch(JSON.stringify(response.body), /local-only/);
    await api.SystemModel.set('turnstile.sitekey', 'configured');
    try {
        assert.equal((await register()).response.redirect, '/register');
        assert.equal((await register({ ...body, studentId: 'free' })).response.redirect, '/register');
        assert.equal(await api.UserModel.getByUname('system', 'student'), null);
    } finally {
        await api.SystemModel.del('turnstile.sitekey');
    }
});

const join = '/home/domain/join-by-code';
const invite = { method: 2, role: 'default', code: 'class-entry', group: '旁听' };

test('A · 退队后可凭单码重新加入，封禁成员即使已退队仍不可加入', async () => {
    const { UserModel: users, DomainModel: teams } = api;
    const uid = await users.create('reader@example.org', 'reader', 'local-only');
    await users.updateGroup('alpha', '旁听', [2]);
    await teams.edit('alpha', { _join: invite });
    await teams.addRole('alpha', 'banned', 0n);
    const enter = () => visit(join, { uid, body: { code: 'class-entry' }, json: true });
    for (const joined of [true, false]) {
        await teams.setUserInDomain('alpha', uid, { role: 'banned', join: joined });
        assert.equal((await enter()).response.status, 403, '封禁状态应优先于成员状态 join=' + joined);
        assert.equal((await teams.getMultiUserInDomain('alpha', { uid }).next()).role, 'banned');
    }
    await teams.setUserInDomain('alpha', uid, { join: false, role: 'guest' });
    assert.equal((await enter()).response.body.domainId, 'alpha');
    assert.equal((await teams.getDictUserByDomainId(uid)).alpha.role, 'default');
    assert.deepEqual((await users.listGroup('alpha')).find(g => g.name === '旁听').uids, [2, uid]);
});
