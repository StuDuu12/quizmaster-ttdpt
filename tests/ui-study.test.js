const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const studyPath = path.join(__dirname, '../extension/ui-study.js');
const Study = require(studyPath);
const UI = require('../extension/ui-pro.js');
const Q = require('../extension/quiz-core.js');

function makeRng(seed = 99) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('renderPassDonutSVG draws donut ring with explicit 80% pass threshold tick mark and pass/fail semantics', () => {
  const passSvg = Study.renderPassDonutSVG(90, 80);
  assert.ok(passSvg.includes('<svg'));
  assert.ok(passSvg.includes('qm-donut-threshold'));
  assert.ok(passSvg.includes('90%'));
  assert.ok(passSvg.includes('Đạt (&gt;= 80%)'));

  const failSvg = Study.renderPassDonutSVG(60, 80);
  assert.ok(failSvg.includes('60%'));
  assert.ok(failSvg.includes('Chưa đạt (80%)'));
});

test('renderSparklineSVG renders dashed 80% threshold line, polyline, and empty fallback', () => {
  const empty = Study.renderSparklineSVG([], 80);
  assert.ok(empty.includes('Chưa có lịch sử lượt thi'));
  assert.ok(empty.includes('qm-spark-threshold'));

  const trend = Study.renderSparklineSVG([50, 70, 80, 90, 100], 80);
  assert.ok(trend.includes('<polyline'));
  assert.ok(trend.includes('80%'));
  assert.ok(trend.includes('Lượt 5: 100%'));
});

test('renderBreakdownBarsHTML computes percentages and renders pass/warn/fail bars', () => {
  const html = Study.renderBreakdownBarsHTML([
    { label: 'Chủ đề 1', correct: 9, total: 10 },
    { label: 'Chủ đề 2', correct: 6, total: 10 },
    { label: 'Chủ đề 3', correct: 3, total: 10 }
  ]);
  assert.ok(html.includes('9/10 (90%)'));
  assert.ok(html.includes('is-pass'));
  assert.ok(html.includes('is-warn'));
  assert.ok(html.includes('is-fail'));
});

