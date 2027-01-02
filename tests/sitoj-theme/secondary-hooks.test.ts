import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Run the actual registered callbacks without starting a database or an HTTP server.
const stub = `
    export const ContestScoreboardHiddenError = Error, ValidationError = Error;
    export const DomainModel = {}, Handler = class {}, moment = () => ({ tz: () => ({ format: () => 'date' }) });
    export const PRIV = {}, ProblemModel = {}, STATUS = {}, SystemModel = { get: () => ['sample-key'] }, TrainingModel = {};
    export const UserModel = {}, PERM = { PERM_VIEW_USER_PRIVATE_INFO: 'private' }, ObjectId = class {};
    export const Types = { Boolean: [value => !!value] };
    export const ContestModel = {
        isDone: () => false, canShowRecord: () => false, isLocked: t => !!t.lockAt,
        canViewHiddenScoreboard: () => false, canShowScoreboard: () => true,
        get: async function () { return this.current; }, getClarification: async function () { return this.question; },
    };
`;
const hook = registerHooks({
    resolve(id, context, next) {
        return id === 'hydrooj' ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) } : next(id, context);
    },
});
const { guardEventForms } = await import('../../src/sitoj-theme/lib/secondary.ts');
const { ContestModel, UserModel, DomainModel } = await import('hydrooj');
const tools = await import('../../src/sitoj-tools/index.ts');
hook.deregister();
const handlers = new Map();
guardEventForms({ on: (name, fn) => handlers.set(name, fn) } as any);
const before = handlers.get('handler/before/ContestScoreboard#get');
const after = handlers.get('handler/after/ContestScoreboard#get');

function request(channel: string, view: string, frozen: boolean) {
    const tdoc = { docId: 'a', rule: 'strictioi', lockAt: frozen ? new Date(10) : undefined };
    ContestModel.current = tdoc;
    return {
        tdoc, args: { tid: 'a', view, pjax: channel === 'pjax' }, session: { legacy: channel === 'legacy' },
        request: { json: channel === 'json', query: { classic: channel === 'classic' ? '1' : '' } },
        domain: { _id: 'team' }, user: { _id: 1, own: () => false, hasPerm: () => false },
        response: {} as any, url: () => '/record', limitRate: async () => {}, renderHTML: async (_, data) => JSON.stringify(data),
        binary(file) { this.response.body = file; },
    };
}
function nativeResponse(h) {
    const uname = '20260012345';
    h.response = { pjax: 'partials/scoreboard.html', template: 'contest_scoreboard.html', body: {
        rows: [[{ type: 'user' }, { type: 'problem' }], [{ type: 'user', raw: 3, value: uname }, { type: 'record', value: '97' }]],
        udict: { 3: { uname } }, pdict: { 1: { nAccept: 91 } }, tdoc: h.tdoc,
    } };
}

test('all native and modern response channels run the same guard before rendering or exporting', async () => {
    for (const channel of ['modern', 'classic', 'legacy', 'json', 'pjax']) {
        for (const view of ['default', 'html', 'csv']) {
            for (const frozen of [true, false]) {
                const h = request(channel, view, frozen);
                await before(h);
                assert.equal(h.args.view, 'default');
                nativeResponse(h);
                if (frozen && view !== 'default') {
                    await assert.rejects(after(h));
                    assert.deepEqual(h.response.body, {});
                    assert.equal(h.response.pjax, null);
                } else {
                    await after(h);
                    if (frozen) {
                        assert.deepEqual(h.response.body.rows, [[]]);
                        assert.deepEqual(h.response.body.pdict, {});
                        if (channel === 'pjax') assert.equal(h.response.body.board.withheld, true);
                    } else assert.match(JSON.stringify(h.response.body), /成员 [A-F0-9]{10}/);
                }
                assert.doesNotMatch(JSON.stringify(h.response), /20260012345/);
            }
        }
    }
});

test('projection version change, lookup errors and native exceptions detach every channel', async () => {
    for (const failure of ['version', 'lookup', 'native']) {
        const h = request('classic', 'default', true);
        await before(h);
        nativeResponse(h);
        if (failure === 'native') await handlers.get('handler/error/ContestScoreboard')(h);
        else {
            ContestModel.current = failure === 'lookup' ? Promise.reject(new Error('unavailable')) : { ...h.tdoc, lockAt: new Date(11) };
            await assert.rejects(after(h));
        }
        assert.deepEqual(h.response.body, {});
        assert.ok(!h.response.template && !h.response.pjax && !h.response.type && !h.response.disposition);
    }
});

