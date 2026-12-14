const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const uiProPath = path.join(__dirname, '../extension/ui-pro.js');
const stylePath = path.join(__dirname, '../style.css');
const UI = require(uiProPath);

function makeDeterministicRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* =========================================================================
   1. THEME ENGINE (#3)
   ========================================================================= */
test('theme engine supports light, dark, sepia, cycle, persistence, and subscribers', () => {
  const store = new Map();
  const prevLS = globalThis.localStorage;
  const prevDoc = globalThis.document;

  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  globalThis.document = { documentElement: { dataset: {} } };

  try {
    const seen = [];
    const unsub = UI.theme.subscribe(t => seen.push(t));

    assert.equal(UI.theme.init(), 'light');
    assert.equal(document.documentElement.dataset.theme, 'light');

    assert.equal(UI.theme.set('dark'), 'dark');
    assert.equal(store.get('qm_theme'), 'dark');
    assert.equal(document.documentElement.dataset.theme, 'dark');

    assert.equal(UI.theme.cycle(), 'sepia');
    assert.equal(store.get('qm_theme'), 'sepia');
    assert.equal(UI.theme.cycle(), 'light');

    // Invalid theme falls back to light
    assert.equal(UI.theme.set('neon-slop'), 'light');

    // Re-init reads persisted value
    store.set('qm_theme', 'sepia');
    document.documentElement.dataset.theme = '';
    assert.equal(UI.theme.init(), 'sepia');
    assert.equal(UI.theme.get(), 'sepia');
    assert.equal(UI.theme.label('sepia'), 'Giấy ấm');

    unsub();
    assert.ok(seen.includes('dark') && seen.includes('sepia'));
  } finally {
    globalThis.localStorage = prevLS;
    globalThis.document = prevDoc;
  }
});

/* =========================================================================
   2. BIT-GRID RULER SVG & SAVED GRID CONFIG (#1, #18)
   ========================================================================= */
test('buildBitGridSvg renders numbered bit labels b1..bN clamped 4..32 and +V/0/-V reference lines', () => {
  const svg = UI.buildBitGridSvg({ bits: 11, marginLeft: 8, marginRight: 4, showGrid: true, showLevels: true, showHalf: true });
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('+V') && svg.includes('-V'));
  assert.ok(svg.includes('>b1</text>'));
  assert.ok(svg.includes('>b11</text>'));

  const clampedLow = UI.buildBitGridSvg({ bits: 1, showGrid: true, showLevels: false });
  assert.ok(clampedLow.includes('>b4</text>'));
  assert.ok(!clampedLow.includes('>b5</text>'));

  const clampedHigh = UI.buildBitGridSvg({ bits: 99, showGrid: true, showLevels: false });
  assert.ok(clampedHigh.includes('>b32</text>'));
  assert.ok(!clampedHigh.includes('>b33</text>'));
});

test('lightboxGrids persists per-image bit-grid calibration in localStorage[qm_lightbox_grids]', () => {
  const store = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  try {
    UI.lightboxGrids.clear();
    const url = 'https://learning2ne1.com/uploads/wave_manchester_01.png';
    assert.equal(UI.lightboxGrids.load(url), null);
    UI.lightboxGrids.save(url, { bits: 14, marginLeft: 9.5, marginRight: 3, marginTop: 12, marginBottom: 12, showGrid: true, showLevels: true, showHalf: true, smartInvert: true });
    assert.ok(store.has('qm_lightbox_grids'));
    const loaded = UI.lightboxGrids.load(url);
    assert.equal(loaded.bits, 14);
    assert.equal(loaded.marginLeft, 9.5);
    assert.equal(loaded.showGrid, true);
    assert.equal(loaded.smartInvert, true);
  } finally {
    globalThis.localStorage = prevLS;
  }
});

/* =========================================================================
   3. SYLLABUS TARGET RESOLUTION & HIGHLIGHTING (#2)
   ========================================================================= */
test('resolveSyllabusTarget selects cited doc and page, highlightText matches accent-folded terms safely', () => {
  const docs = [
    { id: 'doc-1', title: '01. Giới thiệu', content: '[Trang 1]\nTổng quan môn học.' },
    { id: 'doc-3', title: '03. Tín hiệu', content: '[Trang 43]\nMã Manchester: bit 1 là +V sang -V. Lượng tử hóa <script>x</script>.' }
  ];

  const target = UI.resolveSyllabusTarget({ docs, citation: '03. Tín hiệu, trang 43', query: 'luong tu manchester' });
  assert.equal(target.doc.id, 'doc-3');
  assert.equal(target.pageNum, 43);

  const hl = UI.highlightText(docs[1].content, 'luong tu manchester');
  assert.ok(hl.matchCount >= 2);
  assert.ok(hl.html.includes('<mark class="qm-hl"'));
  assert.ok(!hl.html.includes('<script>'));
  assert.ok(hl.html.includes('&lt;script&gt;'));
});

/* =========================================================================
   4. PRE-INDEXED INVERTED SEARCH INDEX (#27)
   ========================================================================= */
test('createSearchIndex supports Vietnamese accent folding, prefixes, substrings, phrases, and <5ms speed on 1200+ questions', () => {
  const sample = [
    { questionId: '1', type: 'multiplechoice', question: 'Định lý Nyquist về tần số lấy mẫu tín hiệu tương tự?', options: ['fs >= 2*fmax', 'fs = fmax'], answer: 'fs >= 2*fmax' },
    { questionId: '2', type: 'multiplechoice', question: 'Mã đường Manchester biểu diễn bit 1 như thế nào?', options: ['+V sang -V', '-V sang +V'], answer: '+V sang -V' },
    { questionId: '3', type: 'match', question: 'Ghép phương thức liên lạc', matchData: { colA: [{ key: 'a', text: 'Song công toàn phần' }], colB: [{ key: '1', text: 'Full-duplex truyền đồng thời' }] } },
    { questionId: '4', type: 'fill', question: 'Tính SQNR cho lượng tử hóa 8 bit', answer: '49.92 dB' }
  ];

  const idx = UI.createSearchIndex(sample);
  assert.equal(idx.size, 4);

  // Accent-folded multi-word search
  assert.deepEqual(idx.matchIndices('tan so lay mau'), [0]);
  assert.deepEqual(idx.matchIndices('luong tu hoa'), [3]);

  // Prefix search
  assert.deepEqual(idx.matchIndices('manch'), [1]);

  // Mid-word substring fallback
  assert.deepEqual(idx.matchIndices('duplex'), [2]);
  assert.deepEqual(idx.matchIndices('plex'), [2]);

  // Quoted exact phrase
  assert.deepEqual(idx.matchIndices('"song cong toan phan"'), [2]);
  assert.deepEqual(idx.matchIndices('"toan phan song cong"'), []);

  // Empty query returns all
  assert.equal(idx.search('').count, 4);

  // Performance test on 1,250 questions (<5ms per query)
  const bigBank = [];
  const topics = ['Tổng quan truyền thông', 'Tín hiệu số PCM', 'Mã đường HDB3', 'Nén Huffman entropy', 'Mạng truyền hình PAL NTSC'];
  for (let i = 0; i < 1250; i++) {
    bigBank.push({
      questionId: String(1000 + i),
      type: 'multiplechoice',
      learningBit: topics[i % topics.length],
      question: `Câu hỏi số ${i}: phân tích tín hiệu ${topics[i % topics.length]} với băng thông ${(i % 20) + 1} kHz và tỷ số SNR ${20 + (i % 30)} dB`,
      options: [
        `Phương án A cho câu ${i} (Manchester)`,
        `Phương án B cho câu ${i} (Bipolar AMI)`,
        `Phương án C cho câu ${i} (Shannon ${i * 2} bps)`,
        `Phương án D cho câu ${i} (Nyquist)`
      ]
    });
  }
  bigBank[777].question += ' đặc biệt kiểm tra mã vòng CRC đa thức sinh';

  const bigIndex = UI.createSearchIndex(bigBank);
  // Warm up JIT once, then measure
  bigIndex.search('tin hieu');
  const res1 = bigIndex.search('ma vong crc da thuc');
  assert.deepEqual(res1.indices, [777]);
  assert.ok(res1.elapsedMs < 5, `Expected <5ms for 1250-question search, got ${res1.elapsedMs.toFixed(3)}ms`);

  const res2 = bigIndex.search('huffman bang thong');
  assert.equal(res2.count, 250);
  assert.ok(res2.elapsedMs < 5, `Expected <5ms for multi-hit 1250-question search, got ${res2.elapsedMs.toFixed(3)}ms`);
});

/* =========================================================================
   5. KEYBOARD-FIRST REVIEW CONTROLLER (#5)
   ========================================================================= */
