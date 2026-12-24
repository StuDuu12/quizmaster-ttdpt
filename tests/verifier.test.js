const test = require('node:test');
const assert = require('node:assert/strict');
const QuizCore = require('../extension/quiz-core.js');
const QuizVerifier = require('../extension/verifier.js');
const QuizAI = require('../extension/ai.js');

globalThis.QuizCore = QuizCore;
globalThis.QuizVerifier = QuizVerifier;

test('100% attempt mathematically proves all 10 answers true, then 90% isolates the 1 wrong answer', () => {
  const baseItems = Array.from({ length: 10 }, (_, i) => ({
    key: `real#q${i + 1}`,
    value: { choices: [`Opt A${i + 1}`] },
    sig: QuizVerifier.canonicalAnswer({ type: 'multiplechoice' }, { choices: [`Opt A${i + 1}`] })
  }));

  const att1 = { id: 'a1', total: 10, scorePct: 100, items: baseItems };
  // Attempt 2 keeps 9 proven questions + 1 new question q11 and scores 90% (9/10)
  const att2 = {
    id: 'a2',
    total: 10,
    scorePct: 90,
    items: [
      ...baseItems.slice(0, 9),
      {
        key: 'real#q11',
        value: { choices: ['Wrong Choice'] },
        sig: QuizVerifier.canonicalAnswer({ type: 'multiplechoice' }, { choices: ['Wrong Choice'] })
      }
    ]
  };

  const res = QuizVerifier.solveAttempts([att1, att2]);
  assert.equal(res.stats.provenTrueCount, 10);
  assert.ok(res.provenTrue['real#q1']);
  assert.ok(res.provenTrue['real#q10']);
  assert.equal(res.provenFalse['real#q11']?.length, 1);
  assert.deepEqual(res.provenFalse['real#q11'][0].value, { choices: ['Wrong Choice'] });
});

test('pairwise subset-difference proves both true and false without any 100% attempt', () => {
  const shared = Array.from({ length: 9 }, (_, i) => ({
    key: `real#s${i + 1}`,
    value: { choices: [`Ans ${i + 1}`] },
    sig: `mc:ans ${i + 1}`
  }));

  // Attempt 1: 9 shared + qX=A -> 80% (8/10)
  // Attempt 2: 9 shared + qX=B -> 90% (9/10)
  // Difference: x(qX, B) - x(qX, A) = 1 => B is 100% TRUE, A is 100% FALSE!
  const att1 = { id: 'p1', total: 10, scorePct: 80, items: [...shared, { key: 'real#qX', value: { choices: ['A'] }, sig: 'mc:a' }] };
  const att2 = { id: 'p2', total: 10, scorePct: 90, items: [...shared, { key: 'real#qX', value: { choices: ['B'] }, sig: 'mc:b' }] };

  const res = QuizVerifier.solveAttempts([att1, att2]);
  assert.equal(res.provenTrue['real#qX']?.sig, 'mc:b');
  assert.equal(res.provenFalse['real#qX']?.[0]?.sig, 'mc:a');
});

test('single-choice N-1 elimination proves the final remaining option true', () => {
  const q = {
    questionId: 'mc4',
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Choose one',
    options: ['Alpha', 'Beta', 'Gamma']
  };
  const key = QuizCore.keyOf(q);
  const attempts = [
    { id: 'e1', total: 1, correct: 0, scorePct: 0, items: [{ key, value: { choices: ['Alpha'] }, sig: QuizVerifier.canonicalAnswer(q, { choices: ['Alpha'] }) }] },
    { id: 'e2', total: 1, correct: 0, scorePct: 0, items: [{ key, value: { choices: ['Beta'] }, sig: QuizVerifier.canonicalAnswer(q, { choices: ['Beta'] }) }] }
  ];
  const res = QuizVerifier.solveAttempts(attempts, { questionsByKey: { [key]: q } });
  assert.deepEqual(res.provenTrue[key]?.value, { choices: ['Gamma'] });
});

test('canonicalAnswer for match questions follows the text, since the LMS reshuffles column B', () => {
  const q1 = { type: 'match', matchData: { colA: [{ key: 'a', text: 'Audio' }, { key: 'b', text: 'Text' }], colB: [{ key: '1', text: '.mp3' }, { key: '2', text: '.txt' }] } };
  const q2 = { type: 'match', matchData: { colA: [{ key: 'a', text: 'Audio' }, { key: 'b', text: 'Text' }], colB: [{ key: '1', text: '.txt' }, { key: '2', text: '.mp3' }] } };
  const sig = QuizVerifier.canonicalAnswer;
  assert.equal(sig(q1, { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] }), sig(q2, { pairs: [{ a: 'a', b: '2' }, { a: 'b', b: '1' }] }));
  assert.notEqual(sig(q1, { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] }), sig(q2, { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] }));
});

test('extractScoreFromDocument ignores pass threshold 80% and reads actual percentage or fraction', () => {
  const docPct = { body: { textContent: 'Tổng quan - Tỷ lệ đạt: 80% - Kết quả bài làm của bạn: 90%' } };
  assert.deepEqual(QuizVerifier.extractScoreFromDocument(docPct, 10), { correct: 9, total: 10, scorePct: 90, source: 'percent' });

  const docFrac = { body: { textContent: 'Tỷ lệ đạt: 80%. Bạn trả lời đúng 7/10 câu.' } };
  assert.deepEqual(QuizVerifier.extractScoreFromDocument(docFrac, 10), { correct: 7, total: 10, scorePct: 70, source: 'fraction' });
});

test('verifyMath checks Nyquist, SQNR, uncompressed audio size, and Shannon-Hartley accurately', () => {
  const qNyq = { type: 'multiplechoice', question: 'Tần số tín hiệu cao nhất là 20 kHz. Theo định lý Nyquist, tần số lấy mẫu tối thiểu là bao nhiêu?', options: ['20 kHz', '40 kHz', '80 kHz'] };
  const mNyq = QuizVerifier.verifyMath(qNyq, { choices: ['20 kHz'] });
  assert.equal(mNyq.suggestedChoice, '40 kHz');
  assert.equal(mNyq.matchesDraft, false);

  const qSnr = { type: 'multiplechoice', question: 'Tính tỷ số tín hiệu trên nhiễu lượng tử hóa SNR với 8 bit?', options: ['49.92 dB', '98.08 dB', '24.08 dB'] };
  const mSnr = QuizVerifier.verifyMath(qSnr, { choices: ['49.92 dB'] });
  assert.equal(mSnr.suggestedChoice, '49.92 dB');
  assert.equal(mSnr.matchesDraft, true);

  const qAudio = { type: 'multiplechoice', question: 'Tính dung lượng file âm thanh stereo 44.1 kHz, 16 bit trong 10 giây (không nén)?', options: ['1.76 MB', '0.88 MB', '3.52 MB'] };
  const mAudio = QuizVerifier.verifyMath(qAudio, { choices: ['1.76 MB'] });
  assert.equal(mAudio.suggestedChoice, '1.76 MB');
  assert.equal(mAudio.matchesDraft, true);
});

test('QuizAI excludes eliminated single-choice options and cross-checks with alternate provider in verify()', async () => {
  const q = { type: 'multiplechoice', selectionMode: 'single', question: 'Định dạng không nén?', options: ['MP3', 'WAV', 'AAC'] };
  const schema = QuizAI.schemaFor(q, [{ value: { choices: ['MP3'] } }]);
  assert.deepEqual(schema.properties.choices.items.enum, ['WAV', 'AAC']);

  let calledUrl = '';
  const fakeFetch = async (url) => {
    calledUrl = url;
    return {
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: JSON.stringify({ verdict: 'disagree', confidence: 95, citation: '02. Dữ liệu - Trang 13', reason: 'WAV không nén còn MP3 nén có mất mát.', suggested: { choices: ['WAV'] } }) }]
      })
    };
  };

  // Draft was by gemini, both keys exist -> verify() MUST cross-check using Claude!
  const v = await QuizAI.verify(
    { provider: 'gemini', geminiKey: 'AIzaTest', apiKey: 'sk-ant-test', model: 'claude-sonnet-5-5' },
    q,
    { by: 'gemini', value: { choices: ['MP3'] } },
    { fetch: fakeFetch, eliminated: [{ value: { choices: ['MP3'] } }] }
  );
  assert.ok(calledUrl.includes('api.anthropic.com'), 'cross-check should use alternate provider');
  assert.equal(v.crossModel, true);
  assert.equal(v.verdict, 'disagree');
  assert.deepEqual(v.suggested, { choices: ['WAV'] });
});

test('line coding matches course Manchester convention, HDB3 000V/B00V rule, and SVG rendering', () => {
  // Course Manchester convention (03. Tín hiệu p43): 1 = +V -> -V, 0 = -V -> +V
  const man = QuizVerifier.encodeLineCode('10', 'manchester', { manchesterMode: 'thomas' });
  assert.deepEqual(man.map(c => [c.first, c.second]), [[1, -1], [-1, 1]]);
  // IEEE 802.3 convention is opposite
  const ieee = QuizVerifier.encodeLineCode('10', 'manchester', { manchesterMode: 'ieee' });
  assert.deepEqual(ieee.map(c => [c.first, c.second]), [[-1, 1], [1, -1]]);

  // HDB3 slide p45 example: 1011 0000 101 -> 3 ones before 0000 (odd) => 000V with V = +1 (same as previous +1)
  const hdb3 = QuizVerifier.encodeLineCode('10110000101', 'hdb3');
  assert.deepEqual(hdb3.map(c => c.first), [1, 0, -1, 1, 0, 0, 0, 1, -1, 0, 1]);
  assert.equal(hdb3[7].tag, 'V');

  // HDB3 even pulses before 0000: 11 0000 -> 2 ones (even) => B00V where B=+1, V=+1
  const hdb3Even = QuizVerifier.encodeLineCode('110000', 'hdb3');
  assert.deepEqual(hdb3Even.map(c => c.first), [1, -1, 1, 0, 0, 1]);
  assert.equal(hdb3Even[2].tag, 'B');
  assert.equal(hdb3Even[5].tag, 'V');

  const svg = QuizVerifier.renderLineCodeSVG('10110000101', 'hdb3');
  assert.ok(svg.startsWith('<svg') && svg.includes('0(V)'));
  assert.ok(svg.includes('var(--qm-wave-ink, #0F172A)'));
  assert.ok(svg.includes('var(--qm-wave-vermilion, #E11D48)'));
  assert.ok(svg.includes('var(--qm-wave-grid, #E2E8F0)'));
  assert.ok(svg.includes('var(--qm-wave-axis, #94A3B8)'));
  assert.ok(svg.includes('var(--qm-wave-label, #475569)'));
  const svgB = QuizVerifier.renderLineCodeSVG('110000', 'hdb3');
  assert.ok(svgB.includes('var(--qm-wave-matcha, #059669)'));

  assert.equal(QuizVerifier.binaryToPolynomial('1101001'), 'x^6 + x^5 + x^3 + 1');

  const det = QuizVerifier.detectLineCodeQuestion({ question: 'Biểu diễn dòng bit PCM 10110000101 theo mã Manchester và HDB3?' });
  assert.equal(det?.bits, '10110000101');
  assert.deepEqual(det?.schemes, ['manchester', 'hdb3']);
});

test('verifyMath solves slide packet delay (full-duplex) and PCM sample count formulas', () => {
  const qDelay = {
    type: 'multiplechoice',
    question: 'Trạm A có 11 gói tin truyền cho B, Trạm B có 8 gói tin truyền cho A. Mỗi gói 300 Byte, v_phát = 33600 b/s, T_xl = 2 ms, S_AB = 1000 m, trao đổi theo phương thức Song công toàn phần. Tổng thời gian truyền?',
    options: ['587 ms', '807.7 ms', '1395 ms']
  };
  const mDelay = QuizVerifier.verifyMath(qDelay, { choices: ['807.7 ms'] });
  assert.ok(mDelay && Math.abs(mDelay.computed - 807.719) < 0.2);
  assert.equal(mDelay.suggestedChoice, '807.7 ms');
  assert.equal(mDelay.matchesDraft, true);

  const qPcm = {
    type: 'multiplechoice',
    question: 'Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [1,3] với giá trị lấy mẫu là 0.5 thì có bao nhiêu giá trị mẫu?',
    options: ['4', '5', '6']
  };
  const mPcm = QuizVerifier.verifyMath(qPcm, { choices: ['5'] });
  assert.equal(mPcm.computed, 5);
  assert.equal(mPcm.suggestedChoice, '5');
  assert.equal(mPcm.matchesDraft, true);
});

/* =========================================================================
   UPGRADE #12: Exact SAT/ILP Constraint Solver & Probe Recommender
   ========================================================================= */