test('jury hook rejects string-like operations and cross-contest replies before native writes', async () => {
    const reply = handlers.get('handler/before-operation/ContestClarification');
    let rates = 0;
    const h = { ...request('modern', 'default', false), request: { body: { operation: 'clarification' as unknown } },
        args: { did: 'a'.repeat(24) }, checkPerm() {}, limitRate: async () => { rates++; } };
    ContestModel.question = { owner: 3, parentId: 'other' };
    await assert.rejects(reply(h), /did/);
    ContestModel.question.parentId = 'a';
    await reply(h);
    assert.equal(rates, 2);
    h.request.body.operation = ['clarification'];
    await assert.rejects(reply(h), /operation/);
});
test('multi-activity grade preview and CSV recheck locks and mask roster usernames', async () => {
    let Export;
    await tools.apply({ Route(name, path, Handler) { if (name === 'sitoj_grade_export') Export = Handler; }, injectUI() {} } as any);
    const cursor = items => ({ sort() { return this; }, project() { return this; }, toArray: async () => items });
    const contest = { docId: { toHexString: () => 'a', toString: () => 'a' }, rule: 'ioi', title: 'A', pids: [1] };
    UserModel.listGroup = async () => [];
    UserModel.getList = async () => ({ 3: { uname: '2026111111' } });
    DomainModel.getRoles = async () => [];
    DomainModel.getMultiUserInDomain = () => cursor([{ uid: 3 }]);
    ContestModel.getMultiStatus = () => cursor([{ uid: 3, score: 99, journal: [{}] }]);
    for (const locked of [false, true]) {
        for (const action of ['preview', 'export']) {
            ContestModel.getMulti = (_, query) => cursor([{ ...contest, lockAt: query.docId && locked ? new Date() : null }]);
            const h = Object.assign(new Export(), request('modern', 'default', false));
            h.user.hasPerm = perm => perm !== 'private';
            await h.post({ tids: ['a'], action });
            const serialized = JSON.stringify(h.response.body);
            assert.doesNotMatch(serialized, /2026111111/);
            if (locked) {
                assert.match(serialized, /解榜/);
                assert.doesNotMatch(serialized, /成员 1/);
            } else assert.match(serialized, /成员 1/);
        }
    }
});
test('teacher homework downloads retain roster columns and differentiate assignment and zero', async () => {
    UserModel.listGroup = async () => [{ name: '一班', uids: [3, 4] }];
    for (const view of ['csv', 'html']) {
        const h = request('modern', view, false);
        Object.assign(h.tdoc, { rule: 'homework', assign: ['一班'] });
        h.user.hasPerm = () => true;
        await before(h);
        assert.equal(h.args.view, 'default');
        nativeResponse(h);
        Object.assign(h.response.body, {
            groups: [], // a homework teacher without contest editing rights
            udict: { 3: { uname: 'teacher-visible', studentId: '202601', displayName: '小陈' }, 4: { uname: 'b' }, 5: { uname: 'c' } },
            rows: [[{ type: 'user', value: '成员' }, { type: 'total_score', value: '得分' }, { type: 'problem', value: 'A' }],
                ...[3, 4, 5].map(raw => [{ type: 'user', raw }, { type: 'string', value: '0' },
                    { type: 'record', raw: raw === 3 ? 'rid' : undefined, value: '0' }])],
        });
        await after(h);
        const output = h.response.body;
        for (const value of ['姓名', '学号', '分组', '小陈', '202601', '一班', '未分配', '未提交', '"0"']) assert.ok(output.includes(value), value);
    }
});
test('realtime manager links carry the checked flag and frozen boards exclude Ghost', async () => {
    ContestModel.canViewHiddenScoreboard = () => true;
    try {
        const h = request('pjax', 'default', true);
        h.args.realtime = '1';
        h.url = (_, args) => args;
        h.user.hasPerm = () => true;
        await before(h);
        nativeResponse(h);
        h.response.body.availableViews = { csv: 'csv', html: 'html', ghost: 'ghost' };
        await after(h);
        assert.deepEqual(h.response.body.board.exports.map(e => e.href.query), [{ realtime: 1 }, { realtime: 1 }]);
        assert.ok(!h.response.body.availableViews.ghost);
        await assert.rejects(before(request('modern', 'ghost', true)));
    } finally { ContestModel.canViewHiddenScoreboard = () => false; }
    const denied = request('modern', 'csv', true);
    denied.args.realtime = '1';
    await assert.rejects(before(denied));
});
test('public participant identifiers are opaque in rows, team lists, filters and classic links', async () => {
    for (const channel of ['pjax', 'classic', 'json']) {
        const h = request(channel, 'default', false);
        await before(h);
        nativeResponse(h);
        const uid = 991827364;
        h.response.body.rows[1][0].raw = uid;
        h.response.body.rows[1][1].raw = 'lookup-record';
        Object.assign(h.response.body, {
            udict: { [uid]: { uname: 'hidden', teamMembers: [uid] } },
            groups: [{ name: '小组', uids: [uid] }, { name: String(uid), uids: [uid] }],
            tsdoc: { members: [uid] },
            availableViews: { csv: 'csv', html: 'html', ghost: 'ghost' },
        });
        await after(h);
        const d = h.response.body;
        assert.doesNotMatch(JSON.stringify(d), /991827364|hidden|ghost|lookup-record/);
        if (channel === 'classic') {
            assert.equal(d.rows[1][0].type, 'string');
            assert.equal(h.response.template, 'sitoj_scoreboard_classic.html');
        } else assert.equal(d.rows[1][0].raw, d.groups[0].uids[0]);
    }
});
