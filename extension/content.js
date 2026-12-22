// QuizMaster Assistant - Content Script
(function () {
  console.log("%c[QuizMaster]%c Khởi động trợ lý luyện tập...", "color:#3b82f6;font-weight:bold;", "color:#fff;");

  const STORAGE_KEY = "quizmaster_bank";
  const HUD_POS_KEY = "qm_hud_pos";
  const OVERLAY_HIDDEN_KEY = "qm_overlays_hidden";
  let questionBank = {};
  let currentMatchedItem = null;
  let khoDrafts = {}; // đáp án Kho (chốt/tạm), đồng bộ với trang Kho qua chrome.storage
  let khoDeduction = {}; // kết quả suy luận Đúng/Sai từ điểm % nộp bài
  let isMarkingEliminated = false;
  let practiceLockoutTick = null;

  // --- #9 Helper: 4-tier Confidence Traffic-Light Classifier ---
  function classifyConfidence(q, ans, opts = {}) {
    const verifier = opts.verifier !== undefined ? opts.verifier : globalThis.QuizVerifier;
    const deduction = opts.deduction !== undefined ? opts.deduction : khoDeduction;
    const bankItem = opts.bankItem || null;
    if (!ans || !ans.value) {
      return {
        tier: "none",
        label: "Chưa có trong Kho",
        detail: "",
        pillClass: "qm-status-notfound qm-tier-none",
        dotClass: "qm-dot-none",
        listClass: "qm-li-none"
      };
    }
    const qKey = q ? QuizCore.keyOf(q) : "";
    const ansSig = q && verifier?.canonicalAnswer ? verifier.canonicalAnswer(q, ans.value) : null;
    const provenTrue = qKey ? deduction?.provenTrue?.[qKey] : null;
    const provenTrueMatch = !!(provenTrue && (!ansSig || provenTrue.sig === ansSig));
    const provenFalseList = (qKey && deduction?.provenFalse?.[qKey]) || [];
    const provenFalseMatch = !!(ansSig && provenFalseList.some(w => w?.sig === ansSig));
    const conflictedList = (qKey && deduction?.conflicted?.[qKey]) || [];
    const conflictedMatch = !!(ansSig && conflictedList.some(c => c?.sig === ansSig));
    const mathCheck = q && verifier?.verifyMath ? verifier.verifyMath(q, ans.value) : null;
    const exactMathMatch = mathCheck?.matchesDraft === true;
    const mathMismatch = mathCheck?.matchesDraft === false;
    const verdict = ans.verify?.verdict || "";
    const hasConf = ans.verify?.confidence !== undefined && ans.verify?.confidence !== null && Number.isFinite(Number(ans.verify.confidence));
    const conf = hasConf ? Number(ans.verify.confidence) : null;
    const disputed = !!(bankItem?.answerVariants?.length > 1) && !provenTrueMatch && ans.provenBy !== "math";

    // Tier 4 (Red - Cần kiểm tra / Câu sai): 100% proven wrong gets explicit "Câu sai" badge;
    // when another user locks a corrected answer, the badge clears unless system % deduction still proves it wrong.
    const isProvenWrong = !conflictedMatch && (provenFalseMatch || (!ans.locked && verdict === "proven_wrong"));
    if (isProvenWrong) {
      return {
        tier: "red",
        provenWrong: true,
        label: "Câu sai",
        detail: "Chắc chắn 100%",
        pillClass: "qm-tier-red qm-tier-wrong",
        dotClass: "qm-dot-red",
        listClass: "qm-li-red"
      };
    }
    if (conflictedMatch) {
      return {
        tier: "red",
        provenWrong: false,
        label: "Cần kiểm tra",
        detail: "Mâu thuẫn %",
        pillClass: "qm-tier-red",
        dotClass: "qm-dot-red",
        listClass: "qm-li-red"
      };
    }

    // Tier 1 (Green - Đã chứng minh): server-verified, % deduction provenTrue, or exact math match
    if (ans.by === "server" || ans.provenBy === "math" || provenTrueMatch || exactMathMatch) {
      const detail = ans.by === "server" ? "Máy chủ"
        : (ans.provenBy === "math" || provenTrueMatch) ? "Suy luận %"
        : "Công thức";
      return {
        tier: "green",
        label: "Đã chứng minh",
        detail,
        pillClass: "qm-status-found qm-tier-green",
        dotClass: "qm-dot-green",
        listClass: "qm-li-green"
      };
    }

    // Tier 4 (Red - Cần kiểm tra): math mismatch, critic disagree/uncertain, low confidence, or disputed variants
    if (mathMismatch || verdict === "disagree" || verdict === "uncertain" || (hasConf && conf < 75) || disputed) {
      const detail = mathMismatch ? "Lệch công thức"
        : verdict === "disagree" ? "AI phản biện nghi sai"
        : verdict === "uncertain" ? "Chưa chắc chắn"
        : (hasConf && conf < 75) ? `Tin cậy thấp ${conf}%`
        : "Tranh chấp biến thể";
      return {
        tier: "red",
        label: "Cần kiểm tra",
        detail,
        pillClass: "qm-tier-red",
        dotClass: "qm-dot-red",
        listClass: "qm-li-red"
      };
    }

    // User manually locked answer in Kho (no dispute/mismatch)
    if (ans.locked) {
      return {
        tier: "green",
        label: "Đã chứng minh",
        detail: "Đã chốt",
        pillClass: "qm-status-found qm-tier-green",
        dotClass: "qm-dot-green",
        listClass: "qm-li-green"
      };
    }

    // Tier 2 (Blue - Đồng thuận AI): dual-model critic verdict === 'agree' && confidence >= 90
    if (verdict === "agree" && hasConf && conf >= 90 && ans.verify?.crossModel !== false) {
      return {
        tier: "blue",
        label: "Đồng thuận AI",
        detail: `${conf}%`,
        pillClass: "qm-tier-blue",
        dotClass: "qm-dot-blue",
        listClass: "qm-li-blue"
      };
    }

    // Tier 3 (Amber - Đáp án tạm): single-model AI draft or unlocked draft
    const who = ans.by === "user" ? "Bạn sửa"
      : ans.by === "gemini" ? "Gemini"
      : ans.by === "claude" ? "Claude"
      : (ans.by || "AI");
    return {
      tier: "amber",
      label: "Đáp án tạm",
      detail: hasConf ? `${who} (${conf}%)` : who,
      pillClass: "qm-status-draft qm-tier-amber",
      dotClass: "qm-dot-amber",
      listClass: "qm-li-amber"
    };
  }

  // --- #9 Helper: Mark eliminated options inside learning2ne1.com DOM without mutating form values ---
  function markEliminatedOptionsInDOM(doc = document, pageUrl = location.href, deduction = khoDeduction) {
    if (!doc || isMarkingEliminated) return 0;
    isMarkingEliminated = true;
    let markedCount = 0;
    try {
      const panels = Array.from(doc.querySelectorAll("#nd .form-ques"));
      if (!panels.length) return 0;
      const extracted = QuizCore.extractQuiz(doc, pageUrl);
      panels.forEach((panel, idx) => {
        const q = extracted[idx];
        if (!q) return;
        const qKey = QuizCore.keyOf(q);
        const wrongs = deduction?.provenFalse?.[qKey] || [];
        const eliminatedNorms = new Set();
        for (const w of wrongs) {
          if (Array.isArray(w?.value?.choices) && w.value.choices.length === 1) {
            const normChoice = normalizeText(w.value.choices[0]);
            if (normChoice) eliminatedNorms.add(normChoice);
          }
        }
        const labels = [...panel.querySelectorAll("label")].filter(el =>
          el.closest(".form-ques") === panel && el.querySelector('input[type="checkbox"],input[type="radio"]')
        );
        for (const label of labels) {
          const shouldElim = eliminatedNorms.size > 0 && eliminatedNorms.has(normalizeText(label.textContent));
          const hasElim = label.classList.contains("qm-eliminated-opt");
          if (shouldElim) markedCount++;
          if (shouldElim !== hasElim) {
            if (shouldElim) {
              label.classList.add("qm-eliminated-opt");
              label.setAttribute("data-qm-eliminated-label", "Đã loại");
              if (!label.getAttribute("title")) label.setAttribute("title", "Phương án này đã bị chứng minh sai qua suy luận điểm %");
            } else {
              label.classList.remove("qm-eliminated-opt");
              label.removeAttribute("data-qm-eliminated-label");
              if (label.getAttribute("title") === "Phương án này đã bị chứng minh sai qua suy luận điểm %") {
                label.removeAttribute("title");
              }
            }
          }
        }
      });
    } finally {
      isMarkingEliminated = false;
    }
    return markedCount;
  }

  // --- v3.0.0 Helper: Inline Per-Question Confidence Badge next to each .form-ques title ---
  // Inserts AFTER the title node (never inside it) so QuizCore.extractQuiz question text remains 100% pure.
  function renderInlineConfidenceBadgesInDOM(doc = document, pageUrl = location.href, opts = {}) {
    if (!doc || isMarkingEliminated) return 0;
    const deduction = opts.deduction !== undefined ? opts.deduction : khoDeduction;
    const resolveBank = opts.bankItemFor || bankItemFor;
    const resolveAns = opts.khoAnswerFor || khoAnswerFor;
    const verifier = opts.verifier !== undefined ? opts.verifier : globalThis.QuizVerifier;
    isMarkingEliminated = true;
    let rendered = 0;
    try {
      const panels = Array.from(doc.querySelectorAll("#nd .form-ques"));
      if (!panels.length) return 0;
      const extracted = QuizCore.extractQuiz(doc, pageUrl);
      panels.forEach((panel, idx) => {
        const q = extracted[idx];
        if (!q) return;
        const own = sel => [...panel.querySelectorAll(sel)].filter(el => el.closest(".form-ques") === panel);
        const title = own(".title, h5, #question")[0];
        if (!title || !title.parentNode) return;
        const bankItem = resolveBank(q);
        const ans = resolveAns(q, bankItem);
        const conf = classifyConfidence(q, ans, { bankItem, deduction, verifier });
        let badge = own(".qm-inline-conf-badge")[0] || null;
        if (conf.tier === "none") {
          if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
          return;
        }
        rendered++;
        const sig = `${conf.tier}|${conf.label}|${conf.detail}`;
        if (badge && badge.getAttribute("data-qm-sig") === sig) return;
        if (!badge) {
          badge = doc.createElement("span");
          badge.setAttribute("role", "status");
          title.parentNode.insertBefore(badge, title.nextSibling);
        }
        badge.className = `qm-inline-conf-badge qm-tier-${conf.tier}${conf.provenWrong ? " qm-tier-wrong" : ""}`;
        badge.setAttribute("data-tier", conf.tier);
        badge.setAttribute("data-qm-sig", sig);
        badge.setAttribute("title", conf.detail ? `${conf.label} (${conf.detail})` : conf.label);
        if (typeof badge.replaceChildren === "function") badge.replaceChildren();
        else badge.textContent = "";
        const dot = doc.createElement("span");
        dot.className = `qm-tl-dot ${conf.dotClass}`;
        dot.setAttribute("aria-hidden", "true");
        const txt = doc.createElement("span");
        txt.className = "qm-inline-conf-label";
        txt.textContent = conf.label;
        badge.appendChild(dot);
        badge.appendChild(txt);
        if (conf.detail) {
          const det = doc.createElement("span");
          det.className = "qm-inline-conf-detail";
          det.textContent = conf.detail;
          badge.appendChild(det);
        }
      });
    } finally {
      isMarkingEliminated = false;
    }
    return rendered;
  }

  function applyOverlayVisibility(hidden, persist = true) {
    const isHidden = !!hidden;
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.classList.toggle("qm-overlays-hidden", isHidden);
    }
    if (persist) {
      try { if (typeof localStorage !== "undefined") localStorage.setItem(OVERLAY_HIDDEN_KEY, isHidden ? "1" : "0"); } catch {}
    }
    return isHidden;
  }

  function toggleAllOverlays(silent = false) {
    const currentlyHidden = typeof document !== "undefined" && document.documentElement?.classList.contains("qm-overlays-hidden");
    const nextHidden = applyOverlayVisibility(!currentlyHidden, true);
    if (!silent) {
      showToast(nextHidden ? "Đã ẩn lớp phủ QuizMaster (bấm Alt+V để hiện lại)." : "Đã hiện lại lớp phủ QuizMaster.");
    }
    return nextHidden;
  }

  function loadHudPos() {
    try {
      if (typeof localStorage === "undefined") return {};
      const parsed = JSON.parse(localStorage.getItem(HUD_POS_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch { return {}; }
  }

  function saveHudPos(patch) {
    try {
      if (typeof localStorage === "undefined") return;
      const next = { ...loadHudPos(), ...patch };
      localStorage.setItem(HUD_POS_KEY, JSON.stringify(next));
    } catch {}
  }

  function clearPanelSelection(panel, q = null) {
    if (!panel) return false;
    const own = selector => [...panel.querySelectorAll(selector)].filter(el => el.closest('.form-ques') === panel);
    const change = el => {
      if (typeof Event === 'function') {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (typeof el.dispatchEvent === 'function') {
        el.dispatchEvent({ type: 'input', bubbles: true });
        el.dispatchEvent({ type: 'change', bubbles: true });
      }
    };
    const type = String(q?.type || '').toLowerCase();
    let cleared = false;
    if (type === 'match' || (!type && own('select').length)) {
      for (const sel of own('select')) {
        const emptyOpt = [...(sel.options || [])].find(o => !o.value || /^--/.test(QuizCore.clean(o.textContent || '')));
        const nextIdx = emptyOpt ? emptyOpt.index : 0;
        const targetVal = emptyOpt ? emptyOpt.value : '';
        if (sel.value !== targetVal || sel.selectedIndex !== nextIdx) cleared = true;
        sel.selectedIndex = nextIdx;
        sel.value = targetVal;
        change(sel);
      }
    } else if (type === 'sequences' || (!type && own('input.sequences_quiz').length)) {
      for (const el of own('input.sequences_quiz')) {
        if (el.checked) cleared = true;
        el.checked = false;
        change(el);
      }
    } else if (type === 'fill' || (!type && own('input[type="text"],textarea').length)) {
      for (const el of own('input[type="text"],textarea')) {
        if (String(el.value || '').trim()) cleared = true;
        el.value = '';
        change(el);
      }
    } else {
      for (const el of own('input[type="checkbox"],input[type="radio"]')) {
        if (el.checked) cleared = true;
        el.checked = false;
        change(el);
      }
    }
    return cleared;
  }

  globalThis.QuizHudHelpers = {
    classifyConfidence,
    markEliminatedOptionsInDOM,
    renderInlineConfidenceBadgesInDOM,
    applyOverlayVisibility,
    toggleAllOverlays,
    clearPanelSelection,
    loadHudPos,
    saveHudPos
  };

  // --- Utility: Normalize String for High-Accuracy Matching ---
  function normalizeText(text) { return QuizCore.normalize(text); }

  // Calculate similarity ratio
  function calculateSimilarity(str1, str2) {
    const s1 = normalizeText(str1);
    const s2 = normalizeText(str2);
    if (s1 === s2) return 1.0;
    if (s1.includes(s2) || s2.includes(s1)) {
      const minLen = Math.min(s1.length, s2.length);
      const maxLen = Math.max(s1.length, s2.length);
      return minLen / maxLen;
    }
    const words1 = new Set(s1.split(" ").filter(w => w.length > 2));
    const words2 = new Set(s2.split(" ").filter(w => w.length > 2));
    if (words1.size === 0 || words2.size === 0) return 0;
    let intersect = 0;
    for (const w of words1) {
      if (words2.has(w)) intersect++;
    }
    return (2.0 * intersect) / (words1.size + words2.size);
  }

  // --- Storage API ---
  async function loadBank() {
    let stored = {}, bundled = [];
    if (typeof chrome !== 'undefined' && chrome.storage?.local) stored = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] || {};
    else { try { stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch {} }
    try {
      const res = await fetch(chrome.runtime.getURL('default_bank.json'));
      if (res.ok) bundled = await res.json();
    } catch (err) { console.warn('[QuizMaster] Bundled bank unavailable', err); }
    questionBank = QuizCore.bankFrom(bundled, stored);
    await saveBank(questionBank);
    return questionBank;
  }

  async function saveBank(bank) {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.runtime.sendMessage({ type: 'quizmaster_merge', items: bank });
      if (!result?.ok) throw new Error(result?.error || 'Không lưu được ngân hàng.');
      questionBank = result.bank;
    } else {
      questionBank = bank;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(bank));
    }
    updateHudBankCount();
  }

  // --- UI Toast ---
  function showToast(msg, duration = 3500) {
    const existing = document.querySelector(".qm-toast");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.className = "qm-toast";
    toast.textContent = String(msg);
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(-10px)";
      toast.style.transition = "all 0.3s ease";
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }

  // =========================================================================
  // 1. CHỨC NĂNG TRÍCH XUẤT (Trên trang score_luyen_tap.html)
  // =========================================================================
  const collector = QuizCollector.create({ getBank: () => questionBank, saveBank, toast: showToast });
  function initScraperMode() { collector.init().catch(err => console.error('[QuizMaster]', err)); }

  // =========================================================================
  // 2. CHỨC NĂNG HỖ TRỢ LUYỆN TẬP (Trên trang luyentap.php)
  // =========================================================================
  function initPracticeHelper() {
    createFloatingHud();
    initPracticeLockoutGuard();
    startQuestionObserver();
    setupKeyboardShortcuts();
    setupPassiveAttemptTracker();
  }

  function initPracticeLockoutGuard() {
    if (!globalThis.QuizCollector?.lockout) return;
    const topicKey = QuizCore.topicKeyOf({ sourceUrl: location.href });
    if (!topicKey) return;
    const nd = document.getElementById("nd");
    if (nd && !document.getElementById("qm-practice-lockout-banner")) {
      const topBanner = document.createElement("div");
      topBanner.id = "qm-practice-lockout-banner";
      topBanner.className = "qm-lockout-banner";
      topBanner.setAttribute("role", "alert");
      topBanner.hidden = true;
      nd.prepend(topBanner);
    }
    refreshPracticeLockoutBanner().catch(() => {});
  }

  async function refreshPracticeLockoutBanner() {
    if (!globalThis.QuizCollector?.lockout) return;
    const topicKey = QuizCore.topicKeyOf({ sourceUrl: location.href });
    if (!topicKey) return;
    const lo = QuizCollector.lockout;
    const log = await lo.readLog();
    let topicTitle = "";
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
        const bits = (await chrome.storage.local.get("quizmaster_bits")).quizmaster_bits || {};
        topicTitle = bits[topicKey] || "";
      }
    } catch {}
    const nowMs = Date.now();
    const status = lo.computeStatus(log, topicKey, nowMs);
    const items = status.failCount >= 1 ? [{ topicKey, title: topicTitle, status }] : [];
    const topEl = document.getElementById("qm-practice-lockout-banner");
    const hudEl = document.getElementById("qm-hud-lockout");
    const visibleTop = lo.renderBanner(topEl, items, nowMs);
    const visibleHud = lo.renderBanner(hudEl, items, nowMs);
    if ((visibleTop || visibleHud) && !practiceLockoutTick) {
      practiceLockoutTick = setInterval(() => { refreshPracticeLockoutBanner().catch(() => {}); }, 1000);
    } else if (!visibleTop && !visibleHud && practiceLockoutTick) {
      clearInterval(practiceLockoutTick);
      practiceLockoutTick = null;
    }
  }

  // Theo dõi thụ động lựa chọn của chính người dùng trên trang luyện tập (KHÔNG tự nộp bài)
  // để khi người dùng tự nộp bài và trang trả về tổng điểm %, hệ thống tự suy luận Đúng/Sai.
  function readUserSelectionsFromDOM() {
    const panels = Array.from(document.querySelectorAll('#nd .form-ques'));
    if (!panels.length) return null;
    const extracted = QuizCore.extractQuiz(document, location.href);
    const attemptId = document.querySelector('input[name="id_de_luyen_tap"]')?.value || '';
    const items = [];
    panels.forEach((panel, idx) => {
      const q = extracted[idx];
      if (!q) return;
      const own = sel => [...panel.querySelectorAll(sel)].filter(el => el.closest('.form-ques') === panel);
      let value = null;
      if (q.type === 'match') {
        const selects = own('select');
        const pairs = [];
        selects.forEach((sel, si) => {
          const opt = sel.options?.[sel.selectedIndex];
          const bKey = opt ? QuizCore.clean(opt.textContent) : '';
          if (!sel.value || !bKey || /^--/.test(bKey)) return;
          const aObj = q.matchData?.colA?.[si];
          const bObj = q.matchData?.colB?.find(x => String(x.key) === bKey);
          if (aObj) pairs.push({ a: aObj.key, b: bObj?.key || bKey, colA: aObj.text, colB: bObj?.text || bKey });
        });
        if (pairs.length) value = { pairs };
      } else if (q.type === 'sequences') {
        const seqInputs = own('input.sequences_quiz');
        const seqChecked = !seqInputs.length || seqInputs.some(el => el.checked);
        const sortable = own('ul.sortable,ol.sortable,[id^="sortable"]')[0];
        const order = (seqChecked && sortable) ? [...sortable.querySelectorAll('li')].map(el => QuizCore.clean(el.textContent)).filter(Boolean) : [];
        if (order.length) value = { order };
      } else if (q.type === 'fill') {
        const blanks = own('input[type="text"],textarea').map(el => QuizCore.clean(el.value));
        if (blanks.some(Boolean)) value = { blanks };
      } else {
        const choices = [];
        own('label').forEach(lbl => {
          const inp = lbl.querySelector('input[type="checkbox"],input[type="radio"]');
          if (inp?.checked) {
            const txt = QuizCore.clean(lbl.textContent);
            if (txt) choices.push(txt);
          }
        });
        if (choices.length) value = { choices };
      }
      const key = QuizCore.keyOf(q);
      const sig = value && globalThis.QuizVerifier ? QuizVerifier.canonicalAnswer(q, value) : null;
      items.push({ key, questionId: q.questionId || '', type: q.type, value, sig });
    });
    if (!items.length) return null;
    const topicKey = QuizCore.topicKeyOf({ sourceUrl: location.href });
    const id = `att-${attemptId || Date.now()}-${topicKey || 't'}`;
    return { id, attemptId, topicKey, url: location.href, at: new Date().toISOString(), total: items.length, items };
  }

  let pendingSaveTimer = null;
  let runnerTelemetryTimer = null;
  let isSolvingAll = false;
  let runnerManagedBitId = '';

  function rememberPracticeSessionInfo() {
    try {
      sessionStorage.setItem('qm_last_practice_url', location.href);
      const u = new URL(location.href);
      const bid = u.searchParams.get('id_learning_bit_khoa_hoc') || '';
      if (bid) sessionStorage.setItem('qm_last_practice_bit', bid);
    } catch {}
  }

  function readLiveTimerText() {
    const candidates = document.querySelectorAll('#timer, #countdown, .timer, .countdown, [id*="time"], [class*="time"], .badge');
    for (const el of candidates) {
      if (el.closest && el.closest('#qm-assistant-root, #qm-collector-banner')) continue;
      const txt = QuizCore.clean(el.textContent || '');
      const m = txt.match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
      if (m) return m[1];
    }
    const bodyText = String(document.body?.innerText || document.body?.textContent || '').slice(0, 600);
    const m = bodyText.match(/\b(\d{1,2}:\d{2})\b/);
    return m ? m[1] : '';
  }

  function buildLiveRunnerSnapshot() {
    const panels = Array.from(document.querySelectorAll('#nd .form-ques'));
    const bodySnippet = String(document.body?.innerText || document.body?.textContent || '').slice(0, 1200);
    const info = globalThis.QuizRunner
      ? QuizRunner.parseUrlInfo(location.href, bodySnippet, panels.length)
      : { bitId: '', pageKind: 'other', lockMessage: '' };
    const bitId = info.bitId || runnerManagedBitId || (() => { try { return sessionStorage.getItem('qm_last_practice_bit') || ''; } catch { return ''; } })();
    const questions = [];
    let attemptId = document.querySelector('input[name="id_de_luyen_tap"]')?.value || '';
    if (panels.length) {
      const extracted = QuizCore.extractQuiz(document, location.href);
      const userSnap = readUserSelectionsFromDOM();
      const userByKey = new Map((userSnap?.items || []).map(it => [it.key, it]));
      attemptId = userSnap?.attemptId || attemptId;
      panels.forEach((panel, idx) => {
        const q = extracted[idx];
        if (!q) return;
        const key = QuizCore.keyOf(q);
        const bankItem = bankItemFor(q);
        const ans = khoAnswerFor(q, bankItem);
        const conf = classifyConfidence(q, ans, { bankItem, deduction: khoDeduction });
        const userPick = userByKey.get(key);
        const filled = !!(userPick && userPick.value);
        const filledPreview = filled
          ? (globalThis.QuizVerifier?.formatAnswerPreview ? QuizVerifier.formatAnswerPreview(q, userPick.value) : shortAnswer(q, userPick.value))
          : '';
        const khoPreview = ans?.value ? shortAnswer(q, ans.value) : '';
        const wrongs = khoDeduction?.provenFalse?.[key] || [];
        questions.push({
          index: idx + 1,
          questionId: q.questionId || '',
          key,
          stem: QuizCore.clean(q.question || '').slice(0, 140),
          type: q.type || 'multiplechoice',
          filled,
          filledPreview: String(filledPreview || '').slice(0, 90),
          khoPreview: String(khoPreview || '').slice(0, 90),
          tier: conf.tier,
          tierLabel: conf.label,
          tierDetail: conf.detail || '',
          locked: !!ans?.locked,
          eliminatedCount: wrongs.length
        });
      });
    }
    return {
      url: location.href,
      bitId,
      pageKind: info.pageKind,
      attemptId,
      timerText: panels.length ? readLiveTimerText() : '',
      questions
    };
  }

  function reportRunnerEvent(event, extra = {}) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return Promise.resolve(null);
    const snap = buildLiveRunnerSnapshot();
    return chrome.runtime.sendMessage({
      type: 'quizmaster_runner_report',
      event,
      ...snap,
      ...extra
    }).catch(() => null);
  }

  function scheduleRunnerTelemetry() {
    if (!runnerManagedBitId) return;
    clearTimeout(runnerTelemetryTimer);
    runnerTelemetryTimer = setTimeout(() => {
      reportRunnerEvent('snapshot').catch(() => {});
    }, 450);
  }

  async function savePendingAttemptSnapshotAsync() {
    const snap = readUserSelectionsFromDOM();
    if (!snap) return null;
    rememberPracticeSessionInfo();
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      await chrome.runtime.sendMessage({ type: 'quizmaster_pending_save', snap }).catch(async () => {
        await chrome.storage?.local?.set?.({ quizmaster_pending_attempt: snap }).catch(() => {});
      });
    } else if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ quizmaster_pending_attempt: snap }).catch(() => {});
    } else {
      try { localStorage.setItem('quizmaster_pending_attempt', JSON.stringify(snap)); } catch {}
    }
    return snap;
  }

  function savePendingAttemptSnapshot(immediate = false) {
    const write = () => {
      const snap = readUserSelectionsFromDOM();
      if (!snap) return;
      rememberPracticeSessionInfo();
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'quizmaster_pending_save', snap }).catch(() => {
          chrome.storage?.local?.set?.({ quizmaster_pending_attempt: snap }).catch(() => {});
        });
      } else if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.set({ quizmaster_pending_attempt: snap }).catch(() => {});
      } else {
        try { localStorage.setItem('quizmaster_pending_attempt', JSON.stringify(snap)); } catch {}
      }
      scheduleRunnerTelemetry();
    };
    if (immediate) { clearTimeout(pendingSaveTimer); write(); return; }
    clearTimeout(pendingSaveTimer);
    pendingSaveTimer = setTimeout(write, 250);
  }

  function setupPassiveAttemptTracker() {
    const nd = document.getElementById('nd') || document.body;
    nd.addEventListener('change', () => savePendingAttemptSnapshot(false), true);
    nd.addEventListener('input', () => savePendingAttemptSnapshot(false), true);
    nd.addEventListener('mouseup', () => savePendingAttemptSnapshot(false), true);
    document.addEventListener('submit', () => savePendingAttemptSnapshot(true), true);
    document.addEventListener('click', e => {
      const btn = e.target?.closest?.('button,input[type="submit"],a');
      if (btn && /nộp bài|nop bai|submit|hoàn thành/i.test(btn.textContent || btn.value || '')) {
        savePendingAttemptSnapshot(true);
        const snap = readUserSelectionsFromDOM();
        logRecord('submit_click', { items: snap?.items?.length || 0, filled: (snap?.items || []).filter(it => it.value).length, attemptId: snap?.attemptId || '', topic: snap?.topicKey || '', auto: !!runnerManagedBitId });
      }
    }, true);
    setTimeout(() => savePendingAttemptSnapshot(true), 800);
  }

  // Nhật ký ghi lượt (30 mục gần nhất) để xem được vì sao một lượt không vào Lịch sử: hiện ở tab Lịch sử lượt.
  async function logRecord(stage, extra = {}) {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
      const cur = (await chrome.storage.local.get('quizmaster_record_log')).quizmaster_record_log || [];
      cur.unshift({ at: new Date().toISOString(), page: location.pathname.split('/').pop(), stage, ...extra });
      await chrome.storage.local.set({ quizmaster_record_log: cur.slice(0, 30) });
    } catch {}
  }

  async function captureSubmittedScoreIfAny() {
    if (!globalThis.QuizVerifier) return;
    if (/luyentap\.php/i.test(location.pathname)) return;
    const resolveFallbackTopicKey = (pendingHint = null) => {
      const fromUrl = QuizCore.topicKeyOf({ sourceUrl: location.href });
      if (fromUrl) return fromUrl;
      const lastPractice = (() => { try { return sessionStorage.getItem('qm_last_practice_url') || ''; } catch { return ''; } })();
      const fromSession = lastPractice ? QuizCore.topicKeyOf({ sourceUrl: lastPractice }) : '';
      if (fromSession) return fromSession;
      const lastBit = (() => { try { return sessionStorage.getItem('qm_last_practice_bit') || ''; } catch { return ''; } })();
      if (lastBit && globalThis.QuizRunner) return QuizRunner.topicKeyFor(lastBit, location.hostname);
      if (pendingHint?.topicKey) return pendingHint.topicKey;
      const link = document.querySelector('a[href*="luyentap.php"]');
      if (link) {
        try { return QuizCore.topicKeyOf({ sourceUrl: new URL(link.getAttribute('href'), location.href).href }); } catch {}
      }
      return '';
    };

    const attemptInputEarly = document.querySelector('input[name="id_de_luyen_tap"]')?.value || '';
    const hintTopicKey = resolveFallbackTopicKey(null);
    let pending = null;
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const resolved = await chrome.runtime.sendMessage({
        type: 'quizmaster_pending_resolve',
        query: { attemptId: attemptInputEarly, topicKey: hintTopicKey }
      }).catch(() => null);
      pending = resolved?.entry || null;
    }
    if (!pending) {
      if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
        const legacy = (await chrome.storage.local.get('quizmaster_pending_attempt')).quizmaster_pending_attempt;
        if (legacy && (!hintTopicKey || !legacy.topicKey || legacy.topicKey === hintTopicKey)) {
          pending = legacy;
        }
      } else {
        try { pending = JSON.parse(localStorage.getItem('quizmaster_pending_attempt') || 'null'); } catch {}
      }
    }
    const isFreshPending = !!(pending?.items?.length && !pending.recorded && (Date.now() - Date.parse(pending.at || 0) <= 30 * 60 * 1000));
    const isScorePage = /score_luyen_tap|show_score/i.test(location.pathname);
    if (!isFreshPending && !isScorePage) return;
    logRecord('score_page', { fresh: isFreshPending, hasPending: !!pending, pendingRecorded: !!pending?.recorded, pendingAgeSec: pending?.at ? Math.round((Date.now() - Date.parse(pending.at)) / 1000) : null, items: pending?.items?.length || 0, attemptId: attemptInputEarly || '', topic: hintTopicKey });

    const tryExtract = async () => {
      const expectedTotal = isFreshPending ? pending.total : 10;
      const score = QuizVerifier.extractScoreFromDocument(document, expectedTotal);
      if (!score) return false;

      let lockoutNote = '';
      const topicKey = (isFreshPending ? pending.topicKey : '') || resolveFallbackTopicKey(pending);
      const bitId = (topicKey.split(':')[1] || '') || (() => { try { return sessionStorage.getItem('qm_last_practice_bit') || ''; } catch { return ''; } })();
      if (topicKey && globalThis.QuizCollector?.lockout) {
        const attemptInput = document.querySelector('input[name="id_de_luyen_tap"]')?.value || '';
        const outcomeId = isFreshPending
          ? pending.id
          : attemptInput
            ? `passive-${topicKey}-${attemptInput}`
            : `passive-${topicKey}-${score.scorePct}-${score.correct}-${score.total}`;
        const passiveGuardKey = `qm_lockout_seen_${location.pathname}_${outcomeId}`;
        const alreadySeen = (() => { try { return !isFreshPending && sessionStorage.getItem(passiveGuardKey) === '1'; } catch { return false; } })();
        if (!alreadySeen) {
          const savedLo = await QuizCollector.lockout.saveOutcome({
            id: outcomeId,
            topicKey,
            scorePct: score.scorePct,
            correct: score.correct,
            total: score.total,
            passed: score.scorePct >= 20,
            at: new Date().toISOString()
          });
          try { if (!isFreshPending) sessionStorage.setItem(passiveGuardKey, '1'); } catch {}
          if (savedLo?.added && score.scorePct < 20) {
            const st = QuizCollector.lockout.computeStatus(savedLo.log, topicKey);
            if (st.failCount >= 1) {
              lockoutNote = `Cảnh báo mốc 20%: đã dưới 20% ${st.failCount}/3 lượt liên tiếp (đạt >= 20% sẽ đặt lại về 0)`;
            }
          }
        }
      }

      let newlyLocked = 0;
      let newlyFlaggedWrong = 0;
      if (isFreshPending) {
        pending.recorded = true; // chỉ chặn chạy lặp trong trang này; chỉ đánh dấu "đã ghi" trong kho SAU khi ghi thành công
        const attempt = { ...pending, ...score, scoreParserVersion: 2, recordedAt: new Date().toISOString() };
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          // Service worker có thể đang ngủ: thử lại tối đa 3 lần; lượt có id cố định nên ghi lặp không bị đếm đôi.
          let res = null;
          for (let i = 0; i < 3 && !res?.ok; i++) {
            res = await chrome.runtime.sendMessage({ type: 'quizmaster_record_attempt', attempt }).catch(() => null);
            if (!res?.ok) await new Promise(r => setTimeout(r, 700 * (i + 1)));
          }
          logRecord(res?.ok ? 'recorded' : 'record_failed', { score: score.scorePct, error: res?.error || '' });
          if (res?.ok) {
            await chrome.runtime.sendMessage({ type: 'quizmaster_pending_mark_recorded', snap: pending }).catch(() => {});
            newlyLocked = Number(res.newlyLocked) || 0;
            const newlyUnlocked = Number(res.newlyUnlocked) || 0;
            newlyFlaggedWrong = Number(res.newlyFlaggedWrong) || 0;
            const parts = [`Đã ghi nhận lượt ${score.scorePct}% (${score.correct}/${score.total})`];
            if (newlyLocked) parts.push(`chứng minh & chốt +${newlyLocked} câu`);
            if (newlyUnlocked) parts.push(`bỏ chốt ngay +${newlyUnlocked} câu sai`);
            if (newlyFlaggedWrong) parts.push(`loại trừ +${newlyFlaggedWrong} đáp án sai`);
            if (lockoutNote) parts.push(lockoutNote);
            showToast(parts.join(' - '), lockoutNote ? 7000 : 5500);
          } else {
            showToast(`Chưa ghi được lượt ${score.scorePct}% vào Lịch sử (${res?.error || 'không liên lạc được với Extension'}). Tải lại trang kết quả này trong 30 phút để ghi lại.`, 9000);
            if (lockoutNote) showToast(lockoutNote, 6500);
          }
        }
      } else {
        // Trang điểm nhưng không có bài làm tương ứng: không thể ghi lượt (thiếu từng câu đã chọn). Báo rõ thay vì im lặng, mỗi trang một lần.
        const noPendKey = `qm_nopending_${location.pathname}_${score.scorePct}_${score.correct}`;
        let seenNo = false;
        try { seenNo = sessionStorage.getItem(noPendKey) === '1'; sessionStorage.setItem(noPendKey, '1'); } catch {}
        const noPendMsg = `Điểm ${score.scorePct}% chưa vào Lịch sử: không tìm thấy bài làm vừa nộp (cần làm bài khi QuizMaster đang bật và nộp trong 30 phút).`;
        if (lockoutNote) showToast(lockoutNote, 6500);
        if (!seenNo) { showToast(noPendMsg, 8000); logRecord('no_pending', { score: score.scorePct, attemptId: attemptInputEarly || '', topic: hintTopicKey }); }
      }
      if (isScorePage || isFreshPending) {
        reportRunnerEvent('score_recorded', {
          bitId,
          pageKind: 'score',
          scorePct: score.scorePct,
          correct: score.correct,
          total: score.total,
          newlyLocked,
          newlyFlaggedWrong
        }).catch(() => {});
      }
      return true;
    };

    if (await tryExtract()) return;
    // Trường hợp điểm % được render sau bằng AJAX
    let done = false;
    const obs = new MutationObserver(async () => {
      if (done) return;
      if (await tryExtract()) { done = true; obs.disconnect(); }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    setTimeout(() => { obs.disconnect(); if (!done) logRecord('score_not_parsed', { fresh: isFreshPending }); }, 5000);
  }

  function clampHudPosition(rootEl) {
    if (!rootEl) return;
    if (rootEl.style.left === "" && rootEl.style.top === "") return;
    const rect = rootEl.getBoundingClientRect();
    const maxLeft = Math.max(4, window.innerWidth - Math.max(rect.width, 64) - 4);
    const maxTop = Math.max(4, window.innerHeight - Math.max(rect.height, 40) - 4);
    const curLeft = parseFloat(rootEl.style.left);
    const curTop = parseFloat(rootEl.style.top);
    if (Number.isFinite(curLeft)) rootEl.style.left = Math.min(Math.max(4, curLeft), maxLeft) + "px";
    if (Number.isFinite(curTop)) rootEl.style.top = Math.min(Math.max(4, curTop), maxTop) + "px";
  }

  function createFloatingHud() {
    if (document.getElementById("qm-assistant-root")) return;

    const root = document.createElement("div");
    root.id = "qm-assistant-root";
    root.innerHTML = `
      <div class="qm-card" id="qm-card">
        <div class="qm-header" id="qm-header" title="Kéo để di chuyển bảng đối chiếu">
          <div class="qm-title-box">
            <span class="qm-logo-badge" aria-hidden="true">Q</span>
            <span class="qm-tl-dot qm-dot-none" id="qm-pill-dot" aria-hidden="true"></span>
            <span class="qm-title">Đối chiếu với Kho</span>
            <span class="qm-pill-summary" id="qm-pill-summary">Kho</span>
          </div>
          <div class="qm-header-actions">
            <button class="qm-icon-btn" id="qm-btn-minimize" title="Thu gọn / Mở rộng (Alt+H)" aria-label="Thu gọn hoặc mở rộng">-</button>
          </div>
        </div>
        <div id="qm-hud-lockout" class="qm-lockout-banner qm-hud-lockout" role="alert" hidden></div>
        <div class="qm-body">
          <div class="qm-question-meta">
            <span id="qm-progress-text">Đang đọc câu hỏi...</span>
            <span class="qm-type-tag" id="qm-type-tag"></span>
          </div>
          <p class="qm-q-text" id="qm-q-text"></p>
          <div id="qm-status-box" class="qm-status-pill qm-status-notfound qm-tier-none"></div>
          <div class="qm-answer-text" id="qm-answer-text"></div>
          <details class="qm-ai-list" id="qm-ai-list"><summary>Đáp án Kho cả bài</summary><ol id="qm-ai-list-items"></ol></details>
          <div class="qm-btn-grid">
            <button class="qm-btn qm-btn-primary" id="qm-btn-autofill" title="Phím tắt: Alt+A">Điền đáp án</button>
            <button class="qm-btn qm-btn-secondary" id="qm-btn-fillnext" title="Phím tắt: Alt+S">Điền & tiếp</button>
            <button class="qm-btn qm-btn-secondary" id="qm-btn-claude" title="Hỏi AI câu đang xem; đáp án lưu vào Kho dưới dạng đáp án tạm">Hỏi AI câu này</button>
            <button class="qm-btn qm-btn-secondary" id="qm-btn-ai-all" title="Hỏi AI các câu chưa có đáp án trong Kho; không điền, không nộp bài">Hỏi AI cả bài</button>
            <button class="qm-btn qm-btn-ghost qm-btn-full" id="qm-btn-solveall" title="Điền mọi câu theo đáp án Kho. Không tự nộp bài">Điền cả bài theo Kho</button>
            <button class="qm-btn qm-btn-ghost qm-btn-full" id="qm-btn-probe-isolate" title="Kỹ thuật dò đáp án sâu (0% khóa): giữ 2 câu neo 20%, tự tối ưu Dò nhóm (chốt 3-6 câu/lượt), dò câu trục phương trình (RREF + SAT) và tự xoay phương án cả 4 dạng câu hỏi">Dò đáp án chuẩn (Thông minh 20%+)</button>
            <button class="qm-btn qm-btn-ghost qm-btn-full" id="qm-btn-clear-locked" title="Bỏ chọn trên bài làm các câu Đã chốt, giữ lại các câu Đáp án tạm để nộp kiểm tra đúng/sai">Bỏ chọn các câu đã chốt</button>
          </div>
        </div>
        <div class="qm-footer">
          <span class="qm-shortcut-tip"><span class="qm-kbd">Alt+A</span> điền / <span class="qm-kbd">Alt+S</span> tiếp / <span class="qm-kbd">Alt+V</span> ẩn</span>
          <button type="button" class="qm-link" id="qm-btn-practice-offline">Mở Kho</button>
        </div>
      </div>
    `;
    document.body.appendChild(root);

    // Restore persisted position & collapsed state from localStorage
    const savedPos = loadHudPos();
    if (savedPos.minimized) {
      document.getElementById("qm-card").classList.add("qm-minimized");
      document.getElementById("qm-btn-minimize").textContent = "+";
    }
    if (Number.isFinite(savedPos.left) && Number.isFinite(savedPos.top)) {
      root.style.left = savedPos.left + "px";
      root.style.top = savedPos.top + "px";
      root.style.right = "auto";
      root.style.bottom = "auto";
      clampHudPosition(root);
    }

    makeDraggable(document.getElementById("qm-card"), document.getElementById("qm-header"));
    window.addEventListener("resize", () => clampHudPosition(root));

    document.getElementById("qm-btn-minimize").addEventListener("click", () => toggleMinimize());
    document.getElementById("qm-btn-autofill").addEventListener("click", () => autoFillCurrentQuestion(false));
    document.getElementById("qm-btn-fillnext").addEventListener("click", () => autoFillCurrentQuestion(true));
    document.getElementById("qm-btn-solveall").addEventListener("click", solveAllQuestions);
    document.getElementById("qm-btn-probe-isolate").addEventListener("click", () => runIsolationProbe());
    document.getElementById("qm-btn-clear-locked").addEventListener("click", clearLockedQuestions);
    document.getElementById("qm-btn-practice-offline").addEventListener("click", openOfflinePractice);
    document.getElementById("qm-btn-claude").addEventListener("click", askClaude);
    document.getElementById("qm-btn-ai-all").addEventListener("click", askAllAI);

    updateHudBankCount();
  }

  // Ảnh chụp do background (phím tắt) gửi về + lệnh điều khiển Trình chạy 3 Topic.
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
      if (msg?.type === "quizmaster_runner_cmd") {
        handleRunnerCommand(msg)
          .then(res => respond(res))
          .catch(err => respond({ ok: false, error: String(err?.message || err) }));
        return true;
      }
      const root = document.getElementById("qm-assistant-root");
      if (msg?.type === "quizmaster_shot_prepare") { if (root) root.style.visibility = "hidden"; return; }
      if (msg?.type !== "quizmaster_shot_done") return;
      if (root) root.style.visibility = "";
      if (msg.error) return showToast(`Không chụp được ảnh: ${msg.error}`);
      const a = document.createElement("a");
      a.href = msg.dataUrl;
      a.download = `quizmaster_${location.hostname}_${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      a.click();
      showToast("Đã chụp ảnh trang.");
    });
  }

  function updateHudBankCount() {
    const el = document.getElementById("qm-bank-count");
    if (el) el.textContent = `${Object.keys(questionBank).length} câu`;
  }

  let hudMorphTimer = null;
  function triggerHudMorph(card) {
    if (!card || !card.classList) return;
    if (hudMorphTimer) { clearTimeout(hudMorphTimer); hudMorphTimer = null; }
    card.classList.remove("is-morphing");
    card.classList.add("is-morphing");
    const clear = () => {
      card.classList.remove("is-morphing");
      if (hudMorphTimer) { clearTimeout(hudMorphTimer); hudMorphTimer = null; }
    };
    card.addEventListener("animationend", clear, { once: true });
    hudMorphTimer = setTimeout(clear, 180);
  }

  function toggleMinimize(forceState) {
    const card = document.getElementById("qm-card");
    const root = document.getElementById("qm-assistant-root");
    if (!card) return;
    const nextMin = typeof forceState === "boolean" ? forceState : !card.classList.contains("qm-minimized");
    card.classList.toggle("qm-minimized", nextMin);
    triggerHudMorph(card);
    const btn = document.getElementById("qm-btn-minimize");
    if (btn) btn.textContent = nextMin ? "+" : "-";
    clampHudPosition(root);
    saveHudPos({ minimized: nextMin });
  }

  function makeDraggable(element, handle) {
    let startX = 0, startY = 0, origLeft = 0, origTop = 0, moved = false;
    handle.onmousedown = dragMouseDown;

    function dragMouseDown(e) {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault();
      const root = element.parentElement;
      const rect = root.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      moved = false;
      document.addEventListener("mousemove", elementDrag);
      document.addEventListener("mouseup", closeDragElement);
      window.addEventListener("blur", closeDragElement);
    }

    function elementDrag(e) {
      e.preventDefault();
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true;
        element.classList.add("is-dragging");
        element.parentElement?.classList.add("is-dragging");
      }
      if (!moved) return;
      const root = element.parentElement;
      const maxLeft = Math.max(4, window.innerWidth - root.offsetWidth - 4);
      const maxTop = Math.max(4, window.innerHeight - root.offsetHeight - 4);
      const nextLeft = Math.min(Math.max(4, Math.round(origLeft + dx)), maxLeft);
      const nextTop = Math.min(Math.max(4, Math.round(origTop + dy)), maxTop);
      root.style.left = nextLeft + "px";
      root.style.top = nextTop + "px";
      root.style.bottom = "auto";
      root.style.right = "auto";
    }

    function closeDragElement() {
      document.removeEventListener("mousemove", elementDrag);
      document.removeEventListener("mouseup", closeDragElement);
      window.removeEventListener("blur", closeDragElement);
      element.classList.remove("is-dragging");
      const root = element.parentElement;
      root?.classList.remove("is-dragging");
      if (moved) {
        const left = parseInt(root.style.left, 10);
        const top = parseInt(root.style.top, 10);
        if (Number.isFinite(left) && Number.isFinite(top)) saveHudPos({ left, top });
      } else if (element.classList.contains("qm-minimized")) {
        toggleMinimize(false);
      }
    }
  }

  function getActiveQuestionPanel() {
    const panels = Array.from(document.querySelectorAll("#nd .form-ques"));
    if (panels.length === 0) return null;
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (p.style.display !== "none" && p.offsetParent !== null) {
        return { panel: p, index: i, total: panels.length };
      }
    }
    return { panel: panels[0], index: 0, total: panels.length };
  }

  function matchQuestionText(rawText, questionId) {
    if (questionId) {
      const exact = Object.values(questionBank).find(q => String(q.questionId) === String(questionId) && (!QuizCore.sourceHost(q) || QuizCore.sourceHost(q) === location.hostname) && normalizeText(q.question) === normalizeText(rawText) && QuizCore.status(q) === 'verified');
      if (exact) return { item: exact, confidence: 100 };
    }
    const duplicates = Object.values(questionBank).filter(q => normalizeText(q.question) === normalizeText(rawText));
    if (duplicates.length > 1) return null;
    const targetNorm = normalizeText(rawText);
    let bestMatch = null;
    let highestSim = 0;

    for (const key in questionBank) {
      const item = questionBank[key];
      if (QuizCore.status(item) !== "verified") continue;
      const sim = calculateSimilarity(rawText, item.question);
      if (sim > highestSim) {
        highestSim = sim;
        bestMatch = item;
      }
      if (sim >= 0.96) break;
    }

    if (highestSim >= 0.9) {
      return { item: bestMatch, confidence: Math.round(highestSim * 100) };
    }
    return null;
  }

  // Đáp án Kho của câu: đáp án đã lưu ở trang Kho (chốt/tạm), nếu chưa có thì đáp án máy chủ đã xác nhận.
  function khoAnswerFor(q, bankItem) {
    const d = khoDrafts[QuizCore.keyOf(q)];
    if (d && !d.deleted) return d;
    const value = bankItem && QuizCore.answerValueOf(bankItem);
    return value ? { value, by: "server", locked: true } : null;
  }
  function bankItemFor(q) { return matchQuestionText(q.question, q.questionId)?.item || null; }
  const typeName = { multiplechoice: "Trắc nghiệm", match: "Nối cột", sequences: "Sắp xếp", fill: "Điền từ" };
  function prettyAnswer(q, v) {
    const e = escapeHud;
    if (q.type === "match") return `<ul>${(v.pairs || []).map(p => { const a = q.matchData?.colA.find(x => x.key === p.a), b = q.matchData?.colB.find(x => x.key === p.b); return `<li><b>${e(p.a)}.</b> ${e(a?.text || "")} <span class="qm-arrow">→</span> <b>${e(p.b)}.</b> ${e(b?.text || "")}</li>`; }).join("")}</ul>`;
    if (q.type === "sequences") return `<ol>${(v.order || []).map(t => `<li>${e(t)}</li>`).join("")}</ol>`;
    if (q.type === "fill") return `<ul>${(v.blanks || []).map((t, i) => `<li><b>Ô ${i + 1}:</b> ${e(t)}</li>`).join("")}</ul>`;
    return `<ul>${(v.choices || []).map(t => `<li>✓ ${e(t)}</li>`).join("")}</ul>`;
  }
  function shortAnswer(q, v) {
    if (q.type === "match") return (v.pairs || []).map(p => `${p.a}-${p.b}`).join(", ");
    if (q.type === "sequences") return (v.order || []).map(t => (q.sequenceItems || []).indexOf(t) + 1 || "?").join(" → ");
    if (q.type === "fill") return (v.blanks || []).join(" | ");
    return (v.choices || []).map(t => (q.options || []).indexOf(t) + 1 || t).join(", ");
  }
  // Giải thích ngay trên khung đối chiếu: nhận diện dạng bài, công thức, các bước tính (giữ trạng thái mở khi khung vẽ lại).
  let hudExplainOpen = false;
  function explainHud(q, ans) {
    const e = globalThis.QuizVerifier?.explainQuestion?.(q);
    if (!e) return '';
    const kho = ans?.value && QuizVerifier.formatAnswerPreview ? QuizVerifier.formatAnswerPreview(q, ans.value) : '';
    const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '').split('|').sort().join('|');
    const diff = e.result && kho && norm(kho) !== norm(e.result);
    return `<details class="qm-explain-hud"${hudExplainOpen ? ' open' : ''}><summary>Giải thích: ${escapeHud(e.title)}${e.result ? ` <b>= ${escapeHud(e.result)}</b>` : ''}</summary>`
      + `<p><b>Nhận diện:</b> ${escapeHud(e.cue)}</p><p><b>Công thức:</b> ${escapeHud(e.formula)}</p>`
      + (e.steps.length ? `<ol>${e.steps.map(s => `<li>${escapeHud(s)}</li>`).join('')}</ol>` : '')
      + (e.sections || []).map(sec => `<p><b>${escapeHud(sec.title)}</b></p><ul>${(sec.items || []).map(x => `<li>${escapeHud(x)}</li>`).join('')}</ul>`).join('')
      + (diff ? `<p class="qm-explain-hud-warn">Kho ghi "${escapeHud(kho)}", khác kết quả tính "${escapeHud(e.result)}".</p>` : '')
      + '</details>';
  }

  function updateAssistantState() {
    const active = getActiveQuestionPanel();
    if (!active) return;
    const { index, total } = active;
    const progressEl = document.getElementById("practiceProgress");
    const progressLabel = progressEl ? progressEl.textContent.trim() : `Câu ${index + 1}/${total}`;
    document.getElementById("qm-progress-text").textContent = progressLabel;
    const q = QuizCore.extractQuiz(document, location.href)[index];
    const statusBox = document.getElementById("qm-status-box");
    const answerText = document.getElementById("qm-answer-text");
    if (!q) { currentMatchedItem = null; return; }
    document.getElementById("qm-type-tag").textContent = typeName[q.type] || q.type;
    document.getElementById("qm-q-text").textContent = q.question;
    const bankItem = bankItemFor(q);
    const ans = khoAnswerFor(q, bankItem);
    const conf = classifyConfidence(q, ans, { bankItem, deduction: khoDeduction });
    statusBox.className = `qm-status-pill ${conf.pillClass}`;
    statusBox.dataset.tier = conf.tier;
    statusBox.replaceChildren();
    const dot = document.createElement("span");
    dot.className = `qm-tl-dot ${conf.dotClass}`;
    dot.setAttribute("aria-hidden", "true");
    const lbl = document.createElement("span");
    lbl.className = "qm-tl-label";
    lbl.textContent = conf.label;
    statusBox.appendChild(dot);
    statusBox.appendChild(lbl);
    if (conf.detail) {
      const det = document.createElement("span");
      det.className = "qm-tl-detail";
      det.textContent = conf.detail;
      statusBox.appendChild(det);
    }
    const pillDot = document.getElementById("qm-pill-dot");
    if (pillDot) pillDot.className = `qm-tl-dot ${conf.dotClass}`;
    const pillSummary = document.getElementById("qm-pill-summary");
    if (pillSummary) pillSummary.textContent = `${index + 1}/${total} · ${conf.label}`;

    currentMatchedItem = ans ? claudeItem(q, ans.value) : null;
    const wrongs = khoDeduction?.provenFalse?.[QuizCore.keyOf(q)] || [];
    const wrongHtml = wrongs.length && globalThis.QuizVerifier
      ? `<p class="qm-muted" style="margin-top:6px;color:#b91c1c;font-size:11.5px;">Đã loại trừ (chấm sai): ${wrongs.map(w => escapeHud(QuizVerifier.formatAnswerPreview(q, w.value))).filter(Boolean).join('; ')}</p>`
      : '';
    answerText.innerHTML = (ans ? prettyAnswer(q, ans.value) : '<p class="qm-muted">Chưa có đáp án. Bấm "Hỏi AI câu này" hoặc mở Kho để nhập.</p>') + wrongHtml + explainHud(q, ans);
    answerText.querySelector('.qm-explain-hud')?.addEventListener('toggle', e => { hudExplainOpen = e.target.open; });
    markEliminatedOptionsInDOM(document, location.href, khoDeduction);
    renderInlineConfidenceBadgesInDOM(document, location.href);
  }

  function startQuestionObserver() {
    updateAssistantState();
    renderAIList();

    const nextBtn = document.getElementById("practiceNext");
    const prevBtn = document.getElementById("practicePrevious");
    if (nextBtn) nextBtn.addEventListener("click", () => setTimeout(updateAssistantState, 150));
    if (prevBtn) prevBtn.addEventListener("click", () => setTimeout(updateAssistantState, 150));

    const nd = document.getElementById("nd");
    if (nd) {
      const observer = new MutationObserver(() => {
        if (isMarkingEliminated) return;
        updateAssistantState();
        harvestFullExamQuestions();
      });
      observer.observe(nd, { attributes: true, subtree: true, childList: true });
    }

    setTimeout(harvestFullExamQuestions, 500);
  }

  // Quét và lưu trữ toàn bộ cấu trúc đầy đủ của tất cả các câu hỏi trên trang luyện tập
  function harvestFullExamQuestions() { collector.capture(); }

  // =========================================================================
  // 3. THUẬT TOÁN TỰ ĐỘNG ĐIỀN ĐÁP ÁN (AUTO-FILL CHO MỌI LOẠI CÂU)
  // =========================================================================
  function fillPanelWithItem(panel, index, item, extractedList = null) {
    if (!panel || !item || QuizCore.status(item) !== 'verified') return false;
    const own = selector => [...panel.querySelectorAll(selector)].filter(el => el.closest('.form-ques') === panel);
    const expected = QuizCore.expected(item);
    let filled = false;
    const change = el => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    if (item.type === 'match' && expected) {
      const allExtracted = extractedList || QuizCore.extractQuiz(document, location.href);
      const current = allExtracted.find(q => q.questionId === item.questionId) || allExtracted[index];
      const selects = own('select');
      let count = 0;
      for (const pair of item.matchData.pairs) {
        const ai = current?.matchData?.colA.findIndex(a => QuizCore.normalize(a.text) === QuizCore.normalize(pair.colA));
        const b = current?.matchData?.colB.find(b => QuizCore.normalize(b.text) === QuizCore.normalize(pair.colB));
        const select = selects[ai];
        const option = b && select && [...select.options].find(o => o.textContent.trim() === b.key);
        if (option) { select.value = option.value; change(select); count++; }
      }
      filled = count === selects.length && count > 0;
    } else if (item.type === 'sequences' && Array.isArray(expected)) {
      const sortable = own('ul.sortable,ol.sortable,[id^="sortable"]')[0];
      const remaining = sortable ? [...sortable.querySelectorAll('li')] : [];
      const sorted = expected.map(text => {
        const i = remaining.findIndex(el => QuizCore.normalize(el.textContent) === QuizCore.normalize(text));
        return i < 0 ? null : remaining.splice(i, 1)[0];
      });
      if (sortable && !remaining.length && sorted.length && sorted.every(Boolean)) {
        sorted.forEach(el => sortable.appendChild(el));
        own('input.sequences_quiz').forEach(el => { el.checked = true; change(el); });
        filled = true;
      }
    } else if (item.type === 'fill') {
      const inputs = own('input[type="text"],textarea');
      const blanks = item.blanks || [item.answer];
      inputs.forEach((input, i) => { if (blanks[i]) { input.value = blanks[i]; change(input); filled = true; } });
    } else if (Array.isArray(expected)) {
      let count = 0;
      own('label').forEach(label => {
        const input = label.querySelector('input[type="checkbox"],input[type="radio"]');
        if (!input) return;
        input.checked = expected.some(ans => QuizCore.normalize(ans) === QuizCore.normalize(label.textContent));
        if (input.checked) count++;
        change(input);
      });
      filled = count === expected.length;
    }
    return filled;
  }

  function autoFillCurrentQuestion(andNext = false) {
    const active = getActiveQuestionPanel();
    if (!active || !currentMatchedItem || QuizCore.status(currentMatchedItem) !== 'verified') {
      showToast('Chưa có đáp án đầy đủ đã xác nhận cho câu này.');
      return false;
    }
    const filled = fillPanelWithItem(active.panel, active.index, currentMatchedItem);
    if (!filled) showToast('Chưa đối chiếu đủ các lựa chọn. Hãy kiểm tra câu hỏi.');
    if (filled && andNext) setTimeout(() => document.getElementById('practiceNext')?.click(), 200);
    return filled;
  }

  // Hỏi AI (Claude/Gemini theo cài đặt) rồi lưu vào Kho làm đáp án tạm. Không ghi đè câu đã chốt.
  async function askAIFor(q) {
    const key = QuizCore.keyOf(q);
    if (khoDrafts[key]?.locked) return;
    const res = await chrome.runtime.sendMessage({ type: "quizmaster_ai_ask", question: q });
    if (!res?.ok) throw new Error(res?.error || "Mất kết nối với tiện ích.");
    const saved = await chrome.runtime.sendMessage({ type: "quizmaster_ai_save", key, draft: { ...res.draft, locked: false } });
    if (!saved?.ok) throw new Error(saved?.error || "Không lưu được vào Kho.");
    khoDrafts[key] = saved.draft;
  }
  async function askClaude() {
    const active = getActiveQuestionPanel();
    const btn = document.getElementById("qm-btn-claude");
    if (!active || !/luyentap\.php/.test(location.pathname)) return showToast("Chỉ dùng được ở trang luyện tập.");
    const q = QuizCore.extractQuiz(document, location.href)[active.index];
    if (!q?.questionId) return showToast("Không đọc được câu hỏi.");
    if (khoDrafts[QuizCore.keyOf(q)]?.locked) return showToast("Câu này đã chốt trong Kho. Bỏ chốt ở trang Kho nếu muốn hỏi lại.");
    btn.disabled = true; btn.textContent = "Đang hỏi…";
    try { await askAIFor(q); updateAssistantState(); renderAIList(); }
    catch (err) { showToast(`AI: ${err.message}`); }
    finally { btn.disabled = false; btn.textContent = "Hỏi AI câu này"; }
  }
  // Hỏi lần lượt các câu chưa có đáp án Kho; dừng ở lỗi key/credit/hạn mức. Không điền, không nộp.
  async function askAllAI() {
    const btn = document.getElementById("qm-btn-ai-all");
    if (!/luyentap\.php/.test(location.pathname)) return showToast("Chỉ dùng được ở trang luyện tập.");
    const all = QuizCore.extractQuiz(document, location.href).filter(q => q.questionId && !khoAnswerFor(q, bankItemFor(q)));
    if (!all.length) { renderAIList(); return showToast("Mọi câu đã có đáp án trong Kho."); }
    btn.disabled = true;
    let failed = 0;
    for (const [i, q] of all.entries()) {
      btn.textContent = `Đang hỏi ${i + 1}/${all.length}…`;
      if (i) await new Promise(r => setTimeout(r, QuizAI.PACE_MS));
      try { await askAIFor(q); renderAIList(); updateAssistantState(); }
      catch (err) { failed++; showToast(`AI: ${err.message}`); if (QuizAI.isFatal(err.message)) break; }
    }
    btn.disabled = false; btn.textContent = "Hỏi AI cả bài";
    if (!failed) showToast("Đã có đáp án cho cả bài trong Kho. Xem danh sách để đối chiếu; tool không tự nộp bài.");
  }
  function renderAIList() {
    const list = document.getElementById("qm-ai-list-items");
    if (!list) return;
    const quiz = QuizCore.extractQuiz(document, location.href);
    list.innerHTML = quiz.map((q, i) => {
      const bankItem = bankItemFor(q);
      const ans = khoAnswerFor(q, bankItem);
      const conf = classifyConfidence(q, ans, { bankItem, deduction: khoDeduction });
      return `<li value="${i + 1}" class="${conf.listClass}">${ans ? escapeHud(shortAnswer(q, ans.value)) : "-"}</li>`;
    }).join("");
  }
  function escapeHud(text) { const d = document.createElement("div"); d.textContent = String(text); return d.innerHTML; }
  // Đổi câu trả lời của Claude sang dạng mục ngân hàng để dùng lại nút Điền đáp án.
  function claudeItem(q, v) {
    const base = { ...q, answerStatus: "verified", aiDraft: true };
    if (q.type === "match") {
      const text = (col, key) => q.matchData[col].find(x => x.key === key)?.text || "";
      const pairs = (v.pairs || []).map(p => ({ colA: text("colA", p.a), colB: text("colB", p.b), letter: p.a, num: p.b }));
      return { ...base, matchData: { ...q.matchData, pairs }, answer: pairs.map(p => `${p.letter}-${p.num}`).join(", ") };
    }
    if (q.type === "sequences") return { ...base, correctSequence: v.order, answer: v.order.join(" → ") };
    if (q.type === "fill") return { ...base, blanks: v.blanks, answer: v.blanks.join(" | ") };
    return { ...base, correctAnswers: v.choices, answer: v.choices.join(" | ") };
  }

  function highlightSubmitButton(scrollIntoView = true) {
    if (!globalThis.QuizRunner?.findSubmitButton) return false;
    const btn = QuizRunner.findSubmitButton(document);
    if (!btn) return false;
    btn.classList.add("qm-submit-highlight");
    if (scrollIntoView && typeof btn.scrollIntoView === "function") {
      try { btn.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {}
    }
    setTimeout(() => btn.classList.remove("qm-submit-highlight"), 4500);
    return true;
  }

  // Tự động điền cả 10 câu theo Kho (KHÔNG BAO GIỜ tự bấm Nộp bài)
  async function solveAllQuestions(opts = {}) {
    if (isSolvingAll) return { ok: true, busy: true };
    const panels = Array.from(document.querySelectorAll("#nd .form-ques"));
    if (panels.length === 0) {
      const bodySnippet = String(document.body?.innerText || document.body?.textContent || '').slice(0, 1200);
      const lockMsg = globalThis.QuizRunner?.detectLmsLockoutMessage
        ? QuizRunner.detectLmsLockoutMessage(location.href, bodySnippet, 0)
        : '';
      if (lockMsg) {
        await reportRunnerEvent("lms_locked", {
          bitId: opts?.bitId || runnerManagedBitId,
          pageKind: "lms_locked",
          lockMessage: lockMsg
        });
        return { ok: false, lmsLocked: true, error: lockMsg };
      }
      return { ok: false, error: "Không thấy danh sách câu hỏi trên trang." };
    }
    const fromRunner = !!opts?.fromRunner;
    isSolvingAll = true;
    try {
      rememberPracticeSessionInfo();
      const extracted = QuizCore.extractQuiz(document, location.href);
      if (!fromRunner) showToast("Đang tự động điền toàn bộ câu hỏi trong bài...");
      let filledCount = 0;
      const stepDelay = fromRunner ? 60 : 180;
      const nextDelay = fromRunner ? 80 : 260;

      for (let i = 0; i < panels.length; i++) {
        const q = extracted[i];
        const bankItem = q ? bankItemFor(q) : null;
        const ans = q ? khoAnswerFor(q, bankItem) : null;
        const item = q && ans?.value ? claudeItem(q, ans.value) : null;
        if (item && fillPanelWithItem(panels[i], i, item, extracted)) {
          filledCount++;
        }
        if (fromRunner && (i === 0 || (i + 1) % 3 === 0 || i === panels.length - 1)) {
          reportRunnerEvent("filling_progress", {
            bitId: opts.bitId || runnerManagedBitId,
            fillProgress: { done: i + 1, total: panels.length }
          }).catch(() => {});
        }
        const nextBtn = document.getElementById("practiceNext");
        if (nextBtn && i < panels.length - 1) {
          nextBtn.click();
          await new Promise(r => setTimeout(r, nextDelay));
        } else if (stepDelay) {
          await new Promise(r => setTimeout(r, stepDelay));
        }
      }
      updateAssistantState();
      renderAIList();
      await savePendingAttemptSnapshotAsync();
      await reportRunnerEvent("ready_review", {
        bitId: opts.bitId || runnerManagedBitId,
        fillProgress: { done: filledCount, total: panels.length }
      });
      if (!fromRunner) {
        showToast(`Đã điền ${filledCount}/${panels.length} câu theo Kho. Hệ thống không tự nộp bài, hãy kiểm tra lại rồi bấm Nộp bài.`);
      }
      return { ok: true, filled: filledCount, total: panels.length };
    } finally {
      isSolvingAll = false;
    }
  }

  async function runIsolationProbe(opts = {}) {
    if (isSolvingAll) return { ok: true, busy: true };
    const panels = Array.from(document.querySelectorAll("#nd .form-ques"));
    if (panels.length === 0) {
      const bodySnippet = String(document.body?.innerText || document.body?.textContent || '').slice(0, 1200);
      const lockMsg = globalThis.QuizRunner?.detectLmsLockoutMessage
        ? QuizRunner.detectLmsLockoutMessage(location.href, bodySnippet, 0)
        : '';
      if (lockMsg) {
        await reportRunnerEvent("lms_locked", {
          bitId: opts?.bitId || runnerManagedBitId,
          pageKind: "lms_locked",
          lockMessage: lockMsg
        });
        return { ok: false, lmsLocked: true, error: lockMsg };
      }
      if (!opts?.fromRunner) showToast("Không thấy danh sách câu hỏi trên trang.");
      return { ok: false, error: "Không thấy danh sách câu hỏi trên trang." };
    }
    if (typeof QuizVerifier?.planIsolationProbe !== "function") {
      return await solveAllQuestions(opts);
    }
    const fromRunner = !!opts?.fromRunner;
    isSolvingAll = true;
    try {
      rememberPracticeSessionInfo();
      const extracted = QuizCore.extractQuiz(document, location.href);
      let lockoutFailCount = Number.isFinite(Number(opts?.lockoutFailCount)) ? Number(opts.lockoutFailCount) : 0;
      if (!Number.isFinite(Number(opts?.lockoutFailCount)) && globalThis.QuizCollector?.lockout?.readLog) {
        try {
          const loLog = await QuizCollector.lockout.readLog();
          const topicKey = QuizCore.topicKeyOf({ sourceUrl: location.href });
          const loSt = topicKey ? QuizCollector.lockout.computeStatus(loLog, topicKey) : null;
          lockoutFailCount = Number(loSt?.failCount) || 0;
        } catch {}
      }
      const answersByKey = {};
      for (const q of extracted) {
        if (!q) continue;
        const k = QuizCore.keyOf(q);
        const bankItem = bankItemFor(q);
        const ans = khoAnswerFor(q, bankItem);
        if (ans) answersByKey[k] = ans;
      }
      let attempts = [];
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
          const attStore = await chrome.storage.local.get("quizmaster_attempts");
          if (Array.isArray(attStore?.quizmaster_attempts)) attempts = attStore.quizmaster_attempts;
        }
      } catch {}
      const plan = QuizVerifier.planIsolationProbe(extracted, {
        answersByKey,
        deduction: khoDeduction || {},
        attempts,
        lockoutFailCount,
        focusKey: String(opts?.focusKey || ""),
        strategy: "adaptive",
        keyOf: q => QuizCore.keyOf(q)
      });

      const stepDelay = fromRunner ? 45 : 100;
      const nextDelay = fromRunner ? 60 : 140;
      let filledCount = 0;

      for (let i = 0; i < panels.length; i++) {
        const q = extracted[i];
        const plannedVal = plan.fillMap[i];
        if (q && plannedVal) {
          const item = claudeItem(q, plannedVal);
          if (item && fillPanelWithItem(panels[i], i, item, extracted)) filledCount++;
        } else if (q) {
          clearPanelSelection(panels[i], q);
        }
        if (fromRunner && (i === 0 || (i + 1) % 3 === 0 || i === panels.length - 1)) {
          reportRunnerEvent("filling_progress", {
            bitId: opts.bitId || runnerManagedBitId,
            fillProgress: { done: i + 1, total: panels.length }
          }).catch(() => {});
        }
        const nextBtn = document.getElementById("practiceNext");
        if (nextBtn && i < panels.length - 1) {
          nextBtn.click();
          await new Promise(r => setTimeout(r, nextDelay));
        } else if (stepDelay) {
          await new Promise(r => setTimeout(r, stepDelay));
        }
      }
      updateAssistantState();
      renderAIList();
      await savePendingAttemptSnapshotAsync();
      await reportRunnerEvent("ready_review", {
        bitId: opts.bitId || runnerManagedBitId,
        fillProgress: { done: filledCount, total: panels.length },
        probeSummary: plan.summary
      });
      if (!fromRunner) {
        showToast(plan.summary, 6500);
      }
      return { ok: true, filled: filledCount, total: panels.length, probeMode: plan.mode, summary: plan.summary };
    } finally {
      isSolvingAll = false;
    }
  }

  async function clearLockedQuestions() {
    const panels = Array.from(document.querySelectorAll("#nd .form-ques"));
    if (!panels.length) {
      showToast("Không thấy danh sách câu hỏi trên trang.");
      return { ok: false, lockedTotal: 0, cleared: 0, remainingFilled: 0 };
    }
    const extracted = QuizCore.extractQuiz(document, location.href);
    let lockedTotal = 0;
    let clearedCount = 0;
    for (let i = 0; i < panels.length; i++) {
      const q = extracted[i];
      if (!q) continue;
      const bankItem = bankItemFor(q);
      const ans = khoAnswerFor(q, bankItem);
      const conf = classifyConfidence(q, ans, { bankItem, deduction: khoDeduction });
      if (ans?.locked || conf.tier === 'green') {
        lockedTotal++;
        if (clearPanelSelection(panels[i], q)) clearedCount++;
      }
    }
    const snap = await savePendingAttemptSnapshotAsync();
    const remainingFilled = (snap?.items || []).filter(it => Boolean(it?.value)).length;
    updateAssistantState();
    renderAIList();
    reportRunnerEvent("snapshot").catch(() => {});
    if (lockedTotal === 0) {
      showToast("Bài này chưa có câu nào Đã chốt để bỏ chọn.");
    } else if (remainingFilled > 0) {
      showToast(`Đã bỏ chọn ${clearedCount}/${lockedTotal} câu đã chốt · Giữ lại ${remainingFilled} câu đáp án tạm để nộp kiểm tra.`, 4500);
    } else {
      showToast(`Đã bỏ chọn ${clearedCount}/${lockedTotal} câu đã chốt (hiện chưa có câu đáp án tạm nào được điền trên bài).`, 4500);
    }
    return { ok: true, lockedTotal, cleared: clearedCount, remainingFilled };
  }

  async function handleRunnerCommand(msg) {
    const action = String(msg?.action || "");
    if (msg?.bitId) runnerManagedBitId = String(msg.bitId);
    if (action === "fill_all") {
      if (msg.probeMode === true) {
        return await runIsolationProbe({ fromRunner: true, bitId: msg.bitId || runnerManagedBitId, focusKey: msg.focusKey || "", lockoutFailCount: msg.lockoutFailCount });
      }
      return await solveAllQuestions({ fromRunner: true, bitId: msg.bitId || runnerManagedBitId });
    }
    if (action === "continue_practice") {
      const bitId = String(msg.bitId || runnerManagedBitId || "");
      const fallbackUrl = msg.targetUrl || (bitId && globalThis.QuizRunner ? QuizRunner.topicPracticeUrl(bitId, location.hostname) : "");
      const found = globalThis.QuizRunner
        ? QuizRunner.findContinuePracticeAction(document, bitId, fallbackUrl)
        : { kind: "navigate", href: fallbackUrl };
      if (found.kind === "click_link" || found.kind === "click_button") {
        found.element.click();
        return { ok: true, navigated: true, via: found.kind };
      }
      if (found.href) {
        location.href = found.href;
        return { ok: true, navigated: true, via: "navigate", url: found.href };
      }
      return { ok: false, error: "Không tìm thấy liên kết Tiếp tục luyện tập." };
    }
    if (action === "focus_submit") {
      const highlighted = highlightSubmitButton(true);
      await reportRunnerEvent("snapshot", { bitId: msg.bitId || runnerManagedBitId });
      return { ok: true, highlighted };
    }
    if (action === "submit_practice") {
      if (!/\/view\/luyentap\.php$/i.test(location.pathname)) {
        return { ok: false, error: "Chỉ cho phép tự nộp trên trang luyện tập luyentap.php." };
      }
      await savePendingAttemptSnapshotAsync();
      const form = globalThis.QuizRunner?.findPracticeForm ? QuizRunner.findPracticeForm(document) : document.querySelector('form[action*="score_luyen_tap"]');
      const btn = globalThis.QuizRunner?.findSubmitButton ? QuizRunner.findSubmitButton(document) : null;
      if (!btn && !form) {
        return { ok: false, error: "Không tìm thấy nút hoặc biểu mẫu Nộp bài trên trang luyện tập." };
      }
      if (form) {
        const seqInp = form.querySelector('input[name="practice_submit_event_sequence"]');
        if (seqInp && (!seqInp.value || seqInp.value === '0')) seqInp.value = '1';
        const atInp = form.querySelector('input[name="practice_submit_event_at"]');
        if (atInp) atInp.value = new Date().toISOString();
      }
      if (btn) btn.click();
      // Nếu trang hiện hộp thoại xác nhận trong DOM (Bootstrap/Swal), bấm xác nhận sau 350ms
      setTimeout(() => {
        if (!/\/view\/luyentap\.php$/i.test(location.pathname)) return;
        const confirmBtn = globalThis.QuizRunner?.findConfirmModalButton ? QuizRunner.findConfirmModalButton(document) : null;
        if (confirmBtn) confirmBtn.click();
      }, 350);
      // Chrome tự hủy window.confirm() ở tab nền -> nếu sau 950ms vẫn chưa rời luyentap.php thì nộp trực tiếp form score_luyen_tap
      setTimeout(() => {
        if (!/\/view\/luyentap\.php$/i.test(location.pathname)) return;
        const targetForm = form || document.querySelector('form[action*="score_luyen_tap"]');
        if (!targetForm) return;
        try {
          const seqInp = targetForm.querySelector('input[name="practice_submit_event_sequence"]');
          if (seqInp && (!seqInp.value || seqInp.value === '0')) seqInp.value = '1';
          const atInp = targetForm.querySelector('input[name="practice_submit_event_at"]');
          if (atInp) atInp.value = new Date().toISOString();
          HTMLFormElement.prototype.submit.call(targetForm);
        } catch {}
      }, 950);
      return { ok: true, submitted: true };
    }
    if (action === "snapshot") {
      await reportRunnerEvent("snapshot", { bitId: msg.bitId || runnerManagedBitId });
      return { ok: true };
    }
    return { ok: false, error: `Lệnh không hỗ trợ: ${action}` };
  }

  async function initRunnerBridge() {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage || !globalThis.QuizRunner) return;
    const panelCount = document.querySelectorAll("#nd .form-ques").length;
    const bodySnippet = String(document.body?.innerText || document.body?.textContent || "").slice(0, 1200);
    const info = QuizRunner.parseUrlInfo(location.href, bodySnippet, panelCount);
    const fallbackBit = info.bitId || (() => { try { return sessionStorage.getItem("qm_last_practice_bit") || ""; } catch { return ""; } })();
    const hello = await chrome.runtime.sendMessage({
      type: "quizmaster_runner_hello",
      url: location.href,
      bitId: fallbackBit,
      questionCount: panelCount,
      bodySnippet
    }).catch(() => null);
    if (!hello?.ok || !hello.managed) return;
    runnerManagedBitId = String(hello.bitId || fallbackBit || "");
    if (hello.command === "fill_all") {
      if (hello.probeMode === true) {
        setTimeout(() => { runIsolationProbe({ fromRunner: true, bitId: runnerManagedBitId, focusKey: hello.focusKey || "", lockoutFailCount: hello.lockoutFailCount }).catch(() => {}); }, 450);
      } else {
        setTimeout(() => { solveAllQuestions({ fromRunner: true, bitId: runnerManagedBitId }).catch(() => {}); }, 450);
      }
    } else if (hello.command === "continue_practice") {
      setTimeout(() => { handleRunnerCommand({ action: "continue_practice", bitId: runnerManagedBitId, targetUrl: hello.targetUrl }).catch(() => {}); }, 450);
    } else if (hello.command === "snapshot") {
      setTimeout(() => { reportRunnerEvent("snapshot", { bitId: runnerManagedBitId }).catch(() => {}); }, 350);
    }
  }

  let globalOverlayShortcutBound = false;
  function bindOverlayToggleShortcut() {
    if (globalOverlayShortcutBound || typeof window === "undefined") return;
    globalOverlayShortcutBound = true;
    try {
      if (typeof localStorage !== "undefined" && localStorage.getItem(OVERLAY_HIDDEN_KEY) === "1") {
        applyOverlayVisibility(true, false);
      }
    } catch {}
    window.addEventListener("keydown", (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyV") {
        e.preventDefault();
        toggleAllOverlays(false);
      }
    });
  }

  function setupKeyboardShortcuts() {
    bindOverlayToggleShortcut();
    window.addEventListener("keydown", (e) => {
      if (e.altKey && e.code === "KeyA") {
        e.preventDefault();
        autoFillCurrentQuestion(false);
      }
      if (e.altKey && e.code === "KeyS") {
        e.preventDefault();
        autoFillCurrentQuestion(true);
      }
      if (e.altKey && e.code === "KeyH") {
        e.preventDefault();
        toggleMinimize();
      }
    });
  }

  function openOfflinePractice() {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
      window.open(chrome.runtime.getURL("practice.html"), "_blank");
    } else {
      showToast("Vui lòng mở file index.html trong thư mục để luyện tập offline!");
    }
  }

  // --- Bootstrapper ---
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    loadBank().then(async () => {
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
          const stored = await chrome.storage.local.get([QuizAI.ANSWERS_KEY, 'quizmaster_deduction']);
          khoDrafts = stored[QuizAI.ANSWERS_KEY] || {};
          khoDeduction = stored.quizmaster_deduction || {};
        }
      } catch {}
      if (typeof chrome !== "undefined" && chrome.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes[QuizAI.ANSWERS_KEY]) {
            khoDrafts = changes[QuizAI.ANSWERS_KEY].newValue || {};
            if (document.getElementById("qm-assistant-root")) { updateAssistantState(); renderAIList(); }
          }
          if (area === 'local' && changes.quizmaster_deduction) {
            khoDeduction = changes.quizmaster_deduction.newValue || {};
            if (document.getElementById("qm-assistant-root")) { updateAssistantState(); renderAIList(); }
            else markEliminatedOptionsInDOM(document, location.href, khoDeduction);
          }
          if (area === 'local' && changes.quizmaster_lockout_log) {
            refreshPracticeLockoutBanner().catch(() => {});
          }
          // "Xóa dữ liệu trên máy này" ở trang Kho: bỏ ngay bản cũ đang giữ trong bộ nhớ tab, nếu không lần quét kế tiếp sẽ ghi lại dữ liệu đã xóa.
          if (area === 'local' && changes.quizmaster_epoch) { questionBank = {}; khoDrafts = {}; khoDeduction = {}; updateHudBankCount(); if (document.getElementById("qm-assistant-root")) { updateAssistantState(); renderAIList(); } return; }
          if (area === 'local' && changes[STORAGE_KEY]) {
            questionBank = changes[STORAGE_KEY].newValue === undefined ? {} : QuizCore.bankFrom(questionBank, changes[STORAGE_KEY].newValue);
            updateHudBankCount();
          }
        });
      }
      // #20 Multi-Course discovery across mycourses.html, chude_<id>.html, luyentap.php, etc.
      if (globalThis.QuizCollector?.courses) {
        QuizCollector.courses.discoverAndSave(document, location.href).catch(() => {});
      }
      bindOverlayToggleShortcut();
      const path = window.location.pathname.toLowerCase();
      const isScoreRoute = /score|show_score/.test(path);
      if (isScoreRoute) {
        captureSubmittedScoreIfAny().catch(() => {});
      }
      const hasTopicLinks = !!document.querySelector('a[href*="luyentap.php"]');
      if (path.includes("score") || path.includes("luyentap") || path.includes("luyen_tap") || /chude_\d+/.test(path) || hasTopicLinks || document.querySelector(".practice-question-row")) {
        initScraperMode();
      }
      if (path.includes("luyentap") || document.getElementById("practicePager") || document.getElementById("nd")) {
        initPracticeHelper();
      }
      if (!isScoreRoute) {
        captureSubmittedScoreIfAny().catch(() => {});
      }
      initRunnerBridge().catch(() => {});
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: "quizmaster_sync_if_stale", maxAgeMs: 25000 }).catch(() => {});
      }
    });
  }

})();
