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

test('A · 同码团队须明确选择，GET 不展示团队，连续尝试受限', async t => {
    const { UserModel: users, DomainModel: teams } = api;
    const uid = await users.create('twin@example.org', 'twin', 'local-only');
    const code = 'two-classes';
    for (const id of ['alpha', 'beta']) await teams.edit(id, { _join: { method: 2, role: 'default', code } });
    const visitJoin = body => visit(join, { uid, body, query: { code }, ip: '127.0.0.7', json: true });
    assert.deepEqual((await visitJoin()).response.body.candidates, []);
    const choice = (await visitJoin({ code })).response.body;
    assert.deepEqual(choice.candidates.map(c => c.id).sort(), ['alpha', 'beta']);
    assert.deepEqual(Object.keys(await teams.getDictUserByDomainId(uid)), ['system']);
    assert.equal((await visitJoin({ code, target: 'beta' })).response.body.domainId, 'beta');
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const attempt = () => visit(join, { uid, ip: '127.0.0.8', body: { code: 'wrong' }, json: true });
    for (let n = 0; n < 10; n++) assert.equal((await attempt()).response.status, 400);
    await assert.rejects(attempt(), api.OpcountExceededError);
});

const start = new Date(Date.now() - 3600_000);
const end = new Date(Date.now() + 3600_000);
async function page(template, options, body = {}, path = '/') {
    const h = await request(path, options);
    Object.assign(h.response, { template, body });
    await event('handler/after', h);
    return h;
}

test('A · 全校作业、比赛、题单仅汇总已加入且可见的课程，切队保留列表路径', async () => {
    const { DomainModel: teams, UserModel: users, ContestModel: contests, TrainingModel: training } = api;
    const uid = await users.create('auditor@example.org', 'auditor', 'local-only');
    await users.setById(uid, { pinnedDomains: ['alpha', 'beta'] });
    await teams.setUserRole('alpha', uid, 'default', true);
    for (const id of ['system', 'alpha', 'beta']) {
        await training.add(id, id + '-training', '简介', 2, [{ _id: 1, title: '第一章', pids: [1], requireNids: [] }]);
        for (const rule of ['homework', 'acm']) {
            await contests.add(id, id + '-' + rule, '内容', 2, rule, start, end, [1], false,
                { assign: [], ...(rule === 'homework' ? { penaltySince: end } : {}) });
        }
    }
    for (const kind of ['training', 'contest', 'homework']) {
        const h = await page(kind + '_main.html', { domainId: 'system', uid }, {}, '/' + kind);
        assert.deepEqual(h.response.body.items.map(item => item.group).sort(), ['alpha', '全校公共']);
        assert.equal(h.UiContext.sit.teamSwitch.alpha, '/d/alpha/' + kind);
    }
});

test('B · 500 道题按全库统计知识点，跨团队隔离，支持分层与旧难度链接，编辑后更新', async () => {
    const { ProblemModel: problems, DomainModel: teams } = api;
    await teams.add('library', 2, '题库', '');
    for (let i = 1; i <= 500; i++) {
        await problems.addWithId('library', i, 'P' + i, '题目' + i, '', 2,
            [i <= 20 ? '数组' : '递归'], { difficulty: i <= 11 ? i - 1 : 4 });
    }
    await problems.add('library', '', '待发布', '', 2, ['保密'], { hidden: true });
    async function list(level, domainId = 'library') {
        const h = await request('/p', { domainId, query: { level } });
        const filter = { hidden: { $ne: true } };
        await event('problem/list', filter, h);
        const pdocs = await problems.getMulti(domainId, filter).sort({ docId: 1 }).limit(20).toArray();
        Object.assign(h.response, { template: 'problem_main.html', body: { pdocs, page: 1 } });
        await event('handler/after', h);
        return h.response.body;
    }
    const first = await list('');
    assert.equal(first.items.length, 20);
    assert.deepEqual(first.topicStats, [{ tag: '递归', count: 480 }, { tag: '数组', count: 20 }]);
    assert.deepEqual((await list('', 'beta')).topicStats, []);
    assert.deepEqual((await list('challenge')).items.map(p => p.pid), ['P10', 'P11']);
    for (let n = 0; n <= 10; n++) {
        assert.equal((await list(String(n))).items[0].pid, 'P' + (n + 1));
    }
    await problems.edit('library', 500, { tag: ['数组'] });
    await event('handler/after/ProblemEdit#post', await request('/p/500/edit', { domainId: 'library', body: {} }));
    assert.deepEqual((await list('intro')).topicStats, [{ tag: '递归', count: 479 }, { tag: '数组', count: 21 }]);
});

