// QuizMaster Standalone Practice Application Logic
document.addEventListener("DOMContentLoaded", async () => {
  const Q = QuizCore;
  const typeLabels = { multiplechoice: 'Trắc nghiệm', match: 'Nối cột', sequences: 'Sắp xếp', fill: 'Điền từ' };
  let bankPage = 1;
  let bankPageSize = 20;
  let syllabusDocs = [];
  let activeDocId = null;
  let showSignalLab = false;
  let showHandbook = false;
  let activeLabTab = 'waves';
  let activeHealthModal = null;
  let modePillHandle = null;
  let labPillHandle = null;
  let segPillHandles = [];
  let scrollRingHandle = null;
  const pendingLocalDraftKeys = new Map();
  let huffmanHighlightHandle = null;
  let masteryTooltipHandle = null;
  let labHighlightCol = null;
  let labPacketAnimating = false;
  let labPausePacketAnimation = () => {};
  let lastLockedKey = null;
  // Câu vừa sửa (chưa chốt) ở lại tab đang xem dù không còn khớp bộ lọc; xóa khi người dùng tự đổi bộ lọc.
  const stickyKeys = new Set();
  // Ctrl+F chỉ tìm và tô sáng, không lọc danh sách: giữ nguyên phân trang và các câu khác.
  let finderQuery = '';
  let finderHitKeys = [];
  let finderHitQs = [];
  function draftSemanticSig(d) {
    if (!d || d.deleted) return 'EMPTY';
    return JSON.stringify({
      v: d.value ?? null,
      l: !!d.locked,
      by: d.by || '',
      ver: d.verify ? { vd: d.verify.verdict || '', cf: d.verify.confidence ?? null, sg: d.verify.suggested ?? null } : null,
      pr: d.provenBy || ''
    });
  }
  function templateNote(text) {
    const el = document.getElementById('bank-template-note');
    if (el) el.textContent = text;
  }
  let questionBank = [];
  let rawBank = [];
  let inventory = {all: [], answered: [], unanswered: []};
  const sourceLabels = {test: 'Trang test', real: 'Trang thật', unknown: 'Chưa rõ nguồn'};
  const statusLabels = {verified: 'Đáp án đầy đủ', partial: 'Đáp án một phần', missing: 'Chưa có đáp án'};
  const rawView = () => currentMode === "raw";
  const activeBank = () => rawView() ? inventory.all : inventory.answered;
  // Đáp án tạm của Claude/người dùng cho kho chưa có đáp án: tách riêng khỏi ngân hàng đã xác nhận.
  const AI = globalThis.QuizAI;
  const V = globalThis.QuizVerifier;
  const DB = globalThis.QuizDB;
  const QR = globalThis.QuizQR;
  const LAB = globalThis.QuizLab;
  const UI = globalThis.QuizUIPro;
  const STUDY = globalThis.QuizStudy;
  const RUNNER = globalThis.QuizRunner;
  let runnerState = RUNNER ? RUNNER.createDefaultState() : null;
  let runnerLockouts = {};
  let runnerBridgeReady = false;
  let runnerBridgeVersion = '';
  let runnerSwVerified = false;
  let runnerSwStale = false;
  let runnerBridgeReqSeq = 0;
  const runnerBridgePending = new Map();
  const webOpenedWindows = new Map();
  const webTopicQueries = { '31': '', '34': '', '45': '' };
  let webBridgeSyncTimer = null;
  const openRunnerLogs = new Set();
  let runnerUiBound = false;
  const extStore = typeof chrome !== 'undefined' && chrome.storage?.local && chrome.runtime?.id;
  if (extStore) runnerBridgeReady = true;
  let aiSettings = { ...(AI?.DEFAULTS || {}) }, aiDrafts = {}, aiBatchRunning = false, aiVerifyRunning = false;
  let aiBatchPaused = false;
  let khoAttempts = [], khoDeduction = {}, pendingAttempt = null;
  // Kho lượt cũ (lượt vượt 500 lượt mới nhất, tối đa 10000 lượt tổng): extension lưu trong chrome.storage, web lưu trong IndexedDB.
  let khoArchive = [];
  const ATTEMPT_ARCHIVE_KEY = 'quizmaster_attempts_archive';
  const archIdb = {
    open() {
      return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('no idb')); return; }
        const req = indexedDB.open('quizmaster_archive', 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },
    async get() {
      const db = await this.open();
      return new Promise(resolve => { const r = db.transaction('kv').objectStore('kv').get(ATTEMPT_ARCHIVE_KEY); r.onsuccess = () => resolve(Array.isArray(r.result) ? r.result : []); r.onerror = () => resolve([]); });
    },
    async set(list) {
      const db = await this.open();
      return new Promise(resolve => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(list, ATTEMPT_ARCHIVE_KEY); tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); });
    }
  };
  async function loadArchive() {
    try { khoArchive = extStore ? ((await chrome.storage.local.get(ATTEMPT_ARCHIVE_KEY))[ATTEMPT_ARCHIVE_KEY] || []) : await archIdb.get(); } catch { khoArchive = []; }
    return khoArchive;
  }
  async function saveArchive(list) {
    khoArchive = Array.isArray(list) ? list : [];
    try { if (extStore) await chrome.storage.local.set({ [ATTEMPT_ARCHIVE_KEY]: khoArchive }); else await archIdb.set(khoArchive); } catch {}
  }
  async function archiveAdd(list, opts = {}) {
    if (!Array.isArray(list) || !list.length || !window.QuizSync?.mergeArchive) return;
    await saveArchive(QuizSync.mergeArchive(khoArchive, list, opts));
  }
  // Lượt hiển thị trong Lịch sử: 500 lượt gần nhất cộng kho lượt cũ, bỏ trùng theo id.
  function allAttemptsForHistory() {
    const map = new Map();
    for (const a of [...(khoArchive || []), ...(khoAttempts || [])]) if (a?.id && Array.isArray(a.items)) map.set(a.id, a);
    return [...map.values()];
  }
  // Khai báo sớm: thẻ Kho có thể được vẽ (kèm trích dẫn lượt) trước khi chạy tới phần Lịch sử lượt.
  const histTopicName = tk => topicNames[tk] || (tk ? `Learning Bit ${String(tk).split(':')[1] || tk}` : 'Chưa rõ topic');
  const histScore = a => (Number.isFinite(Number(a?.scorePct)) ? Math.round(Number(a.scorePct)) : (a?.total ? Math.round((a.correct || 0) / a.total * 100) : 0));
  const histWhen = a => { const d = new Date(a?.at || a?.recordedAt || 0); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('vi-VN', { hour12: false }); };
  let citeIndex = null, citeIndexSig = '';
  let userNotes = {};
  let khoMeta = {};
  let familyGroupMode = false;
  let flaggedQuizIdx = new Set();
  let activeDrill = null;
  let lastResultRows = [];
  let activeResFilter = 'all';
  const tutorChats = new Map();
  const distractorCache = new Map();
  const openSubPanels = new Map();
  let computeWorker = null;
  let computeWorkerBroken = false;
  let computeReqSeq = 0;
  const computePending = new Map();
  let searchIndex = null;
  let searchIndexDirty = true;
  const tabInstanceId = 'tab_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  let liveBroadcast = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      liveBroadcast = new BroadcastChannel('quizmaster_live_v1');
    }
  } catch {}
  let khoCompactView = false;
  try { khoCompactView = localStorage.getItem('qm_kho_view') === 'compact'; } catch {}
  let compactSort = { sortKey: '', sortDir: 'desc' };
  let liveSyncState = { dot: '', text: 'Cục bộ', sub: 'Đồng bộ' };
  const formatAcademic = s => (UI && typeof UI.formatAcademicText === 'function') ? UI.formatAcademicText(s) : escapeHtml(s);
  const shortRelTime = iso => (UI && typeof UI.formatShortRelativeTime === 'function')
    ? UI.formatShortRelativeTime(iso)
    : { short: formatTimeAgo(iso), full: formatFullDateTime(iso) };
  let khoFamilies = { families: [], keyToFamily: {} };
  let fsrsCards = {};
  let activeExamSession = null;
  let activeExamDurationSec = 300;
  let realtimeHandle = null;
  let commandPalette = null;
  let quickFinder = null;
  let keyboardReview = null;
  let syncApi = null;
  let tablePreviewHandle = null;
  let matchHoverHandle = null;
  document.body.dataset.env = extStore ? 'ext' : 'web'; // web: mở bằng link, không cần extension
  // (#10) Đăng ký Service Worker ngoại tuyến trong môi trường Web PWA (tự cập nhật khi có bản Vercel mới)
  if (!extStore && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    const hadController = !!navigator.serviceWorker.controller;
    let swReloaded = false;
    const reloadOnSwUpdate = ver => {
      if (swReloaded) return;
      const tag = String(ver || 'v3.4.68');
      try {
        if (sessionStorage.getItem('qm_sw_reloaded') === tag) return;
        sessionStorage.setItem('qm_sw_reloaded', tag);
      } catch {}
      swReloaded = true;
      location.reload();
    };
    navigator.serviceWorker.addEventListener?.('controllerchange', () => {
      if (hadController) reloadOnSwUpdate('v3.4.68');
    });
    navigator.serviceWorker.addEventListener?.('message', ev => {
      if (ev.data?.type === 'QUIZMASTER_SW_UPDATED') reloadOnSwUpdate(ev.data.version);
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
      reg?.update?.().catch(() => {});
    }).catch(() => {});
  }
  let webSyncTimer = null, scheduleWebSync = () => {};
  // Mốc xóa dữ liệu: nơi bấm "Xóa dữ liệu trên máy này" ghi mốc mới; mọi tab Kho khác tự tải lại để không ghi/nhập lại dữ liệu cũ.
  let epochAtLoad = null;
  const epochNow = async () => extStore ? (await chrome.storage.local.get('quizmaster_epoch')).quizmaster_epoch || 0 : Number(localStorage.getItem('quizmaster_epoch') || 0);
  let khoDeleted = {};            // key -> { deleted, drev, at }: câu bị xóa chỉ bị ẩn, khôi phục được
  const selected = new Set();     // các câu đang tick chọn (để xóa hàng loạt)
  const renderedRaw = new Map();
  let topicNames = {};
  const topicName = q => { const k = Q.topicKeyOf(q); return topicNames[k] || Q.cleanTopic(q.learningBit) || (k ? `Learning Bit ${k.split(':')[1]}` : 'Chưa có chủ đề'); };
  let currentQuiz = [];
  let currentIndex = 0;
  let userAnswers = {};
  let quizStartTime = Date.now();
  let timerInterval = null;
  let realtimeInterval = null;
  let examTimeLeft = 15 * 60; // 15 phút cho thi thử
  let practiceElapsed = 0; // thời gian làm bài luyện tập
  let currentMode = "practice"; // "practice" | "exam" | "bank"
  let currentView = "quiz"; // "quiz" | "results" | "bank"

  // DOM Elements
  const headerBankCount = document.getElementById("header-bank-count");
  const timerBox = document.getElementById("timer-box");
  const timerIcon = document.getElementById("timer-icon");
  const timerDisplay = document.getElementById("timer-display");
  const btnRestart = document.getElementById("btn-restart-quiz");
  const qTitle = document.getElementById("q-title");
  const qTypeBadge = document.getElementById("q-type-badge");
  const qBody = document.getElementById("q-body");
  const hintCard = document.getElementById("hint-card");
  const hintAnswerText = document.getElementById("hint-answer-text");
  const currentQNum = document.getElementById("current-q-num");
  const totalQNum = document.getElementById("total-q-num");
  const btnPrev = document.getElementById("btn-prev-q");
  const btnNext = document.getElementById("btn-next-q");
  const chkAutoHint = document.getElementById("chk-auto-hint");
  const paletteGrid = document.getElementById("palette-grid");
  const paletteProgress = document.getElementById("palette-progress");

  // Sections
  const quizSection = document.getElementById("quiz-section");
  const resultsSection = document.getElementById("results-section");
  const bankSection = document.getElementById("bank-section");
  const docsSection = document.getElementById("docs-section");
  const runnerSection = document.getElementById("runner-section");
  const historySection = document.getElementById("history-section");
  // Ô tìm kiếm dính ngay dưới header (header cao hơn khi xuống dòng).
  new ResizeObserver(([e]) => document.documentElement.style.setProperty("--qm-sticky-top", e.target.offsetHeight + "px")).observe(document.querySelector(".app-header"));

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async function trackDailyActivity(kind = 'review', delta = 1) {
    const dk = todayKey();
    if (DB && typeof DB.recordDailyActivity === 'function') {
      try { await DB.recordDailyActivity(dk, { [kind]: delta }); return; } catch {}
    }
    try {
      const map = JSON.parse(localStorage.getItem('qm_activity_map') || '{}');
      map[dk] = (Number(map[dk]) || 0) + delta;
      localStorage.setItem('qm_activity_map', JSON.stringify(map));
    } catch {}
  }

  async function loadUserNotes() {
    let loaded = {};
    if (extStore) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'quizmaster_notes_get_all' });
        if (res?.ok && res.notes) loaded = res.notes;
      } catch {}
    } else if (DB && typeof DB.getAllNotes === 'function') {
      try { loaded = (await DB.getAllNotes()) || {}; } catch {}
    }
    if (!Object.keys(loaded).length) {
      try { loaded = JSON.parse(localStorage.getItem('qm_notes_app') || '{}'); } catch {}
    }
    userNotes = loaded && typeof loaded === 'object' ? loaded : {};
  }

  const explainOpenKeys = new Set();
  // Ghi nhớ khung Giải thích người dùng tự mở/đóng, để thẻ vẽ lại (đồng bộ, tự cập nhật) không tự đóng nó. "toggle" không nổi bọt nên bắt ở pha capture.
  document.addEventListener('toggle', e => {
    const k = e.target?.matches?.('details.qm-explain') && e.target.dataset.explainKey;
    if (k) { if (e.target.open) explainOpenKeys.add(k); else explainOpenKeys.delete(k); }
  }, true);
  async function saveUserNote(key, patch) {
    if (!key) return null;
    const prev = userNotes[key] || { key, text: '', tags: [], pinned: false };
    const next = {
      ...prev,
      ...patch,
      key,
      tags: Array.isArray(patch.tags) ? [...new Set(patch.tags.map(t => String(t).trim()).filter(Boolean))] : (prev.tags || []),
      updatedAt: new Date().toISOString()
    };
    userNotes[key] = next;
    if (extStore) {
      try { await chrome.runtime.sendMessage({ type: 'quizmaster_notes_save', key, note: next }); } catch {}
    } else if (DB && typeof DB.saveNote === 'function') {
      try { await DB.saveNote(key, next); } catch {}
    }
    try { localStorage.setItem('qm_notes_app', JSON.stringify(userNotes)); } catch {}
    return next;
  }

  function runComputeWorker(op, payload) {
    const fallback = () => {
      if (!V) return null;
      if (op === 'solveAttempts') return V.solveAttempts(payload.attempts || [], payload.opts || {});
      if (op === 'clusterFamilies') return typeof V.clusterQuestionFamilies === 'function' ? V.clusterQuestionFamilies(payload.questions || [], payload.drafts || {}) : { families: [], keyToFamily: {} };
      if (op === 'findNearDuplicates') return typeof V.findNearDuplicates === 'function' ? V.findNearDuplicates(payload.questions || [], payload.opts || {}) : { pairs: [], duplicateKeys: [] };
      return null;
    };
    if (computeWorkerBroken || typeof Worker !== 'function' || location.protocol === 'file:') {
      return Promise.resolve(fallback());
    }
    try {
      if (!computeWorker) {
        computeWorker = new Worker('compute-worker.js');
        computeWorker.addEventListener('message', e => {
          const msg = e.data;
          if (!msg || !computePending.has(msg.id)) return;
          const entry = computePending.get(msg.id);
          computePending.delete(msg.id);
          if (msg.ok) entry.resolve(msg.result);
          else entry.resolve(entry.fallback());
        });
        computeWorker.addEventListener('error', () => {
          computeWorkerBroken = true;
          try { computeWorker.terminate(); } catch {}
          computeWorker = null;
          for (const [, entry] of computePending) entry.resolve(entry.fallback());
          computePending.clear();
        });
      }
      const id = ++computeReqSeq;
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          if (computePending.has(id)) {
            computePending.delete(id);
            resolve(fallback());
          }
        }, 4000);
        computePending.set(id, {
          fallback,
          resolve: val => { clearTimeout(timer); resolve(val); }
        });
        computeWorker.postMessage({ id, op, payload });
      });
    } catch {
      computeWorkerBroken = true;
      return Promise.resolve(fallback());
    }
  }

  function formatWithHighlight(rawText, highlightTerms = []) {
    const formatted = formatAcademic(rawText);
    if (highlightTerms?.length && UI?.highlightQueryHtml) {
      return UI.highlightQueryHtml(formatted, highlightTerms);
    }
    return formatted;
  }

  function extractHighlightTerms(queryStr) {
    const q = String(queryStr || '').trim();
    if (!q) return [];
    const parsed = UI?.parseSearchQuery ? UI.parseSearchQuery(q) : null;
    const raw = parsed ? [...(parsed.terms || []), ...(parsed.phrases || [])] : [q];
    return raw.map(t => String(t || '').replace(/^#(?=\d)/, '').trim()).filter(Boolean);
  }

  function formatQuestionStemHtml(rawText, highlightTerms = []) {
    const src = String(rawText ?? '');
    let html = '';
    const traps = V?.detectTrapPhrases ? V.detectTrapPhrases(src) : null;
    if (traps?.hasTrap && traps.matches?.length) {
      let cursor = 0;
      for (const m of traps.matches) {
        if (m.index < cursor) continue;
        if (m.index > cursor) html += formatAcademic(src.slice(cursor, m.index));
        const seg = src.slice(m.index, m.index + m.length);
        html += `<span class="qm-trap-phrase qm-trap-mark" title="Từ khóa dễ bẫy (${escapeHtml(m.kind)})">${formatAcademic(seg)}</span>`;
        cursor = m.index + m.length;
      }
      if (cursor < src.length) html += formatAcademic(src.slice(cursor));
    } else {
      html = formatAcademic(src);
    }
    if (highlightTerms?.length && UI?.highlightQueryHtml) {
      html = UI.highlightQueryHtml(html, highlightTerms);
    }
    return html;
  }

  function downloadTextFile(content, filename, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // 1. Initial Data Loading
  initThemeAndWorkbench();
  await initAI();
  await initSyllabus();
  await loadFsrsCards();
  await loadUserNotes();
  await initData();
  await initSync().catch(err => console.warn('[QuizMaster] sync UI', err));
  initDelete();
  initClockSystem();
  setupEvents();
  initRunnerMonitorUI();
  initProWorkbench();
  initV3ShellEnhancements();

  async function initData() {
    let extensionBank = [], extensionRaw = [];
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      try {
        const res = await new Promise(r => chrome.storage.local.get(["quizmaster_bank", "quizmaster_raw_bank"], r));
        extensionRaw = Object.values(res?.quizmaster_raw_bank || {});
        if (res && res.quizmaster_bank) {
          extensionBank = Object.values(res.quizmaster_bank);
        }
      } catch (e) {}
    }

    let localBank = [];
    const saved = extStore ? null : localStorage.getItem("quizmaster_bank_app");
    if (saved) {
      try { 
        const parsed = JSON.parse(saved);
        localBank = Array.isArray(parsed) ? parsed : Object.values(parsed);
      } catch (err) {}
    }

    let defaultData = null;
    try {
      const res = await fetch("question_bank.json?t=" + Date.now());
      defaultData = await res.json();
    } catch (e) {
      if (window.DEFAULT_QUESTION_BANK && Array.isArray(window.DEFAULT_QUESTION_BANK)) {
        defaultData = window.DEFAULT_QUESTION_BANK;
      }
    }

    questionBank = Object.values(Q.bankFrom(defaultData, localBank, extensionBank));

    let savedRaw = [];
    if (!extStore) try { savedRaw = JSON.parse(localStorage.getItem('quizmaster_raw_bank_app') || '[]'); } catch {}
    let bundledRaw = [];
    try {
      const res = await fetch('raw_question_bank.json?t=' + Date.now());
      if (res.ok) bundledRaw = await res.json();
    } catch {}
    rawBank = Object.values(Q.rawBankFrom(questionBank, bundledRaw, savedRaw, extensionRaw));
    mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank));
    updateInventory();

    // Ensure all questions have createdAt
    const now = Date.now();
    questionBank.forEach((item, idx) => {
      if (!item.createdAt) {
        item.createdAt = new Date(now - (questionBank.length - idx) * 10 * 60 * 1000).toISOString();
      }
    });

    // Sort questions newest first by default
    sortBankQuestions("newest");
    mirrorSet("quizmaster_bank_app", JSON.stringify(questionBank));
    updateInventory();
  }

  function isDeleted(q) { return [Q.keyOf(q), ...(q.mergedKeys || [])].some(k => khoDeleted[k]?.deleted); }
  // Bản sao dữ liệu trong localStorage của trang chỉ dùng cho bản web (nơi không có chrome.storage). Trong extension, localStorage dùng chung
  // cho mọi tab Kho nên một tab cũ có thể ghi lại dữ liệu đã xóa; chrome.storage là nguồn duy nhất.
  function mirrorSet(key, value) { if (!extStore) localStorage.setItem(key, value); }
  function refreshFamilyClusters() {
    if (V && typeof V.clusterQuestionFamilies === 'function') {
      khoFamilies = V.clusterQuestionFamilies(activeBank(), aiDrafts) || { families: [], keyToFamily: {} };
    } else {
      khoFamilies = { families: [], keyToFamily: {} };
    }
  }
  function updateLiveStatusPill(patch = {}) {
    liveSyncState = { ...liveSyncState, ...patch };
    const dot = document.getElementById('kho-live-dot');
    const txt = document.getElementById('kho-live-text');
    const sub = document.getElementById('kho-live-sub');
    if (dot) {
      dot.classList.remove('is-live', 'is-syncing', 'is-error');
      if (liveSyncState.dot) dot.classList.add(liveSyncState.dot);
    }
    if (txt) txt.textContent = `${liveSyncState.text} · ${inventory.all.length} câu`;
    if (sub && liveSyncState.sub !== undefined) sub.textContent = liveSyncState.sub;
  }

  function markSearchIndexDirty() {
    searchIndexDirty = true;
  }

  function getFreshSearchIndex() {
    if ((searchIndexDirty || !searchIndex) && UI && typeof UI.createSearchIndex === 'function') {
      searchIndex = UI.createSearchIndex(inventory.all, {
        keyOf: Q.keyOf,
        extraText: q => {
          const d = khoAnswer(q);
          const ans = d?.value && UI.formatAnswerValue ? UI.formatAnswerValue(q, d.value) : (q.answer || '');
          return [topicName(q), q.questionId ? '#' + q.questionId : '', ans].filter(Boolean).join(' ');
        }
      });
      searchIndexDirty = false;
    }
    return searchIndex;
  }

  function notifyLiveDataChange({ keys = [], broadcast = null } = {}) {
    markSearchIndexDirty();
    if (quickFinder?.isOpen?.()) quickFinder.refresh?.();
    if (currentView === 'quiz' && typeof updateCurrentQuizHint === 'function') {
      try { updateCurrentQuizHint(); } catch {}
    }
    if (broadcast && liveBroadcast) {
      try { liveBroadcast.postMessage({ senderId: tabInstanceId, ...broadcast }); } catch {}
    }
    return keys;
  }

  function applySurgicalBankUpdate(changedKeys = [], { forceFull = false } = {}) {
    if (currentView !== 'bank' || !rawView()) return;
    const unique = [...new Set((changedKeys || []).filter(Boolean))];
    if (forceFull || familyGroupMode || unique.length === 0 || unique.length > 10) {
      renderBankExplorer({ animate: false });
      return;
    }
    let patchedAny = false;
    for (const k of unique) {
      if (patchSingleCard(k)) patchedAny = true;
    }
    const summary = updateKhoSummaryCounts();
    const grid = document.getElementById('bank-items-grid');
    const visibleCards = grid ? grid.querySelectorAll('.kho-card, .qm-compact-row').length : 0;
    if (visibleCards === 0 && summary.filtered.length > 0) {
      renderBankExplorer({ animate: false });
    } else if (!patchedAny && visibleCards === 0 && summary.filtered.length === 0) {
      renderEmptyState(0, summary.anomalyKeySet.size);
    }
    paintBulk(summary.filtered);
  }

  function updateInventory() {
    const split = Q.splitBanks(questionBank, rawBank);
    const curGroup = syncApi?.read?.()?.group || '';
    const primaryIsTestGroup = Boolean(window.QuizSync?.isTestGroup?.(curGroup) || String(curGroup).endsWith('-test'));
    const inPrimaryLane = q => primaryIsTestGroup || !Q.keyOf(q).startsWith('site:test.learning2ne1.com:');
    const gone = split.all.filter(q => inPrimaryLane(q) && isDeleted(q));
    const keep = q => inPrimaryLane(q) && !isDeleted(q);
    inventory = { all: split.all.filter(keep), answered: split.answered.filter(keep), unanswered: split.unanswered.filter(keep), deleted: gone };
    markSearchIndexDirty();
    refreshFamilyClusters();
    if (headerBankCount) headerBankCount.textContent = inventory.answered.length;
    document.getElementById('header-raw-count').textContent = inventory.all.length;
    updateLiveStatusPill();
    populateExamTopics();
    updateFsrsBanner();
    updateAICostPreview();
    if (quickFinder?.isOpen?.()) quickFinder.refresh?.();
    if (typeof renderRunnerMonitor === 'function' && (currentView === 'runner' || document.getElementById('header-runner-badge'))) {
      renderRunnerMonitor();
    }
  }

  function formatTimeAgo(dateStr) {
    if (!dateStr) return "Ban đầu";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "Ban đầu";
    const now = new Date();
    const diffSec = Math.floor((now - d) / 1000);
    if (diffSec < 45) return "Vừa thêm xong";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} phút trước`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} giờ trước`;
    if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} ngày trước`;
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const year = d.getFullYear();
    const hour = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${hour}:${min} ${day}/${month}/${year}`;
  }

  function formatFullDateTime(dateStr) {
    if (!dateStr) return "Không rõ thời gian";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "Không rõ thời gian";
    return d.toLocaleString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      day: "2-digit",
      month: "2-digit",
      year: "numeric"
    });
  }

  function sortBankQuestions(order = "newest") {
    activeBank().sort((a, b) => {
      if (order === 'topic') {
        const cmp = topicName(a).localeCompare(topicName(b), 'vi');
        if (cmp !== 0) return cmp;
      }
      if (order === 'pinned') {
        const pa = userNotes[Q.keyOf(a)]?.pinned ? 1 : 0;
        const pb = userNotes[Q.keyOf(b)]?.pinned ? 1 : 0;
        if (pa !== pb) return pb - pa;
      }
      const timeA = new Date(a.createdAt || a.updatedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.updatedAt || 0).getTime();
      return order === "oldest" ? (timeA - timeB) : (timeB - timeA);
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.quizmaster_raw_bank) {
        rawBank = Object.values(Q.rawBankFrom(rawBank, changes.quizmaster_raw_bank.newValue));
        mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank));
        updateInventory();
        if (currentView === 'bank') renderBankExplorer();
      }
      if (area === 'local' && changes.quizmaster_bank) {
        questionBank = Object.values(Q.bankFrom(questionBank, changes.quizmaster_bank.newValue));
        mirrorSet('quizmaster_bank_app', JSON.stringify(questionBank));
        updateInventory();
        if (currentView === 'bank') renderBankExplorer();
      }
    });
  }

  // 2. Study Pool, FSRS / SM-2 (#17), & Realistic Exam Simulator (#16)
  function getStudyPool() {
    const all = inventory.all.length ? inventory.all : questionBank;
    const withAnswer = all.filter(q => Q.expected(q) !== null || !!khoAnswer(q)?.value);
    return withAnswer.length ? withAnswer : all;
  }

  function populateExamTopics() {
    const sel = document.getElementById('exam-topic-select');
    if (!sel) return;
    const prev = sel.value || 'all';
    const counts = new Map();
    for (const q of getStudyPool()) {
      const tk = Q.topicKeyOf(q) || topicName(q);
      const label = topicName(q);
      const cur = counts.get(tk) || { key: tk, label, count: 0 };
      cur.count++;
      counts.set(tk, cur);
    }
    const items = [...counts.values()].sort((a, b) => a.label.localeCompare(b.label, 'vi'));
    sel.innerHTML = `<option value="all">Tất cả chủ đề (${getStudyPool().length})</option>` +
      items.map(t => `<option value="${escapeHtml(t.key)}">${escapeHtml(t.label)} (${t.count})</option>`).join('');
    sel.value = items.some(t => t.key === prev) ? prev : 'all';
  }

  // Trang Thi thử gồm 4 phần: 3 chủ đề (31, 34, 45) và Tổng hợp toàn bộ; mỗi phần thi toàn bộ câu của phần đó.
  const EXAM_PART_BITS = ['31', '34', '45'];
  function examPartPool(key) {
    const all = inventory.all.length ? inventory.all : getStudyPool();
    return key === 'all' ? all : all.filter(q => (Q.topicKeyOf(q) || '').endsWith(`:${key}`));
  }
  function renderExamParts() {
    const box = document.getElementById('exam-parts');
    if (!box) return;
    const cur = document.getElementById('exam-topic-select')?.value || 'all';
    const full = document.getElementById('exam-sim-preset')?.value === 'full';
    const activeKey = !full ? '' : (cur === 'all' ? 'all' : (EXAM_PART_BITS.find(b => cur.endsWith(`:${b}`) || cur === b) || ''));
    const parts = EXAM_PART_BITS.map(bit => {
      const qs = examPartPool(bit);
      return { key: bit, label: qs[0] ? topicName(qs[0]) : (topicNames[`learning2ne1.com:${bit}`] || `Chủ đề ${bit}`), n: qs.length };
    });
    parts.push({ key: 'all', label: 'Tổng hợp toàn bộ', n: examPartPool('all').length });
    box.innerHTML = parts.map(p => `<button type="button" class="qm-exam-part${activeKey === p.key ? ' is-active' : ''}" data-exam-part="${escapeHtml(p.key)}" aria-pressed="${activeKey === p.key}"${p.n ? '' : ' disabled'}><b>${escapeHtml(p.label)}</b><span>${p.n} câu${p.key === 'all' ? '' : ' · thi cả chủ đề'}</span></button>`).join('');
  }
  function startExamPart(key) {
    const sel = document.getElementById('exam-topic-select'), preset = document.getElementById('exam-sim-preset');
    if (!sel || !preset || !examPartPool(key).length) return;
    const opt = key === 'all' ? 'all' : [...sel.options].map(o => o.value).find(v => v.endsWith(`:${key}`) || v === key);
    if (!opt) return;
    sel.value = opt;
    preset.value = 'full';
    startNewQuiz();
    startModeTimer();
    renderExamParts();
  }

  function updateExamHistorySummary() {
    const el = document.getElementById('exam-history-summary');
    if (!el || !UI?.examHistory) return;
    const st = UI.examHistory.summarize();
    el.textContent = st.totalAttempts
      ? `Đã thi ${st.totalAttempts} lượt | Đạt >=80%: ${st.passRatePct}% | TB: ${st.avgScorePct}% | Chuỗi đạt: ${st.streak}`
      : 'Chưa có lượt thi thử nào (mốc đạt: 80%).';
  }

  async function loadFsrsCards() {
    let loaded = {};
    if (DB && typeof DB.getAllStudyCards === 'function') {
      try { loaded = (await DB.getAllStudyCards()) || {}; } catch {}
    }
    if (!Object.keys(loaded).length) {
      try { loaded = JSON.parse(localStorage.getItem('qm_fsrs_cards') || '{}'); } catch {}
    }
    fsrsCards = loaded && typeof loaded === 'object' ? loaded : {};
    updateFsrsBanner();
  }

  async function saveFsrsCard(key, card) {
    if (!key || !card) return;
    fsrsCards[key] = card;
    if (DB && typeof DB.saveStudyCard === 'function') {
      try { await DB.saveStudyCard(key, card); } catch {}
    }
    try { localStorage.setItem('qm_fsrs_cards', JSON.stringify(fsrsCards)); } catch {}
    updateFsrsBanner();
  }

  function updateFsrsBanner() {
    const el = document.getElementById('practice-fsrs-stats');
    if (!el || !UI?.getReviewStats) return;
    const st = UI.getReviewStats(getStudyPool(), fsrsCards, Date.now());
    el.textContent = `Đến hạn: ${st.dueCount} | Mới: ${st.newCount} | Sổ tay hay sai: ${st.mistakeCount} | Đã thuộc: ${st.masteredCount}`;
  }

  function updateCurrentFsrsCardMeta() {
    const bar = document.getElementById('fsrs-rating-bar');
    const meta = document.getElementById('fsrs-card-meta');
    if (!bar) return;
    const q = currentQuiz[currentIndex];
    const show = currentMode === 'practice' && !!q && !!UI?.scheduleReview;
    bar.hidden = !show;
    bar.classList.toggle('hidden', !show);
    if (!show || !meta) return;
    const card = fsrsCards[Q.keyOf(q)];
    if (!card) {
      meta.textContent = 'Thẻ mới (chưa ôn)';
      return;
    }
    const dueStr = card.dueAt <= Date.now()
      ? 'Đến hạn ngay'
      : `Ôn lại sau ${card.intervalDays >= 1 ? card.intervalDays + ' ngày' : Math.max(1, Math.round((card.dueAt - Date.now()) / 60000)) + ' phút'}`;
    meta.textContent = `${dueStr} | Ease ${card.ease} | Lượt: ${card.reviews || 0}${card.lapses ? ` | Quên: ${card.lapses}` : ''}`;
  }

  async function rateCurrentFsrs(quality) {
    const q = currentQuiz[currentIndex];
    if (!q || !UI?.scheduleReview) return;
    const key = Q.keyOf(q);
    const next = UI.scheduleReview(fsrsCards[key], quality, Date.now());
    await saveFsrsCard(key, next);
    trackDailyActivity('fsrs', 1).catch(() => {});
    updateCurrentFsrsCardMeta();
    if (currentIndex < currentQuiz.length - 1) {
      renderQuestion(currentIndex + 1);
    }
  }

  function renderActiveDrill() {
    if (!activeDrill) return;
    const hintCardEl = document.getElementById('hint-card');
    const fsrsBarEl = document.getElementById('fsrs-rating-bar');
    if (hintCardEl) hintCardEl.style.display = 'none';
    if (fsrsBarEl) { fsrsBarEl.hidden = true; fsrsBarEl.classList.add('hidden'); }
    qTitle.textContent = activeDrill.kind === 'flashcard'
      ? 'Thẻ lật ghi nhớ (Flashcard FSRS)'
      : activeDrill.kind === 'cloze'
        ? 'Luyện điền khuyết nhanh (Cloze Typing Drill)'
        : 'Đua ghép cặp tốc độ (Match Sprint)';
    qTypeBadge.textContent = activeDrill.kind === 'flashcard' ? 'Flashcard' : activeDrill.kind === 'cloze' ? 'Cloze' : 'Match Sprint';

    if (activeDrill.kind === 'flashcard' && STUDY) {
      const ctrl = activeDrill.ctrl;
      const st = ctrl.getStats();
      currentQNum.textContent = `Thẻ ${st.index + 1}`;
      totalQNum.textContent = String(st.total);
      btnPrev.disabled = st.index <= 0;
      btnNext.textContent = st.index >= st.total - 1 ? 'Làm bộ mới →' : 'Thẻ tiếp →';
      qBody.innerHTML = STUDY.renderFlashcardHTML(ctrl.current(), ctrl.isFlipped());
      paletteProgress.textContent = `Đã ôn ${st.reviewed}/${st.total} thẻ`;
      return;
    }

    if (activeDrill.kind === 'cloze' && STUDY) {
      const ctrl = activeDrill.ctrl;
      const item = ctrl.current();
      const st = ctrl.getStats();
      currentQNum.textContent = `Câu ${st.index + 1}`;
      totalQNum.textContent = String(st.total);
      btnPrev.disabled = st.index <= 0;
      btnNext.textContent = st.index >= st.total - 1 ? 'Làm bộ mới →' : 'Câu tiếp →';
      paletteProgress.textContent = `Đúng ${st.correct}/${st.answered} (${st.accuracyPct}%)`;
      if (!item) {
        qBody.innerHTML = '<div class="kho-empty-card"><h3>Chưa đủ câu điền từ / đáp án ngắn</h3><p>Hãy chuyển sang chế độ Ngẫu nhiên hoặc FSRS để luyện toàn bộ ngân hàng.</p></div>';
        return;
      }
      const fb = activeDrill.lastFeedback;
      const fbHtml = fb
        ? `<div class="kho-evidence-strip ${fb.correct ? 'is-ok' : 'is-err'}" style="cursor:default;"><span class="kho-evidence-text">${fb.correct ? 'Chính xác!' : `Chưa khớp. Đáp án chuẩn: ${fb.expected}`}</span></div>`
        : '';
      qBody.innerHTML = `
        <div class="qm-flashcard">
          <div class="qm-fc-q">${formatAcademic(item.prompt)}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <input type="text" id="qm-cloze-input" class="search-input" placeholder="Gõ đáp án của bạn rồi nhấn Enter..." autocomplete="off" spellcheck="false" style="flex:1; min-width:220px;">
            <button type="button" class="btn btn-primary" data-cloze-check>Kiểm tra</button>
            <button type="button" class="btn btn-outline" data-cloze-skip>Câu tiếp →</button>
          </div>
          ${fbHtml}
        </div>
      `;
      qBody.querySelector('#qm-cloze-input')?.focus();
      return;
    }

    if (activeDrill.kind === 'sprint' && STUDY) {
      const ctrl = activeDrill.ctrl;
      const rd = ctrl.getRound();
      currentQNum.textContent = `Vòng ${rd.roundIndex + 1}`;
      totalQNum.textContent = String(Math.max(1, rd.totalRounds));
      btnPrev.disabled = true;
      btnNext.textContent = rd.roundIndex < rd.totalRounds - 1 ? 'Vòng tiếp →' : 'Chơi lại →';
      paletteProgress.textContent = `Ghép ${rd.matchedCount}/${rd.totalPairs} | Sai ${rd.mistakes}`;
      if (!rd.totalRounds) {
        qBody.innerHTML = '<div class="kho-empty-card"><h3>Chưa có câu Nối cột có đáp án</h3><p>Hãy chốt đáp án các câu Nối cột trong Kho để mở khóa Match Sprint.</p></div>';
        return;
      }
      const leftHtml = rd.left.map(it => `<button type="button" class="qm-sprint-item${it.matched ? ' is-matched' : activeDrill.pickLeft === it.id ? ' is-selected' : ''}" data-sprint-left="${escapeHtml(it.id)}" ${it.matched ? 'disabled' : ''}>${formatAcademic(it.text)}</button>`).join('');
      const rightHtml = rd.right.map(it => `<button type="button" class="qm-sprint-item${it.matched ? ' is-matched' : ''}" data-sprint-right="${escapeHtml(it.id)}" ${it.matched ? 'disabled' : ''}>${formatAcademic(it.text)}</button>`).join('');
      const doneBanner = rd.matchedCount === rd.totalPairs && rd.totalPairs > 0
        ? `<div class="kho-evidence-strip is-ok" style="margin-top:10px; cursor:default;"><span class="kho-evidence-text">Hoàn thành vòng ${rd.roundIndex + 1} (${rd.mistakes} lần nhầm)!</span><button type="button" class="btn btn-primary" data-sprint-next>${rd.roundIndex < rd.totalRounds - 1 ? 'Vòng kế tiếp →' : 'Chơi lại'}</button></div>`
        : '';
      qBody.innerHTML = `
        <div class="qm-sprint-grid">
          <div style="display:grid; gap:8px;"><strong>Chọn mục Cột A</strong>${leftHtml}</div>
          <div style="display:grid; gap:8px;"><strong>Ghép với Cột B</strong>${rightHtml}</div>
        </div>
        ${doneBanner}
      `;
    }
  }

  function startNewQuiz(customPool = null) {
    const pool = Array.isArray(customPool) && customPool.length ? customPool : getStudyPool();
    activeExamSession = null;
    activeDrill = null;
    flaggedQuizIdx = new Set();
    if (pool.length === 0) {
      currentQuiz = [];
      totalQNum.textContent = '0';
      qTitle.textContent = 'Chưa có câu hỏi nào trong Kho. Hãy mở tab Kho câu hỏi để nhập hoặc đồng bộ dữ liệu.';
      qBody.innerHTML = '';
      paletteGrid.innerHTML = '';
      paletteProgress.textContent = '0/0 đã làm';
      updateCurrentFsrsCardMeta();
      return;
    }

    if (currentMode === 'exam' && UI?.buildExamSession) {
      const topicKey = document.getElementById('exam-topic-select')?.value || 'all';
      const preset = document.getElementById('exam-sim-preset')?.value || 'lms';
      // "full": toàn bộ Kho (kể cả câu chưa có đáp án, không chấm được), 30 giây/câu; nộp để xem số câu đúng rồi "Đề mới ngẫu nhiên" hoặc "Làm lại đề này" để làm tiếp.
      const full = preset === 'full';
      const examPool = full && inventory.all.length ? inventory.all : pool;
      activeExamDurationSec = full ? Math.max(5 * 60, examPool.length * 30) : preset === 'extended' ? 15 * 60 : 5 * 60;
      activeExamSession = UI.buildExamSession(examPool, {
        topicKey,
        count: full ? examPool.length : 10,
        durationSec: activeExamDurationSec,
        passPct: 80,
        topicNames
      });
      currentQuiz = activeExamSession.questions;
    } else if (currentMode === 'practice' && !customPool) {
      const studyMode = document.getElementById('practice-study-mode')?.value || 'random';
      if (studyMode === 'flashcard' && STUDY?.createFlashcardSession) {
        const ordered = UI?.sortDueQuestions ? UI.sortDueQuestions(pool, fsrsCards, Date.now(), { dueOnly: false, includeNew: true }).slice(0, 20) : pool.slice(0, 20);
        currentQuiz = ordered;
        activeDrill = { kind: 'flashcard', ctrl: STUDY.createFlashcardSession(ordered, aiDrafts, { topicName }) };
        paletteGrid.innerHTML = '';
        renderActiveDrill();
        updateFsrsBanner();
        return;
      }
      if (studyMode === 'cloze' && STUDY?.createClozeDrill) {
        const ctrl = STUDY.createClozeDrill(pool, aiDrafts);
        currentQuiz = [];
        activeDrill = { kind: 'cloze', ctrl, lastFeedback: null };
        paletteGrid.innerHTML = '';
        renderActiveDrill();
        return;
      }
      if (studyMode === 'sprint' && STUDY?.createMatchSprint) {
        const ctrl = STUDY.createMatchSprint(pool, aiDrafts, { pairCount: 5 });
        currentQuiz = [];
        activeDrill = { kind: 'sprint', ctrl, pickLeft: null };
        paletteGrid.innerHTML = '';
        renderActiveDrill();
        return;
      }
      if (studyMode === 'fsrs' && UI?.sortDueQuestions) {
        const due = UI.sortDueQuestions(pool, fsrsCards, Date.now(), { dueOnly: true, includeNew: true });
        currentQuiz = (due.length ? due : UI.sortDueQuestions(pool, fsrsCards, Date.now())).slice(0, 10);
      } else if (studyMode === 'mistakes' && UI?.filterMistakeNotebook) {
        const mistakes = UI.filterMistakeNotebook(pool, fsrsCards);
        currentQuiz = mistakes.slice(0, 20);
        if (!currentQuiz.length) {
          qTitle.textContent = 'Sổ tay câu hay sai hiện đang trống. Các câu bạn làm sai hoặc đánh dấu "1. Quên" sẽ tự động xuất hiện tại đây.';
          qBody.innerHTML = `<div class="kho-empty-card"><div class="qm-empty-illo" aria-hidden="true">${UI?.illustration?.('no-mistakes') || ''}</div><h3>Không có câu hay sai</h3><p>Các câu bạn làm sai hoặc đánh dấu "1. Quên" sẽ tự động được lưu vào Sổ tay tại đây.</p></div>`;
          paletteGrid.innerHTML = '';
          totalQNum.textContent = '0';
          paletteProgress.textContent = '0/0 đã làm';
          updateCurrentFsrsCardMeta();
          return;
        }
      } else {
        currentQuiz = [...pool].sort(() => 0.5 - Math.random()).slice(0, 10);
      }
      activeExamDurationSec = 5 * 60;
    } else if (customPool) {
      currentQuiz = [...pool];
      activeExamDurationSec = Math.max(5 * 60, pool.length * 30);
    } else {
      currentQuiz = [...pool].sort(() => 0.5 - Math.random()).slice(0, 10);
      activeExamDurationSec = 5 * 60;
    }

    currentIndex = 0;
    userAnswers = {};
    quizStartTime = Date.now();
    examTimeLeft = activeExamDurationSec;
    practiceElapsed = 0;

    totalQNum.textContent = currentQuiz.length;
    renderPalette();
    renderQuestion(0);
    updateFsrsBanner();
    updateExamHistorySummary();
  }

  // 3. Question Palette in Sidebar
  // Đề lớn (hơn 60 câu, vd toàn bộ Kho 428 câu): chia thành nhóm 50 câu, chỉ vẽ nhóm đang xem, có nhảy câu và nhảy tới câu chưa làm.
  const PALETTE_BLOCK = 50;
  let paletteBlock = 0, paletteLastCurBlock = 0;
  const paletteLarge = () => currentQuiz.length > 60;
  const hasAnswerAt = idx => { const a = userAnswers[idx]; return a !== undefined && a !== null && a !== ''; };
  function renderPalette(opts = {}) {
    const large = paletteLarge();
    const blocksEl = document.getElementById('palette-blocks'), toolsEl = document.getElementById('palette-tools');
    if (blocksEl) blocksEl.hidden = !large;
    if (toolsEl) toolsEl.hidden = !large;
    paletteGrid.classList.toggle('is-large', large);
    if (!opts.keepBlock) {
      paletteLastCurBlock = Math.floor(currentIndex / PALETTE_BLOCK);
      if (large) paletteBlock = Math.min(paletteLastCurBlock, Math.ceil(currentQuiz.length / PALETTE_BLOCK) - 1);
    }
    const from = large ? paletteBlock * PALETTE_BLOCK : 0;
    const to = large ? Math.min(currentQuiz.length, from + PALETTE_BLOCK) : currentQuiz.length;
    paletteGrid.innerHTML = "";
    for (let idx = from; idx < to; idx++) {
      const btn = document.createElement("button");
      btn.className = `palette-btn ${idx === currentIndex ? "active" : ""}`;
      btn.textContent = idx + 1;
      btn.dataset.idx = String(idx);
      btn.addEventListener("click", () => renderQuestion(idx));
      paletteGrid.appendChild(btn);
    }
    updatePaletteStatus();
  }

  function updatePaletteStatus() {
    const large = paletteLarge();
    if (large) {
      const curBlock = Math.floor(currentIndex / PALETTE_BLOCK);
      if (curBlock !== paletteLastCurBlock) { renderPalette(); return; }
    }
    let answeredCount = 0;
    for (let i = 0; i < currentQuiz.length; i++) if (hasAnswerAt(i)) answeredCount++;
    paletteGrid.querySelectorAll(".palette-btn").forEach(btn => {
      const idx = Number(btn.dataset.idx);
      btn.classList.toggle("active", idx === currentIndex);
      btn.classList.toggle("answered", hasAnswerAt(idx));
      btn.classList.toggle("flagged", flaggedQuizIdx.has(idx));
    });
    const blocksEl = document.getElementById('palette-blocks');
    if (large && blocksEl) {
      const n = Math.ceil(currentQuiz.length / PALETTE_BLOCK);
      let html = '';
      for (let b = 0; b < n; b++) {
        const a = b * PALETTE_BLOCK, z = Math.min(currentQuiz.length, a + PALETTE_BLOCK);
        let done = 0; for (let i = a; i < z; i++) if (hasAnswerAt(i)) done++;
        html += `<button type="button" class="palette-block${b === paletteBlock ? ' is-active' : ''}${done === z - a ? ' is-done' : ''}" data-block="${b}" aria-pressed="${b === paletteBlock}" title="Câu ${a + 1} đến ${z}: đã làm ${done}/${z - a}"><b>${a + 1}-${z}</b><small>${done}/${z - a}</small></button>`;
      }
      blocksEl.innerHTML = html;
    }
    const flagBtn = document.getElementById('btn-flag-q');
    if (flagBtn) {
      const flagged = flaggedQuizIdx.has(currentIndex);
      flagBtn.classList.toggle('active', flagged);
      flagBtn.textContent = flagged ? 'Bỏ cờ (F)' : 'Gắn cờ (F)';
    }
    paletteProgress.textContent = `${answeredCount}/${currentQuiz.length} đã làm${flaggedQuizIdx.size ? ` · ${flaggedQuizIdx.size} cờ` : ''}`;
  }

  function jumpPaletteNext(pred) {
    const n = currentQuiz.length;
    for (let step = 1; step <= n; step++) {
      const i = (currentIndex + step) % n;
      if (pred(i)) { renderQuestion(i); return true; }
    }
    return false;
  }

  // 4. Render Active Question
  function renderQuestion(idx) {
    if (idx < 0 || idx >= currentQuiz.length) return;
    currentIndex = idx;
    const q = currentQuiz[idx];

    currentQNum.textContent = `Câu ${idx + 1}`;
    btnPrev.disabled = idx === 0;
    btnNext.textContent = idx === currentQuiz.length - 1 ? "Xem kết quả →" : "Câu tiếp →";

    const qType = Q.typeOf(q);
    qTypeBadge.textContent = typeLabels[qType] || (q.type || "Trắc nghiệm");
    qTypeBadge.className = `q-type-badge ${UI?.typeColorClass ? UI.typeColorClass(qType) : ''}`.trim();
    const folioBar = document.getElementById('exam-folio-bar');
    if (folioBar) {
      const tCls = UI?.topicColorClass ? UI.topicColorClass(topicName(q)) : 'is-topic-0';
      folioBar.className = `qm-exam-folio-bar ${tCls}`;
    }
    qTitle.innerHTML = formatQuestionStemHtml(q.question);

    const draftAns = khoAnswer(q);
    const displayAns = q.answer || (draftAns?.value && (UI?.formatAnswerValue ? UI.formatAnswerValue(q, draftAns.value) : V?.formatAnswerPreview?.(q, draftAns.value))) || '';
    hintAnswerText.textContent = displayAns || 'Chưa có đáp án.';
    if (Q.status(q) !== 'verified' && !draftAns?.value) hintAnswerText.textContent += '\nĐáp án máy chủ trả về chưa đầy đủ; câu này chưa thể chấm điểm.';
    else if (Q.status(q) !== 'verified' && draftAns?.value) hintAnswerText.textContent += `\n(Nguồn Kho: ${draftAns.locked ? 'Đã chốt' : 'Đáp án tạm'})`;
    document.getElementById('btn-autofill-current').disabled = Q.expected(q) === null && !draftAns?.value;
    const hintExplain = document.getElementById('hint-explain');
    if (hintExplain) hintExplain.innerHTML = explainHtml(q);
    hintCard.style.display = chkAutoHint.checked ? "flex" : "none";

    qBody.innerHTML = "";
    for (const value of [...new Set(q.images?.length ? q.images : [q.imageUrl].filter(Boolean))]) {
      const url = safeUrl(value);
      if (!url) continue;
      const frame = document.createElement('div');
      frame.className = 'kho-img-frame';
      const image = document.createElement('img');
      image.src = url;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.alt = 'Hình minh họa của câu hỏi';
      image.className = 'practice-question-image qm-img-smart-invert';
      image.title = 'Bấm để phóng to và bật thước đo bit';
      image.style.cursor = 'zoom-in';
      image.addEventListener('click', () => openImageLightbox(image, q));
      const invBtn = document.createElement('button');
      invBtn.type = 'button';
      invBtn.className = 'kho-img-invert-btn';
      invBtn.textContent = 'Đảo màu ảnh';
      invBtn.title = 'Bật hoặc tắt đảo màu thông minh trong giao diện tối';
      invBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        const off = image.classList.toggle('is-no-invert');
        invBtn.textContent = off ? 'Ảnh gốc' : 'Đảo màu ảnh';
      });
      const badge = document.createElement('span');
      badge.className = 'kho-img-zoom-badge';
      badge.textContent = 'Phóng to + Lưới bit';
      frame.append(image, invBtn, badge);
      qBody.appendChild(frame);
    }
    const type = (q.type || "").toLowerCase();

    if (type === "match") {
      renderMatchUI(q, idx);
    } else if (type === "fill") {
      renderFillUI(q, idx);
    } else if (type === "sequences") {
      renderSequenceUI(q, idx);
    } else {
      renderMultipleChoiceUI(q, idx);
    }

    updatePaletteStatus();
    updateCurrentFsrsCardMeta();
  }

  // Render Multiple Choice Options
  function renderMultipleChoiceUI(q, qIdx) {
    const list = document.createElement("div");
    list.className = "mc-options-list";

    const options = q.options?.length ? q.options : (Q.expected(q) || [q.answer]).filter(Boolean);
    if (!q.options?.length) {
      const note = document.createElement('p');
      note.className = 'bank-note'; note.textContent = 'Chưa thu thập lựa chọn gốc; hiện chỉ có đáp án tham khảo.';
      qBody.appendChild(note);
    }
    const selected = () => Array.isArray(userAnswers[qIdx]) ? userAnswers[qIdx] : userAnswers[qIdx] ? [userAnswers[qIdx]] : [];
    const multiple = q.selectionMode === 'multiple' || (Q.expected(q)?.length || 0) > 1 || (q.correctAnswers?.length || 0) > 1;
    const indicatorCls = multiple ? 'kho-opt-check' : 'kho-opt-radio';

    options.forEach((optText, optIdx) => {
      const card = document.createElement("div");
      card.className = "mc-option-card";
      card.dataset.optValue = optText;
      const isPicked = selected().includes(optText);
      if (isPicked) card.classList.add("selected");

      card.innerHTML = `
        <span class="${indicatorCls}${isPicked ? ' is-checked' : ''}" aria-hidden="true"></span>
        ${optIdx < 4 ? `<span class="kho-opt-key" aria-hidden="true">${optIdx + 1}</span>` : ''}
        <span class="mc-option-text">${formatAcademic(optText)}</span>
      `;

      card.tabIndex = 0;
      card.setAttribute('role', multiple ? 'checkbox' : 'radio');
      card.setAttribute('aria-checked', String(isPicked));
      const choose = () => {
        userAnswers[qIdx] = multiple ? (selected().includes(optText) ? selected().filter(x => x !== optText) : [...selected(), optText]) : [optText];
        list.querySelectorAll('.mc-option-card').forEach(c => {
          const checked = selected().includes(c.dataset.optValue);
          c.classList.toggle('selected', checked);
          c.setAttribute('aria-checked', String(checked));
          c.querySelector(`.${indicatorCls}`)?.classList.toggle('is-checked', checked);
        });
        updatePaletteStatus();
      };
      card.addEventListener('click', choose);
      card.addEventListener('contextmenu', e => {
        e.preventDefault();
        card.classList.toggle('is-struck');
      });
      card.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); choose(); } });

      list.appendChild(card);
    });

    qBody.appendChild(list);
  }

  // Render Match UI (Column A -> Column B)
  function renderMatchUI(q, qIdx) {
    const container = document.createElement("div");
    container.className = "match-container";

    let colAItems = [];
    let colBItems = [];
    let pairs = [];

    if (q.matchData && q.matchData.colA && q.matchData.colB) {
      colAItems = q.matchData.colA.map((item, idx) => {
        const letter = typeof item === 'object' && item.key ? item.key : String.fromCharCode(97 + idx);
        const text = typeof item === 'object' && item.text ? item.text : String(item);
        return { letter, text };
      });
      colBItems = q.matchData.colB.map((item, idx) => {
        const num = typeof item === 'object' && item.key ? item.key : String(idx + 1);
        const text = typeof item === 'object' && item.text ? item.text : String(item);
        return { num, text };
      });
      pairs = colAItems.map((a, i) => ({
        letter: a.letter,
        textA: a.text,
        num: colBItems[i] ? colBItems[i].num : String(i + 1),
        textB: colBItems[i] ? colBItems[i].text : ""
      }));
    } else {
      const rawPairs = q.answer.split(/\n\||\r\n\|/).map(p => p.trim()).filter(Boolean);
      rawPairs.forEach((p, idx) => {
        const parts = p.split("|").map(x => x.trim());
        if (parts.length >= 2) {
          const letter = String.fromCharCode(97 + idx);
          const num = String(idx + 1);
          colAItems.push({ letter, text: parts[0] });
          colBItems.push({ num, text: parts[1] });
          pairs.push({ letter, textA: parts[0], num, textB: parts[1] });
        }
      });
      if (pairs.length === 0) {
        pairs = [{ letter: "a", textA: "Mục A", num: "1", textB: q.answer }];
        colAItems = [{ letter: "a", text: "Mục A" }];
        colBItems = [{ num: "1", text: q.answer }];
      }
    }

    // 1. Grid 2 cột theo đúng giao diện bài thi thực tế (kèm mã màu và hover nối cặp #13)
    let gridHtml = `
      <div class="match-columns-grid">
        <div class="match-col match-col-left">
          <div class="match-col-title">Cột A</div>
          ${colAItems.map(item => `
            <div class="match-item-card qm-match-item" data-pair-a="${escapeHtml(item.letter)}">
              <strong>${escapeHtml(item.letter)}.</strong> ${formatAcademic(item.text)}
            </div>
          `).join("")}
        </div>
        <div class="match-col match-col-right">
          <div class="match-col-title">Cột B</div>
          ${colBItems.map(item => `
            <div class="match-item-card qm-match-item" data-pair-b="${escapeHtml(item.num)}">
              <strong>${escapeHtml(item.num)}.</strong> ${formatAcademic(item.text)}
            </div>
          `).join("")}
        </div>
      </div>
    `;

    // 2. Các ô dropdowns chọn đáp án
    let selectHtml = `<div class="match-selectors-box">`;
    pairs.forEach((p) => {
      selectHtml += `
        <div class="match-select-row qm-match-item" data-pair-a="${escapeHtml(p.letter)}">
          <div class="match-badge-btn">${escapeHtml(p.letter)}</div>
          <select class="match-dropdown" aria-label="Ghép mục ${escapeHtml(p.letter)}" data-a="${escapeHtml(p.letter)}" data-letter="${escapeHtml(p.letter)}" data-correct="${escapeHtml(q.matchData?.pairs?.find(x => x.letter === p.letter)?.num || '')}">
            <option value="">-- Chọn --</option>
            ${colBItems.map(b => `<option value="${escapeHtml(b.num)}">${escapeHtml(b.num)}</option>`).join("")}
          </select>
        </div>
      `;
    });
    selectHtml += `</div>`;

    container.innerHTML = gridHtml + selectHtml;

    const paintPracticeMatchColors = () => {
      const selects = [...container.querySelectorAll(".match-dropdown")];
      container.querySelectorAll('.qm-match-item').forEach(el => {
        el.classList.remove('qm-match-pair-0', 'qm-match-pair-1', 'qm-match-pair-2', 'qm-match-pair-3', 'qm-match-pair-4', 'qm-match-pair-5');
        delete el.dataset.matchPair;
      });
      selects.forEach((sel, idx) => {
        if (!sel.value) return;
        const cls = `qm-match-pair-${idx % 6}`;
        container.querySelectorAll(`[data-pair-a="${sel.dataset.letter}"]`).forEach(el => {
          el.classList.add(cls);
          el.dataset.matchPair = String(idx);
        });
        container.querySelectorAll(`[data-pair-b="${sel.value}"]`).forEach(el => {
          el.classList.add(cls);
          el.dataset.matchPair = String(idx);
        });
      });
    };

    // Restore user answer if previously set
    const saved = userAnswers[qIdx];
    if (saved && typeof saved === "object") {
      container.querySelectorAll(".match-dropdown").forEach(sel => {
        if (saved[sel.dataset.letter]) {
          sel.value = saved[sel.dataset.letter];
        }
      });
    }
    paintPracticeMatchColors();

    container.querySelectorAll(".match-dropdown").forEach(sel => {
      sel.addEventListener("change", () => {
        const selects = container.querySelectorAll(".match-dropdown");
        const map = {};
        selects.forEach(s => { map[s.dataset.letter] = s.value; });
        userAnswers[qIdx] = map;
        paintPracticeMatchColors();
        updatePaletteStatus();
      });
    });

    qBody.appendChild(container);
    UI?.wireMatchHover?.(container);
  }

  // Render Fill UI
  function renderFillUI(q, qIdx) {
    const box = document.createElement("div");
    box.className = "fill-input-box";
    const currentVal = userAnswers[qIdx] || "";

    box.innerHTML = `
      <input type="text" class="fill-input" id="fill-text-input" placeholder="Điền câu trả lời của bạn..." value="${escapeHtml(currentVal)}">
      <small style="color:var(--text-dim);">Gợi ý: Điền từ chính xác theo nội dung bài học.</small>
    `;

    const inp = box.querySelector("#fill-text-input");
    inp.addEventListener("input", (e) => {
      userAnswers[qIdx] = e.target.value.trim();
      updatePaletteStatus();
    });

    qBody.appendChild(box);
  }

  // Render Sequence UI
  function renderSequenceUI(q, qIdx) {
    const container = document.createElement("div");
    container.className = "sequence-container";

    const correctSteps = q.sequenceItems?.length ? [...q.sequenceItems] : q.correctSequence?.length ? [...q.correctSequence] : q.steps?.length ? [...q.steps] : [q.answer].filter(Boolean);

    // Shuffled steps for test
    let currentSteps = userAnswers[qIdx] && Array.isArray(userAnswers[qIdx]) 
      ? userAnswers[qIdx] 
      : [...correctSteps].sort(() => 0.5 - Math.random());
    userAnswers[qIdx] = currentSteps;

    const list = document.createElement("div");
    list.className = "sequence-list";

    function refreshSequenceList() {
      list.innerHTML = "";
      currentSteps.forEach((step, sIdx) => {
        const item = document.createElement("div");
        item.className = "sequence-item";
        item.innerHTML = `
          <span class="seq-item-text"><b style="color:var(--primary); margin-right:8px;">Bước ${sIdx + 1}:</b> ${formatAcademic(step)}</span>
          <div class="seq-controls">
            <button class="seq-btn btn-up" data-idx="${sIdx}" ${sIdx === 0 ? "disabled" : ""}>↑</button>
            <button class="seq-btn btn-down" data-idx="${sIdx}" ${sIdx === currentSteps.length - 1 ? "disabled" : ""}>↓</button>
          </div>
        `;
        list.appendChild(item);
      });

      list.querySelectorAll(".btn-up").forEach(btn => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.dataset.idx);
          if (idx > 0) {
            const temp = currentSteps[idx];
            currentSteps[idx] = currentSteps[idx - 1];
            currentSteps[idx - 1] = temp;
            userAnswers[qIdx] = currentSteps;
            refreshSequenceList();
            updatePaletteStatus();
          }
        });
      });

      list.querySelectorAll(".btn-down").forEach(btn => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.dataset.idx);
          if (idx < currentSteps.length - 1) {
            const temp = currentSteps[idx];
            currentSteps[idx] = currentSteps[idx + 1];
            currentSteps[idx + 1] = temp;
            userAnswers[qIdx] = currentSteps;
            refreshSequenceList();
            updatePaletteStatus();
          }
        });
      });
    }

    refreshSequenceList();
    container.appendChild(list);
    qBody.appendChild(container);
  }

  // 5. Auto-Fill Action
  function resolvePracticeAnswer(q) {
    const exp = q && Q.expected(q);
    if (exp !== null && exp !== undefined) return exp;
    const d = q && khoAnswer(q);
    if (!d?.value) return null;
    const t = Q.typeOf(q);
    if (t === 'multiplechoice' && d.value.choices?.length) return [...d.value.choices];
    if (t === 'fill' && d.value.blanks?.length) return d.value.blanks[0];
    if (t === 'sequences' && d.value.order?.length) return [...d.value.order];
    if (t === 'match' && d.value.pairs?.length) {
      return Object.fromEntries(Q.rekeyMatchPairs(q, d.value, q._matchRef).filter(p => p.b !== '').map(p => [p.a, String(p.b)]));
    }
    return null;
  }

  function autoFillCurrent() {
    const q = currentQuiz[currentIndex];
    const answer = resolvePracticeAnswer(q);
    if (answer === null || answer === undefined) return;
    userAnswers[currentIndex] = structuredClone(answer);
    renderQuestion(currentIndex);
  }

  function autoSolveAll() {
    let filled = 0;
    currentQuiz.forEach((q, idx) => {
      const answer = resolvePracticeAnswer(q);
      if (answer !== null) { userAnswers[idx] = structuredClone(answer); filled++; }
    });
    renderQuestion(currentIndex);
    alert(`Đã điền ${filled}/${currentQuiz.length} câu có đáp án trong Kho.`);
  }

  function renderResultsTable() {
    const tableBody = document.getElementById("results-table-body");
    if (!tableBody) return;
    tableBody.innerHTML = "";
    const filtered = lastResultRows.filter(row => {
      if (activeResFilter === 'wrong') return row.isCorrect === false;
      if (activeResFilter === 'correct') return row.isCorrect === true;
      if (activeResFilter === 'flagged') return row.flagged;
      return true;
    });
    if (!filtered.length) {
      tableBody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">Không có câu hỏi nào trong bộ lọc này.</td></tr>';
      return;
    }
    for (const row of filtered) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td style="text-align: center; font-weight: bold;">${row.idx + 1}${row.flagged ? ' *' : ''}</td>
        <td>
          <div style="font-weight: 600; color: var(--text-main);">${formatAcademic(row.q.question)}</div>
          <small style="color: var(--text-muted); text-transform: uppercase; font-size: 11px;">${escapeHtml(typeLabels[Q.typeOf(row.q)] || row.q.type || "multiplechoice")}</small>
          ${explainHtml(row.q)}
        </td>
        <td><span style="color: ${row.userAnsDisplay === 'Bỏ trống' ? 'var(--text-dim)' : 'var(--text-main)'}; font-size:12.5px;">${escapeHtml(row.userAnsDisplay)}</span></td>
        <td style="color: var(--success); font-weight: 500; font-size:12.5px;">${formatAcademic(row.ansText)}</td>
        <td style="text-align: center;">
          <span class="res-badge ${row.isCorrect === null ? 'unknown' : row.isCorrect ? 'correct' : 'wrong'}">
            ${row.isCorrect === null ? 'Chưa đủ dữ liệu' : row.isCorrect ? 'Đúng' : 'Sai'}
          </span>
        </td>
        <td style="text-align: center; color: var(--text-muted);">${row.secPerQ} giây</td>
        <td>${escapeHtml(row.tLabel)}</td>
      `;
      tableBody.appendChild(tr);
    }
  }

  // 6. Submit Exam & Render Result Table
  function submitExam() {
    if (activeDrill) {
      startNewQuiz();
      return;
    }
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    document.body.classList.remove('is-zen-exam');
    STUDY?.tts?.stop?.();
    const elapsedSeconds = currentMode === "exam"
      ? Math.max(0, activeExamDurationSec - examTimeLeft)
      : Math.max(1, practiceElapsed || Math.round((Date.now() - quizStartTime) / 1000));

    const graded = UI?.gradeExamSession
      ? UI.gradeExamSession({ questions: currentQuiz, passPct: 80 }, userAnswers, aiDrafts)
      : null;

    let correctCount = 0;
    let gradableCount = 0;
    lastResultRows = [];
    const byTopic = new Map();
    const byType = new Map();
    const secPerQ = Math.floor(elapsedSeconds / Math.max(1, currentQuiz.length));

    currentQuiz.forEach((q, idx) => {
      const userAns = userAnswers[idx];
      let userAnsDisplay = "Bỏ trống";
      const type = (q.type || "").toLowerCase();

      if (userAns !== undefined && userAns !== null && userAns !== '') {
        userAnsDisplay = Array.isArray(userAns) ? userAns.join(type === 'sequences' ? ' → ' : ' | ') : typeof userAns === 'object' ? Object.entries(userAns).map(([k, v]) => `${k} → ${v}`).join(' | ') : String(userAns);
      }
      const isCorrect = graded ? graded.details[idx]?.isCorrect : Q.grade(q, userAns);
      if (isCorrect !== null) {
        gradableCount++;
        if (isCorrect) correctCount++;
      }
      // Tự động ghi câu làm sai vào Sổ tay câu hay sai (FSRS quality=1)
      if (isCorrect === false && UI?.scheduleReview) {
        const key = Q.keyOf(q);
        saveFsrsCard(key, UI.scheduleReview(fsrsCards[key], 1, Date.now())).catch(() => {});
      }

      const d = khoAnswer(q);
      const ansText = q.answer || (d?.value && UI?.formatAnswerValue ? UI.formatAnswerValue(q, d.value) : '') || 'Chưa có đáp án';
      const tLabel = topicName(q);
      const tyLabel = typeLabels[Q.typeOf(q)] || (q.type || 'Trắc nghiệm');

      if (isCorrect !== null) {
        const tb = byTopic.get(tLabel) || { label: tLabel, correct: 0, total: 0 };
        tb.total++; if (isCorrect) tb.correct++;
        byTopic.set(tLabel, tb);
        const tyb = byType.get(tyLabel) || { label: `Dạng: ${tyLabel}`, correct: 0, total: 0 };
        tyb.total++; if (isCorrect) tyb.correct++;
        byType.set(tyLabel, tyb);
      }

      lastResultRows.push({
        idx, q, userAnsDisplay, ansText, isCorrect, secPerQ, tLabel,
        flagged: flaggedQuizIdx.has(idx)
      });
    });

    activeResFilter = 'all';
    document.querySelectorAll('#res-filter-tabs [data-res-filter]').forEach(b => b.classList.toggle('active', b.dataset.resFilter === 'all'));
    renderResultsTable();

    const pct = gradableCount ? Math.round((correctCount / gradableCount) * 100) : 0;
    document.getElementById("res-score-val").textContent = `${correctCount}/${gradableCount}`;
    document.getElementById("res-percent-val").textContent = `${pct}%`;
    document.getElementById("res-time-val").textContent = `${elapsedSeconds} giây`;
    trackDailyActivity('quiz', currentQuiz.length).catch(() => {});

    const wrongRows = lastResultRows.filter(r => r.isCorrect === false);
    const revWrongBtn = document.getElementById('btn-review-wrong-now');
    if (revWrongBtn) {
      revWrongBtn.hidden = wrongRows.length === 0;
      revWrongBtn.textContent = `Ôn lại ${wrongRows.length} câu vừa sai`;
    }

    if (currentMode === "exam" && UI?.examHistory && gradableCount > 0) {
      const topicSel = document.getElementById('exam-topic-select');
      const topicKey = topicSel?.value || 'all';
      const topicLabel = topicSel?.selectedOptions?.[0]?.textContent || 'Tất cả chủ đề';
      UI.examHistory.record({
        topicKey,
        topicName: topicLabel,
        correct: correctCount,
        total: gradableCount,
        scorePct: pct,
        passPct: 80,
        passed: pct >= 80,
        elapsedSec: elapsedSeconds,
        durationSec: activeExamDurationSec
      });
      updateExamHistorySummary();
      const verdict = pct >= 80 ? 'ĐẠT mốc >=80% learning2ne1' : 'CHƯA ĐẠT mốc 80% (câu sai đã lưu vào Sổ tay)';
      document.querySelector('.summary-subtitle').textContent = `${verdict} | ${gradableCount} câu chấm được, ${currentQuiz.length - gradableCount} câu chưa có đáp án`;
    } else {
      document.querySelector('.summary-subtitle').textContent = `${gradableCount} câu chấm được, ${currentQuiz.length - gradableCount} câu chưa đủ dữ liệu đáp án`;
    }

    // SVG Pass Donut, Score Trend Sparkline & Breakdown Bars
    if (STUDY) {
      const donutEl = document.getElementById('res-donut-slot');
      if (donutEl) donutEl.innerHTML = STUDY.renderPassDonutSVG(pct, 80, { size: 136 });
      const sparkEl = document.getElementById('res-sparkline-slot');
      if (sparkEl) {
        const hist = UI?.examHistory?.load ? UI.examHistory.load().slice(0, 14).reverse() : [];
        const scores = hist.length ? hist.map(h => h.scorePct) : [pct];
        sparkEl.innerHTML = STUDY.renderSparklineSVG(scores, 80, { width: 320, height: 96 });
      }
      const breakEl = document.getElementById('res-breakdown-slot');
      if (breakEl) {
        breakEl.innerHTML = STUDY.renderBreakdownBarsHTML([...byTopic.values(), ...byType.values()], { passPct: 80 });
      }
    }
    switchView("results");
  }

  // 7. Event Handlers
  function setupEvents() {
    btnPrev.addEventListener("click", () => {
      if (activeDrill) {
        if (activeDrill.kind === 'flashcard' || activeDrill.kind === 'cloze') {
          activeDrill.lastFeedback = null;
          activeDrill.ctrl.prev();
          renderActiveDrill();
          UI?.animateSlide?.(qBody, 'prev');
        }
        return;
      }
      if (currentIndex > 0) { renderQuestion(currentIndex - 1); UI?.animateSlide?.(qBody, 'prev'); }
    });

    btnNext.addEventListener("click", () => {
      if (activeDrill) {
        if (activeDrill.kind === 'flashcard') {
          const st = activeDrill.ctrl.getStats();
          if (st.index >= st.total - 1) startNewQuiz();
          else { activeDrill.ctrl.next(); renderActiveDrill(); UI?.animateSlide?.(qBody, 'next'); }
        } else if (activeDrill.kind === 'cloze') {
          const st = activeDrill.ctrl.getStats();
          activeDrill.lastFeedback = null;
          if (st.index >= st.total - 1) startNewQuiz();
          else { activeDrill.ctrl.next(); renderActiveDrill(); UI?.animateSlide?.(qBody, 'next'); }
        } else if (activeDrill.kind === 'sprint') {
          const rd = activeDrill.ctrl.getRound();
          activeDrill.pickLeft = null;
          if (rd.roundIndex < rd.totalRounds - 1) { activeDrill.ctrl.nextRound(); renderActiveDrill(); UI?.animateSlide?.(qBody, 'next'); }
          else startNewQuiz();
        }
        return;
      }
      if (currentIndex < currentQuiz.length - 1) {
        renderQuestion(currentIndex + 1);
        UI?.animateSlide?.(qBody, 'next');
      } else {
        submitExam();
      }
    });

    const toggleFlashcardFlip = () => {
      if (activeDrill?.kind !== 'flashcard') return;
      activeDrill.ctrl.flip();
      const fcEl = qBody.querySelector('.qm-flashcard');
      if (fcEl) {
        const flipped = !!activeDrill.ctrl.isFlipped();
        fcEl.classList.toggle('is-flipped', flipped);
        const sideLbl = fcEl.querySelector('.qm-fc-head .qm-mono');
        if (sideLbl) sideLbl.textContent = flipped ? 'Mặt sau (Đáp án)' : 'Mặt trước (Câu hỏi)';
      } else {
        renderActiveDrill();
      }
    };

    qBody.addEventListener('click', async e => {
      if (!activeDrill) return;
      if (activeDrill.kind === 'flashcard') {
        const rateBtn = e.target.closest('[data-fc-rate]');
        if (rateBtn) {
          const quality = Number(rateBtn.dataset.fcRate) || 3;
          const res = activeDrill.ctrl.rate(quality);
          if (res?.item?.key && UI?.scheduleReview) {
            await saveFsrsCard(res.item.key, UI.scheduleReview(fsrsCards[res.item.key], quality, Date.now()));
            trackDailyActivity('flashcard', 1).catch(() => {});
          }
          renderActiveDrill();
          UI?.animateSlide?.(qBody, 'next');
          return;
        }
        if (e.target.closest('[data-fc-flip]')) {
          toggleFlashcardFlip();
        }
      } else if (activeDrill.kind === 'cloze') {
        if (e.target.closest('[data-cloze-check]')) {
          const inp = qBody.querySelector('#qm-cloze-input');
          activeDrill.lastFeedback = activeDrill.ctrl.check(inp?.value || '');
          trackDailyActivity('cloze', 1).catch(() => {});
          renderActiveDrill();
        } else if (e.target.closest('[data-cloze-skip]')) {
          activeDrill.lastFeedback = null;
          activeDrill.ctrl.next();
          renderActiveDrill();
        }
      } else if (activeDrill.kind === 'sprint') {
        const lBtn = e.target.closest('[data-sprint-left]');
        if (lBtn) {
          activeDrill.pickLeft = lBtn.dataset.sprintLeft;
          renderActiveDrill();
          return;
        }
        const rBtn = e.target.closest('[data-sprint-right]');
        if (rBtn && activeDrill.pickLeft) {
          const res = activeDrill.ctrl.tryPair(activeDrill.pickLeft, rBtn.dataset.sprintRight);
          activeDrill.pickLeft = null;
          if (res.matched) trackDailyActivity('sprint', 1).catch(() => {});
          renderActiveDrill();
          return;
        }
        if (e.target.closest('[data-sprint-next]')) {
          const rd = activeDrill.ctrl.getRound();
          activeDrill.pickLeft = null;
          if (rd.roundIndex < rd.totalRounds - 1) { activeDrill.ctrl.nextRound(); renderActiveDrill(); }
          else startNewQuiz();
        }
      }
    });

    qBody.addEventListener('keydown', e => {
      if (!activeDrill) return;
      if (activeDrill.kind === 'cloze' && e.key === 'Enter' && e.target?.id === 'qm-cloze-input') {
        e.preventDefault();
        activeDrill.lastFeedback = activeDrill.ctrl.check(e.target.value || '');
        trackDailyActivity('cloze', 1).catch(() => {});
        renderActiveDrill();
      }
    });

    document.getElementById('btn-flag-q')?.addEventListener('click', () => {
      if (activeDrill || !currentQuiz.length) return;
      if (flaggedQuizIdx.has(currentIndex)) flaggedQuizIdx.delete(currentIndex);
      else flaggedQuizIdx.add(currentIndex);
      updatePaletteStatus();
    });

    document.getElementById('btn-tts-q')?.addEventListener('click', () => {
      if (!STUDY?.tts) return;
      if (STUDY.tts.isSpeaking()) {
        STUDY.tts.stop();
        return;
      }
      const q = activeDrill?.kind === 'flashcard' ? activeDrill.ctrl.current()?.q : currentQuiz[currentIndex];
      if (!q?.question) return;
      const optsPart = q.options?.length ? '. Các phương án: ' + q.options.join('; ') : '';
      STUDY.tts.speak(q.question + optsPart);
    });

    document.getElementById('btn-zen-exam')?.addEventListener('click', () => {
      const on = document.body.classList.toggle('is-zen-exam');
      const btn = document.getElementById('btn-zen-exam');
      if (btn) btn.textContent = on ? 'Thoát tập trung' : 'Tập trung';
    });

    document.getElementById('btn-quiz-open-slide')?.addEventListener('click', () => {
      const q = currentQuiz[currentIndex];
      if (q) openSyllabusForQuestion(q);
    });

    document.getElementById('res-filter-tabs')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-res-filter]');
      if (!btn) return;
      activeResFilter = btn.dataset.resFilter || 'all';
      document.querySelectorAll('#res-filter-tabs [data-res-filter]').forEach(b => b.classList.toggle('active', b === btn));
      renderResultsTable();
    });

    document.getElementById('btn-review-wrong-now')?.addEventListener('click', () => {
      const wrongQs = lastResultRows.filter(r => r.isCorrect === false).map(r => r.q);
      if (!wrongQs.length) return;
      currentMode = 'practice';
      setActiveModeBtn('btn-mode-practice');
      chkAutoHint.checked = true;
      hintCard.style.display = 'flex';
      startNewQuiz(wrongQs);
      switchView('quiz');
      startModeTimer();
    });

    // Quiz keyboard navigation (ArrowLeft/Right, 1-4, F flag, Space flip flashcard)
    document.addEventListener('keydown', e => {
      if (currentView !== 'quiz' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (UI?.isEditableTarget?.(e.target) || document.querySelector('.qm-modal-backdrop')) return;
      const k = String(e.key || '').toLowerCase();
      if (activeDrill?.kind === 'flashcard') {
        if (e.key === ' ') { e.preventDefault(); toggleFlashcardFlip(); return; }
        if (/^[1-4]$/.test(k)) {
          e.preventDefault();
          const btn = qBody.querySelector(`[data-fc-rate="${k}"]`);
          if (btn) { UI?.pulseKeycap?.(btn); btn.click(); }
          return;
        }
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); UI?.pulseKeycap?.(btnPrev); btnPrev.click(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); UI?.pulseKeycap?.(btnNext); btnNext.click(); }
      else if (k === 'f' && !activeDrill) { e.preventDefault(); const fb = document.getElementById('btn-flag-q'); UI?.pulseKeycap?.(fb); fb?.click(); }
      else if (/^[1-4]$/.test(k) && !activeDrill) {
        const cards = [...qBody.querySelectorAll('.mc-option-card')];
        const target = cards[Number(k) - 1];
        if (target) { e.preventDefault(); UI?.pulseKeycap?.(target); target.click(); }
      }
    });

    chkAutoHint.addEventListener("change", () => {
      hintCard.style.display = chkAutoHint.checked ? "flex" : "none";
    });

    document.getElementById("btn-autofill-current").addEventListener("click", autoFillCurrent);
    document.getElementById("btn-auto-solve-all").addEventListener("click", autoSolveAll);
    document.getElementById("btn-submit-exam").addEventListener("click", submitExam);
    document.getElementById('palette-blocks')?.addEventListener('click', e => {
      const b = e.target.closest('[data-block]');
      if (!b) return;
      paletteBlock = Number(b.dataset.block) || 0;
      renderPalette({ keepBlock: true });
    });
    document.getElementById('palette-next-unanswered')?.addEventListener('click', () => {
      if (!jumpPaletteNext(i => !hasAnswerAt(i))) templateNote?.('Đã làm hết mọi câu.');
    });
    document.getElementById('palette-next-flag')?.addEventListener('click', () => {
      if (!jumpPaletteNext(i => flaggedQuizIdx.has(i))) templateNote?.('Chưa có câu nào gắn cờ.');
    });
    document.getElementById('palette-jump')?.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const n = Number(e.target.value);
      if (Number.isFinite(n) && n >= 1 && n <= currentQuiz.length) { renderQuestion(n - 1); e.target.value = ''; }
    });
    document.getElementById("btn-restart-quiz").addEventListener("click", () => {
      if (currentView === "bank") {
        setMode("practice");
      } else {
        startNewQuiz();
        startModeTimer();
      }
    });

    document.getElementById("btn-retake-quiz").addEventListener("click", () => {
      currentIndex = 0;
      userAnswers = {};
      quizStartTime = Date.now();
      switchView("quiz");
      renderPalette();
      renderQuestion(0);
      startModeTimer();
    });

    document.getElementById("btn-new-random-quiz").addEventListener("click", () => {
      startNewQuiz();
      switchView("quiz");
      startModeTimer();
    });

    document.getElementById("btn-mode-practice").addEventListener("click", () => {
      setMode("practice");
    });

    document.getElementById("btn-mode-exam").addEventListener("click", () => {
      setMode("exam");
    });


    document.querySelectorAll('#mobile-bottom-nav [data-mobile-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mobileMode));
    });
    document.getElementById('btn-mode-raw').addEventListener('click', () => setMode('raw'));
    document.getElementById('btn-mode-runner')?.addEventListener('click', () => setMode('runner'));
    document.getElementById('kho-open-runner')?.addEventListener('click', () => setMode('runner'));
    document.getElementById('btn-mode-docs')?.addEventListener('click', () => setMode('docs'));
    document.getElementById('btn-mode-history')?.addEventListener('click', () => setMode('history'));
    bindHistoryView();
    document.getElementById('bank-refresh').addEventListener('click', async () => { await initData(); renderBankExplorer(); });
    document.getElementById("btn-export-bank").addEventListener("click", exportBank);
    const importInput = document.getElementById("bank-file-input");
    document.getElementById("btn-import-bank-trigger").addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", handleImportBank);

    document.getElementById("bank-search-box").addEventListener("input", filterBankCards);
    ['bank-search-scope', 'bank-status-filter', 'bank-source-filter', 'bank-topic-filter', 'bank-family-filter'].forEach(id => document.getElementById(id)?.addEventListener('change', filterBankCards));
    document.getElementById('practice-study-mode')?.addEventListener('change', () => {
      if (currentMode === 'practice') { startNewQuiz(); startModeTimer(); }
    });
    document.getElementById('btn-start-exam-sim')?.addEventListener('click', () => {
      if (currentMode !== 'exam') setMode('exam');
      else { startNewQuiz(); startModeTimer(); }
    });
    document.getElementById('exam-topic-select')?.addEventListener('change', () => {
      if (currentMode === 'exam') { startNewQuiz(); startModeTimer(); renderExamParts(); }
    });
    document.getElementById('exam-sim-preset')?.addEventListener('change', () => {
      if (currentMode === 'exam') { startNewQuiz(); startModeTimer(); renderExamParts(); }
    });
    document.getElementById('exam-parts')?.addEventListener('click', e => {
      const b = e.target.closest('[data-exam-part]');
      if (b && !b.disabled) startExamPart(b.dataset.examPart);
    });
    document.querySelectorAll('[data-fsrs-quality]').forEach(btn => {
      btn.addEventListener('click', () => rateCurrentFsrs(Number(btn.dataset.fsrsQuality)));
    });
    document.getElementById('bank-clear-search').addEventListener('click', () => { document.getElementById('bank-search-box').value = ''; filterBankCards(); });
    const tpl = id => document.getElementById(id), ioMenu = tpl('kho-io-menu');
    const closeIo = () => { if (ioMenu) ioMenu.open = false; };
    document.getElementById('bank-export-visible').addEventListener('click', () => { exportBank(getFilteredBank()); closeIo(); });
    document.getElementById('bank-export-all').addEventListener('click', () => { exportBank(); closeIo(); });
    document.getElementById('bank-import').addEventListener('click', () => { importInput.click(); closeIo(); });
    tpl('tpl-sample').addEventListener('click', () => { downloadXlsx(QuizTemplate.toSheets(QuizTemplate.sample().questions, { guide: true }), 'quizmaster_mau_cau_hoi.xlsx'); closeIo(); });
    tpl('tpl-export').addEventListener('click', () => { exportTemplate(); closeIo(); });
    tpl('tpl-import').addEventListener('click', () => { tpl('tpl-file').click(); closeIo(); });
    tpl('tpl-file').addEventListener('change', importTemplate);
    const scrollKhoTop = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    document.getElementById('bank-prev-page').addEventListener('click', () => { bankPage--; renderBankExplorer({ animate: true }); UI?.animateSlide?.(document.getElementById('bank-items-grid'), 'prev'); scrollKhoTop(); });
    document.getElementById('bank-next-page').addEventListener('click', () => { bankPage++; renderBankExplorer({ animate: true }); UI?.animateSlide?.(document.getElementById('bank-items-grid'), 'next'); scrollKhoTop(); });
    document.getElementById('bank-page-select')?.addEventListener('change', e => { bankPage = Number(e.target.value) || 1; renderBankExplorer({ animate: true }); scrollKhoTop(); });
    document.getElementById('bank-page-size')?.addEventListener('change', e => { bankPageSize = Number(e.target.value) || 20; bankPage = 1; renderBankExplorer({ animate: true }); scrollKhoTop(); });
    document.getElementById('bank-back-top')?.addEventListener('click', scrollKhoTop);
    document.getElementById('bank-jump-input')?.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const raw = String(e.target.value || '').trim();
      if (!raw) return;
      const filtered = getFilteredBank();
      const pages = Math.max(1, Math.ceil(filtered.length / (bankPageSize || 20)));
      if (raw.startsWith('#')) {
        const idQuery = raw.slice(1).trim();
        if (idQuery) {
          document.getElementById('bank-search-box').value = idQuery;
          document.getElementById('kho-status-filter').value = 'all';
          e.target.value = '';
          filterBankCards();
          scrollKhoTop();
        }
        return;
      }
      const num = Number(raw);
      if (Number.isInteger(num) && num >= 1 && num <= pages) {
        bankPage = num;
        e.target.value = '';
        renderBankExplorer();
        scrollKhoTop();
        return;
      }
      // Fallback: treat larger numeric or text token as #ID lookup
      document.getElementById('bank-search-box').value = raw;
      document.getElementById('kho-status-filter').value = 'all';
      e.target.value = '';
      filterBankCards();
      scrollKhoTop();
    });
    document.getElementById('bank-filter-note')?.addEventListener('click', e => {
      if (e.target.closest('[data-clear-search]')) {
        const box = document.getElementById('bank-search-box');
        if (box) { box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); }
      } else if (e.target.closest('[data-reset-all-filters]')) {
        document.querySelector('#kho-active-filters [data-reset-filters]')?.click();
      }
    });
    document.getElementById('kho-active-filters')?.addEventListener('click', e => {
      const clearBtn = e.target.closest('[data-clear-filter]');
      if (clearBtn) {
        const which = clearBtn.dataset.clearFilter;
        if (which === 'query') document.getElementById('bank-search-box').value = '';
        else if (which === 'status') document.getElementById('kho-status-filter').value = 'all';
        else if (which === 'type') document.getElementById('bank-type-filter').value = 'ALL';
        else if (which === 'topic') document.getElementById('bank-topic-filter').value = 'all';
        else if (which === 'family') document.getElementById('bank-family-filter').value = 'all';
        else if (which === 'source') document.getElementById('bank-source-filter').value = 'all';
        filterBankCards();
        return;
      }
      if (e.target.closest('[data-reset-filters]')) {
        resetAllKhoFilters();
      }
    });
    document.getElementById('bank-empty')?.addEventListener('click', e => {
      const act = e.target.closest('[data-empty-action]')?.dataset.emptyAction;
      if (!act) return;
      if (act === 'reset-filters') {
        resetAllKhoFilters();
      } else if (act === 'anomalies') {
        resetAllKhoFilters(false);
        const famSel = document.getElementById('bank-family-filter');
        if (famSel) famSel.value = 'anomalies';
        filterBankCards();
      } else if (act === 'import') {
        importInput.click();
      } else if (act === 'sync') {
        const sp = document.getElementById('sync-panel');
        if (sp) { sp.open = true; sp.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      } else if (act === 'triage-all') {
        resetAllKhoFilters();
        openFocusTriage(0);
      }
    });
    document.addEventListener('click', e => {
      document.querySelectorAll('details.qm-header-menu[open], details.kho-more-menu[open]').forEach(det => {
        if (!det.contains(e.target)) det.open = false;
      });
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        document.querySelectorAll('details.qm-header-menu[open], details.kho-more-menu[open]').forEach(det => { det.open = false; });
      }
    });
    document.getElementById("bank-type-filter").addEventListener("change", filterBankCards);
    const sortSelect = document.getElementById("bank-sort-order");
    if (sortSelect) {
      sortSelect.addEventListener("change", () => {
        compactSort = { sortKey: '', sortDir: 'desc' };
        renderBankExplorer();
        filterBankCards();
      });
    }
  }

  function setActiveModeBtn(id) {
    document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
    const btn = document.getElementById(id);
    if (btn) btn.classList.add("active");
    const mode = id.replace(/^btn-mode-/, '');
    document.querySelectorAll('#mobile-bottom-nav [data-mobile-mode]').forEach(b => {
      b.classList.toggle('active', b.dataset.mobileMode === mode);
    });
    modePillHandle?.update?.();
  }

  // ---- Tab "Lịch sử lượt": mỗi lượt nộp bài theo topic; mở nhiều lượt thành tab (giống trình duyệt) để xem chi tiết ----
  const HIST_PAGE_SIZE = 30;
  const histUi = { topic: 'all', score: 'all', text: '', tabs: [], active: 'list', page: 1 };
  // Trích dẫn: các lượt trong Lịch sử đã nộp đúng đáp án này cho câu này, điểm cao trước. Chỉ mục theo câu dựng lại khi danh sách lượt đổi.
  function attemptsWithAnswer(q, value) {
    if (!q || !value || !V?.canonicalAnswer) return [];
    const all = allAttemptsForHistory();
    const sig = `${all.length}|${all[0]?.id || ''}|${all[all.length - 1]?.id || ''}`;
    if (!citeIndex || citeIndexSig !== sig) {
      citeIndex = new Map(); citeIndexSig = sig;
      for (const a of all) for (const it of a.items) {
        if (!it?.key) continue;
        if (!citeIndex.has(it.key)) citeIndex.set(it.key, []);
        citeIndex.get(it.key).push({ a, it });
      }
    }
    const want = V.canonicalAnswer(q, value), seen = new Set(), out = [];
    for (const k of [Q.keyOf(q), ...(q.mergedKeys || [])]) {
      for (const { a, it } of citeIndex.get(k) || []) {
        if (seen.has(a.id)) continue;
        // Cùng cách so với bộ suy luận: tính lại chữ ký từ giá trị đã nộp, chữ ký lưu sẵn chỉ là dự phòng.
        if (((it.value && V.canonicalAnswer(q, it.value)) || it.sig) === want) { seen.add(a.id); out.push({ a, key: it.key }); }
      }
    }
    return out.sort((x, y) => histScore(y.a) - histScore(x.a) || String(y.a.at || '').localeCompare(String(x.a.at || '')));
  }
  function citeAttemptsHtml(q, value) {
    const cites = attemptsWithAnswer(q, value), full = cites.filter(c => histScore(c.a) >= 100);
    const show = (full.length ? full : cites).slice(0, 3);
    const head = full.length ? `Trích dẫn từ Lịch sử lượt: ${full.length} lượt đạt 100% có đáp án này`
      : cites.length ? `Không có lượt 100% nào chứa đáp án này (chứng minh gián tiếp); ${cites.length} lượt có đáp án này`
      : 'Không tìm thấy lượt nào chứa đáp án này trong Lịch sử trên máy này';
    return `<div class="kho-cite"><span class="kho-cite-head">${escapeHtml(head)}</span>${show.map(c => `<button type="button" class="kho-cite-btn" data-cite-attempt="${escapeHtml(String(c.a.id))}" data-cite-key="${escapeHtml(c.key)}" title="Mở lượt này trong Lịch sử lượt">${histScore(c.a)}% · ${escapeHtml(histWhen(c.a))} · ${escapeHtml(histTopicName(c.a.topicKey))} ›</button>`).join('')}</div>`;
  }
  function openAttemptCitation(id, key) {
    setMode('history');
    histOpenTab(id, true);
    const el = [...document.querySelectorAll('#hist-body .qm-hist-item')].find(x => x.dataset.key === key);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('is-cited'); setTimeout(() => el.classList.remove('is-cited'), 2400); }
  }
  function histQuestionMap() {
    const m = new Map();
    for (const q of [...(inventory.all || []), ...(inventory.deleted || [])]) {
      m.set(Q.keyOf(q), q);
      for (const k of q.mergedKeys || []) if (!m.has(k)) m.set(k, q);
    }
    return m;
  }
  // Đáp án đã nộp, dạng chữ. Câu nối cột: ưu tiên chữ trong sig (chụp lúc nộp) vì LMS có thể đã xáo thứ tự cột.
  function histAnswerText(q, item) {
    const v = item?.value;
    if (!v) return '';
    if (v.pairs && !v.pairs.some(p => p.colA) && String(item.sig || '').startsWith('match:')) {
      return String(item.sig).slice(6).split('|').map(x => x.replace('=>', ' → ')).join('; ');
    }
    if (V?.formatAnswerPreview) return V.formatAnswerPreview(q, v).replace(/ -> /g, ' → ');
    return JSON.stringify(v);
  }
  function questionImageUrls(q) { return [...new Set([...(q?.images || []), q?.imageUrl].filter(Boolean))].map(safeUrl).filter(Boolean); }
  // Ảnh minh họa của câu hỏi (dùng chung cho thẻ Kho và chi tiết Lịch sử lượt): bấm để phóng to, có nút đảo màu ở chế độ tối.
  function questionImagesHtml(q) {
    return questionImageUrls(q).map(src => `
      <div class="kho-img-frame">
        <img class="bank-question-image qm-img-smart-invert" src="${escapeHtml(src)}" data-orig-src="${escapeHtml(src)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="cursor:zoom-in;" title="Bấm để phóng to và bật thước đo bit" alt="Hình minh họa của câu hỏi">
        <button type="button" class="kho-img-invert-btn" data-toggle-invert title="Bật hoặc tắt đảo màu ảnh trong chế độ tối">Đảo màu ảnh</button>
        <span class="kho-img-zoom-badge">Phóng to + Lưới bit</span>
      </div>
    `).join('');
  }
  // Khối "Giải thích": tự động (nhận diện dạng, công thức, các bước tính) cho dạng có công thức + phần người dùng tự viết cho mọi câu ở cả 3 chủ đề. Dùng chung cho thẻ Kho (opts.edit cho phép sửa), gợi ý Luyện tập và bảng kết quả.
  // Phần mở rộng của Giải thích: các mục hướng dẫn (nhận diện, cách đọc, mẹo nhớ) và hình dạng sóng mẫu cho mã đường.
  function explainExtrasHtml(e) {
    if (!e) return '';
    const secs = (e.sections || []).map(sec => `<div class="qm-explain-sec"><p class="qm-explain-sec-title">${escapeHtml(sec.title)}</p><ul>${(sec.items || []).map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`).join('');
    let waves = '';
    if (e.waves?.bits && V?.renderLineCodeSVG) {
      const label = Object.fromEntries((V.LINE_SCHEMES || []).map(x => [x.id, x.label]));
      waves = `<div class="qm-explain-sec"><p class="qm-explain-sec-title">Ví dụ cùng dãy bit ${escapeHtml(e.waves.bits)} vẽ theo từng mã</p><div class="qm-explain-waves">${e.waves.schemes.map(id => `<figure class="qm-explain-wave"><figcaption>${escapeHtml(label[id] || id)}</figcaption>${V.renderLineCodeSVG(e.waves.bits, id, { cellW: 30 })}</figure>`).join('')}</div></div>`;
    }
    return secs + waves;
  }
  function explainHtml(q, opts = {}) {
    const e = V?.explainQuestion?.(q);
    const key = Q.keyOf(q);
    const mine = String(userNotes[key]?.explain || '').trim();
    if (!e && !mine && !opts.edit) return '';
    const open = opts.open || explainOpenKeys.has(key);
    let auto = '', res = '';
    if (e) {
      const d = khoAnswer(q);
      const kho = d?.value && V?.formatAnswerPreview ? V.formatAnswerPreview(q, d.value) : '';
      const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '').split('|').sort().join('|');
      const same = !!(e.result && kho && norm(kho) === norm(e.result));
      res = e.result ? `<span class="qm-explain-res${same ? ' is-ok' : kho ? ' is-diff' : ''}">= ${escapeHtml(e.result)}</span>` : '';
      auto = `<p class="qm-explain-row"><b>Nhận diện:</b> ${escapeHtml(e.cue)}</p>
      <p class="qm-explain-row"><b>Công thức:</b> ${escapeHtml(e.formula)}</p>
      ${e.steps.length ? `<p class="qm-explain-row"><b>Lời giải:</b></p><ol class="qm-explain-steps">${e.steps.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ol>` : ''}
      ${explainExtrasHtml(e)}
      ${e.result && kho && !same ? `<p class="qm-explain-warn">Kho đang ghi "${escapeHtml(kho)}", khác kết quả tính "${escapeHtml(e.result)}". Nên kiểm tra lại câu này.</p>` : ''}`;
    }
    const mineView = mine && !opts.edit ? `<p class="qm-explain-row qm-explain-mine-view"><b>Của bạn:</b> ${escapeHtml(mine)}</p>` : '';
    const editor = opts.edit ? `<div class="qm-explain-mine"><label>Giải thích của bạn (sửa được, áp dụng cho mọi chủ đề)<textarea class="search-input" data-explain-text rows="3" placeholder="Viết cách giải, mẹo nhớ hoặc lý do chọn đáp án...">${escapeHtml(mine)}</textarea></label><button type="button" class="btn btn-primary" data-save-explain>Lưu giải thích</button></div>` : '';
    const title = e ? e.title : mine ? 'Giải thích của bạn' : 'Thêm giải thích cho câu này';
    return `<details class="qm-explain${e || mine ? '' : ' is-empty'}" data-explain-key="${escapeHtml(key)}"${open ? ' open' : ''}><summary><span class="qm-explain-tag">Giải thích</span><span class="qm-explain-title">${escapeHtml(title)}</span>${res}</summary>
      ${auto}${mineView}${editor}
    </details>`;
  }
  // Câu nối cột / sắp xếp hiển thị thành danh sách (mỗi cặp một dòng, mỗi bước một số thứ tự) thay vì một dòng dài.
  const histFold = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  function histPairRows(q, v, sig) {
    const pairs = v?.pairs || [];
    if (pairs.length && !pairs.some(p => p.colA) && String(sig || '').startsWith('match:')) {
      return String(sig).slice(6).split('|').map(x => { const [a, b] = x.split('=>'); return { a: a || '', b: b || '' }; });
    }
    const A = new Map((q?.matchData?.colA || []).map(x => [String(x.key), x.text])), B = new Map((q?.matchData?.colB || []).map(x => [String(x.key), x.text]));
    return pairs.map(p => ({ a: p.colA || A.get(String(p.a)) || String(p.a ?? ''), b: p.colB || B.get(String(p.b)) || String(p.b ?? '') }));
  }
  // Mốc so sánh để tô đỏ phần khác nhau giữa đáp án đã nộp và Kho hiện tại.
  function histCompareRef(q, v, sig) {
    if (v?.pairs) return new Map(histPairRows(q, v, sig).map(r => [histFold(r.a), histFold(r.b)]));
    if (Array.isArray(v?.order)) return v.order.map(histFold);
    return null;
  }
  function histAnswerHtml(q, item, ref) {
    const v = item?.value;
    if (!v) return '<em>Bỏ trống</em>';
    if (v.pairs) {
      const rows = histPairRows(q, v, item.sig);
      if (rows.length) return `<ul class="qm-hist-pairs">${rows.map(r => `<li${ref instanceof Map && ref.get(histFold(r.a)) !== histFold(r.b) ? ' class="is-diff"' : ''}><span class="qm-hist-a">${escapeHtml(r.a)}</span><span class="qm-hist-arrow" aria-hidden="true">→</span><span class="qm-hist-b">${escapeHtml(r.b)}</span></li>`).join('')}</ul>`;
    }
    if (Array.isArray(v.order) && v.order.length) {
      return `<ol class="qm-hist-seq">${v.order.map((s, i) => `<li${Array.isArray(ref) && ref[i] !== histFold(s) ? ' class="is-diff"' : ''}>${escapeHtml(s)}</li>`).join('')}</ol>`;
    }
    return escapeHtml(histAnswerText(q, item));
  }
  function histItemStatus(q, item) {
    const sig = (V?.canonicalAnswer && q ? V.canonicalAnswer(q, item?.value) : null) || item?.sig;
    if (!item?.value || !sig) return { cls: 'is-none', label: 'Bỏ trống' };
    const k = item.key;
    if (khoDeduction?.provenTrue?.[k]?.sig === sig) return { cls: 'is-ok', label: 'Đúng (đã chứng minh)' };
    if ((khoDeduction?.conflicted?.[k] || []).some(c => c?.sig === sig)) return { cls: 'is-warn', label: 'Mâu thuẫn' };
    if ((khoDeduction?.provenFalse?.[k] || []).some(w => w?.sig === sig)) return { cls: 'is-err', label: 'Sai (đã loại trừ)' };
    return { cls: 'is-unknown', label: 'Chưa rõ' };
  }
  function histFilteredAttempts() {
    const qmap = histQuestionMap(), text = histUi.text;
    return allAttemptsForHistory().filter(a => {
      if (!a || !Array.isArray(a.items)) return false;
      if (histUi.topic !== 'all' && (a.topicKey || '') !== histUi.topic) return false;
      const sc = histScore(a);
      if (histUi.score === '100' && sc < 100) return false;
      if (histUi.score === 'lt100' && sc >= 100) return false;
      if (!text) return true;
      return a.items.some(it => String(qmap.get(it.key)?.question || '').toLowerCase().includes(text));
    }).sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')));
  }
  function bindHistoryView() {
    const $ = id => document.getElementById(id);
    $('hist-search')?.addEventListener('input', e => { histUi.text = e.target.value.trim().toLowerCase(); histUi.active = 'list'; histUi.page = 1; renderHistoryView(); });
    // Tải lại: đọc lại lượt mới nhất, kéo đồng bộ nhóm, giải lại hệ lượt (để chốt câu theo lượt 100%) rồi vẽ lại.
    let histReloading = false;
    async function reloadHistory({ manual = true } = {}) {
      if (histReloading) return;
      histReloading = true;
      const btn = $('hist-reload'), note = $('hist-reload-note');
      if (manual && btn) { btn.disabled = true; btn.textContent = 'Đang tải...'; }
      const before = allAttemptsForHistory().length;
      try {
        if (extStore) {
          const d = await chrome.storage.local.get(['quizmaster_attempts', 'quizmaster_deduction', ATTEMPT_ARCHIVE_KEY]);
          khoAttempts = filterCleanAttempts(d.quizmaster_attempts);
          khoDeduction = d.quizmaster_deduction || khoDeduction;
          if (Array.isArray(d[ATTEMPT_ARCHIVE_KEY])) khoArchive = d[ATTEMPT_ARCHIVE_KEY];
        }
        if (manual && syncApi?.read?.().enabled) { try { await syncApi.syncNow(); } catch {} }
        if (manual) { try { await runDeductionRecompute({ silent: true }); } catch {} }
        renderHistoryView(); renderRecordDiag();
        const added = allAttemptsForHistory().length - before;
        if (note) note.textContent = manual ? (added > 0 ? `Có ${added} lượt mới` : 'Đã cập nhật') : '';
        if (manual) setTimeout(() => { if (note) note.textContent = ''; }, 4000);
      } finally {
        histReloading = false;
        if (btn) { btn.disabled = false; btn.textContent = 'Tải lại'; }
      }
    }
    const stageName = { submit_click: 'Bấm Nộp bài', score_page: 'Mở trang điểm', recorded: 'Đã ghi lượt', record_failed: 'Ghi lượt THẤT BẠI', no_pending: 'Không có bài làm tương ứng', score_not_parsed: 'Không đọc được điểm' };
    async function renderRecordDiag() {
      const box = $('hist-diag'), body = $('hist-diag-body');
      if (!box || !body) return;
      let log = [], ver = '', head = '';
      const siteVer = String($('app-version')?.textContent || '').replace(/^v/, '').trim();
      if (extStore) {
        try { log = (await chrome.storage.local.get('quizmaster_record_log')).quizmaster_record_log || []; } catch {}
        ver = chrome.runtime?.getManifest?.()?.version || '';
      } else {
        // Trang web: nhật ký nằm trong Extension của trình duyệt này, đọc qua web-bridge.
        box.hidden = false;
        if (!runnerBridgeReady) { body.innerHTML = '<p class="qm-hist-diag-row">Trình duyệt này chưa có QuizMaster Extension (hoặc Extension chưa chạy trên trang này). Lượt làm trên trình duyệt không có Extension sẽ <b>không</b> được ghi vào Lịch sử.</p>'; return; }
        const res = await sendRunnerMessage({ type: 'quizmaster_record_diag' });
        if (!res?.ok) { body.innerHTML = `<p class="qm-hist-diag-row">Extension trên trình duyệt này là <b>v${escapeHtml(runnerBridgeVersion || '?')}</b>, chưa gửi được nhật ký ghi lượt. Hãy bấm Reload QuizMaster trong chrome://extensions để lên v${escapeHtml(siteVer)}, rồi tải lại trang này.</p>`; return; }
        log = res.log || []; ver = res.version || runnerBridgeVersion;
        const t = s => (s ? new Date(s).toLocaleString('vi-VN') : 'chưa có');
        head = `<p class="qm-hist-diag-row">Extension máy này: <b>v${escapeHtml(ver)}</b> · ${res.attempts} lượt trên máy · lượt mới nhất ${escapeHtml(t(res.newestAttemptAt))} · đồng bộ lần cuối ${escapeHtml(t(res.syncAt))}${res.syncError ? ` · <b>lỗi đồng bộ: ${escapeHtml(res.syncError)}</b>` : ''}</p>`;
      }
      if (ver && siteVer && ver !== siteVer) head += `<p class="qm-hist-diag-row"><b>Extension đang chạy bản cũ v${escapeHtml(ver)}</b> (trang là v${escapeHtml(siteVer)}): bấm Reload QuizMaster trong chrome://extensions rồi làm lại.</p>`;
      box.hidden = false;
      body.innerHTML = head + (log.length ? '' : `<p class="qm-hist-diag-row">Chưa có dòng nào. Nhật ký chỉ ghi khi một trang điểm được mở sau khi Extension ${ver ? 'v' + escapeHtml(ver) : 'mới'} đã chạy: hãy nộp một bài rồi bấm Tải lại.</p>`) + log.map(e => `<p class="qm-hist-diag-row"><b>${escapeHtml(new Date(e.at).toLocaleTimeString('vi-VN'))}</b> ${escapeHtml(stageName[e.stage] || e.stage)}${e.score != null ? ` ${e.score}%` : ''} · <span>${escapeHtml(e.page || '')}${e.stage === 'submit_click' ? ` · đã chọn ${e.filled}/${e.items} câu · ${e.auto ? 'chạy tự động' : 'tự làm'}` : ''}${e.fresh != null ? ` · bài làm: ${e.hasPending ? (e.pendingRecorded ? 'đã ghi trước đó' : `có (${e.items} câu, cách ${e.pendingAgeSec}s)`) : 'KHÔNG tìm thấy'}` : ''}${e.error ? ` · ${escapeHtml(e.error)}` : ''}${e.attemptId ? ` · mã ${escapeHtml(String(e.attemptId).slice(0, 12))}` : ''}</span></p>`).join('');
    }
    renderRecordDiag();
    document.addEventListener('qm-ext-diag', () => { renderRecordDiag().catch(() => {}); });
    if (extStore) chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.quizmaster_record_log) renderRecordDiag(); });
    $('hist-reload')?.addEventListener('click', () => reloadHistory({ manual: true }));
    // Tự cập nhật: khi quay lại tab trình duyệt và mỗi 20 giây lúc đang xem Lịch sử.
    const histAutoRefresh = () => {
      if (currentView !== 'history' || document.hidden) return;
      if (extStore) reloadHistory({ manual: false });
      else scheduleWebSync?.(0);
    };
    document.addEventListener('visibilitychange', histAutoRefresh);
    window.addEventListener('focus', histAutoRefresh);
    setInterval(histAutoRefresh, 20000);
    $('hist-clear-search')?.addEventListener('click', () => { const i = $('hist-search'); if (i) i.value = ''; histUi.text = ''; histUi.page = 1; renderHistoryView(); });
    for (const [id, field] of [['hist-topic-list', 'topic'], ['hist-score-list', 'score']]) {
      $(id)?.addEventListener('click', e => { const b = e.target.closest('[data-value]'); if (b) { histUi[field] = b.dataset.value; histUi.active = 'list'; histUi.page = 1; renderHistoryView(); } });
    }
    $('hist-tabs')?.addEventListener('click', e => {
      const close = e.target.closest('[data-close]');
      if (close) { e.stopPropagation(); histCloseTab(close.dataset.close); return; }
      const t = e.target.closest('[data-tab]');
      if (t) { histUi.active = t.dataset.tab; renderHistoryView(); histRevealTabs(); }
    });
    // Bấm chuột giữa để đóng tab như trình duyệt.
    $('hist-tabs')?.addEventListener('auxclick', e => { const t = e.target.closest('[data-tab]'); if (e.button === 1 && t && t.dataset.tab !== 'list') { e.preventDefault(); histCloseTab(t.dataset.tab); } });
    $('hist-body')?.addEventListener('click', e => {
      const inv = e.target.closest('[data-toggle-invert]');
      if (inv) {
        const imgEl = inv.closest('.kho-img-frame')?.querySelector('.qm-img-smart-invert');
        if (imgEl) inv.textContent = imgEl.classList.toggle('is-no-invert') ? 'Ảnh gốc' : 'Đảo màu ảnh';
        return;
      }
      const qImg = e.target.closest('.bank-question-image');
      if (qImg) { openImageLightbox(qImg, histQuestionMap().get(qImg.closest('[data-key]')?.dataset.key) || null); return; }
      const pg = e.target.closest('[data-hist-page]');
      if (pg && !pg.disabled) { histUi.page = Number(pg.dataset.histPage) || 1; renderHistoryView(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      const open = e.target.closest('[data-open-attempt]');
      if (open) histOpenTab(open.dataset.openAttempt, !(e.ctrlKey || e.metaKey));
    });
    $('hist-body')?.addEventListener('keydown', e => {
      const open = e.target.closest('[data-open-attempt]');
      if (open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); histOpenTab(open.dataset.openAttempt, true); }
    });
  }
  // focus=false (Ctrl+bấm) mở tab ở nền, giống trình duyệt.
  function histOpenTab(id, focus = true) {
    if (!histUi.tabs.includes(id)) histUi.tabs.push(id);
    if (focus) histUi.active = id;
    renderHistoryView();
    if (focus) histRevealTabs();
  }
  // Chuyển/mở tab mà dải tab đang khuất phía trên thì cuộn lên đầu tab (chừa chỗ cho thanh đầu trang dính).
  function histRevealTabs() {
    const el = document.getElementById('hist-tabs');
    if (!el) return;
    const stickyTop = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--qm-sticky-top')) || 64;
    const top = el.getBoundingClientRect().top;
    if (top < stickyTop) window.scrollBy({ top: top - stickyTop - 8, behavior: 'auto' });
  }
  function histCloseTab(id) {
    const i = histUi.tabs.indexOf(id);
    if (i < 0) return;
    histUi.tabs.splice(i, 1);
    if (histUi.active === id) histUi.active = histUi.tabs[i] || histUi.tabs[i - 1] || 'list';
    renderHistoryView();
  }
  let histLastDataSig = '';
  // live=true: gọi từ đồng bộ/suy luận; chỉ vẽ lại khi dữ liệu lượt hoặc kết quả suy luận thực sự đổi (tránh mất cú bấm, nhảy trang).
  function renderHistoryView(opts = {}) {
    const $ = id => document.getElementById(id);
    if (!$('hist-body')) return;
    const all = allAttemptsForHistory();
    const st = khoDeduction?.stats || {};
    const dataSig = `${all.length}|${all[0]?.id || ''}|${all[all.length - 1]?.id || ''}|${st.provenTrueCount || 0}|${st.provenFalseCount || 0}|${Object.keys(khoDeduction?.conflicted || {}).length}`;
    if (opts.live && dataSig === histLastDataSig) return;
    histLastDataSig = dataSig;
    const count = $('header-history-count'); if (count) count.textContent = all.length;
    const byTopic = new Map();
    for (const a of all) byTopic.set(a.topicKey || '', (byTopic.get(a.topicKey || '') || 0) + 1);
    const btn = (v, label, n, cur) => `<button type="button" class="kho-item${cur === v ? ' active' : ''}" data-value="${escapeHtml(v)}" aria-pressed="${cur === v}"><span>${label}</span><span class="kho-count">${n}</span></button>`;
    if (histUi.topic !== 'all' && !byTopic.has(histUi.topic)) histUi.topic = 'all';
    $('hist-topic-list').innerHTML = btn('all', 'Tất cả topic', all.length, histUi.topic)
      + [...byTopic.entries()].sort((x, y) => histTopicName(x[0]).localeCompare(histTopicName(y[0]))).map(([tk, n]) => btn(tk, escapeHtml(histTopicName(tk)), n, histUi.topic)).join('');
    const inTopic = all.filter(a => histUi.topic === 'all' || (a.topicKey || '') === histUi.topic);
    const n100 = inTopic.filter(a => histScore(a) >= 100).length;
    $('hist-score-list').innerHTML = btn('all', 'Mọi điểm', inTopic.length, histUi.score) + btn('100', 'Đạt 100%', n100, histUi.score) + btn('lt100', 'Dưới 100%', inTopic.length - n100, histUi.score);
    const list = histFilteredAttempts();
    const avg = list.length ? Math.round(list.reduce((s, a) => s + histScore(a), 0) / list.length) : 0;
    $('hist-summary').innerHTML = `<span class="kho-stat-chip"><b>${list.length}</b> lượt</span><span class="kho-stat-chip is-locked"><b>${list.filter(a => histScore(a) >= 100).length}</b> đạt 100%</span><span class="kho-stat-chip"><b>${avg}%</b> điểm trung bình</span>`;

    // Dải tab: tab cố định "Danh sách lượt" + các lượt đã mở; tab của lượt không còn tồn tại thì tự đóng.
    const byId = new Map(all.map(a => [String(a.id), a]));
    histUi.tabs = histUi.tabs.filter(id => byId.has(id));
    if (histUi.active !== 'list' && !byId.has(histUi.active)) histUi.active = 'list';
    const tabBtn = (id, label, closable) => `<div class="qm-hist-tab${histUi.active === id ? ' is-active' : ''}" role="tab" aria-selected="${histUi.active === id}" tabindex="0" data-tab="${escapeHtml(id)}" title="${escapeHtml(label)}"><span class="qm-hist-tab-label">${escapeHtml(label)}</span>${closable ? `<button type="button" class="qm-hist-tab-close" data-close="${escapeHtml(id)}" aria-label="Đóng tab ${escapeHtml(label)}">×</button>` : ''}</div>`;
    $('hist-tabs').innerHTML = tabBtn('list', `Danh sách lượt (${list.length})`, false)
      + histUi.tabs.map(id => { const a = byId.get(id); return tabBtn(id, `${histScore(a)}% · ${histTopicName(a.topicKey)} · ${histWhen(a)}`, true); }).join('');
    // Cuộn NGANG dải tab tới tab đang xem (không đụng cuộn dọc của trang).
    const strip = $('hist-tabs'), act = strip.querySelector('.qm-hist-tab.is-active');
    if (act) {
      const left = act.offsetLeft, right = left + act.offsetWidth;
      if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
    }

    const body = $('hist-body');
    if (histUi.active === 'list') {
      if (!list.length) { body.innerHTML = `<div class="kho-empty-card"><h3>Chưa có lượt nào${all.length ? ' khớp bộ lọc' : ''}</h3><p>${all.length ? 'Thử chọn topic khác hoặc xóa từ khóa.' : 'Các lượt sẽ xuất hiện sau khi bạn nộp bài trên learning2ne1 (có bật QuizMaster) hoặc sau khi đồng bộ nhóm.'}</p></div>`; return; }
      const pages = Math.max(1, Math.ceil(list.length / HIST_PAGE_SIZE));
      histUi.page = Math.max(1, Math.min(histUi.page || 1, pages));
      const from = (histUi.page - 1) * HIST_PAGE_SIZE;
      const pager = pages > 1
        ? `<nav class="qm-hist-pager" aria-label="Phân trang lịch sử lượt"><button type="button" class="btn btn-outline" data-hist-page="${histUi.page - 1}"${histUi.page === 1 ? ' disabled' : ''}>← Trước</button><span class="qm-hist-pager-info">Trang ${histUi.page} / ${pages} · lượt ${from + 1}-${Math.min(from + HIST_PAGE_SIZE, list.length)} / ${list.length}</span><button type="button" class="btn btn-outline" data-hist-page="${histUi.page + 1}"${histUi.page === pages ? ' disabled' : ''}>Sau →</button></nav>`
        : '';
      body.innerHTML = `<div class="qm-hist-list" role="list">${list.slice(from, from + HIST_PAGE_SIZE).map(a => {
        const sc = histScore(a), filled = a.items.filter(it => it?.value).length;
        return `<div class="qm-hist-row${histUi.tabs.includes(String(a.id)) ? ' is-open' : ''}" role="listitem" tabindex="0" data-open-attempt="${escapeHtml(String(a.id))}" title="Bấm để mở tab (Ctrl+bấm: mở ở nền)">
          <span class="qm-hist-score ${sc >= 100 ? 'is-ok' : sc >= 80 ? 'is-mid' : 'is-low'}">${sc}%</span>
          <span class="qm-hist-meta"><b>${escapeHtml(histTopicName(a.topicKey))}</b><span>${escapeHtml(histWhen(a))} · ${a.correct ?? '?'}/${a.total ?? a.items.length} đúng · đã điền ${filled}/${a.items.length} câu</span></span>
          <span class="qm-hist-open">Mở ›</span>
        </div>`;
      }).join('')}</div>${pager}`;
      return;
    }
    const a = byId.get(histUi.active), qmap = histQuestionMap();
    const rows = a.items.map((it, i) => {
      const q = qmap.get(it.key), st = histItemStatus(q, it), type = Q.typeOf(q || { type: it.type });
      const kho = q ? khoAnswer(q) : null;
      const subRef = histCompareRef(q, it.value, it.sig);
      const sameAsKho = kho?.value && V?.canonicalAnswer && V.canonicalAnswer(q, kho.value) === (V.canonicalAnswer(q, it.value) || it.sig);
      return `<article class="bank-card kho-card qm-hist-item" data-key="${escapeHtml(it.key)}">
        <header class="kho-card-head"><span class="kho-num kho-index-stamp">${String(i + 1).padStart(2, '0')}</span><span class="q-type-badge kho-badge">${typeLabels[type] || escapeHtml(it.type || '')}</span><span class="qm-hist-status ${st.cls}">${st.label}</span></header>
        <h3 class="bank-card-q kho-q-text">${q ? escapeHtml(q.question || '') : `<em>Câu không còn trong Kho (${escapeHtml(it.key)})</em>`}</h3>${questionImagesHtml(q)}
        <div class="qm-hist-answer"><span class="qm-hist-label">Đã nộp:</span> ${histAnswerHtml(q, it, null)}</div>
        ${kho?.value ? `<div class="qm-hist-answer is-kho"><span class="qm-hist-label">Kho hiện tại${kho.locked ? ' (đã chốt)' : ''}:</span> ${sameAsKho ? '<em>giống đáp án đã nộp</em>' : histAnswerHtml(q, { value: kho.value }, subRef)}</div>` : ''}
      </article>`;
    }).join('');
    body.innerHTML = `<div class="qm-hist-detail-head"><span class="qm-hist-score ${histScore(a) >= 100 ? 'is-ok' : histScore(a) >= 80 ? 'is-mid' : 'is-low'}">${histScore(a)}%</span><div><b>${escapeHtml(histTopicName(a.topicKey))}</b><div class="qm-hist-sub">${escapeHtml(histWhen(a))} · ${a.correct ?? '?'}/${a.total ?? a.items.length} đúng${a.url ? ` · <a href="${escapeHtml(safeUrl(a.url) || '#')}" target="_blank" rel="noopener noreferrer">mở trang LMS ↗</a>` : ''}</div></div></div>
      <div class="bank-items-grid">${rows}</div>`;
  }

  // Lớp chuyển động: tab pill trượt, số đếm lăn, nút chép đổi trạng thái. Chỉ thêm giao diện, không đổi logic.
  function initMotionLayer() {
    const place = box => {
      const act = box.querySelector(':scope > button.active');
      const ind = box.querySelector(':scope > .qm-pill-ind');
      if (!ind) return;
      // Nút của chế độ đang mở không hiển thị (ví dụ thanh hẹp): ẩn nền pill thay vì để nó nằm sai tab.
      if (!act || !act.offsetWidth) { if (box.classList.contains('has-pill')) box.classList.remove('has-pill'); return; }
      ind.style.setProperty('--pill-x', `${act.offsetLeft}px`);
      ind.style.setProperty('--pill-y', `${act.offsetTop}px`);
      ind.style.setProperty('--pill-w', `${act.offsetWidth}px`);
      ind.style.setProperty('--pill-h', `${act.offsetHeight}px`);
      // Chỉ thêm khi chưa có: classList.add trên lớp đã tồn tại vẫn kích hoạt MutationObserver và gây vòng lặp vô hạn.
      if (!box.classList.contains('has-pill')) box.classList.add('has-pill');
    };
    const wirePill = box => {
      if (!box || box.dataset.pillWired) return;
      box.dataset.pillWired = '1';
      const ind = document.createElement('span');
      ind.className = 'qm-pill-ind';
      ind.setAttribute('aria-hidden', 'true');
      box.prepend(ind);
      const refresh = () => place(box);
      if (typeof MutationObserver === 'function') new MutationObserver(refresh).observe(box, { attributes: true, subtree: true, attributeFilter: ['class', 'hidden'] });
      if (typeof ResizeObserver === 'function') new ResizeObserver(refresh).observe(box);
      window.addEventListener('resize', refresh);
      refresh();
      setTimeout(() => box.classList.add('pill-ready'), 80);
    };
    // Thanh chế độ trên đầu trang đã có pill trượt riêng (UI.attachSlidingPill); chỉ thanh điều hướng dưới điện thoại cần thêm.
    wirePill(document.getElementById('mobile-bottom-nav'));

    const bump = el => {
      const now = el.textContent;
      if (el.dataset.prevText === undefined) { el.dataset.prevText = now; return; }
      if (el.dataset.prevText === now) return;
      el.dataset.prevText = now;
      el.classList.remove('qm-count-bump');
      void el.offsetWidth;
      el.classList.add('qm-count-bump');
      setTimeout(() => el.classList.remove('qm-count-bump'), 360);
    };
    const counters = typeof MutationObserver === 'function' ? document.querySelectorAll('.mode-count, #bank-result-count, .kho-count, #header-history-count') : [];
    const mo = typeof MutationObserver === 'function' && new MutationObserver(ms => { new Set(ms.map(m => (m.target.nodeType === 3 ? m.target.parentElement : m.target))).forEach(el => el && bump(el)); });
    counters.forEach(el => { el.dataset.prevText = el.textContent; mo && mo.observe(el, { childList: true, characterData: true, subtree: true }); });

    document.addEventListener('click', e => {
      const b = e.target.closest('#totp-copy, #totp-copy-link, #totp-copy-uri, #sync-copy-code, [data-copy-feedback]');
      if (!b) return;
      b.classList.add('is-copied');
      setTimeout(() => b.classList.remove('is-copied'), 1300);
    });
  }

  function setMode(mode) {
    if (mode !== 'docs' && labPacketAnimating) labPausePacketAnimation();
    if (mode !== 'raw' && mode !== 'bank' && quickFinder?.isOpen?.()) quickFinder.close({ clearQuery: false });
    currentMode = mode;
    setActiveModeBtn(`btn-mode-${mode}`);

    if (mode === "history") {
      switchView("history");
      renderHistoryView();
    } else if (mode === "docs") {
      switchView("docs");
      renderSyllabusView();
    } else if (mode === "runner") {
      switchView("runner");
      if (!extStore && !runnerBridgeReady) pingExtensionBridge();
      refreshRunnerStateFromExt().catch(() => {});
      renderRunnerMonitor();
    } else if (mode === "bank" || mode === "raw") {
      bankPage = 1;
      stickyKeys.clear();
      document.getElementById('bank-title').textContent = rawView() ? 'Kho câu hỏi' : 'Câu hỏi có đáp án';
      document.getElementById('raw-bank-guide').classList.toggle('hidden', !rawView());
      bankSection.classList.toggle('raw-mode', rawView());
      const statusFilter = document.getElementById('bank-status-filter');
      if ((rawView() && statusFilter.value !== 'missing') || (!rawView() && statusFilter.value === 'missing')) statusFilter.value = 'all';
      for (const option of statusFilter.options) option.disabled = rawView() ? !['all', 'missing'].includes(option.value) : option.value === 'missing';
      document.getElementById('bank-search-box').placeholder = rawView() ? 'Tìm hoặc DSL (type:match has:image -locked)...' : 'Nhập từ khóa hoặc DSL (has:math status:locked)...';
      switchView("bank");
      renderBankExplorer({ animate: true });
    } else if (mode === "practice") {
      chkAutoHint.checked = true;
      hintCard.style.display = "flex";
      const pCtrl = document.getElementById('practice-mode-controls');
      const eCtrl = document.getElementById('exam-mode-controls');
      if (pCtrl) { pCtrl.hidden = false; pCtrl.classList.remove('hidden'); }
      if (eCtrl) { eCtrl.hidden = true; eCtrl.classList.add('hidden'); }
      const xParts = document.getElementById('exam-parts'); if (xParts) xParts.hidden = true;
      startNewQuiz();
      switchView("quiz");
      startModeTimer();
    } else if (mode === "exam") {
      chkAutoHint.checked = false;
      hintCard.style.display = "none";
      const pCtrl = document.getElementById('practice-mode-controls');
      const eCtrl = document.getElementById('exam-mode-controls');
      if (pCtrl) { pCtrl.hidden = true; pCtrl.classList.add('hidden'); }
      if (eCtrl) { eCtrl.hidden = false; eCtrl.classList.remove('hidden'); }
      const xParts2 = document.getElementById('exam-parts'); if (xParts2) xParts2.hidden = false;
      populateExamTopics();
      renderExamParts();
      updateExamHistorySummary();
      startNewQuiz();
      switchView("quiz");
      startModeTimer();
    }
  }

  function switchView(viewName) {
    currentView = viewName;
    if (viewName !== 'quiz') {
      document.body.classList.remove('is-zen-exam');
      STUDY?.tts?.stop?.();
    }
    document.body.dataset.view = (viewName === "docs" || viewName === "runner" || viewName === "history") ? "bank" : viewName;
    quizSection.classList.toggle("hidden", viewName !== "quiz");
    resultsSection.classList.toggle("hidden", viewName !== "results");
    bankSection.classList.toggle("hidden", viewName !== "bank");
    docsSection?.classList.toggle("hidden", viewName !== "docs");
    runnerSection?.classList.toggle("hidden", viewName !== "runner");
    historySection?.classList.toggle("hidden", viewName !== "history");

    if (viewName === "bank" || viewName === "docs" || viewName === "runner" || viewName === "history") {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
      updateRealtimeClock();
      if (btnRestart) {
        btnRestart.innerHTML = `Vào Luyện tập`;
        btnRestart.title = "Bắt đầu làm bài luyện tập ngay";
      }
    } else if (viewName === "results") {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
      updateRealtimeClock();
      if (btnRestart) {
        btnRestart.innerHTML = `Làm đề mới`;
        btnRestart.title = "Tạo đề mới để làm";
      }
    } else if (viewName === "quiz") {
      if (btnRestart) {
        btnRestart.innerHTML = `Làm đề mới`;
        btnRestart.title = "Tạo đề mới để làm";
      }
    }
  }

  // --- Clock & Timer System ---
  function initClockSystem() {
    if (realtimeInterval) clearInterval(realtimeInterval);
    realtimeInterval = setInterval(() => {
      if (currentView === "bank" || currentView === "results" || currentView === "docs" || currentView === "runner") {
        updateRealtimeClock();
        if (currentView === "runner") tickRunnerAdvanceCountdowns();
      }
    }, 1000);

    // Mặc định ở chế độ Ngân hàng với đồng hồ hệ thống thời gian thực
    setMode('raw');
  }

  function updateRealtimeClock() {
    const now = new Date();
    
    // Định dạng giờ 12h có AM/PM chuẩn theo đồng hồ máy tính (VD: 12:29:56 AM)
    const timeStr = now.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });

    // Định dạng thứ, ngày tháng năm (VD: Tue, Sep 22 2026)
    const weekday = now.toLocaleDateString('en-US', { weekday: 'short' });
    const month = now.toLocaleDateString('en-US', { month: 'short' });
    const day = now.getDate();
    const year = now.getFullYear();
    const formattedDate = `${weekday}, ${month} ${day} ${year}`;

    timerDisplay.textContent = timeStr;
    const dateDisplay = document.getElementById("date-display");
    if (dateDisplay) dateDisplay.textContent = formattedDate;

    if (timerIcon) timerIcon.textContent = "";
    if (timerBox) {
      timerBox.className = "timer-box realtime";
      timerBox.title = `Đồng hồ hệ thống: ${timeStr} | ${formattedDate}`;
    }
  }

  function renderTimerText(seconds) {
    const min = Math.floor(seconds / 60);
    const sec = seconds % 60;
    timerDisplay.textContent = `${min < 10 ? '0' : ''}${min}:${sec < 10 ? '0' : ''}${sec}`;
    const dateDisplay = document.getElementById("date-display");
    if (dateDisplay) {
      dateDisplay.textContent = currentMode === "exam" ? "Đếm ngược Thi thử" : "Thời gian Luyện tập";
    }
  }

  function startModeTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }

    const urgencyStrip = document.getElementById('exam-urgency-strip');
    const urgencyFill = document.getElementById('exam-urgency-fill');
    const paintUrgency = () => {
      if (!urgencyStrip || !urgencyFill) return;
      const show = currentView === 'quiz' && currentMode === 'exam' && activeExamDurationSec > 0;
      urgencyStrip.hidden = !show;
      urgencyStrip.classList.toggle('hidden', !show);
      if (!show) return;
      const pct = Math.max(0, Math.min(100, (examTimeLeft / activeExamDurationSec) * 100));
      urgencyFill.style.width = `${pct.toFixed(1)}%`;
      urgencyFill.classList.toggle('is-danger', pct <= 15);
      urgencyFill.classList.toggle('is-warn', pct > 15 && pct <= 35);
      const urgent30 = examTimeLeft > 0 && examTimeLeft <= 30;
      urgencyStrip.classList.toggle('is-urgent-30', urgent30);
      urgencyFill.classList.toggle('is-urgent-30', urgent30);
    };

    if (currentView !== "quiz") {
      paintUrgency();
      updateRealtimeClock();
      return;
    }

    if (currentMode === "exam") {
      examTimeLeft = activeExamDurationSec || (5 * 60);
      const minsLabel = Math.round(examTimeLeft / 60);
      if (timerIcon) timerIcon.textContent = "";
      if (timerBox) {
        timerBox.className = "timer-box exam";
        timerBox.title = `Đếm ngược thời gian thi thử (${minsLabel} phút)`;
      }
      renderTimerText(examTimeLeft);
      paintUrgency();
      const warnThreshold = Math.min(180, Math.max(60, Math.floor(examTimeLeft * 0.25)));

      timerInterval = setInterval(() => {
        if (currentView !== "quiz" || currentMode !== "exam") {
          clearInterval(timerInterval);
          timerInterval = null;
          paintUrgency();
          return;
        }
        if (examTimeLeft > 0) {
          examTimeLeft--;
          renderTimerText(examTimeLeft);
          paintUrgency();
          if (examTimeLeft <= warnThreshold && timerBox) {
            timerBox.classList.add("warning");
          }
        } else {
          clearInterval(timerInterval);
          timerInterval = null;
          paintUrgency();
          alert("Hết giờ làm bài thi thử!");
          submitExam();
        }
      }, 1000);

    } else if (currentMode === "practice") {
      paintUrgency();
      practiceElapsed = 0;
      if (timerIcon) timerIcon.textContent = "";
      if (timerBox) {
        timerBox.className = "timer-box practice";
        timerBox.title = "Thời gian làm bài luyện tập";
      }
      renderTimerText(practiceElapsed);

      timerInterval = setInterval(() => {
        if (currentView !== "quiz" || currentMode !== "practice") {
          clearInterval(timerInterval);
          timerInterval = null;
          return;
        }
        practiceElapsed++;
        renderTimerText(practiceElapsed);
      }, 1000);
    }
  }

  // Đáp án của câu trong Kho: nháp (AI hoặc bạn) ưu tiên; chưa có thì lấy đáp án máy chủ đã xác nhận, mặc định đã chốt.
  function khoAnswer(q) {
    const d = aiDrafts[Q.keyOf(q)];
    if (d && !d.deleted) return d;
    const value = Q.answerValueOf(q);
    return value ? { value, by: 'server', locked: true, at: q.capturedAt || q.createdAt, virtual: true } : null;
  }
  function khoState(q) { const a = khoAnswer(q); return !a ? 'none' : a.locked ? 'locked' : 'draft'; }
  function stripVirtual({ virtual, ...a }) { return a; }
  function findWrongProof(q, value, curDraft = null) {
    if (!V || !q || !value) return null;
    const key = Q.keyOf(q);
    if (typeof V.findWrongProofForValue === 'function') {
      return V.findWrongProofForValue(key, value, khoDeduction || {}, { [key]: q }, curDraft);
    }
    return null;
  }
  // Bộ suy luận % có thể sai (vd lượt bị đọc nhầm điểm); người dùng đã tự kiểm tra trên LMS thì cho chốt và coi là đúng tuyệt đối.
  function confirmOverrideWrong(wrongProof) {
    return window.confirm(`Bộ suy luận điểm % đang cho rằng đáp án này Sai:\n${wrongProof.reason || ''}\n\nNếu bạn đã tự kiểm tra là ĐÚNG, bấm OK để chốt. Đáp án sẽ được ghi là "đã kiểm tra" và bộ suy luận % sẽ không đánh dấu Sai hay tự bỏ chốt câu này nữa.`);
  }
  function isProvenWrong(q) {
    const d = khoAnswer(q);
    if (!d || d.deleted || !d.value) return false;
    const wp = findWrongProof(q, d.value, d);
    if (wp?.kind === 'proven_false') return true;
    if (d.locked) return false;
    return d.verify?.verdict === 'proven_wrong';
  }
  function isDisputed(q) {
    const key = Q.keyOf(q), d = khoAnswer(q);
    if (d?.verify && ['disagree', 'proven_wrong', 'uncertain'].includes(d.verify.verdict)) return true;
    if (d?.value && findWrongProof(q, d.value, d)) return true;
    if (!d?.locked && (khoDeduction?.suspicion?.[key]?.score || 0) >= 35) return true;
    if (V && d?.value && !d?.locked) {
      const m = V.verifyMath(q, d.value);
      if (m && m.matchesDraft === false) return true;
    }
    return false;
  }
  function getAnomalyKeySet() {
    const out = new Set();
    for (const fam of (khoFamilies?.families || [])) {
      for (const a of (fam.anomalies || [])) if (a?.key) out.add(a.key);
    }
    return out;
  }

  function getFilteredBank(opts = {}) {
    const query = (opts.query !== undefined ? String(opts.query) : (document.getElementById('bank-search-box')?.value || '')).trim();
    const scope = opts.scope || document.getElementById('bank-search-scope')?.value || 'all';
    const type = document.getElementById('bank-type-filter')?.value || 'ALL';
    const status = document.getElementById('bank-status-filter')?.value || 'all';
    const source = document.getElementById('bank-source-filter')?.value || 'all';
    const topic = document.getElementById('bank-topic-filter')?.value || 'all';
    const family = document.getElementById('bank-family-filter')?.value || 'all';
    const kho = document.getElementById('kho-status-filter')?.value || 'all';

    const anomalyKeys = (kho === 'anomalies' || family === 'anomalies') ? getAnomalyKeySet() : null;
    const keyToFam = khoFamilies?.keyToFamily || {};

    let base;
    const sticky = q => stickyKeys.has(Q.keyOf(q));
    if (kho === 'deleted') base = inventory.deleted;
    else if (kho === 'incomplete') base = activeBank().filter(q => sticky(q) || !AI.answerable(q));
    else if (kho === 'proven_wrong') base = activeBank().filter(q => sticky(q) || isProvenWrong(q));
    else if (kho === 'disputed') base = activeBank().filter(q => sticky(q) || isDisputed(q));
    else if (kho === 'families') base = activeBank().filter(q => sticky(q) || !!keyToFam[Q.keyOf(q)]);
    else if (kho === 'anomalies') base = activeBank().filter(q => sticky(q) || anomalyKeys.has(Q.keyOf(q)));
    else base = activeBank();

    // Search Query DSL (#v3) + Pre-indexed O(1) plain search
    const parsedDsl = (query && UI?.parseSearchQuery) ? UI.parseSearchQuery(query) : null;
    const useDsl = !!(parsedDsl && parsedDsl.hasOperators && typeof UI?.matchesQueryDSL === 'function');
    const cleanQueryForIdx = query.replace(/^#(?=\d)/, '').trim();
    const freshSearchIdx = (!useDsl && cleanQueryForIdx && scope === 'all' && kho !== 'deleted') ? getFreshSearchIndex() : null;
    const indexedHitKeys = freshSearchIdx ? freshSearchIdx.matchKeys(cleanQueryForIdx) : null;

    return base.filter(q => {
      const key = Q.keyOf(q);
      if (stickyKeys.has(key) && kho !== 'deleted') return true;
      if (!(kho === 'all' || kho === 'deleted' || kho === 'incomplete' || kho === 'proven_wrong' || kho === 'disputed' || kho === 'families' || kho === 'anomalies' || !rawView() || khoState(q) === kho)) return false;
      if (topic !== 'all' && topicName(q) !== topic) return false;
      if (type !== 'ALL' && Q.typeOf(q) !== type) return false;
      if (status !== 'all' && Q.answerState(q) !== status) return false;
      if (source !== 'all' && Q.siteOf(q) !== source) return false;
      if (family !== 'all') {
        const famId = keyToFam[key];
        if (family === 'clustered' && !famId) return false;
        else if (family === 'anomalies' && !anomalyKeys.has(key)) return false;
        else if (family !== 'clustered' && family !== 'anomalies' && famId !== family) return false;
      }
      if (!query) return true;
      if (useDsl) {
        const d = khoAnswer(q);
        const noteObj = userNotes[key] || null;
        return UI.matchesQueryDSL(q, parsedDsl, {
          topic: topicName(q),
          state: khoState(q),
          disputed: isDisputed(q),
          draft: d,
          hasMath: !!(V?.verifyMath && V.verifyMath(q, d?.value)),
          hasTrap: !!(V?.detectTrapPhrases && V.detectTrapPhrases(q.question)?.hasTrap),
          hasWave: !!(V?.detectLineCodeQuestion && V.detectLineCodeQuestion(q)),
          note: noteObj,
          tags: noteObj?.tags || [],
          pinned: !!noteObj?.pinned
        });
      }
      return indexedHitKeys ? indexedHitKeys.has(key) : Q.matches(q, query, scope);
    });
  }
  const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
  function safeUrl(value) {
    if (!value) return '';
    const s = String(value).trim();
    if (/^data:/i.test(s)) return SAFE_DATA_IMAGE_RE.test(s) ? s.replace(/\s+/g, '') : '';
    try { const url = new URL(s); return ['http:', 'https:'].includes(url.protocol) ? url.href : ''; } catch { return ''; }
  }
  function rawMarkup(q) {
    const list = (items, cls = '') => `<ul class="bank-options ${cls}">${items.map(v => `<li>${escapeHtml(v)}</li>`).join('')}</ul>`;
    const type = Q.typeOf(q);
    if (type === 'match') return `<div class="bank-source-columns raw-source-columns">${['colA', 'colB'].map((key, i) => `<div><strong>Cột ${i ? 'B' : 'A'}</strong>${(q.matchData?.[key] || []).map(v => `<p><b>${escapeHtml(v.key)}.</b> ${escapeHtml(v.text)}</p>`).join('') || '<p>Chưa thu thập được cột này.</p>'}</div>`).join('')}</div><p class="bank-incomplete-note">Hai cột giữ theo lần hiển thị đã thu thập, chưa xác định cặp đúng.</p>`;
    if (type === 'sequences') return (q.sequenceItems?.length || q.steps?.length) ? list(q.sequenceItems?.length ? q.sequenceItems : q.steps, 'raw-sequence') + '<p class="bank-incomplete-note">Các bước theo lần hiển thị đã thu thập; chưa xác định thứ tự đúng.</p>' : '<p>Chưa thu thập được các bước.</p>';
    if (type === 'fill') return `<label class="raw-fill-label">Điền câu trả lời (${q.blankCount || 1} ô)<input class="search-input" disabled placeholder="Chưa có lời giải"></label>`;
    if (q.options?.length) return `<p class="bank-incomplete-note">${q.selectionMode === 'multiple' ? 'Có thể chọn nhiều phương án' : 'Chọn một phương án'}</p><div class="raw-options">${q.options.map(o => `<label><input type="${q.selectionMode === 'multiple' ? 'checkbox' : 'radio'}" class="${q.selectionMode === 'multiple' ? 'kho-opt-check' : 'kho-opt-radio'}" disabled><span>${escapeHtml(o)}</span></label>`).join('')}</div>`;
    return '<p>Chưa thu thập được các lựa chọn. Mở bài gốc và quét để bổ sung.</p>';
  }

  // ---------- Claude + đáp án tạm ----------
  async function initAI() {
    if (!AI) return;
    try { topicNames = extStore ? (await chrome.storage.local.get('quizmaster_bits')).quizmaster_bits || {} : JSON.parse(localStorage.getItem('quizmaster_bits') || '{}'); } catch {}
    if (extStore) chrome.storage.onChanged.addListener((c, area) => {
      if (area !== 'local' || !c.quizmaster_bits) return;
      topicNames = c.quizmaster_bits.newValue || {};
      markSearchIndexDirty();
      if (quickFinder?.isOpen?.()) quickFinder.refresh?.();
      if (currentView === 'bank') renderBankExplorer({ animate: false });
    });
    try { epochAtLoad = await epochNow(); } catch {}
    if (extStore) chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.quizmaster_epoch && c.quizmaster_epoch.newValue !== epochAtLoad) location.reload(); });
    else window.addEventListener('storage', e => { if (e.key === 'quizmaster_epoch' && Number(e.newValue) !== epochAtLoad) location.reload(); });
    try { khoDeleted = extStore ? (await chrome.storage.local.get('quizmaster_deleted')).quizmaster_deleted || {} : JSON.parse(localStorage.getItem('quizmaster_deleted_app') || '{}'); } catch {}
    if (extStore) chrome.storage.onChanged.addListener((c, area) => {
      if (area !== 'local' || !c.quizmaster_deleted) return;
      const prevDel = khoDeleted || {};
      const nextDel = c.quizmaster_deleted.newValue || {};
      const diffKeys = [...new Set([...Object.keys(prevDel), ...Object.keys(nextDel)])].filter(k => Boolean(prevDel[k]?.deleted) !== Boolean(nextDel[k]?.deleted));
      khoDeleted = nextDel;
      if (!diffKeys.length) return;
      updateInventory();
      applySurgicalBankUpdate(diffKeys);
    });
    if (!extStore) {
      const applyCrossTabPatch = msg => {
        if (!msg || msg.senderId === tabInstanceId) return;
        const touchedKeys = [];
        let invDirty = false;
        if (msg.drafts && typeof msg.drafts === 'object') {
          for (const [k, d] of Object.entries(msg.drafts)) {
            if (draftSemanticSig(aiDrafts[k]) !== draftSemanticSig(d)) {
              aiDrafts[k] = d;
              touchedKeys.push(k);
            }
          }
        }
        if (msg.deleted && typeof msg.deleted === 'object') {
          for (const [k, d] of Object.entries(msg.deleted)) {
            if (Boolean(khoDeleted[k]?.deleted) !== Boolean(d?.deleted)) {
              khoDeleted[k] = d;
              touchedKeys.push(k);
              invDirty = true;
            }
          }
        }
        if (Array.isArray(msg.rawItems) && msg.rawItems.length) {
          rawBank = Object.values(Q.rawBankFrom(rawBank, msg.rawItems.map(Q.toRaw)));
          invDirty = true;
          msg.rawItems.forEach(item => touchedKeys.push(Q.keyOf(item)));
        }
        if (msg.notes && typeof msg.notes === 'object') {
          Object.assign(userNotes, msg.notes);
          Object.keys(msg.notes).forEach(k => touchedKeys.push(k));
        }
        if (!touchedKeys.length && !invDirty) return;
        if (invDirty) updateInventory();
        else { refreshFamilyClusters(); markSearchIndexDirty(); }
        if (quickFinder?.isOpen?.()) quickFinder.refresh?.();
        applySurgicalBankUpdate(touchedKeys, { forceFull: Boolean(msg.forceFull) });
      };
      if (liveBroadcast) {
        liveBroadcast.addEventListener('message', ev => applyCrossTabPatch(ev.data));
      }
      window.addEventListener('storage', e => {
        if (!e.key || e.newValue == null) return;
        try {
          if (e.key === AI.ANSWERS_KEY) {
            const next = JSON.parse(e.newValue || '{}');
            const diff = {};
            for (const k of new Set([...Object.keys(aiDrafts), ...Object.keys(next)])) {
              if (draftSemanticSig(aiDrafts[k]) !== draftSemanticSig(next[k])) diff[k] = next[k];
            }
            if (Object.keys(diff).length) applyCrossTabPatch({ senderId: 'storage', drafts: diff });
          } else if (e.key === 'quizmaster_deleted_app') {
            const next = JSON.parse(e.newValue || '{}');
            const diff = {};
            for (const k of new Set([...Object.keys(khoDeleted), ...Object.keys(next)])) {
              if (Boolean(khoDeleted[k]?.deleted) !== Boolean(next[k]?.deleted)) diff[k] = next[k];
            }
            if (Object.keys(diff).length) applyCrossTabPatch({ senderId: 'storage', deleted: diff });
          } else if (e.key === 'quizmaster_raw_bank_app') {
            const next = JSON.parse(e.newValue || '[]');
            if (Array.isArray(next)) {
              rawBank = next;
              updateInventory();
              applySurgicalBankUpdate([], { forceFull: true });
            }
          }
        } catch {}
      });
    }
    try { aiDrafts = extStore ? (await chrome.storage.local.get(AI.ANSWERS_KEY))[AI.ANSWERS_KEY] || {} : JSON.parse(localStorage.getItem(AI.ANSWERS_KEY) || '{}'); } catch {}
    const $ = id => document.getElementById(id);
    aiSettings = await AI.bindSettingsForm(
      {
        provider: $('ai-provider'),
        apiKey: $('ai-key'),
        model: $('ai-model'),
        geminiKey: $('ai-gemini-key'),
        geminiModel: $('ai-gemini-model'),
        customBaseUrl: $('ai-custom-url'),
        customApiKey: $('ai-custom-key'),
        customModel: $('ai-custom-model'),
        effort: $('ai-effort'),
        autoAnswer: $('ai-auto')
      },
      {
        load: async () => extStore ? (await chrome.storage.local.get(AI.SETTINGS_KEY))[AI.SETTINGS_KEY] : JSON.parse(localStorage.getItem(AI.SETTINGS_KEY) || '{}'),
        save: async v => extStore ? chrome.storage.local.set({ [AI.SETTINGS_KEY]: v }) : localStorage.setItem(AI.SETTINGS_KEY, JSON.stringify(v)),
        onChange: v => { aiSettings = v; renderAIStatus(); }
      });
    const consChk = $('ai-consensus');
    if (consChk) {
      try { consChk.checked = localStorage.getItem('qm_ai_consensus') === '1'; } catch {}
      consChk.addEventListener('change', () => {
        try { localStorage.setItem('qm_ai_consensus', consChk.checked ? '1' : '0'); } catch {}
      });
    }
    initPinVaultControls();
    document.getElementById('ai-answer-all').addEventListener('click', answerFiltered);
    document.getElementById('ai-verify-all')?.addEventListener('click', verifyFiltered);
    document.getElementById('kho-verify-filtered')?.addEventListener('click', verifyFiltered);
    await initDeduction();
    const grid = document.getElementById('bank-items-grid');
    grid.addEventListener('contextmenu', e => {
      const optLbl = e.target.closest('.raw-options label');
      if (!optLbl) return;
      e.preventDefault();
      optLbl.classList.toggle('is-struck');
    });
    grid.addEventListener('change', e => {
      if (e.target.closest('.qm-note-box, .qm-tutor-box, .qm-explain')) return;
      const ed = e.target.closest('.ai-editor');
      if (ed) saveFromEditor(ed);
    });
    grid.addEventListener('click', async e => {
      // (#24) Sortable compact table column headers
      const sortBtn = e.target.closest('[data-sort-col]');
      if (sortBtn) {
        const col = sortBtn.dataset.sortCol;
        if (compactSort.sortKey === col) {
          compactSort.sortDir = compactSort.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          compactSort.sortKey = col;
          compactSort.sortDir = (col === 'conf' || col === 'status') ? 'desc' : 'asc';
        }
        bankPage = 1;
        renderBankExplorer();
        return;
      }
      // (#30) Per-image Smart Dark Invert toggle
      const invBtn = e.target.closest('[data-toggle-invert]');
      if (invBtn) {
        e.stopPropagation();
        const frame = invBtn.closest('.kho-img-frame');
        const imgEl = frame?.querySelector('.qm-img-smart-invert');
        if (imgEl) {
          const off = imgEl.classList.toggle('is-no-invert');
          invBtn.textContent = off ? 'Ảnh gốc' : 'Đảo màu ảnh';
        }
        return;
      }
      // (#1) Clickable image opening Lightbox + Bit-Grid Ruler Overlay
      const img = e.target.closest('.bank-question-image');
      if (img) {
        const card = img.closest('.kho-card');
        const q = card ? renderedRaw.get(card.dataset.key) : null;
        openImageLightbox(img, q);
        return;
      }
      // (#14) Clickable Family cluster badge filter
      const famBtn = e.target.closest('[data-filter-family]');
      if (famBtn) {
        const sel = document.getElementById('bank-family-filter');
        if (sel) {
          sel.value = sel.value === famBtn.dataset.filterFamily ? 'all' : famBtn.dataset.filterFamily;
          filterBankCards();
        }
        return;
      }
      // v3.0.0 Card Actions: Pin, Copy, Permalink, Sub-Panels (Note, Tutor, Similar, Distractors), Manual Edit
      const cardEl = e.target.closest('.kho-card');
      const cardKey = cardEl?.dataset?.key || '';
      const cardQ = cardKey ? renderedRaw.get(cardKey) : null;
      if (cardQ && e.target.closest('[data-pin-toggle]')) {
        const wasPinned = !!userNotes[cardKey]?.pinned;
        await saveUserNote(cardKey, { pinned: !wasPinned });
        if ((document.getElementById('bank-sort-order')?.value || '') === 'pinned') renderBankExplorer({ animate: false });
        else patchSingleCard(cardKey);
        return;
      }
      if (cardQ && e.target.closest('[data-copy-q]')) {
        const d = khoAnswer(cardQ);
        const ans = UI?.formatAnswerValue ? UI.formatAnswerValue(cardQ, d?.value) : (cardQ.answer || '');
        const optsPart = cardQ.options?.length ? '\n' + cardQ.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join('\n') : '';
        const text = `${cardQ.question}${optsPart}${ans ? '\nDap an: ' + ans : ''}`;
        navigator.clipboard?.writeText(text).then(() => templateNote('Đã chép câu hỏi và đáp án vào khay nhớ tạm.')).catch(() => {});
        return;
      }
      if (cardQ && e.target.closest('[data-copy-link]')) {
        const slug = cardQ.questionId ? String(cardQ.questionId) : encodeURIComponent(cardKey);
        const url = `${location.origin}${location.pathname}#q=${slug}`;
        navigator.clipboard?.writeText(url).then(() => templateNote(`Đã chép liên kết trực tiếp #q=${slug}`)).catch(() => {});
        return;
      }
      if (cardQ && e.target.closest('[data-edit-manual]')) {
        openManualQuestionModal(cardQ);
        return;
      }
      const subBtn = e.target.closest('[data-toggle-sub]');
      if (cardQ && subBtn) {
        const kind = subBtn.dataset.toggleSub;
        openSubPanels.set(cardKey, openSubPanels.get(cardKey) === kind ? null : kind);
        saveUserNote(cardKey, { viewedAt: new Date().toISOString() }).catch(() => {});
        patchSingleCard(cardKey);
        return;
      }
      if (cardQ && e.target.closest('[data-save-explain]')) {
        const text = cardEl.querySelector('[data-explain-text]')?.value.trim() || '';
        await saveUserNote(cardKey, { explain: text });
        explainOpenKeys.add(cardKey);
        templateNote(text ? 'Đã lưu giải thích.' : 'Đã xóa giải thích của bạn.');
        patchSingleCard(cardKey);
        return;
      }
      if (cardQ && e.target.closest('[data-save-note]')) {
        const box = cardEl.querySelector('.qm-note-box');
        const text = box?.querySelector('[data-note-text]')?.value || '';
        const tagsRaw = box?.querySelector('[data-note-tags]')?.value || '';
        const tags = tagsRaw.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
        await saveUserNote(cardKey, { text, tags });
        templateNote('Đã lưu ghi chú và thẻ cá nhân.');
        patchSingleCard(cardKey);
        return;
      }
      if (cardQ && e.target.closest('[data-explain-distractors]')) {
        const btn = e.target.closest('[data-explain-distractors]');
        if (!AI?.explainDistractors) return;
        btn.disabled = true; btn.textContent = 'Đang giải thích phương án nhiễu...';
        try {
          const res = await AI.explainDistractors(aiSettings, cardQ, khoAnswer(cardQ), { getImage: getImageForAI });
          distractorCache.set(cardKey, res);
          patchSingleCard(cardKey);
        } catch (err) {
          btn.disabled = false; btn.textContent = 'Giải thích các phương án sai';
          templateNote(`Lỗi giải thích: ${err.message}`);
        }
        return;
      }
      if (cardQ && e.target.closest('[data-tutor-send]')) {
        const btn = e.target.closest('[data-tutor-send]');
        const inp = cardEl.querySelector('[data-tutor-input]');
        const msg = String(inp?.value || '').trim();
        if (!msg || !AI?.chatQuestion) return;
        const hist = tutorChats.get(cardKey) || [];
        btn.disabled = true; btn.textContent = 'Đang hỏi...';
        try {
          const res = await AI.chatQuestion(aiSettings, cardQ, hist, msg, { draft: khoAnswer(cardQ), getImage: getImageForAI });
          hist.push({ role: 'user', content: msg }, { role: 'assistant', content: res.reply, citations: res.citations });
          tutorChats.set(cardKey, hist);
          patchSingleCard(cardKey);
        } catch (err) {
          btn.disabled = false; btn.textContent = 'Gửi';
          templateNote(`Lỗi Gia sư AI: ${err.message}`);
        }
        return;
      }
      const jumpSimBtn = e.target.closest('[data-jump-similar]');
      if (jumpSimBtn) {
        jumpToQuestionKey(jumpSimBtn.dataset.jumpSimilar);
        return;
      }
      // Check editor apply actions BEFORE data-open-syllabus so clicking apply on evidence strip never opens drawer
      const edEarly = e.target.closest('.ai-editor');
      if (edEarly && e.target.closest('[data-apply-suggested]')) {
        e.stopPropagation();
        const q = renderedRaw.get(edEarly.dataset.key), cur = q && khoAnswer(q);
        const sug = cur?.verify?.suggested;
        if (sug) await storeDraft(edEarly.dataset.key, { ...stripVirtual(cur), value: sug, by: cur.verify.by || 'user', locked: false, verify: { ...cur.verify, verdict: 'agree', reason: 'Đã áp dụng đề xuất kiểm định.' }, at: new Date().toISOString() }, true);
        return;
      }
      if (edEarly && e.target.closest('[data-apply-math]')) {
        e.stopPropagation();
        const q = renderedRaw.get(edEarly.dataset.key), cur = q && khoAnswer(q);
        const m = q && V?.verifyMath(q, cur?.value);
        if (m?.suggestedChoice) await storeDraft(edEarly.dataset.key, { ...(cur ? stripVirtual(cur) : {}), value: { choices: [m.suggestedChoice] }, by: 'user', locked: false, at: new Date().toISOString() }, true);
        return;
      }
      const citeBtn = e.target.closest('[data-cite-attempt]');
      if (citeBtn) { openAttemptCitation(citeBtn.dataset.citeAttempt, citeBtn.dataset.citeKey); return; }
      // (#2) Open Split-Pane Syllabus Drawer
      if (e.target.closest('[data-open-syllabus]')) {
        const card = e.target.closest('.kho-card');
        const q = card ? renderedRaw.get(card.dataset.key) : null;
        if (q) openSyllabusForQuestion(q);
        return;
      }
      // (#8, #24) Open Conflict Diff & Audit Rollback Modal
      if (e.target.closest('[data-open-diff]')) {
        const card = e.target.closest('.kho-card');
        const q = card ? renderedRaw.get(card.dataset.key) : null;
        if (q) await openDiffForQuestion(q);
        return;
      }
      const moreMenu = e.target.closest('details.kho-more-menu');
      if (moreMenu && e.target.closest('.qm-menu-item')) moreMenu.open = false;

      const ed = e.target.closest('.ai-editor'); if (!ed) return;
      const move = e.target.closest('[data-move]');
      if (move) {
        const li = move.closest('li'), sib = move.dataset.move === '-1' ? li.previousElementSibling : li.nextElementSibling;
        if (sib) {
          const list = li.parentElement;
          const doSwap = () => { move.dataset.move === '-1' ? sib.before(li) : sib.after(li); };
          if (UI?.flipReorder && list) UI.flipReorder(list, doSwap);
          else doSwap();
          list?.querySelectorAll('.ai-seq-num').forEach((n, idx) => { n.textContent = String(idx + 1); });
          move.focus();
          saveFromEditor(ed);
        }
      } else if (e.target.closest('[data-ai-ask]')) await askOne(ed);
      else if (e.target.closest('[data-ai-verify]')) await verifyOne(ed);
      else if (e.target.closest('[data-ai-clear]')) {
        const key = ed.dataset.key;
        const prev = aiDrafts[key] ? structuredClone(aiDrafts[key]) : null;
        await storeDraft(key, null, true);
        if (prev && !prev.deleted && UI?.showUndoToast) {
          UI.showUndoToast('Đã xóa đáp án tạm.', async () => {
            await storeDraft(key, stripVirtual(prev), true);
          });
        }
      } else if (e.target.closest('[data-lock]')) {
        const key = ed.dataset.key;
        const q = renderedRaw.get(key), cur = q && khoAnswer(q);
        const isCompact = !!ed.closest('.qm-compact-row');
        const val = isCompact ? cur?.value : readEditor(ed);
        if (!val) { templateNote('Câu này chưa có đáp án để chốt. Hãy bấm AI hoặc mở dạng thẻ để nhập.'); return; }
        const wrongProof = findWrongProof(q, val, cur);
        if (wrongProof && wrongProof.kind !== 'stale_proven_wrong' && !confirmOverrideWrong(wrongProof)) return;
        const prev = aiDrafts[key] ? structuredClone(aiDrafts[key]) : null;
        const base = cur ? stripVirtual(cur) : { by: 'user' };
        if (base.verify && base.verify.verdict !== 'agree') delete base.verify;
        lastLockedKey = key;
        await storeDraft(key, { ...base, value: val, locked: true, lockedAt: new Date().toISOString(), ...(wrongProof ? { userVerified: true } : {}) }, true);
        if (wrongProof) runDeductionRecompute({ silent: true }).then(() => renderBankExplorer({ animate: false })).catch(() => {});
        trackDailyActivity('lock', 1).catch(() => {});
        if (UI?.showUndoToast) {
          UI.showUndoToast('Đã chốt đáp án.', async () => {
            await storeDraft(key, prev && !prev.deleted ? stripVirtual(prev) : null, true);
          });
        }
      } else if (e.target.closest('[data-unlock]')) {
        const q = renderedRaw.get(ed.dataset.key), cur = q && khoAnswer(q);
        if (cur) {
          const unlocked = { ...stripVirtual(cur), locked: false };
          delete unlocked.userVerified;
          delete unlocked.provenBy;
          delete unlocked.proofReason;
          delete unlocked.lockedAt;
          await storeDraft(ed.dataset.key, unlocked, true);
        }
      }
    });
    // (#21) Offline image fallback from IndexedDB QuizDB cache
    grid.addEventListener('error', async e => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || img.dataset.qmFallbackTried) return;
      img.dataset.qmFallbackTried = '1';
      const origUrl = img.dataset.origSrc || img.src;
      const dataUrl = await getImageForAI(origUrl);
      if (dataUrl) img.src = dataUrl;
    }, true);
    let dragged = null;
    let dragOverEl = null;
    const clearDragOver = () => {
      if (dragOverEl) { dragOverEl.classList.remove('is-drag-over'); dragOverEl = null; }
    };
    grid.addEventListener('dragstart', e => {
      dragged = e.target.closest('.ai-seq li');
      dragged?.classList.add('dragging', 'is-dragging');
    });
    grid.addEventListener('dragover', e => {
      const over = e.target.closest('.ai-seq li');
      if (!dragged || !over || over === dragged || over.parentElement !== dragged.parentElement) return;
      e.preventDefault();
      if (dragOverEl && dragOverEl !== over) dragOverEl.classList.remove('is-drag-over');
      over.classList.add('is-drag-over');
      dragOverEl = over;
      const box = over.getBoundingClientRect();
      (e.clientY > box.top + box.height / 2 ? over.after(dragged) : over.before(dragged));
    });
    grid.addEventListener('dragleave', e => {
      const li = e.target.closest('.ai-seq li');
      if (li && li === dragOverEl && !li.contains(e.relatedTarget)) clearDragOver();
    });
    grid.addEventListener('dragend', () => {
      clearDragOver();
      if (!dragged) return;
      dragged.classList.remove('dragging', 'is-dragging');
      dragged.parentElement?.querySelectorAll('.ai-seq-num').forEach((n, idx) => { n.textContent = String(idx + 1); });
      saveFromEditor(dragged.closest('.ai-editor'));
      dragged = null;
    });
    if (extStore) chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const delKey = window.QuizSync?.DELETED_KEY || 'quizmaster_deleted';
      let extraChanged = false;
      const touchedExtra = [];
      if (changes[delKey]?.newValue) {
        const nextDel = changes[delKey].newValue;
        for (const k of new Set([...Object.keys(khoDeleted), ...Object.keys(nextDel)])) {
          if (Boolean(khoDeleted[k]?.deleted) !== Boolean(nextDel[k]?.deleted)) touchedExtra.push(k);
        }
        khoDeleted = nextDel;
        extraChanged = touchedExtra.length > 0;
      }
      if (changes.quizmaster_bits?.newValue) {
        topicNames = { ...topicNames, ...changes.quizmaster_bits.newValue };
        extraChanged = true;
      }
      if (extraChanged) {
        updateInventory();
        refreshTopicFilterOptions();
        markSearchIndexDirty();
        applySurgicalBankUpdate(touchedExtra, { forceFull: !!changes.quizmaster_bits });
      }
      const next = changes[AI.ANSWERS_KEY]?.newValue;
      if (!next) return;
      const prevMap = aiDrafts || {};
      const now = Date.now();
      for (const [pk, pInfo] of pendingLocalDraftKeys.entries()) {
        if (now - pInfo.ts > 3000) pendingLocalDraftKeys.delete(pk);
      }
      const allKeys = new Set([...Object.keys(prevMap), ...Object.keys(next)]);
      const remoteChangedKeys = [];
      for (const k of allKeys) {
        const nextSig = draftSemanticSig(next[k]);
        const prevSig = draftSemanticSig(prevMap[k]);
        if (nextSig === prevSig) continue;
        const pend = pendingLocalDraftKeys.get(k);
        if (pend && (now - pend.ts) <= 1500 && pend.sig === nextSig) continue;
        remoteChangedKeys.push(k);
      }
      aiDrafts = next;
      if (!remoteChangedKeys.length) return;
      refreshFamilyClusters();
      markSearchIndexDirty();
      updateKhoSummaryCounts();
      if (quickFinder?.isOpen?.()) quickFinder.refresh?.();
      applySurgicalBankUpdate(remoteChangedKeys);
    });
  }
  function renderAIStatus(note = '') {
    const prov = aiSettings.provider;
    const model = prov === 'gemini' ? aiSettings.geminiModel : prov === 'openai_compat' ? (aiSettings.customModel || 'Ollama') : aiSettings.model;
    const prefix = prov === 'gemini' || prov === 'openai_compat' ? '' : 'Claude ';
    document.getElementById('ai-status').textContent = AI.hasKey(aiSettings) ? `${prefix}${AI.labelOf(model)} (${aiSettings.effort}${aiSettings.autoAnswer ? ', tự giải' : ''})` : `chưa có key ${AI.providerName(aiSettings)}`;
    if (note) document.getElementById('ai-progress').textContent = note;
    updateAICostPreview();
  }

  function initPinVaultControls() {
    const lockBtn = document.getElementById('btn-pin-vault-lock');
    const unlockBtn = document.getElementById('btn-pin-vault-unlock');
    const stEl = document.getElementById('ai-vault-status');
    if (!lockBtn || !unlockBtn || !DB?.vault) return;
    const hasVault = () => { try { return !!localStorage.getItem('qm_ai_pin_vault'); } catch { return false; } };
    const paintVault = msg => {
      const locked = hasVault();
      unlockBtn.hidden = !locked;
      if (stEl) stEl.textContent = msg || (locked ? 'Két PIN đang hoạt động (PBKDF2 + AES-GCM).' : '');
    };
    paintVault();
    lockBtn.addEventListener('click', async () => {
      const secretPayload = JSON.stringify({
        apiKey: document.getElementById('ai-key')?.value || aiSettings.apiKey || '',
        geminiKey: document.getElementById('ai-gemini-key')?.value || aiSettings.geminiKey || '',
        customApiKey: document.getElementById('ai-custom-key')?.value || aiSettings.customApiKey || ''
      });
      const pin = prompt('Nhập mã PIN (tối thiểu 4 ký tự) để mã hóa API key cục bộ:');
      if (!pin || pin.length < 4) { paintVault('Mã PIN cần ít nhất 4 ký tự.'); return; }
      try {
        const enc = await DB.vault.encryptSecret(secretPayload, pin);
        localStorage.setItem('qm_ai_pin_vault', JSON.stringify(enc));
        for (const id of ['ai-key', 'ai-gemini-key', 'ai-custom-key']) {
          const inp = document.getElementById(id);
          if (inp) { inp.value = ''; inp.dispatchEvent(new Event('change')); }
        }
        paintVault('Đã mã hóa API key vào két PIN và xóa key trần khỏi bộ nhớ.');
      } catch (err) {
        paintVault(`Lỗi mã hóa PIN: ${err.message}`);
      }
    });
    unlockBtn.addEventListener('click', async () => {
      const raw = localStorage.getItem('qm_ai_pin_vault');
      if (!raw) return;
      const pin = prompt('Nhập mã PIN để mở khóa API key:');
      if (!pin) return;
      try {
        const plain = await DB.vault.decryptSecret(JSON.parse(raw), pin);
        const parsed = JSON.parse(plain);
        const setVal = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined) { el.value = val; el.dispatchEvent(new Event('change')); } };
        setVal('ai-key', parsed.apiKey);
        setVal('ai-gemini-key', parsed.geminiKey);
        setVal('ai-custom-key', parsed.customApiKey);
        paintVault('Đã mở khóa API key thành công.');
      } catch {
        paintVault('Sai mã PIN hoặc dữ liệu két không hợp lệ.');
      }
    });
  }
  function updateAICostPreview() {
    const el = document.getElementById('ai-cost-preview');
    if (!el || !AI?.estimateBatchCost) return;
    const todo = getFilteredBank().filter(q => !khoAnswer(q) && AI.answerable(q));
    if (!todo.length) {
      el.textContent = 'Tất cả câu đang lọc đã có đáp án hoặc chưa đủ cấu trúc.';
      return;
    }
    const est = AI.estimateBatchCost(todo, aiSettings);
    const imgPart = est.imageCount ? ` (${est.imageCount} ảnh)` : '';
    el.textContent = `Ước tính lô lọc: ${est.count} câu${imgPart} | ~${est.estInputTokens.toLocaleString('en-US')} in / ${est.estOutputTokens.toLocaleString('en-US')} out token | ~$${est.estUsd.toFixed(4)} (${AI.labelOf(est.model)})`;
  }
  async function getImageForAI(url) {
    if (!url) return null;
    if (DB && typeof DB.getImage === 'function') {
      try {
        const hit = await DB.getImage(url);
        if (hit?.dataUrl) return hit.dataUrl;
      } catch {}
    }
    if (extStore) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'quizmaster_fetch_image', url });
        if (res?.ok && res.dataUrl) return res.dataUrl;
      } catch {}
    }
    return null;
  }
  async function storeDraft(key, draft, rerender) {
    if (window.QuizSync?.canEdit && syncApi?.read) {
      const cfg = syncApi.read();
      if (!QuizSync.canEdit(cfg, khoMeta)) {
        templateNote(khoMeta?.frozen ? 'Kho chuẩn đang được Chủ Kho đóng băng, chỉ có thể xem.' : 'Chế độ Chỉ đọc (Viewer): không thể chỉnh sửa đáp án.');
        return;
      }
    }
    // Câu nối cột luôn lưu kèm chữ hai cột (đáp án từ AI, file mẫu chỉ có số): số sẽ khác khi LMS xáo cột B.
    const matchQ = draft?.value?.pairs?.some(p => !p.colA || !p.colB) && inventory.all.find(q => Q.keyOf(q) === key);
    if (matchQ) draft = { ...draft, value: { ...draft.value, pairs: Q.rekeyMatchPairs(matchQ, draft.value) } };
    // Sửa hoặc xóa đáp án thì thẻ ở lại tab đang xem (kể cả khi xóa xong thành "Chưa có đáp án"); chỉ chốt mới rời đi.
    if (rerender) { if (!draft || (!draft.deleted && !draft.locked)) stickyKeys.add(key); else stickyKeys.delete(key); }
    if (draft && draft.verify?.verdict === 'proven_wrong' && (draft.locked || draft.provenBy === 'math' || draft.proofReason)) {
      draft = { ...draft, locked: false };
      delete draft.provenBy;
      delete draft.proofReason;
      delete draft.lockedAt;
    }
    const prevDraft = aiDrafts[key] ? structuredClone(aiDrafts[key]) : null;
    const optimistic = window.QuizSync?.nextDraft
      ? QuizSync.nextDraft(aiDrafts[key], draft)
      : (draft ? { ...draft, rev: (Number(prevDraft?.rev) || 0) + 1 } : { deleted: true, rev: (Number(prevDraft?.rev) || 0) + 1, at: new Date().toISOString() });
    // Optimistically update local state BEFORE storage write so chrome.storage.onChanged echo never wipes DOM
    aiDrafts[key] = optimistic;
    pendingLocalDraftKeys.set(key, { ts: Date.now(), sig: draftSemanticSig(optimistic) });

    if (extStore) {
      // Phần nền gán số phiên bản (rev), ghi audit trail và đánh dấu xóa để đồng bộ nhóm; bản trả về là bản đã lưu.
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_ai_save', key, draft });
      if (res?.ok) {
        aiDrafts[key] = res.draft;
        pendingLocalDraftKeys.set(key, { ts: Date.now(), sig: draftSemanticSig(res.draft) });
      } else {
        aiDrafts[key] = prevDraft;
        pendingLocalDraftKeys.delete(key);
        const progEl = document.getElementById('ai-progress');
        if (progEl) progEl.textContent = `Không lưu được: ${res?.error || 'mất kết nối'}`;
      }
    } else {
      localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts));
      if (DB && typeof DB.recordAudit === 'function') {
        const action = !draft ? 'clear' : draft.locked && !prevDraft?.locked ? 'lock' : !draft.locked && prevDraft?.locked ? 'unlock' : draft.verify ? 'verify' : 'update';
        DB.recordAudit(key, {
          prev: prevDraft,
          next: optimistic,
          by: draft?.by || 'user',
          model: draft?.model || '',
          action,
          at: new Date().toISOString(),
          rev: optimistic?.rev || 0
        }).catch(() => {});
      }
      scheduleWebSync();
    }
    refreshFamilyClusters();
    updateKhoSummaryCounts();
    notifyLiveDataChange({ keys: [key], broadcast: { drafts: { [key]: aiDrafts[key] } } });
    if (rerender) {
      if (familyGroupMode || !patchSingleCard(key, { justLocked: lastLockedKey === key })) {
        renderBankExplorer({ animate: false });
      }
    }
  }
  function readEditor(ed) {
    const type = ed.dataset.type;
    if (type === 'match') {
      // Lưu kèm chữ của hai cột: LMS xáo thứ tự cột mỗi lần quét lại, chỉ lưu số (a→3) sẽ bị hiểu sai.
      const md = renderedRaw.get(ed.dataset.key)?.matchData || {};
      const textOf = (col, k) => (md[col] || []).find(x => String(x.key) === String(k))?.text;
      return { pairs: [...ed.querySelectorAll('select[data-a]')].filter(s => s.value).map(s => ({ a: s.dataset.a, b: s.value, colA: textOf('colA', s.dataset.a), colB: textOf('colB', s.value) })) };
    }
    if (type === 'sequences') return { order: [...ed.querySelectorAll('.ai-seq li')].map(li => li.dataset.step) };
    if (type === 'fill') return { blanks: [...ed.querySelectorAll('input[data-blank]')].map(i => i.value.trim()) };
    return { choices: [...ed.querySelectorAll('input[data-choice]:checked')].map(i => i.value) };
  }
  function pairTargetHtml(q, bKey, highlightTerms = []) {
    const b = (q?.matchData?.colB || []).find(x => String(x.key) === String(bKey));
    return b ? formatWithHighlight(b.text, highlightTerms) : 'Chưa ghép, bấm để chọn';
  }
  function saveFromEditor(ed) {
    const key = ed.dataset.key;
    const q = renderedRaw.get(key), old = q && khoAnswer(q);
    if (old?.locked) return; // đã chốt: không sửa
    if (window.QuizSync?.canEdit && syncApi?.read && !QuizSync.canEdit(syncApi.read(), khoMeta)) {
      templateNote(khoMeta?.frozen ? 'Kho chuẩn đang được Chủ Kho đóng băng, chỉ có thể xem.' : 'Chế độ Chỉ đọc (Viewer): vào Luyện tập / Thi thử hoặc bấm Đổi nhóm để chỉnh sửa.');
      patchSingleCard(key);
      return;
    }
    const val = readEditor(ed);
    if (ed.dataset.type === 'match') {
      ed.querySelectorAll('.kho-pair').forEach(row => {
        const bKey = row.querySelector('select[data-a]')?.value || '';
        row.classList.toggle('is-empty', !bKey);
        row.querySelector('.kho-pair-text').innerHTML = pairTargetHtml(q, bKey);
      });
    } else if (ed.dataset.type === 'fill') {
      ed.closest('.kho-card')?.querySelectorAll('[data-fill]').forEach(el => {
        const text = val.blanks[Number(el.dataset.fill)] || '';
        el.textContent = text || el.dataset.gap;
        el.classList.toggle('is-empty', !text);
      });
    } else if (ed.dataset.type === 'multiplechoice') {
      const pickedSet = new Set(val.choices || []);
      ed.querySelectorAll('.raw-options label').forEach(lbl => {
        const inp = lbl.querySelector('input[data-choice]');
        const isPicked = !!(inp && (inp.checked || pickedSet.has(inp.value)));
        lbl.classList.toggle('is-picked', isPicked);
        let tag = lbl.querySelector('.kho-opt-picked-tag');
        if (isPicked && !tag) {
          tag = document.createElement('span');
          tag.className = 'kho-opt-picked-tag';
          tag.textContent = 'ĐÃ CHỌN';
          lbl.appendChild(tag);
        } else if (!isPicked && tag) {
          tag.remove();
        }
      });
    }
    const wasWrong = q ? isProvenWrong(q) : false;
    const wasDisputed = q ? isDisputed(q) : false;
    storeDraft(key, { value: val, by: 'user', locked: false, model: old?.model, effort: old?.effort, at: new Date().toISOString() }, false);
    const status = ed.querySelector('.ai-status');
    if (status) status.textContent = 'Bạn sửa · Vừa xong';
    const cardEl = ed.closest('.kho-card');
    if (cardEl && q) {
      const nowWrong = isProvenWrong(q);
      const nowDisputed = isDisputed(q);
      if (wasWrong !== nowWrong || wasDisputed !== nowDisputed) {
        patchSingleCard(key);
        return;
      }
      const st = khoState(q);
      const stPill = cardEl.querySelector('.kho-state');
      if (stPill && !nowDisputed) {
        stPill.textContent = st === 'draft' ? 'Đáp án tạm' : st === 'locked' ? 'ĐÃ CHỐT' : 'Chưa có đáp án';
        stPill.className = `kho-state kho-state-${st}${st === 'draft' ? ' is-draft-quiet' : st === 'locked' ? ' is-locked' : ''}`;
      }
      cardEl.classList.remove('state-none', 'state-draft', 'state-locked');
      cardEl.classList.add(`state-${st}`);
    }
  }
  function filterCleanAttempts(list) {
    const fn = V && typeof V.isLegacyPoisonedBanner80Attempt === 'function' ? V.isLegacyPoisonedBanner80Attempt : null;
    return (Array.isArray(list) ? list : []).filter(a => a && (!fn || !fn(a)));
  }

  async function initDeduction() {
    if (!V) return;
    let scrubbedLocal = false;
    try {
      if (extStore) {
        const d = await chrome.storage.local.get(['quizmaster_attempts', 'quizmaster_deduction', 'quizmaster_pending_attempt']);
        khoAttempts = filterCleanAttempts(d.quizmaster_attempts);
        khoDeduction = d.quizmaster_deduction || {};
        pendingAttempt = d.quizmaster_pending_attempt || null;
      } else {
        const rawLocal = JSON.parse(localStorage.getItem('quizmaster_attempts_app') || '[]');
        khoAttempts = filterCleanAttempts(rawLocal);
        scrubbedLocal = Array.isArray(rawLocal) && khoAttempts.length !== rawLocal.length;
        if (scrubbedLocal) localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts));
        khoDeduction = JSON.parse(localStorage.getItem('quizmaster_deduction_app') || '{}');
        pendingAttempt = JSON.parse(localStorage.getItem('quizmaster_pending_attempt') || 'null');
      }
    } catch {}
    await loadArchive();
    if (extStore) {
      chrome.storage.onChanged.addListener((c, area) => {
        if (area !== 'local') return;
        if (c[ATTEMPT_ARCHIVE_KEY]) { khoArchive = c[ATTEMPT_ARCHIVE_KEY].newValue || []; if (currentView === 'history') renderHistoryView({ live: true }); }
        if (c.quizmaster_attempts) khoAttempts = filterCleanAttempts(c.quizmaster_attempts.newValue);
        if (c.quizmaster_deduction) khoDeduction = c.quizmaster_deduction.newValue || {};
        if (c.quizmaster_pending_attempt) pendingAttempt = c.quizmaster_pending_attempt.newValue || null;
        if ((c.quizmaster_attempts || c.quizmaster_deduction) && currentView === 'history') renderHistoryView({ live: true });
        if (c.quizmaster_attempts || c.quizmaster_deduction || c.quizmaster_pending_attempt) {
          renderDeductionPanel();
          if (currentView === 'bank' && rawView()) renderBankExplorer();
        }
      });
    }
    document.getElementById('deduction-recompute')?.addEventListener('click', async () => {
      await runDeductionRecompute();
      renderBankExplorer();
    });
    document.getElementById('deduction-probe-btn')?.addEventListener('click', () => {
      renderProbeRecommendations();
    });
    document.getElementById('deduction-probe-out')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-probe-jump]');
      if (!btn) return;
      const targetKey = btn.dataset.probeJump;
      const q = inventory.all.find(x => Q.keyOf(x) === targetKey);
      if (!q) return;
      const box = document.getElementById('bank-search-box');
      if (box) {
        box.value = q.questionId ? String(q.questionId) : q.question.slice(0, 48);
        document.getElementById('kho-status-filter').value = 'all';
        filterBankCards();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
    document.getElementById('deduction-clear')?.addEventListener('click', async () => {
      if (!khoAttempts.length || !confirm('Xóa lịch sử các lượt điểm % trên máy này? (Không xóa các câu hỏi hay đáp án đã chốt.)')) return;
      khoAttempts = []; khoDeduction = {};
      await saveArchive([]);
      if (extStore) await chrome.storage.local.set({ quizmaster_attempts: [], quizmaster_deduction: {} });
      else { localStorage.setItem('quizmaster_attempts_app', '[]'); localStorage.setItem('quizmaster_deduction_app', '{}'); }
      renderDeductionPanel();
      renderBankExplorer();
    });
    document.getElementById('deduction-record-btn')?.addEventListener('click', async () => {
      const pct = Number(document.getElementById('deduction-pct-input')?.value);
      if (!pendingAttempt?.items?.length) return;
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) { templateNote('Nhập phần trăm điểm hợp lệ từ 0 đến 100.'); return; }
      const total = pendingAttempt.total || pendingAttempt.items.length;
      const correct = Math.round((pct * total) / 100);
      const attempt = { ...pendingAttempt, scorePct: Math.round(pct), correct, total, scoreParserVersion: 2, recordedAt: new Date().toISOString() };
      pendingAttempt.recorded = true;
      if (extStore) {
        await chrome.storage.local.set({ quizmaster_pending_attempt: pendingAttempt });
        const res = await chrome.runtime.sendMessage({ type: 'quizmaster_record_attempt', attempt }).catch(() => null);
        if (res?.ok) {
          khoDeduction = res.deduction || khoDeduction;
          const unl = res.newlyUnlocked ? `, bỏ chốt ngay ${res.newlyUnlocked} câu sai` : '';
          templateNote(`Đã ghi lượt ${attempt.scorePct}% (${correct}/${total}): chốt +${res.newlyLocked || 0} câu${unl}, loại trừ +${res.newlyFlaggedWrong || 0} đáp án sai.`);
        }
      } else {
        const recList = [attempt, ...khoAttempts.filter(a => a.id !== attempt.id)];
        const splitRec = window.QuizSync?.splitAttempts ? QuizSync.splitAttempts(recList) : { active: recList.slice(0, 500), overflow: [] };
        khoAttempts = splitRec.active;
        await archiveAdd(splitRec.overflow);
        localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts));
        localStorage.setItem('quizmaster_pending_attempt', JSON.stringify(pendingAttempt));
        await runDeductionRecompute();
        scheduleWebSync(1500);
      }
      document.getElementById('deduction-pct-input').value = '';
      renderDeductionPanel();
      renderBankExplorer();
    });
    renderDeductionPanel();
    // Tự động rà soát & bỏ chốt ngay nếu trong Kho đang có câu vừa Đã chốt vừa Chứng minh Sai / mâu thuẫn điểm %
    if (scrubbedLocal) await runDeductionRecompute({ silent: true });
    sanitizeLockedWrongDrafts({ allowRecompute: true }).catch(() => {});
  }

  function hasAnyLockedWrongDraft() {
    const qByKey = {};
    for (const q of inventory.all) qByKey[Q.keyOf(q)] = q;
    for (const [key, d] of Object.entries(aiDrafts || {})) {
      if (!d || d.deleted) continue;
      if ((d.locked || d.provenBy === 'math' || d.proofReason) && d.verify?.verdict === 'proven_wrong') return true;
      const q = qByKey[key];
      if (q && d.locked && findWrongProof(q, d.value, d)) return true;
    }
    return false;
  }

  async function sanitizeLockedWrongDrafts(opts = {}) {
    if (!V) return false;
    const needsFreshSolve = !!(opts.allowRecompute && khoAttempts.length > 0 && khoDeduction?.rules !== V.DEDUCTION_RULES);
    const hasBrokenLock = hasAnyLockedWrongDraft();
    if (!needsFreshSolve && !hasBrokenLock) return false;

    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_run_deduction' }).catch(() => null);
      if (res?.ok) {
        khoDeduction = res.deduction || khoDeduction;
        renderDeductionPanel();
        if (res.newlyUnlocked || res.newlyFlaggedWrong || res.newlyLocked) {
          const fresh = await chrome.storage.local.get(AI.ANSWERS_KEY).catch(() => ({}));
          if (fresh?.[AI.ANSWERS_KEY]) aiDrafts = fresh[AI.ANSWERS_KEY];
          renderBankExplorer({ animate: false });
          return true;
        }
      }
      return false;
    }

    if (needsFreshSolve) {
      await runDeductionRecompute({ silent: true });
      return true;
    }
    if (typeof V.reconcileDraftsWithDeduction !== 'function') return false;
    const questionsByKey = {};
    for (const q of inventory.all) questionsByKey[Q.keyOf(q)] = q;
    const reconciled = V.reconcileDraftsWithDeduction(aiDrafts, khoDeduction || {}, {
      questionsByKey,
      nextDraft: window.QuizSync ? QuizSync.nextDraft : null,
      nowIso: new Date().toISOString()
    });
    if (!reconciled.changedKeys.length) return false;
    aiDrafts = reconciled.answers;
    localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts));
    scheduleWebSync(800);
    updateKhoSummaryCounts();
    applySurgicalBankUpdate(reconciled.changedKeys);
    if (reconciled.newlyUnlocked) {
      templateNote(`Đã tự động bỏ chốt ngay ${reconciled.newlyUnlocked} câu bị chứng minh Sai từ điểm %.`);
    }
    return true;
  }

  async function runDeductionRecompute(opts = {}) {
    if (!V) return;
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_run_deduction' }).catch(() => null);
      if (res?.ok) {
        khoDeduction = res.deduction || {};
        if (!opts.silent) {
          const unl = res.newlyUnlocked ? `, bỏ chốt ngay ${res.newlyUnlocked} câu sai` : '';
          templateNote(`Đã giải hệ ${res.totalAttempts || 0} lượt %: chứng minh Đúng ${khoDeduction.stats?.provenTrueCount || 0} câu, loại trừ Sai ${khoDeduction.stats?.provenFalseCount || 0} đáp án${unl}.`);
        }
      }
      renderDeductionPanel();
      return;
    }
    khoAttempts = filterCleanAttempts(khoAttempts);
    localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts));
    const questionsByKey = {}, serverProven = {}, priorProven = {};
    for (const q of inventory.all) {
      const k = Q.keyOf(q);
      questionsByKey[k] = q;
      const sv = Q.answerValueOf(q);
      if (sv) { const sig = V.canonicalAnswer(q, sv); if (sig) serverProven[k] = { sig, value: sv }; }
      const a = aiDrafts[k];
      if (!serverProven[k] && a && !a.deleted && a.locked && a.userVerified && a.value) { const sig = V.canonicalAnswer(q, a.value); if (sig) serverProven[k] = { sig, value: a.value }; }
      if (!serverProven[k] && a && !a.deleted && a.locked && a.provenBy === 'math' && a.verify?.verdict !== 'proven_wrong' && a.value) {
        const sig = V.canonicalAnswer(q, a.value);
        if (sig) priorProven[k] = { sig, value: a.value, reason: a.proofReason || 'Đã chứng minh % từ trước', direct: !!a.proofDirect };
      }
    }
    const attempts = V.withFullScoreAttempts(khoAttempts, khoArchive);
    khoDeduction = (await runComputeWorker('solveAttempts', { attempts, opts: { questionsByKey, serverProven, priorProven } })) || V.solveAttempts(attempts, { questionsByKey, serverProven, priorProven });
    const nowIso = new Date().toISOString();
    const reconciled = typeof V.reconcileDraftsWithDeduction === 'function'
      ? V.reconcileDraftsWithDeduction(aiDrafts, khoDeduction, {
          questionsByKey,
          nextDraft: window.QuizSync ? QuizSync.nextDraft : null,
          nowIso
        })
      : { answers: aiDrafts, changedKeys: [], auditEvents: [], newlyLocked: 0, newlyUnlocked: 0, newlyFlaggedWrong: 0 };
    aiDrafts = reconciled.answers;
    localStorage.setItem('quizmaster_deduction_app', JSON.stringify(khoDeduction));
    if (reconciled.changedKeys.length) {
      localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts));
      if (DB && typeof DB.recordAudit === 'function') {
        for (const ev of reconciled.auditEvents) {
          DB.recordAudit(ev.key, ev).catch(() => {});
        }
      }
      scheduleWebSync(800);
      updateKhoSummaryCounts();
      applySurgicalBankUpdate(reconciled.changedKeys);
    }
    if (!opts.silent && (reconciled.newlyUnlocked || reconciled.newlyLocked || reconciled.newlyFlaggedWrong)) {
      const unl = reconciled.newlyUnlocked ? `, bỏ chốt ngay ${reconciled.newlyUnlocked} câu sai` : '';
      templateNote(`Đã giải hệ ${khoAttempts.length} lượt %: chứng minh Đúng ${khoDeduction.stats?.provenTrueCount || 0} câu, loại trừ Sai ${khoDeduction.stats?.provenFalseCount || 0} đáp án${unl}.`);
    }
    renderDeductionPanel();
  }

  function renderDeductionPanel() {
    // Lượt mới / suy luận mới: cập nhật số lượt trên nút và vẽ lại tab Lịch sử lượt nếu đang mở.
    const histCount = document.getElementById('header-history-count'); if (histCount) histCount.textContent = allAttemptsForHistory().length;
    if (currentView === 'history') renderHistoryView({ live: true });
    const statusEl = document.getElementById('deduction-status');
    const summaryEl = document.getElementById('deduction-summary');
    const manualBox = document.getElementById('deduction-manual-box');
    const pendingInfo = document.getElementById('deduction-pending-info');
    if (!statusEl || !summaryEl) return;
    const st = khoDeduction?.stats || { totalAttempts: khoAttempts.length, provenTrueCount: 0, provenFalseCount: 0, unresolvedCount: 0 };
    statusEl.textContent = `${st.totalAttempts || 0} lượt / ${st.provenTrueCount || 0} chốt`;
    const satNote = st.satProvenCount ? ` (SAT/ILP giải thêm: <b>${st.satProvenCount}</b>)` : '';
    summaryEl.innerHTML = st.totalAttempts
      ? `Đã ghi <b>${st.totalAttempts}</b> lượt nộp bài. Chứng minh Đúng: <b>${st.provenTrueCount}</b> câu${satNote}, loại trừ Sai: <b>${st.provenFalseCount}</b> đáp án, đang theo dõi: <b>${st.unresolvedCount}</b> câu.`
      : 'Chưa có lượt nộp bài nào. Khi bạn tự nộp bài trên learning2ne1.com, tiện ích tự đọc điểm % để chứng minh câu Đúng và loại trừ câu Sai.';
    const hasPending = !!(pendingAttempt?.items?.length && !pendingAttempt.recorded);
    if (manualBox) manualBox.hidden = !hasPending;
    if (hasPending && pendingInfo) pendingInfo.textContent = `${pendingAttempt.items.length} câu`;
  }

  function renderProbeRecommendations() {
    const out = document.getElementById('deduction-probe-out');
    if (!out || !V?.recommendProbe) return;
    const questionsByKey = {};
    for (const q of inventory.all) questionsByKey[Q.keyOf(q)] = q;
    const res = V.recommendProbe(khoAttempts, questionsByKey, aiDrafts, khoDeduction, { limit: 6 });
    out.hidden = false;
    const passPct = Math.round((res.safePassProb || 0) * 1000) / 10;
    const rows = (res.recommended || []).map((item, idx) => {
      const q = questionsByKey[item.key];
      const stem = q ? q.question.slice(0, 72) : item.key;
      return `<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px; padding:4px 0; border-top:1px solid var(--border-color);">
        <div style="font-size:12px;"><b>${idx + 1}.</b> ${escapeHtml(stem)}${q && q.question.length > 72 ? '...' : ''}<br><span style="color:var(--text-muted);">Điểm ưu tiên ${item.score}: ${escapeHtml(item.reason || '')}</span></div>
        <button type="button" class="btn btn-outline" style="height:26px; padding:0 8px; font-size:11.5px; flex-shrink:0;" data-probe-jump="${escapeHtml(item.key)}">Xem</button>
      </div>`;
    }).join('');
    out.innerHTML = `<div><b>Xác suất đạt mốc >=80%:</b> ${passPct}% | <b>Câu chưa chốt:</b> ${res.uncertainCount || 0}</div>` +
      (rows || '<div style="margin-top:4px; color:var(--text-muted);">Chưa có câu nghi ngờ nào cần ưu tiên dò thử.</div>');
  }

  async function askOne(ed) {
    const q = renderedRaw.get(ed.dataset.key), btn = ed.querySelector('[data-ai-ask]');
    if (!q) return;
    const useConsensus = !!document.getElementById('ai-consensus')?.checked && typeof AI.askConsensus === 'function';
    btn.disabled = true; btn.textContent = useConsensus ? 'Bỏ phiếu AI...' : 'Đang hỏi...';
    const eliminated = khoDeduction?.provenFalse?.[ed.dataset.key] || [];
    try {
      const draft = useConsensus
        ? await AI.askConsensus(aiSettings, q, { runs: 3, eliminated, getImage: getImageForAI })
        : await AI.ask(aiSettings, q, { eliminated, getImage: getImageForAI });
      await storeDraft(ed.dataset.key, draft, true);
    }
    catch (err) {
      btn.disabled = false; btn.textContent = ed.closest('.qm-compact-row') ? 'AI' : 'Hỏi AI';
      const st = ed.querySelector('.ai-status'); if (st) st.textContent = err.message;
      else templateNote(`Lỗi AI: ${err.message}`);
    }
  }
  async function verifyOne(ed) {
    const q = renderedRaw.get(ed.dataset.key), btn = ed.querySelector('[data-ai-verify]');
    const cur = q && khoAnswer(q);
    if (!q || !cur) return;
    btn.disabled = true; btn.textContent = 'Đang kiểm định...';
    const eliminated = khoDeduction?.provenFalse?.[ed.dataset.key] || [];
    try {
      const verify = await AI.verify(aiSettings, q, cur, { eliminated, getImage: getImageForAI });
      await storeDraft(ed.dataset.key, { ...stripVirtual(cur), verify }, true);
    } catch (err) {
      btn.disabled = false; btn.textContent = ed.closest('.qm-compact-row') ? 'Kiểm' : 'Kiểm định';
      const st = ed.querySelector('.ai-status'); if (st) st.textContent = err.message;
      else templateNote(`Lỗi kiểm định: ${err.message}`);
    }
  }
  async function waitIfBatchPaused() {
    while (aiBatchPaused && (aiBatchRunning || aiVerifyRunning)) {
      await new Promise(r => setTimeout(r, 250));
    }
  }
  async function answerFiltered() {
    const btn = document.getElementById('ai-answer-all'), out = document.getElementById('ai-progress');
    if (aiBatchRunning) { aiBatchRunning = false; aiBatchPaused = false; return; }
    if (document.getElementById('kho-status-filter').value === 'deleted') { out.textContent = 'Đang xem mục Đã xóa; chọn mục khác để hỏi AI.'; return; }
    const todo = getFilteredBank().filter(q => !khoAnswer(q) && AI.answerable(q));
    if (!todo.length) { out.textContent = 'Không còn câu nào cần trả lời trong bộ lọc này.'; return; }
    const useConsensus = !!document.getElementById('ai-consensus')?.checked && typeof AI.askConsensus === 'function';
    aiBatchRunning = true; aiBatchPaused = false; btn.textContent = 'Dừng';
    const t0 = Date.now();
    UI?.aiDock?.start?.({
      title: useConsensus ? 'Bỏ phiếu đồng thuận AI (3 lượt)' : 'Đang giải AI song song',
      total: todo.length,
      onPause: () => {
        aiBatchPaused = !aiBatchPaused;
        UI.aiDock.update({ done: done + failed, total: todo.length, paused: aiBatchPaused, label: aiBatchPaused ? 'Đã tạm dừng' : 'Đang tiếp tục...' });
      },
      onStop: () => { aiBatchRunning = false; aiBatchPaused = false; }
    });
    let done = 0, failed = 0, lastError = '';
    if (typeof AI.runBatch === 'function') {
      const batch = await AI.runBatch(todo, async q => {
        await waitIfBatchPaused();
        if (!aiBatchRunning) return null;
        const key = Q.keyOf(q), eliminated = khoDeduction?.provenFalse?.[key] || [];
        const draft = useConsensus
          ? await AI.askConsensus(aiSettings, q, { runs: 3, eliminated, getImage: getImageForAI })
          : await AI.ask(aiSettings, q, { eliminated, getImage: getImageForAI });
        await storeDraft(key, draft, false);
        done++;
        return draft;
      }, {
        settings: aiSettings,
        shouldStop: () => !aiBatchRunning,
        onProgress: info => {
          const processed = info.completed + info.failed;
          const elapsedSec = Math.max(0.5, (Date.now() - t0) / 1000);
          const speed = processed / elapsedSec;
          const etaSec = speed > 0 ? Math.round((info.total - processed) / speed) : null;
          out.textContent = `Đang giải song song ${processed}/${info.total} (luồng: ${info.concurrency})...`;
          UI?.aiDock?.update?.({ done: processed, total: info.total, speed: `${speed.toFixed(1)} câu/s`, etaSec, paused: aiBatchPaused, label: `Luồng: ${info.concurrency}` });
        }
      });
      failed = batch.stats.failed;
      if (batch.errors?.length) lastError = batch.errors[batch.errors.length - 1]?.error?.message || String(batch.errors[batch.errors.length - 1]?.error || '');
      const avgSec = (batch.stats.avgLatencyMs / 1000).toFixed(1);
      aiBatchRunning = false; aiBatchPaused = false; btn.textContent = 'Giải các câu đang lọc';
      const summary = `Xong ${done} câu (${avgSec}s/câu, luồng cuối ${batch.stats.finalConcurrency})${failed ? `, lỗi ${failed}: ${lastError}` : '.'}`;
      out.textContent = summary;
      UI?.aiDock?.finish?.(summary);
    } else {
      for (const q of todo) {
        await waitIfBatchPaused();
        if (!aiBatchRunning) break;
        out.textContent = `Đang giải ${done + failed + 1}/${todo.length}...`;
        if (done + failed) await new Promise(r => setTimeout(r, AI.PACE_MS));
        const key = Q.keyOf(q), eliminated = khoDeduction?.provenFalse?.[key] || [];
        try { await storeDraft(key, await AI.ask(aiSettings, q, { eliminated, getImage: getImageForAI }), false); done++; }
        catch (err) {
          failed++; lastError = err.message; console.warn('[QuizMaster] AI:', err.message, q);
          if (AI.isFatal(err.message)) break;
        }
        UI?.aiDock?.update?.({ done: done + failed, total: todo.length, paused: aiBatchPaused });
      }
      aiBatchRunning = false; aiBatchPaused = false; btn.textContent = 'Giải các câu đang lọc';
      const summary = `Xong ${done} câu${failed ? `, lỗi ${failed}. Lỗi: ${lastError}` : '.'}`;
      out.textContent = summary;
      UI?.aiDock?.finish?.(summary);
    }
    renderBankExplorer();
  }
  async function verifyFiltered() {
    const btn1 = document.getElementById('ai-verify-all'), btn2 = document.getElementById('kho-verify-filtered'), out = document.getElementById('ai-progress');
    if (aiVerifyRunning) { aiVerifyRunning = false; aiBatchPaused = false; return; }
    if (document.getElementById('kho-status-filter').value === 'deleted') { templateNote('Đang xem mục Đã xóa; chọn mục khác để kiểm định.'); return; }
    const todo = getFilteredBank().filter(q => {
      const d = khoAnswer(q);
      return d && !d.locked && AI.answerable(q);
    });
    if (!todo.length) {
      const msg = 'Không có đáp án tạm (chưa chốt) nào trong bộ lọc để kiểm định.';
      if (out) out.textContent = msg; templateNote(msg);
      return;
    }
    aiVerifyRunning = true; aiBatchPaused = false;
    if (btn1) btn1.textContent = 'Dừng kiểm định';
    if (btn2) btn2.textContent = 'Dừng kiểm định';
    const t0 = Date.now();
    let done = 0, agreed = 0, disagreed = 0, failed = 0, lastError = '';
    UI?.aiDock?.start?.({
      title: 'Kiểm định chéo giáo trình & AI',
      total: todo.length,
      onPause: () => {
        aiBatchPaused = !aiBatchPaused;
        UI.aiDock.update({ done: done + failed, total: todo.length, paused: aiBatchPaused, label: aiBatchPaused ? 'Đã tạm dừng' : `Khớp ${agreed}, nghi sai ${disagreed}` });
      },
      onStop: () => { aiVerifyRunning = false; aiBatchPaused = false; }
    });
    if (typeof AI.runBatch === 'function') {
      const batch = await AI.runBatch(todo, async q => {
        await waitIfBatchPaused();
        if (!aiVerifyRunning) return null;
        const key = Q.keyOf(q), cur = khoAnswer(q);
        if (!cur) return null;
        const eliminated = khoDeduction?.provenFalse?.[key] || [];
        const verify = await AI.verify(aiSettings, q, cur, { eliminated, getImage: getImageForAI });
        await storeDraft(key, { ...stripVirtual(cur), verify }, false);
        done++;
        if (verify.verdict === 'agree') agreed++;
        else disagreed++;
        return verify;
      }, {
        settings: aiSettings,
        shouldStop: () => !aiVerifyRunning,
        onProgress: info => {
          const processed = info.completed + info.failed;
          const elapsedSec = Math.max(0.5, (Date.now() - t0) / 1000);
          const speed = processed / elapsedSec;
          const etaSec = speed > 0 ? Math.round((info.total - processed) / speed) : null;
          const msg = `Kiểm định song song ${processed}/${info.total} (luồng: ${info.concurrency}): khớp ${agreed}, nghi sai ${disagreed}...`;
          if (out) out.textContent = msg; templateNote(msg);
          UI?.aiDock?.update?.({ done: processed, total: info.total, speed: `${speed.toFixed(1)} câu/s`, etaSec, paused: aiBatchPaused, label: `Khớp ${agreed} · Nghi sai ${disagreed}` });
        }
      });
      failed = batch.stats.failed;
      if (batch.errors?.length) lastError = batch.errors[batch.errors.length - 1]?.error?.message || String(batch.errors[batch.errors.length - 1]?.error || '');
    } else {
      for (const q of todo) {
        await waitIfBatchPaused();
        if (!aiVerifyRunning) break;
        const key = Q.keyOf(q), cur = khoAnswer(q);
        if (!cur) continue;
        const msg = `Kiểm định ${done + failed + 1}/${todo.length} (${topicName(q)}): khớp ${agreed}, nghi sai ${disagreed}...`;
        if (out) out.textContent = msg; templateNote(msg);
        if (done + failed) await new Promise(r => setTimeout(r, AI.PACE_MS));
        const eliminated = khoDeduction?.provenFalse?.[key] || [];
        try {
          const verify = await AI.verify(aiSettings, q, cur, { eliminated, getImage: getImageForAI });
          await storeDraft(key, { ...stripVirtual(cur), verify }, false);
          done++;
          if (verify.verdict === 'agree') agreed++;
          else disagreed++;
        } catch (err) {
          failed++; lastError = err.message; console.warn('[QuizMaster] Verify:', err.message, q);
          if (AI.isFatal(err.message)) break;
        }
        UI?.aiDock?.update?.({ done: done + failed, total: todo.length, paused: aiBatchPaused });
      }
    }
    aiVerifyRunning = false; aiBatchPaused = false;
    if (btn1) btn1.textContent = 'Kiểm định chéo 3 chủ đề';
    if (btn2) btn2.textContent = 'Kiểm định chéo';
    const doneMsg = `Đã kiểm định ${done} câu: ${agreed} khớp chuẩn, ${disagreed} cần kiểm tra${failed ? `, lỗi ${failed} (${lastError})` : ''}.`;
    if (out) out.textContent = doneMsg; templateNote(doneMsg);
    UI?.aiDock?.finish?.(doneMsg);
    renderBankExplorer();
  }
  function verificationMarkup(q, key, d) {
    const strips = [];
    const math = V ? V.verifyMath(q, d?.value) : null;
    const wrongs = khoDeduction?.provenFalse?.[key] || [];
    const conflicts = khoDeduction?.conflicted?.[key] || [];
    const curSig = V && d?.value ? V.canonicalAnswer(q, d.value) : null;
    const curHitSystemWrong = !!(
      (curSig && wrongs.some(w => w?.sig === curSig))
      || (curSig && conflicts.some(c => c?.sig === curSig))
    );
    const curHitWrong = curHitSystemWrong || (!d?.locked && d?.verify?.verdict === 'proven_wrong');
    const susp = !d?.locked && khoDeduction?.suspicion?.[key];

    if (d?.provenBy === 'math' && !curHitWrong) {
      strips.push({
        cls: 'is-ok',
        summary: `Chứng minh 100% Đúng: ${d.proofReason || 'Suy luận toán học từ điểm % nộp bài'}`,
        afterHtml: citeAttemptsHtml(q, d.value)
      });
    }
    if (conflicts.length && d?.verify?.verdict !== 'proven_wrong') {
      const cHit = curSig ? conflicts.find(c => c?.sig === curSig) : conflicts[0];
      if (cHit) {
        strips.push({
          cls: 'is-err',
          summary: `Mâu thuẫn suy luận điểm % (đã bỏ chốt để kiểm tra): ${cHit.reason || 'Các lượt nộp bài cho kết quả trái ngược nhau'}`
        });
      }
    }
    let elimDetailsHtml = '';
    if (wrongs.length && V) {
      const uniqueWrongs = [...new Set(wrongs.map(w => V.formatAnswerPreview(q, w.value)).filter(Boolean))];
      if (uniqueWrongs.length === 1 && uniqueWrongs[0].length <= 130 && !d?.locked) {
        strips.push({ cls: 'is-err', summary: `Đã loại trừ (chứng minh Sai): ${uniqueWrongs[0]}` });
      } else if (uniqueWrongs.length) {
        const title = d?.locked
          ? `Đã loại trừ ${uniqueWrongs.length} phương án sai trước khi chốt (bấm để xem)`
          : `Đã loại trừ ${uniqueWrongs.length} phương án sai (bấm để xem chi tiết)`;
        elimDetailsHtml = `<details class="kho-elim-details"><summary>${escapeHtml(title)}</summary><ul class="kho-elim-list">${uniqueWrongs.map(txt => `<li>${formatAcademic(txt)}</li>`).join('')}</ul></details>`;
      }
    }
    if (susp && susp.score >= 30) {
      strips.push({ cls: 'is-warn', summary: `Cảnh báo điểm %: Nghi sai ${susp.score}% qua ${susp.appearances} lượt nộp bài.` });
    }
    if (math) {
      const cls = math.matchesDraft === true ? 'is-ok' : math.matchesDraft === false ? 'is-err' : 'is-math';
      const label = math.matchesDraft === true ? 'Khớp công thức' : math.matchesDraft === false ? 'LỆCH công thức' : 'Công thức tính';
      const actionHtml = math.matchesDraft === false && math.suggestedChoice && !d?.locked
        ? `<button type="button" class="btn btn-outline" data-apply-math>Áp dụng ${escapeHtml(math.display)}</button>` : '';
      strips.push({ cls, summary: `${label}: ${math.formula} = ${math.display}`, actionHtml });
    }
    if (d?.consensus) {
      const cls = (d.agreementPct || 0) >= 67 ? 'is-ok' : 'is-warn';
      strips.push({ cls, summary: `Đồng thuận AI (${d.majorityCount || 0}/${d.validRuns || d.runs || 3} lượt, ${d.agreementPct || 0}%${d.multiProvider ? ', đa nhà cung cấp' : ''})` });
    }
    if (V && d?.value) {
      const unitGuard = typeof V.checkUnitMagnitude === 'function' ? V.checkUnitMagnitude(q, d.value) : null;
      if (unitGuard && !unitGuard.ok && unitGuard.warnings?.length) {
        strips.push({ cls: 'is-warn', summary: `Cảnh báo đơn vị: ${unitGuard.warnings.map(w => w.message).join('; ')}` });
      }
      const fillGuard = typeof V.checkFillFormattingRisk === 'function' ? V.checkFillFormattingRisk(q, d.value) : null;
      if (fillGuard?.risky && fillGuard.hints?.length) {
        strips.push({ cls: 'is-warn', summary: `Lưu ý điền từ: ${fillGuard.hints.join('; ')}` });
      }
      const structGuard = typeof V.checkStructuralIntegrity === 'function' ? V.checkStructuralIntegrity(q, d.value) : null;
      if (structGuard && !structGuard.ok && structGuard.issues?.length) {
        strips.push({ cls: 'is-err', summary: `Lỗi cấu trúc đáp án: ${structGuard.issues.join('; ')}` });
      }
    }
    if (d?.verify && !(d.locked && d.verify.verdict === 'proven_wrong' && !curHitSystemWrong)) {
      const v = d.verify;
      const cls = v.verdict === 'agree' ? 'is-ok' : v.verdict === 'proven_wrong' || v.verdict === 'disagree' ? 'is-err' : 'is-warn';
      const head = v.verdict === 'proven_wrong' ? 'Chứng minh Sai từ điểm %'
        : v.verdict === 'agree' ? `AI kiểm định${v.crossModel ? ' chéo' : ''}: Khớp (${v.confidence || 0}%)`
        : v.verdict === 'disagree' ? `AI phản biện${v.crossModel ? ' chéo' : ''}: Nghi sai (${v.confidence || 0}%)`
        : `AI phản biện: Cần kiểm tra (${v.confidence || 0}%)`;
      const citePart = v.citation ? ` [${v.citation}]` : '';
      const sugPreview = v.verdict !== 'agree' && v.suggested && V ? V.formatAnswerPreview(q, v.suggested) : '';
      const actionHtml = sugPreview && !d?.locked ? `<button type="button" class="btn btn-primary" data-apply-suggested>Áp dụng đề xuất</button>` : '';
      const reasonPart = v.reason ? ` - ${v.reason}` : '';
      const sugPart = sugPreview ? ` | Đề xuất: ${sugPreview}` : '';
      strips.push({ cls, summary: `${head}${citePart}${reasonPart}${sugPart}`, actionHtml });
    }

    const rows = strips.map(st => `
      <div class="kho-evidence-strip ${st.cls}" data-open-syllabus role="button" tabindex="0" title="${escapeHtml(st.summary)}">
        <span class="kho-evidence-text">${formatAcademic(st.summary)}</span>
        ${st.actionHtml || ''}
        <span class="kho-evidence-link">Xem slide ↗</span>
      </div>${st.afterHtml || ''}
    `);
    if (elimDetailsHtml) rows.push(elimDetailsHtml);

    const lineInfo = V?.detectLineCodeQuestion ? V.detectLineCodeQuestion(q) : null;
    if (lineInfo) {
      const waves = lineInfo.schemes.map(sid => {
        const meta = V.LINE_SCHEMES.find(s => s.id === sid) || { label: sid, rule: '' };
        return `<div class="kho-wave-item"><div class="kho-wave-item-head"><b>${escapeHtml(meta.label)}</b><span>${escapeHtml(meta.rule)}</span></div>${V.renderLineCodeSVG(lineInfo.bits, sid, { manchesterMode: 'thomas', cellW: 36 })}</div>`;
      }).join('');
      const poly = V.binaryToPolynomial(lineInfo.bits);
      rows.push(`<details class="kho-wave-card"><summary>Xem dạng sóng chuẩn cho chuỗi bit ${escapeHtml(lineInfo.bits)} (${lineInfo.bits.length} bit)</summary><p class="lab-poly-bar">Đa thức: <code>${escapeHtml(poly)}</code></p><div class="kho-wave-list">${waves}</div></details>`);
    }
    return rows.length ? `<div class="kho-verify-stack">${rows.join('')}</div>` : '';
  }

  function buildCardSubPanel(q, key, d) {
    const mode = openSubPanels.get(key);
    if (!mode) return '';
    if (mode === 'note') {
      const note = userNotes[key] || { text: '', tags: [] };
      return `
        <div class="qm-note-box">
          <label>Ghi chú cá nhân cho câu hỏi này
            <textarea class="search-input" data-note-text rows="2" placeholder="Nhập mẹo nhớ, công thức hoặc lý do chọn..." style="height:auto; padding:8px 10px;">${escapeHtml(note.text || '')}</textarea>
          </label>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            <input type="text" class="search-input" data-note-tags placeholder="Thẻ phân loại (vd: hay-nham, chuong-2, cong-thuc)" value="${escapeHtml((note.tags || []).join(', '))}" style="flex:1; min-width:180px;">
            <button type="button" class="btn btn-primary" data-save-note>Lưu ghi chú</button>
          </div>
        </div>
      `;
    }
    if (mode === 'tutor') {
      const hist = tutorChats.get(key) || [];
      const dist = distractorCache.get(key) || null;
      const distHtml = dist
        ? `<div class="qm-tutor-msg is-ai"><b>Lý do đúng:</b> ${formatAcademic(dist.correctReason || '')}${dist.citation ? ` <span class="kho-verify-cite">${escapeHtml(dist.citation)}</span>` : ''}${(dist.distractors || []).length ? '<ul style="margin:6px 0 0 16px;">' + dist.distractors.map(x => `<li><b>${escapeHtml(x.option)}:</b> ${formatAcademic(x.whyWrong)}</li>`).join('') + '</ul>' : ''}</div>`
        : '';
      const msgsHtml = hist.map(m => `<div class="qm-tutor-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}"><b>${m.role === 'user' ? 'Bạn' : 'Gia sư AI'}:</b> ${formatAcademic(m.content || '')}</div>`).join('');
      return `
        <div class="qm-tutor-box">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong>Gia sư AI & Giải thích phương án nhiễu</strong>
            <button type="button" class="btn btn-outline" data-explain-distractors>Giải thích các phương án sai</button>
          </div>
          ${distHtml}
          ${msgsHtml || '<p class="ai-note" style="margin:0;">Đặt câu hỏi bất kỳ về câu này (Gia sư AI tự đính kèm slide giáo trình, công thức và ảnh).</p>'}
          <div style="display:flex; gap:6px;">
            <input type="text" class="search-input" data-tutor-input placeholder="VD: Tại sao đáp án B lại sai?" style="flex:1;">
            <button type="button" class="btn btn-primary" data-tutor-send>Gửi</button>
          </div>
        </div>
      `;
    }
    if (mode === 'similar') {
      const sims = AI?.findSimilarQuestions ? AI.findSimilarQuestions(q, activeBank(), 3) : [];
      const rows = sims.length
        ? sims.map(s => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; border-top:1px solid var(--border-color);"><span><b>${Math.round((s.score || 0) * 100)}%</b> ${escapeHtml(String(s.question || '').slice(0, 96))}</span><button type="button" class="btn btn-outline" data-jump-similar="${escapeHtml(s.key)}">Mở</button></div>`).join('')
        : '<p class="ai-note" style="margin:0;">Không tìm thấy câu hỏi tương tự nổi bật.</p>';
      return `<div class="qm-note-box"><strong>3 câu hỏi tương tự nhất trong Kho (TF-IDF + Bigram)</strong>${rows}</div>`;
    }
    return '';
  }

  function buildUnifiedFooter(q, d, opts = {}) {
    const answerable = !!opts.answerable;
    const inDeleted = !!opts.inDeleted;
    const key = Q.keyOf(q);
    const note = userNotes[key];
    const source = safeUrl(q.sourceUrl);
    const rel = shortRelTime(d?.lockedAt || d?.at || q.capturedAt || q.createdAt);
    const capRel = shortRelTime(q.capturedAt || q.createdAt);
    const who = !d ? 'Chưa có đáp án'
      : d.provenBy === 'math' ? 'Chứng minh %'
      : d.by === 'server' ? 'Máy chủ'
      : d.by === 'user' ? 'Bạn sửa'
      : `${d.by === 'gemini' || d.by === 'openai_compat' ? '' : 'Claude '}${AI?.labelOf ? AI.labelOf(d.model) : (d.model || 'AI')}`;

    const metaParts = [
      q.questionId ? `<span class="kho-meta-id">#${escapeHtml(q.questionId)}</span>` : '',
      `<span>${escapeHtml(sourceLabels[Q.siteOf(q)] || 'Chưa rõ nguồn')}</span>`,
      `<span title="${escapeHtml(capRel.full)}">${escapeHtml(capRel.short)}</span>`
    ].filter(Boolean).join('<span class="kho-meta-dot" aria-hidden="true">·</span>');
    const aiMetaHtml = answerable
      ? `<span class="ai-status" title="${escapeHtml(rel.full)}">${escapeHtml(who)}${d ? ` · ${escapeHtml(rel.short)}` : ''}</span>`
      : '';

    const refBtns = [];
    refBtns.push('<button type="button" class="btn btn-outline kho-btn-ghost-ref" data-open-syllabus title="Xem slide giáo trình đối chiếu">Xem slide</button>');
    refBtns.push('<button type="button" class="btn btn-outline kho-btn-ghost-ref" data-open-diff title="So sánh ma trận 4 chiều và lịch sử chỉnh sửa">So sánh</button>');
    refBtns.push(`<button type="button" class="btn btn-outline kho-btn-ghost-ref" data-toggle-sub="tutor" title="Hỏi Gia sư AI hoặc giải thích phương án nhiễu">Gia sư</button>`);
    refBtns.push(`<button type="button" class="btn btn-outline kho-btn-ghost-ref" data-toggle-sub="note" title="Ghi chú và thẻ cá nhân">${note?.text || note?.tags?.length ? 'Ghi chú*' : 'Ghi chú'}</button>`);

    const actionBtns = [];
    if (answerable && !inDeleted) {
      if (d?.locked) {
        actionBtns.push('<button type="button" class="btn btn-outline" data-unlock title="Mở chốt đáp án (L)">Bỏ chốt</button>');
      } else {
        actionBtns.push('<button type="button" class="btn btn-outline kho-btn-ai-tint" data-ai-ask title="Hỏi AI giải câu này (A)">Hỏi AI</button>');
        if (d) actionBtns.push('<button type="button" class="btn btn-outline kho-btn-ai-tint" data-ai-verify title="Kiểm định chéo (V)">Kiểm định</button>');
        actionBtns.push('<button type="button" class="btn btn-lock-subtle" data-lock title="Chốt đáp án (L)">Chốt đáp án</button>');
      }
    }

    const overflowItems = [];
    overflowItems.push(`<button type="button" class="qm-menu-item" data-pin-toggle>${note?.pinned ? 'Bỏ ghim câu này' : 'Ghim lên đầu'}</button>`);
    overflowItems.push('<button type="button" class="qm-menu-item" data-toggle-sub="similar">Xem 3 câu tương tự</button>');
    overflowItems.push('<button type="button" class="qm-menu-item" data-copy-q>Chép câu hỏi & đáp án</button>');
    overflowItems.push('<button type="button" class="qm-menu-item" data-copy-link>Chép liên kết (#q)</button>');
    overflowItems.push('<button type="button" class="qm-menu-item" data-edit-manual>Sửa nội dung câu</button>');
    if (answerable && !inDeleted && d && !d.locked && d.by !== 'server') {
      overflowItems.push('<button type="button" class="qm-menu-item" data-ai-clear>Xóa đáp án tạm</button>');
    }
    if (source) {
      overflowItems.push(`<a class="qm-menu-item" href="${escapeHtml(source)}" target="_blank" rel="noopener noreferrer">Mở bài gốc ↗</a>`);
    }
    overflowItems.push('<div class="qm-menu-sep"></div>');
    overflowItems.push(inDeleted
      ? '<button type="button" class="qm-menu-item" data-restore>Khôi phục câu</button>'
      : '<button type="button" class="qm-menu-item is-danger" data-delete>Xóa câu hỏi</button>');

    const moreHtml = `
      <details class="kho-more-menu">
        <summary class="btn btn-outline" aria-label="Thao tác thêm" title="Thao tác thêm">...</summary>
        <div class="kho-more-list">${overflowItems.join('')}</div>
      </details>
    `;

    const sepHtml = actionBtns.length ? '<span class="kho-footer-sep" aria-hidden="true"></span>' : '';
    return `<footer class="kho-card-footer-unified"><div class="kho-footer-meta">${metaParts}${aiMetaHtml ? `<span class="kho-meta-dot" aria-hidden="true">·</span>${aiMetaHtml}` : ''}</div><div class="kho-footer-actions">${refBtns.join('')}${sepHtml}${actionBtns.join('')}${moreHtml}</div></footer>${buildCardSubPanel(q, key, d)}`;
  }

  // Cặp nối có kèm chữ (colA/colB) thì tìm lại mã cột hiện tại theo chữ, vì LMS có thể đã xáo thứ tự cột.
  function remapPairsByText(q, pairs) { return Q.rekeyMatchPairs(q, { pairs }); }
  // Điền đáp án thẳng vào chỗ trống của đề để đọc liền cả câu. Số chỗ trống không khớp số ô thì giữ nguyên đề.
  function fillStemBlanks(html, q, blanks = []) {
    const gap = /_{2,}|\.{4,}|…{2,}/g;
    if ((html.match(gap) || []).length !== (q.blankCount || 1)) return html;
    let i = 0;
    return html.replace(gap, m => {
      const text = blanks[i] || '';
      return `<span class="kho-stem-fill${text ? '' : ' is-empty'}" data-fill="${i++}" data-gap="${m}">${escapeHtml(text || m)}</span>`;
    });
  }
  function draftEditor(q, highlightTerms = [], explain = '') {
    if (!AI || !AI.answerable(q)) return Q.answerState(q) !== 'missing' ? missingNotice(q) + answerMarkup(q) : missingNotice(q);
    const key = Q.keyOf(q), d = khoAnswer(q), v = d?.value || {}, type = Q.typeOf(q), lock = d?.locked ? ' disabled' : '';
    renderedRaw.set(key, q);
    const uid = 'ai' + renderedRaw.size;
    let body;
    if (type === 'match') {
      const livePairs = remapPairsByText(q, v.pairs);
      body = `<div class="kho-pairs">${(q.matchData.colA || []).map(a => {
        const bKey = livePairs.find(p => String(p.a) === String(a.key))?.b ?? '';
        const options = q.matchData.colB.map(b => `<option value="${escapeHtml(b.key)}" ${String(b.key) === String(bKey) ? 'selected' : ''}>${escapeHtml(b.key)}. ${escapeHtml(b.text)}</option>`).join('');
        return `<label class="kho-pair${bKey ? '' : ' is-empty'}"><span class="kho-pair-a"><b>${escapeHtml(a.key)}</b><span>${formatWithHighlight(a.text, highlightTerms)}</span></span><span class="kho-pair-b"><span class="kho-pair-text">${pairTargetHtml(q, bKey, highlightTerms)}</span><select${lock} data-a="${escapeHtml(a.key)}" aria-label="Ghép ${escapeHtml(a.key)}. ${escapeHtml(a.text)}"><option value="">Chưa ghép</option>${options}</select></span></label>`;
      }).join('')}</div>`;
    } else if (type === 'sequences') {
      const items = q.sequenceItems?.length ? q.sequenceItems : q.steps;
      const order = v.order?.length === items.length && v.order.every(s => items.includes(s)) ? v.order : items;
      body = `<ol class="ai-seq">${order.map((s, sIdx) => `<li draggable="${!lock}" data-step="${escapeHtml(s)}"><span class="ai-grip" aria-hidden="true">⠿</span><span class="ai-seq-num" aria-hidden="true">${sIdx + 1}</span><span class="ai-step">${formatWithHighlight(s, highlightTerms)}</span><button type="button"${lock} data-move="-1" aria-label="Chuyển lên">↑</button><button type="button"${lock} data-move="1" aria-label="Chuyển xuống">↓</button></li>`).join('')}</ol>`;
    } else if (type === 'fill') {
      const foldedTerms = (highlightTerms || []).map(t => (UI?.fold ? UI.fold(t) : String(t).toLowerCase())).filter(t => t.length >= 2);
      body = `<div class="kho-fills">${Array.from({ length: q.blankCount || 1 }, (_, i) => {
        const valStr = String(v.blanks?.[i] || '');
        const fVal = UI?.fold ? UI.fold(valStr) : valStr.toLowerCase();
        const isHit = foldedTerms.length > 0 && valStr && foldedTerms.some(t => fVal.includes(t));
        return `<label class="kho-fill"><span>${(q.blankCount || 1) > 1 ? `Ô ${i + 1}` : 'Đáp án'}</span><input${lock} size="${Math.max(12, valStr.length + 2)}" class="search-input ai-blank${isHit ? ' is-find-match' : ''}" data-blank="${i}" aria-label="Ô trống ${i + 1}" placeholder="Nhập đáp án" value="${escapeHtml(valStr)}"></label>`;
      }).join('')}</div>`;
    } else {
      const isSingle = q.selectionMode !== 'multiple'
        && !((Q.expected(q)?.length || 0) > 1)
        && !((q.correctAnswers?.length || 0) > 1)
        && !((v.choices?.length || 0) > 1);
      const input = isSingle ? 'radio' : 'checkbox';
      const indCls = isSingle ? 'kho-opt-radio' : 'kho-opt-check';
      const pickedLabel = d?.locked ? 'ĐÃ CHỐT' : 'ĐÃ CHỌN';
      body = `<div class="raw-options">${q.options.map((o, idx) => {
        const isPicked = !!v.choices?.includes(o);
        return `<label${isPicked ? ' class="is-picked"' : ''}><input${lock} type="${input}" class="${indCls}" name="${uid}" data-choice value="${escapeHtml(o)}" ${isPicked ? 'checked' : ''}><span class="kho-opt-key" aria-hidden="true">${idx + 1}</span><span class="kho-opt-text">${formatWithHighlight(o, highlightTerms)}</span>${isPicked ? `<span class="kho-opt-picked-tag">${pickedLabel}</span>` : ''}</label>`;
      }).join('')}</div>`;
    }
    const proof = verificationMarkup(q, key, d);
    const asideEmpty = !proof && explain.includes('qm-explain is-empty');
    return `<div class="ai-editor${d?.locked ? ' is-locked' : ''}" data-key="${escapeHtml(key)}" data-type="${type}"><div class="kho-answer">${body}</div><div class="kho-aside${asideEmpty ? ' is-empty' : ''}">${explain}${proof}</div>${buildUnifiedFooter(q, d, { answerable: true, inDeleted: false })}</div>`;
  }
  // Câu chỉ mới thấy ở trang kết quả (hoặc nhập thiếu) nên chưa có hai cột/lựa chọn/các bước để làm bài.
  function missingNotice(q) {
    const what = { match: 'hai cột A và B', sequences: 'các bước', fill: 'số ô trống' }[Q.typeOf(q)] || 'các phương án';
    return `<p class="kho-missing"><b>Chưa có ${what}.</b> Câu này mới chỉ thấy ở trang kết quả, nơi trường không hiển thị phần này. Khi lần quét sau gặp lại đúng câu này trên trang làm bài (đề ra ngẫu nhiên, nên cần quét nhiều vòng) thì tool tự bổ sung. Nếu không cần, bạn có thể xóa câu.</p>`;
  }
  function answerMarkup(q) {
    const verified = Q.answerState(q) === 'verified';
    let html = '';
    if (Q.typeOf(q) === 'match' && q.matchData) {
      const md = q.matchData;
      if (md.pairs?.length) html += '<div class="bank-pair-list">' + md.pairs.map(p => `<div class="bank-pair"><span>${escapeHtml(p.colA || p.textA)}</span><span aria-hidden="true">→</span><span>${escapeHtml(p.colB || p.textB)}</span></div>`).join('') + '</div>';
      else html += `<p class="bank-answer-text">${escapeHtml(q.answer || 'Chưa thu thập được đáp án.')}</p>`;
      if (md.colA?.length || md.colB?.length) html += `<details class="bank-structure"><summary>Xem hai cột gốc (${md.colA?.length || 0} mục)</summary><div class="bank-source-columns">${['colA', 'colB'].map((key, i) => `<div><strong>Cột ${i ? 'B' : 'A'}</strong>${(md[key] || []).map(v => `<p><b>${escapeHtml(v.key)}.</b> ${escapeHtml(v.text)}</p>`).join('')}</div>`).join('')}</div></details>`;
    } else if (Q.typeOf(q) === 'sequences') {
      if (verified && q.correctSequence?.length) html += '<ol class="bank-ordered-steps">' + q.correctSequence.map(step => `<li>${escapeHtml(step)}</li>`).join('') + '</ol>';
      else {
        html += `<p class="bank-answer-text">${escapeHtml(q.answer || 'Chưa có đáp án máy chủ.')}</p>`;
        const choices = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
        if (choices.length) html += `<details class="bank-structure"><summary>Xem ${choices.length} bước đã thu thập (chưa xác nhận thứ tự)</summary><ul class="bank-unordered-steps">${choices.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ul></details>`;
      }
    } else {
      html += `<p class="bank-answer-text">${escapeHtml(q.answer || 'Chưa thu thập được đáp án.')}</p>`;
      if (q.options?.length) html += `<details class="bank-structure"><summary>Xem ${q.options.length} lựa chọn gốc</summary><ul class="bank-options">${q.options.map(o => `<li class="${verified && (q.correctAnswers || [q.answer]).some(a => Q.normalize(a) === Q.normalize(o)) ? 'option-correct' : ''}">${escapeHtml(o)}</li>`).join('')}</ul></details>`;
    }
    return html;
  }
  function renderDistribution() {
    const table = document.getElementById('bank-distribution-body');
    if (!table) return;
    const selectedSource = document.getElementById('bank-source-filter').value;
    const selectedStatus = document.getElementById('bank-status-filter').value;
    table.innerHTML = Object.entries(sourceLabels).map(([source, label]) => {
      const rows = inventory.all.filter(q => Q.siteOf(q) === source);
      return `<tr><th scope="row"><span class="bank-source-badge source-${source}">${label}</span></th>${Object.keys(statusLabels).map(status => {
        const count = rows.filter(q => Q.answerState(q) === status).length;
        const selected = selectedSource === source && (selectedStatus === status || (selectedStatus === 'all' && rawView() && status === 'missing'));
        return `<td><button type="button" data-source="${source}" data-status="${status}" class="distribution-count ${selected ? 'selected' : ''}" aria-pressed="${selected}" aria-label="${label}: ${count} câu, ${statusLabels[status]}">${count}</button></td>`;
      }).join('')}</tr>`;
    }).join('');
    table.querySelectorAll('button').forEach(button => button.addEventListener('click', () => {
      document.getElementById('bank-search-box').value = '';
      document.getElementById('bank-type-filter').value = 'ALL';
      document.getElementById('bank-source-filter').value = button.dataset.source;
      setMode(button.dataset.status === 'missing' ? 'raw' : 'bank');
      document.getElementById('bank-status-filter').value = button.dataset.status;
      filterBankCards();
    }));
  }
  function buildPageNumbers(cur, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const out = [1];
    if (cur > 4) out.push('…');
    const start = Math.max(2, Math.min(cur - 1, total - 4));
    const end = Math.min(total - 1, Math.max(cur + 1, 5));
    for (let p = start; p <= end; p++) out.push(p);
    if (cur < total - 3) out.push('…');
    out.push(total);
    return out;
  }

  function resetAllKhoFilters(rerender = true) {
    const qBox = document.getElementById('bank-search-box'); if (qBox) qBox.value = '';
    const st = document.getElementById('kho-status-filter'); if (st) st.value = 'all';
    const ty = document.getElementById('bank-type-filter'); if (ty) ty.value = 'ALL';
    const tp = document.getElementById('bank-topic-filter'); if (tp) tp.value = 'all';
    const fm = document.getElementById('bank-family-filter'); if (fm) fm.value = 'all';
    const sr = document.getElementById('bank-source-filter'); if (sr) sr.value = 'all';
    const bs = document.getElementById('bank-status-filter'); if (bs) bs.value = 'all';
    if (rerender) filterBankCards();
  }

  function renderActiveFilterChips() {
    const box = document.getElementById('kho-active-filters');
    if (!box) return;
    const chips = [];
    const query = (document.getElementById('bank-search-box')?.value || '').trim();
    const kho = document.getElementById('kho-status-filter')?.value || 'all';
    const type = document.getElementById('bank-type-filter')?.value || 'ALL';
    const topic = document.getElementById('bank-topic-filter')?.value || 'all';
    const famSel = document.getElementById('bank-family-filter');
    const family = famSel?.value || 'all';
    const source = document.getElementById('bank-source-filter')?.value || 'all';

    const statusNames = {
      none: 'Chưa có đáp án', draft: 'Đáp án tạm', locked: 'Đã chốt',
      disputed: 'Cần kiểm tra', incomplete: 'Thiếu cột / lựa chọn',
      deleted: 'Đã xóa', families: 'Cụm tương tự', anomalies: 'Bất thường cụm'
    };
    if (query) chips.push({ key: 'query', label: `Từ khóa: "${query.slice(0, 32)}${query.length > 32 ? '...' : ''}"` });
    if (kho !== 'all') chips.push({ key: 'status', label: `Trạng thái: ${statusNames[kho] || kho}` });
    if (type !== 'ALL') chips.push({ key: 'type', label: `Dạng: ${typeLabels[type] || type}` });
    if (topic !== 'all') chips.push({ key: 'topic', label: `Chủ đề: ${topic}` });
    if (family !== 'all') {
      const famLabel = famSel?.selectedOptions?.[0]?.textContent || family;
      chips.push({ key: 'family', label: `Cụm: ${famLabel.slice(0, 42)}${famLabel.length > 42 ? '...' : ''}` });
    }
    if (source !== 'all') chips.push({ key: 'source', label: `Nguồn: ${sourceLabels[source] || source}` });

    box.hidden = chips.length === 0;
    if (!chips.length) { box.innerHTML = ''; return; }
    box.innerHTML = chips.map(c => `
      <span class="qm-filter-chip">
        <span>${escapeHtml(c.label)}</span>
        <button type="button" class="qm-filter-chip-x" data-clear-filter="${escapeHtml(c.key)}" aria-label="Bỏ lọc ${escapeHtml(c.label)}">×</button>
      </span>
    `).join('') + '<button type="button" class="qm-filter-reset" data-reset-filters>Đặt lại tất cả</button>';
  }

  function renderEmptyState(filteredCount, anomalyCount) {
    const emptyEl = document.getElementById('bank-empty');
    if (!emptyEl) return;
    emptyEl.classList.toggle('hidden', filteredCount > 0);
    if (filteredCount > 0) return;

    const kho = document.getElementById('kho-status-filter')?.value || 'all';
    let title = 'Không tìm thấy câu hỏi phù hợp';
    let desc = 'Thử bỏ bớt bộ lọc đang bật hoặc kiểm tra lại từ khóa tìm kiếm.';
    let actions = '<button type="button" class="btn btn-primary" data-empty-action="reset-filters">Xóa toàn bộ bộ lọc</button>';

    if (inventory.all.length === 0) {
      title = 'Kho câu hỏi đang trống';
      desc = 'Bạn có thể nhập tệp JSON / Excel câu hỏi có sẵn hoặc bật Đồng bộ nhóm bằng mã mời 6 số để tải kho về ngay.';
      actions = '<button type="button" class="btn btn-primary" data-empty-action="import">Nhập JSON / Excel</button><button type="button" class="btn btn-outline" data-empty-action="sync">Mở Đồng bộ nhóm</button>';
    } else if (kho === 'disputed') {
      title = 'Không có câu nào cần kiểm tra';
      desc = 'Mọi đáp án trong bộ lọc hiện tại đều không có xung đột kiểm định hoặc nghi ngờ điểm %.';
      actions = '<button type="button" class="btn btn-primary" data-empty-action="reset-filters">Xem tất cả câu</button>' +
        (anomalyCount ? `<button type="button" class="btn btn-outline" data-empty-action="anomalies">Xem ${anomalyCount} câu bất thường cụm</button>` : '');
    } else if (kho === 'none') {
      title = 'Tất cả câu trong bộ lọc đều đã có đáp án';
      desc = 'Bạn có thể chuyển sang chế độ Rà soát tập trung để chốt nhanh các đáp án tạm đối chiếu với slide.';
      actions = '<button type="button" class="btn btn-primary" data-empty-action="triage-all">Rà soát tập trung toàn kho</button><button type="button" class="btn btn-outline" data-empty-action="reset-filters">Xem tất cả câu</button>';
    } else {
      actions += '<button type="button" class="btn btn-outline" data-empty-action="triage-all">Rà soát tập trung toàn kho</button>';
    }

    const illoKind = inventory.all.length === 0
      ? 'welcome-totp'
      : (kho === 'none' || kho === 'disputed') ? 'all-done' : 'empty-search';
    const illoHtml = UI?.illustration
      ? `<div class="qm-empty-illo" aria-hidden="true">${UI.illustration(illoKind)}</div>`
      : `<div class="kho-empty-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="6"></circle><path d="M13.5 13.5L17.5 17.5"></path></svg></div>`;

    emptyEl.innerHTML = `
      ${illoHtml}
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(desc)}</p>
      <div class="kho-empty-actions">${actions}</div>
    `;
  }

  function sortForCompactTable(items) {
    if (!khoCompactView || !compactSort.sortKey) return items;
    const dir = compactSort.sortDir === 'asc' ? 1 : -1;
    const col = compactSort.sortKey;
    const rankState = q => {
      if (isDisputed(q)) return 0;
      const st = khoState(q);
      return st === 'locked' ? 3 : st === 'draft' ? 2 : 1;
    };
    const rankConf = q => {
      const d = khoAnswer(q);
      if (!d) return -1;
      if (d.provenBy === 'math') return 101;
      if (d.verify && Number.isFinite(Number(d.verify.confidence))) return Number(d.verify.confidence);
      return d.locked ? 95 : 50;
    };
    return [...items].sort((a, b) => {
      if (col === 'id') {
        const na = Number(a.questionId) || 0, nb = Number(b.questionId) || 0;
        if (na !== nb) return (na - nb) * dir;
        return String(a.questionId || '').localeCompare(String(b.questionId || '')) * dir;
      }
      if (col === 'type') return (typeLabels[Q.typeOf(a)] || '').localeCompare(typeLabels[Q.typeOf(b)] || '', 'vi') * dir;
      if (col === 'topic') return topicName(a).localeCompare(topicName(b), 'vi') * dir;
      if (col === 'status') return (rankState(a) - rankState(b)) * dir;
      if (col === 'conf') return (rankConf(a) - rankConf(b)) * dir;
      return 0;
    });
  }

  function updateKhoSummaryCounts() {
    const records = activeBank();
    const states = { none: 0, draft: 0, locked: 0 };
    records.forEach(q => states[khoState(q)]++);
    const total = records.length || 1;
    const lockedPct = records.length ? Math.round((states.locked / records.length) * 100) : 0;
    const sumEl = document.getElementById('bank-summary');
    if (sumEl) {
      sumEl.innerHTML = `<span class="kho-stat-chip"><b>${records.length}</b> câu</span><span class="kho-stat-chip is-locked"><b>${states.locked}</b> đã chốt</span><span class="kho-stat-chip is-draft"><b>${states.draft}</b> đáp án tạm</span><span class="kho-stat-chip"><b>${states.none}</b> chưa có</span>`;
    }
    const progLockedEl = document.getElementById('kho-prog-locked');
    const progDraftEl = document.getElementById('kho-prog-draft');
    const progWrap = document.getElementById('kho-progress-wrap');
    const lockedLabel = `${states.locked}/${records.length} (${lockedPct}%)`;
    if (progLockedEl) {
      if (UI?.rollNumber) UI.rollNumber(progLockedEl, lockedLabel);
      else progLockedEl.textContent = lockedLabel;
    }
    if (progDraftEl) progDraftEl.textContent = String(states.draft);
    if (progWrap) progWrap.title = `Đã chốt ${states.locked} (${lockedPct}%) · Đáp án tạm ${states.draft} · Chưa có ${states.none}`;
    const progTrack = document.getElementById('kho-progress');
    if (progTrack) {
      progTrack.innerHTML = ['locked', 'draft', 'none'].map(k => `<span class="kho-bar-${k}" style="width:${(states[k] / total * 100).toFixed(2)}%"></span>`).join('') + '<span class="kho-prog-ticks" aria-hidden="true"></span>';
    }
    const incompleteCount = records.filter(q => !AI.answerable(q)).length;
    const provenWrongCount = records.filter(isProvenWrong).length;
    const disputedCount = records.filter(isDisputed).length;
    const statusSel = document.getElementById('kho-status-filter');
    const statusListEl = document.getElementById('kho-status-list');
    if (statusSel && statusListEl) {
      const items = [
        ['all', 'Tất cả', records.length],
        ['none', 'Chưa có đáp án', states.none],
        ['draft', 'Đáp án tạm', states.draft],
        ['locked', 'Đã chốt', states.locked],
        ...(provenWrongCount ? [['proven_wrong', 'Câu sai (100%)', provenWrongCount]] : []),
        ...(disputedCount ? [['disputed', 'Cần kiểm tra', disputedCount]] : []),
        ...(incompleteCount ? [['incomplete', 'Thiếu cột / lựa chọn', incompleteCount]] : [])
      ];
      statusListEl.innerHTML = items.map(([value, label, count]) => `<button type="button" class="kho-item${statusSel.value === value ? ' active' : ''}" data-value="${value}" aria-pressed="${statusSel.value === value}"><span>${label}</span><span class="kho-count">${count}</span></button>`).join('');
      statusListEl.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => { statusSel.value = btn.dataset.value; filterBankCards(); }));
    }
    const anomalyKeySet = getAnomalyKeySet();
    const anomPill = document.getElementById('smart-pill-anomalies');
    if (anomPill) anomPill.textContent = anomalyKeySet.size ? `${anomalyKeySet.size} Bất thường cụm` : 'Bất thường cụm';
    const filtered = getFilteredBank();
    const resCountEl = document.getElementById('bank-result-count');
    if (resCountEl) resCountEl.textContent = filtered.length === records.length ? `${records.length} câu` : `${filtered.length} / ${records.length} câu`;
    updateAICostPreview();
    return { records, states, incompleteCount, disputedCount, anomalyKeySet, filtered };
  }

  function buildSingleCardHtml(q, cardIdxNum, ctx = {}) {
    const stateLabel = { none: 'Chưa có đáp án', draft: 'Đáp án tạm', locked: 'Đã chốt' };
    const inDeleted = !!ctx.inDeleted;
    const famById = ctx.famById || new Map((khoFamilies?.families || []).map(f => [f.id, f]));
    const anomalyKeySet = ctx.anomalyKeySet || getAnomalyKeySet();
    const highlightTerms = ctx.highlightTerms || [];
    const state = khoState(q);
    const provenWrong = !inDeleted && isProvenWrong(q);
    const disputed = !inDeleted && isDisputed(q);
    const key = Q.keyOf(q);
    const qType = Q.typeOf(q);
    const tpName = topicName(q);
    const typeCls = UI?.typeColorClass ? UI.typeColorClass(qType) : '';
    const topicCls = UI?.topicColorClass ? UI.topicColorClass(tpName) : 'is-topic-0';
    const famId = khoFamilies?.keyToFamily?.[key];
    const fam = famId ? famById.get(famId) : null;
    const isAnom = anomalyKeySet.has(key);
    const note = userNotes[key];
    const famBadge = fam
      ? `<button type="button" class="qm-mini-tag${isAnom ? ' is-warn' : ''}" data-filter-family="${escapeHtml(fam.id)}" title="Lọc ${fam.count} câu cùng dạng biến thể">${isAnom ? `Lệch cụm (${fam.count})` : `Cụm ${fam.count} câu`}</button>`
      : '';
    const pinBadge = note?.pinned ? '<span class="qm-pin-badge">Ghim</span>' : '';
    const driftBadge = q.driftDetected ? '<span class="qm-mini-tag is-warn" title="Nội dung đề đã thay đổi trên LMS">Đề đổi</span>' : '';
    const tagsHtml = (note?.tags || []).slice(0, 3).map(t => `<span class="qm-tag-pill">#${escapeHtml(t)}</span>`).join('');
    // Spine left border reserved strictly for exceptions: alert (Rose) overrides locked (Emerald)
    const cardMod = inDeleted ? '' : (disputed ? ' is-alert' : state === 'locked' ? ' is-locked' : '');
    const pillMod = inDeleted ? '' : (disputed ? ' is-alert' : state === 'locked' ? ' is-locked' : state === 'draft' ? ' is-draft-quiet' : '');
    const pillText = inDeleted ? 'Đã xóa' : (provenWrong ? 'CÂU SAI' : disputed ? 'Cần kiểm tra' : state === 'locked' ? 'ĐÃ CHỐT' : stateLabel[state]);
    const cardIdxStamp = String(cardIdxNum).padStart(2, '0');
    const hasInlineEditor = !inDeleted && AI && AI.answerable(q);
    const imgHtml = questionImagesHtml(q);
    renderedRaw.set(key, q);
    const explain = inDeleted ? '' : explainHtml(q, { edit: true });
    let stem = formatQuestionStemHtml(q.question, highlightTerms);
    if (hasInlineEditor && qType === 'fill') stem = fillStemBlanks(stem, q, khoAnswer(q)?.value?.blanks);
    return `<article class="bank-card bank-record kho-card state-${inDeleted ? 'deleted' : state}${cardMod}" data-type="${escapeHtml(qType)}" data-key="${escapeHtml(key)}">
      <header class="kho-card-head"><label class="kho-pick" title="Chọn câu này"><input type="checkbox" data-select ${selected.has(key) ? 'checked' : ''} aria-label="Chọn câu ${cardIdxNum}"><span class="kho-num kho-index-stamp ${typeCls}">${cardIdxStamp}</span></label><span class="q-type-badge kho-badge ${typeCls}">${typeLabels[qType] || escapeHtml(q.type)}</span><span class="kho-topic kho-topic-tag ${topicCls}"><span class="qm-topic-dot ${topicCls}" aria-hidden="true"></span>${escapeHtml(tpName)}</span>${pinBadge}${driftBadge}${famBadge}${tagsHtml}<span class="kho-state kho-state-${inDeleted ? 'deleted' : state}${pillMod}"${provenWrong ? ' title="Chứng minh 100% sai từ điểm % nộp bài (không phỏng đoán)"' : ''}>${pillText}</span></header>
      <h3 class="bank-card-q kho-q-text">${stem}</h3>${imgHtml}
      ${inDeleted ? '' : `<div class="bank-record-answer">${draftEditor(q, highlightTerms, explain)}</div>${hasInlineEditor ? '' : explain}`}
      ${hasInlineEditor ? '' : buildUnifiedFooter(q, khoAnswer(q), { answerable: false, inDeleted })}
    </article>`;
  }

  function patchSingleCard(key, opts = {}) {
    if (!key) return false;
    const grid = document.getElementById('bank-items-grid');
    if (!grid) return false;
    const oldEl = [...grid.querySelectorAll('.kho-card[data-key], .qm-compact-row[data-key]')].find(el => el.dataset.key === key);
    if (!oldEl) return false;
    const q = renderedRaw.get(key) || activeBank().find(x => Q.keyOf(x) === key);
    if (!q) return false;

    const filtered = getFilteredBank();
    const stillVisible = filtered.some(x => Q.keyOf(x) === key);

    // Sửa đáp án thì thẻ ở lại trang đang xem (vd tab Cần kiểm tra); chỉ khi chốt hoặc xóa câu mới rời danh sách.
    if (!stillVisible && (khoState(q) === 'locked' || isDeleted(q))) {
      oldEl.remove();
      renderedRaw.delete(key);
      const summary = updateKhoSummaryCounts();
      renderEmptyState(summary.filtered.length, summary.anomalyKeySet.size);
      paintBulk(summary.filtered);
      return true;
    }

    const inDeleted = document.getElementById('kho-status-filter')?.value === 'deleted';
    const curQueryVal = (document.getElementById('bank-search-box')?.value || '').trim();
    const highlightTerms = extractHighlightTerms(curQueryVal || finderQuery);
    const numEl = oldEl.querySelector('.kho-num');
    const cardIdxNum = Number(numEl?.textContent) || 1;
    const famById = new Map((khoFamilies?.families || []).map(f => [f.id, f]));
    const anomalyKeySet = getAnomalyKeySet();

    let nextHtml = '';
    if (khoCompactView && UI?.renderCompactRow) {
      const stateLabel = { none: 'Chưa có đáp án', draft: 'Đáp án tạm', locked: 'Đã chốt' };
      const state = khoState(q);
      const famId = khoFamilies?.keyToFamily?.[key];
      const fam = famId ? famById.get(famId) : null;
      const provenWrong = !inDeleted && isProvenWrong(q);
      nextHtml = UI.renderCompactRow(q, {
        key,
        index: cardIdxNum,
        typeLabel: typeLabels[Q.typeOf(q)] || q.type,
        state,
        stateLabel: inDeleted ? 'Đã xóa' : (provenWrong ? 'CÂU SAI' : stateLabel[state]),
        topic: topicName(q),
        draft: khoAnswer(q),
        selected: selected.has(key),
        inDeleted,
        disputed: isDisputed(q),
        familyBadge: fam ? (anomalyKeySet.has(key) ? `Lệch cụm (${fam.count})` : `Cụm ${fam.count}`) : ''
      });
    } else {
      nextHtml = buildSingleCardHtml(q, cardIdxNum, { inDeleted, famById, anomalyKeySet, highlightTerms });
    }

    const host = document.createElement('div');
    host.innerHTML = nextHtml;
    const newEl = host.firstElementChild || host.children?.[0];
    if (!newEl) return false;
    oldEl.replaceWith(newEl);

    if (opts.justLocked || lastLockedKey === key) {
      lastLockedKey = null;
      newEl.classList.add('is-just-locked');
      const clearSweep = () => newEl.classList.remove('is-just-locked');
      newEl.addEventListener('animationend', clearSweep, { once: true });
      setTimeout(clearSweep, 480);
    }
    if (!khoCompactView) {
    }
    const summary = updateKhoSummaryCounts();
    paintBulk(summary.filtered);
    return true;
  }

  // Vẽ lại danh sách làm trang ngắn đi giây lát nên trình duyệt kẹp vị trí cuộn lên đầu; giữ nguyên vị trí đang đọc.
  function renderBankExplorer(opts = {}) {
    const y = window.scrollY;
    renderBankExplorerCore(opts);
    if (y > 0 && Math.abs(window.scrollY - y) > 2) window.scrollTo({ top: y, behavior: 'instant' });
  }
  function renderBankExplorerCore(opts = {}) {
    const records = activeBank();
    sortBankQuestions(document.getElementById('bank-sort-order')?.value || 'newest');
    const filteredRaw = getFilteredBank();
    const filtered = sortForCompactTable(filteredRaw);
    const pageSize = bankPageSize || 20;
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    bankPage = Math.max(1, Math.min(bankPage, pages));
    if (document.getElementById('kho-status-filter').value === 'deleted' && !inventory.deleted.length) document.getElementById('kho-status-filter').value = 'all';
    const incompleteCount = records.filter(q => !AI.answerable(q)).length;
    if (document.getElementById('kho-status-filter').value === 'incomplete' && !incompleteCount) document.getElementById('kho-status-filter').value = 'all';
    const provenWrongCount = records.filter(isProvenWrong).length;
    if (document.getElementById('kho-status-filter').value === 'proven_wrong' && !provenWrongCount) document.getElementById('kho-status-filter').value = 'all';
    const disputedCount = records.filter(isDisputed).length;
    if (document.getElementById('kho-status-filter').value === 'disputed' && !disputedCount) document.getElementById('kho-status-filter').value = 'all';
    const states = { none: 0, draft: 0, locked: 0 };
    records.forEach(q => states[khoState(q)]++);
    const total = records.length || 1;
    const lockedPct = records.length ? Math.round((states.locked / records.length) * 100) : 0;
    document.getElementById('bank-summary').innerHTML = `<span class="kho-stat-chip"><b>${records.length}</b> câu</span><span class="kho-stat-chip is-locked"><b>${states.locked}</b> đã chốt</span><span class="kho-stat-chip is-draft"><b>${states.draft}</b> đáp án tạm</span><span class="kho-stat-chip"><b>${states.none}</b> chưa có</span>`;
    const progLockedEl = document.getElementById('kho-prog-locked');
    const progDraftEl = document.getElementById('kho-prog-draft');
    const progWrap = document.getElementById('kho-progress-wrap');
    const lockedLabel = `${states.locked}/${records.length} (${lockedPct}%)`;
    if (progLockedEl) {
      if (UI?.rollNumber) UI.rollNumber(progLockedEl, lockedLabel);
      else progLockedEl.textContent = lockedLabel;
    }
    if (progDraftEl) progDraftEl.textContent = String(states.draft);
    if (progWrap) progWrap.title = `Đã chốt ${states.locked} (${lockedPct}%) · Đáp án tạm ${states.draft} · Chưa có ${states.none}`;
    document.getElementById('kho-progress').innerHTML = ['locked', 'draft', 'none'].map(k => `<span class="kho-bar-${k}" style="width:${(states[k] / total * 100).toFixed(2)}%"></span>`).join('') + '<span class="kho-prog-ticks" aria-hidden="true"></span>';
    document.getElementById('bank-result-count').textContent = filtered.length === records.length ? `${records.length} câu` : `${filtered.length} / ${records.length} câu`;
    document.getElementById('bank-page-info').textContent = `Trang ${bankPage} / ${pages}`;
    // Danh sách đang bị lọc (ô tìm kiếm ở thanh bên thường bị khuất khi cuộn xuống): báo rõ ngay cạnh phân trang, kèm nút xóa nhanh.
    const filterNote = document.getElementById('bank-filter-note');
    if (filterNote) {
      const q = (document.getElementById('bank-search-box')?.value || '').trim();
      const others = document.getElementById('kho-active-filters')?.querySelectorAll('.qm-filter-chip').length || 0;
      const narrowed = filtered.length !== records.length;
      filterNote.hidden = !narrowed;
      filterNote.innerHTML = narrowed
        ? `Đang hiển thị <b>${filtered.length}</b> / ${records.length} câu${q ? ` (lọc theo từ khóa "${escapeHtml(q.slice(0, 40))}")` : ''}. ${q ? '<button type="button" class="bank-filter-note-btn" data-clear-search>Xóa từ khóa</button>' : ''}${others > (q ? 1 : 0) ? '<button type="button" class="bank-filter-note-btn" data-reset-all-filters>Bỏ mọi bộ lọc</button>' : ''}`
        : '';
    }
    document.getElementById('bank-prev-page').disabled = bankPage === 1;
    document.getElementById('bank-next-page').disabled = bankPage === pages;
    const numBox = document.getElementById('bank-page-numbers');
    if (numBox) {
      numBox.innerHTML = buildPageNumbers(bankPage, pages).map(item =>
        item === '…'
          ? `<span class="page-ellipsis" aria-hidden="true">…</span>`
          : `<button type="button" class="page-num-btn${item === bankPage ? ' active' : ''}" data-page="${item}" aria-current="${item === bankPage ? 'page' : 'false'}">${item}</button>`
      ).join('');
      numBox.querySelectorAll('button[data-page]').forEach(btn => btn.addEventListener('click', () => {
        bankPage = Number(btn.dataset.page) || 1;
        renderBankExplorer({ animate: true });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }));
    }
    const pageSelect = document.getElementById('bank-page-select');
    if (pageSelect) {
      pageSelect.innerHTML = Array.from({ length: pages }, (_, i) => `<option value="${i + 1}"${i + 1 === bankPage ? ' selected' : ''}>${i + 1} / ${pages}</option>`).join('');
    }
    document.querySelector('.bank-pagination').hidden = filtered.length === 0;
    document.getElementById('bank-export-visible').disabled = filtered.length === 0;
    const topicSel = document.getElementById('bank-topic-filter'), topicWant = topicSel.value;
    const topicCounts = {};
    records.forEach(q => { const t = topicName(q); topicCounts[t] = (topicCounts[t] || 0) + 1; });
    topicSel.innerHTML = '<option value="all">Tất cả chủ đề</option>' + Object.keys(topicCounts).sort((x, y) => x.localeCompare(y, 'vi')).map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)} (${topicCounts[t]})</option>`).join('');
    topicSel.value = topicCounts[topicWant] ? topicWant : 'all';

    // (#14) Family Clusters filter select & counts
    refreshFamilyClusters();
    const famList = khoFamilies?.families || [];
    const famById = new Map(famList.map(f => [f.id, f]));
    const famKeyCount = Object.keys(khoFamilies?.keyToFamily || {}).length;
    const anomalyKeySet = getAnomalyKeySet();
    const famSel = document.getElementById('bank-family-filter');
    if (famSel) {
      const prevFam = famSel.value || 'all';
      const optsHtml = [
        '<option value="all">Tất cả câu hỏi</option>',
        ...(famKeyCount ? [`<option value="clustered">Thuộc cụm câu tương tự (${famKeyCount} câu / ${famList.length} cụm)</option>`] : []),
        ...(anomalyKeySet.size ? [`<option value="anomalies">Cụm có đáp án bất thường (${anomalyKeySet.size} câu)</option>`] : []),
        ...famList.slice(0, 40).map(f => `<option value="${escapeHtml(f.id)}">[${f.count} câu${f.anomalies?.length ? ', lệch ' + f.anomalies.length : ''}] ${escapeHtml(String(f.template || f.signature).slice(0, 65))}</option>`)
      ];
      famSel.innerHTML = optsHtml.join('');
      famSel.value = [...famSel.options].some(o => o.value === prevFam) ? prevFam : 'all';
    }

    // (#3) Danh sách lọc thanh bên đã loại bỏ trùng lặp số đếm
    const listButtons = (el, items, current, onPick) => {
      el.innerHTML = items.map(([value, label, count]) => `<button type="button" class="kho-item${current === value ? ' active' : ''}" data-value="${value}" aria-pressed="${current === value}"><span>${label}</span><span class="kho-count">${count}</span></button>`).join('');
      el.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => onPick(btn.dataset.value)));
    };
    const statusSel = document.getElementById('kho-status-filter');
    if (statusSel.value === 'deleted') statusSel.value = 'all';
    if (statusSel.value === 'families' && !famKeyCount) statusSel.value = 'all';
    if (statusSel.value === 'anomalies' && !anomalyKeySet.size) statusSel.value = 'all';
    const backfillBar = document.getElementById('kho-backfill-bar');
    if (backfillBar) {
      backfillBar.hidden = !(statusSel.value === 'incomplete' && incompleteCount > 0);
      const msg = document.getElementById('kho-backfill-msg');
      if (msg && incompleteCount > 0) msg.textContent = `Còn ${incompleteCount} câu thiếu cột / lựa chọn (sau khi đã tự đối chiếu gộp từ toàn bộ Kho). Bấm để tự động dò quét bổ sung qua 3 chủ đề (chỉ đọc đề, không nộp bài).`;
    }
    listButtons(document.getElementById('kho-status-list'), [
      ['all', 'Tất cả', records.length],
      ['none', 'Chưa có đáp án', states.none],
      ['draft', 'Đáp án tạm', states.draft],
      ['locked', 'Đã chốt', states.locked],
      ...(provenWrongCount ? [['proven_wrong', 'Câu sai (100%)', provenWrongCount]] : []),
      ...(disputedCount ? [['disputed', 'Cần kiểm tra', disputedCount]] : []),
      ...(incompleteCount ? [['incomplete', 'Thiếu cột / lựa chọn', incompleteCount]] : [])
    ], statusSel.value, v => { statusSel.value = v; filterBankCards(); });
    const typeSel = document.getElementById('bank-type-filter');
    listButtons(document.getElementById('bank-type-tabs'), [
      ['ALL', 'Tất cả dạng', '4 dạng'],
      ...Object.entries(typeLabels).map(([t, label]) => {
        const dotCls = UI?.typeColorClass ? UI.typeColorClass(t) : '';
        return [t, `${dotCls ? `<span class="qm-type-dot ${dotCls}" aria-hidden="true"></span>` : ''}${label}`, records.filter(q => Q.typeOf(q) === t).length];
      })
    ], typeSel.value, v => { typeSel.value = v; filterBankCards(); });

    renderActiveFilterChips();
    const anomPill = document.getElementById('smart-pill-anomalies');
    if (anomPill) anomPill.textContent = anomalyKeySet.size ? `${anomalyKeySet.size} Bất thường cụm` : 'Bất thường cụm';
    const curQueryVal = (document.getElementById('bank-search-box')?.value || '').trim();
    const curFamVal = document.getElementById('bank-family-filter')?.value || 'all';
    document.querySelectorAll('#kho-smart-views [data-smart-view]').forEach(btn => {
      const sv = btn.dataset.smartView;
      const active = sv === 'anomalies' ? curFamVal === 'anomalies' : curQueryVal.toLowerCase().includes(sv.toLowerCase());
      btn.classList.toggle('active', active);
    });
    const fgBtn = document.getElementById('kho-family-group-toggle');
    if (fgBtn) fgBtn.classList.toggle('active', familyGroupMode);

    const grid = document.getElementById('bank-items-grid');
    const viewBtn = document.getElementById('kho-view-toggle');
    if (viewBtn) viewBtn.textContent = khoCompactView ? 'Dạng thẻ' : 'Dạng bảng';
    grid.classList.toggle('is-compact', khoCompactView);

    renderedRaw.clear();
    const stateLabel = { none: 'Chưa có đáp án', draft: 'Đáp án tạm', locked: 'Đã chốt' };
    const pageSlice = filtered.slice((bankPage - 1) * pageSize, bankPage * pageSize);
    const inDeleted = document.getElementById('kho-status-filter').value === 'deleted';
    const highlightTerms = extractHighlightTerms(curQueryVal || finderQuery);
    const sortOrderNow = document.getElementById('bank-sort-order')?.value || 'newest';

    const renderSingleCard = (q, i) => buildSingleCardHtml(q, (bankPage - 1) * pageSize + i + 1, { inDeleted, famById, anomalyKeySet, highlightTerms });

    if (khoCompactView && UI?.renderCompactRow) {
      grid.innerHTML = (pageSlice.length ? UI.renderCompactHeader(compactSort) : '') + pageSlice.map((q, i) => {
        const key = Q.keyOf(q);
        const state = khoState(q);
        const draft = khoAnswer(q);
        const famId = khoFamilies?.keyToFamily?.[key];
        const fam = famId ? famById.get(famId) : null;
        const provenWrong = !inDeleted && isProvenWrong(q);
        renderedRaw.set(key, q);
        return UI.renderCompactRow(q, {
          key,
          index: (bankPage - 1) * pageSize + i + 1,
          typeLabel: typeLabels[Q.typeOf(q)] || q.type,
          state,
          stateLabel: inDeleted ? 'Đã xóa' : (provenWrong ? 'CÂU SAI' : stateLabel[state]),
          topic: topicName(q),
          draft,
          selected: selected.has(key),
          inDeleted,
          disputed: isDisputed(q),
          familyBadge: fam ? (anomalyKeySet.has(key) ? `Lệch cụm (${fam.count})` : `Cụm ${fam.count}`) : ''
        });
      }).join('');
    } else if (familyGroupMode) {
      const grouped = new Map();
      const singles = [];
      pageSlice.forEach((q, i) => {
        const key = Q.keyOf(q);
        const famId = khoFamilies?.keyToFamily?.[key];
        if (famId) {
          if (!grouped.has(famId)) grouped.set(famId, []);
          grouped.get(famId).push({ q, i });
        } else {
          singles.push({ q, i });
        }
      });
      const chunks = [];
      for (const [famId, members] of grouped.entries()) {
        if (members.length === 1) {
          chunks.push(renderSingleCard(members[0].q, members[0].i));
        } else {
          const fam = famById.get(famId);
          const anomN = fam?.anomalies?.length || 0;
          chunks.push(`
            <details class="kho-card" open>
              <summary style="cursor:pointer; font-weight:600; display:flex; justify-content:space-between; gap:8px;">
                <span>Cụm biến thể (${members.length} câu trên trang${fam ? ` / ${fam.count} toàn kho` : ''}): ${escapeHtml(String(fam?.template || members[0].q.question).slice(0, 96))}</span>
                ${anomN ? `<span class="qm-mini-tag is-warn">Lệch ${anomN}</span>` : ''}
              </summary>
              <div style="display:grid; gap:12px; margin-top:12px;">${members.map(m => renderSingleCard(m.q, m.i)).join('')}</div>
            </details>
          `);
        }
      }
      singles.forEach(s => chunks.push(renderSingleCard(s.q, s.i)));
      grid.innerHTML = chunks.join('');
    } else {
      let lastTopic = null;
      const chunks = [];
      pageSlice.forEach((q, i) => {
        if (sortOrderNow === 'topic') {
          const tp = topicName(q);
          if (tp !== lastTopic) {
            const cnt = topicCounts[tp] || 0;
            chunks.push(`<div class="kho-topic-divider"><span>${escapeHtml(tp)}</span><span class="qm-mono">${cnt} câu</span></div>`);
            lastTopic = tp;
          }
        }
        chunks.push(renderSingleCard(q, i));
      });
      grid.innerHTML = chunks.join('');
    }
    // v3.3.0 Low-RAM Motion Hooks: stagger ONLY on deliberate nav/filter/page change (opts.animate === true)
    const motionMode = UI?.display?.get?.().motion || 'full';
    if (opts.animate === true && motionMode === 'full') {
      const renderedCards = grid.querySelectorAll('.kho-card');
      const staggerCap = Math.min(6, renderedCards.length);
      for (let si = 0; si < staggerCap; si++) {
        const cEl = renderedCards[si];
        cEl.style.setProperty('--stagger-idx', String(si));
        cEl.classList.add('qm-stagger-in');
        const clearStagger = () => cEl.classList.remove('qm-stagger-in');
        cEl.addEventListener('animationend', clearStagger, { once: true });
        setTimeout(clearStagger, 360 + si * 24);
      }
    }
    if (lastLockedKey) {
      const lockedCard = [...grid.querySelectorAll('.kho-card[data-key]')].find(el => el.dataset.key === lastLockedKey);
      lastLockedKey = null;
      if (lockedCard) {
        lockedCard.classList.add('is-just-locked');
        const clearSweep = () => lockedCard.classList.remove('is-just-locked');
        lockedCard.addEventListener('animationend', clearSweep, { once: true });
        setTimeout(clearSweep, 480);
      }
    }
    renderEmptyState(filtered.length, anomalyKeySet.size);
    paintBulk(filtered);
    updateAICostPreview();
  }
  function filterBankCards() { stickyKeys.clear(); bankPage = 1; renderBankExplorer({ animate: true }); }

  function exportBank(items) {
    const sortOrder = document.getElementById("bank-sort-order")?.value || "newest";
    sortBankQuestions(sortOrder);
    const blob = new Blob([JSON.stringify(Array.isArray(items) ? items : activeBank(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `quizmaster_${rawView() ? "raw_bank" : "bank"}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportBank(e) {
    const file = e.target.files[0];
    if (!file) return;
    const intoRaw = rawView();
    const reader = new FileReader();
    reader.onload = async evt => {
      try {
        const data = JSON.parse(evt.target.result);
        const rows = Array.isArray(data) ? data : data && typeof data === 'object' ? Object.values(data) : null;
        if (!rows || rows.some(q => !q || typeof q.question !== 'string' || (!intoRaw && typeof q.answer !== 'string'))) throw new Error('JSON cần là danh sách câu hỏi có question và answer dạng chữ.');
        if (intoRaw) {
          const bank = Q.rawBankFrom(rawBank, rows);
          if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
            const result = await chrome.runtime.sendMessage({ type: 'quizmaster_merge_raw', items: bank });
            if (!result?.ok) throw new Error(result?.error || 'Không lưu được kho gốc.');
            rawBank = Object.values(result.bank);
          } else rawBank = Object.values(bank);
          mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank));
          updateInventory();
          filterBankCards(); alert(`Đã nhập ${rows.length} câu vào kho gốc, không lưu đáp án đúng.`); return;
        }
        const before = questionBank.length;
        const bank = Q.bankFrom(questionBank, rows);
        questionBank = Object.values(bank);
        mirrorSet('quizmaster_bank_app', JSON.stringify(questionBank));
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const result = await chrome.runtime.sendMessage({ type: 'quizmaster_merge', items: bank });
          if (!result?.ok) throw new Error(result?.error || 'Không lưu được ngân hàng.');
          questionBank = Object.values(result.bank);
        }
        updateInventory();
        filterBankCards();
        alert(`Đã nhập ${rows.length} bản ghi, thêm ${questionBank.length - before} câu mới và cập nhật dữ liệu đã có.`);
      } catch (err) { alert('Lỗi nhập file: ' + err.message); }
      finally { e.target.value = ''; }
    };
    reader.readAsText(file);
  }



  // ---------- Giáo trình & Ngữ cảnh RAG cho AI ----------
  async function initSyllabus() {
    let storedDocs = [];
    if (extStore) {
      try { storedDocs = (await chrome.storage.local.get('quizmaster_docs')).quizmaster_docs || []; } catch {}
    } else {
      try { storedDocs = JSON.parse(localStorage.getItem('quizmaster_docs_app') || '[]'); } catch {}
    }
    const bundled = Array.isArray(window.DEFAULT_SYLLABUS_DOCS) ? window.DEFAULT_SYLLABUS_DOCS : [];
    const map = new Map();
    for (const d of [...bundled, ...storedDocs]) {
      if (!d?.id) continue;
      if (!map.has(d.id) || (d.rev || 0) >= (map.get(d.id)?.rev || 0)) map.set(d.id, d);
    }
    syllabusDocs = [...map.values()].filter(d => !d.deleted);
    updateDocsBadge();

    // Đăng ký công cụ tìm kiếm ngữ cảnh RAG cho QuizAI (#15 Hybrid BM25 + Bigram + Synonym)
    globalThis.QuizSyllabus = {
      getDocs: () => syllabusDocs,
      searchContext(q, maxChars = 1800) {
        if (!syllabusDocs.length || !q?.question) return '';
        if (AI && typeof AI.searchSyllabus === 'function') {
          const hit = AI.searchSyllabus(q, { docs: syllabusDocs, maxChars });
          if (hit?.text) return hit.text;
        }
        const queryRaw = [
          q.question,
          ...(q.options || []),
          ...(q.sequenceItems || q.steps || []),
          ...((q.matchData?.colA || []).map(x => x.text)),
          ...((q.matchData?.colB || []).map(x => x.text))
        ].join(' ');
        const terms = [...new Set(Q.fold(queryRaw).split(/[^a-z0-9]+/).filter(w => w.length >= 3))];
        if (!terms.length) return '';
        const scored = [];
        for (const doc of syllabusDocs) {
          const chunks = String(doc.content || '').split(/\n{2,}|(?=\[Trang \d+\]|\[Slide \d+\])/);
          for (const rawChunk of chunks) {
            const text = rawChunk.trim();
            if (text.length < 25) continue;
            const folded = Q.fold(text);
            let score = 0;
            for (const t of terms) if (folded.includes(t)) score += (t.length >= 5 ? 2 : 1);
            if (score >= 2) scored.push({ score, title: doc.title, text: text.slice(0, 650) });
          }
        }
        scored.sort((a, b) => b.score - a.score);
        let out = '', total = 0;
        for (const hit of scored.slice(0, 3)) {
          const line = `• [${hit.title}]: ${hit.text}\n`;
          if (total + line.length > maxChars) break;
          out += line; total += line.length;
        }
        return out.trim();
      }
    };

    document.getElementById('docs-search-box')?.addEventListener('input', () => renderSyllabusView());
    const uploadBtn = document.getElementById('docs-upload-btn'), fileInp = document.getElementById('docs-file-input');
    uploadBtn?.addEventListener('click', () => fileInp?.click());
    fileInp?.addEventListener('change', handleSyllabusUpload);
    initSignalLab();
  }

  function updateDocsBadge() {
    const n = syllabusDocs.filter(d => !d.deleted).length;
    const h = document.getElementById('header-docs-count'); if (h) h.textContent = n;
    const t = document.getElementById('docs-total-count'); if (t) t.textContent = n;
  }

  async function saveSyllabusDocs(nextDocs) {
    syllabusDocs = nextDocs.filter(d => !d.deleted);
    updateDocsBadge();
    if (extStore) {
      await chrome.storage.local.set({ quizmaster_docs: nextDocs });
      chrome.runtime.sendMessage({ type: 'quizmaster_sync_now' }).catch(() => {});
    } else {
      localStorage.setItem('quizmaster_docs_app', JSON.stringify(nextDocs));
      scheduleWebSync(1500);
    }
  }

  async function handleSyllabusUpload(e) {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    const map = new Map(syllabusDocs.map(d => [d.id, d]));
    for (const file of files) {
      const id = 'doc-' + Q.fold(file.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
      let content = '';
      if (/\.(txt|md|html)$/i.test(file.name)) {
        content = await file.text();
      } else if (/\.json$/i.test(file.name)) {
        try {
          const parsed = JSON.parse(await file.text());
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of arr) {
            if (item?.title && item?.content) {
              const cid = item.id || ('doc-' + Math.random().toString(36).slice(2, 10));
              map.set(cid, { ...item, id: cid, rev: (map.get(cid)?.rev || 0) + 1, updatedAt: new Date().toISOString() });
            }
          }
          continue;
        } catch {}
      } else {
        content = `[Tệp ${file.name} (${Math.round(file.size / 1024)} KB) - để trích xuất toàn văn PDF/PPTX tự động cho AI, chạy lệnh python tools/import_lms_syllabus.py]`;
      }
      const prev = map.get(id);
      map.set(id, {
        id,
        title: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        sizeKb: Math.max(1, Math.round(file.size / 1024)),
        content: content.slice(0, 120000),
        rev: (prev?.rev || 0) + 1,
        updatedAt: new Date().toISOString()
      });
      activeDocId = id;
    }
    e.target.value = '';
    await saveSyllabusDocs([...map.values()]);
    renderSyllabusView();
  }

  function initSignalLab() {
    if (!V) return;

    const exportSvgElement = (svgEl, fileName, asPng = false) => {
      if (!svgEl) return;
      const xml = new XMLSerializer().serializeToString(svgEl);
      if (!asPng) {
        downloadTextFile(xml, fileName.endsWith('.svg') ? fileName : `${fileName}.svg`, 'image/svg+xml;charset=utf-8');
        return;
      }
      const img = new Image();
      const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
      img.onload = () => {
        const w = Number(svgEl.getAttribute('width')) || 640;
        const h = Number(svgEl.getAttribute('height')) || 160;
        const canvas = document.createElement('canvas');
        canvas.width = w * 2; canvas.height = h * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        canvas.toBlob(blob => {
          if (!blob) return;
          const bUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = bUrl; a.download = fileName.endsWith('.png') ? fileName : `${fileName}.png`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(bUrl), 1000);
        }, 'image/png');
      };
      img.src = url;
    };

    const switchLabTab = tab => {
      activeLabTab = tab || 'waves';
      if (activeLabTab !== 'signals' && labPacketAnimating) labPausePacketAnimation();
      document.querySelectorAll('#lab-sub-tabs [data-lab-tab]').forEach(btn => {
        const on = btn.dataset.labTab === activeLabTab;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', String(on));
      });
      document.querySelectorAll('#signal-lab-view [data-lab-panel]').forEach(panel => {
        panel.hidden = panel.dataset.labPanel !== activeLabTab;
      });
      labPillHandle?.update?.();
    };
    document.getElementById('lab-sub-tabs')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-lab-tab]');
      if (btn) switchLabTab(btn.dataset.labTab);
    });

    const renderWaves = () => {
      const inp = document.getElementById('lab-bits');
      const grid = document.getElementById('lab-wave-grid');
      const polyEl = document.getElementById('lab-poly-out');
      if (!inp || !grid) return;
      const bits = V.cleanBits(inp.value);
      if (polyEl) polyEl.textContent = bits ? V.binaryToPolynomial(bits) : '-';
      if (!bits) { grid.innerHTML = '<p class="kho-hint">Nhập ít nhất 1 bit (0 hoặc 1) để vẽ dạng sóng.</p>'; return; }
      const manchesterMode = document.getElementById('lab-manchester-mode')?.value || 'thomas';
      const showExtra = !!document.getElementById('lab-show-extra')?.checked;
      const list = showExtra ? V.LINE_SCHEMES : V.LINE_SCHEMES.slice(0, 5);
      grid.innerHTML = list.map(s => {
        const rule = s.id === 'manchester' && manchesterMode === 'ieee'
          ? 'IEEE 802.3: 1 = -V -> +V, 0 = +V -> -V'
          : s.rule;
        const svgHtml = LAB?.renderInteractiveLineCodeSVG
          ? LAB.renderInteractiveLineCodeSVG(bits, s.id, { manchesterMode, cellW: 44, highlightCol: labHighlightCol })
          : V.renderLineCodeSVG(bits, s.id, { manchesterMode, cellW: 42 });
        return `<div class="kho-wave-item"><div class="kho-wave-item-head"><b>${escapeHtml(s.label)}</b><span>${escapeHtml(rule)}</span></div>${svgHtml}</div>`;
      }).join('');
    };

    const waveGridEl = document.getElementById('lab-wave-grid');
    if (waveGridEl) {
      // Clickable bit flip + synchronized vertical hover crosshair across all line code schemes
      waveGridEl.addEventListener('click', e => {
        const toggle = e.target.closest('[data-toggle-bit]');
        if (!toggle) return;
        const idx = Number(toggle.dataset.toggleBit);
        const inp = document.getElementById('lab-bits');
        const bits = V.cleanBits(inp?.value || '');
        if (!Number.isInteger(idx) || idx < 0 || idx >= bits.length) return;
        const flipped = bits.slice(0, idx) + (bits[idx] === '1' ? '0' : '1') + bits.slice(idx + 1);
        labHighlightCol = idx;
        inp.value = flipped;
        renderWaves();
      });
      waveGridEl.addEventListener('mouseover', e => {
        const col = e.target.closest('[data-bit-col]');
        if (!col) return;
        const idx = col.dataset.bitCol;
        waveGridEl.querySelectorAll('.qm-bit-col').forEach(r => {
          r.setAttribute('fill', r.dataset.bitCol === idx ? 'rgba(29, 78, 216, 0.14)' : 'transparent');
        });
      });
      waveGridEl.addEventListener('mouseleave', () => {
        waveGridEl.querySelectorAll('.qm-bit-col').forEach(r => r.setAttribute('fill', 'transparent'));
      });
    }
    document.getElementById('lab-export-wave-svg')?.addEventListener('click', () => {
      exportSvgElement(document.querySelector('#lab-wave-grid svg'), 'quizmaster_linecode.svg', false);
    });
    document.getElementById('lab-export-wave-png')?.addEventListener('click', () => {
      exportSvgElement(document.querySelector('#lab-wave-grid svg'), 'quizmaster_linecode.png', true);
    });
    document.getElementById('lab-export-huff-svg')?.addEventListener('click', () => {
      exportSvgElement(document.querySelector('#lab-huff-svg-out svg'), 'quizmaster_huffman_tree.svg', false);
    });

    const num = (id, fb = 0) => { const v = Number(document.getElementById(id)?.value); return Number.isFinite(v) ? v : fb; };
    const renderCalcs = () => {
      // 1. Trễ truyền gói tin + Space-Time SVG
      const pkgMode = document.getElementById('calc-pkg-mode')?.value || 'full_duplex';
      const pkgA = num('calc-pkg-a', 11), pkgB = num('calc-pkg-b', 8), pBytes = num('calc-pkg-bytes', 300);
      const rate = Math.max(1, num('calc-pkg-rate', 33600)), txl = num('calc-pkg-txl', 2), dist = num('calc-pkg-dist', 1000);
      const tProp = (dist / 2e8) * 1000;
      const tSyncA = ((pkgA * pBytes * 8) / rate) * 1000, tProcA = pkgA * txl, tA = tSyncA + tProp + tProcA;
      const tSyncB = ((pkgB * pBytes * 8) / rate) * 1000, tProcB = pkgB * txl, tB = tSyncB + tProp + tProcB;
      const pkgSvgEl = document.getElementById('calc-pkg-svg');
      if (pkgSvgEl && LAB?.renderPacketTimelineSVG) {
        const tl = LAB.renderPacketTimelineSVG({ mode: pkgMode, packetsA: pkgA, packetsB: pkgB, packetBytes: pBytes, bitrateBps: rate, processMs: txl, distanceM: dist, animate: labPacketAnimating });
        pkgSvgEl.innerHTML = tl.svg || '';
      }
      const pkgOut = document.getElementById('calc-pkg-out');
      if (pkgOut) {
        pkgOut.innerHTML = `T_truyền_dẫn = ${tProp.toFixed(4)} ms<br>` +
          `A -> B: ${tSyncA.toFixed(2)} + ${tProp.toFixed(3)} + ${tProcA.toFixed(1)} = <b>${tA.toFixed(3)} ms</b><br>` +
          `B -> A: ${tSyncB.toFixed(2)} + ${tProp.toFixed(3)} + ${tProcB.toFixed(1)} = <b>${tB.toFixed(3)} ms</b><br>` +
          `Song công toàn phần (max): <b>${Math.max(tA, tB).toFixed(3)} ms</b> | Bán song công (tổng): <b>${(tA + tB).toFixed(3)} ms</b>`;
      }

      // 2. PCM, Nyquist & SQNR + Interactive Sampling/Quantization SVG
      const fmax = num('calc-fmax', 20), nBits = Math.max(1, Math.round(num('calc-bits', 8)));
      const a = num('calc-pcm-a', 1), b = num('calc-pcm-b', 3), dt = Math.max(0.001, num('calc-pcm-dt', 0.5));
      const samples = b >= a ? Math.floor((b - a) / dt + 1e-9) + 1 : 0;
      const sampSvgEl = document.getElementById('lab-samp-svg');
      if (sampSvgEl && LAB?.renderSamplingQuantizationSVG) {
        sampSvgEl.innerHTML = LAB.renderSamplingQuantizationSVG({
          freqHz: num('lab-samp-f', 2),
          sampleRateHz: num('lab-samp-fs', 10),
          bits: num('lab-samp-bits', 3),
          durationSec: 1
        });
      }
      const pcmOut = document.getElementById('calc-pcm-out');
      if (pcmOut) {
        pcmOut.innerHTML = `Nyquist fs tối thiểu = <b>${(2 * fmax).toFixed(2)} kHz</b><br>` +
          `Số mức lượng tử L = 2^${nBits} = <b>${Math.pow(2, nBits).toLocaleString('en-US')} mức</b><br>` +
          `SQNR = 6.02*${nBits} + 1.76 = <b>${(6.02 * nBits + 1.76).toFixed(2)} dB</b><br>` +
          `Số mẫu trên [${a}, ${b}] bước ${dt}: <b>${samples} mẫu</b>`;
      }

      // 3. Dung lượng Âm thanh, Ảnh & Video
      const mediaKind = document.getElementById('calc-media-kind')?.value || 'audio';
      const fs = num('calc-aud-fs', 44.1) * 1000, ab = num('calc-aud-b', 16), ch = num('calc-aud-ch', 2), sec = num('calc-aud-sec', 10);
      const iw = num('calc-img-w', 1920), ih = num('calc-img-h', 1080), bpp = num('calc-img-bpp', 24), fps = num('calc-vid-fps', 30);
      const mediaOut = document.getElementById('calc-media-out');
      if (mediaOut) {
        if (typeof V.calcMediaSize === 'function') {
          const params = mediaKind === 'image'
            ? { kind: 'image', width: iw, height: ih, bpp }
            : mediaKind === 'video'
              ? { kind: 'video', width: iw, height: ih, bpp, fps, durationSec: sec }
              : { kind: 'audio', sampleRate: fs, bitDepth: ab, channels: ch, durationSec: sec };
          const r = V.calcMediaSize(params);
          if (r) {
            const bpsLine = r.bitrateBps ? `Bitrate: <b>${(r.bitrateBps / 1000).toFixed(2)} kbps</b> (${(r.bitrateBps / 1e6).toFixed(3)} Mbps)<br>` : '';
            mediaOut.innerHTML = `${bpsLine}Dung lượng: <b>${r.totalMB.toFixed(3)} MiB</b> (${(r.totalBytes / 1e6).toFixed(3)} MB thập phân | ${r.totalKB.toFixed(1)} KiB)<br>` +
              `<span style="color:var(--text-muted); font-size:11.5px;">${escapeHtml(r.formula || '')}</span>`;
          }
        }
      }

      // 4. Dung lượng kênh (Nyquist & Shannon)
      const bw = num('calc-ch-b', 4) * 1000, M = Math.max(2, num('calc-ch-m', 8)), snrDb = num('calc-ch-snr', 30);
      const chanOut = document.getElementById('calc-chan-out');
      if (chanOut && typeof V.calcChannelCapacity === 'function') {
        const chRes = V.calcChannelCapacity({ bandwidthHz: bw, levelsM: M, snrDb });
        if (chRes) {
          chanOut.innerHTML = `Nyquist (2B log2 M): <b>${(chRes.nyquistBps / 1000).toFixed(2)} kbps</b> (${(chRes.nyquistBps / 1e6).toFixed(3)} Mbps)<br>` +
            `SNR tuyến tính: <b>${chRes.snrLinear.toFixed(1)}</b> (${chRes.snrDb} dB)<br>` +
            `Shannon (B log2(1+SNR)): <b>${(chRes.shannonBps / 1000).toFixed(2)} kbps</b> (${(chRes.shannonBps / 1e6).toFixed(3)} Mbps)<br>` +
            `Tốc độ hiệu dụng min(Nyquist, Shannon): <b>${(chRes.effectiveBps / 1000).toFixed(2)} kbps</b>`;
        }
      }

      // 5. Chia đa thức CRC Mod-2 + Aligned Division HTML
      const crcOut = document.getElementById('calc-crc-out');
      const crcVis = document.getElementById('lab-crc-visual');
      if (crcOut && typeof V.computeCRC === 'function') {
        const dataRaw = document.getElementById('calc-crc-data')?.value || '';
        const genRaw = document.getElementById('calc-crc-gen')?.value || '';
        const crc = V.computeCRC(dataRaw, genRaw);
        if (crcVis && LAB?.renderCRCDivisionHTML) {
          crcVis.innerHTML = LAB.renderCRCDivisionHTML(crc);
        }
        if (!crc) {
          crcOut.textContent = 'Nhập chuỗi bit hoặc đa thức hợp lệ (vd: 1101011011 và 10011 hoặc x^4+x+1).';
        } else {
          crcOut.innerHTML = `Dữ liệu: <code>${escapeHtml(crc.dataBits)}</code> | Đa thức sinh G(x) bậc <b>${crc.degree}</b>: <code>${escapeHtml(crc.generatorBits)}</code><br>` +
            `Số dư CRC (FCS): <b><code>${escapeHtml(crc.remainder)}</code></b> | Khung truyền đi: <b><code>${escapeHtml(crc.transmitted)}</code></b><br>` +
            `Kiểm tra lỗi trực tiếp trên đầu vào (syndrome = 0): <b>${crc.valid ? 'Hợp lệ (không lỗi)' : 'Có số dư khác 0'}</b>`;
        }
      }

      // 6. Mã hóa Huffman + SVG Binary Tree
      const huffOut = document.getElementById('calc-huff-out');
      const huffSvg = document.getElementById('lab-huff-svg-out');
      if (huffOut && typeof V.buildHuffman === 'function') {
        const raw = document.getElementById('calc-huff-input')?.value || '';
        const entries = [];
        for (const tok of raw.split(/[,;\n]+/)) {
          const m = tok.trim().match(/^([^:=]+)\s*[:=]\s*(\d+(?:[.,]\d+)?)$/);
          if (m) entries.push({ symbol: m[1].trim(), freq: Number(m[2].replace(',', '.')) });
        }
        const huff = entries.length >= 2 ? V.buildHuffman(entries) : null;
        if (huffmanHighlightHandle) {
          try { huffmanHighlightHandle.destroy(); } catch {}
          huffmanHighlightHandle = null;
        }
        if (huffSvg && LAB?.renderHuffmanTreeSVG) {
          huffSvg.innerHTML = LAB.renderHuffmanTreeSVG(huff);
        }
        if (!huff) {
          huffOut.textContent = 'Nhập ít nhất 2 ký hiệu theo dạng "A:40, B:30, C:20, D:10".';
        } else {
          const codeList = Object.entries(huff.codes).map(([sym, code]) => `<button type="button" class="qm-huff-code-pill" data-huff-symbol="${escapeHtml(sym)}" title="Di chuột để tô sáng đường dẫn gốc đến lá ${escapeHtml(sym)}"><code>${escapeHtml(sym)}=${escapeHtml(code)}</code></button>`).join(' ');
          huffOut.innerHTML = `Bảng mã (di chuột vào ký hiệu để tô sáng nhánh cây): ${codeList}<br>` +
            `Chiều dài TB L_tb: <b>${huff.avgLength.toFixed(4)} bit/ký hiệu</b> | Entropy H: <b>${huff.entropy.toFixed(4)} bit</b><br>` +
            `Hiệu suất mã hóa (H/L_tb): <b>${(huff.efficiency * 100).toFixed(2)}%</b> | Mã cố định: <b>${huff.fixedBits} bit</b> | Tỷ lệ nén: <b>${huff.compressionRatio.toFixed(2)}x</b>`;
          const huffPanel = document.querySelector('#signal-lab-view [data-lab-panel="huffman"]');
          if (huffPanel && LAB?.bindHuffmanHighlight) {
            huffmanHighlightHandle = LAB.bindHuffmanHighlight(huffPanel);
          }
        }
      }

      // 7. Async Frame, Hamming, RLE/LZW, Chroma/DCT/Filter (QuizLab v3)
      if (LAB) {
        const asyncEl = document.getElementById('lab-async-svg');
        if (asyncEl && LAB.renderAsyncFrameSVG) {
          const res = LAB.renderAsyncFrameSVG({
            dataBits: num('lab-async-data', 8),
            parityBits: num('lab-async-parity', 1),
            stopBits: num('lab-async-stop', 1),
            startBits: 1,
            chars: num('lab-async-chars', 100),
            bitrateBps: num('lab-async-bps', 9600)
          });
          asyncEl.innerHTML = res.svg || '';
        }
        const hamEl = document.getElementById('lab-ham-out');
        if (hamEl && LAB.computeHammingCode) {
          const flip = num('lab-ham-flip', 0);
          const hRes = LAB.computeHammingCode(document.getElementById('lab-ham-bits')?.value || '1011001', flip > 0 ? flip : null);
          hamEl.innerHTML = hRes.html || '';
        }
        const compEl = document.getElementById('lab-comp-out');
        if (compEl && LAB.encodeRLE && LAB.encodeLZW) {
          const txt = document.getElementById('lab-comp-input')?.value || '';
          const rle = LAB.encodeRLE(txt);
          const lzw = LAB.encodeLZW(txt);
          const dictSample = (lzw.dictionary || []).filter(d => !d.isInitial).slice(0, 8).map(d => `${d.code}:${d.phrase}`).join(', ');
          compEl.innerHTML = `<b>RLE:</b> <code>${escapeHtml(rle.encoded || '-')}</code> (tỷ lệ nén ${rle.compressionRatio.toFixed(2)}x)<br>` +
            `<b>LZW:</b> mã <code>[${(lzw.codes || []).join(', ')}]</code> (${lzw.encodedBits}/${lzw.originalBits} bit, tỷ lệ ${lzw.compressionRatio.toFixed(2)}x)` +
            (dictSample ? `<br><span style="color:var(--text-muted); font-size:11.5px;">Từ điển thêm mới: ${escapeHtml(dictSample)}</span>` : '');
        }
        const visEl = document.getElementById('lab-media-vis-out');
        if (visEl && LAB.renderColorSubsamplingSVG && LAB.renderDCTZigZagSVG && LAB.renderFilterResponseSVG) {
          const chromaMode = document.getElementById('lab-chroma-mode')?.value || '4:2:0';
          const dctQ = num('lab-dct-q', 50);
          const fType = document.getElementById('lab-filter-type')?.value || 'lowpass';
          const fCut = num('lab-filter-fc', 3400);
          visEl.innerHTML = LAB.renderColorSubsamplingSVG(chromaMode) + LAB.renderDCTZigZagSVG(dctQ) + LAB.renderFilterResponseSVG(fType, fCut);
        }
      }
    };

    // 8. Bộ giải mã ngược dạng sóng Mã đường (Waveform Pad HTML)
    const decSchemeSel = document.getElementById('lab-decode-scheme');
    if (decSchemeSel && V.LINE_SCHEMES?.length) {
      decSchemeSel.innerHTML = V.LINE_SCHEMES.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`).join('');
      decSchemeSel.value = 'manchester';
    }
    const parseLevelTokens = str => String(str || '').split(/[\s,;]+/).filter(Boolean).map(t => {
      const s = t.trim().toUpperCase();
      if (s === '+1' || s === '1' || s === '+V' || s === 'H' || s === '+') return 1;
      if (s === '-1' || s === '-V' || s === 'L' || s === '-') return -1;
      return 0;
    });
    const formatLevelTokens = arr => arr.map(v => (v > 0 ? '+1' : v < 0 ? '-1' : '0')).join(', ');
    let decodeLevels = parseLevelTokens(document.getElementById('lab-decode-input')?.value || '+1,-1,-1,+1,+1,-1,+1,-1');

    const renderReverseDecoder = (syncInput = false) => {
      const slotsEl = document.getElementById('lab-decode-slots');
      const outEl = document.getElementById('lab-decode-out');
      const inpEl = document.getElementById('lab-decode-input');
      if (!slotsEl || !outEl || typeof V.decodeLineCode !== 'function') return;
      if (syncInput && inpEl) inpEl.value = formatLevelTokens(decodeLevels);
      const scheme = document.getElementById('lab-decode-scheme')?.value || 'manchester';
      const manchesterMode = document.getElementById('lab-decode-manchester')?.value || 'thomas';
      if (LAB?.renderWaveformPadHTML) {
        slotsEl.innerHTML = LAB.renderWaveformPadHTML(decodeLevels, scheme);
      } else {
        slotsEl.innerHTML = decodeLevels.map((lvl, idx) => {
          const lbl = lvl > 0 ? '+V' : lvl < 0 ? '-V' : '0';
          const cls = lvl > 0 ? 'btn-primary' : 'btn-outline';
          return `<button type="button" class="btn ${cls}" data-dec-slot="${idx}">${idx + 1}:${lbl}</button>`;
        }).join('');
      }
      const decoded = V.decodeLineCode(decodeLevels, scheme, { manchesterMode });
      const poly = decoded?.bits ? V.binaryToPolynomial(decoded.bits) : '-';
      const warnHtml = decoded?.warnings?.length
        ? `<div style="color:var(--warning); margin-top:4px;">Cảnh báo: ${escapeHtml(decoded.warnings.join('; '))}</div>`
        : '';
      const verifySvg = decoded?.bits && decoded.bits.length <= 24
        ? `<div style="margin-top:8px;">${V.renderLineCodeSVG(decoded.bits, scheme, { manchesterMode, cellW: 36 })}</div>`
        : '';
      outEl.innerHTML = `Chuỗi bit giải mã được (${escapeHtml(scheme)}): <b><code style="font-size:14px;">${escapeHtml(decoded?.bits || '(trống)')}</code></b> (${decoded?.bits?.length || 0} bit)<br>` +
        `Đa thức tương ứng: <code>${escapeHtml(poly)}</code>${warnHtml}${verifySvg}`;
    };

    document.getElementById('lab-decode-slots')?.addEventListener('click', e => {
      const padCell = e.target.closest('[data-pad-idx][data-pad-level]');
      if (padCell) {
        const bitIdx = Number(padCell.dataset.padIdx);
        const half = Number(padCell.dataset.padHalf) || 0;
        const level = Number(padCell.dataset.padLevel);
        const scheme = document.getElementById('lab-decode-scheme')?.value || 'manchester';
        const isHalf = ['manchester', 'diff_manchester', 'rz'].includes(scheme);
        const flatIdx = isHalf ? bitIdx * 2 + half : bitIdx;
        while (decodeLevels.length <= flatIdx) decodeLevels.push(0);
        decodeLevels[flatIdx] = level;
        renderReverseDecoder(true);
        return;
      }
      const btn = e.target.closest('[data-dec-slot]');
      if (!btn) return;
      const idx = Number(btn.dataset.decSlot);
      if (!Number.isInteger(idx) || idx < 0 || idx >= decodeLevels.length) return;
      decodeLevels[idx] = decodeLevels[idx] > 0 ? 0 : decodeLevels[idx] === 0 ? -1 : 1;
      renderReverseDecoder(true);
    });
    document.getElementById('lab-decode-input')?.addEventListener('input', e => {
      decodeLevels = parseLevelTokens(e.target.value);
      renderReverseDecoder(false);
    });
    document.getElementById('lab-decode-scheme')?.addEventListener('change', () => renderReverseDecoder(false));
    document.getElementById('lab-decode-manchester')?.addEventListener('change', () => renderReverseDecoder(false));
    document.getElementById('lab-dec-add-slot')?.addEventListener('click', () => {
      decodeLevels.push(1, -1);
      renderReverseDecoder(true);
    });
    document.getElementById('lab-dec-clear')?.addEventListener('click', () => {
      decodeLevels = [1, -1, -1, 1, 1, -1, 1, -1];
      renderReverseDecoder(true);
    });
    document.getElementById('lab-dec-from-top')?.addEventListener('click', () => {
      const bits = V.cleanBits(document.getElementById('lab-bits')?.value || '10110000101') || '1011';
      const scheme = document.getElementById('lab-decode-scheme')?.value || 'manchester';
      const manchesterMode = document.getElementById('lab-decode-manchester')?.value || 'thomas';
      const encoded = V.encodeLineCode(bits, scheme, { manchesterMode });
      const usesHalf = ['manchester', 'diff_manchester', 'rz'].includes(scheme);
      decodeLevels = usesHalf ? encoded.flatMap(c => [c.first, c.second]) : encoded.map(c => c.first);
      renderReverseDecoder(true);
    });

    // 9. 20 Formula Cheat Cards & Procedural Practice Problem Generator
    const renderFormulaCards = () => {
      const gridEl = document.getElementById('lab-formula-grid');
      if (!gridEl || !Array.isArray(LAB?.FORMULA_CHEAT_CARDS)) return;
      const q = Q.fold(document.getElementById('lab-formula-search')?.value || '');
      const cards = LAB.FORMULA_CHEAT_CARDS.filter(c => !q || Q.fold(`${c.title} ${c.topic} ${c.formula} ${c.note}`).includes(q));
      gridEl.innerHTML = cards.map(c => `
        <div class="lab-calc-box">
          <h4>${escapeHtml(c.title)} <span class="qm-mini-tag">${escapeHtml(c.topic)}</span></h4>
          <p class="lab-poly-bar"><code>${escapeHtml(c.formula)}</code></p>
          <p style="font-size:12px; color:var(--text-muted); margin:4px 0;"><b>Đơn vị:</b> ${escapeHtml(c.units)}</p>
          <p style="font-size:12px; color:var(--text-muted); margin:4px 0;">${escapeHtml(c.note)}</p>
          <p style="font-size:12px; color:var(--primary); margin:4px 0;"><b>VD:</b> ${escapeHtml(c.example)}</p>
        </div>
      `).join('') || '<p class="kho-hint">Không tìm thấy công thức khớp từ khóa.</p>';
    };
    let currentGenProblem = null;
    const renderGeneratedProblem = (seed = Date.now()) => {
      const box = document.getElementById('lab-gen-box');
      if (!box || !LAB?.generatePracticeProblem) return;
      const kind = document.getElementById('lab-gen-kind')?.value || 'pcm';
      currentGenProblem = LAB.generatePracticeProblem(kind, seed);
      box.innerHTML = `
        <div><strong>Bài tập tự sinh (${escapeHtml(kind.toUpperCase())}):</strong> ${formatAcademic(currentGenProblem.prompt)}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <input type="text" class="search-input" id="lab-gen-ans-input" placeholder="Nhập đáp án (${escapeHtml(currentGenProblem.unit || 'kết quả')})..." style="flex:1; min-width:180px;">
          <button type="button" class="btn btn-primary" data-gen-check>Kiểm tra</button>
          <button type="button" class="btn btn-outline" data-gen-reveal>Xem lời giải từng bước</button>
        </div>
        <div id="lab-gen-feedback" class="ai-note" style="margin:0;"></div>
      `;
    };
    document.getElementById('lab-gen-btn')?.addEventListener('click', () => renderGeneratedProblem(Date.now()));
    document.getElementById('lab-gen-kind')?.addEventListener('change', () => renderGeneratedProblem(Date.now()));
    document.getElementById('lab-gen-box')?.addEventListener('click', e => {
      if (!currentGenProblem) return;
      const fb = document.getElementById('lab-gen-feedback');
      if (e.target.closest('[data-gen-check]') && fb) {
        const val = String(document.getElementById('lab-gen-ans-input')?.value || '').trim().replace(',', '.');
        const exp = String(currentGenProblem.answer ?? '').trim().replace(',', '.');
        const numMatch = Number.isFinite(Number(val)) && Number.isFinite(Number(exp)) && Math.abs(Number(val) - Number(exp)) <= Math.max(0.02, Math.abs(Number(exp)) * 0.01);
        const ok = val.toLowerCase() === exp.toLowerCase() || numMatch;
        fb.innerHTML = ok
          ? `<b style="color:var(--success);">Chính xác!</b> Đáp án: <code>${escapeHtml(exp)} ${escapeHtml(currentGenProblem.unit || '')}</code>`
          : `<b style="color:var(--danger);">Chưa khớp.</b> Đáp án đúng: <code>${escapeHtml(exp)} ${escapeHtml(currentGenProblem.unit || '')}</code>`;
      } else if (e.target.closest('[data-gen-reveal]') && fb) {
        const steps = (currentGenProblem.steps || []).map((s, i) => `<div>${i + 1}. ${escapeHtml(s)}</div>`).join('');
        fb.innerHTML = `<b>Đáp án:</b> <code>${escapeHtml(String(currentGenProblem.answer))} ${escapeHtml(currentGenProblem.unit || '')}</code>${steps}`;
      }
    });
    document.getElementById('lab-formula-search')?.addEventListener('input', renderFormulaCards);

    document.getElementById('lab-bits')?.addEventListener('input', renderWaves);
    document.getElementById('lab-manchester-mode')?.addEventListener('change', renderWaves);
    document.getElementById('lab-show-extra')?.addEventListener('change', renderWaves);
    document.querySelectorAll('.lab-preset-btn').forEach(btn => btn.addEventListener('click', () => {
      const inp = document.getElementById('lab-bits');
      if (inp) { inp.value = btn.dataset.bits || ''; renderWaves(); }
    }));
    ['calc-pkg-mode', 'calc-pkg-a', 'calc-pkg-b', 'calc-pkg-bytes', 'calc-pkg-rate', 'calc-pkg-txl', 'calc-pkg-dist',
      'calc-fmax', 'calc-bits', 'calc-pcm-a', 'calc-pcm-b', 'calc-pcm-dt', 'lab-samp-f', 'lab-samp-fs', 'lab-samp-bits',
      'calc-media-kind', 'calc-aud-fs', 'calc-aud-b', 'calc-aud-ch', 'calc-aud-sec', 'calc-img-w', 'calc-img-h', 'calc-img-bpp', 'calc-vid-fps',
      'calc-ch-b', 'calc-ch-m', 'calc-ch-snr',
      'calc-crc-data', 'calc-crc-gen', 'calc-huff-input',
      'lab-async-data', 'lab-async-parity', 'lab-async-stop', 'lab-async-chars', 'lab-async-bps',
      'lab-ham-bits', 'lab-ham-flip', 'lab-comp-input', 'lab-chroma-mode', 'lab-dct-q', 'lab-filter-type', 'lab-filter-fc'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', renderCalcs);
        if (el.tagName === 'SELECT') el.addEventListener('change', renderCalcs);
      }
    });
    const pkgAnimBtn = document.getElementById('lab-pkg-anim-toggle');
    labPausePacketAnimation = () => {
      if (!labPacketAnimating) return;
      labPacketAnimating = false;
      if (pkgAnimBtn) {
        pkgAnimBtn.setAttribute('aria-pressed', 'false');
        pkgAnimBtn.textContent = 'Chạy mô phỏng';
        pkgAnimBtn.classList.remove('active');
      }
      renderCalcs();
    };
    pkgAnimBtn?.addEventListener('click', () => {
      labPacketAnimating = !labPacketAnimating;
      pkgAnimBtn.setAttribute('aria-pressed', String(labPacketAnimating));
      pkgAnimBtn.textContent = labPacketAnimating ? 'Dừng mô phỏng' : 'Chạy mô phỏng';
      pkgAnimBtn.classList.toggle('active', labPacketAnimating);
      renderCalcs();
    });
    document.getElementById('docs-open-handbook')?.addEventListener('click', () => {
      showHandbook = true;
      showSignalLab = false;
      renderSyllabusView();
    });
    document.getElementById('docs-open-lab')?.addEventListener('click', () => {
      showHandbook = false;
      showSignalLab = true;
      renderSyllabusView();
      labPillHandle?.update?.();
    });
    switchLabTab(activeLabTab);
    renderWaves();
    renderCalcs();
    renderReverseDecoder(false);
    renderFormulaCards();
    renderGeneratedProblem(42);
  }

  function renderSyllabusView() {
    if (!docsSection) return;
    updateDocsBadge();
    const listEl = document.getElementById('docs-file-list');
    const titleEl = document.getElementById('docs-viewer-title');
    const metaEl = document.getElementById('docs-viewer-meta');
    const actionsEl = document.getElementById('docs-head-actions');
    const hitsEl = document.getElementById('docs-search-hits');
    const tocEl = document.getElementById('docs-toc-bar');
    const relEl = document.getElementById('docs-related-qs');
    const bodyEl = document.getElementById('docs-viewer-body');
    const labEl = document.getElementById('signal-lab-view');
    const labBtn = document.getElementById('docs-open-lab');
    const query = (document.getElementById('docs-search-box')?.value || '').trim();
    const qFold = Q.fold(query);

    if (!activeDocId && syllabusDocs.length) activeDocId = syllabusDocs[0].id;
    const current = syllabusDocs.find(d => d.id === activeDocId) || syllabusDocs[0] || null;
    if (current) activeDocId = current.id;
    if (labBtn) labBtn.classList.toggle('active', showSignalLab);

    const currentIdx = current ? syllabusDocs.findIndex(d => d.id === current.id) : 0;
    const chapterStripe = document.getElementById('docs-chapter-stripe');
    if (chapterStripe) {
      chapterStripe.className = `docs-chapter-stripe is-ch-${showSignalLab ? 0 : (Math.max(0, currentIdx) % 5)}`;
    }

    listEl.innerHTML = syllabusDocs.length
      ? syllabusDocs.map((d, dIdx) => {
          const hitCount = qFold ? (Q.fold(d.title + ' ' + (d.content || '')).split(qFold).length - 1) : null;
          return `<button type="button" class="kho-item${!showSignalLab && d.id === activeDocId ? ' active' : ''}" data-doc="${escapeHtml(d.id)}">
            <span><span class="qm-chapter-dot is-ch-${dIdx % 5}" aria-hidden="true"></span>${escapeHtml(d.title)}</span>
            <span class="kho-count">${qFold ? hitCount : (d.pages ? d.pages + ' tr' : (d.sizeKb ? d.sizeKb + ' KB' : 'Tệp'))}</span>
          </button>`;
        }).join('')
      : `<p class="kho-hint" style="padding:8px 4px;">Chưa có tài liệu nào.</p>`;

    listEl.querySelectorAll('button[data-doc]').forEach(btn => btn.addEventListener('click', () => {
      showSignalLab = false;
      showHandbook = false;
      activeDocId = btn.dataset.doc;
      renderSyllabusView();
    }));

    if (qFold && syllabusDocs.length) {
      const matches = [];
      for (const d of syllabusDocs) {
        for (const para of String(d.content || '').split(/\n{2,}/)) {
          if (Q.fold(para).includes(qFold)) {
            matches.push({ docId: d.id, title: d.title, snippet: para.trim().slice(0, 320) });
            if (matches.length >= 12) break;
          }
        }
        if (matches.length >= 12) break;
      }
      hitsEl.hidden = false;
      hitsEl.innerHTML = matches.length
        ? `<p class="docs-hits-title">Tìm thấy trong giáo trình (${matches.length} đoạn khớp từ khóa "${escapeHtml(query)}"):</p>` +
          matches.map(m => `<div class="docs-hit-card" data-doc="${escapeHtml(m.docId)}"><b>${escapeHtml(m.title)}</b><p>${escapeHtml(m.snippet)}</p></div>`).join('')
        : `<p class="docs-hits-title">Không tìm thấy đoạn văn bản nào khớp "${escapeHtml(query)}".</p>`;
      hitsEl.querySelectorAll('.docs-hit-card').forEach(card => card.addEventListener('click', () => {
        showSignalLab = false;
        showHandbook = false;
        activeDocId = card.dataset.doc;
        renderSyllabusView();
      }));
    } else {
      hitsEl.hidden = true;
      hitsEl.innerHTML = '';
    }

    if (showSignalLab && labEl) {
      titleEl.textContent = 'Phòng Lab Đa phương tiện v3 (Mã đường, CRC, Huffman, PCM, Hamming)';
      metaEl.textContent = 'Tương tác trực tiếp trên dạng sóng SVG, mô phỏng lấy mẫu/gói tin/nén dữ liệu và luyện tập 20 công thức cốt lõi.';
      actionsEl.innerHTML = '';
      if (tocEl) tocEl.hidden = true;
      if (relEl) relEl.hidden = true;
      labEl.hidden = false;
      bodyEl.hidden = true;
      return;
    }
    if (labEl) labEl.hidden = true;
    bodyEl.hidden = false;

    document.getElementById('docs-open-handbook')?.classList.toggle('active', showHandbook);
    if (showHandbook) {
      // Sổ tay cách giải: mỗi dạng bài có cách nhận diện, công thức và danh sách câu trong Kho thuộc dạng đó.
      titleEl.textContent = 'Sổ tay cách giải: Xử lý dữ liệu';
      metaEl.textContent = 'Nhận diện dạng bài, công thức và cách tính cho chủ đề Xử lý dữ liệu và Xử lý dữ liệu (BT). Mỗi thẻ câu hỏi trong Kho cũng có mục "Giải thích" riêng, bạn tự viết thêm được cho cả 3 chủ đề.';
      actionsEl.innerHTML = '';
      if (tocEl) tocEl.hidden = true;
      if (relEl) relEl.hidden = true;
      const byFam = new Map();
      for (const q of inventory.all || []) {
        const e = V?.explainQuestion?.(q);
        if (!e) continue;
        (byFam.get(e.id) || byFam.set(e.id, []).get(e.id)).push(q);
      }
      bodyEl.innerHTML = `<div class="qm-handbook">${(V?.EXPLAIN_HANDBOOK || []).map(f => {
        const qs = byFam.get(f.id) || [];
        return `<section class="qm-handbook-card"><h3>${escapeHtml(f.title)}</h3>
          <p class="qm-explain-row"><b>Nhận diện:</b> ${escapeHtml(f.cue)}</p>
          <p class="qm-explain-row"><b>Công thức:</b> ${escapeHtml(f.formula)}</p>
          ${explainExtrasHtml(f)}
          ${qs.length ? `<p class="qm-handbook-qs"><span>${qs.length} câu trong Kho:</span> ${qs.slice(0, 12).map(q => `<button type="button" class="qm-handbook-q" data-jump-q="${escapeHtml(Q.keyOf(q))}" title="${escapeHtml(q.question.slice(0, 140))}">#${escapeHtml(String(q.questionId || '?'))}</button>`).join('')}${qs.length > 12 ? ` <span>và ${qs.length - 12} câu khác</span>` : ''}</p>` : ''}
        </section>`;
      }).join('')}</div>`;
      bodyEl.querySelectorAll('[data-jump-q]').forEach(b => b.addEventListener('click', () => jumpToQuestionKey(b.dataset.jumpQ)));
      return;
    }

    if (!current) {
      titleEl.textContent = 'Giáo trình & Tài liệu học phần';
      metaEl.textContent = 'Chưa có tệp giáo trình. Tải từ LMS hoặc bấm "Tải tệp giáo trình lên".';
      actionsEl.innerHTML = '';
      if (tocEl) tocEl.hidden = true;
      if (relEl) relEl.hidden = true;
      bodyEl.innerHTML = `<div class="bank-empty"><h3>Chưa có tệp giáo trình</h3><p>Sau khi đăng nhập LMS hoặc chọn tệp PDF/TXT ở thanh bên trái, toàn bộ bài giảng sẽ hiển thị tại đây và tự động hỗ trợ AI giải câu hỏi.</p></div>`;
      return;
    }

    titleEl.textContent = current.title;
    metaEl.textContent = [current.fileName, current.pages ? `${current.pages} trang` : '', current.sizeKb ? `${current.sizeKb} KB` : '', current.content ? `${current.content.length.toLocaleString('vi-VN')} ký tự chỉ mục AI` : ''].filter(Boolean).join(', ');
    actionsEl.innerHTML = current.fileUrl
      ? `<a class="btn btn-primary" href="${escapeHtml(current.fileUrl)}" target="_blank" rel="noopener noreferrer">Mở file gốc ↗</a>`
      : '';

    // Slide TOC Navigator ([Trang N] / [Slide N]) & Slide-to-Questions Reverse Linker
    const rawContent = String(current.content || '');
    const pageChunks = rawContent.split(/(?=\[(?:Trang|Slide)\s+\d+\])/i).filter(Boolean);
    const tocItems = [];
    const sectionsHtml = pageChunks.map((chunk, idx) => {
      const m = chunk.match(/^\[(Trang|Slide)\s+(\d+)\]/i);
      const pNum = m ? m[2] : null;
      if (pNum) tocItems.push(pNum);
      return `<section class="qm-drawer-slide" id="doc-slide-p-${pNum || idx}">${escapeHtml(chunk.trim())}</section>`;
    }).join('');

    if (tocEl) {
      if (tocItems.length > 1) {
        tocEl.hidden = false;
        tocEl.innerHTML = '<span style="font-size:12px; color:var(--text-muted); align-self:center;">Mục lục nhanh:</span>' +
          tocItems.slice(0, 36).map(p => `<button type="button" class="qm-smart-pill" data-toc-page="${escapeHtml(p)}">Trang ${escapeHtml(p)}</button>`).join('');
      } else {
        tocEl.hidden = true;
        tocEl.innerHTML = '';
      }
    }

    if (relEl) {
      const docTitleFold = Q.fold(current.title || '');
      const related = activeBank().filter(q => {
        const c = khoAnswer(q)?.verify?.citation || '';
        return c && docTitleFold && Q.fold(c).includes(docTitleFold.slice(0, 12));
      }).slice(0, 6);
      if (related.length) {
        relEl.hidden = false;
        relEl.innerHTML = `<strong>Câu hỏi trong Kho trích dẫn tài liệu này (${related.length}):</strong>` +
          related.map(q => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;"><span>${escapeHtml(q.question.slice(0, 96))}</span><button type="button" class="btn btn-outline" data-doc-jump-q="${escapeHtml(Q.keyOf(q))}">Mở câu</button></div>`).join('');
      } else {
        relEl.hidden = true;
        relEl.innerHTML = '';
      }
    }

    bodyEl.innerHTML = `
      ${current.fileUrl && /\.pdf($|\?)/i.test(current.fileUrl) ? `<iframe class="docs-pdf-frame" src="${escapeHtml(current.fileUrl)}" title="${escapeHtml(current.title)}"></iframe>` : ''}
      ${current.content ? `<article class="docs-text-reader"><h3>Nội dung trích xuất phục vụ tra cứu & đối chiếu AI</h3><div class="docs-text-content">${sectionsHtml || escapeHtml(current.content)}</div></article>` : ''}
    `;
  }

  // ---------- Đồng bộ nhóm + Mã mời động TOTP 30s (kiểu Google Authenticator) ----------
  async function initSync() {
    const panel = document.getElementById('sync-panel');
    if (!window.QuizSync) { panel.remove(); return; }
    // Extension chưa có config.js (bản clone): nền extension tự lấy cấu hình Kho mặc định từ trang deploy.
    if (extStore && !window.QM_WEB_CONFIG?.url) {
      try { const r = await chrome.runtime.sendMessage({ type: 'quizmaster_ensure_preset' }); if (r?.preset?.url) window.QM_WEB_CONFIG = r.preset; } catch {}
    }
    const $ = id => document.getElementById(id), S = QuizSync, preset = window.QM_WEB_CONFIG || {};
    const KEY = S.SETTINGS_KEY, STATE = S.STATE_KEY;
    const loadCfg = async () => extStore ? (await chrome.storage.local.get(KEY))[KEY] : JSON.parse(localStorage.getItem(KEY) || 'null');
    const saveCfg = async v => {
      try {
        if (extStore) await chrome.storage.local.set({ [KEY]: v });
        else localStorage.setItem(KEY, JSON.stringify(v));
      } catch {}
    };
    const loadState = async () => extStore ? (await chrome.storage.local.get(STATE))[STATE] : JSON.parse(localStorage.getItem(STATE) || 'null');
    const savedCfg = (await loadCfg()) || {};
    const hasJoinHash = /(?:^|[#&])join=/i.test(String(location.hash || ''));
    const useDefaultPublic = !hasJoinHash && !savedCfg.customServer && !savedCfg.group && !savedCfg.leftDefault && S.GROUP_RE.test(preset.defaultGroup || '');
    const upgradeDefaultEditor = !hasJoinHash
      && savedCfg.group === preset.defaultGroup
      && savedCfg.role === 'viewer'
      && !savedCfg.explicitViewer
      && preset.defaultRole === 'editor';
    const cfg = {
      url: preset.url || '',
      anonKey: preset.anonKey || '',
      group: useDefaultPublic ? preset.defaultGroup : '',
      enabled: useDefaultPublic,
      joinedViaInvite: useDefaultPublic,
      role: useDefaultPublic ? (preset.defaultRole || 'editor') : 'owner',
      handle: '',
      ...savedCfg
    };
    if (useDefaultPublic) {
      cfg.group = preset.defaultGroup;
      cfg.enabled = true;
      cfg.joinedViaInvite = true;
      cfg.role = preset.defaultRole || 'editor';
      saveCfg(cfg).catch(() => {});
    } else if (upgradeDefaultEditor) {
      cfg.role = 'editor';
      saveCfg({ ...cfg, role: 'editor' }).catch(() => {});
    }
    if (preset.url && !cfg.customServer) { cfg.url = preset.url; cfg.anonKey = preset.anonKey; }
    try { khoMeta = extStore ? ((await chrome.storage.local.get('quizmaster_meta')).quizmaster_meta || {}) : JSON.parse(localStorage.getItem('quizmaster_meta_app') || '{}'); } catch {}
    let joinedViaInvite = !!cfg.joinedViaInvite;
    let memberRole = cfg.role || (joinedViaInvite ? 'editor' : 'owner');
    let explicitViewer = !!cfg.explicitViewer;
    let leftDefault = !!cfg.leftDefault;
    let customServer = !!cfg.customServer;   // máy chủ lấy từ liên kết mời: thắng cấu hình dựng sẵn
    $('sync-url').value = cfg.url; $('sync-key').value = cfg.anonKey; $('sync-group').value = cfg.group; $('sync-on').checked = cfg.enabled;
    if ($('sync-handle')) $('sync-handle').value = cfg.handle || '';
    if ($('sync-freeze')) $('sync-freeze').checked = !!khoMeta?.frozen;
    if (preset.url && !customServer) { $('sync-url').closest('label').hidden = true; $('sync-key').closest('label').hidden = true; $('sync-panel').querySelector('.sync-help').hidden = true; }
    const read = () => ({
      url: $('sync-url').value.trim(),
      anonKey: $('sync-key').value.trim(),
      group: $('sync-group').value.trim().replace(/\s+/g, ''),
      enabled: $('sync-on').checked,
      joinedViaInvite,
      role: memberRole,
      explicitViewer,
      leftDefault,
      customServer,
      handle: $('sync-handle')?.value.trim() || ''
    });
    // Liên kết mời có dạng ...#join=CODE&u=<url supabase>&k=<khóa publishable>; mã 6 số trần thì chỉ có code.
    const SERVER_RE = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i;
    const parseInvite = raw => {
      const s = String(raw || '').trim();
      const p = new URLSearchParams(s.includes('#') ? s.slice(s.indexOf('#') + 1) : s.replace(/^\?/, ''));
      return p.get('join') ? { code: p.get('join'), url: p.get('u') || '', key: p.get('k') || '' } : { code: s, url: '', key: '' };
    };
    async function applyInviteServer(url, key) {
      if (!url && !key) return;
      url = String(url || '').replace(/\/+$/, '');
      if (!SERVER_RE.test(url) || !/^(sb_publishable_|eyJ)[\w.-]+$/.test(key || '')) throw new Error('Liên kết mời có thông tin máy chủ không hợp lệ.');
      const cur = $('sync-url').value.trim().replace(/\/+$/, '');
      if (cur === url && $('sync-key').value.trim() === key) return;
      if (cur && !confirm(`Liên kết mời muốn nối Kho tới máy chủ khác:\n${url}\n\nMáy chủ hiện tại: ${cur}\nChỉ đồng ý nếu bạn tin người gửi. Tiếp tục?`)) throw new Error('Đã hủy: không đổi máy chủ.');
      $('sync-url').value = url; $('sync-key').value = key; customServer = true;
      await save();
    }
    const detail = t => { $('sync-detail').textContent = t; };
    const when = iso => iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '';

    // Kèm địa chỉ máy chủ + khóa publishable (công khai theo thiết kế Supabase) để máy chưa cấu hình vẫn vào được; mã nhóm thì không bao giờ nằm trong liên kết.
    const inviteLinkFor = (code, base) => {
      const c = read();
      return `${base}#join=${code}` + (SERVER_RE.test(c.url) && c.anonKey ? `&u=${encodeURIComponent(c.url)}&k=${encodeURIComponent(c.anonKey)}` : '');
    };
    let lastPublishedCode = '', lastPublishedStep = -1, lastQrCode = '';
    async function refreshTotpWidget() {
      const c = read();
      // Chủ Kho và thành viên Editor của Kho mặc định (bản deploy tự vào nhóm mặc định) đều được tạo mã 6 số/QR 40s để mời máy khác.
      const ownerActive = (!joinedViaInvite || memberRole === 'editor') && S.GROUP_RE.test(c.group || '');
      const memberInviteActive = !!(joinedViaInvite && S.GROUP_RE.test(c.group || ''));
      const totpBox = $('totp-box'), memberBox = $('member-connected-box'), groupRow = $('sync-group-row');
      const genBtn = $('sync-gen'), primaryActions = $('sync-primary-actions'), freezeRow = $('sync-freeze-row');
      if (totpBox) totpBox.hidden = !ownerActive;
      if (memberBox) {
        memberBox.hidden = !memberInviteActive;
        const badgeEl = memberBox.querySelector('.member-connected-badge');
        const leaveBtn = $('member-leave-btn');
        if (badgeEl) {
          badgeEl.textContent = memberRole === 'viewer'
            ? 'Đang xem Kho mặc định (chỉ đọc)'
            : memberRole === 'editor'
              ? 'Kho nhóm mặc định (cùng sửa & chốt)'
              : 'Đã kết nối qua mã mời 40s';
        }
        if (leaveBtn) leaveBtn.textContent = (memberRole === 'viewer' || memberRole === 'editor') ? 'Đổi nhóm' : 'Rời nhóm';
      }
      if (groupRow) groupRow.hidden = memberInviteActive;
      if (genBtn) genBtn.hidden = memberInviteActive;
      if (primaryActions) primaryActions.classList.toggle('is-member-mode', memberInviteActive);
      if (freezeRow) freezeRow.hidden = memberInviteActive;
      if (!ownerActive || typeof S.generateTotp !== 'function') return;

      const info = await S.generateTotp(c.group, Date.now());
      if (!info) return;
      const stepSec = info.stepSec || S.TOTP_STEP_SEC || 40;
      const panelVisible = !panel || panel.open;
      if (panelVisible || !lastQrCode) {
        if ($('totp-code')) $('totp-code').textContent = info.formatted;
        if ($('totp-remaining')) $('totp-remaining').textContent = String(info.remainingSec);
        const ringSlot = $('totp-ring-slot');
        if (ringSlot && UI?.renderTotpRingSVG) {
          ringSlot.innerHTML = UI.renderTotpRingSVG(info.remainingSec, stepSec, { size: 34 });
        }
        const pct = Math.max(3, (info.remainingSec / stepSec) * 100);
        const bar = $('totp-bar');
        if (bar) {
          bar.style.width = pct + '%';
          bar.classList.toggle('expiring', info.remainingSec <= 6);
        }
        // Dynamic 40s 6-digit QR Code SVG
        const qrBox = $('totp-qr-box');
        if (qrBox && QR?.renderSvg && info.code !== lastQrCode) {
          lastQrCode = info.code;
          const base = location.protocol.startsWith('http') ? `${location.origin}${location.pathname}` : 'https://quizmaster-ttdpt.vercel.app/';
          const joinUrl = inviteLinkFor(info.code, base);
          qrBox.innerHTML = QR.renderSvg(joinUrl, { size: 132, quietZone: 3, label: `QR mã mời ${info.formatted} (${stepSec}s)` }) +
            `<span class="qm-mono" style="font-size:11px; color:var(--text-muted);">Quét QR hoặc nhập 6 số (${stepSec}s)</span>`;
        }
      }
      // Khi bước sang chu kỳ 40s mới và đồng bộ đang bật: phát khe mời 40s lên Supabase & thu hồi mã cũ
      if (c.enabled && !S.validate(c) && info.step !== lastPublishedStep) {
        const prev = lastPublishedCode;
        lastPublishedStep = info.step;
        lastPublishedCode = info.code;
        if (extStore) {
          chrome.runtime.sendMessage({ type: 'quizmaster_totp_publish', prevCode: prev }).catch(() => {});
        } else {
          S.publishInvite(c, Date.now(), prev, (u, o) => fetch(u, o)).catch(() => {});
        }
      }
    }
    panel?.addEventListener('toggle', () => {
      if (panel.open) refreshTotpWidget().catch(() => {});
    });

    async function paint() {
      const st = (await loadState()) || {}, c = read();
      const problem = c.enabled ? S.validate(c) : '';
      $('sync-status').textContent = !c.enabled ? 'chưa bật' : problem ? 'cần kiểm tra' : st.error ? 'lỗi' : st.last ? `${st.last.total ?? '?'} câu (${when(st.last.at)})` : 'chờ đồng bộ...';
      if (problem) detail(problem);
      else if (st.error) detail(st.error);
      else if (st.last) {
        const l = st.last, t = l.total;
        detail(`Máy này: ${l.local ?? '?'} câu | Kho nhóm: ${t ?? '?'} câu. Gần nhất: +${l.newQuestions} câu, +${l.newAnswers} đáp án, đẩy ${l.pushed} mục.` + (t === 0 ? ' Nhóm chưa có câu nào.' : '') + (c.url ? ` Máy chủ: ${String(c.url).replace(/^https?:\/\//, '')}.` : ''));
      }
      else detail('');
      const welcome = $('kho-welcome'); if (welcome) welcome.hidden = c.enabled && !problem;
      if (!c.enabled) {
        updateLiveStatusPill({ dot: '', text: 'Cục bộ', sub: 'Đồng bộ' });
      } else if (problem || st.error) {
        updateLiveStatusPill({ dot: 'is-error', text: 'Lỗi đồng bộ', sub: 'Kiểm tra' });
      } else if (realtimeHandle?.connected) {
        updateLiveStatusPill({ dot: 'is-live', text: 'Trực tiếp', sub: st.last?.at ? when(st.last.at) : 'WS' });
      } else {
        updateLiveStatusPill({ dot: 'is-live', text: 'Đã đồng bộ', sub: st.last?.at ? when(st.last.at) : 'Nhóm' });
      }
      await refreshTotpWidget();
    }
    const save = async () => { await saveCfg(read()); paint(); };
    ['sync-url', 'sync-key', 'sync-on', 'sync-handle'].forEach(id => $(id)?.addEventListener('change', save));
    $('sync-group').addEventListener('change', () => { joinedViaInvite = false; memberRole = 'owner'; lastPublishedStep = -1; save(); });
    $('sync-freeze')?.addEventListener('change', async () => {
      const frozen = !!$('sync-freeze').checked;
      const c = read();
      khoMeta = {
        ...(khoMeta || {}),
        frozen,
        frozenBy: c.handle || 'Chủ Kho',
        frozenAt: new Date().toISOString(),
        frozenRev: (Number(khoMeta?.frozenRev) || 0) + 1
      };
      if (extStore) await chrome.storage.local.set({ quizmaster_meta: khoMeta });
      else localStorage.setItem('quizmaster_meta_app', JSON.stringify(khoMeta));
      detail(frozen ? 'Đã đóng băng Kho chuẩn: thành viên chỉ được xem.' : 'Đã mở khóa chỉnh sửa Kho nhóm.');
      if (c.enabled && !S.validate(c)) syncNow();
    });
    $('sync-share-readonly')?.addEventListener('click', async () => {
      const c = read();
      if (!S.GROUP_RE.test(c.group || '') || typeof S.createReadOnlyShareUrl !== 'function') {
        detail('Cần có mã nhóm hợp lệ trước khi tạo link Chỉ đọc.');
        return;
      }
      const base = location.protocol.startsWith('http') ? `${location.origin}${location.pathname}` : 'https://quizmaster-ttdpt.vercel.app/';
      const url = S.createReadOnlyShareUrl(base, c);
      await navigator.clipboard?.writeText(url).catch(() => {});
      detail(`Đã chép link Chỉ đọc (Viewer): ${url}`);
    });

    const webStore = {
      getState: async () => (await loadState()) || {},
      setState: async st => { try { localStorage.setItem(STATE, JSON.stringify(st)); } catch {} },
      read: async () => ({ raw: rawBank, bank: questionBank, answers: aiDrafts, deleted: khoDeleted, bits: topicNames, docs: syllabusDocs, attempts: filterCleanAttempts(khoAttempts), meta: khoMeta }),
      readArchive: async () => khoArchive,
      applyArchive: async (list, opts = {}) => { await archiveAdd(list, opts); if (currentView === 'history') renderHistoryView({ live: true }); },
      markArchivePushed: async ids => { const set = new Set(ids || []); await saveArchive(khoArchive.map(a => (set.has(a?.id) ? { ...a, _r: 1 } : a))); },
      apply: async ({ newRaw, newAnswers, newDeleted = {}, newBits = {}, newDocs = [], newAttempts = [], newMeta = null }) => {
        const hadItemsBefore = rawBank.length > 0 || questionBank.length > 0;
        const ansKeys = Object.keys(newAnswers || {});
        const delKeys = Object.keys(newDeleted || {});
        const bitsChanged = Object.keys(newBits || {}).length > 0;
        topicNames = { ...topicNames, ...newBits };
        try { localStorage.setItem('quizmaster_bits', JSON.stringify(topicNames)); } catch {}
        if (newRaw.length) rawBank = Object.values(Q.rawBankFrom(rawBank, newRaw.map(Q.toRaw)));
        Object.assign(aiDrafts, newAnswers);
        Object.assign(khoDeleted, newDeleted);
        if (newMeta && typeof newMeta === 'object') {
          khoMeta = typeof S.mergeMeta === 'function' ? S.mergeMeta(khoMeta, newMeta) : { ...khoMeta, ...newMeta };
          try { localStorage.setItem('quizmaster_meta_app', JSON.stringify(khoMeta)); } catch {}
          if ($('sync-freeze')) $('sync-freeze').checked = !!khoMeta.frozen;
        }
        if (newDocs.length) {
          const dMap = new Map(syllabusDocs.map(d => [d.id, d]));
          for (const d of newDocs) if (d?.id) dMap.set(d.id, d);
          syllabusDocs = [...dMap.values()].filter(d => !d.deleted);
          try { localStorage.setItem('quizmaster_docs_app', JSON.stringify(syllabusDocs)); } catch {}
          updateDocsBadge();
          if (currentView === 'docs') renderSyllabusView();
        }
        const cleanIncomingAttempts = filterCleanAttempts(newAttempts);
        if (cleanIncomingAttempts.length) {
          const aMap = new Map(filterCleanAttempts(khoAttempts).map(a => [a.id, a]));
          for (const a of cleanIncomingAttempts) if (a?.id) aMap.set(a.id, a);
          const splitIn = S.splitAttempts([...aMap.values()]);
          khoAttempts = splitIn.active;
          await archiveAdd(splitIn.overflow);
          try { localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts)); } catch {}
        }
        try { localStorage.setItem('quizmaster_deleted_app', JSON.stringify(khoDeleted)); } catch {}
        try { mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank)); } catch {}
        try { localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts)); } catch {}
        updateInventory();
        if (cleanIncomingAttempts.length) await runDeductionRecompute({ silent: true });
        else if (ansKeys.length) await sanitizeLockedWrongDrafts({ allowRecompute: false });
        const changedKeys = [...new Set([...ansKeys, ...delKeys])];
        const forceFull = !hadItemsBefore || newRaw.length > 0 || bitsChanged || changedKeys.length > 10;
        applySurgicalBankUpdate(changedKeys, { forceFull });
        if (changedKeys.length || newRaw.length) {
          UI?.triggerSyncRipple?.(document.getElementById('kho-live-dot'));
        }
      }
    };
    let running = null;
    async function adoptLocal() {
      if ((await epochNow()) !== epochAtLoad) { location.reload(); return new Promise(() => {}); }
      const stored = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank']);
      const inRaw = stored.quizmaster_raw_bank || {}, inBank = stored.quizmaster_bank || {};
      const split = Q.splitBanks(questionBank, rawBank);
      const keys = q => [Q.keyOf(q), ...(q.mergedKeys || [])];
      const raw = split.all.filter(q => !keys(q).some(k => inRaw[k] || inBank[k])).map(Q.toRaw);
      const bank = split.answered.filter(q => !keys(q).some(k => inBank[k]));
      if (raw.length || bank.length) await chrome.runtime.sendMessage({ type: 'quizmaster_adopt', raw, bank });
    }
    async function runNow(reset = false) {
      if (extStore) {
        await adoptLocal();
        const res = await chrome.runtime.sendMessage({ type: 'quizmaster_sync_now', reset });
        if (res?.ok && (reset || (res.newQuestions || 0) > 0 || (res.newDocs || 0) > 0 || (rawBank.length === 0 && (res.local || 0) > 0))) {
          await initSyllabus();
          await initData();
          if (currentView === 'bank') renderBankExplorer({ animate: false });
          if (currentView === 'docs') renderSyllabusView();
        }
        return res;
      }
      if (reset) await webStore.setState({});
      if (running) return running;
      running = (async () => {
        try { return { ok: true, ...(await S.run(read(), webStore, (u, o) => fetch(u, o))) }; }
        catch (error) { await webStore.setState({ ...(await webStore.getState()), error: error.message }); return { ok: false, error: error.message }; }
      })().finally(() => { running = null; });
      return running;
    }
    async function syncNow(reset = false) {
      await save(); detail('Đang đồng bộ…');
      updateLiveStatusPill({ dot: 'is-syncing', text: 'Đang đồng bộ', sub: '...' });
      const res = await runNow(reset);
      if (!res?.ok) detail(res?.error || 'Không đồng bộ được.');
      paint();
    }
    scheduleWebSync = (ms = 800) => { if (extStore || !read().enabled || S.validate(read())) return; clearTimeout(webSyncTimer); webSyncTimer = setTimeout(() => runNow().then(paint), ms); };
    $('sync-on').addEventListener('change', () => { lastPublishedStep = -1; if ($('sync-on').checked) syncNow(); });
    $('sync-check').addEventListener('click', async () => {
      await save(); detail('Đang kiểm tra…');
      try { if (extStore) { const r = await chrome.runtime.sendMessage({ type: 'quizmaster_sync_check' }); if (!r?.ok) throw new Error(r?.error || 'Mất kết nối với tiện ích.'); } else await S.check({ ...read(), enabled: true }, (u, o) => fetch(u, o)); detail('Kết nối ổn: ghi và đọc lại được.'); }
      catch (e) { detail(e.message); }
    });
    async function handleSyncAction(reset = false) {
      const rawCode = $('sync-group').value.trim();
      const compact = rawCode.replace(/\s+/g, '');
      if (!compact) {
        detail('Nhập mã nhóm bằng số (hoặc mã mời 6 số) hay bấm "Tạo mã nhóm".');
        $('sync-group')?.focus();
        return;
      }
      if (S.TOTP_RE?.test(compact)) {
        detail('Đang xác thực mã mời 6 số (40s)...');
        try {
          const res = extStore
            ? await chrome.runtime.sendMessage({ type: 'quizmaster_totp_redeem', code: compact })
            : await S.redeemInvite(read(), compact, Date.now(), (u, o) => fetch(u, o));
          if (extStore && !res?.ok) throw new Error(res?.error || 'Không xác thực được mã mời 6 số.');
          joinedViaInvite = res.mode !== 'direct';
          memberRole = joinedViaInvite ? 'member' : 'owner';
          leftDefault = false;
          $('sync-group').value = res.group;
          $('sync-on').checked = true;
          await syncNow(true);
          refreshRealtime();
          return;
        } catch (err) {
          detail(err?.message || String(err));
          return;
        }
      }
      if (!S.GROUP_RE.test(compact)) {
        detail('Mã nhóm cần từ 8-64 chữ số (hoặc nhập mã mời 6 số hiệu lực 40s).');
        $('sync-group')?.focus();
        return;
      }
      $('sync-group').value = compact;
      leftDefault = false;
      if (!$('sync-on').checked) $('sync-on').checked = true;
      await syncNow(reset);
      refreshRealtime();
    }
    $('sync-now').addEventListener('click', () => handleSyncAction(false));
    $('sync-reset').addEventListener('click', () => handleSyncAction(true));
    $('sync-group').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); handleSyncAction(false); } });
    $('sync-health-backup-btn')?.addEventListener('click', () => openHealthBackupModal());

    // (#23) Realtime WebSocket sync toggle & live indicator
    const rtCheck = $('sync-realtime');
    const rtDot = $('sync-rt-dot');
    const rtStatus = $('sync-rt-status');
    let rtDebounce = null;
    const setRtIndicator = (live, text) => {
      if (rtDot) rtDot.classList.toggle('is-live', !!live);
      if (rtStatus) rtStatus.textContent = text;
      if (live) updateLiveStatusPill({ dot: 'is-live', text: 'Trực tiếp', sub: 'WS' });
    };
    const stopRealtime = () => {
      if (realtimeHandle && typeof realtimeHandle.disconnect === 'function') {
        try { realtimeHandle.disconnect(); } catch {}
      }
      realtimeHandle = null;
      setRtIndicator(false, 'Tắt');
    };
    const refreshRealtime = () => {
      const want = !!rtCheck?.checked;
      const c = read();
      if (!want || !c.enabled || S.validate(c) || typeof S.connectRealtime !== 'function') {
        stopRealtime();
        if (want && (!c.enabled || S.validate(c))) setRtIndicator(false, 'Chờ cấu hình');
        return;
      }
      stopRealtime();
      setRtIndicator(false, 'Đang nối...');
      const onStatus = nextStatus => {
        if (nextStatus === 'connected') setRtIndicator(true, 'Trực tiếp');
        else if (nextStatus === 'connecting' || nextStatus === 'joining') setRtIndicator(false, 'Đang nối...');
        else if (nextStatus === 'reconnecting') setRtIndicator(false, 'Đang nối lại...');
        else if (nextStatus === 'fallback') setRtIndicator(false, 'Đồng bộ 15s (HTTP)');
        else if (nextStatus === 'closed') setRtIndicator(false, 'Tắt');
        else setRtIndicator(false, 'Ngoại tuyến');
      };
      const onEvent = ev => {
        if (!ev) return;
        const kind = String(ev.type || '').toUpperCase();
        if (['INSERT', 'UPDATE', 'DELETE'].includes(kind) || ev.record || ev.key) {
          setRtIndicator(true, 'Có cập nhật mới');
          UI?.triggerSyncRipple?.(document.getElementById('kho-live-dot'));
          clearTimeout(rtDebounce);
          rtDebounce = setTimeout(() => {
            runNow(false).then(async () => {
              await paint();
              if (realtimeHandle?.connected) setRtIndicator(true, 'Trực tiếp');
            }).catch(() => {});
          }, 250);
        }
      };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setRtIndicator(false, 'Ngoại tuyến');
        return;
      }
      realtimeHandle = S.connectRealtime(c, onEvent, { onStatus });
      if (realtimeHandle?.status === 'unavailable' || realtimeHandle?.status === 'disabled') {
        setRtIndicator(false, realtimeHandle.status === 'unavailable' ? 'Không hỗ trợ WS' : 'Chờ cấu hình');
      }
    };
    if (rtCheck) {
      try {
        const storedRt = localStorage.getItem('qm_sync_realtime');
        rtCheck.checked = storedRt === null ? true : storedRt === '1';
      } catch { rtCheck.checked = true; }
      rtCheck.addEventListener('change', () => {
        try { localStorage.setItem('qm_sync_realtime', rtCheck.checked ? '1' : '0'); } catch {}
        refreshRealtime();
      });
    }
    ['sync-url', 'sync-key', 'sync-group', 'sync-on'].forEach(id => $(id)?.addEventListener('change', refreshRealtime));

    syncApi = {
      read, webStore, syncNow, paint, stopRealtime, refreshRealtime,
      setViewerGroup: async groupCode => {
        if (!S.GROUP_RE.test(groupCode || '')) return;
        joinedViaInvite = true;
        memberRole = 'viewer';
        explicitViewer = true;
        leftDefault = false;
        $('sync-group').value = groupCode;
        $('sync-on').checked = true;
        await save();
        await syncNow(true);
      },
      redeemJoinCode: async code => {
        const inp = $('kho-join-code');
        if (inp) { inp.value = code; $('kho-join')?.click(); }
      }
    };

    const randomCode = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(10));
      return String(1 + (bytes[0] % 9)) + Array.from(bytes.slice(1), b => String(b % 10)).join('');
    };
    async function createNewGroupCode({ noteEl = null } = {}) {
      if ($('sync-group').value.trim() && !confirm('Tạo mã nhóm mới sẽ chuyển sang một Kho nhóm mới và đổi mã mời 6 số/QR. Tiếp tục?')) return '';
      const code = randomCode();
      joinedViaInvite = false;
      memberRole = 'owner';
      leftDefault = false;
      lastPublishedStep = -1;
      lastQrCode = '';
      $('sync-group').value = code;
      $('sync-on').checked = true;
      await navigator.clipboard?.writeText(code).catch(() => {});
      const msg = `Đã tạo mã số nhóm (${code}) & bật QR 6 số (40s). Đang đồng bộ...`;
      detail(msg);
      if (noteEl) noteEl.textContent = msg;
      await syncNow(true);
      refreshRealtime();
      const st = (await loadState()) || {};
      if (!st.error) {
        const doneMsg = `Đã tạo & chép mã số nhóm: ${code}. Dùng mã mời 6 số hoặc QR (40s) bên dưới để mời thành viên.`;
        detail(doneMsg);
        if (noteEl) noteEl.textContent = '';
      } else if (noteEl) {
        noteEl.textContent = st.error;
      }
      return code;
    }
    $('sync-gen').addEventListener('click', () => createNewGroupCode());
    const eye = $('sync-eye');
    if (eye) {
      const reveal = on => { $('sync-group').classList.toggle('revealed', on); eye.setAttribute('aria-pressed', String(on)); eye.textContent = on ? 'Ẩn' : 'Hiện'; eye.setAttribute('aria-label', on ? 'Ẩn mã nhóm' : 'Hiện mã nhóm'); };
      eye.addEventListener('click', () => reveal(!$('sync-group').classList.contains('revealed')));
    }
    $('sync-copy-code').addEventListener('click', async () => {
      const code = $('sync-group').value.trim();
      if (!code) return detail('Chưa có mã nhóm: bấm "Tạo mã nhóm" trước.');
      await navigator.clipboard?.writeText(code).catch(() => {});
      detail(`Đã chép mã nhóm (${code}). Gửi mã này cho thành viên để đồng bộ.`);
    });
    $('totp-copy')?.addEventListener('click', async () => {
      const info = await S.generateTotp(read().group, Date.now());
      if (!info) return;
      await navigator.clipboard?.writeText(info.code).catch(() => {});
      detail(`Đã chép mã mời 6 số (${info.formatted}), hiệu lực còn ${info.remainingSec} giây.`);
    });
    $('totp-copy-link')?.addEventListener('click', async () => {
      const info = await S.generateTotp(read().group, Date.now());
      if (!info) return;
      const base = location.protocol.startsWith('http') ? `${location.origin}${location.pathname}` : 'https://quizmaster-ttdpt.vercel.app/';
      await navigator.clipboard?.writeText(inviteLinkFor(info.code, base)).catch(() => {});
      detail(`Đã chép liên kết mời (mã ${info.formatted}, còn ${info.remainingSec} giây). Người nhận dán vào ô "Nhập mã số" trên Kho hoặc mở bằng trình duyệt.`);
    });
    $('totp-copy-uri')?.addEventListener('click', async () => {
      const uri = await S.otpauthUri(read().group, 'QuizMaster-Kho');
      if (!uri) return;
      const info = await S.generateTotp(read().group, Date.now());
      await navigator.clipboard?.writeText(info.secretBase32).catch(() => {});
      detail(`Đã chép khóa Base32 (${info.secretBase32}) chuẩn Google Authenticator (SHA1, 6 số, 30s). Mở app Authenticator → Nhập khóa thiết lập!`);
    });
    $('member-leave-btn')?.addEventListener('click', async () => {
      const promptMsg = memberRole === 'viewer'
        ? 'Rời Kho mặc định để nhập mã nhóm khác trên trình duyệt này?'
        : 'Rời khỏi Kho nhóm hiện tại trên trình duyệt này?';
      if (!confirm(promptMsg)) return;
      joinedViaInvite = false;
      memberRole = 'owner';
      explicitViewer = false;
      leftDefault = true;
      $('sync-group').value = ''; $('sync-on').checked = false;
      stopRealtime();
      await save();
      detail('Đã ngắt kết nối nhóm. Nhập mã mới hoặc bấm Tạo mã nhóm để kết nối lại.');
    });
    $('sync-copy-sql')?.addEventListener('click', async () => { await navigator.clipboard?.writeText(S.SETUP_SQL).catch(() => {}); detail('Đã chép SQL thiết lập. Dán vào Supabase → SQL Editor → Run.'); });

    // Màn chào: nhập mã mời 6 số (40s) hoặc mã nhóm dạng số, hoặc tạo mã nhóm mới
    // Nhập mã mời 6 số, mã nhóm dạng số hoặc dán liên kết mời: dùng chung cho màn chào Kho và panel Đồng bộ nhóm (extension lẫn bản deploy).
    async function joinByInput(inputEl, noteEl) {
      const note = t => { if (noteEl) noteEl.textContent = t; };
      const typed = (inputEl?.value || '').trim();
      if (!typed) { note('Hãy nhập mã mời 6 số (40s), mã nhóm dạng số hoặc dán liên kết mời.'); return; }
      note('Đang xác thực mã số...');
      try {
        const invite = parseInvite(typed), rawInput = invite.code;
        await applyInviteServer(invite.url, invite.key);
        if (!$('sync-url').value.trim() || !$('sync-key').value.trim()) throw new Error('Máy này chưa biết máy chủ Supabase. Hãy dán "liên kết mời" (nút Chép liên kết mời trên máy chủ Kho) hoặc quét QR, hoặc nhập URL và khóa trong Tùy chọn nâng cao.');
        const res = extStore
          ? await chrome.runtime.sendMessage({ type: 'quizmaster_totp_redeem', code: rawInput })
          : await S.redeemInvite(read(), rawInput, Date.now(), (u, o) => fetch(u, o));
        if (extStore && !res?.ok) throw new Error(res?.error || 'Không xác thực được mã số.');
        joinedViaInvite = res.mode !== 'direct';
        memberRole = joinedViaInvite ? 'member' : 'owner';
        leftDefault = false;
        $('sync-group').value = res.group;
        $('sync-on').checked = true;
        inputEl.value = '';
        note('Kết nối thành công! Đang tải dữ liệu Kho...');
        try { if (location.hash && /join=/i.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); } catch {}
        await syncNow(true);
        refreshRealtime();
        const st = (await loadState()) || {};
        note(st.error ? st.error : (st.last?.total === 0 ? 'Đã nối nhưng máy chủ này chưa có câu nào cho nhóm. Kiểm tra máy chủ trong Tùy chọn nâng cao có trùng máy chủ của chủ Kho không.' : 'Đã kết nối.'));
      } catch (err) {
        note(err.message || String(err));
      }
    }
    $('kho-join')?.addEventListener('click', () => joinByInput($('kho-join-code'), $('kho-join-note')));
    $('kho-join-code')?.addEventListener('keydown', e => { if (e.key === 'Enter') $('kho-join').click(); });
    // Extension: nếu máy chủ đang dùng (config dựng sẵn cũ hoặc tự nhập) khác máy chủ Kho chung trên trang deploy, hiện nút chuyển sang Kho chung bằng một cú bấm.
    let sharedPreset = null;
    async function checkShared() {
      const row = $('sync-shared-row');
      if (!extStore || !row) return;
      try { const r = await chrome.runtime.sendMessage({ type: 'quizmaster_shared_preset' }); sharedPreset = r?.preset || null; } catch { sharedPreset = null; }
      const cur = read(), host = u => String(u || '(chưa có)').replace(/^https?:\/\//, '');
      row.hidden = !(sharedPreset && (cur.url.replace(/\/+$/, '') !== sharedPreset.url || cur.anonKey !== sharedPreset.anonKey));
      if (!row.hidden) $('sync-shared-note').textContent = `Máy này đang dùng máy chủ ${host(cur.url)}, khác máy chủ Kho chung của dự án (${host(sharedPreset.url)}). Nếu Kho báo 0 câu, hãy chuyển sang Kho chung.`;
    }
    $('sync-use-shared')?.addEventListener('click', async () => {
      if (!sharedPreset) return;
      $('sync-url').value = sharedPreset.url; $('sync-key').value = sharedPreset.anonKey; customServer = true;
      if (S.GROUP_RE.test(sharedPreset.defaultGroup || '')) {
        joinedViaInvite = true; memberRole = sharedPreset.defaultRole || 'editor'; explicitViewer = memberRole === 'viewer'; leftDefault = false;
        $('sync-group').value = sharedPreset.defaultGroup; $('sync-on').checked = true;
      }
      await save();
      detail('Đang nối Kho chung của dự án...');
      await syncNow(true);
      refreshRealtime();
      checkShared();
    });
    checkShared();
    $('sync-join-btn')?.addEventListener('click', () => joinByInput($('sync-join-code'), $('sync-join-note')));
    $('sync-join-code')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('sync-join-btn').click(); } });
    $('kho-create-group')?.addEventListener('click', () => createNewGroupCode({ noteEl: $('kho-join-note') }));
    const openDefBtn = $('kho-open-default');
    if (openDefBtn) {
      openDefBtn.hidden = !S.GROUP_RE.test(preset.defaultGroup || '');
      openDefBtn.addEventListener('click', async () => {
        if (!S.GROUP_RE.test(preset.defaultGroup || '')) return;
        joinedViaInvite = true;
        memberRole = preset.defaultRole || 'editor';
        explicitViewer = memberRole === 'viewer';
        leftDefault = false;
        $('sync-group').value = preset.defaultGroup;
        $('sync-on').checked = true;
        if ($('kho-join-note')) $('kho-join-note').textContent = 'Đang tải Kho câu hỏi mặc định...';
        await syncNow(true);
        if ($('kho-join-note')) $('kho-join-note').textContent = '';
      });
    }

    if (extStore) chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c[STATE]) paint(); });
    await paint();
    refreshRealtime();
    setInterval(() => { refreshTotpWidget().catch(() => {}); }, 1000);
    if (cfg.enabled) {
      const needFullPull = rawBank.length === 0 && questionBank.length === 0;
      if (useDefaultPublic || needFullPull) {
        updateLiveStatusPill({ dot: 'is-syncing', text: 'Đang tải Kho', sub: '...' });
        detail('Đang tải Kho câu hỏi mặc định từ máy chủ...');
      }
      runNow(needFullPull).then(async () => {
        await paint();
        updateInventory();
        if (currentView === 'bank' && inventory.all.length > 0 && !document.querySelector('#bank-items-grid .kho-card, #bank-items-grid .qm-compact-row')) {
          renderBankExplorer({ animate: false });
        }
      });
    }
    const silentDeltaSync = () => {
      if (document.visibilityState === 'visible' && read().enabled && !S.validate(read())) {
        runNow(false).then(paint).catch(() => {});
      }
    };
    setInterval(silentDeltaSync, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') silentDeltaSync();
    });
  }


  // ---------- Xóa / khôi phục câu (đánh dấu, đồng bộ cho cả nhóm) ----------
  async function setDeleted(keys, deleted) {
    keys = [...keys]; if (!keys.length) return;
    if (window.QuizSync?.canEdit && syncApi?.read && !QuizSync.canEdit(syncApi.read(), khoMeta)) {
      templateNote(khoMeta?.frozen ? 'Kho chuẩn đang được Chủ Kho đóng băng, không thể xóa/khôi phục câu.' : 'Chế độ Chỉ đọc (Viewer): không thể xóa/khôi phục câu.');
      return;
    }
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_kho_delete', keys, deleted });
      if (!res?.ok) return templateNote(`Không xóa được: ${res?.error || 'mất kết nối'}`);
      khoDeleted = res.deleted;
    } else {
      khoDeleted = window.QuizSync ? QuizSync.nextDeleted(khoDeleted, keys, deleted) : khoDeleted;
      try { localStorage.setItem('quizmaster_deleted_app', JSON.stringify(khoDeleted)); } catch {}
      scheduleWebSync();
    }
    keys.forEach(k => selected.delete(k));
    const delPatch = {};
    keys.forEach(k => { if (khoDeleted[k]) delPatch[k] = khoDeleted[k]; });
    updateInventory();
    notifyLiveDataChange({ keys, broadcast: { deleted: delPatch } });
    applySurgicalBankUpdate(keys);
    templateNote(deleted ? `Đã xóa ${keys.length} câu${window.QuizSync ? ' (đã đồng bộ cho cả nhóm).' : '.'}` : `Đã khôi phục ${keys.length} câu.`);
  }
  function paintBulk(filtered) {
    const n = selected.size, inDeleted = document.getElementById('kho-status-filter').value === 'deleted';
    document.getElementById('kho-bulk').hidden = n === 0;
    const selCountEl = document.getElementById('kho-sel-count');
    if (selCountEl) {
      if (UI?.rollNumber) UI.rollNumber(selCountEl, String(n));
      else selCountEl.textContent = n;
    }
    document.getElementById('kho-sel-filtered').textContent = `Chọn đang lọc (${filtered.length})`;
    const lockBtn = document.getElementById('kho-lock-selected');
    const askBtn = document.getElementById('kho-ask-selected');
    const verifyBtn = document.getElementById('kho-verify-selected');
    if (lockBtn) lockBtn.hidden = inDeleted;
    if (askBtn) askBtn.hidden = inDeleted;
    if (verifyBtn) verifyBtn.hidden = inDeleted;
    document.getElementById('kho-del-selected').hidden = inDeleted;
    document.getElementById('kho-restore-selected').hidden = !inDeleted;
  }
  async function runBulkAIOnSelected(mode) {
    if (!AI) return;
    const keys = [...selected];
    const qMap = new Map(activeBank().map(q => [Q.keyOf(q), q]));
    const items = keys.map(k => qMap.get(k)).filter(q => {
      if (!q || !AI.answerable(q)) return false;
      const d = khoAnswer(q);
      if (mode === 'ask') return !d || !d.locked;
      return d && !d.locked;
    });
    if (!items.length) {
      templateNote(mode === 'ask' ? 'Không có câu nào trong lựa chọn đủ điều kiện hỏi AI.' : 'Không có đáp án tạm nào trong lựa chọn để kiểm định.');
      return;
    }
    const btn = document.getElementById(mode === 'ask' ? 'kho-ask-selected' : 'kho-verify-selected');
    if (btn) { btn.disabled = true; btn.textContent = mode === 'ask' ? `AI (0/${items.length})...` : `Kiểm định (0/${items.length})...`; }
    let done = 0;
    try {
      const worker = async q => {
        const key = Q.keyOf(q), eliminated = khoDeduction?.provenFalse?.[key] || [];
        if (mode === 'ask') {
          const draft = await AI.ask(aiSettings, q, { eliminated, getImage: getImageForAI });
          await storeDraft(key, draft, true);
        } else {
          const cur = khoAnswer(q);
          if (!cur) return null;
          const verify = await AI.verify(aiSettings, q, cur, { eliminated, getImage: getImageForAI });
          await storeDraft(key, { ...stripVirtual(cur), verify }, true);
        }
        done++;
      };
      if (typeof AI.runBatch === 'function') {
        await AI.runBatch(items, worker, {
          settings: aiSettings,
          onProgress: info => {
            const p = `${info.completed + info.failed}/${info.total}`;
            if (btn) btn.textContent = mode === 'ask' ? `AI (${p})...` : `Kiểm định (${p})...`;
            templateNote(`${mode === 'ask' ? 'Đang hỏi AI' : 'Đang kiểm định'} hàng loạt ${p}...`);
          }
        });
      } else {
        for (const q of items) {
          try { await worker(q); } catch (err) { if (AI.isFatal?.(err.message)) break; }
        }
      }
      templateNote(mode === 'ask' ? `Đã hỏi AI xong ${done}/${items.length} câu đã chọn.` : `Đã kiểm định xong ${done}/${items.length} câu đã chọn.`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = mode === 'ask' ? 'Hỏi AI' : 'Kiểm định'; }
      updateKhoSummaryCounts();
    }
  }
  function initDelete() {
    const $ = id => document.getElementById(id), grid = $('bank-items-grid');
    grid.addEventListener('change', e => {
      const box = e.target.closest('[data-select]'); if (!box) return;
      const key = box.closest('.kho-card').dataset.key;
      box.checked ? selected.add(key) : selected.delete(key);
      paintBulk(getFilteredBank());
    });
    grid.addEventListener('click', async e => {
      const card = e.target.closest('.kho-card'); if (!card) return;
      const key = card.dataset.key;
      if (e.target.closest('[data-delete]')) {
        await setDeleted([key], true);
        if (UI?.showUndoToast) {
          UI.showUndoToast('Đã chuyển câu hỏi vào mục Đã xóa.', async () => {
            await setDeleted([key], false);
          });
        }
      } else if (e.target.closest('[data-restore]')) await setDeleted([key], false);
    });
    const syncSelectBoxesInPlace = () => {
      grid.querySelectorAll('.kho-card[data-key], .qm-compact-row[data-key]').forEach(el => {
        const box = el.querySelector('[data-select]');
        if (box) box.checked = selected.has(el.dataset.key);
      });
      paintBulk(getFilteredBank());
    };
    const pickAll = () => { getFilteredBank().forEach(q => selected.add(Q.keyOf(q))); syncSelectBoxesInPlace(); };
    $('kho-select-all').addEventListener('click', pickAll);
    $('kho-sel-filtered').addEventListener('click', pickAll);
    $('kho-sel-clear').addEventListener('click', () => { selected.clear(); syncSelectBoxesInPlace(); });
    $('kho-lock-selected')?.addEventListener('click', async () => {
      const qMap = new Map(activeBank().map(q => [Q.keyOf(q), q]));
      const prevSnapshots = [];
      let skippedWrong = 0;
      const nowIso = new Date().toISOString();
      for (const key of [...selected]) {
        const q = qMap.get(key), cur = q && khoAnswer(q);
        if (!cur?.value || cur.locked) continue;
        const bulkWrong = findWrongProof(q, cur.value, cur);
        if (bulkWrong && bulkWrong.kind !== 'stale_proven_wrong') { skippedWrong++; continue; }
        prevSnapshots.push({ key, prev: aiDrafts[key] ? structuredClone(aiDrafts[key]) : null });
        const base = stripVirtual(cur);
        if (base.verify && base.verify.verdict !== 'agree') delete base.verify;
        await storeDraft(key, { ...base, locked: true, lockedAt: nowIso }, false);
      }
      if (!prevSnapshots.length) {
        templateNote(skippedWrong
          ? `Đã bỏ qua ${skippedWrong} câu bị chứng minh Sai từ điểm % (không thể chốt khi chưa đổi đáp án).`
          : 'Không có câu nào trong lựa chọn có đáp án tạm để chốt.');
        return;
      }
      selected.clear();
      syncSelectBoxesInPlace();
      applySurgicalBankUpdate(prevSnapshots.map(s => s.key));
      templateNote(`Đã chốt hàng loạt ${prevSnapshots.length} đáp án${skippedWrong ? ` (bỏ qua ${skippedWrong} câu đang chứng minh Sai)` : ''}.`);
      if (UI?.showUndoToast) {
        UI.showUndoToast(`Đã chốt ${prevSnapshots.length} đáp án.`, async () => {
          for (const item of prevSnapshots) {
            await storeDraft(item.key, item.prev && !item.prev.deleted ? stripVirtual(item.prev) : null, false);
          }
          applySurgicalBankUpdate(prevSnapshots.map(s => s.key));
        });
      }
    });
    $('kho-ask-selected')?.addEventListener('click', () => runBulkAIOnSelected('ask'));
    $('kho-verify-selected')?.addEventListener('click', () => runBulkAIOnSelected('verify'));
    $('kho-del-selected').addEventListener('click', async () => {
      const keys = [...selected];
      if (!keys.length) return;
      if (keys.length > 1 && !confirm(`Xóa ${keys.length} câu đã chọn khỏi Kho?\nCả nhóm sẽ không còn thấy các câu này (khôi phục được ở mục "Đã xóa").`)) return;
      await setDeleted(keys, true);
      if (UI?.showUndoToast) {
        UI.showUndoToast(`Đã xóa ${keys.length} câu hỏi.`, async () => {
          await setDeleted(keys, false);
        });
      }
    });
    $('kho-restore-selected').addEventListener('click', () => setDeleted(selected, false));
  }


  // ---------- Xóa sạch dữ liệu trên máy này (làm lại từ đầu) ----------
  // Xóa câu hỏi, đáp án, dấu xóa, tên chủ đề, mốc đồng bộ và mốc quét. Giữ API key và mã nhóm. Tắt đồng bộ để lần sau
  // không kéo dữ liệu cũ từ nhóm về. Kho nhóm trên Supabase KHÔNG bị xóa (xem docs/HUONG_DAN_NHOM.md).
  async function resetLocalData() {
    const typed = prompt('Xóa TOÀN BỘ câu hỏi, đáp án tạm, đáp án đã chốt, câu đã xóa và mốc quét trên máy này?\n\n• Không xóa API key và mã nhóm.\n• Đồng bộ nhóm sẽ được TẮT để dữ liệu cũ không bị kéo về.\n• Kho nhóm trên Supabase không bị xóa.\n\nGõ XOA để xác nhận:');
    if (typed === null || typed.trim().toUpperCase() !== 'XOA') return;
    const pageKeys = ['quizmaster_bank_app', 'quizmaster_raw_bank_app', 'quizmaster_deleted_app', 'quizmaster_bits', 'quizmaster_sync_state', AI?.ANSWERS_KEY, 'quizmaster_scan'].filter(Boolean);
    epochAtLoad = Date.now();   // tab này không tự tải lại; các tab khác thì có
    pageKeys.forEach(k => localStorage.removeItem(k));
    localStorage.setItem('quizmaster_epoch', String(epochAtLoad));
    if (window.QuizSync) { try { const c = JSON.parse(localStorage.getItem(QuizSync.SETTINGS_KEY) || 'null'); if (c) localStorage.setItem(QuizSync.SETTINGS_KEY, JSON.stringify({ ...c, enabled: false })); } catch {} }
    if (extStore) {
      const all = await chrome.storage.local.get(null);
      const drop = ['quizmaster_bank', 'quizmaster_raw_bank', 'quizmaster_deleted', 'quizmaster_bits', 'quizmaster_scan', AI?.ANSWERS_KEY, window.QuizSync?.STATE_KEY]
        .filter(Boolean).concat(Object.keys(all).filter(k => /^quizmaster_scan_(test\.)?learning2ne1\.com$/.test(k)));
      await chrome.storage.local.remove(drop);
      await chrome.storage.local.set({ quizmaster_epoch: epochAtLoad });
      if (window.QuizSync && all[QuizSync.SETTINGS_KEY]) await chrome.storage.local.set({ [QuizSync.SETTINGS_KEY]: { ...all[QuizSync.SETTINGS_KEY], enabled: false } });
    }
    questionBank = []; rawBank = []; aiDrafts = {}; khoDeleted = {}; topicNames = {}; selected.clear();
    const on = document.getElementById('sync-on'); if (on) on.checked = false;
    syncApi?.stopRealtime?.();
    updateInventory(); renderBankExplorer();
    templateNote('Đã xóa toàn bộ dữ liệu trên máy này và tắt đồng bộ. Muốn lấy lại dữ liệu từ nhóm: bật đồng bộ; muốn làm mới hoàn toàn: tạo mã nhóm mới hoặc xóa nhóm trên Supabase.');
  }

  // ---------- Xuất/nhập theo mẫu (template.js) ----------
  // ---------- Xuất Word (docx.js) ----------
  // Lượt 100% nghĩa là mọi câu trong lượt đều đúng: mạnh hơn suy luận từ điểm lẻ, vốn có thể loại oan đáp án đúng.
  // Câu nối cột không dùng được vì lượt chỉ lưu số cột B, mà LMS xáo cột B mỗi lần.
  function inFullScoreAttempt(q, value) {
    if (Q.typeOf(q) === 'match' || !attemptsWithAnswer(q, value).some(c => histScore(c.a) >= 100)) return false;
    const sig = V.canonicalAnswer(q, value);
    return ![Q.keyOf(q), ...(q.mergedKeys || [])].some(k => (citeIndex.get(k) || []).some(({ a, it }) => {
      const other = histScore(a) >= 100 && V.canonicalAnswer(q, it.value);
      return other && other !== sig;
    }));
  }
  // Trạng thái Đúng/Sai của đáp án đang lưu. Ngoài lượt 100% thì theo cùng quy tắc với nhãn trên thẻ Kho.
  function docxStatus(q, d) {
    if (!d?.value) return { status: 'none', statusLabel: 'Chưa có đáp án' };
    if (inFullScoreAttempt(q, d.value)) return { status: 'right', statusLabel: 'Đúng (có trong lượt 100%)' };
    const byNumber = Q.typeOf(q) === 'match'; // suy luận theo số cột B đã bị xáo: không đủ để kết luận Đúng hay Sai
    if (!byNumber && findWrongProof(q, d.value, d)?.kind === 'proven_false') return { status: 'wrong', statusLabel: 'Sai (đã loại trừ)' };
    if (isDisputed(q)) return { status: 'check', statusLabel: 'Cần kiểm tra' };
    const sig = V?.canonicalAnswer?.(q, d.value);
    if (!byNumber && (d.provenBy === 'math' || (sig && khoDeduction?.provenTrue?.[Q.keyOf(q)]?.sig === sig))) return { status: 'right', statusLabel: 'Đúng (đã chứng minh)' };
    if (d.locked) return { status: 'right', statusLabel: 'Đúng (đã chốt)' };
    return { status: 'draft', statusLabel: 'Đáp án tạm, chưa xác nhận' };
  }
  function docxQuestion(q, images) {
    const d = khoAnswer(q), v = d?.value || {}, type = Q.typeOf(q), e = V?.explainQuestion?.(q);
    const mine = String(userNotes[Q.keyOf(q)]?.explain || '').trim();
    const out = {
      type, typeLabel: typeLabels[type] || q.type, id: q.questionId, question: q.question, ...docxStatus(q, d), answered: !!d?.value,
      images: questionImageUrls(q).map(url => ({ url, ...images.get(url) })),
      explain: [...(e ? [`${e.cue} Công thức: ${e.formula}`, ...e.steps] : []), ...(mine ? [mine] : [])]
    };
    if (type === 'match') {
      const A = q.matchData?.colA || [], B = q.matchData?.colB || [], pairs = remapPairsByText(q, v.pairs), used = new Set();
      out.pairs = A.map((a, i) => {
        const p = pairs.find(x => String(x.a) === String(a.key));
        const b = d?.value ? B.find(x => String(x.key) === String(p?.b)) : B[i];
        if (b) used.add(b);
        return { key: a.key, a: a.text, b: b?.text || '' };
      }).concat(B.filter(b => !used.has(b)).map(b => ({ a: '', b: b.text })));
      if (!A.length) out.pairs = histPairRows(q, v);
    } else if (type === 'sequences') {
      const items = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
      out.answered = !!v.order?.length;
      out.steps = out.answered ? v.order : items;
    } else if (type === 'fill') {
      out.blanks = Array.from({ length: q.blankCount || v.blanks?.length || 1 }, (_, i) => String(v.blanks?.[i] || ''));
    } else {
      out.options = (q.options?.length ? q.options : v.choices || []).map(text => ({ text, chosen: !!v.choices?.includes(text) }));
    }
    return out;
  }
  // Máy chủ trường không cho trang web khác đọc ảnh, nên bản web đi qua đường dẫn /lms-img/ (khai báo trong vercel.json); extension đọc thẳng.
  async function docxImage(url) {
    const lms = !extStore && url.match(/^https:\/\/learning2ne1\.com\/images\/([\w.-]+)$/);
    const res = await fetch(lms ? `lms-img/${lms[1]}` : url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob(), bmp = await createImageBitmap(blob), w = bmp.width, h = bmp.height;
    let data = new Uint8Array(await blob.arrayBuffer());
    let ext = data[0] === 0x89 && data[1] === 0x50 ? 'png' : data[0] === 0xFF && data[1] === 0xD8 ? 'jpeg' : data[0] === 0x47 && data[1] === 0x49 ? 'gif' : '';
    if (!ext) { // webp, avif, bmp: Word bản cũ không mở được nên đổi sang png
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
      c.getContext('2d').drawImage(bmp, 0, 0);
      data = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()); ext = 'png';
    }
    return { data, ext, w, h };
  }
  async function exportDocx() {
    const items = getFilteredBank();
    if (!items.length) return templateNote('Không có câu nào trong bộ lọc để xuất Word.');
    const urls = [...new Set(items.flatMap(questionImageUrls))], images = new Map(), queue = [...urls];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let url; (url = queue.shift());) {
        try { images.set(url, await docxImage(url)); } catch { images.set(url, {}); }
        templateNote(`Đang tải ảnh cho file Word: ${images.size}/${urls.length}...`);
      }
    }));
    const bit = q => Number(Q.topicKeyOf(q).split(':')[1]) || Infinity;
    // Câu không rõ chủ đề (bản nhập tay cũ) xếp theo câu cùng mã đã có chủ đề.
    const twin = new Map(activeBank().filter(q => q.questionId && Q.topicKeyOf(q)).map(q => [String(q.questionId), q]));
    const topics = new Map();
    for (const item of items) {
      const q = Q.topicKeyOf(item) ? item : twin.get(String(item.questionId)) || item;
      const name = topicName(q), t = topics.get(name) || { name, bit: Infinity, questions: [] };
      t.bit = Math.min(t.bit, bit(q));
      t.questions.push(docxQuestion(item, images));
      topics.set(name, t);
    }
    const sorted = [...topics.values()].sort((a, b) => a.bit - b.bit || 0);
    const bytes = QuizDocx.build({ title: 'Ngân hàng câu hỏi ôn tập', subtitle: `${items.length} câu, ${sorted.length} chủ đề. Xuất ngày ${new Date().toLocaleDateString('vi-VN')} từ QuizMaster.`, topics: sorted });
    downloadTextFile(bytes, `quizmaster_cau_hoi_${todayKey()}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const missing = urls.filter(u => !images.get(u).data).length;
    templateNote(`Đã xuất ${items.length} câu ra Word, chia ${sorted.length} chủ đề${urls.length ? `, kèm ${urls.length - missing} ảnh` : ''}${missing ? `. Không tải được ${missing} ảnh, trong file có ghi đường dẫn` : ''}.`);
  }
  function downloadXlsx(sheets, name) {
    const url = URL.createObjectURL(new Blob([QuizXlsx.write(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
  }
  // Đáp án đưa vào file mẫu: kho chưa có đáp án -> đáp án tạm; kho có đáp án -> đáp án đã xác nhận.
  function answerForTemplate(q) {
    if (rawView()) return khoAnswer(q)?.value || null;
    if (Q.answerState(q) !== 'verified') return null;
    const exp = Q.expected(q), type = Q.typeOf(q);
    if (type === 'match') return Q.answerValueOf(q);
    if (type === 'sequences') return { order: exp };
    if (type === 'fill') return { blanks: String(exp).split(/\s*\|\s*/) };
    return { choices: exp };
  }
  function exportTemplate() {
    const items = getFilteredBank();
    if (!items.length) return templateNote('Không có câu nào trong bộ lọc để xuất.');
    const doc = QuizTemplate.toTemplate(items, answerForTemplate);
    downloadXlsx(QuizTemplate.toSheets(doc.questions), `quizmaster_${rawView() ? 'kho' : 'co_dap_an'}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    templateNote(`Đã xuất ${doc.questions.length} câu ra Excel (${doc.questions.filter(q => q.answer).length} câu có đáp án).`);
  }
  async function importTemplate(e) {
    const file = e.target.files[0]; if (!file) return;
    try {
      const isXlsx = /\.xlsx$/i.test(file.name);
      const doc = isXlsx ? QuizTemplate.fromSheets(await QuizXlsx.read(new Uint8Array(await file.arrayBuffer()))) : JSON.parse(await file.text());
      const { ok, errors, total } = QuizTemplate.fromTemplate(doc);
      const intoRaw = rawView();
      const usable = intoRaw ? ok : ok.filter(r => r.answered);
      const noAnswer = ok.length - usable.length;
      if (usable.length) {
        if (intoRaw) await mergeRawItems(usable.map(r => r.item));
        else await mergeBankItems(usable.map(r => r.answered));
        if (intoRaw) for (const r of usable) if (r.value) await storeDraft(Q.keyOf(r.item), { value: r.value, by: 'user', at: new Date().toISOString() }, false);
        updateInventory(); filterBankCards();
      }
      const parts = [`Đã nhập ${usable.length}/${total} câu${intoRaw ? ` vào Kho (${usable.filter(r => r.value).length} có đáp án tạm)` : ' vào ngân hàng có đáp án'}.`];
      if (noAnswer) parts.push(`${noAnswer} câu bỏ qua vì chưa có "answer".`);
      if (errors.length) parts.push(`${errors.length} câu lỗi: ${errors.slice(0, 3).join('; ')}${errors.length > 3 ? '...' : ''}`);
      templateNote(parts.join(' '));
    } catch (err) { templateNote(`Không nhập được: ${err.message}`); }
    finally { e.target.value = ''; }
  }
  async function mergeRawItems(rows) {
    const bank = Q.rawBankFrom(rawBank, rows);
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      const result = await chrome.runtime.sendMessage({ type: 'quizmaster_merge_raw', items: rows });
      if (!result?.ok) throw new Error(result?.error || 'Không lưu được kho.');
      rawBank = Object.values(result.bank);
    } else rawBank = Object.values(bank);
    try { mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank)); } catch {}
    scheduleWebSync();
  }
  async function mergeBankItems(rows) {
    questionBank = Object.values(Q.bankFrom(questionBank, rows));
    mirrorSet('quizmaster_bank_app', JSON.stringify(questionBank));
    if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
      const result = await chrome.runtime.sendMessage({ type: 'quizmaster_merge', items: rows });
      if (!result?.ok) throw new Error(result?.error || 'Không lưu được ngân hàng.');
      questionBank = Object.values(result.bank);
    }
  }

  // ---------- Pro Workbench: Theme (#3), Lightbox (#1), Syllabus Drawer (#2), Diff/Audit (#8/#24),
  //            Command Palette (#4), Keyboard Review (#5), Compact View (#6), Analytics (#7),
  //            Anki/Print (#19), Health & Rolling 5 Snapshots (#30) ----------
  function initThemeAndWorkbench() {
    if (!UI) return;
    UI.theme?.init('light');
    UI.display?.init();
    UI.initMenuAutoClose?.();

    const syncThemeButtons = t => {
      document.querySelectorAll('[data-display-theme]').forEach(btn => {
        const active = btn.dataset.displayTheme === t;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      segPillHandles.forEach(h => h.update?.());
    };
    const syncDisplayButtons = st => {
      if (!st) return;
      document.querySelectorAll('[data-display-font]').forEach(btn => {
        const active = btn.dataset.displayFont === st.fontSize;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      document.querySelectorAll('[data-display-density]').forEach(btn => {
        const active = btn.dataset.displayDensity === st.density;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      document.querySelectorAll('[data-display-accent]').forEach(btn => {
        const active = btn.dataset.displayAccent === (st.accent || 'cobalt');
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      document.querySelectorAll('[data-display-font-family]').forEach(btn => {
        const active = btn.dataset.displayFontFamily === (st.fontFamily || 'inter');
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      document.querySelectorAll('[data-display-width]').forEach(btn => {
        const active = btn.dataset.displayWidth === (st.readingWidth || 'standard');
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      document.querySelectorAll('[data-display-motion]').forEach(btn => {
        const active = btn.dataset.displayMotion === (st.motion || 'full');
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      const blurChk = document.getElementById('chk-display-recall-blur');
      if (blurChk) blurChk.checked = !!st.recallBlur;
      const cbChk = document.getElementById('chk-display-colorblind');
      if (cbChk) cbChk.checked = !!st.colorblind;
      const sideBtn = document.getElementById('btn-toggle-sidebar');
      if (sideBtn) {
        sideBtn.setAttribute('aria-expanded', String(!st.sidebarCollapsed));
        sideBtn.innerHTML = st.sidebarCollapsed
          ? 'Hiện bộ lọc <kbd class="qm-kbd">[</kbd>'
          : 'Bộ lọc <kbd class="qm-kbd">[</kbd>';
      }
      segPillHandles.forEach(h => h.update?.());
    };

    if (UI.theme) {
      syncThemeButtons(UI.theme.get());
      UI.theme.subscribe(syncThemeButtons);
    }
    if (UI.display) {
      syncDisplayButtons(UI.display.get());
      UI.display.subscribe(syncDisplayButtons);
    }

    document.querySelectorAll('[data-display-theme]').forEach(btn => {
      btn.addEventListener('click', e => {
        if (UI.theme?.setWithTransition) UI.theme.setWithTransition(btn.dataset.displayTheme, e);
        else UI.theme?.set(btn.dataset.displayTheme);
      });
    });
    document.querySelectorAll('[data-display-font]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setFontSize(btn.dataset.displayFont));
    });
    document.querySelectorAll('[data-display-density]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setDensity(btn.dataset.displayDensity));
    });
    document.querySelectorAll('[data-display-accent]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setAccent?.(btn.dataset.displayAccent));
    });
    document.querySelectorAll('[data-display-font-family]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setFontFamily?.(btn.dataset.displayFontFamily));
    });
    document.querySelectorAll('[data-display-width]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setReadingWidth?.(btn.dataset.displayWidth));
    });
    document.querySelectorAll('[data-display-motion]').forEach(btn => {
      btn.addEventListener('click', () => UI.display?.setMotion?.(btn.dataset.displayMotion));
    });
    document.getElementById('chk-display-recall-blur')?.addEventListener('change', e => {
      UI.display?.setRecallBlur?.(!!e.target.checked);
    });
    document.getElementById('chk-display-colorblind')?.addEventListener('change', e => {
      UI.display?.setColorblind?.(!!e.target.checked);
    });

    // v3.1.0 Sliding pill indicators (#11), Back-to-Top scroll ring (#19), Welcome illustration (#41)
    if (UI.attachSlidingPill) {
      const modeSwitchEl = document.querySelector('.mode-switch');
      if (modeSwitchEl) modePillHandle = UI.attachSlidingPill(modeSwitchEl, '.mode-btn.active');
      const labTabsEl = document.getElementById('lab-sub-tabs');
      if (labTabsEl) labPillHandle = UI.attachSlidingPill(labTabsEl, '.qm-lab-tab.active');
      segPillHandles.forEach(h => h.destroy?.());
      segPillHandles = [...document.querySelectorAll('#menu-display .qm-seg-group')].map(grp => UI.attachSlidingPill(grp, '.qm-seg-btn.active'));
      document.getElementById('menu-display')?.addEventListener('toggle', () => {
        segPillHandles.forEach(h => h.update?.());
      });
    }
    const backTopBtn = document.getElementById('bank-back-top');
    if (backTopBtn && UI.bindScrollRing) {
      scrollRingHandle = UI.bindScrollRing(backTopBtn);
    }
    const welcomeIllo = document.getElementById('kho-welcome-illo');
    if (welcomeIllo && UI.illustration) {
      welcomeIllo.innerHTML = UI.illustration('welcome-totp');
    }
    const logoIcon = document.querySelector('.logo-icon');
    if (logoIcon && UI.brandLogoSVG) {
      logoIcon.innerHTML = UI.brandLogoSVG();
    }
    const khoHeadEl = document.querySelector('#bank-section .kho-head');
    if (khoHeadEl && UI.headerWaveMotifSVG && !khoHeadEl.querySelector('.qm-header-wave-motif')) {
      const waveHost = document.createElement('span');
      waveHost.setAttribute('aria-hidden', 'true');
      waveHost.innerHTML = UI.headerWaveMotifSVG();
      const svgNode = waveHost.firstElementChild || waveHost.children?.[0];
      if (svgNode) khoHeadEl.appendChild(svgNode);
    }

    const sideHandle = document.getElementById('kho-side-handle');
    const syncSideHandle = () => {
      const open = document.documentElement.dataset.sidebar !== 'collapsed';
      sideHandle?.setAttribute('aria-expanded', String(open));
      sideHandle?.setAttribute('aria-label', open ? 'Thu gọn thanh bộ lọc' : 'Mở rộng thanh bộ lọc');
    };
    UI.display?.subscribe?.(syncSideHandle);
    syncSideHandle();
    sideHandle?.addEventListener('click', () => { UI.display?.toggleSidebar(); syncSideHandle(); });
    document.getElementById('btn-toggle-sidebar')?.addEventListener('click', () => { UI.display?.toggleSidebar(); syncSideHandle(); });
    document.addEventListener('keydown', e => {
      if (e.key !== '[' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (currentView !== 'bank') return;
      if (UI.isEditableTarget?.(e.target)) return;
      if (document.querySelector('.qm-modal-backdrop')) return;
      e.preventDefault();
      UI.pulseKeycap?.('#btn-toggle-sidebar');
      UI.display?.toggleSidebar();
      syncSideHandle();
    });

    document.getElementById('kho-live-pill')?.addEventListener('click', () => {
      const sp = document.getElementById('sync-panel');
      if (sp && !sp.open) {
        sp.open = true;
        sp.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        openHealthBackupModal();
      }
    });
  }

  function openImageLightbox(imgEl, q) {
    if (!UI?.openLightbox || !imgEl?.src) return;
    const isWave = !!(q && (V?.detectLineCodeQuestion?.(q) || /mã đường|line cod|dạng sóng|manchester|hdb3|ami|nrz|bipolar|unipolar|polar/i.test(q.question || '')));
    UI.openLightbox(imgEl.src, q?.question || imgEl.alt || 'Hình minh họa câu hỏi', {
      showGrid: isWave,
      showLevels: isWave
    });
  }

  function openSyllabusForQuestion(q) {
    if (!UI?.openSyllabusDrawer || !q) return;
    const d = khoAnswer(q);
    let citation = d?.verify?.citation || null;
    if (!citation && AI?.searchSyllabus) {
      const hit = AI.searchSyllabus(q, { docs: syllabusDocs, topK: 1 });
      if (hit?.citations?.[0]) citation = hit.citations[0];
    }
    UI.openSyllabusDrawer({
      docs: syllabusDocs,
      citation,
      query: q.question,
      question: q
    });
  }

  async function openDiffForQuestion(q) {
    if (!UI?.openDiffModal || !q) return;
    const key = Q.keyOf(q);
    const draft = khoAnswer(q);
    let history = [];
    try {
      if (extStore) {
        const res = await chrome.runtime.sendMessage({ type: 'quizmaster_audit_history', key, limit: 20 });
        if (res?.ok && Array.isArray(res.history)) history = res.history;
      } else if (DB && typeof DB.getHistory === 'function') {
        history = (await DB.getHistory(key, 20)) || [];
      }
    } catch {}

    UI.openDiffModal({
      q,
      draft,
      critic: draft?.verify || null,
      history,
      onApply: async (suggestedVal, critic) => {
        if (!suggestedVal) return;
        await storeDraft(key, {
          ...(draft ? stripVirtual(draft) : {}),
          value: suggestedVal,
          by: critic?.by || 'user',
          locked: false,
          verify: critic ? { ...critic, verdict: 'agree', reason: 'Đã áp dụng đề xuất kiểm định.' } : undefined,
          at: new Date().toISOString()
        }, true);
        templateNote('Đã áp dụng đề xuất kiểm định vào đáp án tạm.');
      },
      onRollback: async (entry, targetDraft) => {
        if (extStore) {
          const res = await chrome.runtime.sendMessage({
            type: 'quizmaster_audit_rollback',
            key,
            auditId: entry?.id,
            draft: targetDraft
          });
          if (res?.ok) {
            aiDrafts[key] = res.draft;
            refreshFamilyClusters();
            notifyLiveDataChange({ keys: [key], broadcast: { drafts: { [key]: res.draft } } });
            applySurgicalBankUpdate([key]);
            templateNote('Đã khôi phục phiên bản đáp án trước đó.');
          }
        } else if (targetDraft) {
          await storeDraft(key, {
            ...stripVirtual(targetDraft),
            locked: !!targetDraft.locked,
            at: new Date().toISOString()
          }, true);
          templateNote('Đã khôi phục phiên bản đáp án trước đó.');
        }
      }
    });

    if (STUDY?.renderConflictMatrixHTML) {
      const modalBody = document.querySelector('.qm-diff-modal .qm-modal-body');
      if (modalBody) {
        const sec = document.createElement('section');
        sec.className = 'qm-ana-section';
        sec.innerHTML = `<h4>Ma trận đối chiếu 4 chiều & Khác biệt từ ngữ</h4>${STUDY.renderConflictMatrixHTML({
          q,
          draft,
          critic: draft?.verify || null,
          mathCheck: V?.verifyMath ? V.verifyMath(q, draft?.value) : null,
          deduction: khoDeduction
        })}`;
        modalBody.prepend(sec);
      }
    }
  }

  async function openAnalyticsDashboard() {
    if (!UI?.computeAnalytics || !UI?.openAnalyticsModal) return;
    const bank = activeBank();
    const stats = UI.computeAnalytics(bank, aiDrafts, topicNames, khoDeduction);
    const modalHandle = UI.openAnalyticsModal(stats);
    if (!STUDY) return;
    const modalBody = document.querySelector('.qm-analytics-modal .qm-modal-body');
    if (!modalBody) return;

    // 1. SVG Stacked Bars + Readiness Gauge + Weak-Spot Heatmap
    const visSec = document.createElement('section');
    visSec.className = 'qm-ana-section';
    visSec.innerHTML = STUDY.renderAnalyticsDashboardSVG(stats);
    modalBody.prepend(visSec);

    // 2. Exam Countdown Study Planner + Daily Goal Ring
    let activityMap = {};
    if (DB && typeof DB.getActivityHeatmap === 'function') {
      try { activityMap = (await DB.getActivityHeatmap(30))?.map || {}; } catch {}
    } else {
      try { activityMap = JSON.parse(localStorage.getItem('qm_activity_map') || '{}'); } catch {}
    }
    const doneToday = Number(activityMap[todayKey()]) || 0;
    const savedDate = (() => {
      try { return localStorage.getItem('qm_exam_date') || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10); }
      catch { return new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10); }
    })();
    const reviewStats = UI?.getReviewStats ? UI.getReviewStats(bank, fsrsCards, Date.now()) : { dueCount: 0, masteredCount: 0 };
    const planSec = document.createElement('section');
    planSec.className = 'qm-ana-section';
    const renderPlanner = dateIso => {
      const plan = STUDY.computeCountdownPlan({
        examDateIso: dateIso,
        totalQuestions: bank.length,
        lockedCount: stats.states?.locked || 0,
        dueCount: reviewStats.dueCount,
        masteredCount: reviewStats.masteredCount
      });
      const goalTarget = Math.max(10, plan.totalDailyLoad || 20);
      planSec.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
          <h4 style="margin:0;">Kế hoạch ôn thi đếm ngược & Mục tiêu hôm nay</h4>
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12.5px;">Ngày thi:
            <input type="date" id="qm-exam-date-input" class="search-input" value="${escapeHtml(dateIso)}" style="height:30px; width:auto;">
          </label>
        </div>
        <div style="display:flex; align-items:center; gap:16px; flex-wrap:wrap;">
          <div>${STUDY.renderDailyGoalRingSVG(doneToday, goalTarget, { size: 84 })}</div>
          <div style="flex:1; min-width:220px; font-size:13px; color:var(--text-muted); display:grid; gap:4px;">
            <strong style="color:var(--text-main);">${escapeHtml(plan.summary)}</strong>
            <span>Còn lại chưa chốt: <b>${plan.remainingToLock}</b> câu | Thẻ FSRS đến hạn: <b>${plan.dueCount}</b></span>
            <span>Bản đồ hoạt động 30 ngày gần nhất:</span>
            <div style="overflow-x:auto;">${STUDY.renderActivityHeatmapSVG(activityMap, 30)}</div>
          </div>
        </div>
      `;
      planSec.querySelector('#qm-exam-date-input')?.addEventListener('change', e => {
        const nextDate = e.target.value;
        try { localStorage.setItem('qm_exam_date', nextDate); } catch {}
        renderPlanner(nextDate);
      });
    };
    renderPlanner(savedDate);
    modalBody.appendChild(planSec);

    // 3. 417-Tile Mastery Grid (clickable tiles + 1 shared tooltip node, cleaned up on modal close)
    if (masteryTooltipHandle) {
      try { masteryTooltipHandle.destroy(); } catch {}
      masteryTooltipHandle = null;
    }
    const gridSec = document.createElement('section');
    gridSec.className = 'qm-ana-section';
    gridSec.innerHTML = `<h4>Bản đồ làm chủ toàn Kho (${bank.length} ô - bấm từng ô để nhảy tới câu)</h4>${STUDY.renderMasteryGridHTML(bank, fsrsCards, aiDrafts)}`;
    const bankByKey = new Map(bank.map(q => [Q.keyOf(q), q]));
    if (typeof STUDY.bindMasteryGridTooltip === 'function') {
      masteryTooltipHandle = STUDY.bindMasteryGridTooltip(gridSec, (key, idx) => {
        const q = bankByKey.get(key);
        if (!q) return `Câu ${idx + 1}`;
        const shortQ = String(q.question || '').trim().slice(0, 72);
        return {
          title: `#${q.questionId || (idx + 1)} ${shortQ}${q.question?.length > 72 ? '...' : ''}`,
          subtitle: topicName(q),
          badge: typeLabels[Q.typeOf(q)] || q.type || ''
        };
      });
    }
    const onAnaEsc = e => {
      if (e.key === 'Escape') cleanupMasteryTip();
    };
    const cleanupMasteryTip = () => {
      document.removeEventListener('keydown', onAnaEsc);
      if (masteryTooltipHandle) {
        try { masteryTooltipHandle.destroy(); } catch {}
        masteryTooltipHandle = null;
      }
    };
    const origClose = modalHandle?.close;
    if (modalHandle && typeof origClose === 'function') {
      modalHandle.close = () => { cleanupMasteryTip(); origClose(); };
    }
    const anaBackdrop = modalBody.closest('.qm-modal-backdrop');
    if (anaBackdrop) {
      anaBackdrop.addEventListener('click', e => {
        if (e.target === anaBackdrop || e.target.closest('[data-qm-close]')) cleanupMasteryTip();
      });
      document.addEventListener('keydown', onAnaEsc);
    }
    gridSec.addEventListener('click', e => {
      const tile = e.target.closest('[data-jump-key]');
      if (!tile) return;
      cleanupMasteryTip();
      modalHandle?.close?.();
      jumpToQuestionKey(tile.dataset.jumpKey);
    });
    modalBody.appendChild(gridSec);
  }

  async function runSystemHealthCheck() {
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_health_check' }).catch(e => ({ ok: false, error: e.message }));
      if (res?.ok) return res;
    }
    const cfg = syncApi?.read ? syncApi.read() : { enabled: false };
    const sync = (window.QuizSync && typeof QuizSync.healthCheck === 'function')
      ? await QuizSync.healthCheck(cfg, syncApi?.webStore, (u, o) => fetch(u, o))
      : { ok: false, latencyMs: 0, supabaseReachable: false, tableCount: 0, lastSyncAt: null, outboxPending: 0, warnings: ['Chưa bật đồng bộ nhóm.'] };
    const images = (DB && typeof DB.listImageStats === 'function') ? await DB.listImageStats() : { count: 0, totalKB: 0, totalMB: 0 };
    const dbStats = (DB && typeof DB.stats === 'function') ? await DB.stats() : { snapshotCount: 0, auditCount: 0, fsrsCount: 0, outboxCount: 0 };
    return {
      ok: true,
      healthy: sync.ok,
      latencyMs: sync.latencyMs,
      supabaseReachable: sync.supabaseReachable,
      tableCount: sync.tableCount,
      lastSyncAt: sync.lastSyncAt,
      outboxPending: sync.outboxPending,
      warnings: sync.warnings || [],
      images,
      storage: {
        rawCount: rawBank.length,
        bankCount: questionBank.length,
        answerCount: Object.keys(aiDrafts || {}).length,
        snapshotCount: dbStats.snapshotCount || 0,
        auditCount: dbStats.auditCount || 0,
        fsrsCount: dbStats.fsrsCount || Object.keys(fsrsCards || {}).length
      }
    };
  }

  async function listSnapshotsData() {
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_snapshot_list' }).catch(() => null);
      if (res?.ok && Array.isArray(res.snapshots)) return res.snapshots;
    }
    return (DB && typeof DB.listSnapshots === 'function') ? ((await DB.listSnapshots()) || []) : [];
  }

  async function createBackupSnapshot(label) {
    const cleanLabel = String(label || '').trim() || `Sao lưu ${new Date().toLocaleString('vi-VN')}`;
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_snapshot_save', label: cleanLabel });
      if (!res?.ok) throw new Error(res?.error || 'Không tạo được bản sao lưu.');
      return res.snapshot;
    }
    if (!DB || typeof DB.saveSnapshot !== 'function') throw new Error('Bộ nhớ IndexedDB chưa sẵn sàng.');
    const payload = {
      raw: rawBank,
      bank: questionBank,
      answers: aiDrafts,
      deleted: khoDeleted,
      bits: topicNames,
      docs: syllabusDocs,
      attempts: khoAttempts
    };
    return DB.saveSnapshot(cleanLabel, payload);
  }

  async function restoreBackupSnapshotById(id) {
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_snapshot_restore', id });
      if (!res?.ok) throw new Error(res?.error || 'Không khôi phục được bản sao lưu.');
      await initSyllabus();
      await initData();
      const d = await chrome.storage.local.get([AI.ANSWERS_KEY, 'quizmaster_deleted', 'quizmaster_bits', 'quizmaster_attempts']);
      aiDrafts = d[AI.ANSWERS_KEY] || {};
      khoDeleted = d.quizmaster_deleted || {};
      topicNames = d.quizmaster_bits || {};
      khoAttempts = filterCleanAttempts(d.quizmaster_attempts);
      updateInventory();
      renderBankExplorer();
      return res;
    }
    if (!DB || typeof DB.restoreSnapshot !== 'function') throw new Error('Bộ nhớ IndexedDB chưa sẵn sàng.');
    const restored = await DB.restoreSnapshot(id);
    const p = restored?.payload || {};
    if (p.raw) rawBank = Object.values(Q.rawBankFrom(p.raw));
    if (p.bank) questionBank = Object.values(Q.bankFrom(p.bank));
    if (p.answers) aiDrafts = p.answers;
    if (p.deleted) khoDeleted = p.deleted;
    if (p.bits) topicNames = p.bits;
    if (Array.isArray(p.docs)) syllabusDocs = p.docs;
    if (Array.isArray(p.attempts)) khoAttempts = filterCleanAttempts(p.attempts);
    mirrorSet('quizmaster_raw_bank_app', JSON.stringify(rawBank));
    mirrorSet('quizmaster_bank_app', JSON.stringify(questionBank));
    localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts));
    localStorage.setItem('quizmaster_deleted_app', JSON.stringify(khoDeleted));
    localStorage.setItem('quizmaster_bits', JSON.stringify(topicNames));
    localStorage.setItem('quizmaster_docs_app', JSON.stringify(syllabusDocs));
    localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts));
    updateDocsBadge();
    updateInventory();
    await runDeductionRecompute();
    renderBankExplorer();
    return restored;
  }

  async function deleteBackupSnapshotById(id) {
    if (extStore) {
      const res = await chrome.runtime.sendMessage({ type: 'quizmaster_snapshot_delete', id });
      if (!res?.ok) throw new Error(res?.error || 'Không xóa được bản sao lưu.');
      return true;
    }
    if (DB && typeof DB.deleteSnapshot === 'function') return DB.deleteSnapshot(id);
    return false;
  }

  async function openHealthBackupModal() {
    if (activeHealthModal) activeHealthModal.close();
    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Kiểm tra sức khỏe hệ thống và Sao lưu 5 mốc');
    backdrop.innerHTML = `
      <div class="qm-modal qm-analytics-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Sức khỏe hệ thống & Sao lưu nhanh (5 mốc xoay vòng)</h3>
            <p class="qm-modal-sub">Kiểm tra kết nối Supabase, bộ nhớ ảnh ngoại tuyến IndexedDB và sao lưu toàn bộ Kho có kiểm chứng mã băm SHA-256.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <section class="qm-ana-section">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
              <h4 style="margin:0;">1. Trạng thái hệ thống & Đồng bộ</h4>
              <button type="button" class="btn btn-outline" data-hb-check>Chạy kiểm tra lại</button>
            </div>
            <div id="qm-hb-health-body" class="qm-empty-note">Đang kiểm tra sức khỏe hệ thống...</div>
          </section>
          <section class="qm-ana-section">
            <h4>2. Bản sao lưu nhanh (tối đa 5 mốc mới nhất)</h4>
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
              <input type="text" class="search-input" id="qm-hb-label" placeholder="Tên bản sao lưu (vd: Trước khi kiểm định đợt 2)" style="flex:1; min-width:220px;">
              <button type="button" class="btn btn-primary" data-hb-save>Tạo bản sao lưu ngay</button>
            </div>
            <p id="qm-hb-msg" class="ai-note" aria-live="polite" style="margin-bottom:8px;"></p>
            <div id="qm-hb-snaps" class="qm-audit-list">Đang tải danh sách sao lưu...</div>
          </section>
          <section class="qm-ana-section">
            <details class="ai-settings kho-panel">
              <summary style="color:var(--danger);">Vùng nguy hiểm: Xóa dữ liệu cục bộ trên máy này</summary>
              <div style="padding-top:10px; display:grid; gap:10px;">
                <p class="ai-note" style="margin:0;">Xóa toàn bộ câu hỏi, đáp án tạm, đáp án đã chốt và mốc quét lưu trên trình duyệt này. API key và mã nhóm được giữ lại; Kho nhóm trên Supabase không bị ảnh hưởng.</p>
                <div>
                  <button type="button" class="btn btn-danger" data-hb-reset>Xóa toàn bộ dữ liệu trên máy này...</button>
                </div>
              </div>
            </details>
          </section>
        </div>
      </div>
    `;

    const healthBody = backdrop.querySelector('#qm-hb-health-body');
    const snapsBody = backdrop.querySelector('#qm-hb-snaps');
    const msgEl = backdrop.querySelector('#qm-hb-msg');
    const labelInput = backdrop.querySelector('#qm-hb-label');

    const paintHealth = async () => {
      healthBody.innerHTML = 'Đang đo độ trễ kết nối và thống kê bộ nhớ...';
      try {
        const h = await runSystemHealthCheck();
        const imgCount = h.images?.count || 0;
        const imgKb = h.images?.totalKB != null ? `${Number(h.images.totalKB).toFixed(1)} KB` : '0 KB';
        const warnHtml = (h.warnings || []).length
          ? `<div style="margin-top:8px; color:var(--warning); font-size:12.5px;"><b>Cảnh báo:</b> ${h.warnings.map(escapeHtml).join(' | ')}</div>`
          : '';
        healthBody.innerHTML = `
          <div class="qm-kpi-grid">
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Supabase</span>
              <strong class="qm-kpi-val ${h.supabaseReachable ? 'is-ok' : 'is-warn'}">${h.supabaseReachable ? `Ổn định (${h.latencyMs || 0} ms)` : 'Chưa kết nối'}</strong>
              <span class="qm-kpi-sub">Số bản ghi nhóm: ${h.tableCount ?? '-'}</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Bộ nhớ ảnh ngoại tuyến</span>
              <strong class="qm-kpi-val">${imgCount} ảnh</strong>
              <span class="qm-kpi-sub">Dung lượng đệm: ${escapeHtml(imgKb)}</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Kho cục bộ</span>
              <strong class="qm-kpi-val">${h.storage?.rawCount ?? rawBank.length} câu</strong>
              <span class="qm-kpi-sub">Đáp án: ${h.storage?.answerCount ?? Object.keys(aiDrafts).length} | FSRS: ${h.storage?.fsrsCount ?? 0}</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Nhật ký & Hàng đợi</span>
              <strong class="qm-kpi-val">${h.storage?.auditCount ?? 0} sửa đổi</strong>
              <span class="qm-kpi-sub">Outbox chờ đẩy: ${h.outboxPending ?? 0}</span>
            </div>
          </div>
          ${warnHtml}
        `;
        // Append Runtime Telemetry & 30-Day Activity Heatmap (v3.0.0)
        try {
          const tel = extStore
            ? (await chrome.runtime.sendMessage({ type: 'quizmaster_telemetry' }).catch(() => null))?.telemetry
            : (DB && typeof DB.getTelemetry === 'function' ? await DB.getTelemetry() : null);
          const heat = (DB && typeof DB.getActivityHeatmap === 'function') ? await DB.getActivityHeatmap(30) : null;
          if (tel || heat) {
            const extra = document.createElement('div');
            extra.style.marginTop = '10px';
            extra.style.display = 'grid';
            extra.style.gap = '8px';
            const telLine = tel
              ? `<div class="ai-note qm-mono" style="margin:0;">Telemetry IndexedDB v${tel.schemaVersion || 2} (${escapeHtml(tel.backend || 'idb')}): tổng ~${Number(tel.totalKB || 0).toFixed(1)} KB | Ghi chú: ${tel.stores?.notes?.count ?? Object.keys(userNotes).length} | Ảnh: ${tel.stores?.images?.count ?? 0} | Sao lưu: ${tel.stores?.snapshots?.count ?? 0}</div>`
              : '';
            const heatSvg = STUDY?.renderActivityHeatmapSVG && heat
              ? `<div style="overflow-x:auto;"><div style="font-size:12px; color:var(--text-muted); margin-bottom:4px;">Hoạt động 30 ngày (${heat.total || 0} lượt, chuỗi ${heat.streak || 0} ngày):</div>${STUDY.renderActivityHeatmapSVG(heat.map, 30)}</div>`
              : '';
            extra.innerHTML = telLine + heatSvg;
            healthBody.appendChild(extra);
          }
        } catch {}
      } catch (err) {
        healthBody.textContent = `Lỗi kiểm tra: ${err.message}`;
      }
    };

    const paintSnaps = async () => {
      try {
        const list = await listSnapshotsData();
        if (!list.length) {
          snapsBody.innerHTML = '<p class="qm-empty-note">Chưa có bản sao lưu nào. Bấm "Tạo bản sao lưu ngay" để lưu toàn bộ Kho và đáp án.</p>';
          return;
        }
        snapsBody.innerHTML = list.map(s => {
          const kb = s.sizeBytes ? `${(s.sizeBytes / 1024).toFixed(1)} KB` : '-';
          const hash = s.checksum ? String(s.checksum).slice(0, 12) : '-';
          const dt = s.createdAt ? new Date(s.createdAt).toLocaleString('vi-VN') : '-';
          return `
            <div class="qm-audit-item">
              <div class="qm-audit-meta">
                <b>${escapeHtml(s.label || s.id)}</b>
                <span class="qm-mono">${escapeHtml(dt)}</span>
                <span class="qm-mono">${escapeHtml(kb)}</span>
                <span class="qm-mono">SHA-256: ${escapeHtml(hash)}</span>
              </div>
              <div class="qm-audit-actions" style="display:flex; gap:6px;">
                <button type="button" class="btn btn-primary" data-hb-restore="${escapeHtml(s.id)}">Khôi phục</button>
                <button type="button" class="btn btn-outline" data-hb-del="${escapeHtml(s.id)}">Xóa</button>
              </div>
            </div>
          `;
        }).join('');
      } catch (err) {
        snapsBody.textContent = `Không đọc được danh sách sao lưu: ${err.message}`;
      }
    };

    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); handle.close(); } };
    backdrop.addEventListener('click', async e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) { handle.close(); return; }
      if (e.target.closest('[data-hb-check]')) { await paintHealth(); return; }
      if (e.target.closest('[data-hb-save]')) {
        const btn = e.target.closest('[data-hb-save]');
        btn.disabled = true;
        msgEl.textContent = 'Đang nén và tính mã băm SHA-256...';
        try {
          const snap = await createBackupSnapshot(labelInput?.value);
          if (labelInput) labelInput.value = '';
          msgEl.textContent = `Đã tạo bản sao lưu "${snap?.label || ''}" thành công.`;
          await paintSnaps();
          await paintHealth();
        } catch (err) {
          msgEl.textContent = `Lỗi sao lưu: ${err.message}`;
        } finally {
          btn.disabled = false;
        }
        return;
      }
      const rBtn = e.target.closest('[data-hb-restore]');
      if (rBtn) {
        if (!confirm('Khôi phục bản sao lưu này sẽ ghi đè dữ liệu Kho hiện tại trên máy này (sau khi kiểm chứng SHA-256). Tiếp tục?')) return;
        rBtn.disabled = true;
        msgEl.textContent = 'Đang kiểm chứng toàn vẹn SHA-256 và khôi phục...';
        try {
          await restoreBackupSnapshotById(rBtn.dataset.hbRestore);
          msgEl.textContent = 'Khôi phục thành công và toàn vẹn SHA-256 hợp lệ.';
          await paintHealth();
        } catch (err) {
          msgEl.textContent = `Lỗi khôi phục: ${err.message}`;
        } finally {
          rBtn.disabled = false;
        }
        return;
      }
      const dBtn = e.target.closest('[data-hb-del]');
      if (dBtn) {
        try {
          await deleteBackupSnapshotById(dBtn.dataset.hbDel);
          msgEl.textContent = 'Đã xóa bản sao lưu.';
          await paintSnaps();
          await paintHealth();
        } catch (err) {
          msgEl.textContent = `Lỗi xóa: ${err.message}`;
        }
        return;
      }
      if (e.target.closest('[data-hb-reset]')) {
        await resetLocalData();
        await paintHealth();
        await paintSnaps();
      }
    });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        if (activeHealthModal === handle) activeHealthModal = null;
      }
    };
    activeHealthModal = handle;
    paintHealth();
    paintSnaps();
  }

  function openFocusTriage(startIndex = 0) {
    if (!UI?.openTriageModal) return;
    if (currentView !== 'bank') setMode('raw');
    const filtered = getFilteredBank();
    const items = filtered.length ? filtered : activeBank();
    if (!items.length) {
      templateNote('Chưa có câu hỏi nào trong Kho để mở chế độ rà soát tập trung.');
      return;
    }
    UI.openTriageModal({
      items,
      startIndex,
      docs: syllabusDocs,
      getMeta: q => {
        const key = Q.keyOf(q);
        const draft = khoAnswer(q);
        const math = V ? V.verifyMath(q, draft?.value) : null;
        let citation = draft?.verify?.citation || null;
        if (!citation && AI?.searchSyllabus) {
          const hit = AI.searchSyllabus(q, { docs: syllabusDocs, topK: 1 });
          if (hit?.citations?.[0]) citation = hit.citations[0];
        }
        const evidenceParts = [];
        if (draft?.provenBy === 'math') evidenceParts.push(`Chứng minh 100% Đúng: ${draft.proofReason || 'Điểm %'}`);
        if (math) evidenceParts.push(`Công thức: ${math.formula} = ${math.display}`);
        if (draft?.verify?.reason) evidenceParts.push(`${draft.verify.citation ? `[${draft.verify.citation}] ` : ''}${draft.verify.reason}`);
        return {
          draft,
          state: khoState(q),
          topic: topicName(q),
          disputed: isDisputed(q),
          citation,
          evidenceText: evidenceParts.join(' | ')
        };
      },
      onPickChoice: async (q, optText) => {
        const key = Q.keyOf(q), cur = khoAnswer(q);
        if (cur?.locked) return;
        const isSingle = q.selectionMode === 'single';
        const prevChoices = Array.isArray(cur?.value?.choices) ? cur.value.choices : [];
        const nextChoices = isSingle
          ? [optText]
          : (prevChoices.includes(optText) ? prevChoices.filter(x => x !== optText) : [...prevChoices, optText]);
        const nextBase = cur ? stripVirtual(cur) : {};
        delete nextBase.verify;
        delete nextBase.provenBy;
        delete nextBase.proofReason;
        delete nextBase.lockedAt;
        await storeDraft(key, {
          ...nextBase,
          value: { choices: nextChoices },
          by: 'user',
          locked: false,
          at: new Date().toISOString()
        }, false);
      },
      onLock: async q => {
        const key = Q.keyOf(q), cur = khoAnswer(q);
        if (!cur?.value) {
          templateNote('Câu này chưa có đáp án để chốt. Chọn phương án hoặc bấm Hỏi AI (A).');
          return;
        }
        if (cur.locked) return;
        const wrongProof = findWrongProof(q, cur.value, cur);
        if (wrongProof && wrongProof.kind !== 'stale_proven_wrong' && !confirmOverrideWrong(wrongProof)) return;
        const base = stripVirtual(cur);
        if (base.verify && base.verify.verdict !== 'agree') delete base.verify;
        await storeDraft(key, {
          ...base,
          locked: true,
          lockedAt: new Date().toISOString(),
          ...(wrongProof ? { userVerified: true } : {})
        }, false);
        if (wrongProof) runDeductionRecompute({ silent: true }).catch(() => {});
      },
      onAsk: async q => {
        if (!AI) return;
        const key = Q.keyOf(q), eliminated = khoDeduction?.provenFalse?.[key] || [];
        try {
          const draft = await AI.ask(aiSettings, q, { eliminated, getImage: getImageForAI });
          await storeDraft(key, draft, false);
        } catch (err) {
          templateNote(`Lỗi AI: ${err.message}`);
        }
      },
      onVerify: async q => {
        if (!AI) return;
        const key = Q.keyOf(q), cur = khoAnswer(q);
        if (!cur) return;
        const eliminated = khoDeduction?.provenFalse?.[key] || [];
        try {
          const verify = await AI.verify(aiSettings, q, cur, { eliminated, getImage: getImageForAI });
          await storeDraft(key, { ...stripVirtual(cur), verify }, false);
        } catch (err) {
          templateNote(`Lỗi kiểm định: ${err.message}`);
        }
      },
      onClose: () => {
        renderBankExplorer();
      }
    });
  }

  function buildCommandPaletteItems(query) {
    const cmds = [
      { category: 'Điều hướng', title: 'Mở thanh tìm nhanh trong Kho câu hỏi', shortcut: 'Ctrl+F', subtitle: `${inventory.all.length} câu hỏi, gom & tô sáng ngay trên trang`, run: () => { if (currentView !== 'bank') setMode('raw'); quickFinder?.open(); } },
      { category: 'Điều hướng', title: 'Mở Kho câu hỏi', subtitle: `${inventory.all.length} câu hỏi`, run: () => setMode('raw') },
      { category: 'Điều hướng', title: 'Mở Rà soát tập trung (Focus Triage)', subtitle: 'Duyệt câu hỏi song song slide giáo trình với phím 1-4, L, J/K', run: () => openFocusTriage(0) },
      { category: 'Điều hướng', title: 'Mở Giáo trình học phần', subtitle: `${syllabusDocs.length} tài liệu`, run: () => { showSignalLab = false; setMode('docs'); } },
      { category: 'Điều hướng', title: 'Mở Trình chạy 3 Topic & Giám sát 3 màn hình Live', subtitle: 'Chạy song song #31, #34, #45 theo quy trình Tiếp tục luyện tập -> Điền cả bài theo Kho', run: () => setMode('runner') },
      { category: 'Điều hướng', title: 'Mở Phòng Lab: Mã đường, CRC, Huffman, Shannon', subtitle: 'Mô phỏng dạng sóng & máy tính công thức', run: () => { showSignalLab = true; setMode('docs'); } },
      { category: 'Điều hướng', title: 'Luyện tập cách quãng FSRS / SM-2', subtitle: 'Ưu tiên thẻ đến hạn ôn tập', run: () => { const s = document.getElementById('practice-study-mode'); if (s) s.value = 'fsrs'; setMode('practice'); } },
      { category: 'Điều hướng', title: 'Mở Sổ tay câu hay sai', subtitle: 'Ôn lại các câu thường sai hoặc quên', run: () => { const s = document.getElementById('practice-study-mode'); if (s) s.value = 'mistakes'; setMode('practice'); } },
      { category: 'Điều hướng', title: 'Thi thử mô phỏng learning2ne1 (10 câu / 5 phút)', subtitle: 'Mốc đạt 80%, xáo phương án & cột B', run: () => { const p = document.getElementById('exam-sim-preset'); if (p) p.value = 'lms'; setMode('exam'); } },
      { category: 'Điều hướng', title: 'Mở Chế độ trình chiếu lớp học (32px)', subtitle: 'Phóng chữ 32px, phím Space hiện đáp án, F toàn màn hình', run: () => openProjectorForKho() },
      { category: 'Công cụ', title: 'Tìm và gộp câu gần trùng lặp (Web Worker)', subtitle: 'Quét Jaccard 3-gram toàn Kho không đơ giao diện', run: () => openNearDuplicateModal() },
      { category: 'Công cụ', title: 'Thêm câu hỏi thủ công mới vào Kho', subtitle: 'Trình soạn câu hỏi Trắc nghiệm / Điền từ / Sắp xếp', run: () => openManualQuestionModal(null) },
      { category: 'Công cụ', title: 'Bật / tắt Làm mờ đáp án (Active Recall Blur)', subtitle: 'Di chuột vào thẻ để tự kiểm tra ghi nhớ', run: () => UI?.display?.toggleRecallBlur?.() },
      { category: 'Công cụ', title: 'Tùy chỉnh bản in A4 / A5 (Print Builder)', subtitle: 'Chọn 1 hoặc 2 cột, ẩn/hiện ảnh và giải thích', run: () => document.getElementById('kho-print-builder')?.click() },
      { category: 'Công cụ', title: 'Xem Thống kê độ phủ, 417-Tile & Kế hoạch thi', subtitle: 'Độ phủ chủ đề, đồng thuận AI, bản đồ 417 câu', run: () => openAnalyticsDashboard() },
      { category: 'Công cụ', title: 'Kiểm tra sức khỏe & Sao lưu 5 mốc (SHA-256)', subtitle: 'Supabase, Telemetry, bộ nhớ ảnh, khôi phục nhanh', run: () => openHealthBackupModal() },
      { category: 'Công cụ', title: 'Mở Hướng dẫn nhanh 4 bước (Onboarding)', run: () => UI?.openOnboardingModal?.() },
      { category: 'Công cụ', title: 'Xem Có gì mới trong QuizMaster v3.4.68', run: () => UI?.openChangelogModal?.('3.4.68') },
      { category: 'Công cụ', title: 'Thu gọn / mở rộng thanh bộ lọc bên trái', shortcut: '[', run: () => UI?.display?.toggleSidebar?.() },
      { category: 'Công cụ', title: 'Đổi giao diện Sáng / Tối / Giấy ấm', subtitle: `Hiện tại: ${UI?.theme?.label?.() || 'Sáng'}`, run: () => UI?.theme?.cycle?.() },
      { category: 'Công cụ', title: 'Đổi mật độ thẻ: Thoáng / Gọn', subtitle: `Hiện tại: ${UI?.display?.get?.().density === 'compact' ? 'Gọn' : 'Thoáng'}`, run: () => UI?.display?.setDensity?.(UI.display.get().density === 'compact' ? 'comfortable' : 'compact') },
      { category: 'Công cụ', title: khoCompactView ? 'Chuyển Kho sang dạng Thẻ chi tiết' : 'Chuyển Kho sang dạng Bảng gọn', subtitle: 'Compact Table View', run: () => document.getElementById('kho-view-toggle')?.click() },
      { category: 'Công cụ', title: 'Xuất Anki TSV (các câu đang lọc)', subtitle: 'Định dạng UTF-8 3 cột cho Anki', run: () => document.getElementById('kho-export-anki')?.click() },
      { category: 'Công cụ', title: 'Xuất Markdown ôn tập (kèm ảnh)', subtitle: 'Tệp .md kèm ảnh câu hỏi & đáp án', run: () => document.getElementById('kho-export-md')?.click() },
      { category: 'Công cụ', title: 'Nhập câu hỏi từ tệp Markdown (.md)', subtitle: 'Tự nhận diện câu hỏi, đáp án và ảnh minh họa', run: () => document.getElementById('kho-import-md')?.click() },
      { category: 'Công cụ', title: 'In phiếu ôn tập A4 (kèm đáp án)', subtitle: 'Mở bố cục in chuẩn A4', run: () => document.getElementById('kho-print-study')?.click() },
      { category: 'Công cụ', title: 'In đề tự luyện A4 (ẩn đáp án)', subtitle: 'Kèm bảng đáp án cuối trang', run: () => document.getElementById('kho-print-exam')?.click() },
      { category: 'Công cụ', title: 'Gợi ý lượt thi tiếp (SAT/ILP Probe)', subtitle: 'Xếp hạng câu cần ưu tiên chốt điểm %', run: () => { setMode('raw'); const det = document.getElementById('deduction-panel'); if (det) det.open = true; renderProbeRecommendations(); } },
      { category: 'Công cụ', title: 'Mở bảng phím tắt bàn phím', shortcut: '?', run: () => UI?.openShortcutsModal?.() }
    ];

    // Chủ đề
    const topics = new Map();
    for (const q of activeBank()) {
      const t = topicName(q);
      topics.set(t, (topics.get(t) || 0) + 1);
    }
    for (const [t, cnt] of topics.entries()) {
      cmds.push({
        category: 'Chủ đề',
        title: t,
        subtitle: `${cnt} câu hỏi trong Kho`,
        run: () => {
          setMode('raw');
          const sel = document.getElementById('bank-topic-filter');
          if (sel) { sel.value = t; filterBankCards(); }
        }
      });
    }

    // Giáo trình
    for (const doc of syllabusDocs) {
      cmds.push({
        category: 'Giáo trình',
        title: doc.title || doc.fileName || doc.id,
        subtitle: doc.pages ? `${doc.pages} trang` : 'Tài liệu tham chiếu',
        run: () => UI?.openSyllabusDrawer?.({ docs: syllabusDocs, citation: { docId: doc.id, docTitle: doc.title }, query: '' })
      });
    }

    // Tìm câu hỏi tức thì qua pre-indexed SearchIndex (#27)
    const trimmed = String(query || '').trim();
    const freshIdx = trimmed.length >= 2 ? getFreshSearchIndex() : null;
    if (trimmed.length >= 2 && freshIdx) {
      const hits = freshIdx.search(trimmed, { limit: 12 });
      for (const q of hits.items || []) {
        cmds.push({
          category: 'Câu hỏi',
          title: q.question.slice(0, 95) + (q.question.length > 95 ? '...' : ''),
          subtitle: `${typeLabels[Q.typeOf(q)] || q.type} | ${topicName(q)}`,
          preFiltered: true,
          run: () => {
            setMode('raw');
            const box = document.getElementById('bank-search-box');
            if (box) {
              box.value = q.questionId ? String(q.questionId) : q.question.slice(0, 56);
              document.getElementById('kho-status-filter').value = 'all';
              filterBankCards();
            }
          }
        });
      }
    }
    return cmds;
  }

  function jumpToQuestionKey(targetKey) {
    const q = inventory.all.find(x => Q.keyOf(x) === targetKey || String(x.questionId || '') === String(targetKey));
    if (!q) return false;
    setMode('raw');
    resetAllKhoFilters(false);
    const box = document.getElementById('bank-search-box');
    if (box) box.value = q.questionId ? String(q.questionId) : q.question.slice(0, 56);
    filterBankCards();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const qKey = Q.keyOf(q);
    const cardEl = [...document.querySelectorAll('#bank-items-grid .kho-card[data-key]')].find(el => el.dataset.key === qKey)
      || document.querySelector('#bank-items-grid .kho-card');
    if (cardEl && UI?.pulseTarget) UI.pulseTarget(cardEl);
    return true;
  }

  function openProjectorForKho() {
    if (!STUDY?.openProjectorModal) return;
    const items = currentView === 'bank' && getFilteredBank().length ? getFilteredBank() : activeBank();
    if (!items.length) { templateNote('Chưa có câu hỏi để trình chiếu.'); return; }
    STUDY.openProjectorModal({
      items,
      startIndex: 0,
      getAnswer: q => {
        const d = khoAnswer(q);
        return (d?.value && UI?.formatAnswerValue ? UI.formatAnswerValue(q, d.value) : '') || q.answer || 'Chưa có đáp án';
      }
    });
  }

  function openManualQuestionModal(existingQ = null) {
    const isEdit = !!existingQ;
    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', isEdit ? 'Sửa câu hỏi thủ công' : 'Thêm câu hỏi mới');
    const curType = existingQ ? Q.typeOf(existingQ) : 'multiplechoice';
    const curOpts = (existingQ?.options || []).join('\n');
    const curSteps = (existingQ?.sequenceItems || existingQ?.steps || []).join('\n');
    backdrop.innerHTML = `
      <div class="qm-modal qm-print-builder-modal">
        <header class="qm-modal-head">
          <div>
            <h3>${isEdit ? 'Chỉnh sửa câu hỏi trong Kho' : 'Thêm câu hỏi thủ công vào Kho'}</h3>
            <p class="qm-modal-sub">Hỗ trợ trắc nghiệm, điền từ và sắp xếp thứ tự. Tự động lưu cục bộ và đồng bộ nhóm.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body" style="display:grid; gap:10px;">
          <label>Dạng câu hỏi
            <select id="mq-type" class="filter-select">
              <option value="multiplechoice"${curType === 'multiplechoice' ? ' selected' : ''}>Trắc nghiệm (Multiple Choice)</option>
              <option value="fill"${curType === 'fill' ? ' selected' : ''}>Điền từ (Fill)</option>
              <option value="sequences"${curType === 'sequences' ? ' selected' : ''}>Sắp xếp (Sequences)</option>
            </select>
          </label>
          <label>Chủ đề / Learning Bit
            <input type="text" id="mq-topic" class="search-input" value="${escapeHtml(existingQ ? topicName(existingQ) : 'Chủ đề bổ sung')}">
          </label>
          <label>Nội dung câu hỏi
            <textarea id="mq-stem" class="search-input" rows="3" style="height:auto; padding:8px 10px;" placeholder="Nhập câu hỏi...">${escapeHtml(existingQ?.question || '')}</textarea>
          </label>
          <label>Các phương án / Các bước (mỗi dòng 1 mục, dùng cho Trắc nghiệm & Sắp xếp)
            <textarea id="mq-lines" class="search-input" rows="4" style="height:auto; padding:8px 10px;" placeholder="Phương án A\nPhương án B\nPhương án C\nPhương án D">${escapeHtml(curType === 'sequences' ? curSteps : curOpts)}</textarea>
          </label>
          <label>Đáp án chuẩn (tùy chọn)
            <input type="text" id="mq-answer" class="search-input" value="${escapeHtml(existingQ?.answer || '')}" placeholder="Nhập đáp án đúng hoặc để trống để AI giải">
          </label>
          <div class="qm-pb-actions">
            <button type="button" class="btn btn-outline" data-qm-close>Hủy</button>
            <button type="button" class="btn btn-primary" data-mq-save>${isEdit ? 'Lưu thay đổi' : 'Thêm vào Kho'}</button>
          </div>
        </div>
      </div>
    `;
    const close = () => { document.removeEventListener('keydown', onKey); backdrop.remove(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    backdrop.addEventListener('click', async e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) { close(); return; }
      if (!e.target.closest('[data-mq-save]')) return;
      const type = backdrop.querySelector('#mq-type').value;
      const topic = backdrop.querySelector('#mq-topic').value.trim();
      const stem = backdrop.querySelector('#mq-stem').value.trim();
      const lines = backdrop.querySelector('#mq-lines').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const ans = backdrop.querySelector('#mq-answer').value.trim();
      if (!stem) { templateNote('Cần nhập nội dung câu hỏi.'); return; }
      const item = {
        ...(existingQ || {}),
        question: stem,
        type,
        learningBit: topic || existingQ?.learningBit || 'Chủ đề bổ sung',
        sourceSite: existingQ?.sourceSite || 'manual',
        createdAt: existingQ?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      if (type === 'multiplechoice') {
        item.options = lines.length ? lines : (existingQ?.options || []);
        item.selectionMode = item.selectionMode || 'single';
      } else if (type === 'sequences') {
        item.sequenceItems = lines;
      } else if (type === 'fill') {
        item.blankCount = existingQ?.blankCount || 1;
      }
      if (ans) item.answer = ans;
      await mergeRawItems([item]);
      if (ans) {
        const key = Q.keyOf(item);
        const val = type === 'fill' ? { blanks: [ans] } : type === 'sequences' ? { order: lines.length ? lines : [ans] } : { choices: [ans] };
        await storeDraft(key, { value: val, by: 'user', locked: false, at: new Date().toISOString() }, false);
      }
      const editedKey = Q.keyOf(item);
      updateInventory();
      notifyLiveDataChange({ keys: [editedKey], broadcast: { rawItems: [item], forceFull: !isEdit } });
      applySurgicalBankUpdate([editedKey], { forceFull: !isEdit });
      templateNote(isEdit ? 'Đã cập nhật câu hỏi.' : 'Đã thêm câu hỏi thủ công mới vào Kho.');
      close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    backdrop.querySelector('#mq-stem')?.focus();
  }

  async function openNearDuplicateModal() {
    templateNote('Đang quét câu gần trùng lặp trên Web Worker...');
    const res = await runComputeWorker('findNearDuplicates', { questions: activeBank(), opts: { threshold: 0.85, maxPairs: 60 } });
    const pairs = res?.pairs || [];
    const byKey = new Map(activeBank().map(q => [Q.keyOf(q), q]));
    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Tìm và gộp câu gần trùng lặp');
    const rowsHtml = pairs.length
      ? pairs.map(p => {
          const qa = byKey.get(p.keyA), qb = byKey.get(p.keyB);
          if (!qa || !qb) return '';
          return `
            <div class="qm-audit-item" style="flex-direction:column; align-items:stretch; gap:6px;">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <span class="qm-mini-tag is-warn">Giống ${Math.round((p.similarity || 0) * 100)}%</span>
                <span class="ai-note" style="margin:0;">${escapeHtml(p.reason || '')}</span>
              </div>
              <div style="font-size:12.5px;"><b>A:</b> ${escapeHtml(qa.question.slice(0, 120))}</div>
              <div style="font-size:12.5px;"><b>B:</b> ${escapeHtml(qb.question.slice(0, 120))}</div>
              <div style="display:flex; gap:6px; justify-content:flex-end;">
                <button type="button" class="btn btn-outline" data-dedup-hide="${escapeHtml(p.keyB)}">Ẩn câu B (giữ A)</button>
                <button type="button" class="btn btn-outline" data-dedup-hide="${escapeHtml(p.keyA)}">Ẩn câu A (giữ B)</button>
              </div>
            </div>
          `;
        }).join('')
      : '<p class="qm-empty-note">Không phát hiện cặp câu gần trùng lặp nào (ngưỡng Jaccard >= 85%, bỏ qua cụm biến thể tham số).</p>';

    backdrop.innerHTML = `
      <div class="qm-modal qm-analytics-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Quét & Gộp câu gần trùng lặp (${pairs.length} cặp)</h3>
            <p class="qm-modal-sub">Tự động loại trừ các cụm biến thể đổi số liệu để tránh gộp nhầm bài tập khác số.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body"><div class="qm-audit-list">${rowsHtml}</div></div>
      </div>
    `;
    const close = () => { document.removeEventListener('keydown', onKey); backdrop.remove(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    backdrop.addEventListener('click', async e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) { close(); return; }
      const hideBtn = e.target.closest('[data-dedup-hide]');
      if (hideBtn) {
        await setDeleted([hideBtn.dataset.dedupHide], true);
        hideBtn.closest('.qm-audit-item')?.remove();
      }
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
  }

  function initProWorkbench() {
    if (!UI) return;
    const toolsMenu = document.getElementById('menu-tools');
    const closeTools = () => { if (toolsMenu) toolsMenu.open = false; };
    document.getElementById('btn-analytics')?.addEventListener('click', () => { closeTools(); openAnalyticsDashboard(); });
    document.getElementById('btn-health-backup')?.addEventListener('click', () => { closeTools(); openHealthBackupModal(); });
    document.getElementById('btn-header-triage')?.addEventListener('click', () => { closeTools(); openFocusTriage(0); });
    document.getElementById('btn-header-projector')?.addEventListener('click', () => { closeTools(); openProjectorForKho(); });
    document.getElementById('btn-header-shortcuts')?.addEventListener('click', () => { closeTools(); UI.openShortcutsModal(); });
    document.getElementById('btn-header-onboarding')?.addEventListener('click', () => { closeTools(); UI.openOnboardingModal?.(); });
    document.getElementById('btn-header-changelog')?.addEventListener('click', () => { closeTools(); UI.openChangelogModal?.('3.4.68'); });
    // Huy hiệu phiên bản: extension đọc từ manifest (bản đang thật sự chạy), web dùng bản dựng.
    const verBtn = document.getElementById('app-version');
    if (verBtn) {
      let ver = '3.4.68';
      try { if (extStore) ver = chrome.runtime.getManifest().version || ver; } catch {}
      verBtn.textContent = `v${ver}`;
      verBtn.title = `QuizMaster ${ver} (${extStore ? 'Extension' : 'Web'}). Bấm để xem Có gì mới.`;
      verBtn.addEventListener('click', () => UI.openChangelogModal?.('3.4.68'));
    }
    document.getElementById('kho-focus-triage')?.addEventListener('click', () => openFocusTriage(0));
    document.getElementById('kho-add-question')?.addEventListener('click', () => openManualQuestionModal(null));
    document.getElementById('kho-dedup-btn')?.addEventListener('click', () => openNearDuplicateModal());
    document.getElementById('kho-family-group-toggle')?.addEventListener('click', () => {
      familyGroupMode = !familyGroupMode;
      renderBankExplorer();
    });

    // Smart Views 1-click pills
    document.getElementById('kho-smart-views')?.addEventListener('click', e => {
      const pill = e.target.closest('[data-smart-view]');
      if (!pill) return;
      const sv = pill.dataset.smartView;
      if (sv === 'anomalies') {
        const famSel = document.getElementById('bank-family-filter');
        if (famSel) {
          famSel.value = famSel.value === 'anomalies' ? 'all' : 'anomalies';
          filterBankCards();
        }
        return;
      }
      const box = document.getElementById('bank-search-box');
      if (!box) return;
      const cur = box.value.trim();
      const re = new RegExp(`(^|\\s)${sv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'i');
      box.value = re.test(cur) ? cur.replace(re, ' ').replace(/\s+/g, ' ').trim() : (cur ? `${cur} ${sv}` : sv);
      filterBankCards();
    });

    const viewToggle = document.getElementById('kho-view-toggle');
    viewToggle?.addEventListener('click', () => {
      khoCompactView = !khoCompactView;
      try { localStorage.setItem('qm_kho_view', khoCompactView ? 'compact' : 'cards'); } catch {}
      renderBankExplorer();
    });

    const ioMenu = document.getElementById('kho-io-menu');
    const closeIo = () => { if (ioMenu) ioMenu.open = false; };
    document.getElementById('kho-export-docx')?.addEventListener('click', () => { closeIo(); exportDocx().catch(err => templateNote(`Lỗi xuất Word: ${err.message}`)); });
    document.getElementById('kho-export-anki')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length) { templateNote('Không có câu nào trong bộ lọc để xuất Anki.'); return; }
      UI.downloadAnkiTSV(items, aiDrafts, { topicNames, includeHeader: true });
      templateNote(`Đã xuất ${items.length} thẻ học Anki (TSV UTF-8).`);
    });
    document.getElementById('kho-export-notion')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length || !UI.exportNotionCSV) return templateNote('Không có câu nào để xuất Notion CSV.');
      downloadTextFile('\ufeff' + UI.exportNotionCSV(items, aiDrafts, { topicNames }), `quizmaster_notion_${todayKey()}.csv`, 'text/csv;charset=utf-8');
      templateNote(`Đã xuất ${items.length} câu ra Notion CSV.`);
    });
    document.getElementById('kho-export-quizlet')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length || !UI.exportQuizletText) return templateNote('Không có câu nào để xuất Quizlet.');
      downloadTextFile(UI.exportQuizletText(items, aiDrafts, { topicNames }), `quizmaster_quizlet_${todayKey()}.txt`);
      templateNote(`Đã xuất ${items.length} câu ra định dạng Quizlet TXT.`);
    });
    document.getElementById('kho-export-md')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length || !UI.exportMarkdownStudy) return templateNote('Không có câu nào để xuất Markdown.');
      const imgCount = items.reduce((acc, q) => acc + [...new Set([...(Array.isArray(q.images) ? q.images : []), q.imageUrl].filter(Boolean))].map(safeUrl).filter(Boolean).length, 0);
      downloadTextFile(UI.exportMarkdownStudy(items, aiDrafts, { topicNames, includeImages: true }), `quizmaster_on_tap_${todayKey()}.md`, 'text/markdown;charset=utf-8');
      templateNote(`Đã xuất ${items.length} câu${imgCount ? ` (kèm ${imgCount} ảnh)` : ''} ra tài liệu Markdown.`);
    });
    const mdFileInp = document.getElementById('kho-md-file');
    document.getElementById('kho-import-md')?.addEventListener('click', () => { closeIo(); mdFileInp?.click(); });
    mdFileInp?.addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        await importMarkdownQuestions(text, f.name);
      } catch (err) {
        templateNote(`Lỗi nhập Markdown: ${err.message}`);
      } finally {
        e.target.value = '';
      }
    });
    document.getElementById('kho-print-builder')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length) { templateNote('Không có câu nào trong bộ lọc để in.'); return; }
      if (UI.openPrintBuilderModal) UI.openPrintBuilderModal(items, aiDrafts, { topicNames });
      else UI.openPrintSheet(items, aiDrafts, { topicNames, hideAnswers: false });
    });
    document.getElementById('kho-print-study')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length) { templateNote('Không có câu nào trong bộ lọc để in.'); return; }
      UI.openPrintSheet(items, aiDrafts, { topicNames, hideAnswers: false });
    });
    document.getElementById('kho-print-exam')?.addEventListener('click', () => {
      closeIo();
      const items = getFilteredBank();
      if (!items.length) { templateNote('Không có câu nào trong bộ lọc để in.'); return; }
      UI.openPrintSheet(items, aiDrafts, { topicNames, hideAnswers: true, answerKeyAtEnd: true });
    });
    document.getElementById('kho-export-patch')?.addEventListener('click', () => {
      closeIo();
      if (!window.QuizSync?.exportDeltaPatch) return;
      const patch = QuizSync.exportDeltaPatch(null, {
        raw: Q.rawBankFrom(rawBank), bank: Q.bankFrom(questionBank), answers: aiDrafts, deleted: khoDeleted, bits: topicNames, docs: syllabusDocs, attempts: khoAttempts, meta: khoMeta
      });
      downloadTextFile(JSON.stringify(patch, null, 2), `quizmaster_delta_${todayKey()}.qmpatch.json`, 'application/json;charset=utf-8');
      templateNote('Đã xuất tệp bản vá Delta (.qmpatch.json).');
    });
    const patchFileInp = document.getElementById('kho-patch-file');
    document.getElementById('kho-import-patch')?.addEventListener('click', () => { closeIo(); patchFileInp?.click(); });
    patchFileInp?.addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try { await applyDeltaPatchFile(f); }
      catch (err) { templateNote(`Lỗi bản vá: ${err.message}`); }
      finally { e.target.value = ''; }
    });

    const grid = document.getElementById('bank-items-grid');
    if (grid) {
      matchHoverHandle = UI.wireMatchHover?.(grid) || null;
      tablePreviewHandle = UI.bindTablePreview?.(grid, key => {
        const q = renderedRaw.get(key);
        if (!q) return null;
        return { q, draft: khoAnswer(q) };
      }) || null;
    }

    commandPalette = UI.initCommandPalette(buildCommandPaletteItems);
    document.getElementById('btn-cmd-palette')?.addEventListener('click', () => commandPalette?.open());

    // Thứ tự câu đúng như đang vẽ (đã sắp xếp), dùng để biết một câu nằm ở trang nào.
    let finderPosMap = null; // thứ tự đã tính ở lần tìm gần nhất, tránh sắp xếp lại cả Kho mỗi lần chuyển kết quả
    const finderOrder = query => {
      sortBankQuestions(document.getElementById('bank-sort-order')?.value || 'newest');
      return sortForCompactTable(getFilteredBank(query === undefined ? {} : { query })).map(q => Q.keyOf(q));
    };
    quickFinder = UI.initQuickFinder?.({
      isEnabled: () => currentView === 'bank',
      getQuery: () => finderQuery || document.getElementById('bank-search-box')?.value || '',
      getTotalBank: () => activeBank().length,
      getMatchCount: () => finderHitKeys.length,
      onSearch: (query, f = {}) => {
        finderQuery = String(query || '').trim();
        finderHitQs = [];
        if (finderQuery) {
          const all = finderOrder('');
          const pos = new Map(all.map((k, i) => [k, i]));
          const hit = new Map(getFilteredBank({ query: finderQuery, scope: f.scope || 'all' }).map(q => [Q.keyOf(q), q]));
          finderHitKeys = all.filter(k => {
            const q = hit.get(k);
            if (!q) return false;
            if (f.type && f.type !== 'all' && Q.typeOf(q) !== f.type) return false;
            if (f.state && f.state !== 'all' && khoState(q) !== f.state) return false;
            return true;
          });
          finderPosMap = pos;
          finderHitQs = finderHitKeys.map(k => ({ q: hit.get(k), page: Math.floor(pos.get(k) / (bankPageSize || 20)) + 1 }));
          // Nhảy sẵn tới trang của kết quả đầu để chỉ phải vẽ lại một lần.
          if (finderHitQs.length) bankPage = finderHitQs[0].page;
        } else { finderHitKeys = []; finderPosMap = null; }
        renderBankExplorer({ animate: false });
        return finderHitKeys.length;
      },
      // Đoạn trích quanh chỗ khớp đầu tiên (đề, lựa chọn, bước, cột, đáp án) để xem trước mà không cần mở trang.
      getHitInfo: idx => {
        const rec = finderHitQs[idx];
        if (!rec) return null;
        const q = rec.q, terms = extractHighlightTerms(finderQuery);
        const fold = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
        const d = khoAnswer(q);
        const sources = [q.question, ...(q.options || []), ...(q.sequenceItems || q.steps || []), ...((q.matchData?.colA || []).map(x => x.text)), ...((q.matchData?.colB || []).map(x => x.text)), q.answer, d?.value && UI?.formatAnswerValue ? UI.formatAnswerValue(q, d.value) : ''].map(x => (typeof x === 'object' ? x?.text : x)).filter(Boolean).map(String);
        const want = fold(terms[0] || finderQuery);
        const src = sources.find(s => fold(s).includes(want)) || q.question || '';
        const at = Math.max(0, fold(src).indexOf(want));
        const from = Math.max(0, at - 28), to = Math.min(src.length, at + 90);
        const snippet = `${from > 0 ? '...' : ''}${src.slice(from, to)}${to < src.length ? '...' : ''}`;
        const st = khoState(q);
        return {
          id: q.questionId ? `#${q.questionId}` : '',
          type: typeLabels[Q.typeOf(q)] || '',
          state: st,
          stateLabel: { none: 'Chưa có', draft: 'Tạm', locked: 'Đã chốt' }[st] || '',
          page: rec.page,
          snippetHtml: formatQuestionStemHtml(snippet, terms)
        };
      },
      onNavigate: (matchIdx, navOpts = {}) => {
        const gridEl = document.getElementById('bank-items-grid');
        if (!gridEl) return;
        gridEl.querySelectorAll('.is-find-current').forEach(el => el.classList.remove('is-find-current'));
        const key = matchIdx >= 0 ? finderHitKeys[matchIdx] : '';
        if (!key) return;
        const pos = finderPosMap?.has(key) ? finderPosMap.get(key) : finderOrder('').indexOf(key);
        if (pos < 0) return;
        const targetPage = Math.floor(pos / (bankPageSize || 20)) + 1;
        if (targetPage !== bankPage) {
          bankPage = targetPage;
          renderBankExplorer({ animate: false });
        }
        const targetCard = [...gridEl.querySelectorAll('.kho-card[data-key], .qm-compact-row[data-key]')].find(el => el.dataset.key === key);
        if (targetCard) {
          targetCard.classList.add('is-find-current');
          if (navOpts.scroll !== false && typeof targetCard.scrollIntoView === 'function') {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
      },
      onClose: () => {
        document.querySelectorAll('#bank-items-grid .is-find-current').forEach(el => el.classList.remove('is-find-current'));
        if (finderQuery) {
          finderQuery = '';
          finderHitKeys = [];
          renderBankExplorer({ animate: false });
        }
      }
    }) || null;
    document.getElementById('btn-quick-find')?.addEventListener('click', () => {
      if (currentView !== 'bank') setMode('raw');
      quickFinder?.open();
    });

    keyboardReview = UI.initKeyboardReview({
      isEnabled: () => currentView === 'bank' && !document.querySelector('.qm-modal-backdrop'),
      onHelp: () => UI.openShortcutsModal()
    });
    document.getElementById('bank-items-grid')?.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const strip = e.target.closest?.('.kho-evidence-strip[data-open-syllabus]');
      if (!strip || e.target.closest('button')) return;
      e.preventDefault();
      const card = strip.closest('.kho-card');
      const q = card ? renderedRaw.get(card.dataset.key) : null;
      if (q) openSyllabusForQuestion(q);
    });
  }

  async function importMarkdownQuestions(mdText, fileName = 'markdown.md') {
    if (!UI?.parseMarkdownQuestions) throw new Error('Module phân tích Markdown chưa sẵn sàng.');
    if (window.QuizSync?.canEdit && syncApi?.read && !QuizSync.canEdit(syncApi.read(), khoMeta)) {
      throw new Error(khoMeta?.frozen ? 'Kho chuẩn đang được Chủ Kho đóng băng, không thể nhập câu hỏi.' : 'Chế độ Chỉ đọc (Viewer): không thể nhập câu hỏi.');
    }
    const parsed = UI.parseMarkdownQuestions(mdText, { keyOf: Q.keyOf });
    if (!parsed?.questions?.length) {
      throw new Error(`Không tìm thấy câu hỏi hợp lệ trong ${fileName}.`);
    }
    await mergeRawItems(parsed.questions);
    const touchedKeys = [];
    for (const [k, d] of Object.entries(parsed.drafts || {})) {
      touchedKeys.push(k);
      await storeDraft(k, d, false);
    }
    updateInventory();
    notifyLiveDataChange({ keys: touchedKeys, broadcast: { rawItems: parsed.questions, forceFull: true } });
    if (currentView !== 'bank') setMode('raw');
    else renderBankExplorer({ animate: false });
    const st = parsed.stats || {};
    templateNote(`Đã nhập ${st.total || parsed.questions.length} câu từ Markdown (${st.withImages || 0} câu có ảnh · ${st.totalImages || 0} ảnh · ${st.withAnswers || 0} đáp án).`);
    return parsed;
  }

  async function applyDeltaPatchFile(file) {
    if (!window.QuizSync?.applyDeltaPatch) throw new Error('Module đồng bộ chưa hỗ trợ Delta Patch.');
    const patch = JSON.parse(await file.text());
    const curState = {
      raw: Q.rawBankFrom(rawBank), bank: Q.bankFrom(questionBank), answers: aiDrafts, deleted: khoDeleted, bits: topicNames, docs: syllabusDocs, attempts: khoAttempts, meta: khoMeta
    };
    const res = QuizSync.applyDeltaPatch(patch, curState);
    if (res?.state) {
      const rawItems = Array.isArray(res.state.raw) ? res.state.raw : Object.values(res.state.raw || {});
      if (rawItems.length) await mergeRawItems(rawItems);
      if (res.state.answers) aiDrafts = { ...aiDrafts, ...res.state.answers };
      if (res.state.deleted) khoDeleted = { ...khoDeleted, ...res.state.deleted };
      if (res.state.bits) topicNames = { ...topicNames, ...res.state.bits };
      if (Array.isArray(res.state.docs)) syllabusDocs = res.state.docs;
      if (Array.isArray(res.state.attempts)) khoAttempts = filterCleanAttempts(res.state.attempts);
      if (res.state.meta) {
        khoMeta = window.QuizSync?.mergeMeta ? QuizSync.mergeMeta(khoMeta, res.state.meta) : res.state.meta;
        const freezeChk = document.getElementById('sync-freeze');
        if (freezeChk) freezeChk.checked = !!khoMeta?.frozen;
      }
      if (extStore) {
        await chrome.storage.local.set({
          [AI.ANSWERS_KEY]: aiDrafts,
          quizmaster_deleted: khoDeleted,
          quizmaster_bits: topicNames,
          quizmaster_docs: syllabusDocs,
          quizmaster_attempts: khoAttempts,
          ...(khoMeta ? { quizmaster_meta: khoMeta } : {})
        });
      } else {
        localStorage.setItem(AI.ANSWERS_KEY, JSON.stringify(aiDrafts));
        localStorage.setItem('quizmaster_deleted_app', JSON.stringify(khoDeleted));
        localStorage.setItem('quizmaster_bits', JSON.stringify(topicNames));
        localStorage.setItem('quizmaster_docs_app', JSON.stringify(syllabusDocs));
        localStorage.setItem('quizmaster_attempts_app', JSON.stringify(khoAttempts));
        if (khoMeta) localStorage.setItem('quizmaster_meta_app', JSON.stringify(khoMeta));
        scheduleWebSync();
      }
      updateDocsBadge();
      updateInventory();
      if (Array.isArray(res.state.attempts) && res.state.attempts.length) await runDeductionRecompute();
      renderBankExplorer();
      templateNote(`Đã áp dụng bản vá Delta: +${res.added || 0} mới, ${res.updated || 0} cập nhật, ${res.skipped || 0} bỏ qua.`);
    }
  }

  function initV3ShellEnhancements() {
    // 1. Header Course Switcher
    const courseSel = document.getElementById('header-course-select');
    if (courseSel) {
      let courses = [];
      try { courses = JSON.parse(localStorage.getItem('qm_courses') || '[]'); } catch {}
      if (!Array.isArray(courses) || !courses.length) courses = [{ id: 'ttdpt', name: 'Truyền thông đa phương tiện' }];
      const activeCourse = localStorage.getItem('qm_active_course') || courses[0].id;
      const paintCourses = selId => {
        courseSel.innerHTML = courses.map(c => `<option value="${escapeHtml(c.id)}"${c.id === selId ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('') +
          '<option value="__new__">+ Tạo học phần mới...</option>';
      };
      paintCourses(activeCourse);
      courseSel.addEventListener('change', () => {
        if (courseSel.value === '__new__') {
          const name = prompt('Nhập tên học phần mới:');
          if (name && name.trim()) {
            const id = 'course-' + Date.now().toString(36);
            courses.push({ id, name: name.trim() });
            try { localStorage.setItem('qm_courses', JSON.stringify(courses)); localStorage.setItem('qm_active_course', id); } catch {}
            paintCourses(id);
            templateNote(`Đã tạo học phần "${name.trim()}".`);
          } else {
            paintCourses(localStorage.getItem('qm_active_course') || courses[0].id);
          }
          return;
        }
        try { localStorage.setItem('qm_active_course', courseSel.value); } catch {}
      });
    }

    // 2. Docs Slide TOC, Reverse Linker & Text-Selection Search-in-Kho Popover
    document.getElementById('docs-toc-bar')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-toc-page]');
      if (!btn) return;
      document.getElementById(`doc-slide-p-${btn.dataset.tocPage}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('docs-related-qs')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-doc-jump-q]');
      if (btn) jumpToQuestionKey(btn.dataset.docJumpQ);
    });
    const selPop = document.getElementById('docs-sel-popover');
    let lastSelectedDocText = '';
    document.getElementById('docs-viewer-body')?.addEventListener('mouseup', () => {
      if (!selPop) return;
      const sel = window.getSelection?.();
      const txt = String(sel?.toString() || '').trim();
      if (txt.length >= 3 && txt.length <= 120) {
        lastSelectedDocText = txt;
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        selPop.style.top = `${Math.max(12, Math.round(rect.top - 40))}px`;
        selPop.style.left = `${Math.max(12, Math.min(window.innerWidth - 200, Math.round(rect.left)))}px`;
        selPop.hidden = false;
      } else {
        selPop.hidden = true;
      }
    });
    selPop?.addEventListener('click', () => {
      selPop.hidden = true;
      if (!lastSelectedDocText) return;
      setMode('raw');
      const box = document.getElementById('bank-search-box');
      if (box) { box.value = lastSelectedDocText; filterBankCards(); }
    });
    document.addEventListener('mousedown', e => {
      if (selPop && !selPop.hidden && e.target !== selPop) selPop.hidden = true;
    });

    // 3. Global Drag-and-Drop File Importer (.json, .qmpatch.json, .xlsx, .pdf, .txt, .md)
    const dropOverlay = document.getElementById('global-drop-overlay');
    let dragDepth = 0;
    window.addEventListener('dragenter', e => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepth++;
      if (dropOverlay) dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', e => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && dropOverlay) dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async e => {
      dragDepth = 0;
      if (dropOverlay) dropOverlay.hidden = true;
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) {
        if (/\.qmpatch\.json$/i.test(f.name)) {
          try { await applyDeltaPatchFile(f); } catch (err) { templateNote(`Lỗi nhập patch: ${err.message}`); }
        } else if (/\.xlsx$/i.test(f.name)) {
          await importTemplate({ target: { files: [f], value: '' } });
        } else if (/\.md$/i.test(f.name)) {
          const mdText = await f.text();
          const probe = UI?.parseMarkdownQuestions ? UI.parseMarkdownQuestions(mdText, { keyOf: Q.keyOf }) : null;
          if (probe?.questions?.length) {
            try { await importMarkdownQuestions(mdText, f.name); } catch (err) { templateNote(`Lỗi nhập Markdown: ${err.message}`); }
          } else {
            await handleSyllabusUpload({ target: { files: [f], value: '' } });
            setMode('docs');
          }
        } else if (/\.(pdf|txt)$/i.test(f.name)) {
          await handleSyllabusUpload({ target: { files: [f], value: '' } });
          setMode('docs');
        } else if (/\.json$/i.test(f.name)) {
          const text = await f.text();
          try {
            const parsed = JSON.parse(text);
            if (parsed?.format === 'quizmaster-delta-patch') {
              await applyDeltaPatchFile(f);
            } else {
              handleImportBank({ target: { files: [f], value: '' } });
            }
          } catch {
            handleImportBank({ target: { files: [f], value: '' } });
          }
        }
      }
    });

    // 4. Deep-Links (#q=ID, #join=CODE&role=viewer, #lookup=TEXT)
    const handleHashDeepLink = async () => {
      const hash = String(location.hash || '').replace(/^#/, '');
      if (!hash) return;
      const params = new URLSearchParams(hash);
      const qParam = params.get('q');
      const lookupParam = params.get('lookup');
      const joinParam = params.get('join');
      const roleParam = params.get('role');
      if (hash === 'runner' || params.get('tab') === 'runner') {
        setMode('runner');
      } else if (qParam) {
        jumpToQuestionKey(decodeURIComponent(qParam));
      } else if (lookupParam) {
        setMode('raw');
        resetAllKhoFilters(false);
        const box = document.getElementById('bank-search-box');
        if (box) { box.value = decodeURIComponent(lookupParam); filterBankCards(); }
      } else if (joinParam) {
        if (roleParam === 'viewer' && syncApi?.setViewerGroup) {
          await syncApi.setViewerGroup(joinParam);
        } else if (syncApi?.redeemJoinCode) {
          await syncApi.redeemJoinCode(params.get('u') ? location.href : joinParam);
        }
      }
    };
    window.addEventListener('hashchange', () => { handleHashDeepLink().catch(() => {}); });
    handleHashDeepLink().catch(() => {});

    // 5. One-time What's New (v3.4.68) check
    try {
      const seen = localStorage.getItem('qm_changelog_seen');
      if (seen && seen !== '3.4.68' && UI?.openChangelogModal) {
        // Show only for upgrading users who already used an earlier version
        UI.openChangelogModal('3.4.68');
      } else if (!seen) {
        localStorage.setItem('qm_changelog_seen', '3.4.68');
      }
    } catch {}
    initMotionLayer();
    initRunnerMonitorUI();
  }

  // =========================================================================
  // v3.4.0: 3-Topic Practice Runner & 3-Screen Live Monitor Controller
  // =========================================================================

  function canControlRunner() {
    return !!(extStore || runnerBridgeReady);
  }

  function showRunnerFeedback(text, tone = 'info', opts = {}) {
    const bar = document.getElementById('runner-feedback-bar');
    const txt = document.getElementById('runner-feedback-text');
    const reloadBtn = document.getElementById('runner-reload-ext');
    if (!bar || !txt) return;
    const msg = String(text || '').trim();
    if (!msg) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.className = `qm-runner-feedback${tone ? ' is-' + tone : ''}`;
    txt.textContent = msg;
    if (reloadBtn) {
      reloadBtn.hidden = !(opts.showReload && extStore && typeof chrome !== 'undefined' && typeof chrome.runtime?.reload === 'function');
    }
  }

  function sendRunnerMessage(payload) {
    if (extStore && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      return Promise.resolve()
        .then(() => chrome.runtime.sendMessage(payload))
        .then(res => {
          if (res === undefined || res === null) {
            const manifestVer = chrome.runtime?.getManifest?.()?.version || '';
            runnerSwStale = true;
            runnerSwVerified = false;
            return {
              ok: false,
              staleSw: true,
              error: `Tiện ích nền (Service Worker${manifestVer ? ' v' + manifestVer : ''}) đang chạy bản cũ nên chưa nhận lệnh 3 Topic. Bấm "Nạp lại Extension ngay" (hoặc Reload tiện ích trên chrome://extensions) rồi bấm lại.`
            };
          }
          if (res.ok) {
            runnerSwStale = false;
            runnerSwVerified = true;
          }
          return res;
        })
        .catch(err => {
          const msg = String(err?.message || err || '');
          const isStale = /message port closed|Receiving end does not exist|Extension context invalidated/i.test(msg);
          if (isStale) {
            runnerSwStale = true;
            runnerSwVerified = false;
          }
          return {
            ok: false,
            staleSw: isStale,
            error: isStale
              ? 'Service Worker của Extension chưa được nạp lại bản mới (v3.4.68). Hãy bấm "Nạp lại Extension ngay" hoặc bấm nút Reload trên chrome://extensions.'
              : msg
          };
        });
    }
    if (!runnerBridgeReady || typeof window === 'undefined' || !RUNNER) {
      return Promise.resolve({ ok: false, error: 'Chưa kết nối được với QuizMaster Extension.' });
    }
    return new Promise(resolve => {
      const reqId = `qm_run_${++runnerBridgeReqSeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        runnerBridgePending.delete(reqId);
        resolve({ ok: false, error: 'Hết thời gian chờ phản hồi từ QuizMaster Extension.' });
      }, 4500);
      runnerBridgePending.set(reqId, res => {
        clearTimeout(timer);
        if (!res) {
          resolve({ ok: false, staleSw: true, error: 'Extension không phản hồi lệnh 3 Topic. Hãy bấm Reload tiện ích trong chrome://extensions rồi tải lại trang này.' });
          return;
        }
        resolve(res);
      });
      try {
        window.postMessage({ source: RUNNER.WEB_SOURCE, reqId, payload }, window.location.origin);
      } catch (err) {
        clearTimeout(timer);
        runnerBridgePending.delete(reqId);
        resolve({ ok: false, error: String(err?.message || err) });
      }
    });
  }

  function computeLocalTopicCoverageMap() {
    const out = {};
    if (!RUNNER || !runnerState) return out;
    const allQs = inventory.all || [];
    for (const bitId of Object.keys(runnerState.topics || {})) {
      out[bitId] = RUNNER.computeTopicCoverage(allQs, aiDrafts, bitId, khoDeleted, Q.keyOf);
    }
    return out;
  }

  function computeLockoutsFromRawLog(logObj) {
    const out = {};
    if (!RUNNER || !runnerState) return out;
    const nowMs = Date.now();
    const cutoff = nowMs - 12 * 60 * 60 * 1000;
    for (const bitId of Object.keys(runnerState.topics || {})) {
      const tk = RUNNER.topicKeyFor(bitId, runnerState.host);
      const list = Array.isArray(logObj?.[tk]) ? logObj[tk] : [];
      const recent = list.filter(it => it && Number(it.ts) > cutoff && Number(it.ts) <= nowMs + 60000);
      const fails = recent.filter(it => !it.passed && Number(it.scorePct) < 80);
      const oldest = fails.length ? Math.min(...fails.map(f => Number(f.ts) || nowMs)) : null;
      const expiresAt = oldest ? oldest + 12 * 60 * 60 * 1000 : null;
      out[bitId] = {
        topicKey: tk,
        failCount: fails.length,
        remainingBudget: Math.max(0, 3 - fails.length),
        maxFails: 3,
        expiresAt,
        expiresInMs: expiresAt ? Math.max(0, expiresAt - nowMs) : 0,
        level: fails.length >= 2 ? 'danger' : fails.length >= 1 ? 'warn' : 'ok'
      };
    }
    return out;
  }

  async function refreshRunnerStateFromExt() {
    if (!RUNNER || !canControlRunner()) return;
    const res = await sendRunnerMessage({ type: 'quizmaster_runner_get_state' });
    if (res?.ok && res.state) {
      runnerSwVerified = true;
      runnerSwStale = false;
      runnerState = RUNNER.normalizeState(res.state);
      if (res.lockouts) runnerLockouts = res.lockouts;
      showRunnerFeedback('');
      renderRunnerMonitor();
    } else if (res?.staleSw) {
      showRunnerFeedback(res.error, 'warn', { showReload: true });
      renderRunnerMonitor();
    }
  }

  function updateRunnerHeaderBadge() {
    const badge = document.getElementById('header-runner-badge');
    if (!badge || !runnerState) return;
    const topics = Object.values(runnerState.topics || {});
    const openTabs = topics.filter(t => Number.isInteger(t.tabId)).length;
    const readyCount = topics.filter(t => t.phase === 'ready_review' || t.phase === 'submitting').length;
    badge.textContent = readyCount > 0 ? `${readyCount} sẵn` : `${openTabs}/${topics.length || 3}`;
  }

  function pingExtensionBridge() {
    if (extStore || typeof window === 'undefined' || !RUNNER) return false;
    try {
      const marker = document.documentElement?.dataset?.qmExtBridge || '';
      if (marker && !runnerBridgeReady) {
        runnerBridgeReady = true;
        runnerBridgeVersion = marker === 'ready' ? '' : marker;
      }
      window.postMessage({ source: RUNNER.WEB_SOURCE, type: 'ping' }, window.location.origin);
    } catch {}
    return runnerBridgeReady;
  }

  function isWebTabOpen(bitId) {
    const win = webOpenedWindows.get(String(bitId));
    if (!win) return false;
    try {
      if (win.closed) {
        webOpenedWindows.delete(String(bitId));
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function openWebTopicWindow(bitId, opts = {}) {
    if (!RUNNER || !runnerState) return { opened: false, blocked: false };
    const key = String(bitId);
    const topic = runnerState.topics?.[key];
    if (!topic) return { opened: false, blocked: false };
    const url = RUNNER.topicPracticeUrl(topic, runnerState.host);
    const winName = opts.tileRect ? `qm_win_${key}` : `qm_topic_${key}`;
    const existing = webOpenedWindows.get(key);

    if (opts.focusOnly && existing && !existing.closed) {
      try { existing.focus(); } catch {}
      return { opened: true, reused: true, blocked: false };
    }

    let features = '';
    if (opts.tileRect) {
      const r = opts.tileRect;
      features = `popup=yes,resizable=yes,scrollbars=yes,left=${Math.round(r.left)},top=${Math.round(r.top)},width=${Math.round(r.width)},height=${Math.round(r.height)}`;
    }
    let win = null;
    try {
      win = features ? window.open(url, winName, features) : window.open(url, winName);
    } catch {
      win = null;
    }
    if (!win) return { opened: false, blocked: true };
    webOpenedWindows.set(key, win);
    if (opts.focus) { try { win.focus(); } catch {} }
    topic.tabId = 9000 + Number(key || 0);
    topic.url = url;
    topic.pageKind = 'practice';
    topic.paused = false;
    topic.phase = 'opening';
    topic.statusText = opts.tileRect
      ? 'Đang mở cửa sổ song song trên trình duyệt · Làm bài trên learning2ne1.com'
      : 'Đang mở tab trên trình duyệt · Làm bài & tra nhanh đáp án bên dưới';
    topic.lastUpdatedAt = new Date().toISOString();
    topic.logs = RUNNER.appendTopicLog(topic.logs, opts.tileRect ? `Mở cửa sổ song song #${key}` : `Mở tab trình duyệt #${key}`, 'info');
    return { opened: true, blocked: false };
  }

  function renderWebTopicHitsHtml(bitId, query = '') {
    if (!RUNNER) return '';
    const qNorm = Q.fold(String(query || '').trim());
    const topicQs = (inventory.all || []).filter(q => RUNNER.bitIdOfQuestion(q) === String(bitId));
    let matched = topicQs;
    if (qNorm) {
      matched = topicQs.filter(q => {
        if (Q.matches(q, query)) return true;
        const ans = khoAnswer(q);
        const prev = ans?.value ? formatRunnerWebAnswer(q, ans.value) : '';
        return prev && Q.fold(prev).includes(qNorm);
      });
    } else {
      // Show unlocked / draft questions first so the user focuses on collecting answers
      matched = [...topicQs].sort((a, b) => {
        const la = khoAnswer(a)?.locked ? 1 : 0;
        const lb = khoAnswer(b)?.locked ? 1 : 0;
        return la - lb;
      });
    }
    const slice = matched.slice(0, 12);
    if (!slice.length) {
      return '<li class="qm-web-hit-row"><span class="qm-web-hit-stem">Không tìm thấy câu khớp trong chủ đề này.</span></li>';
    }
    return slice.map(q => {
      const ans = khoAnswer(q);
      const isLocked = !!ans?.locked;
      const ansText = ans?.value ? formatRunnerWebAnswer(q, ans.value) : 'Chưa có đáp án trong Kho';
      const tier = isLocked ? 'green' : ans?.value ? 'amber' : 'none';
      return `<li class="qm-web-hit-row${isLocked ? ' is-locked' : ''}">
        <div class="qm-web-hit-head">
          <span><span class="qm-conf-dot is-${tier}" aria-hidden="true"></span> ${q.questionId ? `#${escapeHtml(q.questionId)}` : 'Câu'} · ${escapeHtml(typeLabels[q.type] || q.type || '')}</span>
          <span>${isLocked ? 'Đã chốt' : ans?.value ? 'Đáp án tạm' : 'Chưa có'}</span>
        </div>
        <div class="qm-web-hit-stem">${escapeHtml(Q.clean(q.question || '').slice(0, 140))}</div>
        <div class="qm-web-hit-ans">${escapeHtml(ansText)}</div>
      </li>`;
    }).join('');
  }

  function formatRunnerWebAnswer(q, val) {
    if (!val) return '';
    if (V?.formatAnswerPreview) return String(V.formatAnswerPreview(q, val) || '').slice(0, 160);
    if (Array.isArray(val.choices)) return val.choices.join(' | ').slice(0, 160);
    if (Array.isArray(val.order)) return val.order.join(' -> ').slice(0, 160);
    if (Array.isArray(val.blanks)) return val.blanks.join(' | ').slice(0, 160);
    if (Array.isArray(val.pairs)) return val.pairs.map(p => `${p.a}-${p.b}`).join(', ').slice(0, 160);
    return '';
  }

  function tickRunnerAdvanceCountdowns() {
    if (!runnerState || !runnerSection || runnerSection.classList.contains('hidden')) return;
    if (!canControlRunner()) {
      let changed = false;
      for (const topic of Object.values(runnerState.topics || {})) {
        if (Number.isInteger(topic.tabId) && !isWebTabOpen(topic.bitId)) {
          topic.tabId = null;
          topic.phase = 'idle';
          topic.statusText = 'Tab trình duyệt đã đóng';
          changed = true;
        }
      }
      if (changed) renderRunnerMonitor();
      return;
    }
    const nowMs = Date.now();
    for (const topic of Object.values(runnerState.topics || {})) {
      const el = runnerSection.querySelector(`[data-runner-status="${topic.bitId}"]`);
      if (!el) continue;
      if (topic.phase === 'submitting' && topic.nextSubmitAt) {
        const rem = Math.max(0, Math.ceil((topic.nextSubmitAt - nowMs) / 1000));
        const filled = topic.summary?.filled ?? topic.fillProgress?.done ?? 0;
        const total = topic.summary?.total || topic.fillProgress?.total || 10;
        el.textContent = rem > 0
          ? `Đã điền ${filled}/${total} · Tự nộp bài sau ${rem}s...`
          : 'Đang tự bấm Nộp bài...';
      } else if (topic.phase === 'advancing' && topic.nextAdvanceAt) {
        const rem = Math.max(0, Math.ceil((topic.nextAdvanceAt - nowMs) / 1000));
        el.textContent = rem > 0
          ? `Đạt ${topic.lastScorePct ?? '?'}% · Bấm Tiếp tục luyện tập sau ${rem}s...`
          : 'Đang bấm Tiếp tục luyện tập...';
      }
    }
  }

  function getTopicUnprovenQueue(bitId, pinnedKey = '') {
    const bid = String(bitId || '').trim();
    if (!bid || !RUNNER) return [];
    const items = [];
    for (const q of activeBank()) {
      if (RUNNER.bitIdOfQuestion(q) !== bid) continue;
      const key = Q.keyOf(q);
      const ans = khoAnswer(q);
      const isProven = Boolean(ans?.locked || khoDeduction?.provenTrue?.[key]);
      if (isProven) continue;
      const wrongs = khoDeduction?.provenFalse?.[key] || [];
      const qType = Q.typeOf(q);
      const isSingleMc = qType === 'multiplechoice' && q.selectionMode !== 'multiple' && Array.isArray(q.options) && q.options.length > 0;
      const totalOpts = isSingleMc ? q.options.length : 0;
      const elimCount = wrongs.length;
      const remOpts = isSingleMc ? Math.max(1, totalOpts - elimCount) : 99;
      const wrongFlag = isProvenWrong(q);
      const pinned = Boolean(pinnedKey && key === pinnedKey);
      items.push({
        key,
        idLabel: q.questionId ? `#${q.questionId}` : '',
        typeLabel: ({ multiplechoice: 'Trắc nghiệm', match: 'Nối cột', sequences: 'Sắp xếp', fill: 'Điền từ' })[qType] || qType,
        stem: Q.clean(q.question || '').slice(0, 88),
        elimCount,
        totalOpts,
        remOpts,
        wrongFlag,
        pinned,
        statusChip: isSingleMc && elimCount > 0
          ? `Loại ${elimCount}/${totalOpts} PA`
          : wrongFlag
            ? 'Câu sai'
            : ans?.value
              ? 'Đáp án tạm'
              : 'Chưa có đáp án'
      });
    }
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.remOpts !== b.remOpts) return a.remOpts - b.remOpts;
      if (a.wrongFlag !== b.wrongFlag) return a.wrongFlag ? -1 : 1;
      return b.elimCount - a.elimCount;
    });
    return items;
  }

  function formatLockoutShort(lo, topicPhase = '', earlyGuardOn = false) {
    if (topicPhase === 'lms_locked') return 'LMS đã khóa';
    const fails = Number(lo?.failCount) || 0;
    if (!earlyGuardOn) {
      return fails > 0 ? `<20% liên tiếp: ${fails}/3` : 'Mở bình thường';
    }
    if (fails >= 2) return `Dừng sớm ${fails}/3`;
    if (fails === 1) return `Cảnh báo 1/3`;
    return 'An toàn 0/3';
  }

  function renderRunnerMonitor() {
    if (!RUNNER || !runnerState) return;
    updateRunnerHeaderBadge();
    const grid = document.getElementById('runner-screens-grid');
    if (!grid) return;

    const connected = canControlRunner();
    const connPill = document.getElementById('runner-conn-pill');
    if (connPill) {
      if (connected && runnerSwStale) {
        connPill.className = 'qm-runner-conn-pill is-disconnected';
        connPill.textContent = 'Extension đang chạy bản nền cũ · Cần nạp lại';
      } else if (connected) {
        connPill.className = 'qm-runner-conn-pill is-connected';
        connPill.textContent = extStore
          ? (runnerSwVerified ? 'Extension v3.4.68 · Tự động đầy đủ' : 'Extension trực tiếp · Đang kiểm tra...')
          : `Vercel ↔ Extension${runnerBridgeVersion ? ' v' + runnerBridgeVersion : ''} · Tự động đầy đủ`;
      } else {
        connPill.className = 'qm-runner-conn-pill is-connected';
        connPill.textContent = 'Chế độ Web trực tiếp · Mở 3 tab & Tra nhanh';
      }
    }
    const extNotice = document.getElementById('runner-ext-notice');
    if (extNotice) extNotice.hidden = connected;

    const hostEl = document.getElementById('runner-host-select');
    if (hostEl && document.activeElement !== hostEl) hostEl.value = runnerState.host;
    const autoSubEl = document.getElementById('runner-auto-submit');
    if (autoSubEl) autoSubEl.checked = runnerState.autoSubmit === true;
    const autoSubWrap = document.getElementById('runner-autosubmit-wrap');
    if (autoSubWrap) autoSubWrap.classList.toggle('is-on', runnerState.autoSubmit === true);
    const subDelayEl = document.getElementById('runner-submit-delay');
    if (subDelayEl && document.activeElement !== subDelayEl) subDelayEl.value = String(runnerState.autoSubmitDelaySec || 3);
    const probeEl = document.getElementById('runner-probe-mode');
    if (probeEl) probeEl.checked = runnerState.probeMode === true;
    const autoAdvEl = document.getElementById('runner-auto-advance');
    if (autoAdvEl) autoAdvEl.checked = runnerState.autoAdvanceAfterScore !== false;
    const delayEl = document.getElementById('runner-delay-sec');
    if (delayEl && document.activeElement !== delayEl) delayEl.value = String(runnerState.autoNextDelaySec || 3);
    const guardEl = document.getElementById('runner-guard-lockout');
    if (guardEl) guardEl.checked = runnerState.pauseOnLockoutDanger === true;
    const pause100El = document.getElementById('runner-pause-100');
    if (pause100El) pause100El.checked = runnerState.pauseWhenAllLocked !== false;

    const startBtn = document.getElementById('runner-start-all');
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = runnerState.active ? 'Đang chạy · Mở/Kiểm tra 3 Topic' : 'Bắt đầu chạy 3 Topic';
    }
    const stopBtn = document.getElementById('runner-stop-all');
    if (stopBtn) stopBtn.disabled = false;
    const fillAllBtn = document.getElementById('runner-fill-all');
    if (fillAllBtn) fillAllBtn.disabled = false;
    const tileBtn = document.getElementById('runner-tile-windows');
    if (tileBtn) tileBtn.disabled = false;

    const covMap = computeLocalTopicCoverageMap();
    const topics = Object.values(runnerState.topics || {});
    const openTabs = topics.filter(t => Number.isInteger(t.tabId)).length;
    const readyCount = topics.filter(t => t.phase === 'ready_review' || t.phase === 'submitting').length;
    const totalRounds = topics.reduce((s, t) => s + (Number(t.roundsCompleted) || 0), 0);
    const totalNewlyLocked = topics.reduce((s, t) => s + (Number(t.totalNewlyLocked) || 0), 0);
    const totalCovLocked = Object.values(covMap).reduce((s, c) => s + (c.locked || 0), 0);
    const totalCovAll = Object.values(covMap).reduce((s, c) => s + (c.total || 0), 0);
    const totalCovPct = totalCovAll > 0 ? Math.round((totalCovLocked / totalCovAll) * 100) : 0;

    const kpiTabs = document.getElementById('runner-kpi-tabs');
    if (kpiTabs) kpiTabs.textContent = `${openTabs}/${topics.length}`;
    const kpiReady = document.getElementById('runner-kpi-ready');
    if (kpiReady) kpiReady.textContent = String(readyCount);
    const kpiRounds = document.getElementById('runner-kpi-rounds');
    if (kpiRounds) kpiRounds.textContent = String(totalRounds);
    const kpiLocked = document.getElementById('runner-kpi-locked');
    if (kpiLocked) kpiLocked.textContent = `+${totalNewlyLocked}`;
    const kpiCov = document.getElementById('runner-kpi-cov');
    if (kpiCov) kpiCov.textContent = `${totalCovLocked}/${totalCovAll} (${totalCovPct}%)`;

    // Preserve scroll positions of each topic monitor body before re-render
    const savedScrolls = new Map();
    grid.querySelectorAll('.qm-topic-monitor-body[data-scroll-bit]').forEach(el => {
      savedScrolls.set(el.dataset.scrollBit, el.scrollTop);
    });
    grid.querySelectorAll('.qm-topic-log-details[data-log-bit]').forEach(el => {
      if (el.open) openRunnerLogs.add(el.dataset.logBit);
      else openRunnerLogs.delete(el.dataset.logBit);
    });
    const openRunnerQueues = new Set();
    grid.querySelectorAll('.qm-topic-hunt-details[data-hunt-bit]').forEach(el => {
      if (el.open) openRunnerQueues.add(el.dataset.huntBit);
    });

    const html = topics.map(topic => {
      const bitId = topic.bitId;
      const meta = RUNNER.PHASE_META[topic.phase] || RUNNER.PHASE_META.idle;
      const cov = covMap[bitId] || { total: 0, locked: 0, draft: 0, missing: 0, pctLocked: 0 };
      const lo = runnerLockouts[bitId] || { failCount: 0, level: 'ok' };
      const isOpenTab = Number.isInteger(topic.tabId);
      const isReady = topic.phase === 'ready_review';
      const isPaused = !!topic.paused || topic.phase === 'paused' || topic.phase === 'locked_guard' || topic.phase === 'lms_locked';
      const earlyGuardOn = runnerState.pauseOnLockoutDanger === true;
      const loClass = topic.phase === 'lms_locked'
        ? ' is-danger'
        : earlyGuardOn
          ? (lo.level === 'danger' ? ' is-danger' : lo.level === 'warn' ? ' is-warn' : '')
          : (lo.failCount > 0 ? ' is-warn' : '');
      const sum = topic.summary || RUNNER.summarizeQuestions(topic.questions || []);
      const questions = Array.isArray(topic.questions) ? topic.questions : [];
      const history = Array.isArray(topic.scoreHistory) ? topic.scoreHistory.slice(-8) : [];
      const logs = Array.isArray(topic.logs) ? topic.logs.slice().reverse() : [];

      const primaryBtnLabel = isReady
        ? 'Mở tab để Nộp bài ↗'
        : isOpenTab ? 'Xem tab ↗' : 'Mở & chạy';
      const primaryBtnAction = isOpenTab ? 'focus_tab' : 'start_one';
      const primaryBtnCls = isReady ? 'btn qm-runner-submit-cta' : 'btn btn-primary';

      let screenContent = '';
      if (questions.length > 0 && topic.pageKind === 'practice') {
        const rowsHtml = questions.map(q => {
          const tier = q.tier || 'none';
          const ansText = q.filledPreview || q.khoPreview || 'Chưa có đáp án trong Kho';
          return `<li class="qm-topic-q-row${q.filled ? ' is-filled' : ''}${tier === 'red' ? ' is-red' : ''}">
            <div class="qm-topic-q-top">
              <span class="qm-topic-q-num"><span class="qm-conf-dot is-${escapeHtml(tier)}" aria-hidden="true"></span>Câu ${q.index}${q.questionId ? ` · #${escapeHtml(q.questionId)}` : ''}</span>
              <span class="qm-topic-q-tier">${escapeHtml(q.tierLabel || '')}${q.tierDetail ? ` (${escapeHtml(q.tierDetail)})` : ''}</span>
            </div>
            <div class="qm-topic-q-stem">${escapeHtml(q.stem || '')}</div>
            <div class="qm-topic-q-ans">
              <span class="qm-topic-q-ans-val" title="${escapeHtml(ansText)}">${escapeHtml(ansText)}</span>
              <span class="qm-topic-q-state ${q.filled ? 'is-done' : 'is-empty'}">${q.filled ? 'Đã điền' : 'Chưa điền'}</span>
            </div>
          </li>`;
        }).join('');
        screenContent = `
          <div class="qm-topic-conf-strip">
            <span class="qm-topic-conf-chips">
              <span class="qm-conf-chip" title="Đã chứng minh / Đã chốt"><span class="qm-conf-dot is-green"></span>${sum.green}</span>
              <span class="qm-conf-chip" title="Đồng thuận AI"><span class="qm-conf-dot is-blue"></span>${sum.blue}</span>
              <span class="qm-conf-chip" title="Đáp án tạm"><span class="qm-conf-dot is-amber"></span>${sum.amber}</span>
              <span class="qm-conf-chip" title="Cần kiểm tra"><span class="qm-conf-dot is-red"></span>${sum.red}</span>
              <span class="qm-conf-chip" title="Chưa có đáp án"><span class="qm-conf-dot is-none"></span>${sum.none}</span>
            </span>
            <span>Điền <b>${sum.filled}/${sum.total}</b> · Chắc <b>≥${sum.safeScoreEst}%</b></span>
          </div>
          <ol class="qm-topic-q-list">${rowsHtml}</ol>`;
      } else if (topic.phase === 'scored' || topic.phase === 'advancing') {
        const lastPct = topic.lastScorePct !== null ? `${topic.lastScorePct}%` : '--';
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>Kết quả lượt gần nhất: ${escapeHtml(lastPct)}${topic.lastCorrect !== null ? ` (${topic.lastCorrect}/${topic.lastTotal})` : ''}</strong>
          <span>Chốt mới lượt này: +${topic.lastNewlyLocked || 0} câu · Loại trừ sai: +${topic.lastNewlyWrong || 0}</span>
          <span>${topic.phase === 'advancing' ? 'Đang tự bấm Tiếp tục luyện tập để sang đề mới...' : 'Bấm "Tiếp tục LT" để mở lượt tiếp theo.'}</span>
        </div>`;
      } else if (topic.phase === 'login_required') {
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>Phiên đăng nhập LMS đã hết hạn</strong>
          <span>Hãy bấm "Xem tab" để đăng nhập lại learning2ne1.com rồi bấm "Chạy tiếp".</span>
        </div>`;
      } else if (topic.phase === 'lms_locked') {
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>Hệ thống learning2ne1.com đang khóa chủ đề này</strong>
          <span>${escapeHtml(topic.pauseReason || 'Trang luyện tập thông báo chủ đề đang bị khóa. Các chủ đề còn lại vẫn chạy bình thường.')}</span>
        </div>`;
      } else if (topic.phase === 'locked_guard') {
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>Đã tự dừng bảo vệ khóa 12 giờ</strong>
          <span>${escapeHtml(topic.pauseReason || 'Chủ đề đã dưới 20% >= 2/3 lượt liên tiếp.')}</span>
        </div>`;
      } else if (topic.phase === 'completed') {
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>Đã chốt 100% đáp án chủ đề này</strong>
          <span>${cov.locked}/${cov.total} câu đã được chứng minh và chốt trong Kho.</span>
        </div>`;
      } else if (!connected) {
        const curQ = webTopicQueries[bitId] || '';
        screenContent = `<div class="qm-web-topic-lookup">
          <input type="search" class="qm-web-topic-search" data-web-topic-search="${escapeHtml(bitId)}" value="${escapeHtml(curQ)}" placeholder="Tra nhanh đáp án #${escapeHtml(bitId)} (${cov.total || topic.poolSize} câu)..." autocomplete="off">
          <ul class="qm-web-topic-hits" data-web-topic-hits="${escapeHtml(bitId)}">${renderWebTopicHitsHtml(bitId, curQ)}</ul>
        </div>`;
      } else {
        screenContent = `<div class="qm-topic-empty-screen">
          <strong>${isOpenTab ? 'Đang chờ tải đề luyện tập...' : 'Màn hình theo dõi chưa mở tab'}</strong>
          <span>Bấm "${isOpenTab ? 'Tiếp tục LT' : 'Bắt đầu chạy 3 Topic'}" để mở đề, tự chạy Điền cả bài theo Kho và hiển thị trực tiếp 10 câu tại đây.</span>
        </div>`;
      }

      const historyHtml = history.length
        ? `<div class="qm-topic-score-history">${history.map(h => {
          const pass = Number(h.pct) >= 80;
          return `<span class="qm-score-chip ${pass ? 'is-pass' : 'is-fail'}" title="Chốt +${h.newlyLocked || 0}, loại trừ +${h.newlyWrong || 0}">${escapeHtml(String(h.pct ?? '?'))}%</span>`;
        }).join('')}</div>`
        : '';

      const logsHtml = logs.length
        ? logs.map(ev => `<li class="tone-${escapeHtml(ev.tone || 'info')}"><b>${escapeHtml(ev.time)}</b> · ${escapeHtml(ev.text)}</li>`).join('')
        : '<li>Chưa có nhật ký phiên này.</li>';

      const pinnedKey = String(topic.targetQuestionKey || '');
      const huntQueue = getTopicUnprovenQueue(bitId, pinnedKey);
      const pinnedItem = pinnedKey ? huntQueue.find(x => x.key === pinnedKey) : null;
      const pinnedBarHtml = pinnedKey
        ? `<div class="qm-topic-pinned-bar">
            <span class="qm-pinned-text" title="${escapeHtml(pinnedItem?.stem || pinnedKey)}"><b>Đang ghim dò:</b> ${escapeHtml(pinnedItem ? `${pinnedItem.idLabel} ${pinnedItem.stem}` : pinnedKey.split(':').pop())}</span>
            <button type="button" class="qm-hunt-pin-btn is-unpin" data-runner-action="unpin_question" data-bit-id="${escapeHtml(bitId)}">Bỏ ghim</button>
          </div>`
        : '';
      const huntQueueHtml = huntQueue.length
        ? huntQueue.slice(0, 30).map(item => `<li class="qm-hunt-item${item.pinned ? ' is-pinned' : ''}">
            <div class="qm-hunt-main">
              <span class="qm-hunt-meta">${escapeHtml(item.idLabel)} · ${escapeHtml(item.typeLabel)} · <b>${escapeHtml(item.statusChip)}</b></span>
              <span class="qm-hunt-stem">${escapeHtml(item.stem || '(Câu hỏi hình ảnh)')}</span>
            </div>
            <button type="button" class="qm-hunt-pin-btn${item.pinned ? ' is-unpin' : ''}" data-runner-action="${item.pinned ? 'unpin_question' : 'pin_question'}" data-bit-id="${escapeHtml(bitId)}" data-question-key="${escapeHtml(item.key)}" title="${item.pinned ? 'Bỏ ghim câu này' : 'Ưu tiên dò cách ly 2 neo + 1 thử ngay khi câu này xuất hiện trên đề'}">${item.pinned ? 'Bỏ ghim' : 'Ghim dò'}</button>
          </li>`).join('')
        : '<li class="qm-hunt-empty">Chủ đề này đã chốt hết câu hỏi hiện có trong Kho!</li>';

      return `<article class="qm-topic-screen tone-${escapeHtml(meta.tone)}" data-bit-id="${escapeHtml(bitId)}">
        <header class="qm-topic-screen-head">
          <div class="qm-topic-screen-title-row">
            <div class="qm-topic-screen-name">
              <span class="qm-topic-bit-tag">#${escapeHtml(bitId)}</span>
              <h3 title="${escapeHtml(topic.title)}">${escapeHtml(topic.title)}</h3>
            </div>
            <span class="qm-topic-timer-pill" title="Đồng hồ bài luyện tập / trạng thái tab">${topic.timerText ? escapeHtml(topic.timerText) : (isOpenTab ? `Tab #${topic.tabId}` : 'Chưa mở')}</span>
          </div>
          <div class="qm-topic-status-row">
            <span class="qm-topic-phase-pill tone-${escapeHtml(meta.tone)}">${escapeHtml(meta.label)}</span>
            <span class="qm-topic-lockout-pill${loClass}" title="${earlyGuardOn ? 'Đang bật chế độ dừng sớm >= 2/3 lượt <20% liên tiếp' : 'Số lượt <20% liên tiếp (dưới 20% quá 3 lần liên tiếp mới bị khóa; đạt >=20% tự đặt lại về 0)'}">${escapeHtml(formatLockoutShort(lo, topic.phase, earlyGuardOn))}</span>
          </div>
          <div class="qm-topic-status-text" data-runner-status="${escapeHtml(bitId)}">${escapeHtml(topic.statusText || meta.label)}</div>
        </header>

        <div class="qm-topic-cov-block">
          <div class="qm-topic-cov-meta">
            <span>Kho chốt: <b>${cov.locked}/${cov.total || topic.poolSize}</b> (${cov.pctLocked}%)</span>
            <span>Lượt: <b>${topic.roundsCompleted || 0}</b> · Mới chốt: <b>+${topic.totalNewlyLocked || 0}</b></span>
          </div>
          <div class="qm-topic-cov-bar" aria-hidden="true"><div class="qm-topic-cov-fill" style="width:${cov.pctLocked}%"></div></div>
        </div>

        <div class="qm-topic-actions">
          <button type="button" class="btn btn-primary" data-runner-action="hunt_topic" data-bit-id="${escapeHtml(bitId)}" title="Chạy dò riêng từng câu cho chủ đề này (tạm dừng 2 chủ đề kia, tự bật chế độ 2 neo 20%+)">Dò riêng từng câu</button>
          <button type="button" class="${primaryBtnCls}" data-runner-action="${primaryBtnAction}" data-bit-id="${escapeHtml(bitId)}">${primaryBtnLabel}</button>
          <button type="button" class="btn btn-outline" data-runner-action="fill_now" data-bit-id="${escapeHtml(bitId)}" title="${connected ? 'Chạy Điền / Dò đáp án cho tab này' : 'Cần Extension để tự điền vào tab learning2ne1.com'}">Điền / Dò</button>
          <button type="button" class="btn btn-outline" data-runner-action="continue" data-bit-id="${escapeHtml(bitId)}" title="Bấm Tiếp tục luyện tập / tải đề mới cho tab này">Tiếp tục LT</button>
          <button type="button" class="btn btn-outline" data-runner-action="${isPaused ? 'resume' : 'pause'}" data-bit-id="${escapeHtml(bitId)}">${isPaused ? 'Chạy tiếp' : 'Tạm dừng'}</button>
        </div>

        ${pinnedBarHtml}

        <div class="qm-topic-monitor-body" data-scroll-bit="${escapeHtml(bitId)}">
          ${screenContent}
        </div>

        ${historyHtml}

        <details class="qm-topic-hunt-details" data-hunt-bit="${escapeHtml(bitId)}"${openRunnerQueues.has(bitId) ? ' open' : ''}>
          <summary>Hàng đợi dò từng câu (còn ${huntQueue.length} câu chưa chốt)</summary>
          <ul class="qm-topic-hunt-list">${huntQueueHtml}</ul>
        </details>

        <details class="qm-topic-log-details" data-log-bit="${escapeHtml(bitId)}"${openRunnerLogs.has(bitId) ? ' open' : ''}>
          <summary>Nhật ký topic (${logs.length})</summary>
          <ul class="qm-topic-log-list">${logsHtml}</ul>
        </details>
      </article>`;
    }).join('');

    grid.innerHTML = html;
    grid.querySelectorAll('.qm-topic-monitor-body[data-scroll-bit]').forEach(el => {
      const top = savedScrolls.get(el.dataset.scrollBit);
      if (top) el.scrollTop = top;
    });
  }

  function readRunnerSettingsFromUI() {
    return {
      host: document.getElementById('runner-host-select')?.value || 'learning2ne1.com',
      autoSubmit: document.getElementById('runner-auto-submit')?.checked === true,
      autoSubmitDelaySec: RUNNER ? RUNNER.clampSubmitDelaySec(document.getElementById('runner-submit-delay')?.value || 3) : 3,
      probeMode: document.getElementById('runner-probe-mode')?.checked === true,
      autoAdvanceAfterScore: document.getElementById('runner-auto-advance')?.checked !== false,
      autoNextDelaySec: RUNNER ? RUNNER.clampDelaySec(document.getElementById('runner-delay-sec')?.value || 3) : 3,
      pauseOnLockoutDanger: document.getElementById('runner-guard-lockout')?.checked === true,
      pauseWhenAllLocked: document.getElementById('runner-pause-100')?.checked !== false
    };
  }

  function initRunnerMonitorUI() {
    if (runnerUiBound || !RUNNER) return;
    runnerUiBound = true;

    const pushSettings = async () => {
      const settings = readRunnerSettingsFromUI();
      if (runnerState) {
        runnerState = RUNNER.normalizeState({ ...runnerState, ...settings });
      }
      if (!canControlRunner()) { renderRunnerMonitor(); return; }
      const res = await sendRunnerMessage({ type: 'quizmaster_runner_update_settings', settings });
      if (res?.ok && res.state) {
        runnerState = RUNNER.normalizeState(res.state);
        if (res.lockouts) runnerLockouts = res.lockouts;
        renderRunnerMonitor();
      }
    };

    document.getElementById('runner-reconnect-bridge')?.addEventListener('click', () => {
      showRunnerFeedback('Đang kiểm tra kết nối tới QuizMaster Extension...', 'info');
      pingExtensionBridge();
      setTimeout(() => {
        if (runnerBridgeReady) {
          refreshRunnerStateFromExt().catch(() => {});
          showRunnerFeedback('Đã kết nối thành công với QuizMaster Extension!', 'ok');
          renderRunnerMonitor();
        } else {
          showRunnerFeedback('Chưa thấy cầu nối Extension trên tab này. Nếu bạn vừa cài/nạp lại QuizMaster-Extension-v3.4.3.zip, hãy bấm F5 tải lại trang Vercel này; còn nếu chưa cài Extension thì các nút Mở 3 Topic & Xếp 3 cửa sổ bên trên vẫn dùng trực tiếp được ngay!', 'warn');
        }
      }, 650);
    });

    document.getElementById('runner-reload-ext')?.addEventListener('click', () => {
      if (typeof chrome !== 'undefined' && typeof chrome.runtime?.reload === 'function') {
        showRunnerFeedback('Đang nạp lại QuizMaster Extension... Hãy mở lại tab Kho/Chạy 3 Topic sau 1 giây.', 'info');
        setTimeout(() => { try { chrome.runtime.reload(); } catch {} }, 150);
      }
    });

    document.getElementById('runner-start-all')?.addEventListener('click', async () => {
      const settings = readRunnerSettingsFromUI();
      if (!canControlRunner()) {
        runnerState = RUNNER.normalizeState({ ...runnerState, ...settings, active: true });
        let opened = 0, blocked = 0;
        for (const bitId of Object.keys(runnerState.topics || {})) {
          const r = openWebTopicWindow(bitId, { focus: false });
          if (r.opened) opened++;
          else if (r.blocked) blocked++;
        }
        if (blocked > 0) {
          showRunnerFeedback(`Đã mở ${opened}/3 tab (${blocked} tab bị trình duyệt chặn Pop-up). Hãy cho phép Pop-up cho quizmaster-ttdpt.vercel.app trên thanh địa chỉ rồi bấm lại, hoặc bấm "Mở & chạy" riêng trên từng cột!`, 'warn');
        } else {
          showRunnerFeedback(`Đã mở đủ ${opened}/3 tab learning2ne1.com trực tiếp từ Vercel! Nếu máy có cài Extension v3.4.3, bấm F5 trang này để bật tự động Điền cả bài theo Kho & gương 10 câu live.`, 'ok');
        }
        renderRunnerMonitor();
        return;
      }

      const btn = document.getElementById('runner-start-all');
      if (btn) { btn.disabled = true; btn.textContent = 'Đang mở 3 tab...'; }
      showRunnerFeedback('Đang gửi lệnh mở 3 tab chủ đề (#31, #34, #45)...', 'info');
      try {
        const res = await sendRunnerMessage({ type: 'quizmaster_runner_start', settings });
        if (res?.ok && res.state) {
          runnerState = RUNNER.normalizeState(res.state);
          if (res.lockouts) runnerLockouts = res.lockouts;
          showRunnerFeedback(
            res.startedCount > 0
              ? `Đã mở ${res.startedCount} tab nền và bắt đầu Điền cả bài theo Kho. Theo dõi trực tiếp ở 3 cột bên dưới!`
              : 'Các chủ đề đang ở trạng thái tạm dừng bảo vệ hoặc đã chốt 100%.',
            res.startedCount > 0 ? 'ok' : 'warn'
          );
          renderRunnerMonitor();
        } else {
          showRunnerFeedback(res?.error || 'Không nhận được phản hồi từ tiện ích nền. Hãy bấm Reload tiện ích trên chrome://extensions.', res?.staleSw ? 'warn' : 'danger', { showReload: !!res?.staleSw });
          renderRunnerMonitor();
        }
      } finally {
        if (btn) btn.disabled = false;
        renderRunnerMonitor();
      }
    });

    document.getElementById('runner-stop-all')?.addEventListener('click', async () => {
      if (!canControlRunner()) {
        runnerState.active = false;
        for (const topic of Object.values(runnerState.topics || {})) {
          topic.paused = true;
          topic.phase = 'paused';
          topic.statusText = 'Đã dừng theo dõi trên Web';
        }
        showRunnerFeedback('Đã dừng phiên chạy 3 Topic trên Web.', 'warn');
        renderRunnerMonitor();
        return;
      }
      const res = await sendRunnerMessage({ type: 'quizmaster_runner_stop' });
      if (res?.ok && res.state) {
        runnerState = RUNNER.normalizeState(res.state);
        showRunnerFeedback('Đã dừng trình chạy 3 Topic.', 'warn');
        renderRunnerMonitor();
      } else {
        showRunnerFeedback(res?.error || 'Không dừng được trình chạy.', 'danger', { showReload: !!res?.staleSw });
      }
    });

    document.getElementById('runner-fill-all')?.addEventListener('click', async () => {
      if (!runnerState) return;
      if (!canControlRunner()) {
        showRunnerFeedback('Trình duyệt không cho trang web tự điền hộ vào tên miền learning2ne1.com khi chưa kết nối Extension. Hãy cài QuizMaster-Extension-v3.4.3.zip rồi F5 trang Vercel này (hoặc bấm nút "Điền cả bài theo Kho" ngay trong HUD trên từng tab learning2ne1.com).', 'warn');
        return;
      }
      showRunnerFeedback('Đang gửi lệnh Điền cả bài theo Kho cho cả 3 tab...', 'info');
      let errMsg = '';
      let stale = false;
      for (const bitId of Object.keys(runnerState.topics || {})) {
        const res = await sendRunnerMessage({ type: 'quizmaster_runner_topic_action', bitId, action: 'fill_now' });
        if (res?.ok && res.state) runnerState = RUNNER.normalizeState(res.state);
        else if (res?.error) { errMsg = res.error; if (res.staleSw) stale = true; break; }
      }
      if (errMsg) showRunnerFeedback(errMsg, stale ? 'warn' : 'danger', { showReload: stale });
      else showRunnerFeedback('Đã gửi lệnh Điền cả bài theo Kho tới 3 chủ đề.', 'ok');
      renderRunnerMonitor();
    });

    document.getElementById('runner-tile-windows')?.addEventListener('click', async () => {
      const workArea = {
        left: Number(window.screen?.availLeft) || 0,
        top: Number(window.screen?.availTop) || 0,
        width: Number(window.screen?.availWidth) || window.outerWidth || 1440,
        height: Number(window.screen?.availHeight) || window.outerHeight || 860
      };
      if (!canControlRunner()) {
        const bitIds = Object.keys(runnerState?.topics || {});
        const rects = RUNNER.buildTiledWindowBounds(workArea, bitIds.length);
        let opened = 0, blocked = 0;
        bitIds.forEach((bitId, idx) => {
          const r = openWebTopicWindow(bitId, { tileRect: rects[idx], focus: idx === 0 });
          if (r.opened) opened++;
          else if (r.blocked) blocked++;
        });
        showRunnerFeedback(
          blocked > 0
            ? `Đã xếp ${opened}/3 cửa sổ (${blocked} cửa sổ bị trình duyệt chặn Pop-up). Hãy cho phép Pop-up cho quizmaster-ttdpt.vercel.app rồi bấm lại.`
            : `Đã xếp ${opened} cửa sổ song song trực tiếp từ Vercel!`,
          blocked > 0 ? 'warn' : 'ok'
        );
        renderRunnerMonitor();
        return;
      }
      showRunnerFeedback('Đang xếp 3 cửa sổ Chrome song song...', 'info');
      const res = await sendRunnerMessage({ type: 'quizmaster_runner_tile_windows', workArea });
      if (res?.ok && res.state) {
        runnerState = RUNNER.normalizeState(res.state);
        showRunnerFeedback('Đã xếp 3 cửa sổ Chrome song song cho 3 chủ đề.', 'ok');
        renderRunnerMonitor();
      } else {
        showRunnerFeedback(res?.error || 'Không xếp được 3 cửa sổ song song.', res?.staleSw ? 'warn' : 'danger', { showReload: !!res?.staleSw });
      }
    });

    document.getElementById('runner-reset-stats')?.addEventListener('click', async () => {
      if (!canControlRunner()) {
        for (const topic of Object.values(runnerState?.topics || {})) {
          topic.logs = [];
          topic.roundsCompleted = 0;
          topic.scoreHistory = [];
        }
        showRunnerFeedback('Đã xóa nhật ký phiên trên Web.', 'info');
        renderRunnerMonitor();
        return;
      }
      const res = await sendRunnerMessage({ type: 'quizmaster_runner_reset_stats' });
      if (res?.ok && res.state) {
        runnerState = RUNNER.normalizeState(res.state);
        showRunnerFeedback('Đã xóa nhật ký phiên chạy hiện tại.', 'info');
        renderRunnerMonitor();
      } else if (res?.error) {
        showRunnerFeedback(res.error, res?.staleSw ? 'warn' : 'danger', { showReload: !!res?.staleSw });
      }
    });

    ['runner-host-select', 'runner-auto-submit', 'runner-submit-delay', 'runner-probe-mode', 'runner-auto-advance', 'runner-delay-sec', 'runner-guard-lockout', 'runner-pause-100'].forEach(id => {
      document.getElementById(id)?.addEventListener('change', () => { pushSettings().catch(() => {}); });
    });

    document.getElementById('runner-screens-grid')?.addEventListener('input', e => {
      const inp = e.target?.closest?.('[data-web-topic-search]');
      if (!inp) return;
      const bitId = inp.dataset.webTopicSearch;
      webTopicQueries[bitId] = inp.value || '';
      const hitsEl = document.querySelector(`[data-web-topic-hits="${bitId}"]`);
      if (hitsEl) hitsEl.innerHTML = renderWebTopicHitsHtml(bitId, webTopicQueries[bitId]);
    });

    document.getElementById('runner-screens-grid')?.addEventListener('click', async e => {
      const btn = e.target?.closest?.('[data-runner-action][data-bit-id]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.runnerAction;
      const bitId = btn.dataset.bitId;
      const questionKey = btn.dataset.questionKey || '';
      if (!canControlRunner()) {
        const topic = runnerState?.topics?.[bitId];
        if (!topic) return;
        if (action === 'start_one' || action === 'resume' || action === 'continue' || action === 'hunt_topic') {
          if (action === 'hunt_topic') {
            runnerState.probeMode = true;
            for (const [oid, ot] of Object.entries(runnerState.topics || {})) {
              if (oid !== bitId) ot.paused = true;
            }
            topic.paused = false;
          }
          const r = openWebTopicWindow(bitId, { focus: true });
          if (r.blocked) showRunnerFeedback(`Trình duyệt chặn mở tab chủ đề #${bitId}. Hãy cho phép Pop-up trên thanh địa chỉ.`, 'warn');
          else showRunnerFeedback(`Đã mở tab luyện tập chủ đề #${bitId} (${topic.title}).`, 'ok');
          renderRunnerMonitor();
        } else if (action === 'pin_question') {
          topic.targetQuestionKey = questionKey;
          showRunnerFeedback(`Đã ghim ưu tiên dò câu ${questionKey.split(':').pop()} cho #${bitId}.`, 'info');
          renderRunnerMonitor();
        } else if (action === 'unpin_question') {
          topic.targetQuestionKey = '';
          renderRunnerMonitor();
        } else if (action === 'focus_tab') {
          const r = openWebTopicWindow(bitId, { focusOnly: true, focus: true });
          if (r.blocked) showRunnerFeedback(`Không chuyển được tới tab #${bitId}.`, 'warn');
          renderRunnerMonitor();
        } else if (action === 'pause') {
          topic.paused = true;
          topic.phase = 'paused';
          topic.statusText = 'Đã tạm dừng chủ đề này';
          renderRunnerMonitor();
        } else if (action === 'fill_now') {
          openWebTopicWindow(bitId, { focusOnly: true, focus: true });
          showRunnerFeedback(`Đã chuyển sang tab #${bitId}. Để tự động điền cả bài từ Vercel, hãy cài/reload Extension rồi bấm F5 trang Vercel này.`, 'warn');
        }
        return;
      }
      btn.disabled = true;
      try {
        const res = await sendRunnerMessage({ type: 'quizmaster_runner_topic_action', bitId, action, questionKey });
        if (res?.ok && res.state) {
          runnerState = RUNNER.normalizeState(res.state);
          if (res.lockouts) runnerLockouts = res.lockouts;
          showRunnerFeedback(action === 'hunt_topic' ? `Đang dò riêng từng câu cho chủ đề #${bitId} (đã tự bật chế độ 2 neo 20%+ và tạm dừng 2 chủ đề kia).` : '', action === 'hunt_topic' ? 'ok' : 'info');
          renderRunnerMonitor();
        } else {
          if (res?.state) runnerState = RUNNER.normalizeState(res.state);
          showRunnerFeedback(res?.error || `Không thực hiện được lệnh cho chủ đề #${bitId}.`, res?.staleSw ? 'warn' : 'danger', { showReload: !!res?.staleSw });
          renderRunnerMonitor();
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Real-time storage listener inside Extension
    if (extStore && chrome.storage?.onChanged?.addListener) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        let touched = false;
        if (changes[RUNNER.STORAGE_KEY]) {
          runnerState = RUNNER.normalizeState(changes[RUNNER.STORAGE_KEY].newValue);
          touched = true;
        }
        if (changes.quizmaster_lockout_log) {
          runnerLockouts = computeLockoutsFromRawLog(changes.quizmaster_lockout_log.newValue);
          touched = true;
        }
        if (touched) renderRunnerMonitor();
      });
      refreshRunnerStateFromExt().catch(() => {});
    } else if (typeof window !== 'undefined') {
      // Web-to-Extension bridge listener (on https://quizmaster-ttdpt.vercel.app/)
      window.addEventListener('message', event => {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== RUNNER.BRIDGE_SOURCE) return;
        if (data.type === 'ready') {
          runnerBridgeReady = true;
          runnerBridgeVersion = String(data.version || '');
          document.dispatchEvent(new Event('qm-ext-diag'));
          refreshRunnerStateFromExt().catch(() => {});
          renderRunnerMonitor();
        } else if (data.type === 'response' && data.reqId) {
          const cb = runnerBridgePending.get(data.reqId);
          if (cb) {
            runnerBridgePending.delete(data.reqId);
            cb(data.response);
          }
        } else if (data.type === 'state_changed') {
          if (data.runner) runnerState = RUNNER.normalizeState(data.runner);
          if (data.lockout) runnerLockouts = computeLockoutsFromRawLog(data.lockout);
          renderRunnerMonitor();
        } else if (data.type === 'diag_changed') {
          document.dispatchEvent(new Event('qm-ext-diag'));
        } else if (data.type === 'bank_updated') {
          clearTimeout(webBridgeSyncTimer);
          webBridgeSyncTimer = setTimeout(() => {
            syncApi?.syncNow?.(false)?.catch?.(() => {});
          }, 2200);
        }
      });
      pingExtensionBridge();
      for (const ms of [350, 1000, 2500]) {
        setTimeout(() => { if (!runnerBridgeReady) pingExtensionBridge(); }, ms);
      }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !runnerBridgeReady) pingExtensionBridge();
      });
    }

    renderRunnerMonitor();
  }

  function escapeHtml(str) {
    if (!str) return "";
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
});
