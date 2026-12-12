(function () {
  'use strict';
  const Q = QuizCore;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const parse = html => new DOMParser().parseFromString(html, 'text/html');

  // --- Shared storage helpers (safe in chrome.storage.local or localStorage/test mocks) ---
  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && typeof chrome.storage?.local?.get === 'function' && typeof chrome.storage?.local?.set === 'function';
  }
  async function storageGet(key, fallback = null) {
    try {
      if (hasChromeStorage()) {
        const res = await chrome.storage.local.get(key);
        return res[key] !== undefined ? res[key] : fallback;
      }
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      }
    } catch {}
    return fallback;
  }
  async function storageSet(key, value) {
    try {
      if (hasChromeStorage()) {
        await chrome.storage.local.set({ [key]: value });
        return;
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, JSON.stringify(value));
      }
    } catch {}
  }

  // =========================================================================
  // #18 LOCKOUT BUDGET GUARD (12-hour window, <20% consecutive fail tracker)
  // =========================================================================
  const LOCKOUT_KEY = 'quizmaster_lockout_log';
  const LOCKOUT_WINDOW_MS = 12 * 60 * 60 * 1000;
  const LOCKOUT_PRUNE_MS = 48 * 60 * 60 * 1000;
  const LOCKOUT_PASS_PCT = 20;
  const LOCKOUT_MAX_FAILS = 3;

  function isLockoutFailEntry(item) {
    if (!item || typeof item !== 'object') return false;
    const pct = Number(item.scorePct ?? item.pct);
    if (Number.isFinite(pct)) return pct < LOCKOUT_PASS_PCT;
    return item.passed === false;
  }

  function normalizeLockoutEntry(entry, nowMs = Date.now()) {
    if (!entry || !entry.topicKey) return null;
    const scorePct = Number(entry.scorePct);
    if (!Number.isFinite(scorePct) || scorePct < 0 || scorePct > 100) return null;
    const ts = Number.isFinite(Number(entry.ts)) ? Number(entry.ts)
      : entry.at && Number.isFinite(Date.parse(entry.at)) ? Date.parse(entry.at) : nowMs;
    const passed = scorePct >= LOCKOUT_PASS_PCT;
    const id = String(entry.id || `lo-${entry.topicKey}-${Math.floor(ts / 5000)}-${Math.round(scorePct)}`);
    return {
      id,
      topicKey: String(entry.topicKey),
      ts,
      at: entry.at || new Date(ts).toISOString(),
      scorePct: Math.round(scorePct),
      correct: Number.isFinite(Number(entry.correct)) ? Number(entry.correct) : null,
      total: Number.isFinite(Number(entry.total)) ? Number(entry.total) : null,
      passed
    };
  }

  function recordOutcomeInLog(currentLog, rawEntry, nowMs = Date.now()) {
    const log = currentLog && typeof currentLog === 'object' ? { ...currentLog } : {};
    const entry = normalizeLockoutEntry(rawEntry, nowMs);
    if (!entry) return { log, added: false, entry: null };
    const existing = Array.isArray(log[entry.topicKey]) ? [...log[entry.topicKey]] : [];
    const dup = existing.some(item => item && (
      item.id === entry.id ||
      (Math.abs((item.ts || 0) - entry.ts) < 15000 && Number(item.scorePct) === entry.scorePct)
    ));
    if (dup) return { log, added: false, entry };
    const cutoff = nowMs - LOCKOUT_PRUNE_MS;
    const nextList = [...existing, entry]
      .filter(item => item && Number(item.ts) >= cutoff)
      .sort((a, b) => a.ts - b.ts)
      .slice(-50);
    log[entry.topicKey] = nextList;
    return { log, added: true, entry };
  }

  function computeLockoutStatus(log, topicKey, nowMs = Date.now()) {
    const list = (log && topicKey && Array.isArray(log[topicKey])) ? log[topicKey] : [];
    const windowStart = nowMs - LOCKOUT_WINDOW_MS;
    const recent = list
      .filter(item => item && Number(item.ts) > windowStart && Number(item.ts) <= nowMs + 60000)
      .sort((a, b) => a.ts - b.ts);
    // Dưới 20% quá 3 lần liên tiếp mới bị khóa; bất kỳ lượt >= 20% nào sẽ đặt lại chuỗi liên tiếp về 0.
    const fails = [];
    for (let i = recent.length - 1; i >= 0; i--) {
      if (isLockoutFailEntry(recent[i])) fails.unshift(recent[i]);
      else break;
    }
    const passCount = recent.filter(item => !isLockoutFailEntry(item)).length;
    const failCount = fails.length;
    const remainingBudget = Math.max(0, LOCKOUT_MAX_FAILS - failCount);
    const oldestFailTs = fails.length ? Number(fails[0].ts) : null;
    const expiresAt = oldestFailTs ? oldestFailTs + LOCKOUT_WINDOW_MS : null;
    const expiresInMs = expiresAt ? Math.max(0, expiresAt - nowMs) : 0;
    const level = failCount >= 2 ? 'danger' : failCount >= 1 ? 'warn' : 'ok';
    return {
      topicKey: topicKey || '',
      failCount,
      passCount,
      totalRecent: recent.length,
      remainingBudget,
      maxFails: LOCKOUT_MAX_FAILS,
      level,
      oldestFailTs,
      expiresAt,
      expiresInMs,
      fails
    };
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = n => String(n).padStart(2, '0');
    if (hrs > 0) return `${hrs}g ${pad(mins)}p ${pad(secs)}s`;
    if (mins > 0) return `${mins}p ${pad(secs)}s`;
    return `${secs}s`;
  }

  function formatLockoutMessage(status, topicTitle = '') {
    if (!status || status.failCount < 1) return '';
    const prefix = topicTitle ? `[${Q.clean(topicTitle)}] ` : '';
    const cd = formatCountdown(status.expiresInMs);
    if (status.failCount >= LOCKOUT_MAX_FAILS) {
      return `Báo động đỏ mốc 20%: ${prefix}đã dưới 20% ${status.failCount}/${LOCKOUT_MAX_FAILS} lượt liên tiếp (nguy cơ bị hệ thống khóa; đạt >= 20% để đặt lại hoặc chờ ${cd}).`;
    }
    if (status.failCount === 2) {
      return `Báo động đỏ mốc 20%: ${prefix}đã dưới 20% 2/3 lượt liên tiếp (cẩn thận lượt tiếp theo; đạt >= 20% sẽ đặt lại về 0, lượt cũ hết hạn sau ${cd}).`;
    }
    return `Cảnh báo mốc 20%: ${prefix}đã dưới 20% 1/3 lượt liên tiếp (đạt >= 20% sẽ đặt lại về 0; lượt cũ hết hạn sau ${cd}).`;
  }

  async function readLockoutLog() {
    const data = await storageGet(LOCKOUT_KEY, {});
    return data && typeof data === 'object' ? data : {};
  }

  async function saveLockoutOutcome(rawEntry, nowMs = Date.now()) {
    const current = await readLockoutLog();
    const res = recordOutcomeInLog(current, rawEntry, nowMs);
    if (res.added) await storageSet(LOCKOUT_KEY, res.log);
    return res;
  }

  function renderLockoutBanner(container, warnedItems, nowMs = Date.now()) {
    if (!container) return false;
    const active = (warnedItems || []).filter(item => item?.status && item.status.failCount >= 1);
    if (!active.length) {
      container.hidden = true;
      container.classList.remove('is-warn', 'is-danger');
      container.replaceChildren();
      return false;
    }
    const maxFails = Math.max(...active.map(item => item.status.failCount));
    container.hidden = false;
    container.classList.toggle('is-danger', maxFails >= 2);
    container.classList.toggle('is-warn', maxFails === 1);
    container.replaceChildren();
    const head = document.createElement('div');
    head.className = 'qm-lockout-head';
    head.textContent = maxFails >= 2 ? 'BÁO ĐỘNG ĐỎ: NGUY CƠ KHÓA (DƯỚI 20% LIÊN TIẾP)' : 'CẢNH BÁO MỐC 20% LIÊN TIẾP';
    container.appendChild(head);
    const list = document.createElement('ul');
    list.className = 'qm-lockout-list';
    for (const item of active) {
      const st = { ...item.status, expiresInMs: item.status.expiresAt ? Math.max(0, item.status.expiresAt - nowMs) : item.status.expiresInMs };
      const li = document.createElement('li');
      li.textContent = formatLockoutMessage(st, item.title);
      list.appendChild(li);
    }
    container.appendChild(list);
    return true;
  }

  const lockout = {
    STORAGE_KEY: LOCKOUT_KEY,
    WINDOW_MS: LOCKOUT_WINDOW_MS,
    PASS_PCT: LOCKOUT_PASS_PCT,
    MAX_FAILS: LOCKOUT_MAX_FAILS,
    normalizeEntry: normalizeLockoutEntry,
    recordOutcomeInLog,
    computeStatus: computeLockoutStatus,
    formatCountdown,
    formatWarningText: formatLockoutMessage,
    readLog: readLockoutLog,
    saveOutcome: saveLockoutOutcome,
    renderBanner: renderLockoutBanner
  };

  // =========================================================================
  // #20 MULTI-COURSE PROFILES (dynamic discovery for learning2ne1.com courses)
  // =========================================================================
  const COURSES_KEY = 'quizmaster_courses';
  const DEFAULT_COURSE = {
    id: '8',
    title: 'Truyền thông đa phương tiện',
    origin: 'https://learning2ne1.com',
    url: 'https://learning2ne1.com/view/chude_8.html'
  };

  function isGenericCourseTitle(text) {
    const s = Q.clean(text);
    if (!s || s.length < 3) return true;
    const f = Q.fold(s);
    if (/^(vao hoc|vao khoa hoc|xem chi tiet|luyen tap|bat dau|chu de|trang chu|khoa hoc|khoa hoc cua toi|chi tiet|quizmaster|learning2ne1|tai khoan|dang xuat|tiep tuc|hoc ngay|mo khoa|xem them|bai thi)$/.test(f)) return true;
    if (/^khoa hoc\s*#?\d+$/.test(f) || /^khoa\s+\d+$/.test(f)) return true;
    return false;
  }

  function cleanCourseTitle(raw) {
    let s = Q.clean(raw);
    if (!s) return '';
    s = s.replace(/\s*\|\s*.*$/, '').replace(/\s+-\s+(?:learning2ne1|hệ thống|lms|e-learning).*$/i, '').trim();
    s = Q.cleanTopic(s);
    return isGenericCourseTitle(s) ? '' : s;
  }

  function courseIdFromUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      const m = u.pathname.match(/chude_(\d+)\.html/i);
      if (m) return m[1];
      const qid = u.searchParams.get('id_khoa_hoc');
      if (qid && /^\d+$/.test(qid)) return qid;
    } catch {}
    return '';
  }

  function extractCoursesFromDocument(doc, pageUrl) {
    const found = new Map();
    let activeCourseId = '';
    if (!doc || !pageUrl) return { courses: [], activeCourseId };
    let u;
    try { u = new URL(pageUrl); } catch { return { courses: [], activeCourseId }; }

    const upsert = (id, title, origin, topicCount = 0) => {
      if (!id || !/^\d+$/.test(String(id))) return;
      const cid = String(id);
      const cleanTitle = cleanCourseTitle(title);
      const baseOrigin = origin || u.origin;
      const url = `${baseOrigin}/view/chude_${cid}.html`;
      const prev = found.get(cid);
      if (!prev) {
        found.set(cid, { id: cid, title: cleanTitle, origin: baseOrigin, url, topicCount: Number(topicCount) || 0 });
      } else {
        if (!prev.title && cleanTitle) prev.title = cleanTitle;
        if (topicCount > prev.topicCount) prev.topicCount = topicCount;
      }
    };

    // 1. Scan links to chude_<id>.html or luyen_tap_learning_bit / luyentap with id_khoa_hoc
    const links = [...doc.querySelectorAll('a[href]')];
    for (const a of links) {
      let lu;
      try { lu = new URL(a.getAttribute('href'), pageUrl); } catch { continue; }
      const id = courseIdFromUrl(lu.href);
      if (!id) continue;
      const card = a.closest?.('.card, .course-card, .course-item, .box, .learning-bit-box, .thumbnail, article, li, tr');
      let title = '';
      if (card) {
        const heading = card.querySelector('.course-title, .card-title, h1, h2, h3, h4, h5, .title, strong');
        if (heading) title = cleanCourseTitle(heading.textContent);
      }
      if (!title) title = cleanCourseTitle(a.getAttribute('title') || '');
      if (!title) title = cleanCourseTitle(a.textContent);
      upsert(id, title, lu.origin, 0);
    }

    // 2. Current page is chude_<id>.html, luyen_tap_learning_bit.php, or luyentap.php
    const curId = courseIdFromUrl(pageUrl);
    if (curId) {
      activeCourseId = curId;
      let pageTitle = '';
      const selectors = ['.course-title', '.page-title', '.breadcrumb li.active', '.breadcrumb a[href*="chude_"]', 'main h1', 'h1', 'h2'];
      for (const sel of selectors) {
        const el = doc.querySelector(sel);
        if (!el || el.closest?.('#qm-collector-banner, #qm-assistant-root')) continue;
        const candidate = cleanCourseTitle(el.textContent);
        if (candidate) { pageTitle = candidate; break; }
      }
      if (!pageTitle && doc.title) pageTitle = cleanCourseTitle(doc.title);
      const bitIds = new Set();
      if (/chude_\d+\.html|luyen_tap_learning_bit/i.test(u.pathname)) {
        for (const a of links) {
          try {
            const lu = new URL(a.getAttribute('href'), pageUrl);
            if (lu.pathname.endsWith('/luyentap.php')) {
              const bid = lu.searchParams.get('id_learning_bit_khoa_hoc');
              if (bid) bitIds.add(bid);
            }
          } catch {}
        }
      }
      upsert(curId, pageTitle, u.origin, bitIds.size);
    }

    return { courses: [...found.values()], activeCourseId };
  }

  function mergeCourseStore(existing, discovered, nowIso = new Date().toISOString()) {
    const base = existing && typeof existing === 'object' ? existing : {};
    const items = { ...(base.items && typeof base.items === 'object' ? base.items : {}) };
    for (const c of (discovered?.courses || [])) {
      if (!c?.id) continue;
      const id = String(c.id);
      const prev = items[id] || {};
      const incomingTitle = cleanCourseTitle(c.title);
      const prevTitle = cleanCourseTitle(prev.title);
      const title = incomingTitle || prevTitle || (id === DEFAULT_COURSE.id ? DEFAULT_COURSE.title : `Khóa học #${id}`);
      const isMainOrigin = /:\/\/learning2ne1\.com$/i.test(c.origin || '');
      const prevIsMain = /:\/\/learning2ne1\.com$/i.test(prev.origin || '');
      const origin = isMainOrigin ? c.origin : prevIsMain ? prev.origin : (c.origin || prev.origin || DEFAULT_COURSE.origin);
      const url = `${origin}/view/chude_${id}.html`;
      items[id] = {
        id,
        title,
        origin,
        url,
        topicCount: Math.max(Number(c.topicCount) || 0, Number(prev.topicCount) || 0),
        lastSeenAt: nowIso
      };
    }
    const activeCourseId = discovered?.activeCourseId || base.activeCourseId || '';
    return { activeCourseId, items };
  }

  async function readCourseStore() {
    const data = await storageGet(COURSES_KEY, null);
    if (data && typeof data === 'object' && data.items && typeof data.items === 'object') return data;
    return { activeCourseId: '', items: {} };
  }

  async function writeCourseStore(store) {
    await storageSet(COURSES_KEY, store);
  }

  async function discoverAndSaveCourses(doc = document, pageUrl = location.href) {
    const discovered = extractCoursesFromDocument(doc, pageUrl);
    if (!discovered.courses.length && !discovered.activeCourseId) return null;
    const existing = await readCourseStore();
    const merged = mergeCourseStore(existing, discovered);
    await writeCourseStore(merged);
    return { store: merged, discovered };
  }

  const courses = {
    STORAGE_KEY: COURSES_KEY,
    DEFAULT_COURSE,
    isGenericTitle: isGenericCourseTitle,
    cleanTitle: cleanCourseTitle,
    courseIdFromUrl,
    extractFromDocument: extractCoursesFromDocument,
    mergeStore: mergeCourseStore,
    readStore: readCourseStore,
    writeStore: writeCourseStore,
    discoverAndSave: discoverAndSaveCourses
  };

  // =========================================================================
  // v3.0.0 COLLECTOR HELPERS: Drift Detector, Session Expiry, Mini-Dock, Sparkline
  // =========================================================================
  const MINI_DOCK_KEY = 'qm_collector_mini';
  const SESSION_EXPIRED_MSG = 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại';

  function escapeCollectorHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function isSessionExpiredResponse(urlStr, html = '') {
    if (/\/dangnhap(?:\.|\/|$)/i.test(String(urlStr || ''))) return true;
    if (/<input\b[^>]*type=["']?password/i.test(String(html || ''))) return true;
    return false;
  }

  function isSessionExpiredError(err) {
    if (!err) return false;
    if (err.code === 'SESSION_EXPIRED') return true;
    return /phiên đăng nhập|hết hạn|dangnhap/i.test(String(err.message || err));
  }

  function extractLmsEmptyPageReason(doc, urlStr = '') {
    const fallbackMsg = 'Không đọc được câu hỏi; bài có thể đang bị hệ thống LMS khóa hoặc chưa mở.';
    if (!doc) return { kind: 'empty', message: fallbackMsg };
    const bodyText = Q.clean(doc?.body?.textContent || doc?.documentElement?.textContent || doc?.textContent || '');
    const bodyHtml = String(doc?.body?.innerHTML || doc?.documentElement?.innerHTML || '');
    if (
      isSessionExpiredResponse(urlStr, bodyHtml || bodyText) ||
      /(?:vui lòng đăng nhập|đăng nhập tài khoản|đăng nhập để tiếp tục|phiên đăng nhập đã hết hạn)/i.test(bodyText)
    ) {
      return { kind: 'session_expired', message: SESSION_EXPIRED_MSG };
    }

    const runnerLockMsg = globalThis.QuizRunner?.detectLmsLockoutMessage?.(urlStr, bodyText, 0) || '';
    const folded = Q.fold(bodyText);
    const lockPatFolded = /(?:bi khoa|tam khoa|khoa luyen tap|vuot qua\s*so lan|qua\s*3\s*lan|chua dat\s*80%|cho\s*(?:du\s*)?12\s*(?:gio|tieng|h)|het luot|chua mo khoa|khong co quyen|ban khong the lam bai|vui long quay lai sau)/i;
    const noticeSelectors = '.alert, .alert-danger, .alert-warning, .notice, .warning, .error, .message, .notification, .card-body p, main p, #nd';
    const pickNoticeText = matchPat => {
      try {
        if (typeof doc.querySelectorAll !== 'function') return '';
        const nodes = [...doc.querySelectorAll(noticeSelectors)];
        for (const el of nodes) {
          const t = Q.clean(el?.textContent || '');
          if (!t || t.length < 8) continue;
          if (/^(?:trang chủ|đăng xuất|tài khoản|menu|tiếp tục luyện tập)$/i.test(t)) continue;
          if (!matchPat || matchPat.test(Q.fold(t))) {
            return t.length > 180 ? t.slice(0, 177) + '...' : t;
          }
        }
      } catch {}
      return '';
    };

    if (runnerLockMsg || lockPatFolded.test(folded)) {
      const snippet = pickNoticeText(lockPatFolded) || runnerLockMsg || (bodyText.length > 180 ? bodyText.slice(0, 177) + '...' : bodyText);
      return { kind: 'lms_locked', message: snippet || fallbackMsg };
    }

    const noticeSnippet = pickNoticeText(null);
    if (noticeSnippet) {
      return { kind: 'notice', message: noticeSnippet };
    }

    return { kind: 'empty', message: fallbackMsg };
  }

  function normalizedSetSignature(arr) {
    return JSON.stringify([...new Set((arr || []).map(v => Q.normalize(typeof v === 'object' ? v?.text : v)).filter(Boolean))].sort());
  }

  function detectDrift(existingQ, incomingQ, nowIso = new Date().toISOString()) {
    if (!existingQ || !incomingQ) return { drifted: false, reasons: [], driftAt: null };
    const oldId = String(existingQ.questionId || '');
    const newId = String(incomingQ.questionId || '');
    if (!oldId || !newId || oldId !== newId) return { drifted: false, reasons: [], driftAt: null };
    const oldHost = Q.sourceHost(existingQ);
    const newHost = Q.sourceHost(incomingQ);
    if (oldHost && newHost && oldHost !== newHost) return { drifted: false, reasons: [], driftAt: null };

    const reasons = [];
    const oldStem = Q.normalize(existingQ.question);
    const newStem = Q.normalize(incomingQ.question);
    if (oldStem && newStem && oldStem !== newStem) {
      reasons.push('stem_changed');
    }

    const type = Q.typeOf(incomingQ);
    if (type === 'multiplechoice') {
      const oldOpts = Array.isArray(existingQ.options) ? existingQ.options : [];
      const newOpts = Array.isArray(incomingQ.options) ? incomingQ.options : [];
      if (oldOpts.length && newOpts.length && normalizedSetSignature(oldOpts) !== normalizedSetSignature(newOpts)) {
        reasons.push('options_changed');
      }
    } else if (type === 'sequences') {
      const oldSeq = existingQ.sequenceItems?.length ? existingQ.sequenceItems : existingQ.steps || [];
      const newSeq = incomingQ.sequenceItems?.length ? incomingQ.sequenceItems : incomingQ.steps || [];
      if (oldSeq.length && newSeq.length && normalizedSetSignature(oldSeq) !== normalizedSetSignature(newSeq)) {
        reasons.push('sequence_changed');
      }
    } else if (type === 'match') {
      const oldA = existingQ.matchData?.colA || [];
      const newA = incomingQ.matchData?.colA || [];
      const oldB = existingQ.matchData?.colB || [];
      const newB = incomingQ.matchData?.colB || [];
      if (oldA.length && newA.length && normalizedSetSignature(oldA) !== normalizedSetSignature(newA)) {
        reasons.push('match_colA_changed');
      }
      if (oldB.length && newB.length && normalizedSetSignature(oldB) !== normalizedSetSignature(newB)) {
        reasons.push('match_colB_changed');
      }
    }

    if (!reasons.length) return { drifted: false, reasons: [], driftAt: null };
    incomingQ.driftDetected = true;
    incomingQ.driftAt = nowIso;
    incomingQ.driftReasons = reasons;
    existingQ.driftDetected = true;
    existingQ.driftAt = nowIso;
    existingQ.driftReasons = reasons;
    return { drifted: true, reasons, driftAt: nowIso };
  }

  function applyDriftCheck(bankObj, incomingItems, nowIso = new Date().toISOString()) {
    const driftedKeys = [];
    if (!bankObj || typeof bankObj !== 'object' || !Array.isArray(incomingItems)) {
      return { driftedCount: 0, driftedKeys };
    }
    for (const q of incomingItems) {
      if (!q?.questionId) continue;
      const key = Q.keyOf(q);
      const existing = bankObj[key];
      if (!existing) continue;
      const res = detectDrift(existing, q, nowIso);
      if (res.drifted) driftedKeys.push(key);
    }
    return { driftedCount: driftedKeys.length, driftedKeys };
  }

  function renderVelocitySparklineSVG(velocity = []) {
    const pts = (Array.isArray(velocity) ? velocity : []).map(n => Math.max(0, Number(n) || 0)).slice(-24);
    if (!pts.length) {
      return '<span class="qm-velocity-empty">Tốc độ câu mới theo lượt: chưa có dữ liệu</span>';
    }
    const total = pts.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...pts);
    const w = 180, h = 32, padX = 4, padY = 4;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;
    const coords = pts.map((v, i) => {
      const x = pts.length === 1 ? w / 2 : padX + (i / (pts.length - 1)) * innerW;
      const y = padY + innerH - (v / max) * innerH;
      return [Number(x.toFixed(1)), Number(y.toFixed(1))];
    });
    const linePoints = coords.map(([x, y]) => `${x},${y}`).join(' ');
    const areaPoints = `${coords[0][0]},${h - padY} ${linePoints} ${coords[coords.length - 1][0]},${h - padY}`;
    const dots = coords.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="2" fill="currentColor"><title>Lượt ${i + 1}: +${pts[i]} câu mới</title></circle>`).join('');
    const label = `Tốc độ câu mới: +${total} câu trong ${pts.length} lượt gần nhất`;
    return `<div class="qm-velocity-row"><span class="qm-velocity-meta">${escapeCollectorHtml(label)}</span><svg class="qm-velocity-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeCollectorHtml(label)}"><line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="currentColor" stroke-opacity="0.2" stroke-width="1"/><polygon points="${areaPoints}" fill="currentColor" fill-opacity="0.12"/><polyline points="${linePoints}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/>${dots}</svg></div>`;
  }

  function formatMiniDockSummary(stateOrPreview, bankCount = 0, nowMs = Date.now()) {
    const stats = Object.values(stateOrPreview?.topicStats || {});
    const totalPool = stats.reduce((s, t) => s + (Number(t.poolSize) || 0), 0);
    const totalHave = stats.reduce((s, t) => s + (Number(t.have) || 0), 0);
    const countPart = totalPool > 0
      ? `${Math.min(totalHave, totalPool)}/${totalPool}`
      : `${Math.max(Number(bankCount) || 0, Number(stateOrPreview?.total) || 0)} câu`;
    const remWake = Math.max(0, Math.ceil(((stateOrPreview?.wakeAt || 0) - nowMs) / 1000));
    let statusPart = 'Sẵn sàng';
    if (stateOrPreview?.sessionExpired) statusPart = 'Hết phiên đăng nhập';
    else if (stateOrPreview?.lmsLockedAll) statusPart = 'Hệ thống LMS đang khóa';
    else if (remWake > 0) statusPart = `Đang nghỉ ${remWake}s`;
    else if (stateOrPreview?.status === 'cycle_complete') statusPart = 'Hoàn tất';
    else if (stateOrPreview?.status === 'running') statusPart = `Đang quét (lượt ${stateOrPreview.rounds || 0})`;
    else if (stateOrPreview?.status === 'stopped') statusPart = 'Đã dừng';
    else if (stateOrPreview?.status === 'paused') statusPart = 'Tạm dừng';
    return `QuizMaster · ${countPart} · ${statusPart}`;
  }

  function sendDesktopNotification(title, message) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'quizmaster_notify', title, message }).catch?.(() => {});
      }
    } catch {}
  }

  // #45 One-shot status pulse when a round saves new questions (auto-cleans after 600ms; zero infinite pulse)
  function pulseRoundSaved(bannerEl, durationMs = 600) {
    const el = bannerEl || (typeof document !== 'undefined' ? document.getElementById('qm-collector-banner') : null);
    if (!el || !el.classList) return false;
    if (el._qmPulseTimer) {
      clearTimeout(el._qmPulseTimer);
      el._qmPulseTimer = null;
    }
    el.classList.remove('is-round-saved');
    el.classList.add('is-round-saved');
    el._qmPulseTimer = setTimeout(() => {
      el.classList.remove('is-round-saved');
      el._qmPulseTimer = null;
    }, Math.max(100, Number(durationMs) || 600));
    return true;
  }
  function create({ getBank, saveBank, toast, clock = {} }) {
    const now = clock.now || Date.now;
    const sleep = clock.sleep || wait;
    const operationTimeout = clock.operationTimeoutMs || 15000;
    let state = null, finishingRound = false, deadline = Infinity;
    let scanToken = null;
    const stateKey = 'quizmaster_scan_' + location.hostname;
    const restPrefsKey = 'quizmaster_rest_' + location.hostname;
    let savedPreview = null;
    let client = QuizScanPolicy.createClient();
    let running = false, stopped = false, progress = null, captureSignature = '';
    let autoResumeTimer = null;
    const isLiveLearningHost = () => /(^|\.)learning2ne1\.com$/i.test(location.hostname);
    function isFatalAutoResumeError(err) {
      if (err?.code === 'LMS_LOCKED_ALL' || err?.code === 'SESSION_EXPIRED') return true;
      const msg = String(err?.message || err || '');
      return /401|403|đăng nhập|login|challenge|bảo vệ|xác minh|cloudflare|Một tab khác đang quét|Extension context invalidated|Mất kết nối với tiện ích|không hợp lệ|chưa hỗ trợ khóa|đang bị hệ thống LMS khóa|tất cả chủ đề đang bị khóa/i.test(msg);
    }
    function clearAutoResumeTimer() {
      if (autoResumeTimer) { clearTimeout(autoResumeTimer); autoResumeTimer = null; }
    }
    async function runtimeMessage(message, timeout = operationTimeout) {
      try { return await QuizScanPolicy.withTimeout(chrome.runtime.sendMessage(message), timeout); }
      catch (error) {
        if (/Extension context invalidated|Receiving end does not exist|message port closed/i.test(error.message)) throw new Error('Mất kết nối với tiện ích. Tải lại QuizMaster rồi tải lại tab này để tiếp tục.');
        throw error;
      }
    }
    async function saveRaw(items) {
      if (!items.length) return { added: 0, total: 0 };
      const nowIso = new Date(now()).toISOString();
      const rows = items.map(q => {
        const raw = Q.toRaw({ ...q, capturedAt: q.capturedAt || nowIso });
        if (q.driftDetected) {
          raw.driftDetected = true;
          raw.driftAt = q.driftAt || nowIso;
          if (q.driftReasons) raw.driftReasons = q.driftReasons;
        }
        return raw;
      });
      if (chrome.runtime?.sendMessage) {
        const result = await runtimeMessage({ type: 'quizmaster_merge_raw', items: rows });
        if (!result?.ok) throw new Error(result?.error || 'Không lưu được kho câu hỏi gốc.');
        return { added: result.added, total: Object.keys(result.bank).length };
      }
      const old = JSON.parse(localStorage.getItem('quizmaster_raw_bank') || '{}');
      applyDriftCheck(old, rows, nowIso);
      const bank = Q.rawBankFrom(old, rows);
      for (const r of rows) {
        if (r.driftDetected) {
          const k = Q.keyOf(r);
          if (bank[k]) { bank[k].driftDetected = true; bank[k].driftAt = r.driftAt; }
        }
      }
      localStorage.setItem('quizmaster_raw_bank', JSON.stringify(bank));
      return { added: Object.keys(bank).length - Object.keys(old).length, total: Object.keys(bank).length };
    }
    async function collect(doc, rich = [], url = location.href, trustedAttempt = false) {
      const items = Q.extractResults(doc, rich, url, trustedAttempt);
      const bank = getBank();
      let added = 0, enriched = 0;
      items.forEach(q => {
        const old = Object.values(bank).find(old => {
          if (Q.keyOf(old) === Q.keyOf(q)) return true;
          const compatible = !Q.sourceHost(old) || !Q.sourceHost(q) || Q.sourceHost(old) === Q.sourceHost(q);
          const legacyId = String(old.questionId) === String(q.questionId) && (!Q.sourceHost(old) || !Q.sourceHost(q));
          return compatible && (!old.questionId || legacyId) && Q.typeOf(old) === Q.typeOf(q) && Q.normalize(old.question) === Q.normalize(q.question);
        });
        const before = old ? Q.coverage(old) : [];
        if (Q.mergeInto(bank, q)) added++;
        else if (Q.coverage(bank[Q.keyOf(q)] || q).some((n, i) => n > (before[i] || 0))) enriched++;
      });
      if (items.length) await QuizScanPolicy.withTimeout(saveBank(bank), operationTimeout, 'Lưu ngân hàng quá lâu. Tải lại tiện ích và tab để tiếp tục; không nộp lại bài đang chưa rõ kết quả.');
      return { scanned: items.length, added, enriched, partial: items.filter(q => Q.status(q) !== 'verified').length };
    }
    function capture(doc = document, url = location.href) {
      const items = Q.extractQuiz(doc, url);
      if (items.length) {
        sessionStorage.setItem('qm_last_practice_url', url);
        const nowIso = new Date(now()).toISOString();
        const currentBank = getBank();
        const drift = applyDriftCheck(currentBank, items, nowIso);
        if (drift.driftedCount > 0 && state) {
          record(`Cảnh báo biến đổi câu hỏi: phát hiện ${drift.driftedCount} câu thay đổi nội dung hoặc phương án.`);
        }
        if (doc === document) {
          const signature = JSON.stringify(items.map(q => [q.questionId, Q.coverage(q), !!q.driftDetected]));
          if (signature !== captureSignature) {
            captureSignature = signature;
            items.forEach(q => {
              Q.mergeInto(currentBank, q);
              if (q.driftDetected) {
                const k = Q.keyOf(q);
                if (currentBank[k]) {
                  currentBank[k].driftDetected = true;
                  currentBank[k].driftAt = q.driftAt || nowIso;
                }
              }
            });
            saveRaw(items).catch(err => toast(`Không lưu được câu hỏi gốc: ${err.message}`));
            saveBank(currentBank).catch(err => toast(`Không lưu được câu hỏi: ${err.message}`));
          }
        }
      }
      return items;
    }
    function renderDiagnostics() {
      const rest = document.getElementById('qm-rest-status');
      const waiting = state || savedPreview;
      if (rest) {
        const labels = { cycle: 'Nghỉ giữa chu kỳ', round: 'Nghỉ giữa các lượt', batch: 'Nghỉ sau 20 lượt', request: 'Giãn cách yêu cầu hoặc chờ máy chủ', legacy: 'Khoảng nghỉ từ phiên bản cũ, chưa rõ loại' };
        const remaining = Math.max(0, Math.ceil(((waiting?.wakeAt || 0) - now()) / 1000));
        const protectedTime = Math.max(0, Math.ceil(((waiting?.blockedUntil || 0) - now()) / 1000));
        rest.textContent = remaining ? `${labels[waiting?.wakeKind] || labels.legacy}: ${remaining}s` : '';
        if (protectedTime) rest.textContent += ` · chờ máy chủ ${protectedTime}s`;
      }
      const miniText = document.getElementById('qm-mini-text');
      if (miniText) {
        miniText.textContent = formatMiniDockSummary(waiting, Object.keys(getBank() || {}).length, now());
      }
      const metrics = document.getElementById('qm-scan-metrics');
      if (metrics) metrics.textContent = state ? `${state.requestsSent || 0} yêu cầu · vòng ${state.cycle || 1}: ${Object.values(state.topicStats || {}).filter(t => t.done).length}/${state.urls?.length || state.discovered || 0} chủ đề xong · ${state.rounds || 0} lần đọc · ${state.readQuestions ?? state.scanned ?? 0} câu · +${state.added || 0} mới` : '';
      const pills = document.getElementById('qm-topic-pills');
      if (pills) {
        const stats = Object.values(state?.topicStats || {});
        pills.innerHTML = stats.map(t => {
          const have = t.have || 0, cap = t.poolSize ? `/${t.poolSize}` : '';
          const pct = t.poolSize > 0 ? Math.min(100, Math.round((have / t.poolSize) * 100)) : (t.done ? 100 : 0);
          const badge = t.locked ? ' (khóa LMS)' : t.done ? ' ✓' : ` (lượt ${t.rounds || 0})`;
          const cls = t.locked ? ' is-locked' : t.done ? ' is-done' : state?.urls?.[state?.targetIndex] === t.url ? ' is-active' : '';
          const tip = t.locked && t.lockReason ? ` title="${escapeCollectorHtml(t.lockReason)}"` : '';
          const title = escapeCollectorHtml(Q.clean(t.title || ('Chủ đề ' + t.bitId)));
          return `<span class="qm-topic-pill${cls}"${tip}><span class="qm-topic-bar" style="width:${pct}%"></span><span class="qm-topic-label">${title}: <b>${have}${cap}</b>${badge}</span></span>`;
        }).join('');
      }
      const step = document.getElementById('qm-scan-step');
      if (step) step.textContent = state?.currentStep || '';
      const velWrap = document.getElementById('qm-velocity-wrap');
      if (velWrap) velWrap.innerHTML = renderVelocitySparklineSVG(waiting?.velocity || []);
      const log = document.getElementById('qm-scan-log');
      if (log) {
        log.replaceChildren();
        for (const event of state?.history || []) {
          const row = document.createElement('li'); row.textContent = `${event.time} · ${event.message}`; log.appendChild(row);
        }
      }
    }
    function show(message) { if (progress) progress.textContent = message; renderDiagnostics(); }
    function record(message) {
      if (state) {
        state.history = [...(state.history || []), { time: new Date(now()).toLocaleTimeString('vi-VN'), message }].slice(-12);
      }
      renderDiagnostics();
    }
    function step(message) { if (state) state.currentStep = message; show(message); }
    async function readCheckpoint() {
      if (chrome.storage?.local?.get) {
        const saved = await QuizScanPolicy.withTimeout(chrome.storage.local.get([stateKey, 'quizmaster_scan']), operationTimeout);
        return saved[stateKey] || (saved.quizmaster_scan?.origin === location.origin ? saved.quizmaster_scan : null);
      }
      try { return JSON.parse(localStorage.getItem('quizmaster_scan') || 'null'); } catch { return null; }
    }
    async function checkpoint() {
      if (!state) return;
      state.at = new Date(now()).toISOString();
      if (chrome.storage?.local?.get) {
        if (scanToken) {
          // Only mandatory network pacing is shared. A configurable cycle rest is local.
          const result = await runtimeMessage({ type: 'quizmaster_scan_pacing', token: scanToken, until: Math.max(state.wakeKind === 'cycle' ? 0 : state.wakeAt || 0, state.blockedUntil || 0, (state.lastResponse || 0) + state.settings.intervalMs + 3000) });
          if (!result?.ok) throw new Error(result?.error || 'Không giữ được khóa phiên quét.');
        }
        await QuizScanPolicy.withTimeout(chrome.storage.local.set({ [stateKey]: state }), operationTimeout);
      }
      else localStorage.setItem('quizmaster_scan', JSON.stringify(state));
    }
    async function pause(ms, label = 'Nghỉ giữa các lượt', kind = 'request', restore = false) {
      const until = now() + Math.max(0, ms);
      if (state) {
        state.wakeAt = until; state.phase = label;
        if (!restore) { state.wakeStartedAt = now(); state.wakeKind = kind; state.wakeReason = label; }
        await checkpoint();
      }
      while (now() < (state?.wakeAt ?? until)) {
        if (!finishingRound && stopped) throw new Error('Đã dừng theo yêu cầu.');
        if (!finishingRound && now() >= deadline) {
          if (state?.settings?.rawOnly && state?.settings?.continuous && state?.settings?.autoResume) {
            deadline = now() + (state.settings.minutes || 240) * 60000;
          } else {
            throw new Error('Đã hết thời gian của phiên quét.');
          }
        }
        const remaining = Math.max(0, (state?.wakeAt ?? until) - now());
        show(`${state?.wakeReason || label} · còn ${Math.ceil(remaining / 1000)} giây${state?.currentStep ? ' · ' + state.currentStep : ''}`);
        await sleep(Math.min(1000, remaining));
      }
      if (state) { state.wakeAt = 0; state.wakeKind = null; state.wakeReason = ''; state.wakeStartedAt = null; await checkpoint(); }
    }
    function restSettings() {
      return {
        prefsVersion: 2,
        continuous: document.getElementById('qm-continuous').checked,
        autoResume: document.getElementById('qm-auto-resume')?.checked !== false,
        autoTtl: document.getElementById('qm-auto-ttl')?.checked !== false,
        intervalMs: Math.min(300000, Math.max(2500, (Number(document.getElementById('qm-request-delay')?.value) || 3) * 1000)),
        cycleRestMs: Math.max(1, Math.min(120, Number(document.getElementById('qm-cycle-rest').value) || 5)) * 60000
      };
    }
    async function applyRestControls() {
      try {
        const settings = restSettings();
        document.getElementById('qm-cycle-rest').value = settings.cycleRestMs / 60000;
        if (chrome.storage?.local?.get) await QuizScanPolicy.withTimeout(chrome.storage.local.set({ [restPrefsKey]: settings }), operationTimeout);
        else localStorage.setItem(restPrefsKey, JSON.stringify(settings));
        if (running && state) {
          QuizScanPolicy.applyRestSettings(state, settings, now());
          state.settings.autoResume = settings.autoResume;
          state.settings.autoTtl = settings.autoTtl;
          state.settings.intervalMs = settings.intervalMs;
          await checkpoint();
          record(`Đã áp dụng: giãn cách ${settings.intervalMs / 1000}s, nghỉ chu kỳ ${settings.cycleRestMs / 60000} phút, ${settings.continuous ? 'cào liên tục' : '1 chu kỳ'}, ${settings.autoResume ? 'tự động tiếp tục' : 'dừng thủ công'}.`);
          renderDiagnostics();
        } else show('Đã lưu thiết lập; sẽ áp dụng ngay khi phiên quét chạy.');
      } catch (error) { show(error.message); }
    }
    async function request(url, options = {}) {
      if (stopped && !finishingRound) throw new Error('Đã dừng theo yêu cầu.');
      const path = new URL(url).pathname;
      const label = path.includes('chude_') ? 'Đang đọc trang chủ đề' : path.includes('luyen_tap_learning_bit') ? 'Đang tìm Learning Bit' : path.includes('show_score') ? 'Đang đọc kết quả đã nộp' : options.method === 'POST' ? 'Đang nộp bài trên trang test' : 'Đang đọc câu hỏi';
      step(`${label}: ${path}`);
      let timer;
      requestNotice = (enabled = true) => {
        clearInterval(timer);
        if (!enabled) return;
        const began = now();
        timer = setInterval(() => show(`${label} · chờ phản hồi ${Math.floor((now() - began) / 1000)} giây (tối đa 30 giây mỗi lần)`), 1000);
      };
      try {
        const response = await client.request(url, options);
        if (isSessionExpiredResponse(response.url, response.html)) {
          throw Object.assign(new Error(SESSION_EXPIRED_MSG), { code: 'SESSION_EXPIRED' });
        }
        const tlMatch = (response.html || '').match(/const\s+TIME_LIMIT\s*=\s*(\d+)/);
        return { doc: parse(response.html), url: response.url, timeLimitSec: tlMatch ? Number(tlMatch[1]) : null };
      } catch (err) {
        if (isSessionExpiredError(err)) {
          throw Object.assign(new Error(SESSION_EXPIRED_MSG), { code: 'SESSION_EXPIRED' });
        }
        throw err;
      } finally { clearInterval(timer); requestNotice = null; }
    }
    let requestNotice = null;
    // Tên chủ đề + tổng số câu (poolSize) theo mã Learning Bit, đọc từ các thẻ trên trang chủ đề.
    async function rememberTopics(doc, base = location.href) {
      const names = {}, pools = {};
      for (const box of doc.querySelectorAll('.learning-bit-box, .box')) {
        const title = Q.clean(box.querySelector('h1,h2,h3,h4,h5')?.textContent);
        const link = [...box.querySelectorAll('a[href]')].map(a => new URL(a.getAttribute('href'), base)).find(u => u.searchParams.get('id_learning_bit_khoa_hoc'));
        if (!link) continue;
        const bitId = link.searchParams.get('id_learning_bit_khoa_hoc');
        const key = `${link.hostname}:${bitId}`;
        if (title) names[key] = title;
        const m = box.textContent.match(/(\d+)\s*\/\s*(\d+)\s*câu/i);
        if (m && Number(m[2]) > 0) pools[key] = Number(m[2]);
      }
      if (Object.keys(names).length) {
        try {
          if (hasChromeStorage()) { const old = (await chrome.storage.local.get('quizmaster_bits')).quizmaster_bits || {}; await chrome.storage.local.set({ quizmaster_bits: { ...old, ...names } }); }
          else localStorage.setItem('quizmaster_bits', JSON.stringify({ ...JSON.parse(localStorage.getItem('quizmaster_bits') || '{}'), ...names }));
        } catch {}
      }
      return { names, pools };
    }
    async function getIncompleteQuestions() {
      try {
        let raw = {}, deleted = {};
        if (chrome.storage?.local?.get) {
          const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_deleted']);
          raw = d.quizmaster_raw_bank || {};
          deleted = d.quizmaster_deleted || {};
        } else {
          raw = JSON.parse(localStorage.getItem('quizmaster_raw_bank') || '{}');
          deleted = JSON.parse(localStorage.getItem('quizmaster_deleted_app') || '{}');
        }
        const all = Q.splitBanks(getBank(), raw).all;
        return all.filter(q => {
          const gone = [Q.keyOf(q), ...(q.mergedKeys || [])].some(k => deleted[k]?.deleted);
          return !gone && !Q.hasStructure(q);
        });
      } catch { return []; }
    }
    async function refreshBackfillButton() {
      const btn = document.getElementById('qm-backfill-missing');
      if (!btn) return 0;
      const list = await getIncompleteQuestions();
      btn.hidden = list.length === 0;
      btn.textContent = `Quét bù câu thiếu (${list.length})`;
      btn.title = list.length ? `Còn ${list.length} câu thiếu cột / lựa chọn. Bấm để tự động dò quét liên tục qua tất cả chủ đề cho tới khi vá đủ (không nộp bài).` : '';
      return list.length;
    }
    async function countCollectedByTopic() {
      const counts = {};
      try {
        const raw = hasChromeStorage() ? (await chrome.storage.local.get('quizmaster_raw_bank')).quizmaster_raw_bank || {} : JSON.parse(localStorage.getItem('quizmaster_raw_bank') || '{}');
        const all = Q.splitBanks(getBank(), raw).all;
        for (const q of all) {
          const tk = Q.topicKeyOf(q);
          if (tk) counts[tk] = (counts[tk] || 0) + 1;
        }
      } catch {}
      return counts;
    }
    async function targets(seed, allBits) {
      const discoveredMeta = { names: {}, pools: {} };
      const targetKey = link => `${link.searchParams.get('id_khoa_hoc')}:${link.searchParams.get('id_learning_bit_khoa_hoc')}`;
      // Nếu đang đứng ngay trên trang chủ đề đã có đủ liên kết các chủ đề trong DOM -> lấy tức thì 0ms, không tốn request thừa!
      if (allBits && /\/(chude_\d+\.html|luyen_tap_learning_bit\.php)$/.test(location.pathname)) {
        const domLinks = [...document.querySelectorAll('a[href]')].map(a => new URL(a.getAttribute('href'), location.href)).filter(l => l.origin === location.origin && l.pathname.endsWith('/luyentap.php'));
        if (domLinks.length >= 1) {
          const meta = await rememberTopics(document, location.href);
          Object.assign(discoveredMeta.names, meta.names); Object.assign(discoveredMeta.pools, meta.pools);
          const map = new Map();
          for (const l of domLinks) { l.searchParams.set('mode', 'BASIC'); map.set(targetKey(l), l.href); }
          if (map.size >= 3) {
            state.discoveredMeta = discoveredMeta;
            state.discovered = map.size;
            record(`Nhận diện tức thì ${map.size} chủ đề ngay trên trang (0 yêu cầu phụ).`);
            return [...map.values()];
          }
        }
      }
      let url = new URL(seed, location.href);
      if (url.origin === location.origin && /\/(chude_\d+\.html|luyen_tap_learning_bit\.php)$/.test(url.pathname)) {
        const page = await request(url.href);
        const meta = await rememberTopics(page.doc, page.url);
        Object.assign(discoveredMeta.names, meta.names); Object.assign(discoveredMeta.pools, meta.pools);
        const links = [...page.doc.querySelectorAll('a[href]')].map(a => new URL(a.getAttribute('href'), page.url)).filter(link => link.origin === location.origin && link.pathname.endsWith('/luyentap.php'));
        if (!links.length) throw new Error('Trang chủ đề chưa có liên kết luyện tập đang mở.');
        url = links[0];
        if (allBits) {
          const map = new Map();
          for (const l of links) { l.searchParams.set('mode', 'BASIC'); map.set(targetKey(l), l.href); }
          state.discoveredMeta = discoveredMeta;
          state.discovered = map.size;
          record(`Đã phát hiện nhanh ${map.size} chủ đề trên trang khóa học.`);
          return [...map.values()];
        }
      }
      if (url.origin !== location.origin || !/\/luyentap\.php$/.test(url.pathname)) throw new Error('Dán đường dẫn luyentap.php hoặc chude_X.html của trang này.');
      url.searchParams.set('mode', 'BASIC');
      const result = new Map([[targetKey(url), url.href]]);
      state.discovered = result.size;
      record(`Đã tìm thấy ${result.size} bài luyện tập; đang kiểm tra các chủ đề còn lại.`);
      if (allBits) {
        const course = url.searchParams.get('id_khoa_hoc');
        if (!course) throw new Error('Đường dẫn thiếu id_khoa_hoc.');
        for (const path of [`chude_${encodeURIComponent(course)}.html`, `luyen_tap_learning_bit.php?id_khoa_hoc=${encodeURIComponent(course)}`]) {
          const { doc, url: base } = await request(new URL(path, url).href);
          const meta = await rememberTopics(doc, base);
          Object.assign(discoveredMeta.names, meta.names); Object.assign(discoveredMeta.pools, meta.pools);
          for (const a of doc.querySelectorAll('a[href]')) {
            const link = new URL(a.getAttribute('href'), base);
            if (link.origin === url.origin && link.pathname.endsWith('/luyentap.php') && link.searchParams.get('id_khoa_hoc') === course) {
              link.searchParams.set('mode', 'BASIC'); result.set(targetKey(link), link.href);
            }
          }
          state.discovered = result.size;
          record(`Tìm được ${result.size} chủ đề luyện tập truy cập được.`);
          if (result.size >= 3) break; // Đã đủ các chủ đề trên trang chính của khóa, không tốn thêm request thừa
        }
      }
      state.discoveredMeta = discoveredMeta;
      return [...result.values()];
    }
    async function run(resume = false, rawOnly = false, runOpts = {}) {
      clearAutoResumeTimer();
      if (running) return;
      if (!['test.learning2ne1.com', 'learning2ne1.com', 'www.learning2ne1.com', '127.0.0.1', 'localhost'].includes(location.hostname)) {
        show('Quét nhiều lượt chỉ chạy trên trang learning2ne1.com.'); return;
      }
      if (!navigator.locks) { show('Trình duyệt chưa hỗ trợ khóa phiên quét. Hãy dùng Chrome hoặc Edge mới.'); return; }
      running = true; stopped = false; state = null;
      let scheduleAutoRetryMs = 0;
      const stop = document.getElementById('qm-stop-scan');
      const resumeButton = document.getElementById('qm-resume-scan');
      const rawStart = document.getElementById('qm-start-raw');
      const backfillBtn = document.getElementById('qm-backfill-missing');
      rawStart.disabled = true; resumeButton.disabled = true; if (backfillBtn) backfillBtn.disabled = true; stop.disabled = false;
      try {
        await navigator.locks.request('quizmaster-test-scan', { ifAvailable: true }, async lock => {
          if (!lock) throw new Error('Một tab khác đang quét trang test. Hãy dừng phiên đó trước.');
          let sharedCooldown = 0;
          if (chrome.runtime?.sendMessage) {
            const token = crypto.randomUUID();
            scanToken = token;
            show('Đang kết nối với tiện ích để lấy khóa phiên quét…');
            const acquired = await runtimeMessage({ type: 'quizmaster_scan_acquire', token });
            if (!acquired?.ok) throw new Error(acquired?.error || 'Không lấy được khóa phiên quét.');
            sharedCooldown = acquired.cooldown || 0;
          }
          const backfillOnly = !!runOpts.backfillOnly;
          const settings = { rawOnly: backfillOnly ? true : rawOnly, ...restSettings(),
            seed: document.getElementById('qm-practice-url').value,
            allBits: backfillOnly ? true : document.getElementById('qm-all-bits').checked,
            continuous: backfillOnly ? true : document.getElementById('qm-continuous').checked,
            backfillOnly,
            interleave: document.getElementById('qm-smart-interleave')?.checked !== false,
            autoTtl: document.getElementById('qm-auto-ttl')?.checked !== false,
            autoResume: document.getElementById('qm-auto-resume')?.checked !== false,
            maxRounds: Math.min(1000, Math.max(1, Number(document.getElementById('qm-round-limit').value) || 100)),
            staleLimit: Math.min(1000, Math.max(1, Number(document.getElementById('qm-stale-limit').value) || 25)),
            intervalMs: Math.min(300000, Math.max(2500, (Number(document.getElementById('qm-request-delay').value) || 3) * 1000)),
            minutes: Math.min(1440, Math.max(5, Number(document.getElementById('qm-session-minutes').value) || 240)),
          };
          const stored = await readCheckpoint();
          const previous = resume ? stored : null;
          if (resume && (previous?.schema !== 2 || previous.origin !== location.origin)) throw new Error('Không có phiên phù hợp để tiếp tục trên tên miền này.');
          const ledger = stored?.schema === 2 && stored.origin === location.origin ? stored : {};
          const initialMissing = (await getIncompleteQuestions()).length;
          state = previous || { schema: 2, origin: location.origin, settings, urls: [], targetIndex: 0, roundInTarget: 0, stale: 0, cycle: 1, rounds: 0, added: 0, enriched: 0, scanned: 0, backfillInitial: initialMissing, backfillRemaining: initialMissing, backfillHealed: 0, startedAt: new Date(now()).toISOString(), pendingRound: ledger.pendingRound || null, uncertainAttempt: ledger.uncertainAttempt || null, uncertainAttempts: ledger.uncertainAttempts || [], wakeAt: ledger.wakeAt || 0, wakeKind: ledger.wakeKind, wakeStartedAt: ledger.wakeStartedAt, wakeReason: ledger.wakeReason || ledger.phase, blockedUntil: ledger.blockedUntil || 0, lastResponse: ledger.lastResponse };
          if (resume && state.settings) {
            state.settings.autoResume = settings.autoResume;
            state.settings.autoTtl = settings.autoTtl;
          }
          state.backfillRemaining = initialMissing;
          state.userStopped = false;
          if (state.settings.backfillOnly && initialMissing === 0) {
            state.status = 'cycle_complete';
            show('Không còn câu nào thiếu cột hoặc lựa chọn cần quét bù.');
            return;
          }
          if (location.hostname === 'learning2ne1.com' && !state.settings.rawOnly) throw new Error('Trang chính chỉ hỗ trợ quét câu hỏi và lựa chọn; quét đáp án đúng chạy trên trang test.');
          state.wakeReason ||= state.phase;
          if (state.wakeAt > now() && !state.wakeKind) {
            state.wakeKind = /hết chu kỳ|sau chu kỳ|phút trước khi kiểm tra/i.test(state.wakeReason || '') ? 'cycle' : 'legacy';
            if (state.wakeKind === 'cycle') state.wakeStartedAt ??= state.wakeAt - (ledger.settings?.cycleRestMs || 900000);
            else state.wakeReason = 'Nghỉ từ phiên bản cũ (chưa rõ loại; giữ nguyên để bảo vệ máy chủ)';
          }
          QuizScanPolicy.applyRestSettings(state, restSettings(), now());
          state.blockedUntil = Math.max(state.blockedUntil || 0, sharedCooldown);
          deadline = now() + state.settings.minutes * 60000;
          state.status = 'running'; state.lastError = ''; state.sessionExpired = false; state.lmsLockedAll = false; state.velocity ||= []; await checkpoint();
          record('Đã bắt đầu phiên quét. Số bài đã lưu chỉ tăng sau khi lưu xong đề.');
          client = QuizScanPolicy.createClient({ now, sleep: (ms, label) => pause(ms, state.blockedUntil > now() && label === 'Chờ trước yêu cầu tiếp theo' ? 'Chờ bảo vệ máy chủ hoặc giới hạn từ phiên trước' : label), intervalMs: state.settings.intervalMs, blockedUntil: state.blockedUntil, lastResponse: state.lastResponse,
            onAttempt: info => {
              state.requestsSent = (state.requestsSent || 0) + 1;
              record(`${info.method} ${new URL(info.url).pathname}${info.attempt ? ` · thử lại ${info.attempt}/3` : ''}`);
              requestNotice?.();
            },
            onResponse: async (at, info) => {
              requestNotice?.(false);
              state.lastResponse = at; state.lastHttpStatus = info.status;
              if (info.status) state.responses = (state.responses || 0) + 1;
              record(stopped && !finishingRound && info.error ? 'Đã hủy yêu cầu đọc theo yêu cầu của bạn.' : `Phản hồi ${info.status ? 'HTTP ' + info.status : 'mất kết nối'}${info.error ? ' · ' + info.error : ''}`);
              await checkpoint();
            },
            onThrottle: async until => { state.blockedUntil = until; await checkpoint(); }
          });
          state.uncertainAttempts ||= [];
          if (state.uncertainAttempt && !state.uncertainAttempts.includes(state.uncertainAttempt)) state.uncertainAttempts.push(state.uncertainAttempt);
          const restoringCycle = state.wakeKind === 'cycle';
          if (state.wakeAt > now()) await pause(state.wakeAt - now(), state.wakeReason || 'Nghỉ đã lưu chưa rõ loại', state.wakeKind || 'legacy', true);
          if (resume && restoringCycle && !state.settings.continuous) state.targetIndex = state.urls.length;
          if (state.pendingRound && !state.settings.rawOnly) {
            // A lost POST response is not permission to send that POST again.
            const pendingUrl = new URL(state.pendingRound.url);
            if (pendingUrl.origin !== location.origin || !pendingUrl.pathname.endsWith('/luyentap.php')) throw new Error('Nguồn lượt chưa hoàn tất không hợp lệ.');
            const resultUrl = new URL('show_score_lt.html', pendingUrl).href;
            const response = await request(resultUrl);
            await collect(response.doc, [], response.url, false);
            if (state.pendingRound.attemptId && !state.uncertainAttempts.includes(state.pendingRound.attemptId)) state.uncertainAttempts.push(state.pendingRound.attemptId);
            state.pendingRound = null; await checkpoint();
          }
          if (!state.urls.length) state.urls = await targets(state.settings.seed, state.settings.allBits);
          state.discovered = state.urls.length;
          record(`Đã chuẩn bị ${state.urls.length} bài để đọc câu hỏi.`);
          for (const url of state.urls) {
            const parsed = new URL(url);
            if (parsed.origin !== location.origin || !parsed.pathname.endsWith('/luyentap.php')) throw new Error('Đường dẫn trong tiến độ đã lưu không hợp lệ.');
          }
          // Khởi tạo bảng theo dõi thông minh từng chủ đề (tên, dung lượng kho câu poolSize, số câu đã có, độ bão hòa).
          state.topicStats ||= {};
          const initialCounts = await countCollectedByTopic();
          for (const url of state.urls) {
            const u = new URL(url);
            const bitId = u.searchParams.get('id_learning_bit_khoa_hoc') || '';
            const tKey = `${u.hostname}:${bitId}`;
            const prev = state.topicStats[tKey] || {};
            const poolSize = state.discoveredMeta?.pools?.[tKey] || prev.poolSize || 0;
            const have = initialCounts[tKey] || prev.have || 0;
            state.topicStats[tKey] = {
              bitId, url,
              title: state.discoveredMeta?.names?.[tKey] || prev.title || `Chủ đề ${bitId || '?'}`,
              poolSize, have,
              rounds: prev.rounds || 0,
              stale: prev.stale || 0,
              locked: resume ? !!prev.locked : false,
              lockReason: resume ? (prev.lockReason || '') : '',
              emptyFails: resume ? (prev.emptyFails || 0) : 0,
              done: !!(poolSize > 0 && have >= poolSize)
            };
          }
          const statOf = url => {
            const u = new URL(url);
            return state.topicStats[`${u.hostname}:${u.searchParams.get('id_learning_bit_khoa_hoc') || ''}`];
          };
          if (state.urls.length && state.urls.every(u => statOf(u)?.locked)) {
            for (const url of state.urls) {
              const st = statOf(url);
              if (!st) continue;
              st.locked = false;
              st.lockReason = '';
              st.emptyFails = 0;
              st.done = !!(st.poolSize > 0 && st.have >= st.poolSize);
            }
          }
          await checkpoint();
          const liveHost = isLiveLearningHost();
          let transientErrors = 0;
          while (!stopped && (now() < deadline || (state.settings.rawOnly && state.settings.continuous && state.settings.autoResume))) {
            if (now() >= deadline && state.settings.rawOnly && state.settings.continuous && state.settings.autoResume) {
              deadline = now() + (state.settings.minutes || 240) * 60000;
            }
            if (state.targetIndex >= state.urls.length) {
              if (!state.settings.continuous) break;
              state.targetIndex = 0; state.roundInTarget = 0; state.stale = 0; state.cycle++;
              // Reset các chủ đề chưa đủ 100% poolSize cho chu kỳ tiếp theo (nếu đang Quét bù câu thiếu thì luôn xoay vòng cả 3 chủ đề cho tới khi vá hết)
              const freshCounts = await countCollectedByTopic();
              const stillMissing = state.settings.backfillOnly ? (await getIncompleteQuestions()).length : 0;
              state.backfillRemaining = stillMissing;
              if (state.settings.backfillOnly && stillMissing === 0) {
                record('Đã vá đủ 100% cột và lựa chọn cho toàn bộ các câu thiếu!');
                break;
              }
              let anyRemaining = false, earliestFreshAt = Infinity;
              const continuousLoop = !!(state.settings.continuous && !state.settings.backfillOnly);
              for (const [tk, st] of Object.entries(state.topicStats || {})) {
                st.have = freshCounts[tk] ?? st.have;
                if (st.locked) {
                  st.done = true;
                  continue;
                }
                st.done = (state.settings.backfillOnly || continuousLoop) ? false : !!(st.poolSize > 0 && st.have >= st.poolSize);
                if (!st.done) {
                  st.rounds = 0; st.stale = 0; anyRemaining = true;
                  if (st.nextFreshAt && st.nextFreshAt < earliestFreshAt) earliestFreshAt = st.nextFreshAt;
                }
              }
              const statsValues = Object.values(state.topicStats || {});
              if (statsValues.length > 0 && statsValues.every(t => t.locked)) {
                const firstReason = statsValues.find(t => t.lockReason)?.lockReason || 'Không đọc được câu hỏi.';
                throw Object.assign(new Error(`Tất cả chủ đề đang bị hệ thống LMS khóa: ${firstReason}`), { code: 'LMS_LOCKED_ALL' });
              }
              if (!state.settings.backfillOnly && !continuousLoop && !anyRemaining && Object.keys(state.topicStats || {}).length > 0 && Object.values(state.topicStats).every(t => t.poolSize > 0)) {
                record('Đã thu thập đủ 100% câu hỏi ở tất cả chủ đề!');
                sendDesktopNotification('QuizMaster - Hoàn tất 100%', 'Đã thu thập đủ 100% câu hỏi ở tất cả chủ đề trong khóa học.');
                break;
              }
              // Tối ưu tốc độ an toàn 100%: trên learning2ne1, tự căn chính xác theo giây hết hạn nháp (TIME_LIMIT) của chủ đề sớm nhất thay vì chờ cứng 15 phút!
              if (state.settings.rawOnly && state.settings.autoTtl && liveHost && Number.isFinite(earliestFreshAt)) {
                const waitMs = Math.max(2500, earliestFreshAt - now());
                await pause(waitMs, `Chờ đề nháp tự hết hạn để lấy đề mới (an toàn 100% cho mốc 80%)`, 'cycle');
              } else {
                await pause(state.settings.cycleRestMs, `Đã hết chu kỳ; nghỉ ${state.settings.cycleRestMs / 60000} phút trước khi kiểm tra lại`, 'cycle');
              }
              if (!state.settings.continuous) { state.targetIndex = state.urls.length; break; }
              continue;
            }
            const curStat = statOf(state.urls[state.targetIndex]);
            if (!state.settings.backfillOnly && (curStat?.done || state.roundInTarget >= state.settings.maxRounds || state.stale >= state.settings.staleLimit)) {
              if (curStat) curStat.done = true;
              state.targetIndex++; state.roundInTarget = 0; state.stale = 0; await checkpoint(); continue;
            }
            const topicLabel = curStat?.title || `chủ đề ${state.targetIndex + 1}/${state.urls.length}`;
            // Nếu chủ đề này đang còn thời gian nháp cũ chưa hết hạn (khi các chủ đề lệch giờ nhau), đợi đúng giây đề mới mở để không gửi request trùng vô ích!
            if (state.settings.rawOnly && state.settings.autoTtl && liveHost && curStat?.nextFreshAt && curStat.nextFreshAt > now() + 1500) {
              await pause(curStat.nextFreshAt - now(), `Đợi đề mới "${topicLabel}" mở tự động (không nộp bài)`, 'round');
            }
            show(state.settings.backfillOnly
              ? `Quét bù câu thiếu (còn ${state.backfillRemaining ?? '?'} câu, đã vá +${state.backfillHealed || 0}) · ${topicLabel} (${state.targetIndex + 1}/${state.urls.length})`
              : `Chu kỳ ${state.cycle} · ${topicLabel} (${state.targetIndex + 1}/${state.urls.length}) · tổng ${state.rounds} lượt · +${state.added} câu mới`);
            let quiz;
            try {
              quiz = await request(state.urls[state.targetIndex]);
              transientErrors = 0;
            } catch (reqErr) {
              if (!stopped && state.settings.rawOnly && state.settings.autoResume && !isFatalAutoResumeError(reqErr)) {
                transientErrors++;
                const cooldownWait = Math.max(0, (state.blockedUntil || 0) - now());
                const retryMs = Math.max(cooldownWait, Math.min(90000, 15000 * transientErrors));
                record(`Lỗi tạm (${reqErr.message}); tự động tiếp tục sau ${Math.ceil(retryMs / 1000)}s.`);
                await pause(retryMs, `Mạng/máy chủ tạm bận; tự động tiếp tục`, 'request');
                continue;
              }
              throw reqErr;
            }
            const rich = capture(quiz.doc, quiz.url);
            state.readQuestions = (state.readQuestions || 0) + rich.length;
            if (!rich.length && state.settings.rawOnly) {
              const emptyReason = extractLmsEmptyPageReason(quiz.doc, quiz.url);
              if (emptyReason.kind === 'session_expired') {
                throw Object.assign(new Error(SESSION_EXPIRED_MSG), { code: 'SESSION_EXPIRED' });
              }
              if (emptyReason.kind === 'lms_locked' || emptyReason.kind === 'notice') {
                if (curStat) {
                  curStat.locked = true;
                  curStat.lockReason = emptyReason.message;
                  curStat.done = true;
                }
                record(`${topicLabel}: ${emptyReason.message} (bỏ qua chủ đề này).`);
                state.targetIndex++; state.roundInTarget = 0; state.stale = 0; await checkpoint();
                if (state.urls.every(u => statOf(u)?.locked)) {
                  throw Object.assign(new Error(`Tất cả chủ đề đang bị hệ thống LMS khóa: ${emptyReason.message}`), { code: 'LMS_LOCKED_ALL' });
                }
                continue;
              }
              if (curStat) curStat.emptyFails = (curStat.emptyFails || 0) + 1;
              if (state.urls.length > 1 && curStat && curStat.emptyFails < 2) {
                record(`${topicLabel}: ${emptyReason.message} (tạm chuyển sang chủ đề tiếp theo).`);
                state.targetIndex++; state.roundInTarget = 0; state.stale = 0; await checkpoint();
                continue;
              }
              if (curStat) {
                curStat.locked = true;
                curStat.lockReason = emptyReason.message;
                curStat.done = true;
              }
              state.targetIndex++; state.roundInTarget = 0; state.stale = 0; await checkpoint();
              if (!curStat || state.urls.every(u => statOf(u)?.locked)) {
                throw Object.assign(new Error(`Không đọc được câu hỏi ở tất cả chủ đề (${emptyReason.message}). Kiểm tra xem tài khoản có đang bị khóa 12 giờ hay không.`), { code: 'LMS_LOCKED_ALL' });
              }
              record(`${topicLabel}: ${emptyReason.message} (bỏ qua chủ đề này).`);
              continue;
            }
            if (rich.length && curStat) {
              curStat.emptyFails = 0;
              curStat.locked = false;
              curStat.lockReason = '';
            }
            step(`Đã đọc ${rich.length} câu (${topicLabel}); đang lưu vào ngân hàng…`);
            record(`Đọc được ${rich.length} câu từ ${topicLabel}${quiz.timeLimitSec ? ` (đề mới sau ${quiz.timeLimitSec}s)` : ''}.`);
            if (state.settings.rawOnly) {
              const beforeMissing = await getIncompleteQuestions();
              const result = await saveRaw(rich);
              const afterMissing = await getIncompleteQuestions();
              const healedNow = Math.max(0, beforeMissing.length - afterMissing.length);
              state.backfillRemaining = afterMissing.length;
              state.backfillHealed = (state.backfillHealed || 0) + healedNow;
              state.rounds++; state.scanned += rich.length; state.added += result.added; state.total = result.total;
              state.velocity = [...(state.velocity || []), result.added].slice(-24);
              if (curStat) {
                curStat.rounds = (curStat.rounds || 0) + 1;
                curStat.have = (curStat.have || 0) + result.added;
                curStat.stale = (result.added || healedNow) ? 0 : (curStat.stale || 0) + 1;
                curStat.nextFreshAt = now() + (Math.max(5, Number(quiz.timeLimitSec) || 300) + 2) * 1000;
                if (!state.settings.backfillOnly && !state.settings.continuous && curStat.poolSize > 0 && curStat.have >= curStat.poolSize) curStat.done = true;
              }
              state.targetIndex++; state.roundInTarget = 0; state.stale = 0; await checkpoint();
              await refreshBackfillButton();
              step(`Đã lưu ${rich.length} câu (${topicLabel}), thêm ${result.added} mới${healedNow ? `, vá +${healedNow} câu thiếu` : ''}.`);
              record(`Đã lưu xong bài ${state.rounds} (${topicLabel}): +${result.added} mới${healedNow ? `, vá +${healedNow} câu thiếu (còn ${afterMissing.length})` : ''}.`);
              if (result.added > 0 || healedNow > 0) pulseRoundSaved();
              if (state.settings.backfillOnly && afterMissing.length === 0) {
                record('Hoàn tất quét bù: đã tìm đủ cột và lựa chọn cho toàn bộ các câu thiếu!');
                break;
              }
              continue;
            }
            await saveRaw(rich);
            const form = quiz.doc.querySelector('form[action*="score_luyen_tap"]');
            if (!form || !rich.length) throw new Error('Không mở được đề. Learning Bit có thể chưa mở; hãy kiểm tra trực tiếp.');
            const bank = getBank(); rich.forEach(q => Q.mergeInto(bank, q));
            await QuizScanPolicy.withTimeout(saveBank(bank), operationTimeout, 'Lưu câu hỏi quá lâu. Tải lại tiện ích và tab đang mở.');
            const body = new URLSearchParams();
            form.querySelectorAll('input[type="hidden"][name]').forEach(el => { if (!el.disabled) body.append(el.name, el.value); });
            body.set('exam_started_at', new Date(now()).toISOString());
            body.set('practice_submit_event_sequence', '1'); body.set('practice_submit_event_at', new Date(now()).toISOString());
            if (state.uncertainAttempts.includes(body.get('id_de_luyen_tap'))) throw new Error('Đề trước vẫn đang mở và kết quả POST chưa rõ. Hãy kiểm tra/nộp bài trực tiếp trên web trước khi tiếp tục.');
            const action = new URL(form.getAttribute('action'), quiz.url);
            if (action.origin !== location.origin || !action.pathname.endsWith('/score_luyen_tap.html')) throw new Error('Đích nộp bài không hợp lệ.');
            state.pendingRound = { url: quiz.url, attemptId: body.get('id_de_luyen_tap'), at: new Date(now()).toISOString() }; await checkpoint();
            finishingRound = true;
            const score = await request(action.href, { method: 'POST', body });
            const result = await collect(score.doc, rich, score.url, true);
            if (!result.scanned) throw new Error('Không tìm thấy bảng kết quả. Các câu đã đọc vẫn được lưu.');
            finishingRound = false;
            state.pendingRound = null; state.rounds++; state.scanned += result.scanned;
            state.added += result.added; state.enriched += result.enriched;
            state.velocity = [...(state.velocity || []), result.added].slice(-24);
            const gained = result.added || result.enriched;
            if (curStat) {
              curStat.rounds = (curStat.rounds || 0) + 1;
              curStat.have = (curStat.have || 0) + result.added;
              curStat.stale = gained ? 0 : (curStat.stale || 0) + 1;
              if ((curStat.poolSize > 0 && curStat.have >= curStat.poolSize) || curStat.rounds >= state.settings.maxRounds || curStat.stale >= state.settings.staleLimit) {
                curStat.done = true;
              }
            }
            // Luân phiên thông minh qua cả 3 chủ đề thay vì kẹt ở 1 chủ đề 100 lượt!
            if (state.settings.interleave && state.urls.length > 1) {
              let foundNext = -1;
              for (let stepIdx = 1; stepIdx <= state.urls.length; stepIdx++) {
                const candIdx = (state.targetIndex + stepIdx) % state.urls.length;
                const candStat = statOf(state.urls[candIdx]);
                if (!candStat?.done) { foundNext = candIdx; break; }
              }
              if (foundNext === -1) {
                state.targetIndex = state.urls.length; // Tất cả chủ đề đã hoàn tất chu kỳ này
              } else {
                state.targetIndex = foundNext;
                const nextStat = statOf(state.urls[foundNext]);
                state.roundInTarget = nextStat?.rounds || 0;
                state.stale = nextStat?.stale || 0;
              }
            } else {
              state.roundInTarget++;
              state.stale = gained ? 0 : state.stale + 1;
            }
            state.total = Object.keys(getBank()).length; await checkpoint();
            record(`Đã lưu bài ${state.rounds} (${topicLabel}): +${result.added} mới, +${result.enriched} bổ sung.`);
            if (gained) pulseRoundSaved();
            if (stopped) break;
            if (state.rounds % 25 === 0) await pause(25000, 'Nghỉ 25 giây sau 25 lượt nộp nhanh', 'batch');
            else await pause(2500 + Math.floor(Math.random() * 1500), 'Chuyển sang chủ đề tiếp theo', 'round');
          }
          state.status = stopped ? 'stopped' : now() >= deadline ? 'time_limit' : 'cycle_complete';
          if (stopped) state.userStopped = true;
          state.phase = ''; state.currentStep = state.status === 'cycle_complete' ? 'Đã hoàn tất phạm vi quét trong phiên này.' : 'Phiên quét đã dừng.'; await checkpoint();
          show(`Đã dừng · ${state.rounds} lượt · +${state.added} câu mới · bổ sung ${state.enriched} bản ghi · Tổng ${state.settings.rawOnly ? state.total || 0 : Object.keys(getBank()).length}.`);
        });
      } catch (err) {
        finishingRound = false;
        let saved = false;
        const expired = isSessionExpiredError(err);
        const displayErr = expired ? SESSION_EXPIRED_MSG : err.message;
        if (state) {
          state.status = stopped ? 'stopped' : 'paused';
          if (stopped) state.userStopped = true;
          if (expired) state.sessionExpired = true;
          if (err?.code === 'LMS_LOCKED_ALL') state.lmsLockedAll = true;
          state.lastError = displayErr;
          state.currentStep = stopped ? 'Đã dừng theo yêu cầu.' : expired ? SESSION_EXPIRED_MSG : 'Tạm dừng do lỗi; xem nhật ký bên dưới.';
          try { await checkpoint(); saved = true; } catch {}
        }
        record(displayErr);
        if (expired) {
          sendDesktopNotification('QuizMaster - Phiên đăng nhập hết hạn', SESSION_EXPIRED_MSG);
        }
        const canAutoRetry = !stopped && !expired && saved && state?.settings?.rawOnly && state?.settings?.autoResume && !isFatalAutoResumeError(err);
        if (canAutoRetry) {
          scheduleAutoRetryMs = Math.max(20000, (state?.blockedUntil || 0) - now());
          show(`${displayErr} - Tự động tiếp tục sau ${Math.ceil(scheduleAutoRetryMs / 1000)} giây (không cần bấm)...`);
        } else if (expired) {
          show(SESSION_EXPIRED_MSG);
        } else {
          show(`${displayErr} ${saved ? 'Tiến độ đã được lưu; bấm Tiếp tục khi phù hợp.' : 'Phiên đã dừng; kiểm tra kết nối tiện ích rồi tải lại tab để tiếp tục.'}`);
        }
      } finally {
        if (scanToken) {
          try { await runtimeMessage({ type: 'quizmaster_scan_release', token: scanToken }, Math.min(operationTimeout, 3000)); } catch {}
          scanToken = null;
        }
        running = false; finishingRound = false; rawStart.disabled = false; if (backfillBtn) backfillBtn.disabled = false; stop.disabled = !scheduleAutoRetryMs;
        refreshBackfillButton().catch(() => {});
        resumeButton.disabled = !(state?.schema === 2 || (await readCheckpoint().catch(() => null))?.schema === 2);
        if (scheduleAutoRetryMs && !stopped) {
          clearAutoResumeTimer();
          autoResumeTimer = setTimeout(() => {
            autoResumeTimer = null;
            if (!stopped && !running) run(true);
          }, scheduleAutoRetryMs);
        }
      }
    }
    async function init() {
      const rich = capture(document);
      if (rich.length) await saveRaw(rich);
      const result = await collect(document, rich);
      if (rich.length) toast(`Đã lưu ${rich.length} câu trên trang vào kho.`);
      const courseDiscovery = await discoverAndSaveCourses(document, location.href).catch(() => null);
      // Trang làm bài chỉ cần HUD; bảng quét ở mọi trang chủ đề (chude_X / luyen_tap_learning_bit) và trang kết quả.
      const hasTopicLinks = !/luyentap\.php/i.test(location.pathname) && !!document.querySelector('a[href*="luyentap.php"]');
      if (!result.scanned && !/score|chude_\d+|luyen_tap_learning_bit/i.test(location.pathname) && !hasTopicLinks) return;
      if (document.getElementById('qm-collector-banner')) return;
      const activeCid = courseDiscovery?.discovered?.activeCourseId || courseIdFromUrl(location.href);
      const activeCourseTitle = activeCid && courseDiscovery?.store?.items?.[activeCid]?.title
        && !isGenericCourseTitle(courseDiscovery.store.items[activeCid].title)
        ? courseDiscovery.store.items[activeCid].title : '';
      const brandLabel = activeCourseTitle ? `QuizMaster · ${activeCourseTitle}` : 'QuizMaster';
      const banner = document.createElement('section');
      banner.id = 'qm-collector-banner';
      banner.innerHTML = `<div class="qm-mini-ribbon" id="qm-mini-ribbon">
          <span class="qm-mini-dot" aria-hidden="true"></span>
          <span id="qm-mini-text" class="qm-mini-text">QuizMaster</span>
          <button id="qm-mini-expand-btn" type="button">Mở rộng</button>
        </div>
        <div class="qm-bar"><strong class="qm-brand"></strong>
          <p id="qm-scan-progress" aria-live="polite"></p>
          <div class="qm-scan-actions">
            <button id="qm-start-raw" class="qm-primary" type="button" title="Chỉ đọc đề, không nộp bài. Đọc lần lượt mọi Learning Bit truy cập được.">Quét</button>
            <button id="qm-backfill-missing" type="button" hidden>Quét bù câu thiếu</button>
            <button id="qm-resume-scan" type="button" disabled>Tiếp tục</button>
            <button id="qm-stop-scan" type="button" disabled>Dừng</button>
            <button id="qm-btn-openpractice" type="button">Mở Kho</button>
            <button id="qm-mini-dock-btn" type="button" title="Thu gọn thanh quét thành dải 1 dòng">Thu gọn</button>
          </div></div>
        <div id="qm-lockout-banner" class="qm-lockout-banner" role="alert" hidden></div>
        <div id="qm-topic-pills" class="qm-topic-pills"></div>
        <div class="qm-status-line"><span id="qm-scan-metrics"></span><span id="qm-rest-status"></span><span id="qm-scan-step"></span></div>
        <details class="qm-settings"><summary>Cài đặt</summary>
          <label class="qm-url-label">Trang chủ đề hoặc bài luyện tập<input id="qm-practice-url" type="url"></label>
          <div class="qm-scan-settings">
            <label title="Mỗi yêu cầu cách nhau tối thiểu 2.5-3 giây (nhẹ nhàng tuyệt đối cho máy chủ)">Giãn cách (giây) <input id="qm-request-delay" type="number" min="2.5" step="0.5" max="300" value="3"></label>
            <label>Phiên tối đa (phút) <input id="qm-session-minutes" type="number" min="5" max="1440" value="240"></label>
            <label><input id="qm-continuous" type="checkbox" checked> Cào liên tục</label>
            <label title="Tự động tiếp tục phiên cào khi mở lại tab, F5, mất mạng tạm hoặc hết thời lượng phiên (chỉ dừng khi bạn bấm Dừng)"><input id="qm-auto-resume" type="checkbox" checked> Tự động tiếp tục</label>
            <label title="Tự căn chính xác theo đồng hồ TIME_LIMIT của từng đề nháp để lấy đề mới ngay lập tức mà KHÔNG nộp bài (bảo toàn 100% điều kiện đạt 80%)"><input id="qm-auto-ttl" type="checkbox" checked> Tự căn theo giờ đề mới (An toàn 80%)</label>
            <label>Nghỉ dự phòng (phút) <input id="qm-cycle-rest" type="number" min="1" max="120" value="5"></label>
            <button id="qm-apply-rest" type="button">Áp dụng</button>
          </div>
          <div class="qm-scan-settings">
            <label><input type="checkbox" id="qm-all-bits" checked> Quét tất cả chủ đề trong khóa</label>
            <label><input type="checkbox" id="qm-smart-interleave" checked> Luân phiên thông minh các chủ đề</label>
            <label>Lượt/chủ đề <input id="qm-round-limit" type="number" value="100" min="1" max="1000"></label>
            <label>Dừng sau lượt trùng <input id="qm-stale-limit" type="number" value="25" min="1" max="1000"></label>
          </div>
          <div class="qm-scan-settings"><button id="qm-rescan-page" type="button">Đọc lại trang này</button></div>
          <fieldset class="qm-ai"><legend>AI trả lời câu mới khi quét</legend>
            <div class="qm-scan-settings"><label>Dùng <select id="qm-ai-provider"></select></label><label>Effort <select id="qm-ai-effort"></select></label><label><input id="qm-ai-auto" type="checkbox"> Bật</label><span id="qm-ai-note"></span></div>
            <div class="qm-scan-settings"><label>Key Claude <input id="qm-ai-key" type="text" class="qm-secret" autocomplete="off" data-lpignore="true" spellcheck="false" placeholder="sk-ant-api03-…"></label><label>Model <select id="qm-ai-model"></select></label></div>
            <div class="qm-scan-settings"><label>Key Gemini <input id="qm-ai-gemini-key" type="text" class="qm-secret" autocomplete="off" data-lpignore="true" spellcheck="false" placeholder="AIza…"></label><label>Model <select id="qm-ai-gemini-model"></select></label></div>
          </fieldset>
          <details id="qm-scan-diagnostics"><summary>Nhật ký & Tốc độ</summary><div id="qm-velocity-wrap" class="qm-velocity-wrap"></div><ol id="qm-scan-log"></ol></details>
        </details>`;
      banner.querySelector('.qm-brand').textContent = brandLabel;
      const applyMiniDock = mini => {
        const isMini = !!mini;
        banner.classList.toggle('is-mini', isMini);
        const dockBtn = banner.querySelector('#qm-mini-dock-btn');
        if (dockBtn) dockBtn.textContent = isMini ? 'Mở rộng' : 'Thu gọn';
        try { localStorage.setItem(MINI_DOCK_KEY, isMini ? '1' : '0'); } catch {}
        renderDiagnostics();
      };
      try {
        if (localStorage.getItem(MINI_DOCK_KEY) === '1') banner.classList.add('is-mini');
      } catch {}
      banner.querySelector('#qm-mini-dock-btn')?.addEventListener('click', () => applyMiniDock(!banner.classList.contains('is-mini')));
      banner.querySelector('#qm-mini-expand-btn')?.addEventListener('click', () => applyMiniDock(false));
      // The site's fixed navbar is cleared by main's own top spacing.
      // Inserting before main hides our heading and adds another gap below us.
      (document.querySelector('main') || document.body).prepend(banner);
      progress = document.getElementById('qm-scan-progress');
      show(result.scanned ? `Đọc ${result.scanned} câu kết quả · +${result.added} mới · kho ${Object.keys(getBank()).length}` : `Sẵn sàng · kho ${Object.keys(getBank()).length} câu`);
      const lastPractice = sessionStorage.getItem('qm_last_practice_url') || '';
      const lastCourseId = courseIdFromUrl(lastPractice);
      const sameCourseLast = lastPractice && (!activeCid || !lastCourseId || lastCourseId === activeCid) ? lastPractice : '';
      let seed = sameCourseLast || [...document.querySelectorAll('a[href]')].find(a => a.href.includes('/luyentap.php'))?.href || '';
      if (!seed) {
        const courseLink = [...document.querySelectorAll('a[href]')].find(a => /chude_\d+\.html/.test(a.href));
        seed = /chude_\d+|luyentap/.test(location.pathname) ? location.href : courseLink?.href || '';
      }
      document.getElementById('qm-practice-url').value = seed;
      document.getElementById('qm-start-raw').addEventListener('click', () => run(false, true));
      document.getElementById('qm-backfill-missing')?.addEventListener('click', () => run(false, true, { backfillOnly: true }));
      document.getElementById('qm-resume-scan').addEventListener('click', () => run(true));
      const missingCountAtInit = await refreshBackfillButton();
      const saved = await readCheckpoint();
      savedPreview = saved?.origin === location.origin ? saved : null;
      let prefs = null;
      try { prefs = chrome.storage?.local?.get ? (await QuizScanPolicy.withTimeout(chrome.storage.local.get(restPrefsKey), operationTimeout))[restPrefsKey] : JSON.parse(localStorage.getItem(restPrefsKey) || 'null'); } catch {}
      if (prefs?.intervalMs) document.getElementById('qm-request-delay').value = prefs.intervalMs / 1000;
      else if (savedPreview?.settings?.intervalMs) document.getElementById('qm-request-delay').value = savedPreview.settings.intervalMs / 1000;
      const restDefaults = prefs || savedPreview?.settings;
      if (restDefaults) {
        const upgradeLegacyContinuous = !restDefaults.prefsVersion;
        document.getElementById('qm-continuous').checked = upgradeLegacyContinuous ? true : restDefaults.continuous !== false;
        document.getElementById('qm-cycle-rest').value = (restDefaults.cycleRestMs || 300000) / 60000;
        if (restDefaults.autoResume !== undefined) document.getElementById('qm-auto-resume').checked = !!restDefaults.autoResume;
        if (restDefaults.autoTtl !== undefined) document.getElementById('qm-auto-ttl').checked = !!restDefaults.autoTtl;
        if (upgradeLegacyContinuous) {
          const upgraded = { ...restSettings(), continuous: true, prefsVersion: 2 };
          if (chrome.storage?.local?.set) chrome.storage.local.set({ [restPrefsKey]: upgraded }).catch(() => {});
          else { try { localStorage.setItem(restPrefsKey, JSON.stringify(upgraded)); } catch {} }
        }
      }
      document.getElementById('qm-apply-rest').addEventListener('click', applyRestControls);
      for (const ctlId of ['qm-continuous', 'qm-auto-resume', 'qm-auto-ttl', 'qm-request-delay', 'qm-cycle-rest']) {
        document.getElementById(ctlId)?.addEventListener('change', applyRestControls);
      }
      initAISettings().catch(() => {});
      const topicMeta = await rememberTopics(document).catch(() => ({ names: {}, pools: {} }));
      // #18 Lockout Budget Guard on chude_*.html / luyen_tap_learning_bit.php / score pages
      let lockoutTick = null;
      const refreshCourseLockoutBanner = async () => {
        const el = document.getElementById('qm-lockout-banner');
        if (!el) return;
        const log = await readLockoutLog();
        const storedBits = await storageGet('quizmaster_bits', {});
        const topicTitles = { ...(storedBits || {}), ...(topicMeta?.names || {}) };
        const pageTopicKeys = new Set();
        for (const a of document.querySelectorAll('a[href*="luyentap.php"]')) {
          try {
            const lu = new URL(a.getAttribute('href'), location.href);
            const tk = Q.topicKeyOf({ sourceUrl: lu.href });
            if (tk) pageTopicKeys.add(tk);
          } catch {}
        }
        const keysToCheck = pageTopicKeys.size ? [...pageTopicKeys] : Object.keys(log).filter(k => k.startsWith(location.hostname + ':'));
        const nowMs = now();
        const warned = keysToCheck.map(tk => ({
          topicKey: tk,
          title: topicTitles[tk] || `Chủ đề ${tk.split(':')[1] || tk}`,
          status: computeLockoutStatus(log, tk, nowMs)
        })).filter(x => x.status.failCount >= 1);
        const visible = renderLockoutBanner(el, warned, nowMs);
        if (visible && !lockoutTick) {
          lockoutTick = setInterval(() => { refreshCourseLockoutBanner().catch(() => {}); }, 1000);
        } else if (!visible && lockoutTick) {
          clearInterval(lockoutTick);
          lockoutTick = null;
        }
      };
      refreshCourseLockoutBanner().catch(() => {});
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes[LOCKOUT_KEY]) refreshCourseLockoutBanner().catch(() => {});
        });
      }
      renderDiagnostics();
      document.getElementById('qm-resume-scan').disabled = saved?.schema !== 2 || saved.origin !== location.origin;
      if (location.hostname === 'learning2ne1.com') {
        document.getElementById('qm-resume-scan').disabled = !(saved?.origin === location.origin && saved?.settings?.rawOnly);
      }
      document.getElementById('qm-stop-scan').addEventListener('click', async () => {
        clearAutoResumeTimer();
        stopped = true;
        if (!finishingRound) client.cancel();
        if (!running && savedPreview) {
          savedPreview.userStopped = true;
          savedPreview.status = 'stopped';
          state = savedPreview;
          try { await checkpoint(); } catch {}
          document.getElementById('qm-stop-scan').disabled = true;
          show('Đã dừng theo yêu cầu. Bấm Tiếp tục hoặc Quét khi muốn chạy lại.');
          return;
        }
        show(finishingRound ? 'Đang hoàn tất và lưu lượt nộp hiện tại; sẽ dừng ngay sau đó…' : 'Đã yêu cầu dừng; đang hủy yêu cầu đọc hoặc kết thúc thời gian chờ…');
      });
      // Tự động tiếp tục không cần bấm trên trang learning2ne1 khi mở lại trang / F5 / mở từ nút Quét bù (#backfill)
      const wantsBackfill = location.hash === '#backfill' && missingCountAtInit > 0;
      const autoResumeEnabled = document.getElementById('qm-auto-resume')?.checked !== false;
      const shouldAutoContinue = isLiveLearningHost() && (wantsBackfill || (autoResumeEnabled && !savedPreview?.userStopped && !savedPreview?.sessionExpired && !savedPreview?.lmsLockedAll && savedPreview?.status !== 'cycle_complete' && (
        (savedPreview?.schema === 2 && savedPreview?.settings?.rawOnly && savedPreview?.status !== 'stopped') ||
        (!savedPreview && /chude_\d+|luyen_tap_learning_bit/i.test(location.pathname))
      )));
      if (shouldAutoContinue) {
        const hasCheckpoint = !wantsBackfill && !!(savedPreview?.schema === 2 && savedPreview?.settings?.rawOnly);
        document.getElementById('qm-stop-scan').disabled = false;
        show(wantsBackfill ? `Bắt đầu quét bù ${missingCountAtInit} câu thiếu cột/lựa chọn qua các chủ đề...` : hasCheckpoint ? 'Tự động tiếp tục phiên quét đã lưu...' : 'Tự động bắt đầu quét không cần bấm...');
        clearAutoResumeTimer();
        autoResumeTimer = setTimeout(() => {
          autoResumeTimer = null;
          if (!stopped && !running) run(hasCheckpoint, true, wantsBackfill ? { backfillOnly: true } : {});
        }, 1200);
      }
      window.addEventListener('online', () => {
        if (!isLiveLearningHost() || stopped || running) return;
        if (document.getElementById('qm-auto-resume')?.checked === false) return;
        if (autoResumeTimer) {
          clearAutoResumeTimer();
          run(true, true);
        }
      });
      document.getElementById('qm-rescan-page').addEventListener('click', async () => { const raw = await saveRaw(capture(document)); const r = await collect(document, rich); show(`Kho gốc ${raw.total} câu · Đã đọc lại ${r.scanned} câu · +${r.added} mới · Tổng ${Object.keys(getBank()).length}`); });
      document.getElementById('qm-btn-openpractice').addEventListener('click', () => window.open(chrome.runtime.getURL('practice.html') + (state?.settings?.rawOnly || location.hostname === 'learning2ne1.com' ? '#raw' : ''), '_blank'));
      // Some result tables are inserted after document_idle.
      let timer;
      const rootObserveTarget = document.body || document.documentElement;
      if (rootObserveTarget) {
        new MutationObserver(mutations => {
          if (!mutations.some(m => [...m.addedNodes].some(n => n.nodeType === 1 && (n.matches?.('tr,table,tbody') || n.querySelector?.('.practice-question-row'))))) return;
          clearTimeout(timer); timer = setTimeout(async () => { if (!running) await collect(document, rich); }, 400);
        }).observe(rootObserveTarget, { childList: true, subtree: true });
      }
    }
    // Cùng chỗ lưu với trang Kho (QuizAI.SETTINGS_KEY); background đọc để tự trả lời câu mới.
    async function initAISettings() {
      const box = document.querySelector('#qm-collector-banner .qm-ai');
      if (!globalThis.QuizAI || !hasChromeStorage()) { box?.remove(); return; }
      const A = globalThis.QuizAI, $ = id => document.getElementById(id);
      await A.bindSettingsForm(
        { provider: $('qm-ai-provider'), apiKey: $('qm-ai-key'), model: $('qm-ai-model'), geminiKey: $('qm-ai-gemini-key'), geminiModel: $('qm-ai-gemini-model'), effort: $('qm-ai-effort'), autoAnswer: $('qm-ai-auto') },
        {
          load: async () => (await chrome.storage.local.get(A.SETTINGS_KEY))[A.SETTINGS_KEY],
          save: v => chrome.storage.local.set({ [A.SETTINGS_KEY]: v }),
          onChange: v => { $('qm-ai-note').textContent = v.autoAnswer && !A.hasKey(v) ? `Cần key ${A.providerName(v)}` : ''; }
        });
    }
    return { init, capture, collect };
  }
  globalThis.QuizCollector = {
    create,
    lockout,
    courses,
    detectDrift,
    applyDriftCheck,
    isSessionExpiredResponse,
    isSessionExpiredError,
    extractLmsEmptyPageReason,
    renderVelocitySparklineSVG,
    formatMiniDockSummary,
    pulseRoundSaved,
    MINI_DOCK_KEY,
    SESSION_EXPIRED_MSG
  };
})();
