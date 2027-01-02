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
        const h = await request('/login', { uid: 0, body: { uname, password: body.password } });
        await event('handler/before/UserLogin#post', h);
        await h.post(h.args);
        return h.session.uid;
    }
    assert.equal(await login('aB.2027'), user._id);
    await assert.rejects(login('aBX2027'), api.UserNotFoundError);
    await users.setById(2, { studentId: 'AB.2027' });
    await assert.rejects(login('ab.2027'), api.UserNotFoundError);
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
    async function detail(viewer, query = {}) {
        const h = await request('/record/:rid', { uid: viewer, params: { rid: String(rid) }, query });
        await h.prepare(h.args);
        await event('handler/before/RecordDetail#get', h);
        await h.get(h.args);
        await event('handler/after/RecordDetail#get', h);
        assert.equal(h.response.template, 'sitoj_record.html');
        assert.equal(h.UiContext.sit.recordDetail.wsUrl, '/d/alpha/record-detail-conn?rid=' + rid);
        const record = h.response.body.sitojRecord;
        const html = render(h);
        assert.match(html, /100 分/);
        assert.equal(html.includes('int secret;'), Boolean(record.rawCode));
        return record;
    }
    assert.equal((await detail(uid)).rawCode, 'int secret;');
    assert.equal((await detail(peer)).rawCode, '');
    await assert.rejects(detail(peer, { download: '1' }), api.PermissionError);
    await visit('/domain/code-sharing', { body: { confirm: 'save', enabled: 'on' } });
    const shared = await detail(peer);
    assert.equal(shared.rawCode, 'int secret;');
    assert.equal(shared.downloadHref, '');
    await teams.addRole('alpha', 'reader', api.PERM.PERM_DEFAULT | api.PERM.PERM_READ_RECORD_CODE);
    await teams.setUserRole('alpha', peer, 'reader', true);
    const live = await request('/record-detail-conn', { uid: peer, query: { rid: String(rid), noTemplate: '1' } });
    const received = Promise.withResolvers();
    live.conn = { send: received.resolve };
    await event('handler/create/ws', live);
    await live.prepare(live.args);
    try {
        const payload = JSON.parse(await received.promise);
        assert.equal(payload.rdoc.status, 1);
        assert.equal(payload.rdoc.code, '');
    } finally { clearTimeout(live.disconnectTimeout); }
    await teams.setUserRole('alpha', peer, 'default', true);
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
    await api.ContestModel.add('red', '新增练习', '', 2, 'homework', start, end, [1], false, { penaltySince: end, assign: [] });
    const rid = await records.add('red', 1, uid, 'c', 'official', false);
    const result = await records.update('red', rid, { status: 1, score: 100 });
    await event('record/change', result);
    const red = await home('red');
    assert.deepEqual(red.todo.map(t => t.title).sort(), ['red作业', '新增练习']);
    assert.deepEqual((await home('blue')).todo.map(t => t.title), ['blue作业']);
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
    const zh = { name: 'zh.md', lang: 'zh', content: '中文版题面' };
    const en = { name: 'en.md', lang: 'en', content: 'Sum two integers' };
    await api.ProblemModel.setStatements('alpha', pid, [zh, en]);
    const english = render(await problemPage(pid, { lang: 'en' }));
    assert.match(english, /Sum two integers/);
    assert.doesNotMatch(english, /中文版题面/);
    await api.ProblemModel.setStatements('alpha', pid, [zh, { ...zh, name: 'details.md', content: '附录' }]);
    assert.equal((await problemPage(pid)).response.template, 'problem_detail.html');
    for (const ext of ['pdf', 'html']) {
        await api.ProblemModel.setStatements('alpha', pid, [{ name: 'zh.' + ext, lang: 'zh', file: 'task.' + ext }]);
        assert.equal((await problemPage(pid)).response.template, 'problem_detail.html');
    }
});