test('B · 原生提交列表按 tid 和语言选中下拉项，翻页仍保留这两个条件', async () => {
    const tid = await api.ContestModel.add('alpha', '程序设计周赛', '', 2, 'acm', start, end, [1], false, { assign: [] });
    const h = await request('/record', { query: { tid: String(tid), lang: 'c', page: '2' } });
    await h.get(h.args);
    await event('handler/after', h);
    const d = h.response.body;
    assert.equal(h.response.template, 'sitoj_records.html');
    assert.equal(d.eventOptions.find(e => e.selected).value, String(tid));
    assert.equal(d.langOptions.find(e => e.selected).value, 'c');
    const previous = new URL(d.previous, 'https://local.invalid');
    assert.equal(previous.searchParams.get('tid'), String(tid));
    assert.equal(previous.searchParams.get('lang'), 'c');
});

test('B · 同一条历史评测仅在团队共享开启且双方都在队时向同学公开文本，禁止下载', async () => {
    const { RecordModel: records, UserModel: users, DomainModel: teams } = api;
    const uid = await users.create('owner@example.org', 'owner', 'local-only');
    const peer = await users.create('peer@example.org', 'peer', 'local-only');
    for (const id of [uid, peer]) await teams.setUserRole('alpha', id, 'default', true);
    const pid = await api.ProblemModel.add('alpha', '', '求和', '题面', 2);
    const rid = await records.add('alpha', pid, uid, 'c', 'int secret;', false);
    await records.update('alpha', rid, { status: 1, score: 100 });
    async function detail(viewer) {
        const h = await request('/record/:rid', { uid: viewer, query: { rid: String(rid) } });
        await h.prepare(h.args);
        await event('handler/before/RecordDetail#get', h);
        await h.get(h.args);
        await event('handler/after/RecordDetail#get', h);
        assert.equal(h.response.template, 'sitoj_record.html');
        assert.equal(h.UiContext.sit.recordDetail.wsUrl, '/d/alpha/record-detail-conn?rid=' + rid);
        return h.response.body.sitojRecord;
    }
    assert.equal((await detail(uid)).rawCode, 'int secret;');
    assert.equal((await detail(peer)).rawCode, '');
    await visit('/domain/code-sharing', { body: { confirm: 'save', enabled: 'on' } });
    const shared = await detail(peer);
    assert.equal(shared.rawCode, 'int secret;');
    assert.equal(shared.downloadHref, '');
    await teams.setUserInDomain('alpha', uid, { join: false });
    assert.equal((await detail(peer)).rawCode, '');
    await teams.setUserRole('alpha', uid, 'default', true);
    await visit('/domain/code-sharing', { body: { confirm: 'save' } });
    assert.equal((await detail(peer)).rawCode, '');
});

test('B · 首页跨班切换只展示本班任务和排名，正式判题后更新练习记录与排行，试运行不计数', async () => {
    const { RecordModel: records, UserModel: users, DomainModel: teams, ProblemModel: problems } = api;
    const uid = await users.create('learner@example.org', 'learner', 'local-only');
    for (const id of ['red', 'blue']) {
        await teams.add(id, 2, id, '');
        await teams.setUserRole(id, uid, 'default', true);
        await problems.add(id, '', '练习', '', 2);
        await api.ContestModel.add(id, id + '作业', '', 2, 'homework', start, end, [1], false, { penaltySince: end, assign: [] });
    }
    const home = async domainId => (await page('main.html', { uid, domainId })).response.body;
    assert.deepEqual((await home('red')).todo.map(t => t.title), ['red作业']);
    assert.deepEqual((await home('blue')).todo.map(t => t.title), ['blue作业']);
    await records.add('red', 1, uid, 'c', 'sample', false, { type: 'pretest', input: ['1'] });
    assert.equal((await home('red')).practice.tried, 0);
    const rid = await records.add('red', 1, uid, 'c', 'official', false);
    const result = await records.update('red', rid, { status: 1, score: 100 });
    await event('record/change', result);
    const red = await home('red');
    assert.equal(red.practice.passed, 1);
    assert.equal(red.board.me.passed, 1);
    assert.deepEqual((await home('blue')).board.rows, []);
    await problems.edit('red', 1, { hidden: true });
    await event('handler/after/ProblemEdit#post', await request('/p/1/edit', { domainId: 'red', body: {} }));
    assert.deepEqual((await home('red')).board.rows, []);
});