test('initKeyboardReview navigates cards with J/K, dispatches 1-4/A/V/L/X/?, and ignores input focus', () => {
  const listeners = new Map();
  const makeCard = key => {
    const classes = new Set();
    return {
      dataset: { key },
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
        contains: c => classes.has(c)
      },
      scrollIntoView() {}
    };
  };
  const cards = [makeCard('k1'), makeCard('k2'), makeCard('k3')];
  const mockDoc = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: ev => listeners.delete(ev),
    querySelectorAll: sel => (sel === '.qm-kbd-active' ? cards.filter(c => c.classList.contains('qm-kbd-active')) : cards),
    querySelector: () => null
  };

  const log = [];
  const ctrl = UI.initKeyboardReview({
    document: mockDoc,
    getCards: () => cards,
    onPickOption: (optIdx, ctx) => log.push(`opt:${optIdx}:${ctx.key}`),
    onAskAI: ctx => log.push(`ask:${ctx.key}`),
    onVerify: ctx => log.push(`verify:${ctx.key}`),
    onLock: ctx => log.push(`lock:${ctx.key}`),
    onToggleSelect: ctx => log.push(`sel:${ctx.key}`),
    onHelp: () => log.push('help')
  });

  const fire = (key, target = { tagName: 'BODY' }) => {
    const fn = listeners.get('keydown');
    fn({ key, target, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, preventDefault() {} });
  };

  // Ignored when inside input/textarea/select
  fire('j', { tagName: 'INPUT' });
  fire('a', { tagName: 'TEXTAREA' });
  fire('1', { tagName: 'SELECT' });
  assert.equal(ctrl.getActiveIndex(), -1);
  assert.equal(log.length, 0);

  // Navigate J -> 0, J -> 1, K -> 0
  fire('j');
  assert.equal(ctrl.getActiveIndex(), 0);
  assert.ok(cards[0].classList.contains('qm-kbd-active'));
  fire('j');
  assert.equal(ctrl.getActiveIndex(), 1);
  assert.ok(cards[1].classList.contains('qm-kbd-active'));
  assert.ok(!cards[0].classList.contains('qm-kbd-active'));

  fire('2');
  fire('a');
  fire('v');
  fire('l');
  fire('x');
  fire('?');
  assert.deepEqual(log, ['opt:1:k2', 'ask:k2', 'verify:k2', 'lock:k2', 'sel:k2', 'help']);

  fire('k');
  assert.equal(ctrl.getActiveIndex(), 0);

  ctrl.destroy();
  assert.equal(listeners.size, 0);
});

/* =========================================================================
   6. COMPACT TABLE VIEW RENDERER (#6)
   ========================================================================= */
test('renderCompactRow escapes HTML and includes state, actions, and key metadata', () => {
  const q = {
    questionId: '99',
    type: 'multiplechoice',
    question: 'Kiểm tra <img src=x onerror=alert(1)> độ sâu màu?',
    options: ['24 bit'],
    images: ['https://learning2ne1.com/img.png']
  };
  const html = UI.renderCompactRow(q, {
    index: 5,
    key: 'site:learning2ne1.com:id:99',
    state: 'draft',
    answerPreview: '24 bit',
    disputed: true,
    selected: true
  });
  assert.ok(html.includes('qm-compact-row'));
  assert.ok(html.includes('state-draft'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('data-ai-ask'));
  assert.ok(html.includes('data-ai-verify'));
  assert.ok(html.includes('data-open-syllabus'));
  assert.ok(html.includes('data-open-diff'));
  assert.ok(html.includes('checked'));
});

/* =========================================================================
   7. COVERAGE & MASTERY ANALYTICS + COUPON-COLLECTOR ETA (#7)
   ========================================================================= */
test('expectedRoundsToCoverage computes monotonic Coupon-Collector ETA for 95% and 99% coverage', () => {
  // Already reached target -> 0 rounds
  assert.equal(UI.expectedRoundsToCoverage(70, 70, 0.99, 10), 0);
  assert.equal(UI.expectedRoundsToCoverage(70, 67, 0.95, 10), 0);

  // Last missing question in 70-question pool with 10-question round: exact E = (70/1)/10 = 7 rounds
  assert.equal(UI.expectedRoundsToCoverage(70, 69, 0.99, 10), 7);

  // Strictly decreasing as collected grows; 99% >= 95%
  const r0_95 = UI.expectedRoundsToCoverage(260, 0, 0.95, 10);
  const r100_95 = UI.expectedRoundsToCoverage(260, 100, 0.95, 10);
  const r200_95 = UI.expectedRoundsToCoverage(260, 200, 0.95, 10);
  const r200_99 = UI.expectedRoundsToCoverage(260, 200, 0.99, 10);
  assert.ok(r0_95 > r100_95 && r100_95 > r200_95 && r200_95 > 0);
  assert.ok(r200_99 > r200_95);
});

test('computeAnalytics aggregates known HNUE pools (31=260, 34=87, 45=70), dual-AI agreement, types, and anomalies', () => {
  const mkQ = (id, bit, type, text) => ({
    questionId: String(id),
    type,
    question: text,
    sourceUrl: `https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=${bit}`,
    options: ['A', 'B']
  });

  const questions = [
    mkQ(1, 31, 'multiplechoice', 'Tính số mẫu PCM trên [1, 3] bước 0.5'),
    mkQ(2, 31, 'multiplechoice', 'Tính số mẫu PCM trên [2, 6] bước 0.5'),
    mkQ(3, 34, 'match', 'Ghép nối khái niệm truyền thông đa phương tiện'),
    mkQ(4, 45, 'fill', 'Điền giá trị SQNR 8 bit'),
    mkQ(5, 45, 'sequences', 'Sắp xếp các bước mã hóa Huffman')
  ];

  const Q = require('../extension/quiz-core.js');
  const drafts = {
    [Q.keyOf(questions[0])]: { value: { choices: ['A'] }, locked: true, verify: { verdict: 'agree', crossModel: true, confidence: 95 } },
    [Q.keyOf(questions[1])]: { value: { choices: ['B'] }, locked: false, verify: { verdict: 'disagree', crossModel: true, confidence: 90, reason: 'Sai công thức' } },
    [Q.keyOf(questions[2])]: { value: { pairs: [{ a: 'a', b: '1' }] }, locked: true, provenBy: 'math' },
    [Q.keyOf(questions[3])]: { value: { blanks: ['49.92'] }, locked: false }
  };

  const topicNames = {
    'learning2ne1.com:31': 'Chủ đề 1: Tổng quan',
    'learning2ne1.com:34': 'Chủ đề 2: Dữ liệu',
    'learning2ne1.com:45': 'Chủ đề 3: Xử lý BT'
  };

  const stats = UI.computeAnalytics(questions, drafts, topicNames, { stats: { totalAttempts: 4, provenTrueCount: 1, provenFalseCount: 2, unresolvedCount: 3 } });

  assert.equal(stats.total, 5);
  assert.equal(stats.states.locked, 2);
  assert.equal(stats.states.draft, 2);
  assert.equal(stats.states.none, 1);
  assert.equal(stats.verification.verifiedOrLockedPct, 40);
  assert.equal(stats.verification.dualAiAgreementPct, 50); // 1 agree / 2 crossModel
  assert.equal(stats.verification.mathProvenCount, 1);

  assert.equal(stats.typeDistribution.multiplechoice.count, 2);
  assert.equal(stats.typeDistribution.match.count, 1);
  assert.equal(stats.typeDistribution.fill.count, 1);
  assert.equal(stats.typeDistribution.sequences.count, 1);

  const byBit = Object.fromEntries(stats.topics.map(t => [t.bitId, t]));
  assert.equal(byBit['31'].poolSize, 260);
  assert.equal(byBit['34'].poolSize, 87);
  assert.equal(byBit['45'].poolSize, 70);
  assert.ok(byBit['31'].eta95Rounds > 0);
  assert.ok(byBit['31'].eta99Rounds > byBit['31'].eta95Rounds);
  assert.equal(stats.knownPoolSummary.totalPool, 260 + 87 + 70);
  assert.ok(stats.families.familyCount >= 1);
  assert.ok(stats.families.anomalyCount >= 1);
});

/* =========================================================================
   8. CONFLICT DIFF HELPER (#8)
   ========================================================================= */
test('diffAnswerValues compares current draft vs critic across question types', () => {
  const mcQ = { type: 'multiplechoice', question: 'Q?', options: ['A', 'B'] };
  const diffMc = UI.diffAnswerValues(mcQ, { choices: ['A'] }, { choices: ['B'] });
  assert.equal(diffMc.same, false);
  assert.equal(diffMc.rows.find(r => r.left === 'A').status, 'removed');
  assert.equal(diffMc.rows.find(r => r.right === 'B').status, 'added');

  const sameMc = UI.diffAnswerValues(mcQ, { choices: ['A'] }, { choices: ['A'] });
  assert.equal(sameMc.same, true);

  const matchQ = {
    type: 'match',
    matchData: {
      colA: [{ key: 'a', text: 'Alpha' }, { key: 'b', text: 'Beta' }],
      colB: [{ key: '1', text: 'One' }, { key: '2', text: 'Two' }]
    }
  };
  const diffMatch = UI.diffAnswerValues(
    matchQ,
    { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] },
    { pairs: [{ a: 'a', b: '2' }, { a: 'b', b: '2' }] }
  );
  assert.equal(diffMatch.same, false);
  assert.equal(diffMatch.rows[0].status, 'changed');
  assert.equal(diffMatch.rows[1].status, 'same');
});

/* =========================================================================
   9. REALISTIC EXAM SIMULATOR (#16)
   ========================================================================= */
