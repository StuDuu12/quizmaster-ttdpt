const { test } = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../extension/quiz-core.js');
const T = require('../extension/template.js');

test('sample template imports cleanly for all four types and keeps its answers', () => {
  const { ok, errors, total } = T.fromTemplate(T.sample());
  assert.deepEqual(errors, []);
  assert.equal(total, 4);
  assert.deepEqual(ok.map(r => r.item.type), ['multiplechoice', 'match', 'sequences', 'fill']);
  assert.ok(ok.every(r => r.value && r.answered && r.answered.answerStatus === 'verified'));
  assert.equal(Q.status(ok[1].answered), 'verified');
  assert.deepEqual(Q.expected(ok[1].answered), { a: '2', b: '1', c: '3' });
  assert.deepEqual(Q.expected(ok[2].answered), ['Thu âm analog', 'Lấy mẫu', 'Lượng tử hóa', 'Mã hóa']);
});

test('export then import round-trips questions and drafts', () => {
  const { ok } = T.fromTemplate(T.sample());
  const drafts = new Map(ok.map(r => [r.item.question, r.value]));
  const doc = T.toTemplate(ok.map(r => r.item), q => drafts.get(q.question));
  assert.deepEqual(doc.questions.map(q => q.answer), T.sample().questions.map(q => q.answer));
  const again = T.fromTemplate(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(again.errors, []);
  assert.deepEqual(again.ok.map(r => r.value), ok.map(r => r.value));
});

test('questions without answers import as raw only', () => {
  const doc = { format: T.FORMAT, questions: [{ type: 'fill', question: 'Q ____', blanks: 2 }] };
  const { ok, errors } = T.fromTemplate(doc);
  assert.deepEqual(errors, []);
  assert.equal(ok[0].value, null);
  assert.equal(ok[0].answered, null);
  assert.equal(ok[0].item.blankCount, 2);
});

test('invalid questions are reported with their number and valid ones still import', () => {
  const q = (o) => ({ type: 'multiplechoice', question: 'Q', options: ['a', 'b'], ...o });
  const { ok, errors } = T.fromTemplate({ questions: [
    q({}), q({ options: ['a'] }), q({ answer: ['zzz'] }), { type: 'foo', question: 'Q' },
    { type: 'match', question: 'Q', columnA: ['x', 'y'], columnB: ['1', '2'], answer: { z: '1' } },
    { type: 'sequences', question: 'Q', items: ['a', 'b'], answer: ['a', 'a'] },
    { type: 'fill', question: 'Q', blanks: 2, answer: ['one'] },
    q({ multiple: false, answer: ['a', 'b'] })
  ] });
  assert.equal(ok.length, 1);
  assert.equal(errors.length, 7);
  assert.ok(errors.every((e, i) => /^Câu \d+:/.test(e)));
  assert.match(errors[0], /^Câu 2:/);
});

test('wrong file shape gives a clear error', () => {
  assert.throws(() => T.fromTemplate({ foo: 1 }), /không đúng mẫu/);
  assert.throws(() => T.fromTemplate({ format: 'other', questions: [] }), /format/);
});

const X = require('../extension/xlsx.js');
const fs = require('node:fs');
const path = require('node:path');

test('xlsx written by us reads back, including special characters and multi-line text', async () => {
  const rows = [['Chủ đề', 'Câu hỏi'], ['T', 'Có <a> & "b"\nDòng 2'], ['', 3]];
  const back = await X.read(X.write([{ name: 'Trắc nghiệm', rows }, { name: 'B', rows: [['x']] }]));
  assert.deepEqual(back.map(s => s.name), ['Trắc nghiệm', 'B']);
  assert.deepEqual(back[0].rows, [['Chủ đề', 'Câu hỏi'], ['T', 'Có <a> & "b"\nDòng 2'], ['', '3']]);
});

test('xlsx made by Excel-like tools (deflate + shared strings) is readable', async () => {
  const back = await X.read(fs.readFileSync(path.join(__dirname, 'fixtures/openpyxl.xlsx')));
  assert.deepEqual(back[0].rows[1], ['Tổng quan', 'Có <ký tự> & "đặc biệt"?', '1, 3']);
  assert.deepEqual(back[0].rows[2], ['', 'Số', '2']);
});

test('spreadsheet template round-trips to the same questions as the JSON sample', async () => {
  const sample = T.sample();
  const bytes = X.write(T.toSheets(sample.questions, { guide: true }));
  const sheets = await X.read(bytes);
  assert.deepEqual(sheets.map(s => s.name), ['Trắc nghiệm', 'Nối cột', 'Sắp xếp', 'Điền từ', 'Hướng dẫn']);
  const doc = T.fromSheets(sheets);
  const strip = q => { const { _where, ...rest } = q; return rest; };
  assert.deepEqual(doc.questions.map(strip), sample.questions);
  const a = T.fromTemplate(doc), b = T.fromTemplate(sample);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(a.ok.map(r => r.value), b.ok.map(r => r.value));
});

test('spreadsheet answers use numbers and errors name the sheet and row', () => {
  const sheets = [
    { name: 'Trắc nghiệm', rows: [['Chủ đề', 'Câu hỏi', 'Đáp án', 'Chọn nhiều', 'PA 1', 'PA 2', 'PA 3'], ['', 'Q1', '1, 3', 'có', 'a', 'b', 'c'], ['', 'Q2', '9', '', 'a', 'b', 'c']] },
    { name: 'Nối cột', rows: [['Câu hỏi', 'Đáp án', 'A1', 'A2', 'B1', 'B2'], ['Q3', '1-2, 2-1', 'x', 'y', 'p', 'q'], ['Q4', 'sai', 'x', 'y', 'p', 'q']] },
    { name: 'Sắp xếp', rows: [['Câu hỏi', 'Đáp án', 'Bước 1', 'Bước 2'], ['Q5', '2, 1', 'first', 'second']] },
    { name: 'Điền từ', rows: [['Câu hỏi', 'Số ô', 'Đáp án ô 1'], ['Q6', '', 'x']] },
    { name: 'Ghi chú', rows: [['bỏ qua']] }
  ];
  const { ok, errors } = T.fromTemplate(T.fromSheets(sheets));
  assert.equal(ok.length, 4);
  assert.deepEqual(ok[0].value, { choices: ['a', 'c'] });
  assert.deepEqual(ok[1].value, { pairs: [{ a: 'a', b: '2' }, { a: 'b', b: '1' }] });
  assert.deepEqual(ok[2].value, { order: ['second', 'first'] });
  assert.deepEqual(ok[3].value, { blanks: ['x'] });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^Trắc nghiệm, dòng 3:/);
  assert.match(errors[1], /^Nối cột, dòng 3:/);
  assert.throws(() => T.fromSheets([{ name: 'Khác', rows: [] }]), /Không thấy sheet/);
});