const { render } = require('./render.cjs');
const statement = [
    '读入两数求和。![图](file://map.png)',
    '~~~input1', '1 2', '~~~', '~~~output1', '3', '~~~',
    '~~~input2', '2 3', '~~~', '~~~output2', '5', '~~~',
].join('\n');
async function problemPage(pid, query = {}) {
    const h = await request('/p/:pid', { params: { pid: String(pid) }, query });
    await h._prepare(h.args);
    await h.get(h.args);
    await event('handler/after', h);
    return h;
}
async function sampleProblem() {
    const pid = await api.ProblemModel.add('alpha', '', '两数和', statement, 2);
    await api.ProblemModel.edit('alpha', pid, {
        config: 'type: default\nlangs: [c]\n', additional_file: [{ name: 'map.png', size: 135 }],
    });
    return pid;
}
test('B · 原生新增题目的 Markdown、附件与两组样例在首屏双栏中可见，文件题面保留原生页', async () => {
    const pid = await sampleProblem();
    const h = await problemPage(pid);
    assert.equal(h.response.template, 'sitoj_problem.html');
    const html = render(h);
    assert.match(html, /读入两数求和/);
    assert.match(html, /<img[^>]+src="[^"]+\/file\/map.png/);
    assert.doesNotMatch(html, /file:\/\//);
    assert.match(html, /附加文件[\s\S]*map.png/);
    assert.match(html, /<textarea[^>]+name="code"/);
    assert.match(html, /运行全部样例/);
    assert.equal((await problemPage(pid, { classic: '1' })).response.template, 'problem_detail.html');
    for (const ext of ['pdf', 'html']) {
        await api.ProblemModel.setStatements('alpha', pid, [{ name: 'zh.' + ext, lang: 'zh', file: 'task.' + ext }]);
        assert.equal((await problemPage(pid)).response.template, 'problem_detail.html');
    }
});

const { browserPage } = require('./browser.cjs');
test('B · 试运行请求 Hydro 原始记录推送，轮询仍排队时即可由 WebSocket 得到逐行差异', async t => {
    const h = await problemPage(await sampleProblem());
    const page = await browserPage(t, h);
    const rid = String(new api.ObjectId());
    const url = '/d/alpha/record/' + rid;
    await page.route('**/submit', route => route.fulfill({ json: { rid, url } }));
    await page.route('**/record/*', route => route.fulfill({ json: { rdoc: { _id: rid, status: 0 } } }));

    await page.fill('[name=code]', 'int main(){}');
    await page.click('button[name=pretest]');
    const ws = await page.socket.promise;
    const link = new URL(ws.url());
    assert.equal(link.pathname, '/d/alpha/record-detail-conn');
    assert.equal(link.searchParams.get('rid'), rid);
    // RecordDetailConnectionHandler defaults to HTML fragments unless noTemplate is enabled.
    assert.equal(api.Types.Boolean[0](link.searchParams.get('noTemplate')), true);
    assert.equal(await page.isDisabled('[data-run-all]'), true);
    ws.send(JSON.stringify({ rdoc: { _id: rid, status: 1, testCases: [{ status: 1, message: '4' }] } }));
    const row = page.locator('[data-results] tbody tr').first();
    await row.waitFor();
    assert.deepEqual(await row.locator('td').allTextContents(), ['1', '3', '4']);
    assert.equal(await page.isEnabled('[data-run-all]'), true);
});