test('SAT/ILP solver proves variables from 3-way overlapping 10-question % attempts that pairwise diff misses', () => {
  const mkItem = (idx, ans = 'A') => ({
    key: `real#q${idx}`,
    value: { choices: [ans] },
    sig: `mc:${ans.toLowerCase()}`
  });
  // S1 = q1..q5, S2 = q6..q10, S3 = q11..q15
  // S1 + S2 = 8 (80%), S2 + S3 = 8 (80%), S1 + S3 = 6 (60%)
  // => S1 + S2 + S3 = 11 => S2 = 5 => ALL 5 questions in S2 are uniquely PROVEN TRUE!
  const s1 = [1, 2, 3, 4, 5].map(i => mkItem(i));
  const s2 = [6, 7, 8, 9, 10].map(i => mkItem(i));
  const s3 = [11, 12, 13, 14, 15].map(i => mkItem(i));

  const attempts = [
    { id: 'ov1', total: 10, scorePct: 80, items: [...s1, ...s2] },
    { id: 'ov2', total: 10, scorePct: 80, items: [...s2, ...s3] },
    { id: 'ov3', total: 10, scorePct: 60, items: [...s1, ...s3] }
  ];

  // Confirm pairwise-only cannot prove anything on this 3-way system
  const noSat = QuizVerifier.solveAttempts(attempts, { enableSat: false });
  assert.equal(noSat.stats.provenTrueCount, 0);
  assert.equal(noSat.stats.provenFalseCount, 0);

  // Exact SAT/ILP proves all 5 variables in S2 and makes zero unsound guesses on S1/S3
  const withSat = QuizVerifier.solveAttempts(attempts);
  assert.equal(withSat.stats.provenTrueCount, 5);
  assert.equal(withSat.stats.satProvenCount, 5);
  for (let i = 6; i <= 10; i++) {
    assert.ok(withSat.provenTrue[`real#q${i}`], `q${i} should be proven true`);
  }
  assert.equal(withSat.provenTrue['real#q1'], undefined);
  assert.equal(withSat.provenTrue['real#q11'], undefined);
});

test('SAT/ILP solver proves variables FALSE via 3-way system and proves TRUE via AMO mutual exclusion', () => {
  // System 1: a + b + c = 1, a + d + e = 1, b + c + d + e = 2 => 2a = 0 => a = FALSE
  const mk = (k, opt) => ({ key: k, value: { choices: [opt] }, sig: `mc:${opt.toLowerCase()}` });
  const attFalse = [
    { id: 'f1', total: 3, correct: 1, items: [mk('qA', 'X'), mk('qB', 'X'), mk('qC', 'X')] },
    { id: 'f2', total: 3, correct: 1, items: [mk('qA', 'X'), mk('qD', 'X'), mk('qE', 'X')] },
    { id: 'f3', total: 4, correct: 2, items: [mk('qB', 'X'), mk('qC', 'X'), mk('qD', 'X'), mk('qE', 'X')] }
  ];
  const noSatF = QuizVerifier.solveAttempts(attFalse, { enableSat: false });
  assert.equal(noSatF.stats.provenFalseCount, 0);
  const satF = QuizVerifier.solveAttempts(attFalse);
  assert.equal(satF.provenFalse['qA']?.[0]?.sig, 'mc:x');

  // System 2 (AMO): (q1=A) + (q2=C) + (q3=E) = 2 AND (q1=B) + (q2=D) + (q3=E) = 2
  // Since x(q1,A)+x(q1,B) <= 1 and x(q2,C)+x(q2,D) <= 1 => 2*x(q3,E) >= 2 => q3=E is TRUE!
  const attAmo = [
    { id: 'm1', total: 3, correct: 2, items: [mk('q1', 'A'), mk('q2', 'C'), mk('q3', 'E')] },
    { id: 'm2', total: 3, correct: 2, items: [mk('q1', 'B'), mk('q2', 'D'), mk('q3', 'E')] }
  ];
  const noSatAmo = QuizVerifier.solveAttempts(attAmo, { enableSat: false });
  assert.equal(noSatAmo.stats.provenTrueCount, 0);
  const satAmo = QuizVerifier.solveAttempts(attAmo);
  assert.equal(satAmo.provenTrue['q3']?.sig, 'mc:e');
});

test('SAT/ILP solver enforces component cap, node budget, and flags UNSAT conflicts safely', () => {
  const mk = (k, opt = 'A') => ({ key: k, value: { choices: [opt] }, sig: `mc:${opt.toLowerCase()}` });
  // Oversized 24-variable connected component (> default cap 18): must skip safely without hanging
  const bigAttempts = [];
  for (let start = 1; start <= 15; start += 2) {
    const items = [];
    for (let i = start; i < start + 10; i++) items.push(mk(`big#q${i}`));
    bigAttempts.push({ id: `b${start}`, total: 10, correct: 5, items });
  }
  const t0 = Date.now();
  const bigRes = QuizVerifier.solveAttempts(bigAttempts);
  assert.ok(Date.now() - t0 < 500, 'Oversized component should complete rapidly');
  assert.ok(bigRes.stats.satSkippedLarge >= 1);

  // Tight node budget on a 15-var component must never hang or produce unsound proofs
  const s1 = [1, 2, 3, 4, 5].map(i => mk(`bud#q${i}`));
  const s2 = [6, 7, 8, 9, 10].map(i => mk(`bud#q${i}`));
  const s3 = [11, 12, 13, 14, 15].map(i => mk(`bud#q${i}`));
  const budRes = QuizVerifier.solveAttempts([
    { id: 'nb1', total: 10, scorePct: 80, items: [...s1, ...s2] },
    { id: 'nb2', total: 10, scorePct: 80, items: [...s2, ...s3] },
    { id: 'nb3', total: 10, scorePct: 60, items: [...s1, ...s3] }
  ], { maxNodes: 2 });
  assert.equal(budRes.provenTrue['bud#q1'], undefined);
  assert.equal(budRes.provenFalse['bud#q6'], undefined);

  // UNSAT conflicting system: a+b=1, b+c=1, a+c=1 (sum 2(a+b+c)=3 impossible!)
  const unsatAttempts = [
    { id: 'u1', total: 2, correct: 1, items: [mk('uA'), mk('uB')] },
    { id: 'u2', total: 2, correct: 1, items: [mk('uB'), mk('uC')] },
    { id: 'u3', total: 2, correct: 1, items: [mk('uA'), mk('uC')] }
  ];
  const unsatRes = QuizVerifier.solveAttempts(unsatAttempts);
  assert.equal(unsatRes.stats.provenTrueCount, 0);
  assert.equal(unsatRes.inconsistentAttempts.length, 3);
});

test('recommendProbe ranks high-information-gain questions and estimates >=80% safePassProb accurately', () => {
  const mkQ = (id, opts = ['A', 'B', 'C', 'D']) => ({
    questionId: id,
    type: 'multiplechoice',
    selectionMode: 'single',
    question: `Question ${id}`,
    options: opts
  });
  const questionsByKey = {};
  for (let i = 1; i <= 10; i++) questionsByKey[`id:q${i}`] = mkQ(`q${i}`);

  const mkItem = (i, opt = 'A') => ({ key: `id:q${i}`, value: { choices: [opt] }, sig: `mc:${opt.toLowerCase()}` });
  // q1..q8 are server-proven; q9 & q10 are uncertain.
  // q9 appears in 2 tight unresolved equations with q11/q12, while q10 has none.
  const serverProven = {};
  for (let i = 1; i <= 8; i++) serverProven[`id:q${i}`] = { sig: 'mc:a', value: { choices: ['A'] } };
  const attempts = [
    { id: 'r1', total: 2, correct: 1, items: [mkItem(9, 'A'), mkItem(11, 'A')] },
    { id: 'r2', total: 2, correct: 1, items: [mkItem(9, 'A'), mkItem(12, 'A')] }
  ];
  const ded = QuizVerifier.solveAttempts(attempts, { questionsByKey, serverProven });
  const drafts = {
    'id:q9': { value: { choices: ['A'] } },
    'id:q10': { value: { choices: ['A'] }, verify: { verdict: 'agree', confidence: 90 } }
  };

  // Evaluate pass prob specifically on the 10-question set q1..q10 where 8 are proven (100% safe!)
  const probeSafe = QuizVerifier.recommendProbe(attempts, questionsByKey, drafts, ded, {
    activeKeys: Array.from({ length: 10 }, (_, i) => `id:q${i + 1}`)
  });
  assert.equal(probeSafe.safePassProb, 1);
  assert.ok(probeSafe.uncertainCount >= 2);
  assert.equal(probeSafe.recommended[0].key, 'id:q9');
  assert.ok(probeSafe.recommended[0].score > probeSafe.recommended.find(r => r.key === 'id:q10').score);
  assert.ok(probeSafe.recommended[0].reason.length > 0);
  assert.ok(!/[\u2013\u2014]/.test(probeSafe.recommended[0].reason));

  // Low-confidence pool with no proven questions -> safePassProb must be very low
  const lowProbe = QuizVerifier.recommendProbe([], questionsByKey, {}, null);
  assert.equal(lowProbe.uncertainCount, 10);
  assert.ok(lowProbe.safePassProb < 0.05);
});

/* =========================================================================
   UPGRADE #13: Multimedia Formula Engine v2
   ========================================================================= */
test('computeCRC computes mod-2 division, polynomial generator parsing, and error detection', () => {
  const res = QuizVerifier.computeCRC('11010011101100', '1011');
  assert.equal(res.dataBits, '11010011101100');
  assert.equal(res.generatorBits, '1011');
  assert.equal(res.degree, 3);
  assert.equal(res.remainder, '100');
  assert.equal(res.transmitted, '11010011101100100');
  assert.equal(res.valid, false);
  assert.ok(res.steps.length > 0);

  // Polynomial generator syntax & Unicode superscripts
  const polyRes = QuizVerifier.computeCRC('11010011101100', 'x³ + x + 1');
  assert.equal(polyRes.generatorBits, '1011');
  assert.equal(polyRes.remainder, '100');

  // Transmitted codeword verifies cleanly with zero syndrome
  const verified = QuizVerifier.computeCRC(res.transmitted, '1011');
  assert.equal(verified.valid, true);
  assert.equal(verified.remainder, '000');

  // Single-bit flip breaks validity
  const corrupted = '0' + res.transmitted.slice(1);
  const bad = QuizVerifier.computeCRC(corrupted, '1011');
  assert.equal(bad.valid, false);
  assert.notEqual(bad.remainder, '000');
});

test('buildHuffman reproduces HNUE slide 53-55 example across Array, Map, and Object inputs', () => {
  const arrInput = [
    { symbol: 'A', freq: 17 },
    { symbol: 'B', freq: 12 },
    { symbol: 'C', freq: 12 },
    { symbol: 'D', freq: 27 },
    { symbol: 'E', freq: 32 }
  ];
  const h = QuizVerifier.buildHuffman(arrInput);
  assert.deepEqual(h.codes, { A: '00', B: '010', C: '011', D: '10', E: '11' });
  assert.ok(Math.abs(h.avgLength - 2.24) < 1e-6);
  assert.ok(Math.abs(h.entropy - 2.204777) < 0.001);
  assert.ok(Math.abs(h.efficiency - (h.entropy / h.avgLength)) < 1e-6);
  assert.equal(h.fixedBits, 3);
  assert.ok(Math.abs(h.compressionRatio - (3 / 2.24)) < 1e-6);
  assert.ok(h.tree && h.tree.left && h.tree.right);

  // Prefix-free invariant
  const codeVals = Object.values(h.codes);
  for (let i = 0; i < codeVals.length; i++) {
    for (let j = 0; j < codeVals.length; j++) {
      if (i !== j) assert.ok(!codeVals[i].startsWith(codeVals[j]), 'Codes must be prefix-free');
    }
  }

  // Map and Object inputs match
  const hMap = QuizVerifier.buildHuffman(new Map([['A', 17], ['B', 12], ['C', 12], ['D', 27], ['E', 32]]));
  const hObj = QuizVerifier.buildHuffman({ A: 17, B: 12, C: 12, D: 27, E: 32 });
  assert.deepEqual(hMap.codes, h.codes);
  assert.deepEqual(hObj.codes, h.codes);

  // Single-symbol edge case
  const hOne = QuizVerifier.buildHuffman([{ symbol: 'Z', freq: 5 }]);
  assert.deepEqual(hOne.codes, { Z: '0' });
  assert.equal(hOne.fixedBits, 1);
});