const { browserPage } = require('./browser.cjs');
test('B · 试运行请求 Hydro 原始记录推送，轮询仍排队时即可由 WebSocket 得到逐行差异', async t => {
    const pid = await sampleProblem();
    const h = await problemPage(pid);
    const page = await browserPage(t, h);
    const record = await api.RecordModel.add('alpha', pid, 2, 'c', 'int main(){}', false, { type: 'pretest', input: ['1 2'] });
    const rid = String(record);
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
    await api.RecordModel.update('alpha', record, { status: 1, testCases: [{ status: 1, message: '4' }] });
    const connection = await request('/record-detail-conn', { query: Object.fromEntries(link.searchParams) });
    connection.conn = { send: payload => ws.send(payload) };
    await connection.prepare(connection.args);
    t.after(() => clearTimeout(connection.disconnectTimeout));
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
    const viewer = await users.create('pupil@example.org', 'pupil', 'local-only');
    const readOnly = api.PERM.PERM_VIEW | api.PERM.PERM_VIEW_PROBLEM;
    await teams.addRole(domainId, 'readonly', readOnly);
    await teams.setUserRole(domainId, viewer, 'readonly', true);
    await assert.rejects(visit(catalog, { domainId, uid: viewer }), api.PermissionError);
    const importOne = () => visit(resolve, { domainId, uid: viewer,
        body: { mode: 'commit', items: [{ sourceDomainId: 'system', docId: 1 }] } });
    assert.equal((await importOne()).response.status, 403);
    await teams.addRole(domainId, 'assigner', readOnly | api.PERM.PERM_CREATE_HOMEWORK);
    await teams.setUserRole(domainId, viewer, 'assigner', true);
    assert.equal((await importOne()).response.status, 403);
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

async function restrictedCourse(source, target) {
    const { DomainModel: teams, UserModel: users, ProblemModel: problems, PERM } = api;
    const uid = await users.create(source + '@example.org', source, 'local-only');
    await teams.add(source, uid, '来源', '');
    await teams.add(target, 2, '课程', '');
    await teams.edit(source, { share: target });
    await teams.addRole(target, 'publisher', PERM.PERM_DEFAULT | PERM.PERM_CREATE_PROBLEM
        | PERM.PERM_CREATE_HOMEWORK | PERM.PERM_CREATE_CONTEST);
    await teams.setUserRole(target, uid, 'publisher', true);
    await problems.add(source, '', '新题', '公开', 2);
    await problems.add(source, '', '共享练习', '公开', 2);
    await problems.addWithId(target, 87321, '', '保留题', '', 2);
    const hidden = await problems.copy(source, 2, target, 'XARCHIVE', true);
    return { uid, hidden };
}

test('D · 外部选题预览与确认均拒绝不可见副本，获授维护权后复用原题', async () => {
    const source = 'publishfrom';
    const target = 'publishto';
    const { uid, hidden } = await restrictedCourse(source, target);
    const send = async (mode, items) => (await visit(resolve, { uid, domainId: target, body: { mode, items } })).response;
    const items = [1, 2].map(docId => ({ sourceDomainId: source, docId }));
    assert.equal((await send('preview', [{ docId: hidden }])).status, 400);
    const preview = await send('preview', items);
    const commit = await send('commit', items);
    for (const response of [preview, commit]) {
        assert.equal(response.status, 403);
        assert.match(response.body.error.message, /无权|权限/);
        assert.doesNotMatch(JSON.stringify(response.body), /87322|XARCHIVE/);
    }
    assert.equal(await api.ProblemModel.count(target, {}), 2);
    await api.ProblemModel.edit(target, hidden, { maintainer: [uid] });
    assert.equal((await send('preview', items)).body.items[1].targetDocId, hidden);
    assert.deepEqual((await send('commit', [items[1]])).body.resolvedPids, [hidden]);
});

async function convertTraining(domainId, targetDomainId, uid, tid, selectedDocIds, targetType, options = {}) {
    const body = {
        formMode: 'web', tid: String(tid), selectedDocIds: selectedDocIds.map(String), targetDomainId, targetType,
        title: '第一周', beginAt: '2030-04-01T08:00', endAt: '2030-04-02T08:00', hideScope: 'none', ...options,
    };
    return (await visit('/domain/training-to-contest', { domainId, uid, body })).response.body;
}

test('D · 题单转换按目标团队权限拦截隐藏副本和隐藏原题，拒绝时不写题目或活动', async () => {
    const source = 'bridgefrom';
    const target = 'bridgeto';
    const { uid, hidden } = await restrictedCourse(source, target);
    const { ProblemModel: problems, ContestModel: contests } = api;
    const backRef = await problems.copy(target, 87321, source);
    await problems.edit(target, 87321, { hidden: true });
    const tid = await api.TrainingModel.add(source, '入门', '', uid,
        [{ _id: 1, title: '练习', pids: [1, 2, backRef], requireNids: [] }]);
    const submit = (ids, type) => convertTraining(source, target, uid, tid, ids, type);
    const hw = await submit([1, 2], 'homework');
    const contest = await submit([1, backRef], 'contest');
    for (const response of [hw, contest]) {
        assert.equal(response.createdEvent, null);
        assert.match(response.errorMessage, /无权|权限/);
        assert.doesNotMatch(JSON.stringify(response), /\b8732[12]\b|XARCHIVE/);
    }
    assert.equal(await problems.count(target, {}), 2);
    assert.deepEqual(await contests.getMulti(target).toArray(), []);
    await problems.edit(target, hidden, { maintainer: [uid] });
    await problems.edit(target, 87321, { owner: uid });
    const accepted = await submit([2, backRef], 'homework');
    assert.ok(accepted.createdEvent, accepted.errorMessage);
    const [saved] = await contests.getMulti(target).toArray();
    assert.deepEqual(saved.pids, [hidden, 87321]);
});

test('D · 题单中同源引用只引入一次，作业、自动公开列表和比赛按首次出现的目标题号去重', async () => {
    const { DomainModel: teams, ProblemModel: problems, TrainingModel: training, ContestModel: contests } = api;
    const origin = 'dedupbank';
    const source = 'dedupfrom';
    const target = 'dedupto';
    for (const id of [origin, source, target]) await teams.add(id, 2, id, '');
    await teams.edit(origin, { share: target });
    for (const title of ['甲', '乙', '丙']) await problems.add(origin, '', title, '', 2);
    const ids = [];
    for (const pid of [1, 2, 1, 3, 3]) ids.push(await problems.copy(origin, pid, source));
    for (const pid of [2, 1]) await problems.copy(origin, pid, target);
    const tid = await training.add(source, '同源练习', '', 2, [{ _id: 1, title: '练习', pids: ids, requireNids: [] }]);
    for (const type of ['homework', 'contest']) {
        const result = await convertTraining(source, target, 2, tid, ids, type, { hideScope: 'all', autoHide: 'on' });
        assert.ok(result.createdEvent, result.errorMessage);
        const saved = await contests.get(target, new api.ObjectId(result.createdEvent.viewUrl.split('/').pop()));
        assert.deepEqual(saved.pids, [2, 1, 3]);
        assert.deepEqual(result.createdEvent.mappings.map(row => row.targetDisplayPid), ['2', '1', '2', '3', '3']);
        if (type === 'homework') assert.deepEqual(saved.sitojAutoUnhidePids, [2, 1, 3]);
        assert.equal(await problems.count(target, {}), 3);
        assert.equal(await problems.count(target, { hidden: true }), 3);
    }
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

test('D · 编辑合并待公开题号，截止前保持隐藏，单题写入失败仅重试该题', async () => {
    const { DomainModel: teams, ProblemModel: problems, ContestModel: contests } = api;
    const domainId = 'deadline';
    await teams.add(domainId, 2, '作业', '');
    for (const title of ['移除', '重试', '按期公开']) await problems.add(domainId, '', title, '', 2, [], { hidden: true });
    const tid = await contests.add(domainId, '练习', '', 2, 'homework', start, end, [1, 2], false,
        { penaltySince: end, sitojAutoUnhidePids: [1, 2] });
    const read = () => contests.get(domainId, tid);
    const hidden = async pid => (await problems.get(domainId, pid)).hidden;
    await contests.edit(domainId, tid, { pids: [2, 3] });
    const edit = await request('/homework/' + tid + '/edit', { domainId, body: { sitojAutoUnhidePids: '3' } });
    edit.response.redirect = '/d/deadline/homework/' + tid;
    await event('handler/after/HomeworkEdit#post', edit);
    assert.deepEqual((await read()).sitojAutoUnhidePids, [2, 3]);
    async function open() {
        const h = await request('/homework/' + tid, { domainId });
        h.response.body = { tdoc: await read() };
        await event('handler/after/HomeworkDetail#get', h);
    }
    await open();
    assert.ok(await hidden(3));
    const past = new Date(Date.now() - 1000);
    await contests.edit(domainId, tid, { endAt: past, penaltySince: past });
    const unblock = await require('./hydro.cjs').blockPublication(domainId, 2);
    try {
        await open();
        assert.deepEqual((await read()).sitojAutoUnhidePids, [2]);
        assert.ok(await hidden(2));
        assert.equal(await hidden(3), false);
    } finally { await unblock(); }
    await open();
    assert.deepEqual((await read()).sitojAutoUnhidePids, []);
    assert.equal(await hidden(2), false);
    assert.ok(await hidden(1));
});

test('E · 出题预检按 Hydro 文件名和配对规则处理真实 ZIP，拒绝重名、1001 项和膨胀超限', async t => {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const Zip = require('adm-zip');
    const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'sitoj-cases-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    async function plan(entries, manual = []) {
        const zip = new Zip();
        for (const [name, value] of entries) zip.addFile(name, Buffer.from(value));
        const filepath = path.join(dir, 'test.zip');
        await fs.writeFile(filepath, zip.toBuffer());
        const body = { sjAuthor: '1', id: '', manual: JSON.stringify(manual), deleted: '[]', fileBase: '[]' };
        const h = await request('/problem/author-plan', { body });
        h.request.files = { file: { filepath, size: (await fs.stat(filepath)).size } };
        await h.post(h.args);
        return h.response.body;
    }
    const pair = [['1.in', '1 2'], ['1.out', '3']];
    assert.equal((await plan(pair)).count, 1);
    assert.match((await plan(pair, ['1.in'])).error.message, /重名/);
    assert.match((await plan([['a#1.in', '1']])).error.message, /文件名/);
    assert.match((await plan(Array.from({ length: 1001 }, (_, n) => [n + '.in', '']))).error.message, /1000/);
    assert.match((await plan([['1.in', Buffer.alloc(134217729)]])).error.message, /128 MB/);
});

let channel = 0;
async function scoreboard(tid, domainId, uid, view = 'default', query = {}, json = false) {
    const h = await request('/contest/:tid/scoreboard/:view', {
        domainId, uid, json, params: { tid: String(tid), view }, query, ip: '127.0.1.' + ++channel,
    });
    await h.__prepare(h.args);
    await event('handler/before/ContestScoreboard#get', h);
    await h.get(h.args);
    await event('handler/after/ContestScoreboard#get', h);
    if (view === 'default') await event('handler/after', h);
    return h;
}

test('E · 封榜后不同渠道不得显示新成绩，拒绝无权实时查看或下载，解榜后使用不含身份的别名', async () => {
    const { DomainModel: teams, UserModel: users, ContestModel: contests, ObjectId } = api;
    const domainId = 'frozen';
    await teams.add(domainId, 2, '校赛', '');
    const viewer = await users.create('audience@example.org', 'audience', 'local-only');
    await teams.addRole(domainId, 'viewer', api.PERM.PERM_DEFAULT & ~api.PERM.PERM_VIEW_USER_PRIVATE_INFO);
    await teams.setUserRole(domainId, viewer, 'viewer', true);
    const uid = await users.create('player@example.org', 'S20270980', 'local-only', 781234);
    await teams.setUserRole(domainId, uid, 'default', true);
    await api.ProblemModel.add(domainId, '', '竞赛题', '', 2);
    const tid = await contests.add(domainId, '校赛', '', 2, 'strictioi', start, new Date(Date.now() - 10000), [1], false,
        { assign: [], lockAt: new Date(Date.now() - 600000) });
    await contests.attend(domainId, tid, uid);
    await contests.updateStatus(domainId, tid, uid, ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 120), 1,
        { score: 97, status: 2, subtasks: { 1: { score: 97, status: 2 } } });
    const open = (view, query, json) => scoreboard(tid, domainId, viewer, view, query, json);
    for (const [query, json] of [[{}, false], [{ classic: '1' }, false], [{ pjax: '1' }, false], [{}, true]]) {
        const h = await open('default', query, json);
        assert.deepEqual(h.response.body.rows, [[]]);
        assert.doesNotMatch(JSON.stringify(h.response.body), /S20270980|781234|"score":97/);
    }
    for (const view of ['html', 'csv', 'ghost']) await assert.rejects(open(view), api.ContestScoreboardHiddenError);
    await assert.rejects(open('default', { realtime: '1' }), api.ContestScoreboardHiddenError);
    await contests.edit(domainId, tid, { unlocked: true });
    for (const view of ['default', 'html', 'csv']) {
        const h = await open(view);
        const result = view === 'default' ? render(h, 'partials/sj_scoreboard.html') : String(h.response.body);
        assert.match(result, /成员 [0-9A-F]{10}/);
        assert.match(result, /97/);
        assert.doesNotMatch(result, /S20270980|781234|\/user\/\d+/);
    }
});

test('E · 六种赛制用同一份封榜后提交日志重算实时榜、CSV 与 HTML，不采信过期总分', async () => {
    const { DomainModel: teams, UserModel: users, ContestModel: contests, ObjectId } = api;
    const id = 'replay';
    await teams.add(id, 2, '重算', '');
    const uid = await users.create('replay@example.org', 'replay', 'local-only');
    await teams.setUserRole(id, uid, 'default', true);
    await api.ProblemModel.add(id, '', '计分题', '', 2);
    const at = seconds => new Date(Math.floor(Date.now() / 1000) * 1000 - seconds * 1000);
    const rid = ObjectId.createFromTime(+at(120) / 1000);
    for (const rule of ['acm', 'oi', 'ioi', 'strictioi', 'ledo', 'homework']) {
        const tid = await contests.add(id, rule, '', 2, rule, at(300), at(10), [1], false, {
            assign: [], lockAt: at(180), penaltySince: at(10), penaltyRules: {},
        });
        await contests.attend(id, tid, uid);
        await contests.updateStatus(id, tid, uid, rid, 1, { score: 100, status: 1, subtasks: { 1: { score: 100, status: 1 } } });
        await contests.setStatus(id, tid, uid, { score: 13, accept: 13, penaltyScore: 13 });
        const open = view => scoreboard(tid, id, 2, view, { realtime: '1' });
        const board = render(await open('default'), 'partials/sj_scoreboard.html');
        const csv = (await open('csv')).response.body;
        const html = (await open('html')).response.body;
        assert.match(board, rule === 'acm' ? /✓\s*0:03/ : /100/, rule);
        assert.match(csv, rule === 'acm' ? /"1","180","1","180","0","0"/ : /"100"/, rule + ' ' + csv);
        assert.match(html, rule === 'acm' ? />\s*180\s*</ : />\s*100\s*</, rule);
        assert.doesNotMatch(csv, /"13"/);
        if (rule === 'acm') assert.match(csv, /通过题数","总用时（含罚时，秒）/);
        if (rule === 'homework') assert.match(csv, /折后总分","原始总分/);
    }
});

test('E · 作业导出区分实得零分、未提交、未分配，比赛补题保留独立正式成绩列', async () => {
    const { DomainModel: teams, UserModel: users, ContestModel: contests, ProblemModel: problems, ObjectId } = api;
    const id = 'reports';
    await teams.add(id, 2, '导出', '');
    await problems.add(id, '', '练习题', '', 2);
    const past = new Date(Date.now() - 60000);
    const hw = await contests.add(id, '练习', '', 2, 'homework', start, past, [1], false,
        { assign: ['班级'], penaltySince: past, penaltyRules: {} });
    const ids = [];
    for (const name of ['zero', 'missing', 'outside']) {
        const uid = await users.create(name + '@example.org', name, 'local-only');
        await teams.setUserRole(id, uid, 'default', true);
        await contests.attend(id, hw, uid);
        ids.push(uid);
    }
    await users.updateGroup(id, '班级', ids.slice(0, 2));
    const rid = ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 120);
    await contests.updateStatus(id, hw, ids[0], rid, 1, { status: 2, score: 0 });
    const csv = (await scoreboard(hw, id, 2, 'csv', { realtime: '1' })).response.body;
    assert.match(csv, /"zero".*"0","0"/);
    assert.match(csv, /"missing".*"未提交"/);
    assert.match(csv, /"outside".*"未分配"/);
    const oi = await contests.add(id, '补题', '', 2, 'oi', start, past, [1]);
    await contests.attend(id, oi, ids[0]);
    await contests.updateStatus(id, oi, ids[0], rid, 1, { status: 2, score: 42 });
    await problems.updateStatus(id, 1, ids[0], new ObjectId(), 1, 100);
    const report = (await scoreboard(oi, id, 2, 'csv')).response.body;
    assert.match(report, /正式成绩.*赛后补题/);
    assert.match(report, /"42","100"/);
});

test('E · 同场可回复答疑，跨赛回复或非字符串操作在写入前被拒绝', async () => {
    const { ContestModel: contests } = api;
    const add = title => contests.add('alpha', title, '', 2, 'acm', start, end, [1]);
    const first = await add('甲');
    const second = await add('乙');
    const did = await contests.addClarification('alpha', first, 2, '样例有误？', '127.0.0.1');
    async function reply(tid, operation) {
        const h = await request('/contest/:tid/clarification', {
            params: { tid: String(tid) }, body: { did: String(did), operation, content: '已核对' },
        });
        await h.__prepare(h.args);
        await event('handler/before-operation/ContestClarification', h);
        await h.postClarification(h.args);
    }
    await assert.rejects(reply(second, 'clarification'), api.ValidationError);
    await assert.rejects(reply(first, ['clarification']), api.ValidationError);
    assert.equal((await contests.getClarification('alpha', did)).reply?.length || 0, 0);
    await reply(first, 'clarification');
    assert.deepEqual((await contests.getClarification('alpha', did)).reply.map(r => r.content), ['已核对']);
});

const basicConfig = 'time: 1000ms\nmemory: 256m\nchecker_type: default\n';
function fileVersion(name, etag = name) {
    return { name, size: name === 'config.yaml' ? Buffer.byteLength(basicConfig) : 4, etag, lastModified: new Date() };
}

async function editor(t, pid, afterEdit) {
    const params = { pid: String(pid) };
    const route = '/p/:pid/edit';
    const h = await request(route, { params });
    h.request.path = '/d/alpha/p/' + pid + '/edit';
    await h._prepare(h.args);
    await h.prepare(h.args);
    await h.get(h.args);
    await event('handler/after', h);
    const page = await browserPage(t, h);
    await page.route('**/author-plan', async route => {
        const req = route.request();
        const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
        const plan = await visit('/problem/author-plan', { body: Object.fromEntries(form) });
        await route.fulfill({ json: plan.response.body });
    });
    await page.route('**/edit', async input => {
        const body = Object.fromEntries(new URLSearchParams(input.request().postData()));
        const post = await request(route, { params, body });
        await post._prepare(post.args);
        await post.prepare(post.args);
        await post.post(post.args);
        await afterEdit?.();
        await input.fulfill({ json: { url: post.response.redirect } });
    });
    return page;
}

test('E · 可视化六种判题方式可选，另一窗口改动配置后普通保存保留草稿', async t => {
    const pid = await api.ProblemModel.add('alpha', 'P310', '练习', '旧题面', 2);
    const data = [fileVersion('config.yaml'), fileVersion('1.in'), fileVersion('1.out')];
    await api.ProblemModel.edit('alpha', pid, { data, config: basicConfig });
    const page = await editor(t, pid);
    const modes = await page.locator('select[name=comparison] option').evaluateAll(nodes => nodes.map(n => n.value));
    assert.deepEqual(modes, ['default', 'strict', 'fcmp', 'rcmp4', 'rcmp6', 'rcmp9']);
    await page.fill('[name=statement]', '本地新题面');
    await api.ProblemModel.edit('alpha', pid, { config: 'time: 3000ms\nmemory: 256m\nchecker_type: strict\n',
        data: [fileVersion('config.yaml', 'changed'), ...data.slice(1)] });
    await page.click('[data-save-task]');
    await page.locator('.sj-feedback').first().waitFor();
    assert.match(await page.innerText('.sj-feedback'), /其他窗口已修改(评测配置|测试文件：config.yaml)/);
    assert.equal(await page.inputValue('[name=statement]'), '本地新题面');
    assert.ok(await page.isEnabled('[data-save-task]'));
    assert.equal((await api.ProblemModel.getStatements(await api.ProblemModel.get('alpha', pid)))[0].content, '旧题面');
});

test('E · 删除单边测试文件不能保存，另一窗口同尺寸替换后也不能用旧版本删除整对', async t => {
    const pid = await api.ProblemModel.add('alpha', 'P311', '删除', '原题面', 2);
    const data = [fileVersion('config.yaml'), fileVersion('1.in'), fileVersion('1.out')];
    await api.ProblemModel.edit('alpha', pid, { data, config: basicConfig });
    const page = await editor(t, pid);
    page.on('dialog', dialog => dialog.accept());
    await page.fill('[name=statement]', '改题面');
    async function remove(name) {
        const row = page.locator('details').filter({ hasText: name });
        await row.locator('summary').click();
        await row.getByText('移除文件').click();
    }
    await remove('1.out');
    await page.click('[data-save-task]');
    await page.getByText(/未配对/).waitFor();
    await remove('1.in');
    await api.ProblemModel.edit('alpha', pid, { data: [...data.slice(0, 2), fileVersion('1.out', 'replacement')] });
    await page.click('[data-save-task]');
    await page.getByText(/其他窗口已修改测试文件：1.out/).waitFor();
    assert.equal(await page.inputValue('[name=statement]'), '改题面');
    const current = await api.ProblemModel.get('alpha', pid);
    assert.equal(current.data.find(f => f.name === '1.out').etag, 'replacement');
    assert.equal((await api.ProblemModel.getStatements(current))[0].content, '原题面');
});

test('E · config.ini 可单独保存题面且测试数据保持原样', async t => {
    const pid = await api.ProblemModel.add('alpha', 'P312', '旧题', '旧版', 2);
    const data = [fileVersion('config.ini'), fileVersion('1.in'), fileVersion('1.out')];
    await api.ProblemModel.edit('alpha', pid, { data, config: basicConfig });
    const page = await editor(t, pid);
    await page.fill('[name=statement]', '更新后的描述');
    await page.click('[data-save-task]');
    await page.locator('[data-result]').getByText(/已保存题面/).waitFor();
    const current = await api.ProblemModel.get('alpha', pid);
    assert.deepEqual(current.data, data);
    assert.match((await api.ProblemModel.getStatements(current))[0].content, /更新后的描述/);
});

test('E · 参考程序编译失败后可继续修改，普通保存遇到另一窗口移除输出文件时提示未配对', async t => {
    const pid = await api.ProblemModel.add('alpha', 'P313', '验证', '原题面', 2);
    const data = [fileVersion('config.yaml'), fileVersion('1.in'), fileVersion('1.out')];
    await api.ProblemModel.edit('alpha', pid, { data, config: basicConfig });
    let concurrentRemoval = false;
    const page = await editor(t, pid, async () => {
        if (concurrentRemoval) await api.ProblemModel.edit('alpha', pid, { data: data.slice(0, 2) });
    });
    await page.route('**/submit', async route => {
        const form = new URLSearchParams(route.request().postData());
        const rid = await api.RecordModel.add('alpha', pid, 2, form.get('lang'), form.get('code'), false);
        await api.RecordModel.update('alpha', rid, { status: 7, compilerTexts: ['main.c:1:1: error: syntax'] });
        await route.fulfill({ json: { url: '/d/alpha/record/' + rid, rid: String(rid) } });
    });
    await page.route('**/record/*', async route => {
        const rid = new api.ObjectId(route.request().url().split('/').pop());
        await route.fulfill({ json: { rdoc: await api.RecordModel.get('alpha', rid) } });
    });
    await page.selectOption('[name=lang]', 'c');
    await page.fill('[name=reference]', 'broken');
    await page.click('[data-verify-task]');
    const alert = page.locator('.sj-feedback');
    await alert.waitFor();
    assert.match(await alert.innerText(), /编译错误|语法|syntax/);
    assert.ok(await page.isEnabled('[data-verify-task]'));
    assert.equal(await page.inputValue('[name=reference]'), 'broken');
    await page.fill('[name=reference]', 'int main(){}');
    concurrentRemoval = true;
    await page.fill('[name=statement]', '下一版');
    await page.click('[data-save-task]');
    await alert.waitFor();
    assert.match(await alert.innerText(), /未配对/);
    assert.equal(await page.inputValue('[name=statement]'), '下一版');
});

test('E · 题解、讨论和个人偏好保留原生提交字段，classic=1 可切回原表单', async t => {
    const pid = await api.ProblemModel.add('alpha', '', '分享解法', '题面', 2);
    const browser = await require('playwright').chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
    t.after(() => browser.close());
    const tab = await browser.newPage({ javaScriptEnabled: false });
    for (const [path, params, template, fields] of [
        ['/p/:pid/solution', { pid: String(pid) }, 'problem_solution.html', ['content', 'operation']],
        ['/discuss/:type/:name/create', { type: 'problem', name: String(pid) }, 'discussion_create.html', ['title', 'content']],
        ['/home/settings/:category', { category: 'preference' }, 'home_settings.html', ['viewLang']],
    ]) {
        for (const query of [{}, { classic: '1' }]) {
            const h = await request(path, { params, query });
            await h._prepare?.(h.args);
            await h.get(h.args);
            await event('handler/after', h);
            assert.equal(h.response.template, query.classic ? template : 'sitoj_' + template);
            await tab.setContent(render(h));
            const form = tab.locator('form[method=post]').filter({ has: tab.locator('[name="' + fields[0] + '"]') });
            assert.equal(await form.count(), 1, template);
            for (const name of fields) assert.equal(await form.locator('[name="' + name + '"]:enabled').count(), 1, name);
            if (template === 'problem_solution.html') assert.equal(await form.locator('[name=operation]').inputValue(), 'submit');
            assert.ok(await form.locator('[type=submit]:enabled').count(), template);
        }
    }
});

test('E · 选择比较方式发出的配置可定位安装包内的 testlib 比较器，传输中断仍可更正后重试', async t => {
    const pid = await api.ProblemModel.add('alpha', 'P314', '精度', '误差', 2);
    const data = [fileVersion('config.yaml'), fileVersion('1.in'), fileVersion('1.out')];
    await api.ProblemModel.edit('alpha', pid, { data, config: basicConfig });
    const page = await editor(t, pid);
    // Stop at the outbound multipart upload, with no access to the operator's object store.
    await page.route('**/files', route => route.abort());
    await page.fill('[name=ms]', '2000');
    for (const [label, kind, checker] of [
        ['标准比较', 'default'], ['严格比较', 'strict'], ['逐行比较', 'testlib', 'fcmp'],
        ['浮点误差 10⁻⁴', 'testlib', 'rcmp4'], ['浮点误差 10⁻⁶', 'testlib', 'rcmp6'], ['浮点误差 10⁻⁹', 'testlib', 'rcmp9'],
    ]) {
        await page.selectOption('[name=comparison]', { label });
        const outgoing = page.waitForRequest('**/files');
        await page.click('[data-save-task]');
        const req = await outgoing;
        const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
        assert.equal(form.get('filename'), 'config.yaml');
        const config = api.yaml.load(await form.get('file').text());
        assert.equal(config.time, '2000ms');
        assert.equal(config.checker_type, kind);
        assert.equal(config.checker, checker);
        if (checker) require.resolve('@hydrooj/hydrojudge/vendor/testlib/checkers/' + config.checker + '.cpp');
        await page.locator('[data-save-task]:enabled').waitFor();
    }
});
