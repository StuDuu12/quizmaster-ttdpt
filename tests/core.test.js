const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const corePath = path.join(__dirname, '../extension/quiz-core.js');
test('shared question engine exists', () => assert.ok(fs.existsSync(corePath), 'missing shared question engine'));
if (fs.existsSync(corePath)) {
  const Q = require(corePath);
  test('accent-free multiword search covers choices and both matching columns', () => {
    const q = { question: 'Ghép nối', answer: '', options: ['Đĩa mềm'], matchData: { colB: [{ text: 'Lưu trữ' }] } };
    assert.ok(Q.matches(q, 'dia luu tru'));
    assert.equal(Q.matches(q, 'dia', 'question'), false);
  });
  test('different IDs with the same generic title remain separate', () => {
    const bank = {};
    Q.mergeInto(bank, { questionId: '1', question: 'Điền từ thích hợp', type: 'fill', answer: 'A' });
    Q.mergeInto(bank, { questionId: '2', question: 'Điền từ thích hợp', type: 'fill', answer: 'B' });
    assert.equal(Object.keys(bank).length, 2);
  });
  test('test and main sites cannot overwrite questions with the same source ID', () => {
    const sandbox = { questionId: '31', question: 'Câu hỏi bản test', type: 'fill', answer: 'test', sourceUrl: 'https://test.learning2ne1.com/view/show_score_lt.html' };
    const live = { questionId: '31', question: 'Câu hỏi bản chính', type: 'fill', answer: 'live', sourceUrl: 'https://learning2ne1.com/view/show_score_lt.html' };
    const bank = Q.bankFrom([sandbox], [live]);
    assert.equal(Object.keys(bank).length, 2);
    assert.equal(bank[Q.keyOf(sandbox)].answer, 'test');
    assert.equal(bank[Q.keyOf(live)].answer, 'live');
  });
  test('a legacy ID without provenance is not assigned to a website by inference', () => {
    const legacy = { questionId: '31', question: 'Đề cũ', type: 'fill', answer: 'A' };
    const identified = { ...legacy, sourceUrl: 'https://learning2ne1.com/view/show_score_lt.html' };
    const bank = Q.bankFrom([legacy], [identified], [legacy]);
    assert.equal(Object.keys(bank).length, 2);
    assert.equal(bank[Q.keyOf(identified)].answer, 'A');
    assert.equal(bank[Q.keyOf(legacy)].sourceUrl, undefined);
  });
  test('unidentified result does not overwrite a known generic title', () => {
    const bank = Q.bankFrom([{ questionId: '1', question: 'Điền từ', type: 'fill', answer: 'A' }]);
    Q.mergeInto(bank, { question: 'Điền từ', type: 'fill', answer: 'B', capturedAt: '2026-10-20' });
    assert.equal(bank['id:1'].answer, 'A');
    assert.equal(Object.keys(bank).length, 2);
  });
  test('partial server response never replaces a verified sequence', () => {
    const bank = {};
    Q.mergeInto(bank, { questionId: '1', question: 'Sắp xếp', type: 'sequences', answer: 'A → B', correctSequence: ['A', 'B'], answerStatus: 'verified' });
    Q.mergeInto(bank, { questionId: '1', question: 'Sắp xếp', type: 'sequences', answer: 'B', answerStatus: 'partial' });
    assert.deepEqual(bank['id:1'].correctSequence, ['A', 'B']);
    assert.equal(bank['id:1'].answerStatus, 'verified');
  });
  test('old popup or offline snapshots cannot replace fresher source answers', () => {
    const latest = { questionId: '1', question: 'Đề', type: 'multiplechoice', answer: 'new', correctAnswers: ['new'], capturedAt: '2026-10-20T10:00:00Z', answerStatus: 'verified' };
    const old = { ...latest, answer: 'old', correctAnswers: ['old'], capturedAt: '2026-10-19T10:00:00Z' };
    const bank = Q.bankFrom([latest], [old], [{ question: 'Đề', type: 'multiplechoice', answer: 'legacy' }]);
    assert.equal(bank['id:1'].answer, 'new');
    assert.deepEqual(bank['id:1'].correctAnswers, ['new']);
  });
  test('verified structural enrichment is retained even when its observation is older', () => {
    const bank = Q.bankFrom([
      { questionId: '1', question: 'Order', type: 'sequences', answer: 'B', answerStatus: 'partial', capturedAt: '2026-10-20T10:00:00Z' }
    ], [
      { questionId: '1', question: 'Order', type: 'sequences', answer: 'A → B', answerStatus: 'verified', correctSequence: ['A', 'B'], capturedAt: '2026-10-19T10:00:00Z' }
    ]);
    assert.equal(bank['id:1'].answerStatus, 'verified');
    assert.deepEqual(Q.expected(bank['id:1']), ['A', 'B']);
  });
  test('stale local records do not duplicate identified questions or confirm legacy guesses', () => {
    const q = { questionId: '1', question: 'Ghép nối', type: 'match', answer: 'A | B', capturedAt: '2026-10-20', answerStatus: 'partial', matchData: { colA: [{ key: 'a', text: 'A' }, { key: 'b', text: 'C' }], colB: [{ key: '1', text: 'B' }, { key: '2', text: 'D' }], pairs: [{ colA: 'A', colB: 'B', letter: 'a', num: '1' }] } };
    const legacy = { question: 'Ghép nối', type: 'match', answer: 'A | B\nC | D', matchData: { ...q.matchData, pairs: [...q.matchData.pairs, { colA: 'C', colB: 'D', letter: 'b', num: '2' }] } };
    const bank = Q.bankFrom([legacy], [q]);
    assert.equal(Q.status(bank['id:1']), 'partial');
    Q.mergeInto(bank, legacy);
    assert.equal(Object.keys(bank).length, 1);
    assert.equal(Q.status(bank['id:1']), 'partial');
    assert.equal(bank['id:1'].matchData.pairs.length, 1);
  });
  test('matching and ordering are graded against confirmed structure', () => {
    const q = { type: 'sequences', answerStatus: 'verified', correctSequence: ['A', 'B'] };
    assert.equal(Q.grade(q, ['B', 'A']), false);
    assert.equal(Q.grade(q, ['A', 'B']), true);
    const m = { type: 'match', answerStatus: 'verified', matchData: { pairs: [{ letter: 'a', num: '2' }, { letter: 'b', num: '1' }] } };
    assert.equal(Q.grade(m, { a: '1', b: '2' }), false);
    assert.equal(Q.grade(m, { a: '2', b: '1' }), true);
    assert.equal(Q.grade({ type: 'sequences', answerStatus: 'partial' }, ['A']), null);
  });
  test('multiple correct choices require the exact set', () => {
    const q = { type: 'multiplechoice', answer: 'TIFF | JFIF | PNG', correctAnswers: ['TIFF', 'JFIF', 'PNG'] };
    assert.equal(Q.grade(q, ['TIFF']), false);
    assert.equal(Q.grade(q, ['PNG', 'TIFF', 'JFIF']), true);
    assert.equal(Q.grade({ type: 'multiplechoice', answer: 'TIFF | JFIF | PNG' }, ['PNG', 'TIFF', 'JFIF']), true);
  });
  test('singlechoice from the website belongs to the choice filter and grading', () => {
    assert.equal(Q.typeOf({ type: 'Singlechoice' }), 'multiplechoice');
    assert.equal(Q.grade({ type: 'singlechoice', answer: 'A', correctAnswers: ['A'] }, ['A']), true);
  });
  test('legacy structural answers require verification', () => {
    assert.equal(Q.status({ type: 'sequences', steps: ['A', 'B'], answer: 'A -> B' }), 'partial');
    assert.equal(Q.status({ type: 'match', answer: 'A | B' }), 'partial');
  });
}
test('topic key comes from the learning bit id in the source URL', () => {
  const Q = require('../extension/quiz-core.js');
  assert.equal(Q.topicKeyOf({ sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC' }), 'learning2ne1.com:34');
  assert.equal(Q.topicKeyOf({ sourceUrl: 'not a url' }), '');
});

test('a legacy result-page record merges into the scanned question with the same text and gets its columns', () => {
  const Q = require('../extension/quiz-core.js');
  const SRC = 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31';
  const legacy = { type: 'match', question: 'Ghép nối A với B', answer: 'x | y', answerStatus: 'verified', matchData: { colA: [], colB: [], pairs: [{ colA: 'x', colB: 'y', letter: 'a', num: '1' }] } };
  const scanned = { type: 'match', questionId: '77', question: 'Ghép nối A với B', sourceUrl: SRC, matchData: { colA: [{ key: 'a', text: 'x' }], colB: [{ key: '1', text: 'y' }], pairs: [] } };
  const { all } = Q.splitBanks(Q.bankFrom({}, [legacy]), Q.rawBankFrom({}, [scanned]));
  assert.equal(all.length, 1);
  assert.equal(all[0].matchData.colA.length, 1);
  assert.equal(all[0].matchData.pairs.length, 1);
  assert.deepEqual(all[0].mergedKeys, [Q.keyOf(legacy)]);
  // Hai bản có ID khớp: không đoán, giữ riêng.
  const twin = { ...scanned, questionId: '78' };
  assert.equal(Q.splitBanks(Q.bankFrom({}, [legacy]), Q.rawBankFrom({}, [scanned, twin])).all.length, 3);
});

test('a record without sourceUrl but with the same questionId and text merges into the sourced one instead of doubling the count', () => {
  const Q = require('../extension/quiz-core.js');
  const SRC = 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31';
  const sourced = { type: 'multiplechoice', questionId: '1543', question: 'Hình ảnh này là một ____ animation', options: ['Drawing', 'Painting'], selectionMode: 'single', sourceUrl: SRC };
  const noSource = { type: 'multiplechoice', questionId: '1543', question: 'Hình ảnh này là một ____ animation', options: ['Drawing', 'Painting'], selectionMode: 'single' };
  const { all } = Q.splitBanks({}, Q.rawBankFrom({}, [sourced, noSource]));
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].mergedKeys, ['id:1543']);
  // cùng questionId nhưng khác nội dung: là hai câu khác nhau, giữ riêng
  const other = { ...noSource, question: 'Câu hoàn toàn khác về nội dung' };
  assert.equal(Q.splitBanks({}, Q.rawBankFrom({}, [sourced, other])).all.length, 2);
});

test('cleanTopic collapses concatenated duplicates and splitBanks heals incomplete records across sites/answers/sequences', () => {
  const Q = require('../extension/quiz-core.js');
  assert.equal(Q.cleanTopic('Tổng quanTổng quan'), 'Tổng quan');
  assert.equal(Q.cleanTopic('Tổng quan Tổng quan'), 'Tổng quan');

  // 1) Legacy sequence with -> steps recovers steps automatically
  const legacySeq = { type: 'sequences', question: 'Quy trình đọc văn bản', answer: 'Bước 1\n-> Bước 2\n-> Bước 3' };
  const seqRes = Q.splitBanks(Q.bankFrom({}, [legacySeq]), {});
  assert.equal(seqRes.all.length, 1);
  assert.deepEqual(seqRes.all[0].steps, ['Bước 1', 'Bước 2', 'Bước 3']);
  assert.equal(Q.hasStructure(seqRes.all[0]), true);

  // 2) Same questionId on both test and real sites absorbs legacy record without staying stuck
  const legacyMc = { type: 'multiplechoice', question: 'Đơn vị thông tin nhỏ nhất?', answer: 'Bit', answerStatus: 'verified' };
  const onTest = { type: 'multiplechoice', questionId: '90', question: 'Đơn vị thông tin nhỏ nhất?', sourceUrl: 'https://test.learning2ne1.com/view/luyentap.php', options: ['Bit', 'Byte'] };
  const onReal = { type: 'multiplechoice', questionId: '90', question: 'Đơn vị thông tin nhỏ nhất?', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', options: ['Bit', 'Byte'] };
  const mcRes = Q.splitBanks(Q.bankFrom({}, [legacyMc]), Q.rawBankFrom({}, [onTest, onReal]));
  assert.equal(mcRes.all.length, 2);
  assert.ok(mcRes.all.every(q => Q.hasStructure(q)));

  // 3) Answer-content disambiguation heals generic-title legacy match when only 1 ID contains that pair
  const legMatch = { type: 'match', question: 'Tìm ứng dụng thích hợp', answer: 'Mai gọi video | Video Presentation' };
  const m1 = { type: 'match', questionId: '101', question: 'Tìm ứng dụng thích hợp', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', matchData: { colA: [{ key: 'a', text: 'Mai gọi video' }], colB: [{ key: '1', text: 'Video Presentation' }], pairs: [] } };
  const m2 = { type: 'match', questionId: '102', question: 'Tìm ứng dụng thích hợp', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', matchData: { colA: [{ key: 'a', text: 'Chỉnh ảnh' }], colB: [{ key: '1', text: 'Photoshop' }], pairs: [] } };
  const matchRes = Q.splitBanks(Q.bankFrom({}, [legMatch]), Q.rawBankFrom({}, [m1, m2]));
  assert.equal(matchRes.all.length, 2);
  assert.ok(matchRes.all.every(q => Q.hasStructure(q)));

  // 4) Old Trang test record WITH questionId but missing options borrows options from complete Trang thật twin
  const oldTestNoOpts = { type: 'multiplechoice', questionId: '50', question: 'Đơn vị nhỏ nhất là gì?', sourceUrl: 'https://test.learning2ne1.com/view/show_score_lt.html', answer: 'Bit', answerStatus: 'verified' };
  const fullReal = { type: 'multiplechoice', questionId: '50', question: 'Đơn vị nhỏ nhất là gì?', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', options: ['Bit', 'Byte', 'KB'] };
  const borrowed = Q.splitBanks(Q.bankFrom({}, [oldTestNoOpts]), Q.rawBankFrom({}, [fullReal]));
  assert.ok(borrowed.all.every(q => q.options?.length === 3));

  // 5) Unidentified legacy record without options is dropped once every distinct structured questionId already exists without losing unique verified answers
  const legMissing = { type: 'multiplechoice', question: 'Động vật trao đổi thông tin qua gì?' };
  const idA = { type: 'multiplechoice', questionId: '8828', question: 'Động vật trao đổi thông tin qua gì?', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', options: ['Âm thanh', 'Mùi hương', 'Cử chỉ'] };
  const idB = { type: 'multiplechoice', questionId: '8886', question: 'Động vật trao đổi thông tin qua gì?', sourceUrl: 'https://learning2ne1.com/view/luyentap.php', options: ['Âm thanh, mùi hương (hóa học) và cử chỉ.', 'Khác'] };
  const dropMissingRes = Q.splitBanks({}, Q.rawBankFrom({}, [legMissing, idA, idB]));
  assert.equal(dropMissingRes.all.length, 2);
  assert.ok(dropMissingRes.all.every(q => Q.hasStructure(q)));

  const legAnswered = { type: 'multiplechoice', question: 'Động vật trao đổi thông tin qua gì?', answer: 'Âm thanh | Khác khác', answerStatus: 'verified' };
  const idAAns = { ...idA, answer: 'Âm thanh', answerStatus: 'verified' };
  const idBAns = { ...idB, answer: 'Âm thanh, mùi hương (hóa học) và cử chỉ.', answerStatus: 'verified' };
  const dropAnsweredRes = Q.splitBanks(Q.bankFrom({}, [legAnswered, idAAns, idBAns]), {});
  assert.equal(dropAnsweredRes.all.length, 2);
  assert.ok(dropAnsweredRes.all.every(q => Q.hasStructure(q)));

  // Keep legacy if it holds a unique verified answer while ID twins have no answer yet
  const keptUniqueAns = Q.splitBanks(Q.bankFrom({}, [legAnswered]), Q.rawBankFrom({}, [idA, idB]));
  assert.equal(keptUniqueAns.all.length, 3);
});

test('rekeyMatchPairs maps a stored match answer onto a page whose column B was reshuffled, by text', () => {
  const Q = require(path.join(__dirname, '../extension/quiz-core.js'));
  const colA = [{ key: 'a', text: 'Tham gia tích cực' }, { key: 'b', text: 'Tuyến tính' }, { key: 'c', text: 'Hình ảnh chuyển động' }, { key: 'd', text: 'Mô hình dạy' }];
  // Đáp án đã chốt: chữ đúng, nhưng số cột B là của một lần chụp khác.
  const value = { pairs: [
    { a: 'a', b: '1', colA: 'Tham gia tích cực', colB: 'interactive media' },
    { a: 'b', b: '2', colA: 'Tuyến tính', colB: 'Movie' },
    { a: 'c', b: '3', colA: 'Hình ảnh chuyển động', colB: 'Animation' },
    { a: 'd', b: '4', colA: 'Mô hình dạy', colB: 'Simulation' }
  ] };
  const page = { type: 'match', matchData: { colA, colB: [{ key: '1', text: 'interactive media' }, { key: '2', text: 'Simulation' }, { key: '3', text: 'Movie' }, { key: '4', text: 'Animation' }] } };
  assert.deepEqual(Q.rekeyMatchPairs(page, value).map(p => `${p.a}-${p.b}`), ['a-1', 'b-3', 'c-4', 'd-2']);
  // Đáp án chỉ có số: dùng bản câu được lưu (ref) để biết chữ, rồi đổi sang số của trang hiện tại.
  const ref = { matchData: { colA, colB: [{ key: '1', text: 'Animation' }, { key: '2', text: 'Simulation' }, { key: '3', text: 'interactive media' }, { key: '4', text: 'Movie' }] } };
  const keysOnly = { pairs: [{ a: 'a', b: '3' }, { a: 'b', b: '4' }, { a: 'c', b: '1' }, { a: 'd', b: '2' }] };
  assert.deepEqual(Q.rekeyMatchPairs(page, keysOnly, ref).map(p => `${p.a}-${p.b}`), ['a-1', 'b-3', 'c-4', 'd-2']);
});
