import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildRosterTemplateCsv,
    executeRosterSync,
    parseRosterCsv,
    planRosterSync,
    type DomainGroupRecord,
    type RosterStore,
    type RosterUserRecord,
} from '../../src/sitoj-tools/lib/roster';

class InMemoryRosterStore implements RosterStore {
    users: RosterUserRecord[] = [];
    nextUid = 100;
    createdPasswords = new Map<number, string>();
    domainUsers: Array<{ domainId: string; uid: number; join: boolean; displayName: string }> = [];
    groups = new Map<string, DomainGroupRecord[]>();

    async findUserByStudentId(studentId: string): Promise<RosterUserRecord | null> {
        return this.users.find((u) => u.studentId === studentId) ?? null;
    }

    async findUserByUsername(uname: string): Promise<RosterUserRecord | null> {
        return this.users.find((u) => u.uname === uname) ?? null;
    }

    async findUserByEmail(mail: string): Promise<RosterUserRecord | null> {
        return this.users.find((u) => u.mail === mail) ?? null;
    }

    async createUser(email: string, username: string, password: string): Promise<number> {
        const uid = this.nextUid;
        this.nextUid += 1;
        this.users.push({ _id: uid, uname: username, mail: email, studentId: username });
        this.createdPasswords.set(uid, password);
        return uid;
    }

    async setUserStudentId(uid: number, studentId: string): Promise<void> {
        const user = this.users.find((u) => u._id === uid);
        if (user) user.studentId = studentId;
    }

    async setUserInDomain(domainId: string, uid: number, params: { join: boolean; displayName: string }): Promise<void> {
        this.domainUsers.push({ domainId, uid, join: params.join, displayName: params.displayName });
    }

    async listDomainGroups(domainId: string): Promise<DomainGroupRecord[]> {
        return (this.groups.get(domainId) ?? []).map((g) => ({ name: g.name, uids: [...g.uids] }));
    }

    async updateDomainGroup(domainId: string, name: string, uids: number[]): Promise<void> {
        const list = this.groups.get(domainId) ?? [];
        const existing = list.find((g) => g.name === name);
        if (existing) existing.uids = [...uids];
        else list.push({ name, uids: [...uids] });
        this.groups.set(domainId, list);
    }
}

test('parseRosterCsv supports Chinese headers, headerless mode, and catches duplicate/invalid studentId', () => {
    const parsedZh = parseRosterCsv('学号,姓名,班级,座位队名,初始密码\n20260001,张三,class1,A12-图灵,pass123');
    assert.equal(parsedZh.errors.length, 0);
    assert.deepEqual(parsedZh.rows[0], {
        line: 2,
        studentId: '20260001',
        name: '张三',
        group: 'class1',
        displayName: 'A12-图灵',
        password: 'pass123',
    });

    const parsedNoHeader = parseRosterCsv('20260002,李四,class2');
    assert.equal(parsedNoHeader.errors.length, 0);
    assert.equal(parsedNoHeader.rows[0].studentId, '20260002');
    assert.equal(parsedNoHeader.rows[0].group, 'class2');

    const parsedErrors = parseRosterCsv(
        'studentId,name,password\n20260001,张三,123456\n20260001,重复,123456\nbad id!,王五,123456\n20260003,赵六,123',
    );
    assert.equal(parsedErrors.rows.length, 1);
    assert.equal(parsedErrors.errors.length, 3);
});

