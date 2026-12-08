(function () {
  'use strict';

  const STORAGE_KEY = "quizmaster_bank";
  const RAW_STORAGE_KEY = "quizmaster_raw_bank";
  const AI_ANSWERS_KEY = "quizmaster_ai_answers";
  const AI_SETTINGS_KEY = "quizmaster_ai";
  const DEDUCTION_KEY = "quizmaster_deduction";
  const SYNC_SETTINGS_KEY = "quizmaster_sync";
  const SYNC_STATE_KEY = "quizmaster_sync_state";
  const COURSES_KEY = "quizmaster_courses";
  const MAX_QUICK_RESULTS = 5;
  const FALLBACK_COURSE = {
    id: "8",
    title: "Truyền thông đa phương tiện",
    origin: "https://learning2ne1.com",
    url: "https://learning2ne1.com/view/chude_8.html"
  };

  let questionBank = {};
  let rawBank = {};
  let khoDrafts = {};
  let khoDeduction = {};
  let mergedItems = [];
  let courseStore = { activeCourseId: "", items: {} };
  let activeResultIndex = -1;
  let lastQuickMatches = [];

  function courseIdFromUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      if (!/(^|\.)learning2ne1\.com$/i.test(u.hostname)) return "";
      const m = u.pathname.match(/chude_(\d+)\.html/i);
      if (m) return m[1];
      const qid = u.searchParams.get("id_khoa_hoc");
      return qid && /^\d+$/.test(qid) ? qid : "";
    } catch { return ""; }
  }

  function formatDraftPreview(item, draft) {
    const val = draft?.value;
    if (val && typeof val === "object") {
      if (Array.isArray(val.choices) && val.choices.length) return val.choices.join(" | ");
      if (Array.isArray(val.blanks) && val.blanks.length) return val.blanks.join(" | ");
      if (Array.isArray(val.order) && val.order.length) return val.order.join(" -> ");
      if (Array.isArray(val.pairs) && val.pairs.length) {
        const colA = item?.matchData?.colA || [];
        const colB = item?.matchData?.colB || [];
        return val.pairs.map(p => {
          const a = p.colA || colA.find(x => x.key === p.a)?.text || p.a;
          const b = p.colB || colB.find(x => x.key === p.b)?.text || p.b;
          return `${a} -> ${b}`;
        }).join("; ");
      }
    }
    if (item?.answer) return String(item.answer).replace(/\s*\n\s*/g, " | ");
    return "";
  }

  function classifyPopupConfidence(item, draft, deduction = {}) {
    const qKey = QuizCore.keyOf(item);
    const serverVal = QuizCore.answerValueOf(item);
    const active = (draft && !draft.deleted) ? draft : (serverVal ? { value: serverVal, by: "server", locked: true } : null);
    if (!active) {
      return { tier: "none", label: "Chưa có đáp án", dotClass: "qm-conf-none", textClass: "is-none" };
    }
    const verdict = active.verify?.verdict || "";
    const conf = Number(active.verify?.confidence);
    const hasConf = active.verify?.confidence !== undefined && active.verify?.confidence !== null && Number.isFinite(conf);
    const provenTrue = deduction?.provenTrue?.[qKey];
    if (verdict === "proven_wrong" || verdict === "disagree" || verdict === "uncertain" || (hasConf && conf < 75)) {
      return { tier: "red", label: "Cần kiểm tra", dotClass: "qm-conf-red", textClass: "is-red" };
    }
    if (active.by === "server" || active.provenBy === "math" || provenTrue || active.locked) {
      return { tier: "green", label: "Đã chứng minh", dotClass: "qm-conf-green", textClass: "" };
    }
    if (verdict === "agree" && hasConf && conf >= 90 && active.verify?.crossModel !== false) {
      return { tier: "blue", label: "Đồng thuận AI", dotClass: "qm-conf-blue", textClass: "is-blue" };
    }
    return { tier: "amber", label: "Đáp án tạm", dotClass: "qm-conf-amber", textClass: "is-amber" };
  }

  function searchQuickLookup(items, query, drafts = {}, deduction = {}, limit = MAX_QUICK_RESULTS) {
    const qStr = String(query || "").trim();
    const filtered = !qStr ? items : items.filter(item => {
      if (QuizCore.matches(item, qStr)) return true;
      const d = drafts[QuizCore.keyOf(item)];
      if (d && !d.deleted) {
        const preview = formatDraftPreview(item, d);
        if (preview && QuizCore.fold(preview).includes(QuizCore.fold(qStr))) return true;
      }
      return false;
    });
    const slice = filtered.slice(0, limit).map(item => {
      const key = QuizCore.keyOf(item);
      const draft = drafts[key];
      const conf = classifyPopupConfidence(item, draft, deduction);
      const preview = formatDraftPreview(item, (draft && !draft.deleted) ? draft : null);
      return { item, key, conf, preview };
    });
    return { total: filtered.length, matches: slice };
  }

  function computeHealthStates({ activeTabUrl = "", scanMain = null, scanTest = null, courses = null, syncSettings = null, syncState = null, aiSettings = null } = {}) {
    // 1. Phiên LMS
    let lms = { state: "idle", detail: "Chưa mở trang learning2ne1.com" };
    const isLmsTab = /^https?:\/\/(?:[a-z0-9-]+\.)?learning2ne1\.com\//i.test(activeTabUrl);
    const isLoginTab = isLmsTab && /\/dangnhap(?:\.|\/|$)/i.test(activeTabUrl);
    const expiredCheckpoint = [scanMain, scanTest].some(s => s && (s.sessionExpired || /hết hạn|đăng nhập lại/i.test(String(s.lastError || ""))));
    if (isLoginTab || expiredCheckpoint) {
      lms = { state: "err", detail: "Phiên đăng nhập đã hết hạn, cần đăng nhập lại" };
    } else if (isLmsTab) {
      lms = { state: "ok", detail: "Đang kết nối trên learning2ne1.com" };
    } else if (courses && Object.keys(courses.items || {}).length > 0) {
      lms = { state: "warn", detail: "Mở learning2ne1.com để quét hoặc đối chiếu" };
    }

    // 2. Supabase Sync
    let sync = { state: "idle", detail: "Chưa bật đồng bộ nhóm" };
    if (syncSettings?.enabled) {
      const errTs = Date.parse(syncState?.errorAt || 0) || 0;
      const okTs = Date.parse(syncState?.lastAt || 0) || 0;
      if (syncState?.error && errTs >= okTs) {
        sync = { state: "err", detail: `Lỗi đồng bộ: ${syncState.error}` };
      } else if (syncState?.lastAt) {
        sync = { state: "ok", detail: `Đã đồng bộ (${formatTimeAgo(syncState.lastAt)})` };
      } else {
        sync = { state: "warn", detail: "Đã bật đồng bộ, đang chờ lượt đầu tiên" };
      }
    }

    // 3. API Key AI
    let ai = { state: "idle", detail: "Chưa cấu hình API key AI" };
    const provider = aiSettings?.provider || "claude";
    const hasClaude = Boolean(String(aiSettings?.apiKey || "").trim());
    const hasGemini = Boolean(String(aiSettings?.geminiKey || "").trim());
    const customBase = String(aiSettings?.customBaseUrl || "").trim();
    const hasCustomLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b/i.test(customBase);
    const hasCustom = Boolean(String(aiSettings?.customApiKey || "").trim()) || hasCustomLocal;
    const activeReady = provider === "gemini" ? hasGemini : provider === "openai_compat" ? hasCustom : hasClaude;
    if (activeReady) {
      const dual = hasClaude && hasGemini ? " (2 model phản biện)" : "";
      const pName = provider === "gemini" ? "Gemini" : provider === "openai_compat" ? "OpenAI / Ollama" : "Claude";
      ai = { state: "ok", detail: `Sẵn sàng: ${pName}${dual}` };
    } else if (hasClaude || hasGemini || hasCustom) {
      ai = { state: "warn", detail: "Thiếu key cho nhà cung cấp AI đang chọn" };
    }

    return { lms, sync, ai };
  }

  function formatTimeAgo(dateStr) {
    if (!dateStr) return "Gốc";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "Gốc";
    const now = new Date();
    const diffSec = Math.floor((now - d) / 1000);
    if (diffSec < 60) return "Vừa xong";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}p trước`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}g trước`;
    if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}ng trước`;
    const day = String(d.getDate()).padStart(2, "0");
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const hour = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${hour}:${min} ${day}/${month}`;
  }

  function stepResultIndex(currentIndex, delta, count) {
    if (!count || count <= 0) return -1;
    if (currentIndex < 0 || currentIndex >= count) return delta >= 0 ? 0 : count - 1;
    return (currentIndex + delta + count) % count;
  }

  function handleSearchKey(key, currentIndex, matches) {
    const count = Array.isArray(matches) ? matches.length : 0;
    if (!count) return { handled: false, nextIndex: -1, openMatch: null };
    if (key === "ArrowDown") {
      return { handled: true, nextIndex: stepResultIndex(currentIndex, 1, count), openMatch: null };
    }
    if (key === "ArrowUp") {
      return { handled: true, nextIndex: stepResultIndex(currentIndex, -1, count), openMatch: null };
    }
    if (key === "Enter") {
      const idx = (currentIndex >= 0 && currentIndex < count) ? currentIndex : 0;
      return { handled: true, nextIndex: idx, openMatch: matches[idx] };
    }
    return { handled: false, nextIndex: currentIndex, openMatch: null };
  }

  function escapeHtml(str) {
    if (!str) return "";
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  globalThis.QuizPopupHelpers = {
    courseIdFromUrl,
    formatDraftPreview,
    classifyPopupConfidence,
    searchQuickLookup,
    computeHealthStates,
    formatTimeAgo,
    stepResultIndex,
    handleSearchKey
  };

  if (typeof document === "undefined") return;

  async function loadAllLocalState() {
    const keys = [
      STORAGE_KEY,
      RAW_STORAGE_KEY,
      AI_ANSWERS_KEY,
      DEDUCTION_KEY,
      AI_SETTINGS_KEY,
      SYNC_SETTINGS_KEY,
      SYNC_STATE_KEY,
      "quizmaster_scan_learning2ne1.com",
      "quizmaster_scan_test.learning2ne1.com",
      COURSES_KEY
    ];
    const stored = await chrome.storage.local.get(keys);
    let bundled = [];
    try { const res = await fetch("default_bank.json"); if (res.ok) bundled = await res.json(); } catch {}
    questionBank = QuizCore.bankFrom(bundled, stored[STORAGE_KEY] || {});
    try {
      const result = await chrome.runtime.sendMessage({ type: "quizmaster_merge", items: questionBank });
      if (result?.ok && result.bank) questionBank = result.bank;
    } catch {}
    rawBank = stored[RAW_STORAGE_KEY] || {};
    khoDrafts = stored[AI_ANSWERS_KEY] || {};
    khoDeduction = stored[DEDUCTION_KEY] || {};
    rebuildMergedItems();
    return stored;
  }

  function rebuildMergedItems() {
    const split = QuizCore.splitBanks(questionBank, rawBank);
    mergedItems = [...split.all].sort((a, b) => {
      const tA = new Date(a.updatedAt || a.createdAt || a.capturedAt || 0).getTime();
      const tB = new Date(b.updatedAt || b.createdAt || b.capturedAt || 0).getTime();
      return tB - tA;
    });
  }

  async function loadAndRenderCourses() {
    const select = document.getElementById("course-select");
    if (!select) return;
    const saved = (await chrome.storage.local.get(COURSES_KEY))[COURSES_KEY];
    courseStore = (saved && typeof saved === "object" && saved.items && typeof saved.items === "object")
      ? { activeCourseId: saved.activeCourseId || "", items: { ...saved.items } }
      : { activeCourseId: "", items: {} };

    let activeTabCourseId = "";
    let activeTabOrigin = "https://learning2ne1.com";
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (active?.url) {
        activeTabCourseId = courseIdFromUrl(active.url);
        if (activeTabCourseId) {
          activeTabOrigin = new URL(active.url).origin;
          if (!courseStore.items[activeTabCourseId]) {
            courseStore.items[activeTabCourseId] = {
              id: activeTabCourseId,
              title: activeTabCourseId === FALLBACK_COURSE.id ? FALLBACK_COURSE.title : `Khóa học #${activeTabCourseId}`,
              origin: activeTabOrigin,
              url: `${activeTabOrigin}/view/chude_${activeTabCourseId}.html`,
              lastSeenAt: new Date().toISOString()
            };
          }
        }
      }
    } catch {}

    if (!Object.keys(courseStore.items).length) {
      courseStore.items[FALLBACK_COURSE.id] = { ...FALLBACK_COURSE };
    }

    const list = Object.values(courseStore.items).sort((a, b) => {
      const ta = Date.parse(a.lastSeenAt || 0) || 0;
      const tb = Date.parse(b.lastSeenAt || 0) || 0;
      if (tb !== ta) return tb - ta;
      return Number(a.id || 0) - Number(b.id || 0);
    });

    const preferredId = (activeTabCourseId && courseStore.items[activeTabCourseId]) ? activeTabCourseId
      : (courseStore.activeCourseId && courseStore.items[courseStore.activeCourseId]) ? courseStore.activeCourseId
      : courseStore.items[FALLBACK_COURSE.id] ? FALLBACK_COURSE.id
      : list[0].id;

    select.replaceChildren();
    for (const c of list) {
      const opt = document.createElement("option");
      opt.value = String(c.id);
      const topicSuffix = c.topicCount > 0 ? ` (${c.topicCount} chủ đề)` : "";
      opt.textContent = `${c.title || `Khóa học #${c.id}`} [#${c.id}]${topicSuffix}`;
      opt.dataset.url = c.url || `https://learning2ne1.com/view/chude_${c.id}.html`;
      select.appendChild(opt);
    }
    select.value = String(preferredId);
  }

  async function persistSelectedCourse(courseId) {
    if (!courseId) return;
    courseStore.activeCourseId = String(courseId);
    try {
      await chrome.storage.local.set({ [COURSES_KEY]: courseStore });
    } catch {}
  }

  function renderStats() {
    document.getElementById("total-count").textContent = mergedItems.length;
    let mc = 0, match = 0, fill = 0, seq = 0;
    for (const i of mergedItems) {
      const t = QuizCore.typeOf(i);
      if (t === "match") match++;
      else if (t === "fill") fill++;
      else if (t === "sequences") seq++;
      else mc++;
    }
    document.getElementById("count-mc").textContent = mc;
    document.getElementById("count-match").textContent = match;
    document.getElementById("count-fill").textContent = fill;
    document.getElementById("count-seq").textContent = seq;
  }

  function deepHashForItem(item) {
    return item.questionId
      ? `q=${encodeURIComponent(item.questionId)}`
      : `lookup=${encodeURIComponent(String(item.question || "").slice(0, 60))}`;
  }

  function setActiveResult(nextIndex, scroll = true) {
    const container = document.getElementById("popup-search-results");
    if (!container) return;
    const rows = [...container.querySelectorAll(".res-item")];
    if (!rows.length) {
      activeResultIndex = -1;
      return;
    }
    const clamped = nextIndex >= 0 && nextIndex < rows.length ? nextIndex : 0;
    activeResultIndex = clamped;
    rows.forEach((row, idx) => {
      const active = idx === clamped;
      row.classList.toggle("is-active", active);
      row.setAttribute("aria-selected", active ? "true" : "false");
      if (active && scroll && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "nearest" });
      }
    });
    const input = document.getElementById("popup-search");
    if (input && rows[clamped]?.id) {
      input.setAttribute("aria-activedescendant", rows[clamped].id);
    }
  }

  function openQuickMatch(hash) {
    if (!hash) return;
    chrome.tabs.create({ url: `${chrome.runtime.getURL("practice.html")}#${hash}` });
  }

  function renderQuickLookup(query = "") {
    const container = document.getElementById("popup-search-results");
    if (!container) return;
    const { total, matches } = searchQuickLookup(mergedItems, query, khoDrafts, khoDeduction, MAX_QUICK_RESULTS);
    lastQuickMatches = matches;
    if (!matches.length) {
      activeResultIndex = -1;
      container.innerHTML = '<div class="res-empty">Không tìm thấy câu hỏi phù hợp.</div>';
      return;
    }
    activeResultIndex = 0;
    const headerText = String(query || "").trim()
      ? `Hiển thị ${matches.length}/${total} kết quả khớp`
      : `${matches.length} câu gần đây (tổng ${total} câu)`;

    const typeLabels = { multiplechoice: "TN", match: "Nối cột", fill: "Điền từ", sequences: "Sắp xếp" };
    container.innerHTML = `<div class="res-count-row"><span>${escapeHtml(headerText)}</span><span class="res-kbd-hint">Mũi tên chọn · Enter mở</span></div>` + matches.map(({ item, conf, preview }, idx) => {
      const typeTag = typeLabels[QuizCore.typeOf(item)] || item.type || "TN";
      const idPart = item.questionId ? `#${item.questionId}` : typeTag;
      const deepTarget = deepHashForItem(item);
      const isAct = idx === 0;
      return `
        <button type="button" id="qm-res-opt-${idx}" role="option" aria-selected="${isAct ? "true" : "false"}" class="res-item${isAct ? " is-active" : ""}" data-idx="${idx}" data-open-hash="${escapeHtml(deepTarget)}" title="Mở câu này trong Kho">
          <div class="res-q">${escapeHtml(item.question)}</div>
          <div class="res-ans-row">
            <span class="qm-conf-dot ${conf.dotClass}" title="${escapeHtml(conf.label)}" aria-hidden="true"></span>
            <div class="res-a ${conf.textClass}">${escapeHtml(preview || "Chưa có đáp án")}</div>
          </div>
          <div class="res-meta">
            <span class="res-meta-left">
              <span class="res-tag">${escapeHtml(idPart)}</span>
              <span class="res-tier">${escapeHtml(conf.label)}</span>
            </span>
            <span class="res-meta-right">
              <span class="res-enter-kbd">Enter</span>
              <span class="res-time">${escapeHtml(formatTimeAgo(item.updatedAt || item.createdAt || item.capturedAt))}</span>
            </span>
          </div>
        </button>
      `;
    }).join("");
    const input = document.getElementById("popup-search");
    if (input) input.setAttribute("aria-activedescendant", "qm-res-opt-0");
  }

  async function renderHealthStrip(prefetched = null) {
    const stored = prefetched || await chrome.storage.local.get([
      AI_SETTINGS_KEY,
      SYNC_SETTINGS_KEY,
      SYNC_STATE_KEY,
      "quizmaster_scan_learning2ne1.com",
      "quizmaster_scan_test.learning2ne1.com",
      COURSES_KEY
    ]);
    let activeTabUrl = "";
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTabUrl = active?.url || "";
    } catch {}
    const states = computeHealthStates({
      activeTabUrl,
      scanMain: stored["quizmaster_scan_learning2ne1.com"],
      scanTest: stored["quizmaster_scan_test.learning2ne1.com"],
      courses: stored[COURSES_KEY],
      syncSettings: stored[SYNC_SETTINGS_KEY],
      syncState: stored[SYNC_STATE_KEY],
      aiSettings: stored[AI_SETTINGS_KEY]
    });
    const apply = (id, label, info) => {
      const el = document.getElementById(id);
      if (!el || !info) return;
      el.dataset.state = info.state;
      el.title = `${label}: ${info.detail}`;
    };
    apply("health-lms", "Phiên LMS", states.lms);
    apply("health-sync", "Supabase Sync", states.sync);
    apply("health-ai", "API Key AI", states.ai);
  }

  function setupSearch() {
    const input = document.getElementById("popup-search");
    if (input) {
      input.addEventListener("input", e => renderQuickLookup(e.target.value));
      input.addEventListener("keydown", e => {
        const res = handleSearchKey(e.key, activeResultIndex, lastQuickMatches);
        if (!res.handled) return;
        e.preventDefault();
        if (res.openMatch) {
          openQuickMatch(deepHashForItem(res.openMatch.item));
          return;
        }
        setActiveResult(res.nextIndex, true);
      });
    }
    const results = document.getElementById("popup-search-results");
    results?.addEventListener("click", e => {
      const btn = e.target.closest?.(".res-item[data-open-hash]");
      if (!btn) return;
      openQuickMatch(btn.getAttribute("data-open-hash"));
    });
    results?.addEventListener("mouseover", e => {
      const btn = e.target.closest?.(".res-item[data-idx]");
      if (!btn) return;
      const idx = Number(btn.getAttribute("data-idx"));
      if (Number.isInteger(idx) && idx !== activeResultIndex) setActiveResult(idx, false);
    });
  }

  function setupActions() {
    document.getElementById("btn-open-practice")?.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("practice.html") });
    });

    document.getElementById("btn-open-sidepanel")?.addEventListener("click", async () => {
      try {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (chrome.sidePanel?.open && active?.windowId) {
          await chrome.sidePanel.open({ windowId: active.windowId });
          window.close();
          return;
        }
        const res = await chrome.runtime.sendMessage({
          type: "quizmaster_open_sidepanel",
          tabId: active?.id,
          windowId: active?.windowId
        });
        if (res?.ok) {
          window.close();
          return;
        }
      } catch {}
      chrome.tabs.create({ url: chrome.runtime.getURL("practice.html") });
    });

    document.getElementById("course-select")?.addEventListener("change", e => {
      persistSelectedCourse(e.target.value);
    });

    document.getElementById("btn-open-mycourses")?.addEventListener("click", async () => {
      const myCoursesUrl = "https://learning2ne1.com/view/mycourses.html";
      try {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (active?.url && /learning2ne1\.com\/view\/mycourses\.html/i.test(active.url)) {
          await chrome.tabs.reload(active.id);
          window.close();
          return;
        }
      } catch {}
      chrome.tabs.create({ url: myCoursesUrl });
    });

    document.getElementById("btn-open-scanner")?.addEventListener("click", async () => {
      const select = document.getElementById("course-select");
      const selectedId = select?.value || courseStore.activeCourseId || FALLBACK_COURSE.id;
      const selectedCourse = courseStore.items[selectedId];
      const targetUrl = selectedCourse?.url || `https://learning2ne1.com/view/chude_${encodeURIComponent(selectedId)}.html`;
      await persistSelectedCourse(selectedId);
      try {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (active?.url && /learning2ne1\.com\/view\/(chude_|luyen_tap_learning_bit)/i.test(active.url)) {
          const activeId = courseIdFromUrl(active.url);
          if (activeId === String(selectedId)) {
            await chrome.tabs.reload(active.id);
            window.close();
            return;
          }
        }
      } catch {}
      chrome.tabs.create({ url: targetUrl });
    });

    document.getElementById("btn-open-runner")?.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("practice.html#runner") });
    });

    document.getElementById("btn-export")?.addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(mergedItems, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `quizmaster_bank_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const fileInput = document.getElementById("file-input");
    document.getElementById("btn-import")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = evt => {
        try {
          const data = JSON.parse(evt.target.result);
          const rows = Array.isArray(data) ? data : data && typeof data === "object" ? Object.values(data) : null;
          if (!rows || rows.some(q => !q || typeof q.question !== "string" || typeof q.answer !== "string")) {
            throw new Error("JSON không đúng định dạng câu hỏi.");
          }
          questionBank = QuizCore.bankFrom(questionBank, rows);
          chrome.runtime.sendMessage({ type: "quizmaster_merge", items: questionBank }).then(result => {
            if (!result?.ok) throw new Error(result?.error || "Không lưu được ngân hàng.");
            questionBank = result.bank;
            rebuildMergedItems();
            renderStats();
            renderQuickLookup(document.getElementById("popup-search")?.value || "");
            alert(`Đã nhập và hợp nhất ${rows.length} bản ghi.`);
          }).catch(err => alert("Lỗi lưu: " + err.message));
        } catch (err) {
          alert("Lỗi đọc file JSON: " + err.message);
        }
      };
      reader.readAsText(file);
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    const stored = await loadAllLocalState();
    await loadAndRenderCourses();
    renderStats();
    renderQuickLookup("");
    await renderHealthStrip(stored);
    setupSearch();
    setupActions();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      let bankChanged = false;
      if (changes[STORAGE_KEY]) { questionBank = QuizCore.bankFrom(changes[STORAGE_KEY].newValue); bankChanged = true; }
      if (changes[RAW_STORAGE_KEY]) { rawBank = changes[RAW_STORAGE_KEY].newValue || {}; bankChanged = true; }
      if (changes[AI_ANSWERS_KEY]) { khoDrafts = changes[AI_ANSWERS_KEY].newValue || {}; bankChanged = true; }
      if (changes[DEDUCTION_KEY]) { khoDeduction = changes[DEDUCTION_KEY].newValue || {}; bankChanged = true; }
      if (bankChanged) {
        rebuildMergedItems();
        renderStats();
        renderQuickLookup(document.getElementById("popup-search")?.value || "");
      }
      if (changes[COURSES_KEY]) loadAndRenderCourses().catch(() => {});
      if (changes[AI_SETTINGS_KEY] || changes[SYNC_SETTINGS_KEY] || changes[SYNC_STATE_KEY] || changes["quizmaster_scan_learning2ne1.com"] || changes["quizmaster_scan_test.learning2ne1.com"]) {
        renderHealthStrip().catch(() => {});
      }
    });
  });
})();