test('calcChannelCapacity computes Nyquist, Shannon-Hartley, dB/linear conversions, and effective limit', () => {
  const nyq = QuizVerifier.calcChannelCapacity({ bandwidthHz: 3000, levelsM: 4 });
  assert.equal(nyq.nyquistBps, 12000);
  assert.equal(nyq.shannonBps, null);
  assert.equal(nyq.effectiveBps, 12000);

  const shanDb = QuizVerifier.calcChannelCapacity({ bandwidthHz: 3000, snrDb: 30 });
  assert.equal(shanDb.snrLinear, 1000);
  assert.ok(Math.abs(shanDb.shannonBps - 29901.678) < 0.05);
  assert.equal(shanDb.effectiveBps, shanDb.shannonBps);

  const shanLin = QuizVerifier.calcChannelCapacity({ bandwidthHz: 4000, snrLinear: 15 });
  assert.equal(shanLin.shannonBps, 16000);
  assert.ok(Math.abs(shanLin.snrDb - 10 * Math.log10(15)) < 1e-6);

  const both = QuizVerifier.calcChannelCapacity({ bandwidthHz: 3000, levelsM: 4, snrDb: 30 });
  assert.equal(both.effectiveBps, 12000);

  const bothTightShannon = QuizVerifier.calcChannelCapacity({ bandwidthHz: 3000, levelsM: 64, snrDb: 30 });
  assert.ok(Math.abs(bothTightShannon.effectiveBps - 29901.678) < 0.05);
});

test('calcMediaSize computes uncompressed image, audio, and video bitrate and file size accurately', () => {
  const img = QuizVerifier.calcMediaSize({ kind: 'image', width: 1024, height: 768, bpp: 24 });
  assert.equal(img.totalBits, 1024 * 768 * 24);
  assert.equal(img.totalBytes, 2359296);
  assert.equal(img.totalKB, 2304);
  assert.equal(img.totalMB, 2.25);

  const aud = QuizVerifier.calcMediaSize({ kind: 'audio', sampleRate: 44100, bitDepth: 16, channels: 2, durationSec: 10 });
  assert.equal(aud.bitrateBps, 1411200);
  assert.equal(aud.totalBits, 14112000);
  assert.equal(aud.totalBytes, 1764000);

  const vid = QuizVerifier.calcMediaSize({ kind: 'video', width: 1920, height: 1080, bpp: 24, fps: 30, durationSec: 60 });
  assert.equal(vid.bitrateBps, 1920 * 1080 * 24 * 30);
  assert.equal(vid.totalBytes, (1920 * 1080 * 24 * 30 * 60) / 8);
});

test('decodeLineCode reverses all 8 line coding schemes cleanly (cells, flat half-bit, flat per-bit, strings, warnings)', () => {
  const testVectors = ['10110000101', '110000', '00000000', '100000000', '01001101'];
  for (const schemeMeta of QuizVerifier.LINE_SCHEMES) {
    const scheme = schemeMeta.id;
    for (const bits of testVectors) {
      const encoded = QuizVerifier.encodeLineCode(bits, scheme);
      const decoded = QuizVerifier.decodeLineCode(encoded, scheme);
      assert.equal(decoded.bits, bits, `Round-trip failed for ${scheme} on ${bits}`);
      assert.equal(decoded.warnings.length, 0, `Unexpected warning for ${scheme} on ${bits}: ${decoded.warnings.join(', ')}`);
      assert.equal(decoded.scheme, scheme);
    }
  }

  // Manchester HNUE Thomas (1 = +V->-V, 0 = -V->+V) vs IEEE 802.3 via flat half-bit array
  assert.equal(QuizVerifier.decodeLineCode([1, -1, -1, 1, 1, -1], 'manchester').bits, '101');
  assert.equal(QuizVerifier.decodeLineCode([1, -1, -1, 1, 1, -1], 'manchester', { manchesterMode: 'ieee' }).bits, '010');

  // HDB3 flat per-bit array (000V slide p45 and B00V)
  assert.equal(QuizVerifier.decodeLineCode([1, 0, -1, 1, 0, 0, 0, 1, -1, 0, 1], 'hdb3').bits, '10110000101');
  assert.equal(QuizVerifier.decodeLineCode([1, -1, 1, 0, 0, 1], 'hdb3').bits, '110000');

  // String token levels for Bipolar
  assert.equal(QuizVerifier.decodeLineCode('+V 0 -V +V', 'bipolar').bits, '1011');

  // Invalid waveform triggers warnings
  const badAmi = QuizVerifier.decodeLineCode([1, 1], 'bipolar');
  assert.ok(badAmi.warnings.length > 0);
  const badMan = QuizVerifier.decodeLineCode([1, 1, -1, -1], 'manchester');
  assert.ok(badMan.warnings.length >= 2);
  const badRz = QuizVerifier.decodeLineCode([1, 1], 'rz');
  assert.ok(badRz.warnings.length > 0);
});

test('verifyMath v2 auto-detects CRC, binary-to-poly, Nyquist/Shannon capacity, video/audio bitrate, image size, Hamming, and async', () => {
  // CRC remainder with polynomial generator
  const qCrcRem = {
    type: 'multiplechoice',
    question: 'Cho chuỗi bit dữ liệu 11010011101100 và đa thức sinh G(x) = x^3 + x + 1. Phần dư CRC là bao nhiêu?',
    options: ['100', '101', '011', '001']
  };
  const mCrcRem = QuizVerifier.verifyMath(qCrcRem, { choices: ['100'] });
  assert.equal(mCrcRem?.computed, '100');
  assert.equal(mCrcRem?.suggestedChoice, '100');
  assert.equal(mCrcRem?.matchesDraft, true);

  // CRC transmitted codeword
  const qCrcTx = {
    type: 'multiplechoice',
    question: 'Dữ liệu 11010011101100, đa thức sinh G = 1011. Khung truyền CRC sau khi thêm phần dư là?',
    options: ['11010011101100100', '11010011101100101', '11010011101100010']
  };
  const mCrcTx = QuizVerifier.verifyMath(qCrcTx, { choices: ['11010011101100101'] });
  assert.equal(mCrcTx?.suggestedChoice, '11010011101100100');
  assert.equal(mCrcTx?.matchesDraft, false);

  // Binary to polynomial (slide p25)
  const qPoly = {
    type: 'multiplechoice',
    question: 'Từ mã nhị phân 1101001 có thể biểu diễn bằng đa thức nào?',
    options: ['x⁶ + x⁵ + x³ + 1', 'x^6 + x^4 + x^3 + 1', 'x^5 + x^3 + 1']
  };
  const mPoly = QuizVerifier.verifyMath(qPoly, { choices: ['x⁶ + x⁵ + x³ + 1'] });
  assert.equal(mPoly?.suggestedChoice, 'x⁶ + x⁵ + x³ + 1');
  assert.equal(mPoly?.matchesDraft, true);

  // Nyquist noiseless channel capacity C = 2*B*log2(M)
  const qNyqCap = {
    type: 'multiplechoice',
    question: 'Một kênh không nhiễu có băng thông 3 kHz sử dụng 4 mức tín hiệu. Theo Nyquist, tốc độ truyền tối đa là bao nhiêu?',
    options: ['6 kbps', '12 kbps', '24 kbps']
  };
  const mNyqCap = QuizVerifier.verifyMath(qNyqCap, { choices: ['12 kbps'] });
  assert.equal(mNyqCap?.computed, 12000);
  assert.equal(mNyqCap?.suggestedChoice, '12 kbps');
  assert.equal(mNyqCap?.matchesDraft, true);

  // Shannon-Hartley channel capacity
  const qShan = {
    type: 'multiplechoice',
    question: 'Kênh truyền có băng thông 4 kHz và SNR = 30 dB. Theo định lý Shannon, dung lượng kênh tối đa là?',
    options: ['19.93 kbps', '39.87 kbps', '79.74 kbps']
  };
  const mShan = QuizVerifier.verifyMath(qShan, { choices: ['39.87 kbps'] });
  assert.equal(mShan?.suggestedChoice, '39.87 kbps');
  assert.equal(mShan?.matchesDraft, true);

  // Uncompressed audio bitrate
  const qAudBr = {
    type: 'multiplechoice',
    question: 'Tính tốc độ bit (bitrate) của âm thanh stereo chuẩn CD 44.1 kHz, 16 bit?',
    options: ['705.6 kbps', '1411.2 kbps', '2822.4 kbps']
  };
  const mAudBr = QuizVerifier.verifyMath(qAudBr, { choices: ['1411.2 kbps'] });
  assert.equal(mAudBr?.suggestedChoice, '1411.2 kbps');
  assert.equal(mAudBr?.matchesDraft, true);

  // Uncompressed video bitrate and size
  const qVidBr = {
    type: 'multiplechoice',
    question: 'Tính tốc độ bit của video không nén độ phân giải 1920x1080, 24 bit màu, 30 fps?',
    options: ['746.5 Mbps', '1.49 Gbps', '2.98 Gbps']
  };
  const mVidBr = QuizVerifier.verifyMath(qVidBr, { choices: ['1.49 Gbps'] });
  assert.equal(mVidBr?.suggestedChoice, '1.49 Gbps');
  assert.equal(mVidBr?.matchesDraft, true);

  const qVidSz = {
    type: 'multiplechoice',
    question: 'Tính dung lượng video không nén độ phân giải 640x480, 24 bit màu, 25 khung hình/giây trong 10 giây?',
    options: ['115.2 MB', '230.4 MB', '460.8 MB']
  };
  const mVidSz = QuizVerifier.verifyMath(qVidSz, { choices: ['230.4 MB'] });
  assert.equal(mVidSz?.suggestedChoice, '230.4 MB');
  assert.equal(mVidSz?.matchesDraft, true);

  // Uncompressed grayscale image
  const qImgGray = {
    type: 'multiplechoice',
    question: 'Tính dung lượng ảnh tĩnh đa mức xám không nén độ phân giải 1024x768?',
    options: ['768 KB', '2.25 MB', '384 KB']
  };
  const mImgGray = QuizVerifier.verifyMath(qImgGray, { choices: ['768 KB'] });
  assert.equal(mImgGray?.suggestedChoice, '768 KB');
  assert.equal(mImgGray?.matchesDraft, true);

  // Hamming parity bits
  const qHam = {
    type: 'multiplechoice',
    question: 'Với mã Hamming cho 8 bit dữ liệu, cần tối thiểu bao nhiêu bit kiểm tra?',
    options: ['3', '4', '5']
  };
  const mHam = QuizVerifier.verifyMath(qHam, { choices: ['4'] });
  assert.equal(mHam?.computed, 4);
  assert.equal(mHam?.suggestedChoice, '4');

  // Async framing efficiency
  const qAsync = {
    type: 'multiplechoice',
    question: 'Truyền không đồng bộ gồm 1 bit start, 8 bit dữ liệu, 1 bit stop. Hiệu suất truyền là bao nhiêu?',
    options: ['70%', '80%', '90%']
  };
  const mAsync = QuizVerifier.verifyMath(qAsync, { choices: ['80%'] });
  assert.equal(mAsync?.computed, 80);
  assert.equal(mAsync?.suggestedChoice, '80%');
});

/* =========================================================================
   UPGRADE #14: Question Family Clustering
   ========================================================================= */
