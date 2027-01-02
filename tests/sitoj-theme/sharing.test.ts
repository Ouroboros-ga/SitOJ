import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Replace the Hydro runtime only in this test worker. Exercise both hooks
// around the point where the native record handler removes source text.
const stub = `
    export class Handler {}
    export class PermissionError extends Error {}
    export class ValidationError extends Error {}
    export const PRIV = { PRIV_USER_PROFILE: 'loggedIn', PRIV_READ_RECORD_CODE: 'staff' };
    export const PERM = new Proxy({}, { get(_,name) { return name; } });
    export const ContestModel = {
        get: async (_, event) => event,
        isDone: event => event.done,
        isLocked: event => event.locked,
        canShowRecord: event => event.done && !event.locked
    };
    export const DomainModel = {
        getMultiUserInDomain(domain) {
            return {
                project() { return this; }, limit() { return this; },
                toArray: async () => (domain === 'outside' ? [1] : [1, 2]).map(uid => ({ uid }))
            };
        }
    };
    export const ProblemModel = { canViewBy: p => !p.hidden };
    export const RecordModel = {};
    export const SettingModel = { langs: {} };
    export const moment = () => ({ tz: () => ({ format: () => '2026-12-26 12:00:00' }) });
`;
const registration = registerHooks({
    resolve(name, context, next) {
        if (name === 'hydrooj') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
        return next(name, context);
    },
});
const { installSharing } = await import('../../src/sitoj-theme/lib/sharing');
const { readableRecords } = await import('../../src/sitoj-theme/lib/records');
registration.deregister();

const hooks = new Map<string, Function>();
installSharing({ Route() {}, on: (name: string, callback: Function) => hooks.set(name, callback) } as any);

async function read(domainId: string, options: {
    enabled?: boolean; event?: object; guest?: boolean; hidden?: boolean;
    args?: Record<string, unknown>; self?: boolean; staff?: boolean; enrolled?: boolean;
    delegated?: string[];
} = {}) {
    const h = {
        user: {
            _id: options.self ? 2 : 3, group: ['A'], own: () => false,
            hasPriv: (priv: string) => priv === 'loggedIn' ? !options.guest : !!options.staff,
            hasPerm: (perm: string) => !!options.delegated?.includes(perm)
                || !perm.startsWith('PERM_EDIT_') && perm !== 'PERM_READ_RECORD_CODE',
        },
        domain: { _id: domainId, sitojSharing: { enabled: !!options.enabled, homework: true, contest: true } },
        rdoc: { domainId, uid: 2, code: 'sample', files: { code: 'attachment' }, contest: options.event },
        args: options.args || {}, response: { body: {} as any }, UiContext: {},
        tsdoc: { attend: options.enrolled ? 1 : 0 },
    };
    await hooks.get('handler/before/RecordDetail#get')!(h);
    if (options.self || options.staff || options.delegated?.includes('PERM_READ_RECORD_CODE')) return h.rdoc;
    h.response.body = {
        rdoc: { ...h.rdoc, code: '', files: {} }, pdoc: { docId: 1, hidden: options.hidden },
        tdoc: options.event && { docId: String(options.event), ...options.event },
    };
    await hooks.get('handler/after/RecordDetail#get')!(h);
    return h.response.body.rdoc;
}

test('公开练习只向登录用户共享可见题目的文本代码', async () => {
    const shared = await read('system');
    assert.equal(shared.code, 'sample');
    assert.deepEqual(shared.files, {});
    assert.equal((await read('system', {guest:true})).code, '');
    assert.equal((await read('system', {hidden:true})).code, '');
});

test('团队必须已开启且双方都已加入，关闭后保留本人和授权人员原有权限', async () => {
    assert.equal((await read('course', {enabled:true})).code, 'sample');
    assert.equal((await read('outside', {enabled:true})).code, '');
    assert.equal((await read('course')).code, '');
    assert.equal((await read('course', {self:true})).code, 'sample');
    assert.equal((await read('course', {staff:true})).code, 'sample');
    await assert.rejects(read('course', {args:{download:true}}));
    await assert.rejects(read('course', {args:{rev:'previous'}}));
});

test('未授予团队管理的教师只在有查阅权限且管理该类任务时保留原有权限', async () => {
    const hw = { rule: 'homework' };
    const task = ['PERM_READ_RECORD_CODE', 'PERM_EDIT_PROBLEM'];
    const grader = ['PERM_READ_RECORD_CODE', 'PERM_EDIT_HOMEWORK'];
    const referee = ['PERM_READ_RECORD_CODE', 'PERM_EDIT_CONTEST'];
    const readAs = async (delegated: string[], event?: object) => (await read('course', { delegated, event })).code;
    assert.equal(await readAs(grader, hw), 'sample');
    assert.equal(await readAs(task), 'sample');
    assert.equal(await readAs(referee, { rule: 'acm' }), 'sample');
    assert.equal(await readAs(referee, hw), '');
    assert.equal(await readAs(grader, { rule: 'acm' }), '');
    assert.equal(await readAs(grader), '');
    assert.equal(await readAs(task, hw), '');
    assert.equal(await readAs(['PERM_EDIT_HOMEWORK'], hw), '');
    assert.equal(await readAs(['PERM_READ_RECORD_CODE'], hw), '');
});

test('提交列表与做题页只为仍在团队中的同学提供代码入口', async () => {
    const rows = [
        { _id: 'mine', uid: 1 }, { _id: 'student', uid: 2 }, { _id: 'former', uid: 3 },
        { _id: 'upload', uid: 2, files: { code: 'file' } }, { _id: 'trial', uid: 2, contest: '0'.repeat(24) },
    ].map(row => ({ ...row, pid: 7, domainId: 'course' }));
    const list = (enabled: boolean) => readableRecords({
        domain: { _id: 'course', sitojSharing: { enabled } },
        user: {
            _id: 1, hasPerm: (p: string) => p === 'PERM_VIEW_RECORD',
            hasPriv: (p: string) => p === 'loggedIn',
        },
        response: { body: { rdocs: rows, pdict: { 7: { docId: 7 } } } },
    } as any);
    assert.deepEqual(await list(true), ['mine', 'student']);
    assert.deepEqual(await list(false), ['mine']);
});

test('作业截止、分组、比赛赛后权限和封榜分别生效', async () => {
    const code = async (event: object) => (await read('course', {enabled:true,event})).code;
    const hw = {rule:'homework', penaltySince:1, endAt:2, assign:['A']};
    assert.equal(await code(hw), '');
    assert.equal(await code({...hw, done:true}), 'sample');
    assert.equal(await code({...hw, done:true, assign:['B']}), '');
    const event = {rule:'acm',done:true,allowViewCode:true};
    assert.equal(await code(event), 'sample');
    assert.equal(await code({...event, allowViewCode:false}), '');
    assert.equal(await code({...event, locked:true}), '');
    assert.equal(await code({...event, keepScoreboardHidden:true}), '');
    assert.equal(await code({...event, done:false}), '');
});

test('隐藏题只在当前任务内向已参加且满足开放条件的成员显示代码', async () => {
    const event = { rule: 'homework', done: true, pids: [1] };
    const fields = { event, hidden: true, enabled: true, enrolled: true };
    assert.equal((await read('course', fields)).code, 'sample');
    assert.equal((await read('course', { ...fields, enrolled: false })).code, '');
    assert.equal((await read('course', { ...fields, enabled: false })).code, '');
    assert.equal((await read('course', { ...fields, event: { ...event, pids: [2] } })).code, '');
    assert.equal((await read('course', { ...fields, event: { ...event, done: false } })).code, '');
});