test('buildExamSession filters by topic, shuffles MC options & match colB keys while preserving exact text mapping', () => {
  const bank = [];
  for (let i = 1; i <= 12; i++) {
    bank.push({
      questionId: `mc-${i}`,
      type: 'multiplechoice',
      sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31',
      question: `MC question ${i}`,
      options: ['Opt Alpha', 'Opt Beta', 'Opt Gamma', 'Opt Delta'],
      correctAnswers: ['Opt Gamma'],
      answer: 'Opt Gamma',
      answerStatus: 'verified'
    });
  }
  const matchQ = {
    questionId: 'm-1',
    type: 'match',
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31',
    question: 'Ghép chuẩn khung hình',
    answerStatus: 'verified',
    answer: 'NTSC | 30 fps\nPAL | 25 fps\nSECAM | 24 fps',
    matchData: {
      colA: [
        { key: 'a', text: 'NTSC' },
        { key: 'b', text: 'PAL' },
        { key: 'c', text: 'SECAM' }
      ],
      colB: [
        { key: '1', text: '30 fps' },
        { key: '2', text: '25 fps' },
        { key: '3', text: '24 fps' }
      ],
      pairs: [
        { letter: 'a', num: '1', colA: 'NTSC', colB: '30 fps' },
        { letter: 'b', num: '2', colA: 'PAL', colB: '25 fps' },
        { letter: 'c', num: '3', colA: 'SECAM', colB: '24 fps' }
      ]
    }
  };
  const otherTopicQ = {
    questionId: 'other-1',
    type: 'multiplechoice',
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=45',
    question: 'Other topic',
    options: ['X', 'Y'],
    correctAnswers: ['X'],
    answer: 'X',
    answerStatus: 'verified'
  };

  const fullPool = [...bank, matchQ, otherTopicQ];
  const session = UI.buildExamSession(fullPool, { topicKey: 'learning2ne1.com:31', count: 10, durationSec: 300, passPct: 80, rng: makeDeterministicRng(7) });

  assert.equal(session.total, 10);
  assert.equal(session.durationSec, 300);
  assert.equal(session.passPct, 80);
  assert.ok(session.questions.every(q => q.questionId !== 'other-1'));

  // Ensure original options were not mutated
  assert.deepEqual(bank[0].options, ['Opt Alpha', 'Opt Beta', 'Opt Gamma', 'Opt Delta']);

  // Directly test match colB shuffling preserves exact text mapping across multiple seeds
  const matchSession = UI.buildExamSession([matchQ], { topicKey: '31', count: 1, rng: makeDeterministicRng(13) });
  const sm = matchSession.questions[0];
  assert.deepEqual(sm.matchData.colB.map(x => x.key), ['1', '2', '3']);
  for (const p of sm.matchData.pairs) {
    const colBItem = sm.matchData.colB.find(b => b.key === p.num);
    assert.ok(colBItem, 'pair num must point to a valid shuffled colB key');
    assert.equal(colBItem.text, p.colB, 'shuffled key must map back to exact original colB text');
  }

  // Grading against the remapped match keys passes 100%
  const perfectMatchAnswer = Object.fromEntries(sm.matchData.pairs.map(p => [p.letter, p.num]));
  const graded = UI.gradeExamSession(matchSession, { 0: perfectMatchAnswer });
  assert.equal(graded.correct, 1);
  assert.equal(graded.scorePct, 100);
  assert.equal(graded.passed, true);

  // Exam history summary
  UI.examHistory.clear();
  UI.examHistory.record({ topicKey: 'learning2ne1.com:31', correct: 8, total: 10, elapsedSec: 180 });
  UI.examHistory.record({ topicKey: 'learning2ne1.com:31', correct: 9, total: 10, elapsedSec: 160 });
  const summary = UI.examHistory.summarize();
  assert.equal(summary.totalAttempts, 2);
  assert.equal(summary.passedCount, 2);
  assert.equal(summary.passRatePct, 100);
  assert.equal(summary.bestScorePct, 90);
  assert.equal(summary.avgScorePct, 85);
  assert.equal(summary.streak, 2);
  assert.equal(summary.byTopic['learning2ne1.com:31'].attempts, 2);
});

/* =========================================================================
   10. FSRS / SM-2 SPACED REPETITION SCHEDULER (#17)
   ========================================================================= */
test('scheduleReview enforces SM-2/FSRS interval ordering, ease bounds, and lapses', () => {
  const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

  // New card across all 4 qualities
  const cAgain = UI.scheduleReview(null, 1, t0);
  const cHard = UI.scheduleReview(null, 2, t0);
  const cGood = UI.scheduleReview(null, 3, t0);
  const cEasy = UI.scheduleReview(null, 4, t0);

  assert.equal(cAgain.reps, 0);
  assert.equal(cAgain.lapses, 1);
  assert.ok(cAgain.dueAt > t0 && cAgain.dueAt < cHard.dueAt);
  assert.ok(cAgain.intervalDays < cHard.intervalDays);
  assert.ok(cHard.intervalDays < cGood.intervalDays);
  assert.ok(cGood.intervalDays < cEasy.intervalDays);
  assert.equal(cGood.intervalDays, 1);
  assert.equal(cEasy.intervalDays, 4);
  assert.ok(cEasy.ease > cGood.ease && cGood.ease > cHard.ease && cHard.ease > cAgain.ease);

  // Second Good review -> 6 days, third -> round(6 * 2.5) = 15 days
  const g2 = UI.scheduleReview(cGood, 3, t0 + 86400000);
  assert.equal(g2.reps, 2);
  assert.equal(g2.intervalDays, 6);
  const g3 = UI.scheduleReview(g2, 3, t0 + 7 * 86400000);
  assert.equal(g3.reps, 3);
  assert.equal(g3.intervalDays, 15);

  // Lapse on mature card resets reps and increments lapses, ease never drops below 1.3
  let low = g3;
  for (let i = 0; i < 10; i++) low = UI.scheduleReview(low, 1, t0);
  assert.equal(low.reps, 0);
  assert.equal(low.lapses, 10);
  assert.equal(low.ease, 1.3);
});

test('sortDueQuestions prioritizes overdue -> new -> future and filterMistakeNotebook isolates weak cards', () => {
  const now = Date.UTC(2026, 5, 10, 10, 0, 0);
  const q1 = { questionId: '1', question: 'Future card' };
  const q2 = { questionId: '2', question: 'New card' };
  const q3 = { questionId: '3', question: 'Slightly overdue' };
  const q4 = { questionId: '4', question: 'Very overdue mistake' };
  const Q = require('../extension/quiz-core.js');

  const cards = {
    [Q.keyOf(q1)]: { intervalDays: 10, ease: 2.6, reps: 3, lapses: 0, dueAt: now + 5 * 86400000 },
    [Q.keyOf(q3)]: { intervalDays: 2, ease: 2.5, reps: 1, lapses: 0, dueAt: now - 3600000 },
    [Q.keyOf(q4)]: { intervalDays: 0, ease: 1.8, reps: 0, lapses: 3, dueAt: now - 2 * 86400000 }
  };

  const sorted = UI.sortDueQuestions([q1, q2, q3, q4], cards, now);
  assert.deepEqual(sorted.map(q => q.questionId), ['4', '3', '2', '1']);

  const dueOnly = UI.sortDueQuestions([q1, q2, q3, q4], cards, now, { dueOnly: true, includeNew: false });
  assert.deepEqual(dueOnly.map(q => q.questionId), ['4', '3']);

  const mistakes = UI.filterMistakeNotebook([q1, q2, q3, q4], cards);
  assert.deepEqual(mistakes.map(q => q.questionId), ['4']);

  const stats = UI.getReviewStats([q1, q2, q3, q4], cards, now);
  assert.equal(stats.total, 4);
  assert.equal(stats.dueCount, 2);
  assert.equal(stats.newCount, 1);
  assert.equal(stats.masteredCount, 1);
  assert.equal(stats.mistakeCount, 1);
});

/* =========================================================================
   11. ANKI TSV EXPORTER & PRINTABLE A4 STUDY SHEET (#19)
   ========================================================================= */
test('exportAnkiTSV outputs clean 3-column UTF-8 TSV with sanitized tabs/newlines and tags', () => {
  const Q = require('../extension/quiz-core.js');
  const q1 = {
    questionId: '10',
    type: 'multiplechoice',
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31',
    learningBit: 'Tổng quan',
    question: 'Âm thanh\tcó tần số\nnghe được là bao nhiêu?',
    options: ['20 Hz - 20 kHz', '1 Hz - 10 Hz']
  };
  const q2 = {
    questionId: '11',
    type: 'fill',
    question: 'Đơn vị tốc độ bit là gì?',
    answer: 'bps',
    answerStatus: 'verified'
  };
  const drafts = {
    [Q.keyOf(q1)]: {
      value: { choices: ['20 Hz - 20 kHz'] },
      locked: true,
      verify: { reason: 'Theo slide 13 giáo trình', citation: '02. Dữ liệu tr.13' }
    }
  };

  const tsv = UI.exportAnkiTSV([q1, q2], drafts);
  const lines = tsv.split('\n');
  assert.equal(lines.length, 2);

  for (const line of lines) {
    const cols = line.split('\t');
    assert.equal(cols.length, 3, 'Each Anki TSV row must have exactly 3 tab-separated columns');
    assert.ok(cols[0].length > 0 && cols[1].length > 0 && cols[2].length > 0);
  }
  assert.ok(lines[0].includes('20 Hz - 20 kHz'));
  assert.ok(lines[0].includes('bit_31'));
  assert.ok(lines[0].includes('locked'));
  assert.ok(lines[0].includes('<br>'));
  assert.ok(lines[1].includes('bps'));

  const withHeader = UI.exportAnkiTSV([q1], drafts, { includeHeader: true });
  assert.ok(withHeader.startsWith('#separator:tab\n#html:true\n#tags column:3\n'));
});

test('buildPrintSheetHTML produces A4 print layout with hideAnswers exam mode and inline SVG waveforms', () => {
  const qWave = {
    questionId: '20',
    type: 'multiplechoice',
    question: 'Biểu diễn dòng bit 10110000101 theo mã đường Manchester?',
    options: ['Dạng sóng A', 'Dạng sóng B'],
    answer: 'Dạng sóng A',
    answerStatus: 'verified'
  };

  const htmlNormal = UI.buildPrintSheetHTML([qWave], {}, { hideAnswers: false });
  assert.ok(htmlNormal.includes('@page { size: A4;'));
  assert.ok(htmlNormal.includes('@media print'));
  assert.ok(htmlNormal.includes('qm-wave-svg'), 'Should embed inline SVG waveform for line-coding questions');
  assert.ok(!htmlNormal.includes('<section class="ps-key-page">'));
  assert.ok(htmlNormal.includes('data-ps-toggle'));
  assert.ok(htmlNormal.includes('data-ps-print'));
  assert.ok(htmlNormal.includes('data-ps-close'));
  assert.ok(!/\son[a-z]+\s*=/i.test(htmlNormal), 'Print sheet HTML must have zero inline event handlers for MV3 CSP');

  const htmlExam = UI.buildPrintSheetHTML([qWave], {}, { hideAnswers: true, answerKeyAtEnd: true });
  assert.ok(htmlExam.includes('ps-answer is-hidden'));
  assert.ok(htmlExam.includes('<section class="ps-key-page">'));
  assert.ok(htmlExam.includes('Bảng đáp án đối chiếu'));

  // Verify openPrintSheet binds MV3-safe listeners on popup window document
  const prevWin = globalThis.window;
  let clickListener = null;
  let printed = false;
  let closed = false;
  let toggled = false;
  const mockPopup = {
    print() { printed = true; },
    close() { closed = true; },
    document: {
      open() {},
      write() {},
      close() {},
      addEventListener(ev, fn) { if (ev === 'click') clickListener = fn; },
      querySelectorAll() { return [{ classList: { toggle(c) { if (c === 'is-hidden') toggled = !toggled; } } }]; }
    }
  };
  globalThis.window = { open: () => mockPopup };
  try {
    const res = UI.openPrintSheet([qWave], {}, { hideAnswers: false });
    assert.equal(res.win, mockPopup);
    assert.ok(typeof clickListener === 'function');
    clickListener({ target: { closest: sel => sel === '[data-ps-toggle]' } });
    clickListener({ target: { closest: sel => sel === '[data-ps-print]' } });
    clickListener({ target: { closest: sel => sel === '[data-ps-close]' } });
    assert.equal(toggled, true);
    assert.equal(printed, true);
    assert.equal(closed, true);
  } finally {
    globalThis.window = prevWin;
  }
});