test('clusterQuestionFamilies groups parameterized stem variants, preserves tech tokens, and flags anomalies', () => {
  const questions = [
    // Family 1: PCM sample count variants (1 variant has WRONG draft -> math anomaly!)
    {
      questionId: 'pcm1',
      type: 'multiplechoice',
      learningBit: '03. Tín hiệu',
      question: 'Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [1,3] với giá trị lấy mẫu là 0.5 thì có bao nhiêu giá trị mẫu?',
      options: ['4', '5', '6']
    },
    {
      questionId: 'pcm2',
      type: 'multiplechoice',
      learningBit: '03. Tín hiệu',
      question: 'Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [-3,3] với giá trị lấy mẫu là 0.5 thì có bao nhiêu giá trị mẫu?',
      options: ['12', '13', '14']
    },
    // Family 2: Nyquist sampling variants (3 variants: 2 answer kHz, 1 answers wrong text -> format & math anomaly!)
    {
      questionId: 'nyq1',
      type: 'multiplechoice',
      learningBit: '03. Tín hiệu',
      question: 'Tần số tín hiệu cao nhất là 20 kHz. Theo định lý Nyquist, tần số lấy mẫu tối thiểu là bao nhiêu?',
      options: ['20 kHz', '40 kHz', '80 kHz']
    },
    {
      questionId: 'nyq2',
      type: 'multiplechoice',
      learningBit: '03. Tín hiệu',
      question: 'Tần số tín hiệu cao nhất là 10 kHz. Theo định lý Nyquist, tần số lấy mẫu tối thiểu là bao nhiêu?',
      options: ['10 kHz', '20 kHz', '40 kHz']
    },
    {
      questionId: 'nyq3',
      type: 'multiplechoice',
      learningBit: '03. Tín hiệu',
      question: 'Tần số tín hiệu cao nhất là 4 kHz. Theo định lý Nyquist, tần số lấy mẫu tối thiểu là bao nhiêu?',
      options: ['8 kHz', 'Không xác định được', '4 kHz']
    },
    // Family 3: Exact duplicate stem with conflicting answers
    {
      questionId: 'dup1',
      type: 'multiplechoice',
      learningBit: '02. Dữ liệu',
      question: 'Chuẩn nén âm thanh MP3 thuộc loại nén nào?',
      options: ['Có mất mát', 'Không mất mát']
    },
    {
      questionId: 'dup2',
      type: 'multiplechoice',
      learningBit: '02. Dữ liệu',
      question: 'Chuẩn nén âm thanh MP3 thuộc loại nén nào?',
      options: ['Có mất mát', 'Không mất mát']
    },
    // Distinct tech token MP4 must NOT merge with MP3!
    {
      questionId: 'mp4_1',
      type: 'multiplechoice',
      learningBit: '02. Dữ liệu',
      question: 'Chuẩn nén âm thanh MP4 thuộc loại nén nào?',
      options: ['Có mất mát', 'Không mất mát']
    },
    // Family 4: Bitstring line-code variants
    {
      questionId: 'lc1',
      type: 'multiplechoice',
      learningBit: '05. Mã đường',
      question: 'Biểu diễn dòng bit PCM 10110000101 theo mã HDB3?',
      options: ['A', 'B']
    },
    {
      questionId: 'lc2',
      type: 'multiplechoice',
      learningBit: '05. Mã đường',
      question: 'Biểu diễn dòng bit PCM 00111010010111 theo mã HDB3?',
      options: ['C', 'D']
    }
  ];

  const drafts = {
    'id:pcm1': { value: { choices: ['5'] } },
    'id:pcm2': { value: { choices: ['12'] } }, // Wrong! Should be 13
    'id:nyq1': { value: { choices: ['40 kHz'] } },
    'id:nyq2': { value: { choices: ['20 kHz'] } },
    'id:nyq3': { value: { choices: ['Không xác định được'] } }, // Both format outlier and math mismatch!
    'id:dup1': { value: { choices: ['Có mất mát'] } },
    'id:dup2': { value: { choices: ['Không mất mát'] } }, // Conflicting duplicate!
    'id:mp4_1': { value: { choices: ['Có mất mát'] } }
  };

  const res = QuizVerifier.clusterQuestionFamilies(questions, drafts);
  assert.equal(res.families.length, 4, 'Only multi-variant families (count >= 2) are returned by default');
  assert.equal(res.keyToFamily['id:pcm1'], res.keyToFamily['id:pcm2']);
  assert.equal(res.keyToFamily['id:nyq1'], res.keyToFamily['id:nyq2']);
  assert.equal(res.keyToFamily['id:nyq1'], res.keyToFamily['id:nyq3']);
  assert.equal(res.keyToFamily['id:dup1'], res.keyToFamily['id:dup2']);
  assert.equal(res.keyToFamily['id:mp4_1'], undefined, 'Standalone MP4 question must not merge with MP3');
  const withSingletons = QuizVerifier.clusterQuestionFamilies(questions, drafts, { minSize: 1 });
  assert.equal(withSingletons.families.length, 5);
  assert.notEqual(withSingletons.keyToFamily['id:dup1'], withSingletons.keyToFamily['id:mp4_1'], 'MP3 and MP4 must stay in separate families');

  const pcmFam = res.families.find(f => f.id === res.keyToFamily['id:pcm1']);
  assert.equal(pcmFam.count, 2);
  assert.equal(pcmFam.topic, '03. Tín hiệu');
  assert.ok(pcmFam.template.includes('{INTERVAL}') && pcmFam.template.includes('{NUM}'));
  assert.equal(pcmFam.anomalies.length, 1);
  assert.equal(pcmFam.anomalies[0].key, 'id:pcm2');

  const nyqFam = res.families.find(f => f.id === res.keyToFamily['id:nyq1']);
  assert.equal(nyqFam.count, 3);
  assert.equal(nyqFam.anomalies.length, 1);
  assert.equal(nyqFam.anomalies[0].key, 'id:nyq3');

  const dupFam = res.families.find(f => f.id === res.keyToFamily['id:dup1']);
  assert.equal(dupFam.count, 2);
  assert.equal(dupFam.anomalies.length, 2);

  assert.equal(res.keyToFamily['id:lc1'], res.keyToFamily['id:lc2']);
  const lcFam = res.families.find(f => f.id === res.keyToFamily['id:lc1']);
  assert.ok(lcFam.template.includes('{BITS}') && lcFam.template.includes('HDB3'));
});

/* =========================================================================
   V3.0.0 DOMAIN GUARDS: Traps, Unit Magnitude, Fill Risk, Integrity, Near-Dups
   ========================================================================= */
test('detectTrapPhrases finds negation, extremum, and duplex traps with exact source offsets and avoids "vi sai"', () => {
  const s1 = 'Phát biểu nào sau đây KHÔNG phải là ưu điểm của truyền bán song công, NGOẠI TRỪ trường hợp tần số thấp nhất?';
  const r1 = QuizVerifier.detectTrapPhrases(s1);
  assert.equal(r1.hasTrap, true);
  assert.equal(r1.matches.length, 4);
  for (const m of r1.matches) {
    assert.equal(s1.slice(m.index, m.index + m.length), m.phrase);
  }
  assert.deepEqual(r1.matches.map(m => m.phrase), ['KHÔNG phải', 'bán song công', 'NGOẠI TRỪ', 'thấp nhất']);
  assert.deepEqual(r1.matches.map(m => m.kind), ['negation', 'duplex', 'negation', 'extremum']);

  // Must NOT false-trigger "sai" on "Manchester vi sai"
  const sSafe = 'Biểu diễn chuỗi bit theo mã Manchester vi sai chuẩn.';
  assert.equal(QuizVerifier.detectTrapPhrases(sSafe).hasTrap, false);

  // Must detect standalone "sai", "không đúng", "bé nhất", "lớn nhất", "cao nhất", "đơn công", "song công"
  const s2 = 'Nhận định nào là sai hoặc không đúng về liên lạc đơn công, song công và giá trị bé nhất, lớn nhất, cao nhất?';
  const r2 = QuizVerifier.detectTrapPhrases(s2);
  assert.equal(r2.hasTrap, true);
  const phrases = r2.matches.map(m => m.phrase.toLowerCase());
  for (const expected of ['sai', 'không đúng', 'đơn công', 'song công', 'bé nhất', 'lớn nhất', 'cao nhất']) {
    assert.ok(phrases.includes(expected), `Expected trap phrase "${expected}" to be detected`);
  }
});

test('checkUnitMagnitude catches bit vs Byte (x8), ms vs s (x1000), KB vs kB (1024/1000), and bps vs kbps', () => {
  // bit vs Byte (x8): 1024x768 24-bit RGB = 2.25 MB; choosing 18 MB is 8x off!
  const qImg = {
    type: 'multiplechoice',
    question: 'Tính dung lượng ảnh tĩnh không nén có độ phân giải 1024x768, 24 bit màu?',
    options: ['2.25 MB', '18 MB', '1.125 MB']
  };
  const uImgBad = QuizVerifier.checkUnitMagnitude(qImg, { choices: ['18 MB'] });
  assert.equal(uImgBad.ok, false);
  assert.ok(uImgBad.warnings.some(w => w.kind === 'bit_vs_byte' && Math.abs(w.ratio - 8) < 0.2));
  assert.equal(QuizVerifier.checkUnitMagnitude(qImg, { choices: ['2.25 MB'] }).ok, true);

  // ms vs s (x1000): prompt asks ms, draft answers in seconds or 1000x off
  const qDelay = {
    type: 'multiplechoice',
    question: 'Trạm A có 11 gói tin truyền cho B, Trạm B có 8 gói tin truyền cho A. Mỗi gói 300 Byte, v_phát = 33600 b/s, T_xl = 2 ms, S_AB = 1000 m, trao đổi theo phương thức Song công toàn phần. Tổng thời gian truyền (ms)?',
    options: ['807.7 ms', '0.808 ms', '807719 ms']
  };
  const uDelayBad = QuizVerifier.checkUnitMagnitude(qDelay, { choices: ['0.808 ms'] });
  assert.equal(uDelayBad.ok, false);
  assert.ok(uDelayBad.warnings.some(w => w.kind === 'ms_vs_s'));

  // bps vs kbps (x1000)
  const qCap = {
    type: 'multiplechoice',
    question: 'Một kênh không nhiễu có băng thông 3 kHz sử dụng 4 mức tín hiệu. Theo Nyquist, tốc độ truyền tối đa là bao nhiêu?',
    options: ['12 kbps', '12 bps', '12 Mbps']
  };
  const uCapBad = QuizVerifier.checkUnitMagnitude(qCap, { choices: ['12 bps'] });
  assert.equal(uCapBad.ok, false);
  assert.ok(uCapBad.warnings.some(w => w.kind === 'bps_vs_kbps'));

  // KB vs kB (1024 vs 1000) prompt/unit mismatch
  const qKb = {
    type: 'fill',
    question: 'Đổi 2048 Byte sang đơn vị KiB (1024 Byte)?'
  };
  const uKbBad = QuizVerifier.checkUnitMagnitude(qKb, { blanks: ['2 kB'] });
  assert.equal(uKbBad.ok, false);
  assert.ok(uKbBad.warnings.some(w => w.kind === 'kb_vs_kb_decimal'));
});

test('checkFillFormattingRisk flags comma decimals, trailing units, stray spaces, and multi-word fills', () => {
  const qNum = { type: 'fill', question: 'Tính tần số lấy mẫu Nyquist tối thiểu cho tín hiệu 0,5 kHz?' };
  const rComma = QuizVerifier.checkFillFormattingRisk(qNum, { blanks: [' 1,0 kHz '] });
  assert.equal(rComma.risky, true);
  assert.ok(rComma.hints.length >= 3, 'Should warn on spaces, decimal comma, and trailing unit');

  const rDotMismatch = QuizVerifier.checkFillFormattingRisk(qNum, { blanks: ['1.0'] });
  assert.equal(rDotMismatch.risky, true);

  const qText = { type: 'fill', question: 'Nêu tên phương thức truyền dữ liệu hai chiều đồng thời?' };
  const rMulti = QuizVerifier.checkFillFormattingRisk(qText, { blanks: ['truyền song công toàn phần'] });
  assert.equal(rMulti.risky, true);

  const rClean = QuizVerifier.checkFillFormattingRisk({ type: 'fill', question: 'Có bao nhiêu mẫu?' }, { blanks: ['5'] });
  assert.equal(rClean.risky, false);
  assert.equal(rClean.hints.length, 0);
});