test('B · 批量试运行共享忙碌锁，RE、TLE、CE 不能因输出相同误判，空白差异单列', async t => {
    const h = await problemPage(await sampleProblem());
    const page = await browserPage(t, h);
    const records = new Map();
    let outcomes, release;
    await page.route('**/submit', async route => {
        const params = new URLSearchParams(route.request().postData());
        const rid = String(new api.ObjectId());
        const [status, message] = outcomes.shift();
        records.set(rid, { _id: rid, status, testCases: [{ status, message }] });
        if (release) await release.promise;
        if (params.get('pretest') !== 'true') return route.abort();
        await route.fulfill({ json: { rid, url: '/d/alpha/record/' + rid } });
    });
    await page.route('**/record/*', route => route.fulfill({ json: { rdoc: records.get(route.request().url().split('/').pop()) } }));
    await page.fill('[name=code]', 'int main(){}');
    const run = page.locator('[data-run-all]');
    const output = page.locator('[data-results]');
    outcomes = [[6, '3'], [3, '5']];
    release = Promise.withResolvers();
    await run.click();
    for (const selector of ['button[name=pretest]', '[data-sj-send]', '[data-run-all]']) assert.ok(await page.isDisabled(selector));
    release.resolve();
    await output.getByText(/通过 0 \/ 2/).waitFor();
    assert.match(await output.innerText(), /RE[\s\S]*TLE/);
    outcomes = [[7, '3']];
    await run.click();
    await output.getByText(/编译错误 CE/).first().waitFor();
    assert.match(await output.innerText(), /通过 0 \/ 2/);
    outcomes = [[1, '3'], [1, '5 ']];
    await run.click();
    await output.getByText(/通过 1 \/ 2/).waitFor();
    assert.match(await output.innerText(), /格式差异/);
    assert.equal(await page.isEnabled('[data-sj-send]'), true);
});

const settings = '/domain/settings';
test('C · 教师设置只显示一个当前入口，切班校验目标权限，拒绝高危角色并保留草稿', async () => {
    const { UserModel: users, DomainModel: teams, PERM } = api;
    const uid = await users.create('staff@example.org', 'staff', 'local-only');
    await teams.addRole('alpha', 'manager', PERM.PERM_EDIT_DOMAIN | PERM.PERM_DEFAULT);
    await teams.setUserRole('alpha', uid, 'manager', true);
    await teams.setUserRole('beta', uid, 'default', true);
    await teams.setUserRole('system', uid, 'root', true);
    const h = await visit(settings, { uid, query: { tab: 'groups' } });
    await event('handler/after', h);
    const site = h.UiContext.sit;
    assert.equal(site.faculty.filter(link => link.current).length, 1);
    assert.equal(site.teamSwitch.system, '/domain/settings?tab=groups');
    assert.match(site.teamSwitch.beta, /^\/d\/beta\/?$/);
    await assert.rejects(visit(settings, { uid, domainId: 'beta' }), api.PermissionError);
    assert.deepEqual(h.response.body.assignableRoles.map(r => r.id), ['default']);
    const body = { operation: 'save_basic', name: '基础课', joinCode: 'ABC2027', joinMethod: '2', joinRole: 'manager' };
    const invalid = (await visit(settings, { body })).response.body;
    assert.ok(invalid.errorMessage);
    assert.equal(invalid.basic.name, '基础课');
    assert.equal(invalid.basic.joinCode, 'ABC2027');
    assert.equal((await teams.get('alpha')).name, 'alpha');
});

test('C · 保存团队基础信息后，入队分组随改名和清空同步更新', async () => {
    await api.DomainModel.add('class1', 2, '初始班', '');
    const edit = async body => {
        const h = await visit(settings, { domainId: 'class1', body });
        assert.ok(h.response.redirect, h.response.body.errorMessage);
    };
    await edit({ operation: 'create_group', groupName: '一组', uids: ['2'] });
    await edit({ operation: 'save_basic', name: '算法课', bulletin: '开课', joinCode: 'SIT2027',
        joinRole: 'default', joinMethod: '2', joinGroup: '一组' });
    const basic = (await visit(settings, { domainId: 'class1', query: { tab: 'basic' } })).response.body.basic;
    assert.deepEqual([basic.name, basic.bulletin, basic.joinMethod, basic.joinCode, basic.joinGroup],
        ['算法课', '开课', 2, 'SIT2027', '一组']);
    await edit({ operation: 'rename_group', oldGroupName: '一组', newGroupName: '甲组' });
    const read = async () => (await api.DomainModel.get('class1'))._join;
    assert.equal((await read()).group, '甲组');
    await edit({ operation: 'update_group_members', groupName: '甲组' });
    assert.ok(!(await read()).group);
    assert.equal((await read()).code, 'SIT2027');
    assert.deepEqual(await api.UserModel.listGroup('class1'), []);
});