test('browser-only UI entrypoints fail gracefully without throwing in headless Node.js', () => {
  assert.equal(UI.openLightbox('https://example.com/a.png'), null);
  assert.equal(UI.openSyllabusDrawer({ docs: [] }), null);
  assert.equal(UI.openAnalyticsModal(UI.computeAnalytics([])), null);
  assert.equal(UI.openDiffModal({ q: { question: 'Test' } }), null);
  assert.equal(UI.openShortcutsModal(), null);
  assert.equal(UI.openTriageModal({ items: [{ question: 'Test' }] }), null);
  const tp = UI.bindTablePreview(null, () => null);
  tp.hide();
  tp.destroy();
  const cp = UI.initCommandPalette(() => []);
  assert.equal(cp.isOpen(), false);
  cp.open();
  cp.close();
  cp.destroy();
});

/* =========================================================================
   13. v2.1.0 UI/UX HELPERS (#13, #15, #19, #22, #24, #26, #27)
   ========================================================================= */
test('formatAcademicText escapes HTML, converts superscripts, and wraps >=4-bit binary strings into 4-bit nibbles', () => {
  const out = UI.formatAcademicText('Đa thức x^5 + x^2 + 1 cho 2^n mức, BER < 10^-3 với chuỗi 101100001 và 0000 1111 <script>alert(1)</script>');
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(out.includes('x<sup>5</sup>'));
  assert.ok(out.includes('2<sup>n</sup>'));
  assert.ok(out.includes('10<sup>-3</sup>'));
  assert.ok(out.includes('<code class="qm-bits-chip">1011 0000 1</code>'));
  assert.ok(out.includes('<code class="qm-bits-chip">0000 1111</code>'));

  // Decimal powers of 10 like "1000 m" stay plain unless preceded by bit context
  const distOut = UI.formatAcademicText('Khoảng cách S_AB = 1000 m và tốc độ 10000 bps');
  assert.ok(!distOut.includes('qm-bits-chip'), 'Should not misclassify decimal 1000 m as binary');

  const bitCtxOut = UI.formatAcademicText('Biểu diễn chuỗi bit 1000 theo Unipolar');
  assert.ok(bitCtxOut.includes('<code class="qm-bits-chip">1000</code>'));
});

test('formatShortRelativeTime returns concise relative labels and exact HH:mm DD/MM/YYYY full timestamp', () => {
  const now = new Date(2026, 4, 15, 18, 30, 0).getTime();
  assert.equal(UI.formatShortRelativeTime(null, now).short, 'Ban đầu');
  assert.equal(UI.formatShortRelativeTime(new Date(now - 20 * 1000).toISOString(), now).short, 'Vừa xong');

  const r3m = UI.formatShortRelativeTime(new Date(now - 3 * 60 * 1000).toISOString(), now);
  assert.equal(r3m.short, '3p trước');
  assert.equal(r3m.full, '18:27 15/05/2026');

  const r10h = UI.formatShortRelativeTime(new Date(now - 10 * 3600 * 1000).toISOString(), now);
  assert.equal(r10h.short, '10g trước');
  assert.equal(r10h.full, '08:30 15/05/2026');

  const r5d = UI.formatShortRelativeTime(new Date(now - 5 * 86400 * 1000).toISOString(), now);
  assert.equal(r5d.short, '5ng trước');
});

test('display preferences engine manages fontSize, density, sidebarCollapsed, localStorage[qm_display], and DOM state', () => {
  const store = new Map();
  const prevLS = globalThis.localStorage;
  const prevDoc = globalThis.document;
  const layoutClasses = new Set();

  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  globalThis.document = {
    documentElement: { dataset: {} },
    querySelectorAll: () => [{
      classList: {
        toggle: (cls, force) => (force ? layoutClasses.add(cls) : layoutClasses.delete(cls))
      }
    }]
  };

  try {
    const events = [];
    const unsub = UI.display.subscribe(st => events.push(st));

    const init = UI.display.init();
    assert.deepEqual(init, {
      fontSize: 'md',
      density: 'comfortable',
      sidebarCollapsed: false,
      accent: 'cobalt',
      fontFamily: 'inter',
      colorblind: false,
      readingWidth: 'standard',
      recallBlur: false,
      motion: 'full'
    });
    assert.equal(document.documentElement.dataset.fontSize, 'md');
    assert.equal(document.documentElement.dataset.density, 'comfortable');
    assert.equal(document.documentElement.dataset.accent, 'cobalt');
    assert.equal(document.documentElement.dataset.motion, 'full');

    UI.display.setFontSize('lg');
    UI.display.setDensity('compact');
    UI.display.toggleSidebar();
    UI.display.setAccent('emerald');
    UI.display.setFontFamily('atkinson');
    UI.display.setColorblind(true);
    UI.display.setReadingWidth('two-col');
    UI.display.setRecallBlur(true);
    UI.display.setMotion('lite');
    assert.equal(document.documentElement.dataset.fontSize, 'lg');
    assert.equal(document.documentElement.dataset.density, 'compact');
    assert.equal(document.documentElement.dataset.sidebar, 'collapsed');
    assert.equal(document.documentElement.dataset.accent, 'emerald');
    assert.equal(document.documentElement.dataset.fontFamily, 'atkinson');
    assert.equal(document.documentElement.dataset.colorblind, 'true');
    assert.equal(document.documentElement.dataset.width, 'two-col');
    assert.equal(document.documentElement.dataset.recallBlur, 'true');
    assert.equal(document.documentElement.dataset.motion, 'lite');
    assert.ok(layoutClasses.has('is-sidebar-collapsed'));
    assert.ok(store.has('qm_display'));

    // Re-init reads saved preferences
    document.documentElement.dataset = {};
    const reloaded = UI.display.init();
    assert.deepEqual(reloaded, {
      fontSize: 'lg',
      density: 'compact',
      sidebarCollapsed: true,
      accent: 'emerald',
      fontFamily: 'atkinson',
      colorblind: true,
      readingWidth: 'two-col',
      recallBlur: true,
      motion: 'lite'
    });

    UI.display.setSidebarCollapsed(false);
    UI.display.toggleRecallBlur();
    assert.equal(UI.display.get().recallBlur, false);
    assert.ok(!layoutClasses.has('is-sidebar-collapsed'));

    // Invalid values fall back safely
    UI.display.setFontSize('xxl');
    UI.display.setDensity('ultra');
    UI.display.setAccent('neon');
    UI.display.setFontFamily('comic');
    UI.display.setReadingWidth('mega');
    UI.display.setMotion('turbo-3d');
    assert.equal(UI.display.get().fontSize, 'md');
    assert.equal(UI.display.get().density, 'comfortable');
    assert.equal(UI.display.get().accent, 'cobalt');
    assert.equal(UI.display.get().fontFamily, 'inter');
    assert.equal(UI.display.get().readingWidth, 'standard');
    assert.equal(UI.display.get().motion, 'full');

    unsub();
    assert.ok(events.length >= 4);
  } finally {
    globalThis.localStorage = prevLS;
    globalThis.document = prevDoc;
  }
});

test('showUndoToast invokes callback once on Ctrl+Z, ignores input focus, and auto-cleans after timeout', () => {
  const listeners = new Map();
  const timers = new Map();
  let nextTimerId = 1;
  const mockDoc = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: ev => listeners.delete(ev)
  };
  const mockSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const mockClearTimeout = id => timers.delete(id);

  let undoneCount = 0;
  const toast = UI.showUndoToast('Đã xóa câu hỏi', () => { undoneCount++; }, {
    document: mockDoc,
    setTimeout: mockSetTimeout,
    clearTimeout: mockClearTimeout,
    durationMs: 5000
  });
  assert.equal(toast.isActive(), true);
  assert.ok(listeners.has('keydown'));

  // Ignored when target is an INPUT
  listeners.get('keydown')({ key: 'z', ctrlKey: true, shiftKey: false, altKey: false, target: { tagName: 'INPUT' }, preventDefault() {} });
  assert.equal(undoneCount, 0);
  assert.equal(toast.isActive(), true);

  // Triggered on Ctrl+Z outside inputs
  let prevented = false;
  listeners.get('keydown')({ key: 'z', ctrlKey: true, shiftKey: false, altKey: false, target: { tagName: 'BODY' }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(undoneCount, 1);
  assert.equal(toast.isActive(), false);
  assert.equal(toast.wasUndone(), true);
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);

  // Auto-dismiss cleans up without calling onUndo
  let secondUndone = 0;
  const t2 = UI.showUndoToast('Đã chốt đáp án', () => { secondUndone++; }, {
    document: mockDoc,
    setTimeout: mockSetTimeout,
    clearTimeout: mockClearTimeout,
    durationMs: 4000
  });
  assert.equal(t2.isActive(), true);
  const [entry] = [...timers.values()];
  entry.fn();
  assert.equal(t2.isActive(), false);
  assert.equal(secondUndone, 0);
  assert.equal(listeners.size, 0);
});