test('checkStructuralIntegrity validates match, sequences, fill, and multiplechoice drafts', () => {
  // Match: duplicate Col B target
  const qMatch = {
    type: 'match',
    matchData: {
      colA: [{ key: 'a', text: 'Audio' }, { key: 'b', text: 'Image' }],
      colB: [{ key: '1', text: '.wav' }, { key: '2', text: '.png' }]
    }
  };
  const mDup = QuizVerifier.checkStructuralIntegrity(qMatch, { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '1' }] });
  assert.equal(mDup.ok, false);
  assert.ok(mDup.issues.some(s => s.includes('cột B')));
  assert.equal(QuizVerifier.checkStructuralIntegrity(qMatch, { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] }).ok, true);

  // Sequences: missing & duplicate steps
  const qSeq = { type: 'sequences', sequenceItems: ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa'] };
  const sBad = QuizVerifier.checkStructuralIntegrity(qSeq, { order: ['Lấy mẫu', 'Lấy mẫu'] });
  assert.equal(sBad.ok, false);
  assert.ok(sBad.issues.some(s => s.includes('lặp')));
  assert.ok(sBad.issues.some(s => s.includes('Thiếu')));
  assert.equal(QuizVerifier.checkStructuralIntegrity(qSeq, { order: ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa'] }).ok, true);

  // Fill: empty blank
  const qFill = { type: 'fill', blankCount: 2 };
  const fBad = QuizVerifier.checkStructuralIntegrity(qFill, { blanks: ['100', '   '] });
  assert.equal(fBad.ok, false);
  assert.equal(QuizVerifier.checkStructuralIntegrity(qFill, { blanks: ['100', '101'] }).ok, true);

  // Multiple choice: invalid option membership & single-choice multi-select
  const qMc = { type: 'multiplechoice', selectionMode: 'single', options: ['WAV', 'MP3', 'AAC'] };
  const mcBad = QuizVerifier.checkStructuralIntegrity(qMc, { choices: ['FLAC'] });
  assert.equal(mcBad.ok, false);
  assert.equal(QuizVerifier.checkStructuralIntegrity(qMc, { choices: ['WAV', 'MP3'] }).ok, false);
  assert.equal(QuizVerifier.checkStructuralIntegrity(qMc, { choices: ['WAV'] }).ok, true);
});

test('findNearDuplicates catches near-identical stems while excluding identical keys and parameterized numeric siblings', () => {
  const qs = [
    // Near-duplicate pair (slight wording difference, similarity >= 0.85)
    { questionId: 'nd1', type: 'multiplechoice', question: 'Phát biểu nào sau đây là đúng nhất về đặc điểm của mã đường Manchester?' },
    { questionId: 'nd2', type: 'multiplechoice', question: 'Phát biểu nào sau đây đúng nhất về đặc điểm của mã đường Manchester?' },
    // Duplicate identical key should be skipped cleanly
    { questionId: 'nd1', type: 'multiplechoice', question: 'Phát biểu nào sau đây là đúng nhất về đặc điểm của mã đường Manchester?' },
    // Parameterized numeric family siblings (MUST BE EXCLUDED!)
    { questionId: 'fam1', type: 'multiplechoice', question: 'Tính dung lượng ảnh tĩnh không nén có độ phân giải 1024x768, 24 bit màu?' },
    { questionId: 'fam2', type: 'multiplechoice', question: 'Tính dung lượng ảnh tĩnh không nén có độ phân giải 1920x1080, 16 bit màu?' },
    // Unrelated question
    { questionId: 'un1', type: 'multiplechoice', question: 'Thuật toán nén Huffman sử dụng cấu trúc dữ liệu nào?' }
  ];

  const res = QuizVerifier.findNearDuplicates(qs, { threshold: 0.85 });
  assert.equal(res.pairs.length, 1);
  assert.equal(res.pairs[0].keyA, 'id:nd1');
  assert.equal(res.pairs[0].keyB, 'id:nd2');
  assert.ok(res.pairs[0].similarity >= 0.85);
  assert.deepEqual(res.duplicateKeys.sort(), ['id:nd1', 'id:nd2']);
});

test('solveAttempts flags same-wave and cross-wave contradictions instead of falsely proving true', () => {
  const mkFill = (k, val) => ({ key: k, value: { blanks: [val] }, sig: `fill:${val}` });
  // Base 8 questions proven true by 100% attempt (q1..q8) + 2 wrong answers proven false by 0% attempt (w1, w2)
  const baseTrue = Array.from({ length: 8 }, (_, i) => mkFill(`id:t${i + 1}`, 'ok'));
  const baseFalse = [mkFill('id:f1', 'bad'), mkFill('id:f2', 'bad')];
  const target = mkFill('id:1680', '130');

  // Attempt A (80%): 7 known true + 2 known false + target(#1680=130) => implies target = TRUE
  // Attempt B (80%): 8 known true + 1 known false + target(#1680=130) => implies target = FALSE
  const attempts = [
    { id: 'base100', total: 8, correct: 8, scorePct: 100, items: baseTrue },
    { id: 'base0', total: 2, correct: 0, scorePct: 0, items: baseFalse },
    { id: 'attA', total: 10, correct: 8, scorePct: 80, items: [...baseTrue.slice(0, 7), ...baseFalse, target] },
    { id: 'attB', total: 10, correct: 8, scorePct: 80, items: [...baseTrue, baseFalse[0], target] }
  ];

  // Must produce the exact same conflict regardless of attempt ordering
  for (const list of [attempts, [...attempts].reverse()]) {
    const res = QuizVerifier.solveAttempts(list);
    assert.equal(res.provenTrue['id:1680'], undefined, 'Contradicted #1680 must NEVER be in provenTrue');
    assert.ok(res.conflicted['id:1680']?.length >= 1, 'Contradicted #1680 must be recorded in conflicted');
    assert.equal(res.conflicted['id:1680'][0].sig, 'fill:130');
  }
});

test('reconcileDraftsWithDeduction immediately unlocks proven_wrong, conflicted, and stale math-locked drafts', () => {
  const q1680 = { questionId: '1680', type: 'fill', blankCount: 1, question: 'So bit toi da di bo?' };
  const qUser = { questionId: '2001', type: 'multiplechoice', selectionMode: 'single', options: ['A', 'B'] };
  const qUpgrade = { questionId: '2002', type: 'multiplechoice', selectionMode: 'single', options: ['X', 'Y'] };
  const qByKey = { 'id:1680': q1680, 'id:2001': qUser, 'id:2002': qUpgrade };

  // 1) Self-heal exact broken screenshot state: locked=true + provenBy='math' + verify.verdict='proven_wrong'
  const brokenAnswers = {
    'id:1680': {
      value: { blanks: ['130'] },
      by: 'user',
      locked: true,
      provenBy: 'math',
      proofReason: 'Chứng minh từ lượt 80% (8/10, còn đúng 1 câu chưa biết)',
      lockedAt: '2026-12-08T12:20:00Z',
      rev: 4,
      verify: {
        verdict: 'proven_wrong',
        confidence: 100,
        citation: 'Suy luận điểm %',
        reason: 'Loại trừ chính xác từ lượt 80% (8/10, đã đủ số câu đúng từ các câu khác)',
        at: '2026-12-08T12:18:00Z'
      }
    },
    // 2) Math-locked draft now provenFalse by deduction (previously skipped due to provenBy === 'math')
    'id:2001': {
      value: { choices: ['A'] },
      by: 'user',
      locked: true,
      provenBy: 'math',
      proofReason: 'Old proof',
      rev: 2
    },
    // 3) Old wrong draft 'X' gets upgraded cleanly when 'Y' is provenTrue
    'id:2002': {
      value: { choices: ['X'] },
      by: 'gemini',
      locked: false,
      rev: 3,
      verify: { verdict: 'proven_wrong', confidence: 100, citation: 'Suy luận điểm %', reason: 'X sai' }
    }
  };

  const deduction = {
    provenTrue: {
      // Even if a stale provenTrue tries to re-lock 130, anti-relock guard must keep it unlocked!
      'id:1680': { sig: 'fill:130', value: { blanks: ['130'] }, reason: 'Stale 80%' },
      'id:2002': { sig: 'mc:y', value: { choices: ['Y'] }, reason: 'Chứng minh từ lượt đạt 100% (10/10)', direct: true }
    },
    provenFalse: {
      'id:2001': [{ sig: 'mc:a', value: { choices: ['A'] }, reason: 'Loại trừ chính xác từ lượt 80%' }],
      'id:2002': [{ sig: 'mc:x', value: { choices: ['X'] }, reason: 'X sai' }]
    },
    conflicted: {}
  };

  const rec = QuizVerifier.reconcileDraftsWithDeduction(brokenAnswers, deduction, { questionsByKey: qByKey });
  assert.equal(rec.newlyUnlocked, 2, 'Both #1680 and #2001 must be unlocked immediately');
  assert.equal(rec.newlyLocked, 1, '#2002 upgraded to clean proven Y');

  const d1680 = rec.answers['id:1680'];
  assert.equal(d1680.locked, false, '#1680 must be unlocked immediately');
  assert.equal(d1680.provenBy, undefined, '#1680 must clear provenBy=math');
  assert.equal(d1680.proofReason, undefined, '#1680 must clear proofReason');
  assert.equal(d1680.lockedAt, undefined, '#1680 must clear lockedAt');
  assert.equal(d1680.verify?.verdict, 'proven_wrong');
  assert.equal(d1680.rev, 5);

  const d2001 = rec.answers['id:2001'];
  assert.equal(d2001.locked, false, '#2001 previously math-locked must be unlocked immediately when provenFalse');
  assert.equal(d2001.provenBy, undefined);
  assert.equal(d2001.verify?.verdict, 'proven_wrong');
  assert.equal(d2001.rev, 3);

  const d2002 = rec.answers['id:2002'];
  assert.equal(d2002.locked, true);
  assert.deepEqual(d2002.value, { choices: ['Y'] });
  assert.equal(d2002.provenBy, 'math');
  assert.equal(d2002.verify, undefined, 'Old proven_wrong verify for X must be stripped when locking Y');
});

test('extractScoreFromDocument reads "Điểm của bạn: 100%" and ignores threshold text like ">=80%"', () => {
  const doc = t => ({ body: { textContent: t } });
  assert.equal(QuizVerifier.extractScoreFromDocument(doc('Hoàn thành các chủ đề >=80% mới được mở khóa. Điểm của bạn: 100% Phản hồi lỗi câu hỏi'), 10).scorePct, 100);
  assert.equal(QuizVerifier.extractScoreFromDocument(doc('Điều kiện đạt từ 80%. Điểm đạt 80%. Điểm của bạn: 70%'), 10).scorePct, 70);
  assert.equal(QuizVerifier.extractScoreFromDocument(doc('Cần đạt tối thiểu 80% . Kết quả: 90%'), 10).scorePct, 90);
  assert.equal(QuizVerifier.extractScoreFromDocument(doc('Yêu cầu 80%'), 10), null);   // chỉ có ngưỡng, không có điểm thật
});

test('extractScoreFromDocument parses Unicode NFD "Điểm của bạn: 100%" and ignores injected #qm-collector-banner "(An toàn 80%)"', () => {
  const nfdPrefix = 'Đi\u0065\u0302\u0309m cu\u0309a ba\u0323n';
  assert.notEqual(nfdPrefix, 'Điểm của bạn', 'Test string must be genuine Unicode NFD');

  // Case 1: Plain-text doc where #qm-collector-banner text "(An toàn 80%)" appears BEFORE NFD LMS score
  const plainWithBanner = {
    body: {
      textContent: `QuizMaster Tự căn theo giờ đề mới (An toàn 80%) Nghỉ dự phòng 1 phút ... Hoàn thành các chủ đề >=80% mới được mở khóa. ${nfdPrefix}: 100%`
    }
  };
  assert.deepEqual(QuizVerifier.extractScoreFromDocument(plainWithBanner, 10), {
    correct: 10,
    total: 10,
    scorePct: 100,
    source: 'percent'
  });

  // Case 2: NFD 0% with banner (An toàn 80%) must still return 0%, never 80%
  const plainZeroNfd = {
    body: {
      textContent: `QuizMaster Tự căn theo giờ đề mới (An toàn 80%) ... ${nfdPrefix}: 0%`
    }
  };
  assert.deepEqual(QuizVerifier.extractScoreFromDocument(plainZeroNfd, 10), {
    correct: 0,
    total: 10,
    scorePct: 0,
    source: 'percent'
  });

  // Case 3: DOM-like doc where #qm-collector-banner is excluded by closest()/cloneNode() and .notice has NFD 100%
  const bannerNotice = {
    textContent: 'Tự căn theo giờ đề mới (An toàn 80%)',
    closest: sel => (sel.includes('#qm-collector-banner') ? bannerNotice : null)
  };
  const lmsNotice = {
    textContent: `${nfdPrefix}: 100%`,
    closest: () => null
  };
  const domDoc = {
    querySelectorAll: sel => (sel.includes('.notice') ? [bannerNotice, lmsNotice] : []),
    body: {
      textContent: `${bannerNotice.textContent} ${lmsNotice.textContent}`
    }
  };
  assert.deepEqual(QuizVerifier.extractScoreFromDocument(domDoc, 10), {
    correct: 10,
    total: 10,
    scorePct: 100,
    source: 'percent'
  });
});

test('isLegacyPoisonedBanner80Attempt quarantines only pre-v3.4.11 learning2ne1.com percent 80% attempts', () => {
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-old-80',
    topicKey: 'learning2ne1.com:31',
    scorePct: 80,
    source: 'percent'
  }), true);
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-new-80',
    topicKey: 'learning2ne1.com:31',
    scorePct: 80,
    source: 'percent',
    scoreParserVersion: 2
  }), false);
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-old-100',
    topicKey: 'learning2ne1.com:31',
    scorePct: 100,
    source: 'percent'
  }), false);
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-old-90',
    topicKey: 'learning2ne1.com:34',
    scorePct: 90,
    source: 'percent'
  }), false);
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-old-frac-80',
    topicKey: 'learning2ne1.com:31',
    scorePct: 80,
    source: 'fraction'
  }), false);
  assert.equal(QuizVerifier.isLegacyPoisonedBanner80Attempt({
    id: 'att-test-site',
    topicKey: 'test.learning2ne1.com:31',
    scorePct: 80,
    source: 'percent'
  }), false);
});

