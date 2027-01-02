import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { cleanQuery } from '../../src/sitoj-theme/lib/url-safe';
import {
    aggregateDomainTags,
    describeDifficulty,
    DomainTagCache,
    parseDifficultyFilter,
} from '../../src/sitoj-theme/lib/library-core';
import {
    BoundedAsyncCache,
    buildLeaderboardCacheKey,
    computeActivityWindowStart,
    tallyLeaderboardRows,
} from '../../src/sitoj-theme/lib/dashboard-core';

const stub = `
    export class Handler {}
    export class PermissionError extends Error {}
    export class ValidationError extends Error {}
    export const PRIV = { PRIV_USER_PROFILE: 'loggedIn', PRIV_READ_RECORD_CODE: 'staff' };
    export const STATUS = { STATUS_ACCEPTED: 1 };
    export const PERM = new Proxy({}, { get(_, name) { return name; } });
    export const ContestModel = {
        get: async (_, event) => event,
        isDone: event => !!event.done,
        isLocked: event => !!event.locked,
        canShowRecord: () => true,
    };
    export const DomainModel = {
        getMultiUserInDomain() {
            return { project() { return this; }, limit() { return this; }, toArray: async () => [] };
        },
    };
    export const ProblemModel = {
        canViewBy: p => !p.hidden,
        getMulti() {
            return { toArray: async () => [{ tag: ['dp', 'greedy'] }, { tag: ['dp'] }] };
        },
    };
    export const RecordModel = {};
    export const SettingModel = { langs: { 'cc.cc17': { display: 'C++17' }, 'py.py3': { display: 'Python 3' } } };
    export const moment = () => ({ tz: () => ({ format: () => '2026-12-26 12:00:00' }) });
`;
const registration = registerHooks({
    resolve(name, context, next) {
        if (name === 'hydrooj') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
        return next(name, context);
    },
});
const { buildRecordFilterOptions, formatJudgeMessage, recordDetailPage } = await import('../../src/sitoj-theme/lib/records');
const { libraryPage } = await import('../../src/sitoj-theme/lib/library');
registration.deregister();

test('parseDifficultyFilter supports intuitive tiers and stays backward-compatible with 0~10', () => {
    assert.deepEqual(parseDifficultyFilter('intro'), { $gte: 1, $lte: 2 });
    assert.deepEqual(parseDifficultyFilter('basic'), { $gte: 3, $lte: 4 });
    assert.deepEqual(parseDifficultyFilter('intermediate'), { $gte: 5, $lte: 6 });
    assert.deepEqual(parseDifficultyFilter('advanced'), { $gte: 7, $lte: 8 });
    assert.deepEqual(parseDifficultyFilter('challenge'), { $gte: 9, $lte: 10 });
    assert.deepEqual(parseDifficultyFilter('unrated'), { $in: [0, undefined, null] });

    assert.equal(parseDifficultyFilter('5'), 5);
    assert.equal(parseDifficultyFilter('10'), 10);
    assert.deepEqual(parseDifficultyFilter('0'), { $in: [0, undefined, null] });
    assert.equal(parseDifficultyFilter('99'), null);
    assert.equal(parseDifficultyFilter(''), null);

    assert.equal(describeDifficulty(1).label, '入门 · 1');
    assert.equal(describeDifficulty(4).label, '基础 · 4');
    assert.equal(describeDifficulty(6).label, '进阶 · 6');
    assert.equal(describeDifficulty(8).label, '提高 · 8');
    assert.equal(describeDifficulty(10).label, '挑战 · 10');
    assert.equal(describeDifficulty(0).label, '未定级');
});

test('aggregateDomainTags counts full-domain tags accurately and DomainTagCache honors TTL and invalidation', () => {
    const tags = aggregateDomainTags([
        ['动态规划', '数组', '数组'],
        ['图论', '动态规划'],
        ['贪心'],
        undefined,
    ]);
    assert.deepEqual(tags, [
        { tag: '动态规划', count: 2 },
        { tag: '数组', count: 1 },
        { tag: '贪心', count: 1 },
        { tag: '图论', count: 1 },
    ]);

    const cache = new DomainTagCache(1000, 2);
    cache.set('system', tags, 100);
    assert.deepEqual(cache.get('system', 500), tags);
    assert.equal(cache.get('system', 1200), null);

    cache.set('d1', tags, 2000);
    cache.set('d2', tags, 2000);
    cache.set('d3', tags, 2000); // evicts d1
    assert.equal(cache.get('d1', 2100), null);
    assert.ok(cache.get('d2', 2100));

    cache.invalidate('d2');
    assert.equal(cache.get('d2', 2100), null);
});