test('C · 同一分组并发添加两位成员均保留，普通管理员不能改负责人或已退队、停用的成员', async () => {
    const { DomainModel: teams, UserModel: users, PERM } = api;
    const team = 'inline';
    await teams.add(team, 2, '成员管理', '');
    await teams.addRole(team, 'admin', PERM.PERM_DEFAULT | PERM.PERM_EDIT_DOMAIN);
    await teams.addRole(team, 'banned', 0n);
    async function member(name, role) {
        const uid = await users.create(name + '@example.org', name, 'local-only');
        await teams.setUserRole(team, uid, role, true);
        return uid;
    }
    const admin = await member('manager', 'admin');
    const a = await member('rowA', 'default');
    const b = await member('rowB', 'default');
    await users.updateGroup(team, '实验组', [2]);
    const update = (uid, displayName) => visit('/domain/member/inline-update', { domainId: team, uid: admin,
        body: { uid: String(uid), displayName, groups: ['实验组'] }, json: true });
    await Promise.all([update(a, '小林'), update(b, '小陈')]);
    assert.deepEqual(new Set((await users.listGroup(team))[0].uids), new Set([2, a, b]));
    const name = async uid => (await teams.getMultiUserInDomain(team, { uid }).next()).displayName;
    assert.equal(await name(a), '小林');
    await teams.setUserInDomain(team, a, { join: false });
    await teams.setUserRole(team, b, 'banned');
    for (const uid of [2, a, b]) {
        assert.equal((await update(uid, '覆盖')).response.status, 400);
        assert.notEqual(await name(uid), '覆盖');
    }
});

test('C · 花名册下载含 BOM，预览及无系统权限执行不建号，确认后可按学号查到成员和组别', async () => {
    const path = '/domain/roster-sync';
    const { UserModel: users, DomainModel: teams, PRIV } = api;
    const template = (await visit(path, { query: { template: '1' } })).response;
    assert.match(template.disposition, /sitoj-roster-template.csv/);
    assert.match(String(template.body), /^\uFEFF学号,姓名,分组,团队内显示名,初始密码/);
    const csv = String(template.body).split('\r\n')[0] + '\nS3001,王同学,一班,A12-甲队,local-only';
    const sync = async (uid, action) => (await visit(path, { uid, body: { action, csv } })).response.body;
    const find = () => users.getByUname('system', 'S3001');
    assert.ok((await sync(2, 'execute')).errorMessage);
    assert.equal(await find(), null);
    const uid = await users.create('registrar@example.org', 'registrar', 'local-only', undefined, undefined,
        PRIV.PRIV_USER_PROFILE | PRIV.PRIV_EDIT_SYSTEM);
    await teams.setUserRole('alpha', uid, 'root', true);
    assert.equal((await sync(uid, 'preview')).plan.summary.toCreate, 1);
    assert.equal(await find(), null);
    assert.ok((await sync(uid, 'execute')).result);
    const student = await find();
    assert.equal(student.mail.toLowerCase(), 's3001@sitoj.local');
    assert.equal((await teams.getDictUserByDomainId(student._id)).alpha.displayName, 'A12-甲队');
    assert.deepEqual((await users.listGroup('alpha', undefined, ['一班']))[0].uids, [student._id]);
    assert.equal((await sync(2, 'preview')).plan.summary.toSyncExisting, 1);
});

test('C · 三项成绩均分后合计 100%，混合 XCPC 和分数制时显示警示', async t => {
    const domainId = 'grades';
    await api.DomainModel.add(domainId, 2, '成绩单', '');
    for (const rule of ['acm', 'oi', 'ioi']) {
        await api.ContestModel.add(domainId, rule, '', 2, rule, start, end, [1], false, { assign: [] });
    }
    const h = await visit('/domain/grade-export', { domainId });
    await event('handler/after', h);
    const page = await browserPage(t, h);
    for (const input of await page.locator('[name=tids]').all()) await input.check();
    await page.getByText('均分权重').click();
    const fields = await page.locator('[name^=weight_]').all();
    assert.deepEqual((await Promise.all(fields.map(f => f.inputValue()))).sort(), ['0.33', '0.33', '0.34']);
    assert.match(await page.innerText('#sitoj-weight-sum'), /100%/);
    assert.ok(await page.isVisible('#sitoj-mixed-rule-warning'));
    await page.uncheck('[data-rule=acm]');
    assert.ok(await page.isHidden('#sitoj-mixed-rule-warning'));
});