test('clearing 8 locked questions and leaving 2 draft answers in a 10-question attempt proves drafts true on 20% or false on 0% without disturbing locked answers', () => {
  const lockedQs = Array.from({ length: 8 }, (_, i) => ({
    questionId: String(3001 + i),
    type: 'multiplechoice',
    question: `Locked Q${i + 1}`,
    options: ['A', 'B']
  }));
  const draftQs = [
    { questionId: '3009', type: 'multiplechoice', question: 'Draft Q9', options: ['X', 'Y'] },
    { questionId: '3010', type: 'multiplechoice', question: 'Draft Q10', options: ['M', 'N'] }
  ];
  const all = [...lockedQs, ...draftQs];
  const qByKey = Object.fromEntries(all.map(q => [`site:learning2ne1.com:id:${q.questionId}`, q]));
  const clearedLockedItems = lockedQs.map(q => ({
    key: `site:learning2ne1.com:id:${q.questionId}`,
    questionId: q.questionId,
    type: 'multiplechoice',
    value: null,
    sig: null
  }));

  // Case A: 2 draft answers submitted alone -> 0% proves BOTH draft answers FALSE
  const dedFail = QuizVerifier.solveAttempts([{
    id: 'att-probe-0',
    total: 10,
    correct: 0,
    scorePct: 0,
    source: 'percent',
    scoreParserVersion: 2,
    items: [
      ...clearedLockedItems,
      { key: 'site:learning2ne1.com:id:3009', value: { choices: ['X'] }, sig: 'mc:x' },
      { key: 'site:learning2ne1.com:id:3010', value: { choices: ['M'] }, sig: 'mc:m' }
    ]
  }], { questionsByKey: qByKey });
  assert.equal(dedFail.provenFalse['site:learning2ne1.com:id:3009']?.[0]?.sig, 'mc:x');
  assert.equal(dedFail.provenFalse['site:learning2ne1.com:id:3010']?.[0]?.sig, 'mc:m');
  assert.equal(dedFail.provenFalse['site:learning2ne1.com:id:3001'], undefined);

  // Case B: 2 draft answers submitted alone -> 20% (2/10) proves BOTH draft answers TRUE
  const dedPass = QuizVerifier.solveAttempts([{
    id: 'att-probe-20',
    total: 10,
    correct: 2,
    scorePct: 20,
    source: 'percent',
    scoreParserVersion: 2,
    items: [
      ...clearedLockedItems,
      { key: 'site:learning2ne1.com:id:3009', value: { choices: ['X'] }, sig: 'mc:x' },
      { key: 'site:learning2ne1.com:id:3010', value: { choices: ['M'] }, sig: 'mc:m' }
    ]
  }], { questionsByKey: qByKey });
  assert.equal(dedPass.provenTrue['site:learning2ne1.com:id:3009']?.sig, 'mc:x');
  assert.equal(dedPass.provenTrue['site:learning2ne1.com:id:3010']?.sig, 'mc:m');
});

test('planIsolationProbe builds 2-anchor 20%/30% zero-lockout oracle, bootstraps safely, recovers at streak>=2, and proves answers via solveAttempts', () => {
  const qs = Array.from({ length: 10 }, (_, idx) => ({
    questionId: String(4001 + idx),
    type: 'multiplechoice',
    selectionMode: 'single',
    question: `Câu thử nghiệm ${idx + 1}?`,
    options: ['OptA', 'OptB', 'OptC', 'OptD'],
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
  }));
  const keyOf = q => `site:learning2ne1.com:id:${q.questionId}`;
  const qByKey = Object.fromEntries(qs.map(q => [keyOf(q), q]));

  // 1) Bootstrap mode when 0 gold anchors and streak < 2 -> 0 anchors + 1 target (0%/10% exact oracle)
  const boot = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: { [keyOf(qs[2])]: { value: { choices: ['OptB'] }, locked: false } },
    deduction: {},
    lockoutFailCount: 0,
    keyOf
  });
  assert.equal(boot.mode, 'isolated_bootstrap');
  assert.equal(boot.anchors.length, 0);
  assert.equal(boot.target.index, 2);
  assert.equal(boot.filledCount, 1);
  assert.equal(boot.clearedIndices.length, 9);

  // 2) Streak protection when <2 gold anchors and lockoutFailCount >= 2 -> recovery_full (avoid 3rd <20%!)
  const rec = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: {},
    deduction: {},
    lockoutFailCount: 2,
    keyOf
  });
  assert.equal(rec.mode, 'recovery_full');
  assert.equal(rec.filledCount, 10);

  // 3) Safe 2-anchor oracle when >=2 gold anchors exist -> prioritizes 2-remaining-option MC (guaranteed 1-shot N-1 proof!)
  const k0 = keyOf(qs[0]), k1 = keyOf(qs[1]), k5 = keyOf(qs[5]);
  const sigA = QuizVerifier.canonicalAnswer(qs[0], { choices: ['OptA'] });
  const sigB = QuizVerifier.canonicalAnswer(qs[5], { choices: ['OptB'] });
  const sigC = QuizVerifier.canonicalAnswer(qs[5], { choices: ['OptC'] });
  const baseDed = {
    provenTrue: {
      [k0]: { sig: sigA, value: { choices: ['OptA'] } },
      [k1]: { sig: sigA, value: { choices: ['OptA'] } }
    },
    provenFalse: {
      [k5]: [
        { sig: sigA, value: { choices: ['OptA'] } },
        { sig: sigB, value: { choices: ['OptB'] } }
      ]
    }
  };
  const safe = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: {},
    deduction: baseDed,
    lockoutFailCount: 2, // Even at streak=2, 2 gold anchors guarantee >=20% so safe oracle runs!
    keyOf
  });
  assert.equal(safe.mode, 'isolated_safe');
  assert.equal(safe.anchors.length, 2);
  assert.equal(safe.target.index, 5, 'Must prioritize 2-remaining-option MC question #6');
  assert.deepEqual(safe.target.value, { choices: ['OptC'] }, 'Must skip eliminated OptA/OptB and pick OptC');
  assert.equal(safe.filledCount, 3);
  assert.equal(safe.minExpectedPct, 20);
  assert.equal(safe.truePct, 30);

  // 4) End-to-end mathematical proof with solveAttempts:
  //    Anchor k0 & k1 are serverProven; submit 2 anchors + OptC on k5:
  const probeItems = qs.map((q, idx) => {
    const k = keyOf(q);
    const val = safe.fillMap[idx] || null;
    return { key: k, value: val, sig: val ? QuizVerifier.canonicalAnswer(q, val) : null };
  });
  const serverProven = {
    [k0]: { sig: sigA, value: { choices: ['OptA'] } },
    [k1]: { sig: sigA, value: { choices: ['OptA'] } }
  };

  // 30% (3/10) -> proves OptC 100% TRUE!
  const solvedTrue = QuizVerifier.solveAttempts([{
    id: 'att-oracle-30',
    total: 10,
    correct: 3,
    scorePct: 30,
    source: 'percent',
    scoreParserVersion: 2,
    items: probeItems
  }], { questionsByKey: qByKey, serverProven });
  assert.equal(solvedTrue.provenTrue[k5]?.sig, sigC);

  // 20% (2/10) -> proves OptC 100% FALSE (and combined with prior OptA/OptB eliminations, N-1 proves OptD 100% TRUE!)
  const solvedFalseAndN1 = QuizVerifier.solveAttempts([
    {
      id: 'att-prev-elim-a',
      total: 10,
      correct: 2,
      scorePct: 20,
      source: 'percent',
      scoreParserVersion: 2,
      items: [
        { key: k0, value: { choices: ['OptA'] }, sig: sigA },
        { key: k1, value: { choices: ['OptA'] }, sig: sigA },
        { key: k5, value: { choices: ['OptA'] }, sig: sigA }
      ]
    },
    {
      id: 'att-prev-elim-b',
      total: 10,
      correct: 2,
      scorePct: 20,
      source: 'percent',
      scoreParserVersion: 2,
      items: [
        { key: k0, value: { choices: ['OptA'] }, sig: sigA },
        { key: k1, value: { choices: ['OptA'] }, sig: sigA },
        { key: k5, value: { choices: ['OptB'] }, sig: sigB }
      ]
    },
    {
      id: 'att-oracle-20',
      total: 10,
      correct: 2,
      scorePct: 20,
      source: 'percent',
      scoreParserVersion: 2,
      items: probeItems
    }
  ], { questionsByKey: qByKey, serverProven });
  const sigD = QuizVerifier.canonicalAnswer(qs[5], { choices: ['OptD'] });
  assert.equal(solvedFalseAndN1.provenTrue[k5]?.sig, sigD, 'N-1 elimination must automatically prove OptD 100% TRUE after 3 safe 20% probes!');
});

test('RREF Gaussian elimination + {0,1} bound-tightening proves 3-way linear system beyond pairwise diff even with SAT disabled', () => {
  // 3-way system where NO pair of equations can deduce any variable:
  //   x1 + x2 + x3 = 2
  //   x1 + x4 + x5 = 2
  //   x2 + x3 + x4 + x5 = 2
  // Combining (1) + (2) - (3) gives 2*x1 = 2 => x1 = 1 (TRUE), proven ONLY by RREF!
  const mk = id => ({
    key: `site:learning2ne1.com:id:${id}`,
    value: { choices: ['A'] },
    sig: 'mc:a'
  });
  const res = QuizVerifier.solveAttempts([
    { id: 'rref-a', total: 3, correct: 2, scorePct: 67, items: [mk(5101), mk(5102), mk(5103)] },
    { id: 'rref-b', total: 3, correct: 2, scorePct: 67, items: [mk(5101), mk(5104), mk(5105)] },
    { id: 'rref-c', total: 4, correct: 2, scorePct: 50, items: [mk(5102), mk(5103), mk(5104), mk(5105)] }
  ], { enableSat: false, enableRref: true });

  assert.equal(res.stats.rrefProvenCount, 1, `Expected rrefProvenCount === 1, got ${res.stats.rrefProvenCount}`);
  assert.equal(res.provenTrue['site:learning2ne1.com:id:5101']?.sig, 'mc:a', 'RREF must prove x1 = TRUE');
});

test('generateUntriedCandidates explores multi-select Hamming-1, match 1-swaps, sequence adjacent swaps, and fill numeric variants', () => {
  // 1) Multi-select MC: draft ['A','B'] eliminated -> next candidate is Hamming-1 neighbor (e.g. ['A'] or ['A','B','C'])
  const multiQ = { questionId: '6001', type: 'multiplechoice', selectionMode: 'multiple', options: ['A', 'B', 'C', 'D'] };
  const multiDraft = { choices: ['A', 'B'] };
  const multiCands = QuizVerifier.generateUntriedCandidates(multiQ, {
    answer: { value: multiDraft },
    provenFalse: [{ sig: QuizVerifier.canonicalAnswer(multiQ, multiDraft) }]
  });
  assert.ok(multiCands.length >= 4);
  assert.equal(multiCands[0].source, 'subset_neighbor');

  // 2) Match (Nối cột): draft eliminated -> generates 1-swap transpositions of column B
  const matchQ = {
    questionId: '6002',
    type: 'match',
    matchData: {
      colA: [{ key: 'a', text: 'A1' }, { key: 'b', text: 'A2' }, { key: 'c', text: 'A3' }],
      colB: [{ key: '1', text: 'B1' }, { key: '2', text: 'B2' }, { key: '3', text: 'B3' }]
    }
  };
  const matchDraft = { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }, { a: 'c', b: '3' }] };
  const matchCands = QuizVerifier.generateUntriedCandidates(matchQ, {
    answer: { value: matchDraft },
    provenFalse: [{ sig: QuizVerifier.canonicalAnswer(matchQ, matchDraft) }]
  });
  assert.equal(matchCands.length, 3, '3-pair match has exactly C(3,2)=3 1-swap transpositions');
  assert.equal(matchCands[0].source, 'match_swap');

  // 3) Sequences (Sắp xếp): draft eliminated -> generates adjacent swaps first
  const seqQ = { questionId: '6003', type: 'sequences', sequenceItems: ['S1', 'S2', 'S3'] };
  const seqDraft = { order: ['S1', 'S2', 'S3'] };
  const seqCands = QuizVerifier.generateUntriedCandidates(seqQ, {
    answer: { value: seqDraft },
    provenFalse: [{ sig: QuizVerifier.canonicalAnswer(seqQ, seqDraft) }]
  });
  assert.ok(seqCands.length >= 3);
  assert.equal(seqCands[0].source, 'seq_adjacent_swap');
  assert.deepEqual(seqCands[0].value.order, ['S2', 'S1', 'S3']);

  // 4) Fill numeric format variants: '12.5 kHz' eliminated -> generates '12.5' and '12,5'
  const fillQ = { questionId: '6004', type: 'fill', blankCount: 1, question: 'Nhập giá trị?' };
  const fillDraft = { blanks: ['12.5 kHz'] };
  const fillCands = QuizVerifier.generateUntriedCandidates(fillQ, {
    answer: { value: fillDraft },
    provenFalse: [{ sig: QuizVerifier.canonicalAnswer(fillQ, fillDraft) }]
  });
  const fillTexts = fillCands.map(c => c.value.blanks[0]);
  assert.ok(fillTexts.includes('12.5') && fillTexts.includes('12,5'), `Expected numeric variants, got ${JSON.stringify(fillTexts)}`);
});

