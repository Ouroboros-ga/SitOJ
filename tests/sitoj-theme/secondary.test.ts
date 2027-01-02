import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { liveStatuses, boardPolicy, boardVersion, projectBoard, detachBoard, boardCsv, currentProjection, exportCells, validJuryReply, weightedScore, boardRows, clarificationAccess, containsLateRecord, discussionAccess, hasFrozenProjection, scoreText, secondaryTemplate } from '../../src/sitoj-theme/lib/secondary-core.ts';

const root = 'src/sitoj-theme/';
const read = (file: string) => readFileSync(root + file, 'utf8');
const pages = ['home_security', 'discussion_main_or_node', 'discussion_create', 'discussion_detail', 'discussion_edit',
    'problem_solution', 'contest_clarification', 'contest_problemlist', 'contest_scoreboard', 'homework_scoreboard'];

test('Hydro template dispatch preserves native actions, settings categories and classic fallback', () => {
    for (const page of pages) {
        const html = read('templates/' + secondaryTemplate(page + '.html'));
        assert.match(html, /sj-/);
        if (/^(discussion|problem|home_)/.test(page)) {
            assert.ok(html.includes('extends "' + page + '.html"'));
            assert.match(html, /{{ super\(\) }}/);
        }
    }
    for (const category of ['account', 'preference']) {
        assert.equal(secondaryTemplate('home_settings.html', category), 'sitoj_home_settings.html');
    }
    assert.equal(secondaryTemplate('home_settings.html', 'domain'), '');
    assert.equal(secondaryTemplate('contest_scoreboard_download_html.html'), '');
    assert.match(read('index.ts'), /if \(!page \|\| h.request.json \|\| h.request.query.classic === '1' \|\| h.session.legacy\) return;[\s\S]*?await secondaryPage/);
});

test('solution and discussion entry points respect contest, permission and acceptance gates', () => {
    assert.deepEqual(discussionAccess(true, true, true, true, true), { solution: false, discussion: false });
    assert.deepEqual(discussionAccess(false, false, false, true, true), { solution: false, discussion: true });
    assert.deepEqual(discussionAccess(false, true, false, true, false), { solution: true, discussion: false });
    assert.equal(discussionAccess(false, false, true, false, false).solution, true);
});

test('clarifications separate jury forms from live contestant questions', () => {
    assert.deepEqual(clarificationAccess(true, true, false, false), { manage: true, ask: false });
    assert.deepEqual(clarificationAccess(true, false, true, true), { manage: false, ask: false });
    assert.deepEqual(clarificationAccess(false, false, true, true), { manage: false, ask: true });
    assert.equal(clarificationAccess(false, false, true, false).ask, false);
    assert.match(read('lib/secondary.ts'), /!validJuryReply\(operation, tdoc.docId, doc\)/);
    assert.equal(validJuryReply(['clarification'], 'a'), false);
    assert.equal(validJuryReply('clarification', 'a', { owner: 1, parentId: 'b' }), false);
    assert.equal(validJuryReply('clarification', 'a', { owner: 0, parentId: 'a' }), false);
    assert.equal(validJuryReply('clarification', 'a', { owner: 1, parentId: 'a' }), true);
    assert.match(read('templates/partials/sj_questions.html'), /questions.manage and doc.owner/);
});

const rows: any = [
    [{ type: 'rank' }, { type: 'user' }, { type: 'problem' }, { type: 'problem' }],
    [{ type: 'rank', value: '1' }, { type: 'user', raw: 9 }, { type: 'record', value: '<span class="icon icon-check"></span>\n02:11', raw: 'a', score: 100, style: 'first' },
        { type: 'records', raw: [{ value: '40', raw: 'b' }, { value: 0, raw: 'c' }] }],
];
const users = { 9: { uname: 'user9', studentId: '2026001', displayName: '示例姓名' } };
const groups = [{ name: 'A 班', uids: [9] }];
const access = { uid: 1, all: false, privateInfo: false, locked: false };
test('scoreboard uses only projected results, drops frozen links and limits identity search', () => {
    const [row] = boardRows(rows, users, groups, { ...access, uid: 9, all: true, locked: true });
    assert.equal(row.search, 'user9 A 班');
    assert.deepEqual(row.groupIds, [0]);
    assert.equal(row.cells[2].records[0].value, '✓\n02:11');
    assert.equal(row.cells[2].first, false);
    assert.ok(row.cells.every(cell => cell.records.every(r => !r.rid)));
    assert.equal(scoreText('-2 <span style="color:orange">+3</span>'), '-2  待公布 3');
    assert.equal(hasFrozenProjection('acm'), true);
    assert.equal(hasFrozenProjection('ledo'), false);
    assert.doesNotMatch(read('templates/partials/sj_scoreboard.html'), /\|safe|journal|\.detail|\.style/);
});

