import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { boardRows, clarificationAccess, containsLateRecord, discussionAccess, hasFrozenProjection, scoreText, secondaryTemplate } from '../../src/sitoj-theme/lib/secondary-core.ts';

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
    assert.match(read('lib/secondary.ts'), /String\(doc.parentId\) !== String\(tid\)/);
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
    assert.doesNotMatch(read('templates/sitoj_scoreboard.html'), /\|safe|journal|\.detail|\.style/);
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
    assert.equal(mine.members, 'other');
    assert.equal(mine.cells[2].records[0].rid, 'a');
});

test('all styles registered, secondary controls loaded and user copy checked', () => {
    for (const css of readdirSync(root + 'frontend').filter(n => n.endsWith('.css'))) {
        assert.ok(read('lib/stylesheet.ts').includes("'" + css.slice(0, -4) + "'"));
    }
    assert.match(read('frontend/sitoj-theme.page.ts'), /initScoreboard\(\)/);
    const templates = new Set([...pages.map(p => secondaryTemplate(p + '.html')), 'sitoj_home_settings.html',
        'sitoj_author.html', 'partials/sj_questions.html', 'partials/sj_account_tabs.html']);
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