test('planIsolationProbe selects optimal group_batch for high-confidence drafts and isolated pivot for high-cascade questions', () => {
  const qs = Array.from({ length: 10 }, (_, idx) => ({
    questionId: String(7001 + idx),
    type: 'multiplechoice',
    selectionMode: 'single',
    question: `Câu nhóm ${idx + 1}?`,
    options: ['OptA', 'OptB', 'OptC', 'OptD'],
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
  }));
  const keyOf = q => `site:learning2ne1.com:id:${q.questionId}`;
  const sigA = QuizVerifier.canonicalAnswer(qs[0], { choices: ['OptA'] });
  const baseDed = {
    provenTrue: {
      [keyOf(qs[0])]: { sig: sigA, value: { choices: ['OptA'] } },
      [keyOf(qs[1])]: { sig: sigA, value: { choices: ['OptA'] } }
    }
  };
  const highConfAnswers = {};
  for (let i = 2; i <= 5; i++) {
    highConfAnswers[keyOf(qs[i])] = {
      value: { choices: ['OptB'] },
      locked: false,
      verify: { verdict: 'agree', confidence: 92 }
    };
  }

  // Case 1: 4 high-confidence drafts -> chooses group_batch (2 anchors + 4 targets = 6 filled, 60% proves ALL 4 in 1 shot!)
  const grp = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: highConfAnswers,
    deduction: baseDed,
    lockoutFailCount: 0,
    strategy: 'adaptive',
    keyOf
  });
  assert.equal(grp.mode, 'group_batch');
  assert.equal(grp.anchors.length, 2);
  assert.ok(grp.targets.length >= 3 && grp.targets.length <= 4, `Expected 3..4 targets in group_batch, got ${grp.targets.length}`);
  assert.equal(grp.filledCount, 2 + grp.targets.length);
  assert.equal(grp.minExpectedPct, 20);

  // Case 2: Question #7 appears in 2 unsolved attempts -> Cascade Pivot forces isolated_safe on #7 to collapse old equations!
  const k6 = keyOf(qs[6]), k7 = keyOf(qs[7]), k8 = keyOf(qs[8]);
  const sigB = QuizVerifier.canonicalAnswer(qs[6], { choices: ['OptB'] });
  const pivotPlan = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: {
      ...highConfAnswers,
      [k6]: { value: { choices: ['OptB'] }, locked: false, verify: { verdict: 'agree', confidence: 88 } }
    },
    deduction: baseDed,
    attempts: [
      { id: 'u1', total: 2, correct: 1, items: [{ key: k6, sig: sigB }, { key: k7, sig: sigB }] },
      { id: 'u2', total: 2, correct: 1, items: [{ key: k6, sig: sigB }, { key: k8, sig: sigB }] }
    ],
    lockoutFailCount: 0,
    strategy: 'adaptive',
    keyOf
  });
  assert.equal(pivotPlan.mode, 'isolated_safe');
  assert.equal(pivotPlan.target.index, 6, 'Must prioritize high-cascade pivot question #7');
  assert.equal(pivotPlan.target.cascadeDeg, 2);

  // Case 3: Pinned focusKey overrides group_batch and isolates THAT exact question with 2 Gold Anchors
  const pinnedPlan = QuizVerifier.planIsolationProbe(qs, {
    answersByKey: highConfAnswers,
    deduction: baseDed,
    focusKey: keyOf(qs[4]),
    lockoutFailCount: 0,
    strategy: 'adaptive',
    keyOf
  });
  assert.equal(pinnedPlan.mode, 'isolated_safe');
  assert.equal(pinnedPlan.target.index, 4, 'Pinned focusKey must force isolated_safe on question #5');
  assert.equal(pinnedPlan.target.isFocused, true);
  assert.match(pinnedPlan.summary, /Đang ghim dò/);

  // Case 4: priorProven (synced math-locked anchors) allows immediate 2-anchor deduction on fresh browser without old attempts
  const k0 = keyOf(qs[0]), k1 = keyOf(qs[1]), k4 = keyOf(qs[4]);
  const sigB4 = QuizVerifier.canonicalAnswer(qs[4], { choices: ['OptB'] });
  const priorRes = QuizVerifier.solveAttempts([{
    id: 'att-prior-30',
    total: 10,
    correct: 3,
    scorePct: 30,
    items: [
      { key: k0, value: { choices: ['OptA'] }, sig: sigA },
      { key: k1, value: { choices: ['OptA'] }, sig: sigA },
      { key: k4, value: { choices: ['OptB'] }, sig: sigB4 }
    ]
  }], {
    priorProven: {
      [k0]: { sig: sigA, value: { choices: ['OptA'] } },
      [k1]: { sig: sigA, value: { choices: ['OptA'] } }
    }
  });
  assert.equal(priorRes.provenTrue[k4]?.sig, sigB4, 'priorProven anchors must immediately prove target at 30%');
});

test('a user-verified answer passed as serverProven is never reported as proven false, even if an attempt says 0%', () => {
  const q = { type: 'fill', questionId: '8975', question: 'Ổ đĩa ____ (HDD)', blankCount: 1, sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31' };
  const key = QuizCore.keyOf(q), value = { blanks: ['cứng'] };
  const att = { id: 'a1', total: 1, correct: 0, scorePct: 0, items: [{ key, value }] };
  const plain = QuizVerifier.solveAttempts([att], { questionsByKey: { [key]: q } });
  assert.equal((plain.provenFalse?.[key] || []).length > 0, true);                 // không ghim: bị coi là Sai
  const sig = QuizVerifier.canonicalAnswer(q, value);
  const pinned = QuizVerifier.solveAttempts([att], { questionsByKey: { [key]: q }, serverProven: { [key]: { sig, value } } });
  assert.equal((plain.provenFalse?.[key] || []).some(w => w.sig === sig), true);
  assert.equal((pinned.provenFalse?.[key] || []).some(w => w.sig === sig), false);
});

test('reconcile never unlocks or overwrites an answer the user locked by hand; math locks still follow the deduction', () => {
  const q = { type: 'multiplechoice', questionId: '1', question: 'Q', options: ['a', 'b'], selectionMode: 'single' };
  const key = QuizCore.keyOf(q), qs = { [key]: q };
  const sig = v => QuizVerifier.canonicalAnswer(q, { choices: [v] });
  const inferred = { provenTrue: { [key]: { value: { choices: ['b'] }, sig: sig('b'), reason: 'x' } }, provenFalse: { [key]: [{ sig: sig('a'), reason: 'y' }] } };
  const deduction = { provenTrue: { [key]: { value: { choices: ['b'] }, sig: sig('b'), reason: 'x', direct: true } }, provenFalse: {} };
  const manual = { value: { choices: ['a'] }, by: 'user', locked: true, rev: 3 };
  const r1 = QuizVerifier.reconcileDraftsWithDeduction({ [key]: manual }, inferred, { questionsByKey: qs });
  assert.deepEqual(r1.answers[key], manual);                     // giữ nguyên đáp án người dùng chốt
  assert.equal(r1.changedKeys.length, 0);
  const mathLock = { value: { choices: ['a'] }, by: 'claude', locked: true, provenBy: 'math', rev: 3 };
  const r2 = QuizVerifier.reconcileDraftsWithDeduction({ [key]: mathLock }, deduction, { questionsByKey: qs });
  assert.deepEqual(r2.answers[key].value, { choices: ['b'] });   // câu do suy luận chốt thì vẫn được sửa theo suy luận
});

test('a saved match answer finds the right column-B number after the LMS reshuffles', () => {
  const colA = [{ key: 'a', text: 'Action' }, { key: 'b', text: 'Host' }];
  const before = { type: 'match', question: 'M', matchData: { colA, colB: [{ key: '1', text: 'Click' }, { key: '2', text: 'Server' }] } };
  const after = { type: 'match', question: 'M', matchData: { colA, colB: [{ key: '1', text: 'Server' }, { key: '2', text: ' click ' }] } };
  const keys = (...args) => QuizCore.rekeyMatchPairs(...args).map(p => p.a + p.b).join(' ');
  const saved = { pairs: [{ a: 'a', b: '1', colA: 'Action', colB: 'Click' }, { a: 'b', b: '2', colA: 'Host', colB: 'Server' }] };
  assert.equal(keys(after, saved), 'a2 b1');
  assert.equal(QuizVerifier.canonicalAnswer(after, saved), QuizVerifier.canonicalAnswer(before, saved));
  const numbersOnly = { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] };
  assert.equal(keys(after, numbersOnly, before), 'a2 b1');   // chỉ có số: đọc theo bản câu gốc
  assert.equal(keys(after, numbersOnly), 'a1 b2');
  assert.equal(keys(after, { pairs: [{ a: 'a', b: '1', colA: 'Action', colB: 'Khác' }] }), 'a'); // không còn mục đó thì không đoán
});

test('a changed answer that scores 10/10 (or k of k filled) is proven, locked and beats an older hand-locked value', () => {
  const mk = i => ({ type: 'fill', questionId: String(i), question: 'Q' + i, blankCount: 1, sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31' });
  const qs = {}; for (let i = 1; i <= 10; i++) qs[QuizCore.keyOf(mk(i))] = mk(i);
  const k = i => QuizCore.keyOf(mk(i));
  const items = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ key: k(i + 1), value: { blanks: [over[i + 1] ?? 'v' + (i + 1)] } }));
  // 10/10 with the user's new value "20" for Q3
  const ded = QuizVerifier.solveAttempts([{ id: 'a', total: 10, correct: 10, scorePct: 100, items: items(10, { 3: '20' }) }], { questionsByKey: qs });
  assert.equal(ded.provenTrue[k(3)].direct, true);
  const answers = { [k(3)]: { value: { blanks: ['10'] }, by: 'user', locked: true, rev: 2 } };   // chốt tay giá trị cũ "10"
  const r = QuizVerifier.reconcileDraftsWithDeduction(answers, ded, { questionsByKey: qs });
  assert.deepEqual(r.answers[k(3)].value, { blanks: ['20'] });
  assert.equal(r.answers[k(3)].locked, true);
  // k of k: 7 filled, 3 blank, 70% => all 7 proven
  const ded7 = QuizVerifier.solveAttempts([{ id: 'b', total: 10, correct: 7, scorePct: 70, items: items(7) }], { questionsByKey: qs });
  assert.equal(Object.keys(ded7.provenTrue).length, 7);
  // a user-verified answer is never beaten, even by a direct proof of something else
  const pinned = { [k(3)]: { value: { blanks: ['10'] }, by: 'user', locked: true, userVerified: true, rev: 2 } };
  assert.deepEqual(QuizVerifier.reconcileDraftsWithDeduction(pinned, ded, { questionsByKey: qs }).answers[k(3)].value, { blanks: ['10'] });
});

