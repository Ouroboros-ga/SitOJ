import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Run the actual registered callbacks without starting a database or an HTTP server.
const stub = `
    export const ContestScoreboardHiddenError = Error, ValidationError = Error;
    export const DomainModel = {}, Handler = class {}, moment = () => ({ tz: () => ({ format: () => 'date' }) });
    export const PRIV = {}, ProblemModel = {}, STATUS = {}, SystemModel = {}, TrainingModel = {};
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
                    } else assert.match(JSON.stringify(h.response.body), /成员 3/);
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
                assert.doesNotMatch(serialized, /成员 3/);
            } else assert.match(serialized, /成员 3/);
        }
    }
});
