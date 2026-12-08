const { test } = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../extension/quiz-core.js');

test('raw bank keeps source structures without correct answers or user selections', () => {
  const raw = Q.toRaw({ questionId: '7', type: 'match', question: 'Nối', answer: 'A | 1', answerStatus: 'verified', correctAnswers: ['secret'], userAnswer: 'selected', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', matchData: { colA: [{ key: 'a', text: 'Alpha' }], colB: [{ key: '1', text: 'One' }], pairs: [{ colA: 'Alpha', colB: 'One' }] } });
  assert.equal(raw.answer, '');
  assert.equal(raw.answerStatus, 'missing');
  assert.equal(raw.correctAnswers, undefined);
  assert.equal(raw.userAnswer, undefined);
  assert.deepEqual(raw.matchData.pairs, []);
  assert.equal(raw.matchData.colB[0].text, 'One');
});

test('raw bank keeps all choices and displayed sequence while retaining richer earlier captures', () => {
  const items = [
    { questionId: '1', type: 'multiplechoice', question: 'Chọn', options: ['A', 'B', 'C', 'D'], answer: 'B', selectionMode: 'multiple' },
    { questionId: '2', type: 'sequences', question: 'Xếp', sequenceItems: ['Z', 'X', 'Y'], correctSequence: ['X', 'Y', 'Z'] }
  ];
  const bank = Q.rawBankFrom(items, [{ ...items[0], options: [], answer: 'C' }]);
  assert.deepEqual(Object.values(bank).find(q => q.questionId === '1').options, items[0].options);
  assert.deepEqual(Object.values(bank).find(q => q.questionId === '2').sequenceItems, ['Z', 'X', 'Y']);
  assert.ok(Object.values(bank).every(q => q.answer === '' && !q.correctSequence));
  assert.ok(Q.matches({type:'sequences',question:'Legacy',sequenceItems:[],steps:['Step one','Step two']}, 'step two'));
});