test('createTriageController manages navigation, choice picking, and lock-and-advance state cleanly', async () => {
  const items = [
    { questionId: '1', type: 'multiplechoice', question: 'Q1', options: ['A1', 'B1', 'C1', 'D1'] },
    { questionId: '2', type: 'multiplechoice', question: 'Q2', options: ['A2', 'B2'] },
    { questionId: '3', type: 'fill', question: 'Q3' }
  ];
  const locked = [];
  const picked = [];

  const ctrl = UI.createTriageController({
    items,
    startIndex: 0,
    onLock: async q => { locked.push(q.questionId); },
    onPickChoice: async (q, opt) => { picked.push(`${q.questionId}:${opt}`); }
  });

  assert.equal(ctrl.size, 3);
  assert.equal(ctrl.current().questionId, '1');
  assert.equal(ctrl.getState().hasPrev, false);
  assert.equal(ctrl.getState().hasNext, true);

  await ctrl.pickChoice(2);
  assert.deepEqual(picked, ['1:C1']);

  const r1 = await ctrl.lockAndAdvance();
  assert.equal(r1.advanced, true);
  assert.equal(r1.done, false);
  assert.equal(ctrl.current().questionId, '2');

  ctrl.prev();
  assert.equal(ctrl.current().questionId, '1');
  ctrl.goTo(2);
  assert.equal(ctrl.current().questionId, '3');

  const rLast = await ctrl.lockAndAdvance();
  assert.equal(rLast.advanced, false);
  assert.equal(rLast.done, true);
  assert.deepEqual(locked, ['1', '3']);
  assert.equal(ctrl.getLockedCount(), 2);
});

test('renderCompactHeader outputs sortable columns (id|topic|type|status|conf) with aria-sort state', () => {
  const html = UI.renderCompactHeader({ sortKey: 'status', sortDir: 'asc' });
  for (const col of ['id', 'type', 'topic', 'status', 'conf']) {
    assert.ok(html.includes(`data-sort-col="${col}"`), `Missing sortable header column ${col}`);
  }
  assert.ok(html.includes('data-sort-col="status" aria-sort="ascending"'));
  assert.ok(html.includes('qm-sort-btn is-sorted'));

  const descHtml = UI.renderCompactHeader({ sortKey: 'conf', sortDir: 'desc' });
  assert.ok(descHtml.includes('data-sort-col="conf" aria-sort="descending"'));
});

test('style.css includes all v2.1.0 UI/UX selectors and balanced braces', () => {
  const css = fs.readFileSync(stylePath, 'utf8');
  const open = (css.match(/\{/g) || []).length;
  const close = (css.match(/\}/g) || []).length;
  assert.equal(open, close, 'CSS braces must stay strictly balanced');
  for (const selector of [
    '[data-font-size="sm"]',
    '[data-density="compact"]',
    '.is-sidebar-collapsed',
    '.kho-live-pill',
    '.kho-selects-grid',
    '.qm-header-menu',
    '.kho-progress-labeled',
    '.kho-opt-radio',
    '.kho-opt-check',
    '.kho-opt-key',
    '.btn-lock-subtle',
    '.kho-card-footer-unified',
    '.kho-more-menu',
    '.is-draft-quiet',
    '.qm-bits-chip',
    '.qm-match-pair-0',
    '.qm-img-smart-invert',
    '.kho-evidence-strip',
    '.qm-triage-shell',
    '.qm-bulk-bar',
    '.qm-filter-chips',
    '.qm-undo-toast',
    '.qm-pager-sticky',
    '.qm-table-preview',
    '.kho-empty-card',
    '[data-accent="emerald"]',
    '[data-font-family="atkinson"]',
    '[data-colorblind="true"]',
    '[data-width="two-col"]',
    '[data-recall-blur="true"]',
    '.qm-ai-dock',
    '.qm-split-handle',
    '.qm-triage-minimap',
    '.qm-keycap-grid',
    '.qm-mastery-grid',
    '.qm-mobile-bottom-nav',
    '.qm-projector-shell',
    '.qm-urgency-strip',
    '.qm-lab-tabs',
    '.qm-trap-phrase',
    '.qm-skeleton'
  ]) {
    assert.ok(css.includes(selector), `style.css missing expected v3.0.0 selector: ${selector}`);
  }
});

/* =========================================================================
   14. v3.0.0 ICONS, SEARCH DSL, AI DOCK, RESIZE, EXPORTERS & MODALS
   ========================================================================= */
test('icon() returns crisp 1.75px SVG for all 22 required names and empty string for unknown', () => {
  const required = [
    'search', 'sliders', 'tools', 'chevron-down', 'arrow-left', 'arrow-right', 'arrow-up',
    'close', 'check', 'flag', 'pin', 'copy', 'sun', 'moon', 'book', 'lab', 'grid', 'list',
    'qr', 'expand', 'volume', 'sparkles'
  ];
  for (const name of required) {
    const svg = UI.icon(name, { size: 18 });
    assert.ok(svg.includes('<svg') && svg.includes('stroke-width="1.75"') && svg.includes(`qm-ico-${name}`), `Missing valid SVG icon for ${name}`);
  }
  assert.equal(UI.icon('nonexistent-icon'), '');
});

test('parseSearchQuery and matchesQueryDSL evaluate operators, negations, confidence, tags, and pinned', () => {
  const parsed = UI.parseSearchQuery('type:match topic:34 has:image conf:<80 tag:ontap pinned -locked "song cong" manchester');
  assert.equal(parsed.hasDSL, true);
  assert.deepEqual(parsed.filters.types, ['match']);
  assert.deepEqual(parsed.filters.topics, ['34']);
  assert.deepEqual(parsed.filters.has, ['image']);
  assert.deepEqual(parsed.filters.excludeStatuses, ['locked']);
  assert.deepEqual(parsed.filters.conf, { op: '<', value: 80 });
  assert.deepEqual(parsed.filters.tags, ['ontap']);
  assert.equal(parsed.filters.pinned, true);
  assert.deepEqual(parsed.phrases, ['song cong']);
  assert.deepEqual(parsed.terms, ['manchester']);

  const qMatch = {
    questionId: '77',
    type: 'match',
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=34',
    question: 'Ghép nối mã Manchester và truyền song công',
    images: ['https://learning2ne1.com/w.png']
  };
  const metaGood = {
    draft: { value: { pairs: [] }, locked: false, verify: { confidence: 65 } },
    tags: ['OnTap', 'Chuong3'],
    pinned: true
  };
  assert.equal(UI.matchesQueryDSL(qMatch, parsed, metaGood), true);

  // Fails when locked (because -locked)
  assert.equal(UI.matchesQueryDSL(qMatch, parsed, { ...metaGood, draft: { ...metaGood.draft, locked: true } }), false);
  // Fails when confidence >= 80
  assert.equal(UI.matchesQueryDSL(qMatch, parsed, { ...metaGood, draft: { value: {}, locked: false, verify: { confidence: 92 } } }), false);
  // Fails when has:trap required and meta.hasTrap is false
  assert.equal(UI.matchesQueryDSL(qMatch, 'has:trap', { hasTrap: false }), false);
  assert.equal(UI.matchesQueryDSL(qMatch, 'has:trap', { hasTrap: true }), true);
});

test('highlightQueryHtml highlights accent-folded terms without corrupting HTML tags or entities', () => {
  const html = 'Tín hiệu <code class="qm-bits-chip">1011 0000</code> và lượng tử hóa 2<sup>n</sup> &lt; 10';
  const out = UI.highlightQueryHtml(html, ['luong tu', 'tin hieu']);
  assert.ok(out.includes('<mark class="qm-hl">Tín hiệu</mark>'));
  assert.ok(out.includes('<mark class="qm-hl">lượng tử</mark>'));
  assert.ok(out.includes('<code class="qm-bits-chip">1011 0000</code>'), 'Existing HTML tags must remain intact');
  assert.ok(out.includes('2<sup>n</sup> &lt; 10'), 'Superscript tags and HTML entities must remain intact');
});

test('aiDock manages start, update, finish, and hide state transitions cleanly in headless Node', () => {
  const s1 = UI.aiDock.start({ title: 'Giải AI 10 câu', total: 10 });
  assert.equal(s1.visible, true);
  assert.equal(s1.total, 10);
  const s2 = UI.aiDock.update({ done: 4, speed: '12 câu/phút', etaSec: 30, label: 'Đang giải câu 5' });
  assert.equal(s2.done, 4);
  assert.equal(s2.etaSec, 30);
  const s3 = UI.aiDock.finish('Hoàn tất 10/10 câu');
  assert.equal(s3.finished, true);
  assert.equal(s3.summary, 'Hoàn tất 10/10 câu');
  UI.aiDock.hide();
  assert.equal(UI.aiDock.getState().visible, false);
});

test('makeResizableSplit clamps and persists split ratio and initMenuAutoClose closes open details on outside click', () => {
  const store = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  try {
    const fakeContainer = { style: { setProperty() {} } };
    const splitter = UI.makeResizableSplit(fakeContainer, null, 'qm_test_split', { mode: 'drawer', minPx: 320, maxPx: 700 });
    assert.equal(splitter.setSize(999), 700);
    assert.equal(store.get('qm_test_split'), '700');
    assert.equal(splitter.setSize(100), 320);
    assert.equal(fakeContainer.style.width, '320px');
  } finally {
    globalThis.localStorage = prevLS;
  }

  // Test initMenuAutoClose with mock document
  const listeners = new Map();
  const menu1 = { open: true };
  const menu2 = { open: true };
  const mockDoc = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: ev => listeners.delete(ev),
    querySelectorAll: () => [menu1, menu2]
  };
  const ac = UI.initMenuAutoClose(mockDoc);
  listeners.get('click')({ target: { closest: () => menu1 } });
  assert.equal(menu1.open, true);
  assert.equal(menu2.open, false);
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(menu1.open, false);
  ac.destroy();
  assert.equal(listeners.size, 0);
});

