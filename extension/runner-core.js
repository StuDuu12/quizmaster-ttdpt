(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QuizRunner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'quizmaster_practice_runner';
  const PENDING_MAP_KEY = 'quizmaster_pending_attempts_map';
  const BRIDGE_SOURCE = 'quizmaster-ext-bridge';
  const WEB_SOURCE = 'quizmaster-web-runner';
  const DEFAULT_HOST = 'learning2ne1.com';
  const DEFAULT_COURSE_ID = '8';
  const ALLOWED_HOSTS = ['learning2ne1.com', 'test.learning2ne1.com'];
  const MAX_PENDING_AGE_MS = 30 * 60 * 1000;
  const MAX_LOGS_PER_TOPIC = 20;
  const MAX_SCORE_HISTORY = 12;

  const DEFAULT_TOPICS = Object.freeze([
    Object.freeze({ bitId: '31', courseId: '8', title: 'Tổng quan', poolSize: 260 }),
    Object.freeze({ bitId: '34', courseId: '8', title: 'XỬ LÝ DỮ LIỆU', poolSize: 87 }),
    Object.freeze({ bitId: '45', courseId: '8', title: 'XỬ LÝ DỮ LIỆU (BT)', poolSize: 70 })
  ]);

  const PHASE_META = Object.freeze({
    idle: { label: 'Chờ chạy', tone: 'neutral' },
    opening: { label: 'Đang mở đề', tone: 'info' },
    filling: { label: 'Đang điền theo Kho', tone: 'info' },
    ready_review: { label: 'Sẵn sàng nộp bài', tone: 'ready' },
    submitting: { label: 'Sắp tự nộp bài', tone: 'ready' },
    scored: { label: 'Đã ghi nhận điểm', tone: 'ok' },
    advancing: { label: 'Đang sang lượt mới', tone: 'info' },
    paused: { label: 'Đang tạm dừng', tone: 'warn' },
    locked_guard: { label: 'Dừng bảo vệ khóa 12h', tone: 'danger' },
    lms_locked: { label: 'Hệ thống LMS đã khóa', tone: 'danger' },
    completed: { label: 'Đã chốt 100% topic', tone: 'ok' },
    login_required: { label: 'Cần đăng nhập LMS', tone: 'danger' },
    error: { label: 'Gặp lỗi cần kiểm tra', tone: 'danger' }
  });

  function sanitizeHost(host) {
    const clean = String(host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return ALLOWED_HOSTS.includes(clean) ? clean : DEFAULT_HOST;
  }

  function topicKeyFor(bitId, host = DEFAULT_HOST) {
    const bid = String(bitId || '').trim();
    if (!bid) return '';
    return `${sanitizeHost(host)}:${bid}`;
  }

  function topicPracticeUrl(topicOrBitId, host = DEFAULT_HOST, courseId = DEFAULT_COURSE_ID) {
    const safeHost = sanitizeHost(host);
    const bitId = typeof topicOrBitId === 'object' && topicOrBitId !== null
      ? String(topicOrBitId.bitId || '').trim()
      : String(topicOrBitId || '').trim();
    const cid = typeof topicOrBitId === 'object' && topicOrBitId !== null && topicOrBitId.courseId
      ? String(topicOrBitId.courseId).trim()
      : String(courseId || DEFAULT_COURSE_ID).trim();
    return `https://${safeHost}/view/luyentap.php?id_khoa_hoc=${encodeURIComponent(cid)}&id_learning_bit_khoa_hoc=${encodeURIComponent(bitId)}&mode=BASIC`;
  }

  function topicCourseUrl(courseId = DEFAULT_COURSE_ID, host = DEFAULT_HOST) {
    const safeHost = sanitizeHost(host);
    const cid = String(courseId || DEFAULT_COURSE_ID).trim();
    return `https://${safeHost}/view/chude_${encodeURIComponent(cid)}.html`;
  }

  function detectLmsLockoutMessage(urlStr = '', bodyText = '', questionCount = 0) {
    if (Number(questionCount) > 0) return '';
    const text = String(bodyText || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const pat = /(?:đã bị khóa|đang bị khóa|bị khóa\s*\d*\s*(?:giờ|tiếng|phút)?|tạm khóa|khóa luyện tập|hết lượt luyện tập|quá số lần làm bài|chờ\s*\d+\s*(?:giờ|tiếng|phút)\s*(?:để|nữa|sau)?|vui lòng quay lại sau\s*\d*)/i;
    const m = text.match(pat);
    if (!m) return '';
    const idx = m.index || 0;
    const start = Math.max(0, idx - 30);
    const end = Math.min(text.length, idx + m[0].length + 70);
    return text.slice(start, end).trim();
  }

  function classifyPageKind(urlStr, bodyText = '', questionCount = 0) {
    const rawUrl = String(urlStr || '').trim();
    const text = String(bodyText || '');
    if (!rawUrl) return 'idle';
    let pathname = '';
    try {
      const u = new URL(rawUrl);
      pathname = (u.pathname || '').toLowerCase();
    } catch {
      pathname = rawUrl.toLowerCase();
    }
    if (/dangnhap|login|signin|auth/i.test(pathname)) return 'login';
    if (/(?:đăng nhập tài khoản|vui lòng đăng nhập|quên mật khẩu)/i.test(text) && !/luyentap\.php/i.test(pathname)) {
      return 'login';
    }
    if (/luyentap\.php$/i.test(pathname) || pathname.includes('/luyentap.php')) {
      if (Number(questionCount) === 0 && detectLmsLockoutMessage(rawUrl, text, 0)) return 'lms_locked';
      return 'practice';
    }
    if (/score_luyen_tap|show_score/i.test(pathname)) return 'score';
    if (/chude_\d+|luyen_tap_learning_bit/i.test(pathname)) return 'course';
    return 'other';
  }

  function parseUrlInfo(urlStr, bodyText = '', questionCount = 0) {
    if (!urlStr) {
      return { host: '', courseId: '', bitId: '', topicKey: '', pathname: '', pageKind: 'idle', lockMessage: '' };
    }
    const lockMessage = detectLmsLockoutMessage(urlStr, bodyText, questionCount);
    try {
      const u = new URL(String(urlStr));
      const host = u.hostname.toLowerCase();
      const bitId = u.searchParams.get('id_learning_bit_khoa_hoc') || '';
      const pathCourse = (u.pathname.match(/chude_(\d+)\.html/i) || [])[1] || '';
      const courseId = u.searchParams.get('id_khoa_hoc') || pathCourse || '';
      const topicKey = bitId ? `${host}:${bitId}` : '';
      return {
        host,
        courseId,
        bitId,
        topicKey,
        pathname: u.pathname,
        pageKind: classifyPageKind(u.href, bodyText, questionCount),
        lockMessage
      };
    } catch {
      return { host: '', courseId: '', bitId: '', topicKey: '', pathname: '', pageKind: classifyPageKind(urlStr, bodyText, questionCount), lockMessage };
    }
  }

  function summarizeQuestions(questions = []) {
    const list = Array.isArray(questions) ? questions : [];
    const summary = {
      total: list.length,
      filled: 0,
      green: 0,
      blue: 0,
      amber: 0,
      red: 0,
      none: 0,
      safeScoreEst: 0
    };
    for (const q of list) {
      if (!q || typeof q !== 'object') continue;
      if (q.filled) summary.filled++;
      const tier = q.tier || 'none';
      if (tier === 'green') summary.green++;
      else if (tier === 'blue') summary.blue++;
      else if (tier === 'amber') summary.amber++;
      else if (tier === 'red') summary.red++;
      else summary.none++;
    }
    if (summary.total > 0) {
      summary.safeScoreEst = Math.round(((summary.green + summary.blue) / summary.total) * 100);
    }
    return summary;
  }

  function createTopicState(spec, host = DEFAULT_HOST) {
    const safeHost = sanitizeHost(host);
    const bitId = String(spec?.bitId || '').trim();
    const courseId = String(spec?.courseId || DEFAULT_COURSE_ID).trim();
    return {
      bitId,
      courseId,
      topicKey: topicKeyFor(bitId, safeHost),
      title: String(spec?.title || `Chủ đề ${bitId}`),
      poolSize: Math.max(0, Number(spec?.poolSize) || 0),
      enabled: true,
      paused: false,
      pauseReason: '',
      tabId: null,
      windowId: null,
      url: '',
      pageKind: 'idle',
      phase: 'idle',
      statusText: 'Chưa chạy',
      attemptId: '',
      timerText: '',
      timeLimitSec: 0,
      fillProgress: { done: 0, total: 0 },
      questions: [],
      summary: summarizeQuestions([]),
      roundsCompleted: 0,
      lastScorePct: null,
      lastCorrect: null,
      lastTotal: null,
      lastNewlyLocked: 0,
      lastNewlyWrong: 0,
      totalNewlyLocked: 0,
      totalNewlyWrong: 0,
      scoreHistory: [],
      nextSubmitAt: 0,
      nextAdvanceAt: 0,
      targetQuestionKey: '',
      lastProbeSummary: '',
      lastUpdatedAt: '',
      logs: []
    };
  }

  function createDefaultState(opts = {}) {
    const host = sanitizeHost(opts.host || DEFAULT_HOST);
    const courseId = String(opts.courseId || DEFAULT_COURSE_ID).trim() || DEFAULT_COURSE_ID;
    const topics = {};
    const specs = Array.isArray(opts.topics) && opts.topics.length ? opts.topics : DEFAULT_TOPICS;
    for (const spec of specs) {
      const t = createTopicState({ ...spec, courseId: spec.courseId || courseId }, host);
      if (t.bitId) topics[t.bitId] = t;
    }
    return {
      version: 2,
      active: false,
      host,
      courseId,
      autoAdvanceAfterScore: opts.autoAdvanceAfterScore !== false,
      autoFillOnLoad: opts.autoFillOnLoad !== false,
      autoSubmit: opts.autoSubmit === true,
      autoSubmitDelaySec: clampSubmitDelaySec(opts.autoSubmitDelaySec ?? 3),
      probeMode: opts.probeMode === true,
      autoNextDelaySec: clampDelaySec(opts.autoNextDelaySec ?? 3),
      pauseOnLockoutDanger: opts.pauseOnLockoutDanger === true,
      pauseWhenAllLocked: opts.pauseWhenAllLocked !== false,
      updatedAt: '',
      topics
    };
  }

  function clampDelaySec(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 3;
    return Math.min(30, Math.max(1, Math.round(n)));
  }

  function clampSubmitDelaySec(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 3;
    return Math.min(30, Math.max(2, Math.round(n)));
  }

  function normalizeState(raw) {
    const base = createDefaultState({
      host: raw?.host || DEFAULT_HOST,
      courseId: raw?.courseId || DEFAULT_COURSE_ID
    });
    if (!raw || typeof raw !== 'object') return base;
    const rawVer = Number(raw.version) || 1;
    base.active = !!raw.active;
    base.autoAdvanceAfterScore = raw.autoAdvanceAfterScore !== false;
    base.autoFillOnLoad = raw.autoFillOnLoad !== false;
    base.autoSubmit = raw.autoSubmit === true;
    base.autoSubmitDelaySec = clampSubmitDelaySec(raw.autoSubmitDelaySec ?? 3);
    base.probeMode = raw.probeMode === true;
    base.autoNextDelaySec = clampDelaySec(raw.autoNextDelaySec ?? 3);
    // v2 migration: default off for local 2/3 heuristic so runner keeps running until LMS actually locks
    base.pauseOnLockoutDanger = rawVer < 2 ? false : raw.pauseOnLockoutDanger === true;
    base.pauseWhenAllLocked = raw.pauseWhenAllLocked !== false;
    base.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : '';

    const rawTopics = raw.topics && typeof raw.topics === 'object' ? raw.topics : {};
    for (const [bitId, defTopic] of Object.entries(base.topics)) {
      const saved = rawTopics[bitId];
      if (!saved || typeof saved !== 'object') continue;
      const questions = Array.isArray(saved.questions) ? saved.questions.slice(0, 30) : [];
      const migratedFromGuard = rawVer < 2 && saved.phase === 'locked_guard';
      base.topics[bitId] = {
        ...defTopic,
        ...saved,
        bitId,
        courseId: String(saved.courseId || defTopic.courseId),
        topicKey: topicKeyFor(bitId, base.host),
        title: String(saved.title || defTopic.title),
        poolSize: Math.max(0, Number(saved.poolSize ?? defTopic.poolSize) || 0),
        enabled: saved.enabled !== false,
        paused: migratedFromGuard ? false : !!saved.paused,
        pauseReason: migratedFromGuard ? '' : String(saved.pauseReason || ''),
        tabId: Number.isInteger(saved.tabId) ? saved.tabId : null,
        windowId: Number.isInteger(saved.windowId) ? saved.windowId : null,
        phase: migratedFromGuard ? 'idle' : (PHASE_META[saved.phase] ? saved.phase : 'idle'),
        statusText: migratedFromGuard ? 'Sẵn sàng chạy tiếp' : String(saved.statusText || defTopic.statusText),
        targetQuestionKey: typeof saved.targetQuestionKey === 'string' ? saved.targetQuestionKey : '',
        lastProbeSummary: typeof saved.lastProbeSummary === 'string' ? saved.lastProbeSummary : '',
        fillProgress: {
          done: Math.max(0, Number(saved.fillProgress?.done) || 0),
          total: Math.max(0, Number(saved.fillProgress?.total) || 0)
        },
        questions,
        summary: saved.summary && typeof saved.summary === 'object'
          ? { ...summarizeQuestions(questions), ...saved.summary }
          : summarizeQuestions(questions),
        roundsCompleted: Math.max(0, Number(saved.roundsCompleted) || 0),
        lastScorePct: Number.isFinite(Number(saved.lastScorePct)) && saved.lastScorePct !== null ? Number(saved.lastScorePct) : null,
        lastCorrect: Number.isFinite(Number(saved.lastCorrect)) && saved.lastCorrect !== null ? Number(saved.lastCorrect) : null,
        lastTotal: Number.isFinite(Number(saved.lastTotal)) && saved.lastTotal !== null ? Number(saved.lastTotal) : null,
        lastNewlyLocked: Math.max(0, Number(saved.lastNewlyLocked) || 0),
        lastNewlyWrong: Math.max(0, Number(saved.lastNewlyWrong) || 0),
        totalNewlyLocked: Math.max(0, Number(saved.totalNewlyLocked) || 0),
        totalNewlyWrong: Math.max(0, Number(saved.totalNewlyWrong) || 0),
        scoreHistory: Array.isArray(saved.scoreHistory) ? saved.scoreHistory.slice(-MAX_SCORE_HISTORY) : [],
        nextSubmitAt: Math.max(0, Number(saved.nextSubmitAt) || 0),
        nextAdvanceAt: Math.max(0, Number(saved.nextAdvanceAt) || 0),
        logs: Array.isArray(saved.logs) ? saved.logs.slice(-MAX_LOGS_PER_TOPIC) : []
      };
    }
    return base;
  }

  function appendTopicLog(logs, text, tone = 'info', nowDate = new Date()) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return Array.isArray(logs) ? logs.slice(-MAX_LOGS_PER_TOPIC) : [];
    const dt = nowDate instanceof Date ? nowDate : new Date(nowDate);
    const pad = n => String(n).padStart(2, '0');
    const time = `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
    const prev = Array.isArray(logs) ? logs : [];
    return [...prev, { time, text: cleanText, tone }].slice(-MAX_LOGS_PER_TOPIC);
  }

  function shouldGuardLockout(lockoutStatus, settings = {}) {
    if (settings.pauseOnLockoutDanger !== true) return { guard: false, reason: '' };
    const failCount = Number(lockoutStatus?.failCount) || 0;
    if (failCount >= 2) {
      return {
        guard: true,
        reason: `Báo động khóa LMS: đã dưới 20% ${failCount}/3 lượt liên tiếp. Đã tự dừng theo tùy chọn bảo vệ sớm.`
      };
    }
    return { guard: false, reason: '' };
  }

  function bitIdOfQuestion(q) {
    if (!q || typeof q !== 'object') return '';
    if (q.bitId) return String(q.bitId).trim();
    const u = String(q.sourceUrl || '');
    const m = u.match(/id_learning_bit_khoa_hoc=(\d+)/i);
    return m ? m[1] : '';
  }

  function computeTopicCoverage(allQuestions = [], answersMap = {}, bitId = '', deletedMap = {}, keyOfFn = null) {
    const targetBit = String(bitId || '').trim();
    const keyFn = typeof keyOfFn === 'function'
      ? keyOfFn
      : (q => (typeof QuizCore !== 'undefined' && QuizCore.keyOf ? QuizCore.keyOf(q) : String(q.questionId || q.question || '')));
    let total = 0;
    let locked = 0;
    let draft = 0;
    let missing = 0;
    for (const q of (Array.isArray(allQuestions) ? allQuestions : [])) {
      if (!q) continue;
      if (targetBit && bitIdOfQuestion(q) !== targetBit) continue;
      const k = keyFn(q);
      const keys = [k, ...(Array.isArray(q.mergedKeys) ? q.mergedKeys : [])];
      if (keys.some(id => deletedMap?.[id]?.deleted)) continue;
      total++;
      const ans = answersMap?.[k];
      const hasServer = !!(typeof QuizCore !== 'undefined' && QuizCore.answerValueOf && QuizCore.answerValueOf(q));
      if ((ans && !ans.deleted && ans.locked) || hasServer) {
        locked++;
      } else if (ans && !ans.deleted && ans.value) {
        draft++;
      } else {
        missing++;
      }
    }
    const pctLocked = total > 0 ? Math.round((locked / total) * 100) : 0;
    return { bitId: targetBit, total, locked, draft, missing, pctLocked };
  }

  function normalizePendingMap(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      byTopic: src.byTopic && typeof src.byTopic === 'object' ? { ...src.byTopic } : {},
      byAttemptId: src.byAttemptId && typeof src.byAttemptId === 'object' ? { ...src.byAttemptId } : {},
      byTab: src.byTab && typeof src.byTab === 'object' ? { ...src.byTab } : {}
    };
  }

  function isFreshPending(entry, nowMs = Date.now()) {
    if (!entry || !Array.isArray(entry.items) || !entry.items.length) return false;
    if (entry.recorded) return false;
    const ts = Date.parse(entry.at || '') || Number(entry.ts) || 0;
    if (!ts) return false;
    return (nowMs - ts) <= MAX_PENDING_AGE_MS;
  }

  function prunePendingMap(map, nowMs = Date.now()) {
    const clean = normalizePendingMap(map);
    const cutoff = nowMs - MAX_PENDING_AGE_MS;
    for (const bucketName of ['byTopic', 'byAttemptId', 'byTab']) {
      const bucket = clean[bucketName];
      for (const [k, v] of Object.entries(bucket)) {
        const ts = Date.parse(v?.at || '') || Number(v?.ts) || 0;
        if (!v || !ts || ts < cutoff) delete bucket[k];
      }
    }
    return clean;
  }

  function upsertPendingAttempt(currentMap, snap, tabId = null, nowMs = Date.now()) {
    const map = prunePendingMap(currentMap, nowMs);
    if (!snap || !Array.isArray(snap.items) || !snap.items.length) return map;
    const enriched = {
      ...snap,
      ts: Number(snap.ts) || Date.parse(snap.at || '') || nowMs,
      ...(Number.isInteger(tabId) ? { tabId } : {})
    };
    if (enriched.topicKey) map.byTopic[String(enriched.topicKey)] = enriched;
    if (enriched.attemptId) map.byAttemptId[String(enriched.attemptId)] = enriched;
    if (Number.isInteger(enriched.tabId)) map.byTab[String(enriched.tabId)] = enriched;
    return map;
  }

  function resolvePendingAttempt(currentMap, query = {}, nowMs = Date.now()) {
    const map = normalizePendingMap(currentMap);
    const attemptId = String(query?.attemptId || '').trim();
    const topicKey = String(query?.topicKey || '').trim();
    const tabId = Number.isInteger(query?.tabId) ? String(query.tabId) : '';

    if (attemptId && isFreshPending(map.byAttemptId[attemptId], nowMs)) {
      return map.byAttemptId[attemptId];
    }
    if (tabId && isFreshPending(map.byTab[tabId], nowMs)) {
      const byTab = map.byTab[tabId];
      if (!topicKey || !byTab.topicKey || byTab.topicKey === topicKey) return byTab;
    }
    if (topicKey && isFreshPending(map.byTopic[topicKey], nowMs)) {
      return map.byTopic[topicKey];
    }
    return null;
  }

  function markPendingAttemptRecorded(currentMap, snap, nowMs = Date.now()) {
    const map = prunePendingMap(currentMap, nowMs);
    if (!snap || typeof snap !== 'object') return map;
    const match = entry => {
      if (!entry) return false;
      if (snap.id && entry.id === snap.id) return true;
      if (snap.attemptId && entry.attemptId && String(entry.attemptId) === String(snap.attemptId)) return true;
      return false;
    };
    for (const bucketName of ['byTopic', 'byAttemptId', 'byTab']) {
      for (const [k, v] of Object.entries(map[bucketName])) {
        if (match(v)) map[bucketName][k] = { ...v, recorded: true };
      }
    }
    return map;
  }

  function findContinuePracticeAction(doc, bitId = '', fallbackUrl = '') {
    const targetBit = String(bitId || '').trim();
    if (doc && typeof doc.querySelectorAll === 'function') {
      const links = [...doc.querySelectorAll('a[href]')];
      let bestLink = null;
      let bestScore = -1;
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        if (!href) continue;
        const text = String(a.textContent || '').replace(/\s+/g, ' ').trim();
        let score = 0;
        const hasLuyentap = /luyentap\.php/i.test(href);
        const matchesBit = targetBit ? new RegExp(`id_learning_bit_khoa_hoc=${targetBit}(?:&|$)`).test(href) : false;
        if (hasLuyentap) score += 20;
        if (matchesBit) score += 40;
        if (/tiếp tục luyện tập/i.test(text)) score += 30;
        else if (/luyện tập lại|làm lại|luyện tập tiếp/i.test(text)) score += 20;
        else if (/^luyện tập$/i.test(text)) score += 10;
        if (score >= 30 && (!targetBit || matchesBit || !/id_learning_bit_khoa_hoc=\d+/.test(href))) {
          if (score > bestScore) {
            bestScore = score;
            bestLink = a;
          }
        }
      }
      if (bestLink) {
        const rawHref = bestLink.getAttribute('href') || '';
        return { kind: 'click_link', element: bestLink, href: rawHref };
      }
      const buttons = [...doc.querySelectorAll('button, input[type="button"], input[type="submit"]')];
      const continueBtn = buttons.find(el => {
        const txt = String(el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
        return /tiếp tục luyện tập|luyện tập lại|làm đề mới/i.test(txt);
      });
      if (continueBtn) {
        return { kind: 'click_button', element: continueBtn, href: '' };
      }
    }
    return fallbackUrl ? { kind: 'navigate', element: null, href: fallbackUrl } : { kind: 'none', element: null, href: '' };
  }

  function findPracticeForm(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return doc.querySelector('form[action*="score_luyen_tap"]') || null;
  }

  function findSubmitButton(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const isUsable = el => {
      if (!el) return false;
      if (el.closest && el.closest('#qm-assistant-root, #qm-collector-banner')) return false;
      if (el.disabled || el.hidden || el.style?.display === 'none') return false;
      return true;
    };
    const scoreEl = el => {
      if (!isUsable(el)) return -1;
      const label = String(el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
      let s = 0;
      if (/^(?:nộp bài|nop bai)$/i.test(label)) s += 50;
      else if (/nộp bài|nop bai/i.test(label)) s += 30;
      else if (/^(?:hoàn thành|submit)$/i.test(label)) s += 20;
      else return -1;
      if (el.closest && el.closest('form[action*="score_luyen_tap"]')) s += 40;
      if (String(el.type || '').toLowerCase() === 'submit') s += 10;
      return s;
    };
    const candidates = [...doc.querySelectorAll('button, input[type="submit"], input[type="button"], a')];
    let best = null;
    let bestScore = -1;
    for (const el of candidates) {
      const sc = scoreEl(el);
      if (sc > bestScore) { bestScore = sc; best = el; }
    }
    return best;
  }

  function findConfirmModalButton(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const modals = [...doc.querySelectorAll('.modal.show, .modal.in, .swal2-container, [role="dialog"], .bootbox')];
    for (const modal of modals) {
      if (modal.closest && modal.closest('#qm-assistant-root, #qm-collector-banner')) continue;
      if (modal.hidden || modal.style?.display === 'none') continue;
      const btns = [...modal.querySelectorAll('button, input[type="submit"], input[type="button"], a')];
      const hit = btns.find(b => {
        if (b.disabled) return false;
        const txt = String(b.textContent || b.value || '').replace(/\s+/g, ' ').trim();
        return /^(?:đồng ý|xác nhận|có|nộp bài|tiếp tục|ok|yes)$/i.test(txt) || /đồng ý|xác nhận|có,\s*nộp/i.test(txt);
      });
      if (hit) return hit;
    }
    return null;
  }

  function buildTiledWindowBounds(workArea = {}, count = 3) {
    const n = Math.max(1, Math.min(4, Number(count) || 3));
    const availLeft = Number.isFinite(Number(workArea.left)) ? Number(workArea.left) : 0;
    const availTop = Number.isFinite(Number(workArea.top)) ? Number(workArea.top) : 0;
    const availWidth = Math.max(960, Number(workArea.width) || 1440);
    const availHeight = Math.max(600, Number(workArea.height) || 860);
    const colW = Math.floor(availWidth / n);
    const rects = [];
    for (let i = 0; i < n; i++) {
      const left = availLeft + i * colW;
      const width = i === n - 1 ? availWidth - i * colW : colW;
      rects.push({ left, top: availTop, width, height: availHeight });
    }
    return rects;
  }

  return {
    STORAGE_KEY,
    PENDING_MAP_KEY,
    BRIDGE_SOURCE,
    WEB_SOURCE,
    DEFAULT_HOST,
    DEFAULT_COURSE_ID,
    ALLOWED_HOSTS,
    MAX_PENDING_AGE_MS,
    DEFAULT_TOPICS,
    PHASE_META,
    sanitizeHost,
    topicKeyFor,
    topicPracticeUrl,
    topicCourseUrl,
    detectLmsLockoutMessage,
    classifyPageKind,
    parseUrlInfo,
    summarizeQuestions,
    createTopicState,
    createDefaultState,
    normalizeState,
    clampDelaySec,
    clampSubmitDelaySec,
    appendTopicLog,
    shouldGuardLockout,
    bitIdOfQuestion,
    computeTopicCoverage,
    normalizePendingMap,
    isFreshPending,
    prunePendingMap,
    upsertPendingAttempt,
    resolvePendingAttempt,
    markPendingAttemptRecorded,
    findContinuePracticeAction,
    findPracticeForm,
    findSubmitButton,
    findConfirmModalButton,
    buildTiledWindowBounds
  };
});