test('a stale proven_wrong flag does not stop an answer that the current deduction proves true from being locked', () => {
  const q = { type: 'fill', questionId: '1', question: 'Q', blankCount: 1, sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31' };
  const key = QuizCore.keyOf(q), value = { blanks: ['x'] }, sig = QuizVerifier.canonicalAnswer(q, value);
  const ded = QuizVerifier.solveAttempts([{ id: 'a', total: 1, correct: 1, scorePct: 100, items: [{ key, value }] }], { questionsByKey: { [key]: q } });
  const stale = { value, by: 'claude', locked: false, rev: 1, verify: { verdict: 'proven_wrong', reason: 'cũ' } };
  const r = QuizVerifier.reconcileDraftsWithDeduction({ [key]: stale }, ded, { questionsByKey: { [key]: q } });
  assert.equal(r.answers[key].locked, true);
  assert.equal(r.answers[key].verify, undefined);
  assert.equal(QuizVerifier.canonicalAnswer(q, r.answers[key].value), sig);
});

test('only an all-filled-correct attempt locks; indirect inference never locks and old inferred locks are released', () => {
  const mk = i => ({ type: 'fill', questionId: String(i), question: 'Q' + i, blankCount: 1, sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31' });
  const qs = {}; for (let i = 1; i <= 3; i++) qs[QuizCore.keyOf(mk(i))] = mk(i);
  const k = i => QuizCore.keyOf(mk(i));
  // 2 of 3 correct + another attempt showing Q3 alone correct -> Q1,Q2 provable only by inference
  const atts = [
    { id: 'x', total: 3, correct: 2, scorePct: 67, items: [1, 2, 3].map(i => ({ key: k(i), value: { blanks: ['v' + i] } })) },
    { id: 'y', total: 3, correct: 0, scorePct: 0, items: [{ key: k(3), value: { blanks: ['v3'] } }] }
  ];
  const ded = QuizVerifier.solveAttempts(atts, { questionsByKey: qs });
  assert.equal(ded.provenTrue[k(1)]?.direct, false);                  // suy ra được nhưng không trực tiếp
  const r = QuizVerifier.reconcileDraftsWithDeduction({}, ded, { questionsByKey: qs });
  assert.equal(r.newlyLocked, 0);                                      // không tự chốt
  const old = { [k(1)]: { value: { blanks: ['v1'] }, by: 'claude', locked: true, provenBy: 'math', rev: 1 } };
  const r2 = QuizVerifier.reconcileDraftsWithDeduction(old, ded, { questionsByKey: qs });
  assert.equal(r2.answers[k(1)].locked, false);                        // chốt cũ do suy luận bị gỡ
  const r3 = QuizVerifier.reconcileDraftsWithDeduction({}, QuizVerifier.solveAttempts([{ id: 'z', total: 3, correct: 2, scorePct: 67, items: [1, 2].map(i => ({ key: k(i), value: { blanks: ['v' + i] } })) }], { questionsByKey: qs }), { questionsByKey: qs });
  assert.equal(r3.newlyLocked, 2);                                     // điền 2, đúng 2 -> chốt cả 2
});

test('match answers are never locked or overwritten by attempt scores, only by the server answer', () => {
  const q = { type: 'match', questionId: '9079', question: 'Ghep noi', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31',
    matchData: { colA: [{ key: 'a', text: 'AI' }, { key: 'b', text: '5G' }], colB: [{ key: '1', text: 'Nen' }, { key: '2', text: 'Bang thong' }], pairs: [] } };
  const k = QuizCore.keyOf(q), qs = { [k]: q };
  const wrong = { pairs: [{ a: 'a', b: '2' }, { a: 'b', b: '1' }] }, right = { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] };
  const ded = QuizVerifier.solveAttempts([{ id: 'x', total: 1, correct: 1, scorePct: 100, items: [{ key: k, value: wrong }] }], { questionsByKey: qs });
  assert.equal(ded.provenTrue[k], undefined); // số cột B bị xáo mỗi lượt: lượt 100% cũng không chứng minh được cặp nào
  const r = QuizVerifier.reconcileDraftsWithDeduction({ [k]: { value: right, by: 'claude', rev: 1 } }, ded, { questionsByKey: qs });
  assert.equal(r.newlyLocked, 0);
  assert.deepEqual(r.answers[k].value, right);                         // không bị ghi đè bằng cặp "10/10"
  const old = { [k]: { value: wrong, by: 'claude', locked: true, provenBy: 'math', proofDirect: true, rev: 1 } };
  assert.equal(QuizVerifier.reconcileDraftsWithDeduction(old, ded, { questionsByKey: qs }).answers[k].locked, false); // chốt cũ bị gỡ
});

test('explainQuestion recognises Xử lý dữ liệu problem families and computes the textbook result', () => {
  const ex = question => QuizVerifier.explainQuestion({ question });
  assert.equal(ex('Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [-3,3] với giá trị lấy mẫu là 0.5 thì có bao nhiêu giá trị mẫu?').result, '13');
  assert.equal(ex('Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [-3,3] với giá trị lấy mẫu là 0.5 thì có bao nhiêu giá trị biên độ?').result, '8');
  assert.equal(ex('Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [-3,3] với giá trị lấy mẫu là 0.5 và bước lượng tử là 1 thì cần tối thiểu bao nhiêu bit để mã hóa cho một mức giá trị?').result, '2');
  assert.equal(ex('Để biểu diễn 12 mức tín hiệu phải sử dụng ít nhất bao nhiêu bit để mã hóa cho một mức tín hiệu?').result, '4');
  assert.equal(ex('Hai từ mã sau: 0000 1111 và 0101 1010 có khoảng cách Haming bằng bao nhiêu?').result, '4');
  assert.equal(ex('Trạm A có 8 gói, tin trạm B có 12 gói tin truyền theo chế độ bán song công, khởi phát từ B. Vậy cần bao nhiêu lần phát tin để thực hiện trao đổi hết thông tin?').result, '23');
  assert.equal(ex('Trạm A có 8 gói tin trạm B có 12 gói tin truyền theo chế độ đơn công từ B. Vậy cần bao nhiêu lần phát tin?').result, '12');
  assert.equal(ex('1 gói có dung lượng là 250B. Tốc độ phát của thiết bị nguồn là 16000bps. Hỏi để phát hết gói dữ liệu cần thời gian là bao nhiêu ms?').result, '125');
  const tip = ex('Đây là biểu diễn của loại mã đường nào?');
  assert.equal(tip.id, 'line-code');
  assert.equal(tip.result, '');
  assert.equal(ex('Đâu là thuộc tính của đa phương tiện?'), null);
  assert.ok(QuizVerifier.EXPLAIN_HANDBOOK.length >= 15);
});

test('explainQuestion: exchange-time reads figure data and matches locked Kho answers', () => {
  const stem = n => `1 gói tin có dung lượng là 300B. Tốc độ phát của thiết bị nguồn là 16000bps, thời gian xử lý một gói tin là 2.5 ms. Hỏi để phát thời gian để A và B trao đổi xong dữ liệu là bao nhiêu ms? (A và B trao đổi dữ liệu theo hình mô tả và ${n})`;
  const a = QuizVerifier.explainQuestion({ question: stem('A có 12 gói tin'), images: ['https://learning2ne1.com/images/65ab36f59ddc8118f00ec3d4144ad0d5e5a28fa7656fcbd3f3cea9.34289283.png'] });
  assert.equal(a.id, 'exchange-time');
  assert.equal(a.result, '4158.6');
  const b = QuizVerifier.explainQuestion({ question: stem('A có 10 gói tin'), images: ['https://learning2ne1.com/images/2c690af7fbe8c2fb990d96a1ce5d4eeb56c44e73656fbfc8773955.84919856.png'] });
  assert.equal(b.result, '3380.24');
  const unknown = QuizVerifier.explainQuestion({ question: stem('A có 10 gói tin'), images: [] });
  assert.equal(unknown.id, 'exchange-time');
  assert.equal(unknown.result, '');
  const lc = QuizVerifier.explainQuestion({ question: 'Đây là biểu diễn của loại mã đường nào?' });
  assert.equal(lc.id, 'line-code');
  assert.ok(lc.sections.length >= 3 && lc.waves.schemes.includes('hdb3'));
});

test('explainQuestion: line-code questions name the code in the figure and justify the answer', () => {
  const img = id => [`https://learning2ne1.com/images/${id}.png`];
  const bits = QuizVerifier.explainQuestion({ question: 'Từ mã nhị phân được biểu diễn theo mã đường như trong hình là gì?', images: img('ee1ed6cde32cee8d81e5e299f2c6db1e09c5701b656fea9dcc6940.31501340') });
  assert.equal(bits.result, '11110110010');
  assert.ok(bits.steps.some(s => /Bipolar \(AMI\)/.test(s)));
  const hdb3 = QuizVerifier.explainQuestion({ question: 'Từ mã nhị phân được biểu diễn theo mã đường như trong hình là gì?', images: img('8ad0682ae2686b62bf237a72e3a4d3900ea3088c656ff08ee8b490.37962483') });
  assert.equal(hdb3.result, '10000100101');
  const kind = QuizVerifier.explainQuestion({ question: 'Đây là biểu diễn của loại mã đường nào?', images: img('90a5c62a5f9c0b7d545af488c1d2d516208b0eb3656fe85f547ef9.40329624') });
  assert.equal(kind.result, 'Manchester');
  const prop = QuizVerifier.explainQuestion({ question: 'Loại mã đường nào sau đây chỉ sử dụng space để biểu diễn dữ liệu 0' });
  assert.equal(prop.result, 'Biopolar | Unipolar');
});

test('reconcile is idempotent across devices: no rewrite when only the proven-wrong reason text differs', () => {
  const q = { type: 'fill', question: 'Hình ảnh này là một _____ animation.' };
  const key = 'k1', qs = { [key]: q };
  const sig = QuizVerifier.canonicalAnswer(q, { blanks: ['3D'] });
  const flagged = { value: { blanks: ['3D'] }, locked: false, rev: 7, verify: { verdict: 'proven_wrong', reason: 'Loại trừ từ lượt 60%' } };
  const r1 = QuizVerifier.reconcileDraftsWithDeduction({ [key]: flagged }, { provenTrue: {}, provenFalse: { [key]: [{ sig, reason: 'Loại trừ từ lượt 50%' }] } }, { questionsByKey: qs });
  assert.equal(r1.changedKeys.length, 0, 'a different reason text alone must not bump rev');
  assert.equal(r1.answers[key].rev, 7);

});

test('a lock proven by a full-score attempt is not unlocked by indirect inference from a partial attempt set', () => {
  const q = { type: 'multiplechoice', question: 'Q', options: ['A', 'B'] };
  const key = 'k2', qs = { [key]: q };
  const sig = QuizVerifier.canonicalAnswer(q, { choices: ['A'] });
  const lock = { value: { choices: ['A'] }, locked: true, provenBy: 'math', proofDirect: true, proofReason: 'Chứng minh từ lượt đạt 100% (10/10)', rev: 4 };
  const partial = { provenTrue: {}, provenFalse: { [key]: [{ sig, reason: 'Loại trừ chính xác từ lượt 50%' }] } };
  const r = QuizVerifier.reconcileDraftsWithDeduction({ [key]: lock }, partial, { questionsByKey: qs });
  assert.equal(r.answers[key].locked, true);
  assert.equal(r.changedKeys.length, 0);
});

test('an answer inside a 100% attempt is never called wrong or conflicting by indirect deduction', () => {
  const item = (key, t) => ({ key, value: { blanks: [t] } });
  const full = { id: 'full', total: 2, correct: 2, scorePct: 100, items: [item('a', 'x'), item('b', 'y')] };
  const zero = { id: 'zero', total: 2, correct: 0, scorePct: 0, items: [item('a', 'x'), item('c', 'z')] }; // lượt ghi nhầm, trái với lượt 100%
  const ded = QuizVerifier.solveAttempts([zero, full]);
  assert.equal(ded.provenTrue.a?.sig, 'fill:x');
  assert.equal(ded.provenFalse.a, undefined);
  assert.equal(ded.conflicted.a, undefined);
  // Hai đáp án khác nhau cùng đạt 100% thì vẫn là mâu thuẫn.
  const rival = { id: 'rival', total: 1, correct: 1, scorePct: 100, items: [item('a', 'w')] };
  assert.equal(QuizVerifier.solveAttempts([full, rival]).conflicted.a?.length, 2);
  // Chốt từ lượt 100% ở máy khác cũng được giữ khi máy này không có lượt đó.
  const prior = direct => ({ priorProven: { a: { sig: 'fill:x', value: { blanks: ['x'] }, direct } } });
  assert.equal(QuizVerifier.solveAttempts([zero], prior(true)).provenTrue.a?.sig, 'fill:x');
  assert.equal(QuizVerifier.solveAttempts([zero], prior(false)).provenTrue.a, undefined);
});

test('withFullScoreAttempts brings back only the archived 100% attempts', () => {
  const at = (id, correct, n = 2) => ({ id, total: 2, correct, items: Array.from({ length: n }, (_, i) => ({ key: 'k' + i })) });
  const out = QuizVerifier.withFullScoreAttempts([at('new', 1)], [at('new', 2), at('old100', 2), at('old50', 1), at('missingItems', 2, 1), null]);
  assert.deepEqual(out.map(a => a.id), ['new', 'old100']);
});

test('a match question neither spreads a wrong conclusion nor keeps an old "wrong by score" flag', () => {
  const m = { type: 'match', questionId: '1', question: 'M', matchData: { colA: [{ key: 'a', text: 'A' }], colB: [{ key: '1', text: 'x' }, { key: '2', text: 'y' }] } };
  const pair = { key: 'm', value: { pairs: [{ a: 'a', b: '1' }] } }, fill = { key: 'f', value: { blanks: ['q'] } };
  const opts = { questionsByKey: { m } };
  // Cùng số "1" nhưng cột B đã xáo: lượt 0% không được khiến câu điền từ bị coi là đúng hay sai ở lượt 50%.
  const ded = QuizVerifier.solveAttempts([{ id: 'p', total: 1, correct: 0, items: [pair] }, { id: 'q', total: 2, correct: 1, items: [pair, fill] }], opts);
  assert.deepEqual([ded.provenTrue, ded.provenFalse, ded.conflicted], [{}, {}, {}]);
  assert.ok(!Object.keys(ded.suspicion).some(k => k.startsWith('~')));
  const old = { m: { value: pair.value, locked: false, rev: 3, verify: { verdict: 'proven_wrong', citation: 'Suy luận điểm %' } } };
  const r = QuizVerifier.reconcileDraftsWithDeduction(old, ded, opts);
  assert.equal(r.answers.m.verify, undefined);
  assert.deepEqual([r.answers.m.value, r.answers.m.rev], [pair.value, 4]);
  assert.equal(QuizVerifier.reconcileDraftsWithDeduction(r.answers, ded, opts).changedKeys.length, 0); // chạy lại không ghi thêm
  // Câu người dùng tự kiểm tra và chốt sau khi bị gắn Sai: giữ chốt, gỡ dấu Sai cũ.
  const mine = { f: { value: fill.value, locked: true, userVerified: true, rev: 1, verify: { verdict: 'proven_wrong', citation: 'Suy luận điểm %' } } };
  const u = QuizVerifier.reconcileDraftsWithDeduction(mine, ded, opts).answers.f;
  assert.deepEqual([u.locked, u.verify], [true, undefined]);
});