test('multi-platform exporters (Notion CSV, Quizlet, Markdown) and Custom Print options (A5, 2-col) work cleanly', () => {
  const Q = require('../extension/quiz-core.js');
  const q1 = {
    questionId: '42',
    type: 'multiplechoice',
    learningBit: 'Tổng quan',
    question: 'Tần số tai người "nghe được", đơn vị Hz?',
    options: ['20 Hz - 20 kHz', '1 Hz - 10 Hz'],
    images: ['https://learning2ne1.com/audio.png']
  };
  const drafts = {
    [Q.keyOf(q1)]: { value: { choices: ['20 Hz - 20 kHz'] }, locked: true, verify: { reason: 'Slide 13', citation: '02. Dữ liệu tr.13' } }
  };

  const csv = UI.exportNotionCSV([q1], drafts);
  assert.ok(csv.startsWith('ID,Topic,Type,Status,Question,Options,Answer,Explanation,Citation\n'));
  assert.ok(csv.includes('""nghe được""'), 'CSV must RFC 4180 escape double quotes');
  assert.ok(csv.includes('20 Hz - 20 kHz'));

  const quizlet = UI.exportQuizletText([q1], drafts);
  assert.ok(quizlet.includes('\t20 Hz - 20 kHz'));

  const md = UI.exportMarkdownStudy([q1], drafts);
  assert.ok(md.includes('## Câu 1.'));
  assert.ok(md.includes('![Hình minh họa 1](https://learning2ne1.com/audio.png)'), 'Markdown export must include question images');
  assert.ok(md.includes('**Đáp án (đã chốt):** 20 Hz - 20 kHz'));
  assert.ok(md.includes('> Giải thích: Slide 13'));

  const htmlA5 = UI.buildPrintSheetHTML([q1], drafts, { paperSize: 'A5', columns: 2, includeImages: false, includeExplanations: false });
  assert.ok(htmlA5.includes('@page { size: A5;'));
  assert.ok(htmlA5.includes('column-count: 2'));
  assert.ok(!htmlA5.includes('audio.png'));
  assert.ok(!htmlA5.includes('<div class="ps-explain'));

  assert.equal(UI.openPrintBuilderModal([q1], drafts), null);
  assert.equal(UI.openOnboardingModal(), null);
  assert.equal(UI.openChangelogModal('3.0.0'), null);
});

/* =========================================================================
   12. (v3.1.0) LOW-RAM MOTION ENGINE, VISUAL CRAFT & STRICT RAM AUDIT
   ========================================================================= */
function makeMiniClassList() {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach(c => set.add(c)),
    remove: (...cs) => cs.forEach(c => set.delete(c)),
    toggle: (c, force) => {
      const next = force !== undefined ? !!force : !set.has(c);
      if (next) set.add(c);
      else set.delete(c);
      return next;
    },
    contains: c => set.has(c),
    _set: set
  };
}