test('planRosterSync blocks new user creation when lacking PRIV_EDIT_SYSTEM, while allowing existing user sync', async () => {
    const store = new InMemoryRosterStore();
    store.users.push({ _id: 10, uname: '20260001', mail: '20260001@sitoj.local' });

    const csv = 'studentId,name,group,displayName\n20260001,张三,team,A01-队长\n20260002,李四,team,A02-队长';

    const domainOnlyPlan = await planRosterSync(csv, store, {
        domainId: 'icpc-2026',
        canCreateSystemUser: false,
    });
    assert.equal(domainOnlyPlan.summary.toSyncExisting, 1);
    assert.equal(domainOnlyPlan.summary.blockedPermission, 1);
    assert.equal(domainOnlyPlan.canExecute, false);
    assert.equal(domainOnlyPlan.items[0].backfillStudentId, true);

    const onlyExistingPlan = await planRosterSync('20260001,张三,team,A01-队长', store, {
        domainId: 'icpc-2026',
        canCreateSystemUser: false,
    });
    assert.equal(onlyExistingPlan.canExecute, true);
});

test('executeRosterSync creates users, backfills studentId, sets join=true without role, and merges groups', async () => {
    const store = new InMemoryRosterStore();
    store.users.push({ _id: 5, uname: '20260001', mail: '20260001@sitoj.local' });
    store.groups.set('c-2026', [{ name: 'class1', uids: [2] }]);

    const csv = [
        'studentId,name,group,displayName,password',
        '20260001,张三,class1,张三,',
        '20260002,李四,class1,,',
        '20260003,王五,class2,A12-王五队,custom88',
    ].join('\n');

    const plan = await planRosterSync(csv, store, {
        domainId: 'c-2026',
        canCreateSystemUser: true,
    });
    assert.equal(plan.canExecute, true);
    assert.equal(plan.summary.toSyncExisting, 1);
    assert.equal(plan.summary.toCreate, 2);

    const exec = await executeRosterSync(plan, store);
    assert.equal(exec.created, 2);
    assert.equal(exec.syncedExisting, 1);
    assert.equal(exec.createdCredentials.length, 2);
    assert.equal(exec.createdCredentials[0].password.length, 10);
    assert.equal(exec.createdCredentials[1].password, 'custom88');
    assert.equal(exec.createdCredentialsCsv.startsWith('\uFEFF'), true);

    // 验证老用户 studentId 回填
    assert.equal(store.users[0].studentId, '20260001');

    // 验证加入域时传递了 join: true 且未传递 role 字段
    assert.equal(store.domainUsers.length, 3);
    for (const du of store.domainUsers) {
        assert.equal(du.join, true);
        assert.equal('role' in du, false);
    }

    // 验证原有小组成员 [2] 被保留并去重合并
    const groups = await store.listDomainGroups('c-2026');
    const class1 = groups.find((g) => g.name === 'class1');
    assert.deepEqual(class1?.uids, [2, 5, 100]);
});

test('用户名与学号相同但账号已绑定其他学号时，拦截整个同步计划', async () => {
    const store = new InMemoryRosterStore();
    store.users.push({ _id: 12, uname: '20260001', studentId: '20250002', mail: 'existing@example.invalid' });
    const plan = await planRosterSync('学号,姓名,分组,团队内显示名\n20260012,甲,1 班,甲同学\n20260001,乙,2 班,乙同学', store,
        { domainId: 'course', canCreateSystemUser: true });
    assert.equal(plan.canExecute, false);
    assert.equal(plan.items[0].targetDisplayName, '甲同学');
    assert.equal(plan.items[1].group, '2 班');
    assert.equal(plan.items[1].action, 'error');
    assert.equal(plan.items[1].reason, '第 3 行学号与已有账号不符，请核对后再同步。');
    await assert.rejects(executeRosterSync(plan, store));
    assert.equal(store.users.length, 1);
    assert.equal(store.domainUsers.length, 0);
});

test('buildRosterTemplateCsv outputs UTF-8 BOM standard template that parses cleanly', () => {
    const csv = buildRosterTemplateCsv();
    assert.equal(csv.startsWith('\uFEFF'), true);
    assert.ok(csv.includes('学号,姓名,分组,团队内显示名,初始密码\r\n'));
    const parsed = parseRosterCsv(csv);
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].studentId, '20260001');
    assert.equal(parsed.rows[1].displayName, 'A12-图灵打字机');
});