test('buildRecordFilterOptions populates readable event/lang dropdowns and preserves URL tid/lang', () => {
    const events = [
        { docId: '65f000000000000000000001', title: '第一次作业', rule: 'homework' },
        { docId: '65f000000000000000000002', title: '校内热身赛', rule: 'acm' },
    ];
    const langs = {
        'cc.cc17': { display: 'C++17' },
        'py.py3': { display: 'Python 3' },
        'pascal': { display: 'Pascal', disabled: true },
        '_hidden': { display: 'Internal' },
    };

    const res = buildRecordFilterOptions(events, langs, '65f000000000000000000001', 'py.py3');
    assert.equal(res.eventOptions.length, 2);
    assert.equal(res.eventOptions[0].label, '[作业] 第一次作业');
    assert.equal(res.eventOptions[0].selected, true);
    assert.equal(res.eventOptions[1].label, '[比赛] 校内热身赛');
    assert.deepEqual(res.langOptions.map((l) => l.value), ['cc.cc17', 'py.py3']);
    assert.equal(res.langOptions[1].selected, true);

    // 兼容 URL 中直接传入未出现在前 50 条的旧 tid 与已禁用 lang
    const fallback = buildRecordFilterOptions(
        events,
        langs,
        '65f000000000000000000099',
        'pascal',
        { docId: '65f000000000000000000099', title: '历史测验', rule: 'oi' },
    );
    assert.equal(fallback.eventOptions[0].value, '65f000000000000000000099');
    assert.equal(fallback.eventOptions[0].label, '[比赛] 历史测验');
    assert.equal(fallback.eventOptions[0].selected, true);
    assert.ok(fallback.langOptions.some((l) => l.value === 'pascal' && l.selected));
});

test('BoundedAsyncCache coalesces loads, expires by TTL, and supports targeted invalidation', async () => {
    const cache = new BoundedAsyncCache<number>(2, 1000);
    let calls = 0;
    const loader = async () => ++calls;

    const [a, b] = await Promise.all([
        cache.getOrLoad('k1', { uid: 7, domainId: 'c1' }, loader, 100),
        cache.getOrLoad('k1', { uid: 7, domainId: 'c1' }, loader, 200),
    ]);
    assert.equal(a, 1);
    assert.equal(b, 1);
    assert.equal(calls, 1);

    // TTL 到期后重新加载
    const c = await cache.getOrLoad('k1', { uid: 7, domainId: 'c1' }, loader, 1200);
    assert.equal(c, 2);

    // 按 uid 定向失效
    await cache.getOrLoad('k2', { uid: 8, domainId: 'c1' }, loader, 1300);
    assert.equal(cache.invalidateWhere((m) => m.uid === 7), 1);
    assert.equal(cache.size, 1);
});

test('computeActivityWindowStart narrows scan window while covering full year and 365-day streak', () => {
    const now = Date.parse('2026-03-15T04:00:00Z'); // 2026-03-15 12:00 CST
    const startCurrent = computeActivityWindowStart(now);
    const daysBack = (now - startCurrent) / 86_400_000;
    assert.ok(daysBack >= 365 && daysBack <= 368, `current year window should cover ~365 days, got ${daysBack}`);

    const startHistorical = computeActivityWindowStart(now, '2024-06-01');
    assert.ok(startHistorical <= Date.parse('2024-01-01T00:00:00+08:00'));
});

test('leaderboard cache key is stable without 500+ pids and tallyLeaderboardRows enforces visibility & membership', () => {
    const key = buildLeaderboardCacheKey('system', 'week', 1735488000000);
    assert.equal(key, 'system:week:1735488000000');

    const startMs = Date.parse('2026-12-21T00:00:00+08:00');
    const visiblePids = new Set([1001, 1002, 1003]);
    const members = new Set([10, 20]);

    const rows = [
        // 用户 10：1001 本周首次 AC（计 tried+1, passed+1）；1002 之前已 AC 本周又提交（计 tried+1, passed+0）；9999 隐藏题不计
        { uid: 10, pid: 1001, lastMs: startMs + 1000, firstAcMs: startMs + 1000 },
        { uid: 10, pid: 1002, lastMs: startMs + 2000, firstAcMs: startMs - 5000 },
        { uid: 10, pid: 9999, lastMs: startMs + 2000, firstAcMs: startMs + 2000 },
        // 用户 20：1003 未 AC（计 tried+1, passed+0）
        { uid: 20, pid: 1003, lastMs: startMs + 3000, firstAcMs: null },
        // 用户 30：非本团队成员，过滤掉
        { uid: 30, pid: 1001, lastMs: startMs + 4000, firstAcMs: startMs + 4000 },
    ];

    const tallied = tallyLeaderboardRows(rows, visiblePids, members, startMs);
    assert.deepEqual(tallied, [
        { uid: 10, tried: 2, passed: 1 },
        { uid: 20, tried: 1, passed: 0 },
    ]);
});

