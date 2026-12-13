import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeCsvCell, parseCsv, serializeCsv } from '../../src/sitoj-tools/lib/csv';

test('parseCsv strips UTF-8 BOM and parses CRLF / LF rows', () => {
    const raw = '\uFEFFstudentId,name,group\r\n20260001,张三,class1\n20260002,李四,class2\r\n\r\n';
    const rows = parseCsv(raw);
    assert.deepEqual(rows, [
        ['studentId', 'name', 'group'],
        ['20260001', '张三', 'class1'],
        ['20260002', '李四', 'class2'],
    ]);
});

test('parseCsv handles quoted commas, escaped quotes, and embedded newlines', () => {
    const raw = 'studentId,name,displayName\n20260001,"张,三","A12-""图灵"""\n20260002,李四,"B01\n队"';
    const rows = parseCsv(raw);
    assert.deepEqual(rows, [
        ['studentId', 'name', 'displayName'],
        ['20260001', '张,三', 'A12-"图灵"'],
        ['20260002', '李四', 'B01\n队'],
    ]);
});

test('parseCsv auto-detects tab-separated Excel paste when no commas exist on first line', () => {
    const raw = '学号\t姓名\t班级\n20260001\t张三\t软工1班';
    const rows = parseCsv(raw);
    assert.deepEqual(rows, [
        ['学号', '姓名', '班级'],
        ['20260001', '张三', '软工1班'],
    ]);
});

test('parseCsv throws on unclosed quote', () => {
    assert.throws(() => parseCsv('studentId,name\n20260001,"张三'), /未闭合的双引号/);
});

test('escapeCsvCell and serializeCsv output UTF-8 BOM and RFC-4180 escaping', () => {
    assert.equal(escapeCsvCell(null), '');
    assert.equal(escapeCsvCell('a,b'), '"a,b"');
    assert.equal(escapeCsvCell('x"y'), '"x""y"');

    const csv = serializeCsv(['学号', '备注'], [['20260001', '正常,通过']]);
    assert.equal(csv.startsWith('\uFEFF'), true);
    assert.equal(csv, '\uFEFF学号,备注\r\n20260001,"正常,通过"\r\n');
});