test('display.init auto-defaults motion to off when prefers-reduced-motion: reduce is active', () => {
  const prevLS = globalThis.localStorage;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.document = { documentElement: { dataset: {} }, querySelectorAll: () => [] };
  globalThis.window = { matchMedia: q => ({ matches: q.includes('prefers-reduced-motion') }) };
  try {
    const st = UI.display.init();
    assert.equal(st.motion, 'off');
    assert.equal(document.documentElement.dataset.motion, 'off');
    // Explicit user choice overrides reduced-motion default
    const stFull = UI.display.setMotion('full');
    assert.equal(stFull.motion, 'full');
  } finally {
    globalThis.localStorage = prevLS;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('theme.setWithTransition uses startViewTransition only in full motion mode and sets origin coords', () => {
  const prevDoc = globalThis.document;
  const prevLS = globalThis.localStorage;
  const cssProps = new Map();
  let vtCalls = 0;
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.document = {
    documentElement: {
      dataset: { motion: 'full', theme: 'light' },
      style: { setProperty: (k, v) => cssProps.set(k, v) }
    },
    startViewTransition(cb) {
      vtCalls++;
      cb();
    },
    querySelectorAll: () => []
  };
  try {
    const t1 = UI.theme.setWithTransition('dark', { clientX: 120.4, clientY: 48.7 });
    assert.equal(t1, 'dark');
    assert.equal(vtCalls, 1);
    assert.equal(cssProps.get('--qm-vt-x'), '120px');
    assert.equal(cssProps.get('--qm-vt-y'), '49px');

    // In lite mode, switches instantly without startViewTransition
    document.documentElement.dataset.motion = 'lite';
    const t2 = UI.theme.setWithTransition('sepia', { clientX: 30, clientY: 20 });
    assert.equal(t2, 'sepia');
    assert.equal(vtCalls, 1);
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLS;
  }
});

test('v3.1.0 one-shot helpers (animateSlide, pulseTarget, pulseKeycap, rollNumber, triggerSyncRipple) respect motion off', () => {
  const prevDoc = globalThis.document;
  globalThis.document = { documentElement: { dataset: { motion: 'full' } } };
  try {
    const makeEl = (text = '10') => ({
      textContent: text,
      offsetWidth: 100,
      classList: makeMiniClassList(),
      listeners: new Map(),
      addEventListener(ev, fn) { this.listeners.set(ev, fn); },
      removeEventListener(ev) { this.listeners.delete(ev); }
    });

    const el = makeEl('10');
    assert.equal(UI.animateSlide(el, 'next'), true);
    assert.ok(el.classList.contains('qm-slide-next'));
    el.listeners.get('animationend')?.();
    assert.ok(!el.classList.contains('qm-slide-next'));

    assert.equal(UI.animateSlide(el, 'prev'), true);
    assert.ok(el.classList.contains('qm-slide-prev'));
    el.listeners.get('animationend')?.();

    assert.equal(UI.pulseTarget(el), true);
    assert.ok(el.classList.contains('qm-pulse-target'));
    el.listeners.get('animationend')?.();

    assert.equal(UI.pulseKeycap(el), true);
    assert.ok(el.classList.contains('qm-key-pressed'));
    el.listeners.get('animationend')?.();

    assert.equal(UI.rollNumber(el, '10'), false);
    assert.equal(UI.rollNumber(el, '11'), true);
    assert.equal(el.textContent, '11');
    assert.ok(el.classList.contains('qm-roll-pop'));
    el.listeners.get('animationend')?.();

    assert.equal(UI.triggerSyncRipple(el), true);
    assert.ok(el.classList.contains('qm-sync-ripple'));
    el.listeners.get('animationend')?.();

    // Motion off disables animations while still updating rollNumber text
    document.documentElement.dataset.motion = 'off';
    assert.equal(UI.animateSlide(el, 'next'), false);
    assert.equal(UI.pulseTarget(el), false);
    assert.equal(UI.pulseKeycap(el), false);
    assert.equal(UI.triggerSyncRipple(el), false);
    assert.equal(UI.rollNumber(el, '12'), true);
    assert.equal(el.textContent, '12');
    assert.ok(!el.classList.contains('qm-roll-pop'));
  } finally {
    globalThis.document = prevDoc;
  }
});

test('attachSlidingPill, bindScrollRing, flipReorder, and computeBezierPath work and clean up cleanly', () => {
  // Sliding pill
  const containerListeners = new Map();
  let removedPill = false;
  const pillMock = {
    className: '',
    style: {},
    classList: makeMiniClassList(),
    setAttribute() {},
    remove() { removedPill = true; }
  };
  const activeTab = {
    offsetLeft: 84,
    offsetTop: 4,
    offsetWidth: 96,
    offsetHeight: 32,
    offsetParent: null
  };
  const container = {
    classList: makeMiniClassList(),
    ownerDocument: { createElement: () => pillMock, defaultView: null },
    prepend() {},
    querySelector: () => activeTab,
    addEventListener: (ev, fn) => containerListeners.set(ev, fn),
    removeEventListener: ev => containerListeners.delete(ev)
  };
  activeTab.offsetParent = container;

  const pillHandle = UI.attachSlidingPill(container, '.active');
  assert.equal(pillMock.style.width, '96px');
  assert.equal(pillMock.style.height, '32px');
  assert.equal(pillMock.style.transform, 'translate3d(84px, 4px, 0)');
  assert.ok(container.classList.contains('qm-has-slide-pill'));
  pillHandle.destroy();
  assert.equal(removedPill, true);
  assert.equal(containerListeners.size, 0);

  // Scroll progress ring
  const scrollListeners = new Map();
  const arcMock = { style: {} };
  let wrapRemoved = false;
  const scrollTarget = {
    scrollTop: 500,
    scrollHeight: 1500,
    clientHeight: 500,
    addEventListener: (ev, fn) => scrollListeners.set(ev, fn),
    removeEventListener: ev => scrollListeners.delete(ev)
  };
  const btnMock = {
    classList: makeMiniClassList(),
    style: { setProperty() {} },
    ownerDocument: {
      createElement: () => ({
        className: '',
        innerHTML: '',
        setAttribute() {},
        querySelector: () => arcMock,
        remove() { wrapRemoved = true; }
      })
    },
    appendChild() {}
  };
  const ringHandle = UI.bindScrollRing(btnMock, { scrollTarget, threshold: 200 });
  assert.equal(ringHandle.update(), 50);
  assert.equal(arcMock.style.strokeDashoffset, '50.00');
  assert.ok(btnMock.classList.contains('is-visible'));
  scrollTarget.scrollTop = 0;
  assert.equal(ringHandle.update(), 0);
  assert.ok(!btnMock.classList.contains('is-visible'));
  ringHandle.destroy();
  assert.equal(wrapRemoved, true);
  assert.equal(scrollListeners.size, 0);

  // FLIP reorder
  const prevDoc = globalThis.document;
  globalThis.document = { documentElement: { dataset: { motion: 'full' } } };
  try {
    let topA = 0;
    let topB = 40;
    const itemA = { style: {}, getBoundingClientRect: () => ({ left: 0, top: topA }), addEventListener() {} };
    const itemB = { style: {}, getBoundingClientRect: () => ({ left: 0, top: topB }), addEventListener() {} };
    const listEl = { children: [itemA, itemB], offsetHeight: 80 };
    const animated = UI.flipReorder(listEl, () => {
      topA = 40;
      topB = 0;
      listEl.children = [itemB, itemA];
    });
    assert.equal(animated, true);
    assert.ok(itemA.style.transition.includes('transform'));
  } finally {
    globalThis.document = prevDoc;
  }

  // Cubic Bezier math helper
  const pathStr = UI.computeBezierPath(100, 20, 220, 80);
  assert.ok(pathStr.startsWith('M 100.0 20.0 C '));
  assert.ok(pathStr.endsWith('220.0 80.0'));
});

test('illustration returns <1KB monochrome line-art SVGs and renderTotpRingSVG handles states', () => {
  for (const name of ['empty-search', 'welcome-totp', 'all-done', 'no-mistakes']) {
    const svg = UI.illustration(name);
    assert.ok(svg.startsWith('<svg '), `illustration(${name}) should return svg`);
    assert.ok(Buffer.byteLength(svg, 'utf8') < 1024, `illustration(${name}) must stay under 1 KB`);
    assert.ok(!/feTurbulence/i.test(svg), `illustration(${name}) must not use feTurbulence`);
    assert.ok(!/\sonclick\s*=/i.test(svg));
  }
  assert.equal(UI.illustration('non-existent'), '');

  // v3.3.0 Nordic Slate & Sapphire SVG & semantic color helpers
  const logo = UI.brandLogoSVG();
  assert.ok(logo.startsWith('<svg '));
  assert.ok(logo.includes('#2563EB'));
  assert.ok(logo.includes('#FFFFFF'));
  assert.ok(!/feTurbulence/i.test(logo));
  assert.ok(!/\sonclick\s*=/i.test(logo));

  const motif = UI.headerWaveMotifSVG();
  assert.ok(motif.includes('qm-header-wave-motif'));
  assert.ok(motif.includes('opacity="0.075"'));
  assert.ok(Buffer.byteLength(motif, 'utf8') < 400, `headerWaveMotifSVG must be < 400 bytes, got ${Buffer.byteLength(motif, 'utf8')}`);

  assert.equal(UI.typeColorClass('multiplechoice'), 'is-type-mc');
  assert.equal(UI.typeColorClass('mc'), 'is-type-mc');
  assert.equal(UI.typeColorClass('match'), 'is-type-match');
  assert.equal(UI.typeColorClass('matching'), 'is-type-match');
  assert.equal(UI.typeColorClass('sequences'), 'is-type-seq');
  assert.equal(UI.typeColorClass('sequence'), 'is-type-seq');
  assert.equal(UI.typeColorClass('fill'), 'is-type-fill');
  assert.equal(UI.typeColorClass({ type: 'match' }), 'is-type-match');

  assert.equal(UI.topicColorClass('learning2ne1.com:31'), 'is-topic-0');
  assert.equal(UI.topicColorClass('Tổng quan về truyền thông đa phương tiện'), 'is-topic-0');
  assert.equal(UI.topicColorClass('learning2ne1.com:34'), 'is-topic-1');
  assert.equal(UI.topicColorClass('XỬ LÝ DỮ LIỆU'), 'is-topic-1');
  assert.equal(UI.topicColorClass('learning2ne1.com:45'), 'is-topic-2');
  assert.equal(UI.topicColorClass('XỬ LÝ DỮ LIỆU BT'), 'is-topic-2');
  assert.match(UI.topicColorClass('Chủ đề tùy chọn bất kỳ'), /^is-topic-[012]$/);

  const okRing = UI.renderTotpRingSVG(22, 30);
  assert.ok(okRing.includes('qm-totp-ring-svg is-ok'));
  assert.ok(okRing.includes('22s'));
  assert.ok(okRing.includes('pathLength="100"'));

  const warnRing = UI.renderTotpRingSVG(8, 30);
  assert.ok(warnRing.includes('is-warn'));

  const expRing = UI.renderTotpRingSVG(4, 30);
  assert.ok(expRing.includes('is-expiring'));
  assert.ok(expRing.includes('4s'));
});

/* =========================================================================
   13. ANTI-SLOP & STRICT LOW-RAM PERFORMANCE AUDIT
   ========================================================================= */
test('ui-pro.js and style.css pass strict Low-RAM, CSP, brace-balance, and anti-slop audits', () => {
  const uiCode = fs.readFileSync(uiProPath, 'utf8');
  const cssCode = fs.readFileSync(stylePath, 'utf8');

  for (const [name, content] of [['ui-pro.js', uiCode], ['style.css', cssCode]]) {
    const dashes = content.match(/[\u2013\u2014]/g) || [];
    const emojis = content.match(/\p{Extended_Pictographic}/gu) || [];
    const inlineOnclick = content.match(/onclick\s*=/gi) || [];
    const turb = content.match(/feTurbulence/gi) || [];
    assert.equal(dashes.length, 0, `${name} contains forbidden em/en-dash`);
    assert.equal(emojis.length, 0, `${name} contains forbidden emoji/pictographic char`);
    assert.equal(inlineOnclick.length, 0, `${name} contains forbidden inline onclick`);
    assert.equal(turb.length, 0, `${name} contains forbidden feTurbulence filter`);
  }

  // Strict Low-RAM CSS checks
  assert.equal((cssCode.match(/will-change/gi) || []).length, 0, 'style.css must have ZERO will-change rules');
  assert.equal((cssCode.match(/qm-live-pulse/gi) || []).length, 0, 'style.css must not have idle infinite live-dot pulse');
  const openBraces = (cssCode.match(/\{/g) || []).length;
  const closeBraces = (cssCode.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, 'style.css braces must be balanced');

  const cardBlock = cssCode.match(/\.kho \.kho-card \{[\s\S]*?\}/);
  assert.ok(cardBlock, '.kho .kho-card rule must exist');
  assert.ok(!/content-visibility\s*:\s*auto/.test(cardBlock[0].replace(/\/\*[\s\S]*?\*\//g, '')), '.kho-card must NOT use content-visibility: auto (variable card heights make the page jump while scrolling)');
  assert.ok(cardBlock[0].includes('contain: layout style'), '.kho-card must use contain: layout style');
  assert.ok(!/backdrop-filter/i.test(cardBlock[0]), '.kho-card must never use backdrop-filter');
  assert.ok(cssCode.includes('[data-motion="lite"] .qm-modal-backdrop'), 'lite motion must disable modal backdrop-filter');
  assert.ok(cssCode.includes('[data-motion="off"] .qm-modal-backdrop'), 'off motion must disable modal backdrop-filter');

  // Strict Low-RAM JS checks
  assert.equal((uiCode.match(/requestAnimationFrame/g) || []).length, 0, 'ui-pro.js must have ZERO requestAnimationFrame loops');
  assert.equal((uiCode.match(/setInterval/g) || []).length, 0, 'ui-pro.js must have ZERO setInterval loops');
  assert.ok(uiCode.includes('loading="lazy" decoding="async"'), 'rendered triage images must use lazy async decoding');

  // v3.3.0 Nordic Slate & Sapphire palette + all 9 screenshot UI/UX bug fixes
  for (const token of [
    '#F1F5F9', '#F8FAFC', '#FFFFFF', '#E2E8F0', '#2563EB', '#059669', '#D97706', '#E11D48',
    '#0B0F19', '#0F172A', '#131B2E', '#FAF8F4',
    '--qm-wave-ink', '--qm-wave-accent', '--qm-wave-vermilion',
    '--qm-wave-matcha', '--qm-wave-ochre', '--qm-wave-grid', '--qm-wave-axis', '--qm-wave-label',
    '--qm-wave-badge-bg', '--qm-wave-badge-fg',
    '.qm-brand-hairline', '.qm-header-wave-motif', '.is-type-mc', '.is-type-match',
    '.is-type-seq', '.is-type-fill', '.qm-type-dot', '.qm-topic-dot', '.kho-topic-tag',
    '.qm-sv-anomaly', '.qm-sv-trap', '.qm-sv-math', '.qm-sv-img', '.qm-sv-pin', '.qm-sv-note',
    '.kho-btn-ghost-ref', '.kho-btn-ai-tint', '.kho-footer-sep',
    '.kho-index-stamp', '.kho-opt-picked-tag', '.ai-seq-num', '.kho-prog-ticks',
    '.qm-bits-chip', '.qm-trap-mark', '.qm-math-token', '.kho-panel-dot',
    '.docs-chapter-stripe', '.qm-exam-folio-bar'
  ]) {
    assert.ok(cssCode.includes(token), `style.css missing v3.3.0 Nordic token/selector: ${token}`);
  }

  // Zero muddy beige and zero red wavy spellcheck underline
  assert.equal((cssCode.match(/#ECE6DA/gi) || []).length, 0, 'style.css must not contain muddy beige #ECE6DA');
  assert.equal((cssCode.match(/underline\s+wavy/gi) || []).length, 0, 'style.css must not use red wavy spellcheck underline');
  assert.ok(cssCode.includes('.kho-item > span:first-child'), 'Bug A: sidebar dot gap flex wrapper required');
  assert.ok(cssCode.includes('.kho-selects-grid > label:first-child'), 'Bug C: full-width Chủ đề select required');
  assert.ok(cssCode.includes('.kho-panel > summary'), 'Bug B: single-line accordion summary required');

  // v3.2.1/v3.3.0 regression: .ai-seq li must not duplicate ::before counter alongside .ai-seq-num and must keep single-row grid
  assert.ok(!/\.ai-seq li::before\s*\{/.test(cssCode), '.ai-seq li::before must be guarded against .ai-seq-num duplication');
  assert.ok(cssCode.includes('.ai-seq li:not(:has(.ai-seq-num))::before'), 'legacy fallback counter must be guarded with :not(:has(.ai-seq-num))');
  const seqLiBlock = cssCode.match(/\.ai-seq li \{[\s\S]*?\}/);
  assert.ok(seqLiBlock && seqLiBlock[0].includes('grid-template-columns: 20px 26px minmax(0, 1fr) 30px 30px'), '.ai-seq li must use exact 5-column single-row grid');
  const seqNumBlock = cssCode.match(/\.ai-seq \.ai-seq-num \{[\s\S]*?\}/);
  assert.ok(seqNumBlock && seqNumBlock[0].includes('width: 24px') && seqNumBlock[0].includes('flex: 0 0 24px'), '.ai-seq-num must stay fixed 24x24 square');
  assert.ok(cssCode.includes('.qm-find-bar') && cssCode.includes('.kho-card.is-find-current'), 'style.css must include non-blocking Ctrl+F Find Bar styles');
});

test('v3.3.5 rankQuickFinderHits searches 500 questions in <15ms with #ID, accent-free stem, answer match, and type/locked filtering', () => {
  const bank = [];
  for (let i = 1; i <= 497; i++) {
    bank.push({
      questionId: String(2000 + i),
      type: i % 4 === 0 ? 'match' : i % 4 === 1 ? 'multiplechoice' : i % 4 === 2 ? 'sequences' : 'fill',
      question: `Câu hỏi ôn tập truyền thông số mẫu số ${i} về tín hiệu`,
      options: ['Đáp án 1', 'Đáp án 2'],
      answer: 'Đáp án 1'
    });
  }
  bank.push(
    { questionId: '9065', type: 'sequences', question: 'Sắp xếp kiến trúc hệ thống hội nghị truyền hình Video Conference', sequenceItems: ['Yêu cầu', 'Codec H.264', 'TCP/UDP'], answer: '1. Yêu cầu -> 2. Codec H.264 -> 3. TCP/UDP' },
    { questionId: '8812', type: 'multiplechoice', question: 'Mã đường truyền nào có chuyển mức giữa chu kỳ bit?', options: ['NRZ-L', 'Mã đường Manchester', 'AMI', 'HDB3'], answer: 'Mã đường Manchester' },
    { questionId: '8813', type: 'fill', question: 'Tần số lấy mẫu chuẩn của đĩa CD Audio là bao nhiêu Hz?', answer: '44100' }
  );
  const idx = UI.createSearchIndex(bank, {
    extraText: q => [q.questionId ? '#' + q.questionId : '', q.answer || ''].join(' ')
  });
  const getAns = q => ({ text: q.answer || '', locked: q.questionId === '8812' || q.questionId === '9065', hasDraft: Boolean(q.answer) });

  // 1) Exact #ID lookup ranks #9065 first
  const idRes = UI.rankQuickFinderHits(bank, '#9065', { searchIndex: idx, getAnswer: getAns });
  assert.equal(idRes.hits[0]?.q.questionId, '9065');
  assert.ok(idRes.elapsedMs < 15, `Quick Finder search must be <15ms, got ${idRes.elapsedMs}ms`);

  // 2) Accent-free Vietnamese phrase matches answer & stem cleanly
  const ansRes = UI.rankQuickFinderHits(bank, 'ma duong manchester', { searchIndex: idx, getAnswer: getAns });
  assert.equal(ansRes.hits[0]?.q.questionId, '8812');
  assert.equal(ansRes.hits[0]?.locked, true);

  // 3) Locked-only filter restricts hits to locked questions
  const lockedRes = UI.rankQuickFinderHits(bank, '', { searchIndex: idx, getAnswer: getAns, filterType: 'locked' });
  assert.equal(lockedRes.total, 2);

  // 4) Type filter restricts hits to sequences
  const seqRes = UI.rankQuickFinderHits(bank, 'video conference', { searchIndex: idx, getAnswer: getAns, filterType: 'sequences' });
  assert.equal(seqRes.total, 1);
  assert.equal(seqRes.hits[0]?.q.questionId, '9065');
});

test('v3.3.9 exportMarkdownStudy and parseMarkdownQuestions round-trip all 4 types with URL, base64, reference, and HTML <img> images while blocking unsafe SVG/JS URLs', () => {
  const Q = require('../extension/quiz-core.js');
  const pngDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const qMc = {
    questionId: '9101',
    type: 'multiplechoice',
    learningBit: 'XỬ LÝ DỮ LIỆU (BT)',
    question: 'Quan sát dạng sóng mã đường sau và chọn chuỗi bit đúng:',
    options: ['10110010', '01001101', '11001010', '00110101'],
    images: ['https://learning2ne1.com/waves/manchester_1.png', pngDataUri],
    imageUrl: 'https://learning2ne1.com/waves/manchester_1.png'
  };
  const qMatch = {
    questionId: '9102',
    type: 'match',
    learningBit: 'Tổng quan',
    question: 'Ghép chuẩn nén với loại dữ liệu:',
    matchData: {
      colA: [{ key: 'A', text: 'JPEG' }, { key: 'B', text: 'MP3' }],
      colB: [{ key: '1', text: 'Âm thanh' }, { key: '2', text: 'Ảnh tĩnh' }]
    },
    images: ['https://learning2ne1.com/media/match_fig.jpg']
  };
  const qSeq = {
    questionId: '9103',
    type: 'sequences',
    learningBit: 'XỬ LÝ DỮ LIỆU',
    question: 'Sắp xếp quy trình PCM:',
    sequenceItems: ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa']
  };
  const qFill = {
    questionId: '9104',
    type: 'fill',
    learningBit: 'XỬ LÝ DỮ LIỆU (BT)',
    question: 'Tần số lấy mẫu chuẩn CD Audio (Hz):',
    blankCount: 1,
    images: [pngDataUri]
  };
  const drafts = {
    [Q.keyOf(qMc)]: { value: { choices: ['10110010'] }, locked: true, proofReason: 'Chuyển mức lên giữa bit là 1' },
    [Q.keyOf(qMatch)]: { value: { pairs: [{ a: 'A', b: '2' }, { a: 'B', b: '1' }] }, locked: false },
    [Q.keyOf(qSeq)]: { value: { order: ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa'] }, locked: true },
    [Q.keyOf(qFill)]: { value: { blanks: ['44100'] }, locked: true }
  };

  const md = UI.exportMarkdownStudy([qMc, qMatch, qSeq, qFill], drafts);
  assert.ok(md.includes('![Hình minh họa 1](https://learning2ne1.com/waves/manchester_1.png)'));
  assert.ok(md.includes(`![Hình minh họa 2](${pngDataUri})`));
  assert.ok(md.includes('  - 1. Lấy mẫu'));

  const parsed = UI.parseMarkdownQuestions(md, { keyOf: Q.keyOf });
  assert.equal(parsed.stats.total, 4);
  assert.equal(parsed.stats.withImages, 3);
  assert.equal(parsed.stats.totalImages, 4);
  assert.equal(parsed.stats.withAnswers, 4);
  assert.equal(parsed.stats.locked, 3);

  const pMc = parsed.questions[0];
  assert.deepEqual(pMc.images, ['https://learning2ne1.com/waves/manchester_1.png', pngDataUri]);
  assert.equal(pMc.imageUrl, 'https://learning2ne1.com/waves/manchester_1.png');
  assert.deepEqual(parsed.drafts[Q.keyOf(pMc)].value.choices, ['10110010']);
  assert.equal(parsed.drafts[Q.keyOf(pMc)].locked, true);
  assert.equal(parsed.drafts[Q.keyOf(pMc)].proofReason, 'Chuyển mức lên giữa bit là 1');

  const pMatch = parsed.questions[1];
  assert.equal(pMatch.type, 'match');
  assert.deepEqual(pMatch.images, ['https://learning2ne1.com/media/match_fig.jpg']);
  assert.deepEqual(parsed.drafts[Q.keyOf(pMatch)].value.pairs, [{ a: 'A', b: '2' }, { a: 'B', b: '1' }]);

  const pSeq = parsed.questions[2];
  assert.equal(pSeq.type, 'sequences');
  assert.deepEqual(pSeq.sequenceItems, ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa']);
  assert.deepEqual(parsed.drafts[Q.keyOf(pSeq)].value.order, ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa']);

  const pFill = parsed.questions[3];
  assert.equal(pFill.type, 'fill');
  assert.deepEqual(pFill.images, [pngDataUri]);
  assert.deepEqual(parsed.drafts[Q.keyOf(pFill)].value.blanks, ['44100']);

  // Also parse custom Markdown with HTML <img>, reference image ![alt][ref], checkbox [x], and block unsafe SVG/javascript URLs
  const customMd = [
    '## Câu 1: Ảnh nào đúng với định lý lấy mẫu?',
    '<img src="https://cdn.example.com/nyquist.webp" alt="Nyquist">',
    '![Sơ đồ][fig1]',
    '![XSS](data:image/svg+xml;base64,PHN2Zy8+)',
    '![Bad](javascript:alert(1))',
    '- [x] A. fs >= 2 * fmax',
    '- [ ] B. fs = fmax',
    '',
    '[fig1]: https://cdn.example.com/diagram.png'
  ].join('\n');
  const parsedCustom = UI.parseMarkdownQuestions(customMd, { keyOf: Q.keyOf });
  assert.equal(parsedCustom.questions.length, 1);
  assert.deepEqual(parsedCustom.questions[0].images, ['https://cdn.example.com/nyquist.webp', 'https://cdn.example.com/diagram.png']);
  assert.deepEqual(parsedCustom.drafts[Q.keyOf(parsedCustom.questions[0])].value.choices, ['fs >= 2 * fmax']);
});