test('renderAnalyticsDashboardSVG renders 3-topic stacked SVG bars, Readiness Gauge, and Weak-Spot Heatmap', () => {
  const qs = [
    { questionId: '1', type: 'multiplechoice', question: 'Q1', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31', options: ['A'] },
    { questionId: '2', type: 'match', question: 'Q2', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=34' },
    { questionId: '3', type: 'fill', question: 'Q3', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=45' }
  ];
  const drafts = {
    [Q.keyOf(qs[0])]: { value: { choices: ['A'] }, locked: true, verify: { verdict: 'agree', confidence: 95 } },
    [Q.keyOf(qs[1])]: { value: { pairs: [] }, locked: false, verify: { verdict: 'disagree', confidence: 80 } }
  };
  const stats = UI.computeAnalytics(qs, drafts, { 'learning2ne1.com:31': 'Tổng quan', 'learning2ne1.com:34': 'Dữ liệu', 'learning2ne1.com:45': 'Xử lý BT' });
  const readiness = Study.computeReadinessScore(stats);
  assert.ok(readiness.score >= 0 && readiness.score <= 100);

  const html = Study.renderAnalyticsDashboardSVG(stats);
  assert.ok(html.includes('qm-ana-stacked-svg'));
  assert.ok(html.includes('qm-readiness-gauge-svg'));
  assert.ok(html.includes('qm-weakspot-heatmap'));
  assert.ok(html.includes('Tổng quan'));
});

test('renderConflictMatrixHTML produces 4-column comparison matrix and word-level diff tokens', () => {
  const q = { questionId: '50', type: 'multiplechoice', question: 'Chọn phương án đúng?', options: ['Tín hiệu tương tự', 'Tín hiệu rời rạc'] };
  const html = Study.renderConflictMatrixHTML({
    q,
    draft: { value: { choices: ['Tín hiệu tương tự'] }, by: 'claude', locked: false },
    critic: { verdict: 'disagree', confidence: 92, suggested: { choices: ['Tín hiệu rời rạc'] }, reason: 'Sai khái niệm' },
    mathCheck: null,
    deduction: { provenFalse: { [Q.keyOf(q)]: [{ value: { choices: ['Tín hiệu tương tự'] } }] } }
  });
  assert.ok(html.includes('qm-conflict-matrix'));
  assert.ok(html.includes('1. Đáp án hiện tại'));
  assert.ok(html.includes('2. AI Phản biện'));
  assert.ok(html.includes('3. Công thức toán'));
  assert.ok(html.includes('4. Suy luận điểm %'));
  assert.ok(html.includes('qm-wdiff-add'));
  assert.ok(html.includes('qm-wdiff-del'));
});

test('renderMasteryGridHTML renders 417 clickable tiles covering all 5 mastery states', () => {
  const questions = [];
  const cards = {};
  const drafts = {};
  for (let i = 0; i < 417; i++) {
    const q = { questionId: String(i + 1), type: 'multiplechoice', question: `Câu hỏi ${i + 1}`, options: ['A', 'B'] };
    questions.push(q);
    const k = Q.keyOf(q);
    if (i < 100) {
      cards[k] = { reps: 3, intervalDays: 14, ease: 2.6, lapses: 0 };
      drafts[k] = { value: { choices: ['A'] }, locked: true };
    } else if (i < 200) {
      drafts[k] = { value: { choices: ['A'] }, locked: true };
    } else if (i < 250) {
      cards[k] = { reps: 0, intervalDays: 0, ease: 1.8, lapses: 2 };
      drafts[k] = { value: { choices: ['B'] }, locked: false };
    } else if (i < 350) {
      drafts[k] = { value: { choices: ['A'] }, locked: false };
    }
  }
  const html = Study.renderMasteryGridHTML(questions, cards, drafts);
  const tileMatches = html.match(/class="qm-mastery-tile /g) || [];
  assert.equal(tileMatches.length, 417);
  assert.ok(html.includes('is-mastered'));
  assert.ok(html.includes('is-learning'));
  assert.ok(html.includes('is-mistake'));
  assert.ok(html.includes('is-draft'));
  assert.ok(html.includes('is-unseen'));
  assert.ok(html.includes('data-jump-key='));
});

test('computeCountdownPlan calculates daily locked and FSRS review targets until exam date', () => {
  const now = Date.UTC(2026, 4, 1, 0, 0, 0);
  const plan = Study.computeCountdownPlan({
    examDateIso: '2026-05-11T00:00:00Z',
    totalQuestions: 417,
    lockedCount: 317,
    dueCount: 30,
    masteredCount: 217,
    nowMs: now
  });
  assert.equal(plan.daysLeft, 10);
  assert.equal(plan.remainingToLock, 100);
  assert.equal(plan.dailyLockTarget, 10);
  assert.ok(plan.dailyReviewTarget >= 20);
  assert.ok(plan.summary.includes('10 ngày'));

  const examDay = Study.computeCountdownPlan({
    examDateIso: '2026-05-01T00:00:00Z',
    totalQuestions: 417,
    lockedCount: 400,
    dueCount: 15,
    nowMs: now
  });
  assert.equal(examDay.daysLeft, 0);
  assert.equal(examDay.pace, 'exam-day');
});

test('createFlashcardSession, createClozeDrill, and createMatchSprint manage study drills accurately', () => {
  const qs = [
    { questionId: '1', type: 'multiplechoice', question: 'Đơn vị tần số?', options: ['Hz', 'dB'], answer: 'Hz', answerStatus: 'verified' },
    { questionId: '2', type: 'fill', question: 'Tính SQNR 8 bit', answer: '49.92', answerStatus: 'verified' },
    {
      questionId: '3',
      type: 'match',
      question: 'Ghép chuẩn video',
      answerStatus: 'verified',
      matchData: {
        colA: [{ key: 'a', text: 'NTSC' }, { key: 'b', text: 'PAL' }, { key: 'c', text: 'SECAM' }],
        colB: [{ key: '1', text: '30 fps' }, { key: '2', text: '25 fps' }, { key: '3', text: '24 fps' }],
        pairs: [
          { letter: 'a', num: '1', colA: 'NTSC', colB: '30 fps' },
          { letter: 'b', num: '2', colA: 'PAL', colB: '25 fps' },
          { letter: 'c', num: '3', colA: 'SECAM', colB: '24 fps' }
        ]
      }
    }
  ];

  // Flashcards
  const fc = Study.createFlashcardSession(qs, {});
  assert.equal(fc.size, 3);
  assert.equal(fc.isFlipped(), false);
  fc.flip();
  assert.equal(fc.isFlipped(), true);
  const cardHtml = Study.renderFlashcardHTML(fc.current(), true);
  assert.ok(cardHtml.includes('data-fc-rate="3"'));
  assert.ok(!/\sonclick\s*=/i.test(cardHtml));
  const rated = fc.rate(3);
  assert.equal(rated.advanced, true);
  assert.equal(fc.getStats().good, 1);

  // Cloze drill (handles comma vs dot)
  const cloze = Study.createClozeDrill([qs[1]], {});
  assert.equal(cloze.size, 1);
  const resOk = cloze.check('49,92');
  assert.equal(resOk.correct, true);
  assert.equal(cloze.getStats().accuracyPct, 100);

  // Match sprint
  const sprint = Study.createMatchSprint([qs[2]], {}, { pairCount: 3, rng: makeRng(5) });
  assert.equal(sprint.totalRounds, 1);
  const rd = sprint.getRound();
  assert.equal(rd.totalPairs, 3);
  const bad = sprint.tryPair(rd.left[0].id, rd.right.find(r => r.id !== rd.left[0].id).id);
  assert.equal(bad.matched, false);
  assert.equal(bad.mistakes, 1);
  for (const item of rd.left) {
    const ok = sprint.tryPair(item.id, item.id);
    assert.equal(ok.matched, true);
  }
  assert.equal(sprint.getRound().matchedCount, 3);
});

test('renderActivityHeatmapSVG, renderDailyGoalRingSVG, tts, and projector controller work cleanly in headless Node', () => {
  const now = Date.UTC(2026, 4, 30, 12, 0, 0);
  const hm = Study.renderActivityHeatmapSVG({ '2026-05-30': 15, '2026-05-29': 4 }, 30, { nowMs: now });
  assert.ok(hm.includes('<svg'));
  assert.equal((hm.match(/<rect /g) || []).length, 30);

  const ring = Study.renderDailyGoalRingSVG(12, 20);
  assert.ok(ring.includes('12/20'));

  assert.equal(Study.tts.isSupported(), false);
  assert.equal(Study.tts.speak('Xin chào').ok, false);
  Study.tts.stop();

  const proj = Study.createProjectorController({ items: [{ question: 'Q1' }, { question: 'Q2' }] });
  assert.equal(proj.getState().revealed, false);
  proj.reveal();
  assert.equal(proj.getState().revealed, true);
  proj.next();
  assert.equal(proj.getState().index, 1);
  assert.equal(proj.getState().revealed, false);
  assert.equal(Study.openProjectorModal({ items: [{ question: 'Q1' }] }), null);
});

test('v3.1.0 SVG visuals emit one-shot animation classes and 3D flashcard stage markup', () => {
  const donut = Study.renderPassDonutSVG(85, 80);
  assert.ok(donut.includes('class="qm-donut-arc"'));
  assert.ok(donut.includes('pathLength="100"'));
  assert.ok(donut.includes('#059669'));

  const donutFail = Study.renderPassDonutSVG(50, 80);
  assert.ok(donutFail.includes('#E11D48'));

  const spark = Study.renderSparklineSVG([60, 80, 95], 80);
  assert.ok(spark.includes('class="qm-spark-path"'));
  assert.ok(spark.includes('pathLength="100"'));
  assert.ok(spark.includes('#2563EB'));

  const goal = Study.renderDailyGoalRingSVG(15, 20);
  assert.ok(goal.includes('class="qm-donut-arc"'));
  assert.ok(goal.includes('#2563EB'));

  const stats = UI.computeAnalytics(
    [{ questionId: '1', type: 'multiplechoice', question: 'Q1', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31', options: ['A'] }],
    { 'id:1': { value: { choices: ['A'] }, locked: true } }
  );
  const dash = Study.renderAnalyticsDashboardSVG(stats);
  assert.ok(dash.includes('qm-ana-bar-grow'));
  assert.ok(dash.includes('qm-gauge-arc'));

  const fc = Study.createFlashcardSession([{ questionId: '9', type: 'multiplechoice', question: 'Hỏi?', options: ['A'], answer: 'A', answerStatus: 'verified' }], {});
  const frontHtml = Study.renderFlashcardHTML(fc.current(), false);
  assert.ok(frontHtml.includes('qm-fc-stage'));
  assert.ok(frontHtml.includes('qm-fc-inner'));
  assert.ok(frontHtml.includes('qm-fc-face qm-fc-front" aria-hidden="false"'));
  assert.ok(frontHtml.includes('qm-fc-face qm-fc-back" aria-hidden="true"'));
  assert.ok(frontHtml.includes('qm-fc-gleam'));

  const backHtml = Study.renderFlashcardHTML(fc.current(), true);
  assert.ok(backHtml.includes('qm-fc-face qm-fc-front" aria-hidden="true"'));
  assert.ok(backHtml.includes('qm-fc-face qm-fc-back" aria-hidden="false"'));
});

test('bindMasteryGridTooltip creates ONLY 1 shared tooltip node for 417 tiles and removes it on destroy', () => {
  const appended = [];
  const gridListeners = new Map();
  const winListeners = new Map();

  const mockDoc = {
    body: {
      appendChild(el) {
        el.parentNode = this;
        appended.push(el);
      }
    },
    defaultView: {
      innerWidth: 1280,
      addEventListener: (ev, fn) => winListeners.set(ev, fn),
      removeEventListener: ev => winListeners.delete(ev)
    },
    createElement(tag) {
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        className: '',
        innerHTML: '',
        hidden: true,
        offsetWidth: 220,
        offsetHeight: 48,
        dataset: {},
        style: {},
        parentNode: null,
        classList: {
          add: c => classes.add(c),
          remove: c => classes.delete(c),
          contains: c => classes.has(c)
        },
        setAttribute() {},
        remove() {
          const i = appended.indexOf(this);
          if (i >= 0) appended.splice(i, 1);
          this.parentNode = null;
        }
      };
    }
  };

  const makeTile = idx => {
    let titleAttr = `Câu ${idx + 1}: Nội dung <script>`;
    const tile = {
      dataset: { jumpKey: `id:${idx + 1}`, tileIdx: String(idx), tileStatus: idx % 2 === 0 ? 'mastered' : 'mistake' },
      closest: sel => (sel === '.qm-mastery-tile' ? tile : null),
      getAttribute: name => (name === 'title' ? titleAttr : `Câu ${idx + 1}`),
      removeAttribute: name => { if (name === 'title') titleAttr = null; },
      getBoundingClientRect: () => ({ left: 100 + (idx % 20) * 18, top: 200, bottom: 214, width: 14, height: 14 })
    };
    return tile;
  };

  const gridEl = {
    ownerDocument: mockDoc,
    contains: () => true,
    addEventListener: (ev, fn) => gridListeners.set(ev, fn),
    removeEventListener: ev => gridListeners.delete(ev)
  };

  const handle = Study.bindMasteryGridTooltip(gridEl, (key, idx) => ({
    title: `Câu ${idx + 1}`,
    subtitle: `Mã ${key}`,
    badge: `#${idx + 1}`
  }));

  // Simulate hovering across 50 different tiles out of 417
  for (let i = 0; i < 50; i++) {
    gridListeners.get('mouseover')({ target: makeTile(i) });
  }
  assert.equal(appended.length, 1, 'Must create ONLY 1 shared tooltip node, never per-tile tooltips');
  assert.equal(appended[0].hidden, false);
  assert.ok(appended[0].innerHTML.includes('Câu 50'));
  assert.ok(appended[0].innerHTML.includes('#50'));
  assert.ok(appended[0].style.transform.startsWith('translate3d('));

  // Mouseout hides without removing node
  gridListeners.get('mouseout')({ target: makeTile(49), relatedTarget: null });
  assert.equal(appended[0].hidden, true);

  // Destroy removes the single tooltip node and all listeners
  handle.destroy();
  assert.equal(appended.length, 0);
  assert.equal(gridListeners.size, 0);
  assert.equal(winListeners.size, 0);
});

test('ui-study.js passes strict Low-RAM, CSP, and anti-slop hygiene checks', () => {
  const s = fs.readFileSync(studyPath, 'utf8');
  assert.equal((s.match(/[\u2013\u2014]/g) || []).length, 0);
  assert.equal((s.match(/\p{Extended_Pictographic}/gu) || []).length, 0);
  assert.equal((s.match(/onclick\s*=/gi) || []).length, 0);
  assert.equal((s.match(/feTurbulence/gi) || []).length, 0);
  assert.equal((s.match(/requestAnimationFrame/g) || []).length, 0);
  assert.equal((s.match(/setInterval/g) || []).length, 0);
});