test('recordDetailPage preserves sharing.ts code stripping and disables download for shared text', () => {
    const makeHandler = (code: string, sitSharedText: boolean) => ({
        domain: { _id: 'course', name: '程序设计', sitojSharing: { enabled: true, homework: true, contest: true } },
        user: { _id: 3, hasPerm: () => false },
        UiContext: { sit: {}, sitSharedText },
        url: (route: string) => `/${route}`,
        response: {
            template: 'record_detail.html',
            body: {
                rdoc: {
                    _id: '65f000000000000000000010',
                    uid: 2,
                    pid: 1001,
                    status: 2,
                    score: 60,
                    time: 42,
                    memory: 2048,
                    lang: 'cc.cc17',
                    code,
                    compilerTexts: [],
                    testCases: [{ id: 1, status: 1, time: 10, memory: 1024 }, { id: 2, status: 2, time: 42, memory: 2048 }],
                },
                pdoc: { docId: 1001, pid: 'P1001', title: 'A+B' },
                udoc: { _id: 2, uname: 'student2' },
            },
        },
    });

    // 当 sharing.ts 已剥离代码时，sitojRecord 严禁展示代码和下载链接
    const hiddenH = makeHandler('', false);
    recordDetailPage(hiddenH as any);
    assert.equal(hiddenH.response.template, 'sitoj_record.html');
    assert.equal(hiddenH.response.body.sitojRecord.hasCode, false);
    assert.equal(hiddenH.response.body.sitojRecord.downloadHref, '');
    assert.ok(hiddenH.response.body.sitojRecord.diagnosis.title.includes('第 2 个测试点'));

    // 当 sharing.ts 允许共享文本代码时（sitSharedText=true），展示高亮代码但禁下载
    const sharedH = makeHandler('int main(){return 0;}', true);
    recordDetailPage(sharedH as any);
    assert.equal(sharedH.response.body.sitojRecord.hasCode, true);
    assert.equal(sharedH.response.body.sitojRecord.downloadHref, '');
    assert.ok(sharedH.response.body.sitojRecord.highlightedCode.includes('sj-tok-kw'));
});

test('recordDetailPage normalizes socketUrl leading slash and interpolates testCase message params', () => {
    assert.equal(
        formatJudgeMessage({ message: 'Expected {0}, found {1}', params: ['10', '20'] }),
        'Expected 10, found 20',
    );
    assert.equal(
        formatJudgeMessage({ message: 'wa_msg', params: [3] }, (k) => (k === 'wa_msg' ? '第 {0} 行错误' : k)),
        '第 3 行错误',
    );

    const h = {
        domain: { _id: 'course', name: '程序设计', sitojSharing: { enabled: false } },
        user: { _id: 2, hasPerm: () => false },
        translate: (k: string) => k,
        UiContext: { sit: {}, socketUrl: 'd/course/record-detail-conn?rid=65f000000000000000000010' },
        url: (route: string) => `/${route}`,
        response: {
            template: 'record_detail.html',
            body: {
                rdoc: {
                    _id: '65f000000000000000000010',
                    uid: 2,
                    pid: 1001,
                    status: 20,
                    lang: 'cc.cc17',
                    code: 'int main(){}',
                    compilerTexts: [],
                    testCases: [{ id: 1, status: 2, message: { message: 'Diff at token {0}: {1}', params: [5, 'EOF'] } }],
                },
                pdoc: { docId: 1001, pid: 'P1001', title: 'A+B' },
                udoc: { _id: 2, uname: 'student2' },
            },
        },
    };
    recordDetailPage(h as any);
    assert.equal(h.UiContext.sit.recordDetail.wsUrl, '/d/course/record-detail-conn?rid=65f000000000000000000010');
    assert.equal(h.response.body.sitojRecord.cases[0].message, 'Diff at token 5: EOF');
});

test('cleanQuery strips undefined/null (and optional empty strings) while preserving falsy primitives', () => {
    assert.deepEqual(
        cleanQuery({ page: 0, ok: false, empty: '', missing: undefined, nil: null, topic: 'dp' }),
        { page: 0, ok: false, empty: '', topic: 'dp' },
    );
    assert.deepEqual(
        cleanQuery({ page: 0, ok: false, empty: '', missing: undefined, nil: null, topic: 'dp' }, { omitEmpty: true }),
        { page: 0, ok: false, topic: 'dp' },
    );
    assert.deepEqual(cleanQuery(undefined), {});
    assert.deepEqual(cleanQuery(null), {});
});