const catalog = '/domain/publish/catalog';
const resolve = '/domain/publish/resolve';
test('D · 从本团队、总题库或题单选题，分页总数覆盖末页，未共享时禁止预览和引入', async () => {
    const { DomainModel: teams, UserModel: users, ProblemModel: problems } = api;
    const domainId = 'target';
    const uid = await users.create('editor@example.org', 'editor', 'local-only');
    await teams.add(domainId, uid, '课程', '');
    await problems.add(domainId, '', '本团队题', '', uid);
    for (let i = 1; i <= 21; i++) await problems.add('system', 'P' + i, '总题库' + i, '', 2, ['图论']);
    const tid = await api.TrainingModel.add('system', '图论专项', '', 2,
        [{ _id: 1, title: '图遍历', pids: [1], requireNids: [] }]);
    const get = async query => (await visit(catalog, { domainId, uid, query })).response;
    assert.equal((await get({})).body.pdocs[0].title, '本团队题');
    assert.equal((await get({ source: 'alpha' })).status, 403);
    const bank = (await get({ source: 'system', page: '2', topic: '图论' })).body;
    assert.deepEqual([bank.total, bank.ppcount, bank.pdocs.length, bank.canImport], [21, 2, 1, false]);
    const plan = (await get({ source: 'system', mode: 'trainings', tid: String(tid) })).body;
    assert.equal(plan.chapters[0].entries[0].title, '总题库1');
    assert.equal(plan.canImport, false);
    const publish = async mode => (await visit(resolve, { domainId, uid,
        body: { mode, hideImported: '1', items: [{ sourceDomainId: 'system', docId: 1 }] } })).response;
    for (const mode of ['preview', 'commit']) assert.equal((await publish(mode)).status, 403);
    await teams.edit('system', { share: domainId });
    assert.equal((await get({ source: 'system' })).body.canImport, true);
    assert.equal((await publish('preview')).body.items[0].title, '总题库1');
    assert.equal(await problems.count(domainId, {}), 1);
    assert.deepEqual((await publish('commit')).body.resolvedPids, [2]);
    assert.deepEqual((await publish('commit')).body.resolvedPids, [2]);
    assert.equal(await problems.count(domainId, {}), 2);
    const copy = await problems.get(domainId, 2);
    assert.equal(copy.hidden, true);
    assert.deepEqual(copy.reference, { domainId: 'system', pid: 1 });
});

test('D · 无脚本题单转换直接发布作业，再转比赛复用同一引用，取消公开和互看均生效', async t => {
    const { DomainModel: teams, ProblemModel: problems, TrainingModel: training, ContestModel: contests } = api;
    const path = '/domain/training-to-contest';
    await teams.add('source', 2, '来源', '');
    await teams.add('course', 2, '目标', '');
    await problems.add('source', 'P100', '求和', '题面', 2);
    const tid = await training.add('source', '循环', '', 2, [{ _id: 1, title: '求和', pids: [1], requireNids: [] }]);
    async function submit(targetType) {
        const h = await visit(path, { domainId: 'source', query: { targetType, tid: String(tid) } });
        await event('handler/after', h);
        const page = await browserPage(t, h, false);
        assert.ok(await page.isChecked('input[type=radio][value=' + targetType + ']'));
        assert.equal(await page.isDisabled('[name=endAt]'), targetType !== 'homework');
        await page.selectOption('[name=targetDomainId]', 'course');
        await page.selectOption('[name=hideScope]', targetType === 'homework' ? 'imported_only' : 'none');
        await page.uncheck('[name=autoHide]');
        if (targetType === 'contest') await page.uncheck('[name=allowViewCode]');
        const sent = page.waitForRequest(req => req.method() === 'POST');
        await page.click('#sitoj-bridge-submit-btn');
        const body = Object.fromEntries(new URLSearchParams((await sent).postData()));
        assert.equal(body.formMode, 'web');
        const result = (await visit(path, { domainId: 'source', body })).response.body;
        assert.ok(result.createdEvent, result.errorMessage);
        return contests.get('course', new api.ObjectId(result.createdEvent.viewUrl.split('/').pop()));
    }
    const hw = await submit('homework');
    assert.equal(hw.rule, 'homework');
    assert.equal(hw.sitojAutoUnhidePids, undefined);
    assert.equal((await problems.get('course', 1)).hidden, true);
    const contest = await submit('contest');
    assert.equal(contest.autoHide, false);
    assert.equal(contest.allowViewCode, false);
    assert.deepEqual(contest.pids, hw.pids);
    assert.equal(await problems.count('course', {}), 1);
    assert.equal((await problems.get('course', 1)).hidden, true);
});