test('records, teams and unranked rows keep the original permission boundaries', () => {
    assert.equal(boardRows(rows, users, groups, access)[0].cells[2].records[0].rid, '');
    const [owner] = boardRows(rows, users, groups, { ...access, uid: 9, privateInfo: true });
    assert.match(owner.search, /示例姓名.*2026001/);
    assert.equal(owner.cells[3].records[1].value, '0');
    assert.deepEqual(owner.cells[3].records.map(r => r.rid), ['b', 'c']);
    const team = { 9: { ...users[9], teamMembers: [10] }, 10: { uname: 'other' } };
    const [mine] = boardRows(rows, team, groups, { ...access, team: 9 });
    assert.equal(mine.mine, true);
    assert.match(mine.members, /^成员 [A-F0-9]{10}$/);
    assert.equal(mine.cells[2].records[0].rid, 'a');
});

test('all styles registered, secondary controls loaded and user copy checked', () => {
    for (const css of readdirSync(root + 'frontend').filter(n => n.endsWith('.css'))) {
        assert.ok(read('lib/stylesheet.ts').includes("'" + css.slice(0, -4) + "'"));
    }
    assert.match(read('frontend/sitoj-theme.page.ts'), /initScoreboard\(\)/);
    const templates = new Set([...pages.map(p => secondaryTemplate(p + '.html')), 'sitoj_home_settings.html',
        'sitoj_author.html', 'partials/sj_questions.html', 'partials/sj_scoreboard.html', 'partials/sj_account_tabs.html']);
    for (const item of templates) assert.doesNotMatch(read('templates/' + item), /域|训练计划|标签|标程|一键|https?:\/\//);
    for (const file of ['frontend/author.ts', 'frontend/secondary.ts', 'lib/author-core.ts', 'lib/secondary-core.ts']) {
        assert.doesNotMatch(read(file), /域|训练计划|标签|标程|一键|innerHTML/);
    }
});
test('stale single and paired records beyond the freeze time withhold the entire board', () => {
    const cutoff = new Date(1700000000000);
    const rid = (seconds: number) => seconds.toString(16) + '0'.repeat(16);
    const cell = { type: 'record' as const, value: '100', raw: rid(1699999999) };
    assert.equal(containsLateRecord([[], [cell]], cutoff), false);
    assert.equal(containsLateRecord([[], [{ ...cell, raw: rid(1700000001) }]], cutoff), true);
    assert.equal(containsLateRecord([[], [{ type: 'records', value: '', raw: [cell, { raw: rid(1700000001) }] }]], cutoff), true);
});
const payload = { rows, udict: users, groups, pdict: { 123: { nAccept: 100 } }, tdoc: { rule: 'ledo', docId: 't', lockAt: new Date(10) } };

test('frozen projections protect raw classic, JSON, PJAX, downloadable and error responses', () => {
    for (const view of ['default', 'csv', 'html']) {
        const policy = boardPolicy(view, false, false, false, true);
        assert.equal(policy.projectDownload, view !== 'default');
        for (const rule of ['strictioi', 'ledo', 'acm']) {
            const d = projectBoard({ ...payload, tdoc: { ...payload.tdoc, rule } }, { ...policy, uid: 1 });
            assert.deepEqual([d.rows, d.udict, d.pdict, d.withheld], [[[]], {}, {}, true]);
        }
    }
    assert.throws(() => boardPolicy('ghost', false, false, true, true));
    assert.throws(() => boardPolicy(['default'], false, false, false, true));
    assert.throws(() => boardPolicy('csv', true, false, true, true));
    assert.equal(boardPolicy('default', true, true, true, true).locked, false);
    assert.notEqual(boardVersion(payload.tdoc), boardVersion({ ...payload.tdoc, unlocked: true }));
    const response = { body: payload, template: 'classic', pjax: 'native', type: 'csv', disposition: 'file' };
    assert.throws(() => projectBoard({ ...detachBoard(response).body, rows: null }, access));
    assert.deepEqual(response.body, {});
    assert.ok(!response.pjax && !response.template && !response.type && !response.disposition);
    const hooks = read('lib/secondary.ts');
    assert.match(hooks, /handler\/error\/ContestScoreboard/);
    assert.match(hooks, /handler\/after\/ContestScoreboard#get[\s\S]*detachBoard[\s\S]*projectBoard[\s\S]*exportCells/);
});
test('missing or stale cached status cannot expose rankings via totals', () => {
    const expected = { score: 8, display: { 1: { score: 8, rid: 'a' } } };
    assert.ok(currentProjection(expected, expected));
    assert.ok(!currentProjection({ score: 8 }, expected));
    assert.ok(!currentProjection({ ...expected, score: 9 }, expected));
    assert.ok(!currentProjection({ ...expected, display: { 1: { score: 8, rid: 'b' } } }, expected));
});
test('raw usernames are private across all score projections, alias search and exports', () => {
    const student = '20261000001';
    const data = { ...payload, rows: [rows[0], rows[1].map(c => c.type === 'user' ? { ...c, value: student } : c)],
        udict: { 9: { uname: student, displayName: student } } };
    const d = projectBoard(data, access);
    assert.ok(!JSON.stringify(d).includes(student));
    const publicRow = boardRows(d.rows, d.udict, d.groups, access)[0];
    assert.match(publicRow.name, /^成员 [A-F0-9]{10}$/);
    assert.equal(publicRow.uid, undefined);
    assert.equal(publicRow.key, d.rows[1][1].raw);
    assert.equal(publicRow.key, d.groups[0].uids[0]);
    assert.deepEqual(publicRow.groupIds, [0]);
    assert.equal(projectBoard(data, access).rows[1][1].raw, publicRow.key);
    assert.notEqual(projectBoard({ ...data, tdoc: { docId: 'another' } }, access).rows[1][1].raw, publicRow.key);
    assert.ok(!boardCsv(exportCells(d.rows)).includes(student));
    assert.ok(boardCsv(exportCells(d.rows)).includes(publicRow.name));
    assert.equal(projectBoard(data, { ...access, uid: 9 }).udict[publicRow.key].uname, student);
    assert.equal(projectBoard(data, { ...access, privateInfo: true }).udict[9].uname, student);
});
test('homework distinguishes submitted zero, no attempt and no assignment', () => {
    const make = (raw?: string) => ({ ...payload, tdoc: { rule: 'homework' }, rows: [
        [{ type: 'user' }, { type: 'total_score' }, { type: 'problem' }],
        [{ type: 'user', raw: 9 }, { type: 'string', value: '0' }, { type: 'record', value: '0', raw }],
    ] });
    for (const [raw, assigned, label] of [['rid', [9], '0'], ['', [9], '未提交'], ['', [], '未分配']] as const) {
        const d = projectBoard(make(raw), access, new Set<number>(assigned));
        assert.deepEqual(d.rows[1].slice(1).map(c => c.value), [label, label]);
    }
});
test('weighted aggregate respects Ledo penalties and Strict IOI best subtasks', () => {
    assert.equal(weightedScore('ledo', 50, { penaltyScore: 72 }, { score: 80 }), 36);
    assert.equal(weightedScore('strictioi', 120, { score: 90 }, { score: 20 }), 108);
    assert.equal(weightedScore('strictioi', 100, { score: 80 }, {}), undefined);
    for (const rule of ['strictioi', 'ledo']) assert.equal(weightedScore(rule, 120, {}, { score: 20 }), undefined);
});
test('automatic refresh uses the protected fragment and restores filtering and stars', () => {
    assert.match(read('templates/partials/sj_scoreboard.html'), /data-fragment-id="scoreboard"/);
    assert.match(read('lib/secondary.ts'), /pjax: modern \? 'partials\/sj_scoreboard.html'/);
    assert.match(read('frontend/secondary.ts'), /MutationObserver\(initScoreboard\)[\s\S]*filters.get\(key\)[\s\S]*star.onclick/);
});
test('no public UID attributes or profile navigation and separate correction columns', () => {
    const template = read('templates/partials/sj_scoreboard.html');
    assert.doesNotMatch(template, /data-uid=/);
    assert.match(template, /data-row-key="{{ row.key }}"/);
    assert.match(template, /if board.privateInfo %}<a href="{{ url\('user_detail'/);
    const values = exportCells([
        [{ type: 'problem', value: 'A' }, { type: 'problem', value: 'B' }],
        [{ type: 'records', value: '', raw: [{ value: '40' }, { value: '100' }] }, { type: 'record', value: '0' }],
        [{ type: 'record', value: '77' }, { type: 'record', value: '25' }],
    ] as any).map(row => row.map(c => c.value));
    assert.deepEqual(values, [['A · 正式成绩', 'A · 赛后补题', 'B'], ['40', '100', '0'], ['77', '', '25']]);
});
test('assignment exports retain titles and separate raw, adjusted and elapsed values including zero', () => {
    const tdoc = { docId: 't', rule: 'homework', beginAt: new Date(0) };
    const pdict = { 11: { title: '区间最值' }, 22: { title: '字符串' } };
    const header = [{ type: 'user', value: '成员' }, { type: 'total_score', value: '得分' }, { type: 'time', value: '时间' },
        { type: 'problem', raw: 11, value: 'A' }, { type: 'problem', raw: 22, value: 'B' }];
    const rid = (seconds: number) => ({ getTimestamp: () => new Date(seconds * 1000) });
    const data = projectBoard({ tdoc, pdict, udict: { 9: { uname: '20261000001' } }, rows: [header, [
        { type: 'user', raw: 9 }, { type: 'string', value: '65' }, { type: 'time', raw: 126, value: '0:02' },
        { type: 'record', value: '65 / 80\n0:01', raw: rid(61), score: 80 },
        { type: 'record', value: '0\n0:01', raw: rid(65), score: 0 },
    ]] }, access);
    const exported = exportCells(data.rows, undefined, { rule: tdoc.rule, pdict });
    assert.deepEqual(exported[0].slice(1).map(c => c.value), ['折后总分', '原始总分', '总用时（秒）',
        'A 区间最值 · 折后分', 'A 区间最值 · 原始分', 'A 区间最值 · 用时（秒）',
        'B 字符串 · 折后分', 'B 字符串 · 原始分', 'B 字符串 · 用时（秒）']);
    assert.deepEqual(exported[1].slice(1).map(c => Number(c.value)), [65, 80, 126, 65, 80, 61, 0, 0, 65]);
    const csv = boardCsv(exported);
    assert.equal(csv.split('\n').length, 2);
    assert.doesNotMatch(csv, /20261000001|65 \/ 80/);
});
test('realtime OI replays journals chronologically and sorts recomputed scores without mutating cached data', () => {
    const event = { rule: 'oi', lockAt: new Date(20) };
    const entry = (time: number, score: number) => ({ score, rid: { getTimestamp: () => new Date(time) } });
    const cached = [{ uid: 2, score: 50, journal: [entry(5, 50)] },
        { uid: 1, score: 0, journal: [entry(30, 95), entry(10, 0)] }];
    const { ordered } = liveStatuses(event, cached, {
        statusSort: { score: -1 }, stat: (t, entries) => ({ score: entries.at(-1).score }),
    });
    assert.deepEqual(ordered.map(s => s.score), [95, 50]);
    assert.equal(cached[1].journal[0].score, 95);
    assert.equal(event.lockAt.getTime(), 20);
});
test('ACM export keeps elapsed seconds that the minute-only display omits', () => {
    const tdoc = { rule: 'acm', beginAt: new Date(0) };
    const pdict = { 1: { title: '求和' } };
    const data = projectBoard({ tdoc, pdict, udict: {}, rows: [
        [{ type: 'solved', value: '通过\n用时' }, { type: 'problem', raw: 1, value: 'A' }],
        [{ type: 'time', value: '1\n0:21', hover: '00:21:01' },
            { type: 'record', value: '+1\n0:01', raw: { getTimestamp: () => new Date(61000) }, score: 100 }],
    ] }, access);
    const output = exportCells(data.rows, undefined, { rule: tdoc.rule, pdict });
    assert.deepEqual(output[1].map(c => c.value), ['1', '1261', '1', '61', '20', '0']);
});