test('libraryPage never passes undefined or null query params to HydroOJ 5.1.1 strict h.url()', async () => {
    // 复刻 HydroOJ 5.1.1 server.ts:140-143 对 kwargs.query[key].toString() 的严格行为
    const strictHydroUrl = (route: string, kwargs: { pid?: unknown; query?: Record<string, unknown> } = {}) => {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(kwargs.query || {})) {
            params.set(k, (v as { toString(): string }).toString());
        }
        const qs = params.toString();
        return `/${route}${kwargs.pid ? `/${kwargs.pid}` : ''}${qs ? `?${qs}` : ''}`;
    };

    const makeHandler = (query: Record<string, unknown>) => ({
        domain: { _id: 'system', name: '全校' },
        user: { _id: 0, own: () => false, hasPerm: () => false },
        UiContext: { sit: { faculty: false } },
        request: { query },
        url: strictHydroUrl,
        response: {
            template: 'problem_main.html',
            body: {
                pdocs: [{ docId: 1001, pid: 'P1001', title: 'A+B', difficulty: 1, tag: ['dp', 'greedy'], nAccept: 10, nSubmit: 20 }],
                psdict: {},
                pcount: 1,
                page: 2,
                ppcount: 3,
                sort: 'pid',
                qs: '',
            },
        },
    });

    const defaultH = makeHandler({});
    await libraryPage(defaultH as any);
    assert.equal(defaultH.response.template, 'sitoj_library.html');
    assert.ok(!defaultH.response.body.items[0].tags[0].href.includes('undefined'));
    assert.ok(!defaultH.response.body.quickTopics[0].href.includes('undefined'));
    assert.ok(!defaultH.response.body.difficultyTiers[0].href.includes('undefined'));
    assert.ok(!defaultH.response.body.states[0].href.includes('undefined'));

    const filteredH = makeHandler({ topic: 'dp', level: 'intro', state: 'new', page: '2' });
    await libraryPage(filteredH as any);
    assert.equal(filteredH.response.body.quickTopics[0].active, true);
    assert.equal(filteredH.response.body.difficultyTiers[0].active, true);
    assert.ok(!filteredH.response.body.quickTopics[0].href.includes('topic=dp'));
    assert.ok(!filteredH.response.body.difficultyTiers[0].href.includes('level=intro'));
    assert.ok(!filteredH.response.body.reset.includes('undefined'));
});

test('every url(..., { query }) call across sitoj-theme and sitoj-tools wraps query in cleanQuery()', () => {
    const roots = ['src/sitoj-theme', 'src/sitoj-tools'];
    const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const p = join(dir, entry.name);
            if (entry.isDirectory()) out.push(...walk(p));
            else if (entry.name.endsWith('.ts')) out.push(p);
        }
        return out;
    };
    const offenders: string[] = [];
    for (const root of roots) {
        for (const file of walk(root)) {
            const lines = readFileSync(file, 'utf-8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                if (/^\s*(?:\/\/|\*|\/\*)/.test(lines[i])) continue;
                if (!/\b(?:h|this)\.url\(/.test(lines[i])) continue;
                const snippet = lines.slice(i, Math.min(i + 6, lines.length)).join(' ');
                const callEnd = snippet.indexOf(')');
                // 仅检查当前 url(...) 参数体内含 query: 键的调用，排除内嵌 cleanQuery 的多行块
                const queryIdx = snippet.indexOf('query');
                if (queryIdx === -1) continue;
                if (/\bquery\s*[:,}]/.test(snippet.slice(0, Math.max(callEnd + 1, queryIdx + 30)))) {
                    if (!/\bquery\s*:\s*cleanQuery\(/.test(snippet) && !/\bconst\s+\w+\s*=\s*cleanQuery\(/.test(lines.slice(Math.max(0, i - 3), i + 1).join(' '))) {
                        // 排除紧邻下一个属性行中的非本调用 query（如 problem_detail(..., { query: cleanQuery(...) }) 后接其它字段）
                        const match = snippet.match(/\b(?:h|this)\.url\(([\s\S]*)/);
                        if (match && /\bquery\s*(?::\s*(?!cleanQuery\()|\s*[,}])/.test(match[1].slice(0, 180))) {
                            offenders.push(`${file}:${i + 1}`);
                        }
                    }
                }
            }
        }
    }
    assert.deepEqual(offenders, [], `Found unwrapped url query calls: ${offenders.join(', ')}`);
});
