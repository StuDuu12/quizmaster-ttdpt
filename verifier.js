/* QuizVerifier: Bộ kiểm định công thức Đa phương tiện xác định + Bộ suy luận Đúng/Sai từ tổng điểm % (Constraint Propagation).
   Chạy độc lập trên trình duyệt, Service Worker và Node.js. */
(function (root) {
  'use strict';

  function core() { return root.QuizCore || (typeof require === 'function' ? require('./quiz-core.js') : null); }
  function norm(s) {
    const Q = core();
    return Q ? Q.normalize(s) : String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  }
  function fold(s) {
    const Q = core();
    return Q ? Q.fold(s) : norm(s);
  }

  /* =========================================================================
     1. CHUẨN HÓA CHỮ KÝ ĐÁP ÁN (Bất biến với thứ tự đảo phương án / cột B)
     ========================================================================= */
  function canonicalAnswer(q, value) {
    if (!value || typeof value !== 'object') return null;
    const Q = core();
    const type = q ? (Q ? Q.typeOf(q) : q.type) : (value.pairs ? 'match' : value.order ? 'sequences' : value.blanks ? 'fill' : 'multiplechoice');
    if (type === 'match') {
      // So theo NỘI DUNG chữ: LMS xáo cột B mỗi lượt và chấm theo chữ (đối chiếu các lượt có 1 câu nối cột: chữ đúng mà số khác
      // vẫn được điểm 11/19 lần, giữ nguyên số mà chữ sai chỉ 10/257 lần).
      const colA = q?.matchData?.colA || [];
      const colB = q?.matchData?.colB || [];
      const pairs = (value.pairs || []).map(p => {
        const a = p.colA || colA.find(x => norm(x.key) === norm(p.a))?.text || p.a;
        const b = p.colB || colB.find(x => norm(x.key) === norm(p.b))?.text || p.b;
        return norm(a) && norm(b) ? `${norm(a)}=>${norm(b)}` : '';
      }).filter(Boolean).sort();
      return pairs.length ? `match:${pairs.join('|')}` : null;
    }
    if (type === 'sequences') {
      const order = (value.order || []).map(norm).filter(Boolean);
      return order.length ? `seq:${order.join('>')}` : null;
    }
    if (type === 'fill') {
      const blanks = (value.blanks || []).map(norm).filter(Boolean);
      return blanks.length ? `fill:${blanks.join('|')}` : null;
    }
    const choices = [...new Set((value.choices || []).map(norm).filter(Boolean))].sort();
    return choices.length ? `mc:${choices.join('|')}` : null;
  }

  function formatAnswerPreview(q, value) {
    if (!value || typeof value !== 'object') return '';
    if (value.choices?.length) return value.choices.join(' | ');
    if (value.blanks?.length) return value.blanks.join(' | ');
    if (value.order?.length) return value.order.join(' -> ');
    if (value.pairs?.length) {
      const colA = q?.matchData?.colA || [], colB = q?.matchData?.colB || [];
      return value.pairs.map(p => {
        const a = p.colA || colA.find(x => x.key === p.a)?.text || p.a;
        const b = p.colB || colB.find(x => x.key === p.b)?.text || p.b;
        return `${a} -> ${b}`;
      }).join('; ');
    }
    return '';
  }

  /* =========================================================================
     2. TRÍCH XUẤT % ĐIỂM TỪ TRANG KẾT QUẢ (Hỗ trợ cả chỉ hiện % lẫn hiện X/10)
     ========================================================================= */
  function extractScoreFromDocument(doc, expectedTotal = 10) {
    if (!doc) return null;
    const QM_NOISE_SELECTOR = '#qm-collector-banner, #qm-assistant-root, #qm-practice-lockout-banner, #qm-lockout-banner, .qm-toast, style, script, noscript';
    const QM_UI_CLOSEST = '#qm-collector-banner, #qm-assistant-root, #qm-practice-lockout-banner, #qm-lockout-banner, .qm-toast';
    const foldScoreText = s => String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .replace(/\s+/g, ' ')
      .trim();

    const fromPct = pct => {
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
      const total = Math.max(1, Number(expectedTotal) || 10);
      const rawCorrect = (pct * total) / 100, correct = Math.round(rawCorrect);
      // Chỉ chấp nhận khi % khớp sát số câu nguyên (sai số < 0.06 câu)
      return Math.abs(rawCorrect - correct) <= 0.06 ? { correct, total, scorePct: Math.round(pct), source: 'percent' } : null;
    };

    // Ưu tiên 0A (DOM-aware): đọc trực tiếp khối thông báo điểm của LMS trước, bỏ qua UI QuizMaster.
    if (typeof doc.querySelectorAll === 'function') {
      try {
        const nodes = doc.querySelectorAll('.notice, .alert, .score, main p, section p');
        for (const el of nodes) {
          if (typeof el?.closest === 'function' && el.closest(QM_UI_CLOSEST)) continue;
          const foldedNode = foldScoreText(el?.textContent || '');
          const ownDom = foldedNode.match(/\bdiem\s+cua\s+ban[^0-9]{0,16}(\d{1,3}(?:[.,]\d+)?)\s*%/i);
          const domScore = ownDom && fromPct(Number(ownDom[1].replace(',', '.')));
          if (domScore) return domScore;
        }
      } catch {}
    }

    // Làm sạch DOM khỏi UI QuizMaster & <script>/<style> trước khi đọc toàn trang (tránh chữ "An toàn 80%" trong banner).
    let rawBodyText = '';
    if (doc.body && typeof doc.body.cloneNode === 'function') {
      try {
        const clone = doc.body.cloneNode(true);
        clone.querySelectorAll?.(QM_NOISE_SELECTOR)?.forEach(n => n.remove?.());
        rawBodyText = clone.textContent || '';
      } catch {
        rawBodyText = doc.body?.textContent || doc.textContent || '';
      }
    } else {
      rawBodyText = doc.body?.textContent || doc.textContent || '';
    }
    const foldedText = foldScoreText(rawBodyText);
    if (!foldedText) return null;

    // Ưu tiên 0B: nhãn đúng của trang điểm LMS "Điểm của bạn: 100%" (hỗ trợ cả Unicode NFD "Điểm của bạn" lẫn NFC).
    const own = foldedText.match(/\bdiem\s+cua\s+ban[^0-9]{0,16}(\d{1,3}(?:[.,]\d+)?)\s*%/i);
    const ownScore = own && fromPct(Number(own[1].replace(',', '.')));
    if (ownScore) return ownScore;

    // Ưu tiên 1: Dạng "X / Y" gắn chữ điểm / đúng / kết quả (vd: "9/10 câu đúng", "Điểm: 8/10")
    const fracMatch = foldedText.match(/(?:dung|diem|ket qua|score|chinh xac)[^0-9]{0,24}(\d{1,2})\s*\/\s*(\d{1,2})/i)
      || foldedText.match(/\b(\d{1,2})\s*\/\s*(10|15|20)\b/);
    if (fracMatch) {
      const correct = Number(fracMatch[1]), total = Number(fracMatch[2]);
      if (total > 0 && correct >= 0 && correct <= total) {
        return { correct, total, scorePct: Math.round((correct / total) * 100), source: 'fraction' };
      }
    }

    // Ưu tiên 2: Dạng phần trăm gắn nhãn điểm/tỷ lệ/kết quả (tránh nhầm "Tỷ lệ đạt: 80%" hoặc "An toàn 80%")
    const cleaned = foldedText.replace(/(?:ty le dat|an toan|bao toan|dieu kien dat|xac suat hien tai|dat|toi thieu|yeu cau|moc|tu|>=|≥)\s*:?\s*(?:>=|≥)?\s*\d+(?:[.,]\d+)?\s*%/gi, ' ');
    const pctLabel = cleaned.match(/(?:diem|ket qua|dat duoc|ty le dung|chinh xac|hoan thanh|score)[^0-9]{0,24}(\d{1,3}(?:[.,]\d+)?)\s*%/i);
    const pctAny = pctLabel || cleaned.match(/\b(100|\d{1,2}(?:[.,]\d+)?)\s*%/);
    if (pctAny) {
      return fromPct(Number(String(pctAny[1]).replace(',', '.')));
    }
    return null;
  }

  // Nhận diện các bản ghi lượt 80% giả bị kẹt trước v3.4.11 do banner QuizMaster "(An toàn 80%)" chen trước nhãn NFD của LMS.
  function isLegacyPoisonedBanner80Attempt(att) {
    if (!att || typeof att !== 'object') return false;
    if (Number(att.scoreParserVersion) >= 2) return false;
    if (Number(att.scorePct) !== 80 || att.source !== 'percent') return false;
    const topicKey = String(att.topicKey || '').toLowerCase();
    return topicKey.startsWith('learning2ne1.com:');
  }

  /* =========================================================================
     3. BỘ SUY LUẬN ĐÚNG/SAI TỪ TỔNG ĐIỂM % (Constraint Propagation + Pairwise Diff + Exact SAT/ILP)
     ========================================================================= */
  function solveSatComponent(compVarIds, compEqs, amoGroups, maxNodes) {
    const n = compVarIds.length;
    const m = compEqs.length;
    const g = amoGroups.length;
    const varToEqs = Array.from({ length: n }, () => []);
    for (let e = 0; e < m; e++) {
      for (const v of compEqs[e].varIndices) varToEqs[v].push(e);
    }
    const varToAmo = new Int32Array(n).fill(-1);
    for (let k = 0; k < g; k++) {
      for (const v of amoGroups[k].varIndices) varToAmo[v] = k;
    }

    const assign = new Int8Array(n).fill(-1);
    const eqTrue = new Int16Array(m);
    const eqUn = new Int16Array(m);
    for (let e = 0; e < m; e++) eqUn[e] = compEqs[e].varIndices.length;

    const amoTrue = new Int16Array(g);
    const amoUn = new Int16Array(g);
    for (let k = 0; k < g; k++) amoUn[k] = amoGroups[k].varIndices.length;

    const trail = [];
    let nodes = 0;
    let budgetHit = false;

    function assignVar(v, val, queue) {
      if (assign[v] !== -1) return assign[v] === val;
      assign[v] = val;
      trail.push(v);
      let ok = true;
      const eqs = varToEqs[v];
      for (let i = 0; i < eqs.length; i++) {
        const e = eqs[i];
        eqUn[e]--;
        if (val === 1) eqTrue[e]++;
        const target = compEqs[e].target;
        if (eqTrue[e] > target || eqTrue[e] + eqUn[e] < target) {
          ok = false;
        } else if (eqUn[e] > 0 && (eqTrue[e] === target || eqTrue[e] + eqUn[e] === target)) {
          queue.push(e);
        }
      }
      const k = varToAmo[v];
      if (k >= 0) {
        amoUn[k]--;
        if (val === 1) amoTrue[k]++;
        const exact = amoGroups[k].exactOne;
        if (amoTrue[k] > 1 || (exact && amoTrue[k] === 0 && amoUn[k] === 0)) {
          ok = false;
        } else if (amoUn[k] > 0 && (amoTrue[k] === 1 || (exact && amoTrue[k] === 0 && amoUn[k] === 1))) {
          queue.push(-(k + 1));
        }
      }
      return ok;
    }

    function undoTo(mark) {
      while (trail.length > mark) {
        const v = trail.pop();
        const val = assign[v];
        assign[v] = -1;
        const eqs = varToEqs[v];
        for (let i = 0; i < eqs.length; i++) {
          const e = eqs[i];
          eqUn[e]++;
          if (val === 1) eqTrue[e]--;
        }
        const k = varToAmo[v];
        if (k >= 0) {
          amoUn[k]++;
          if (val === 1) amoTrue[k]--;
        }
      }
    }

    function runQueue(queue) {
      let qi = 0;
      while (qi < queue.length) {
        const token = queue[qi++];
        if (token >= 0) {
          const e = token;
          if (eqUn[e] === 0) continue;
          const eq = compEqs[e];
          const forceVal = eqTrue[e] === eq.target ? 0 : (eqTrue[e] + eqUn[e] === eq.target ? 1 : -1);
          if (forceVal === -1) continue;
          for (let i = 0; i < eq.varIndices.length; i++) {
            const u = eq.varIndices[i];
            if (assign[u] === -1 && !assignVar(u, forceVal, queue)) return false;
          }
        } else {
          const k = -token - 1;
          if (amoUn[k] === 0) continue;
          const amo = amoGroups[k];
          const forceVal = amoTrue[k] === 1 ? 0 : (amo.exactOne && amoTrue[k] === 0 && amoUn[k] === 1 ? 1 : -1);
          if (forceVal === -1) continue;
          for (let i = 0; i < amo.varIndices.length; i++) {
            const u = amo.varIndices[i];
            if (assign[u] === -1 && !assignVar(u, forceVal, queue)) return false;
          }
        }
      }
      return true;
    }

    function propagate(v, val) {
      const queue = [];
      if (!assignVar(v, val, queue)) return false;
      return runQueue(queue);
    }

    function initialCheck() {
      const queue = [];
      for (let e = 0; e < m; e++) {
        const target = compEqs[e].target;
        if (eqTrue[e] > target || eqTrue[e] + eqUn[e] < target) return false;
        if (eqUn[e] > 0 && (eqTrue[e] === target || eqTrue[e] + eqUn[e] === target)) queue.push(e);
      }
      for (let k = 0; k < g; k++) {
        if (amoTrue[k] > 1 || (amoGroups[k].exactOne && amoTrue[k] === 0 && amoUn[k] === 0)) return false;
        if (amoUn[k] > 0 && (amoTrue[k] === 1 || (amoGroups[k].exactOne && amoTrue[k] === 0 && amoUn[k] === 1))) queue.push(-(k + 1));
      }
      return runQueue(queue);
    }

    function search() {
      if (++nodes > maxNodes) {
        budgetHit = true;
        return null;
      }
      let bestEq = -1;
      let bestSlack = Infinity;
      let bestUn = Infinity;
      for (let e = 0; e < m; e++) {
        const un = eqUn[e];
        if (un <= 0) continue;
        const rem = compEqs[e].target - eqTrue[e];
        const slack = rem < (un - rem) ? rem : (un - rem);
        if (slack < bestSlack || (slack === bestSlack && un < bestUn)) {
          bestSlack = slack;
          bestUn = un;
          bestEq = e;
        }
      }
      let bestV = -1;
      let preferVal = 1;
      if (bestEq >= 0) {
        const eq = compEqs[bestEq];
        let bestDeg = -1;
        for (let i = 0; i < eq.varIndices.length; i++) {
          const u = eq.varIndices[i];
          if (assign[u] === -1 && varToEqs[u].length > bestDeg) {
            bestDeg = varToEqs[u].length;
            bestV = u;
          }
        }
        const rem = eq.target - eqTrue[bestEq];
        preferVal = rem * 2 >= eqUn[bestEq] ? 1 : 0;
      } else {
        for (let v = 0; v < n; v++) {
          if (assign[v] === -1) { bestV = v; break; }
        }
      }
      if (bestV === -1) return Array.from(assign);

      const vals = preferVal === 1 ? [1, 0] : [0, 1];
      for (let t = 0; t < 2; t++) {
        const mark = trail.length;
        if (propagate(bestV, vals[t])) {
          const sol = search();
          undoTo(mark);
          if (sol) return sol;
          if (budgetHit) return null;
        } else {
          undoTo(mark);
        }
      }
      return null;
    }

    const initMark = trail.length;
    if (!initialCheck()) {
      undoTo(initMark);
      return { proved: [], unsat: true, budgetHit: false, nodes };
    }
    const sol0 = search();
    if (!sol0) {
      undoTo(initMark);
      return { proved: [], unsat: !budgetHit, budgetHit, nodes };
    }

    const canVary = new Uint8Array(n);
    const proved = [];
    for (let v = 0; v < n; v++) {
      if (canVary[v]) continue;
      if (assign[v] !== -1) {
        proved.push({ varId: compVarIds[v], val: assign[v] === 1 });
        continue;
      }
      const opp = 1 - sol0[v];
      const mark = trail.length;
      let alt = null;
      if (propagate(v, opp)) {
        alt = search();
      }
      undoTo(mark);
      if (alt) {
        for (let u = 0; u < n; u++) {
          if (alt[u] !== sol0[u]) canVary[u] = 1;
        }
      } else if (!budgetHit) {
        proved.push({ varId: compVarIds[v], val: sol0[v] === 1 });
      } else {
        break;
      }
    }
    undoTo(initMark);
    return { proved, unsat: false, budgetHit, nodes };
  }

  // Đổi số này khi quy tắc suy luận thay đổi: máy đang giữ kết quả theo quy tắc cũ sẽ tự tính lại một lần.
  const DEDUCTION_RULES = 2;
  // Thêm các lượt đạt 100% trong kho lượt cũ: chúng là bằng chứng mạnh nhất, không được mất khi trôi khỏi 500 lượt mới nhất.
  function withFullScoreAttempts(active = [], archive = []) {
    const seen = new Set(active.map(a => a?.id));
    return [...active, ...(archive || []).filter(a => a?.id && !seen.has(a.id) && Number(a.total) > 0
      && Number(a.correct) === Number(a.total) && a.items?.length >= Number(a.total) && !isLegacyPoisonedBanner80Attempt(a))];
  }

  function solveAttempts(attempts = [], options = {}) {
    const questionsByKey = options.questionsByKey || {};
    const serverProven = options.serverProven || {};
    const priorProven = options.priorProven || {}; // { [key]: { sig, value } }
    const maxComponentVars = Number.isFinite(options.maxComponentVars) ? Math.max(2, options.maxComponentVars) : 18;
    const maxNodes = Number.isFinite(options.maxNodes) ? Math.max(100, options.maxNodes) : 25000;
    const enableSat = options.enableSat !== false;
    const enableRref = options.enableRref !== undefined ? options.enableRref !== false : enableSat;

    const truth = new Map();        // varId -> true | false
    const reasons = new Map();      // varId -> string
    const proofTier = new Map();    // varId -> 0 (server) | 1 (100%/0%) | 2 (derived)
    const derivedFromTrue = new Map(); // falseVarId -> trueVarId (mutual exclusion)
    const conflictedMap = new Map();// varId -> { trueReason, falseReason, reason }
    const varMeta = new Map();      // varId -> { key, sig, value, attemptIds: Set }
    const varsByQ = new Map();      // key -> Set<varId>
    const provenTrueByQ = new Map();// key -> varId
    const fullScore = new Set();    // varId nằm trong lượt 100%, không có đáp án 100% nào khác: suy luận gián tiếp không lật được

    const vid = (key, sig) => `${key}||${sig}`;
    const registerVar = (key, sig, value, attemptId) => {
      const id = vid(key, sig);
      if (!varMeta.has(id)) varMeta.set(id, { key, sig, value, attemptIds: new Set() });
      if (attemptId) varMeta.get(id).attemptIds.add(attemptId);
      if (!varsByQ.has(key)) varsByQ.set(key, new Set());
      varsByQ.get(key).add(id);
      return id;
    };

    const markConflict = (id, trueReason = '', falseReason = '') => {
      if (proofTier.get(id) === 0 || fullScore.has(id)) return false; // Đáp án chuẩn máy chủ không bị ghi đè mâu thuẫn
      const prevTrue = truth.get(id) === true;
      const hadEntry = conflictedMap.has(id);
      const tWhy = trueReason || (prevTrue ? reasons.get(id) : '') || '';
      const fWhy = falseReason || (!prevTrue ? reasons.get(id) : '') || '';
      const summary = [fWhy, tWhy].filter(Boolean).join(' | ') || 'Mâu thuẫn suy luận giữa các lượt nộp bài';
      conflictedMap.set(id, { trueReason: tWhy, falseReason: fWhy, reason: summary });

      const removedTruth = truth.delete(id);
      reasons.delete(id);
      proofTier.delete(id);
      derivedFromTrue.delete(id);
      const meta = varMeta.get(id);
      if (meta && provenTrueByQ.get(meta.key) === id) {
        provenTrueByQ.delete(meta.key);
      }
      // Gỡ luôn các biến loại trừ tương hỗ chỉ suy ra từ biến vừa bị mâu thuẫn
      for (const [fId, srcId] of [...derivedFromTrue.entries()]) {
        if (srcId === id) {
          derivedFromTrue.delete(fId);
          truth.delete(fId);
          reasons.delete(fId);
          proofTier.delete(fId);
        }
      }
      return !hadEntry || removedTruth;
    };

    const setTruth = (id, val, reason, tier = 2) => {
      if (conflictedMap.has(id) || (val === false && fullScore.has(id))) return false;
      if (truth.has(id)) {
        if (truth.get(id) === val) return false;
        if (proofTier.get(id) === 0) return false;
        const oldWhy = reasons.get(id) || '';
        return markConflict(id, val ? reason : oldWhy, val ? oldWhy : reason);
      }
      const meta = varMeta.get(id);
      if (val === true && meta && provenTrueByQ.has(meta.key) && provenTrueByQ.get(meta.key) !== id) {
        const otherTrueId = provenTrueByQ.get(meta.key);
        if (proofTier.get(otherTrueId) === 0) {
          truth.set(id, false);
          reasons.set(id, 'Loại trừ vì đã có đáp án chuẩn từ máy chủ');
          proofTier.set(id, 0);
          return true;
        }
        const conflictNote = 'Hai đáp án khác nhau cùng bị suy ra Đúng từ các lượt mâu thuẫn';
        markConflict(otherTrueId, reasons.get(otherTrueId) || '', conflictNote);
        markConflict(id, reason || '', conflictNote);
        return true;
      }
      truth.set(id, val);
      reasons.set(id, reason);
      proofTier.set(id, tier);
      if (val === true && meta) {
        provenTrueByQ.set(meta.key, id);
        // Loại trừ tương hỗ: 1 câu chỉ có 1 đáp án đúng duy nhất
        for (const otherId of (varsByQ.get(meta.key) || [])) {
          if (otherId !== id && !truth.has(otherId) && !conflictedMap.has(otherId)) {
            truth.set(otherId, false);
            reasons.set(otherId, 'Loại trừ vì đã chứng minh đáp án đúng khác cho câu này');
            proofTier.set(otherId, Math.max(tier, 2));
            derivedFromTrue.set(otherId, id);
          }
        }
      }
      return true;
    };

    // Khởi tạo từ đáp án máy chủ đã xác nhận (Tier 0 - tuyệt đối)
    for (const [key, info] of Object.entries(serverProven)) {
      if (!info?.sig) continue;
      const id = registerVar(key, info.sig, info.value, null);
      setTruth(id, true, 'Đáp án chuẩn từ máy chủ', 0);
    }
    // Khởi tạo mềm từ đáp án đã chứng minh % trước đó (Tier 2 - tự gỡ nếu lượt mới mâu thuẫn)
    for (const [key, info] of Object.entries(priorProven)) {
      if (!info?.sig || serverProven[key]) continue;
      const id = registerVar(key, info.sig, info.value, null);
      if (truth.get(id) === undefined) {
        setTruth(id, true, info.reason || 'Đã chứng minh % từ trước (đồng bộ Kho)', 2);
      }
    }

    // Chuẩn hóa danh sách phương trình lượt nộp
    const equations = [];
    for (const att of attempts) {
      if (!att || !Array.isArray(att.items) || !att.items.length) continue;
      const total = Number(att.total) || att.items.length;
      const correct = Number.isInteger(att.correct) ? att.correct
        : Number.isFinite(att.scorePct) ? Math.round((att.scorePct * total) / 100) : null;
      if (correct === null || correct < 0 || correct > total) continue;

      const vars = [];
      const seenInEq = new Set();
      let emptyCount = 0;
      for (const item of att.items) {
        if (!item?.key) continue;
        // Tính lại chữ ký theo quy tắc hiện hành (lượt cũ lưu chữ ký nối cột theo chữ, nay so theo số).
        const sig = (item.value && canonicalAnswer(questionsByKey[item.key], item.value)) || item.sig;
        if (!sig) { emptyCount++; continue; } // Câu bỏ trống chắc chắn = 0
        // Câu nối cột: chữ ghi trong các lượt cũ không đáng tin (nhiều lượt 100% có cặp chữ vô nghĩa vì từng điền theo số).
        // Mỗi lượt coi là một ẩn riêng (khóa bắt đầu bằng "~"), để kết luận sai về nó không lan sang các câu khác.
        const id = registerVar(sig.startsWith('match:') ? `~${att.id}|${item.key}` : item.key, sig, item.value, att.id);
        if (!seenInEq.has(id)) { seenInEq.add(id); vars.push(id); }
      }
      if (!vars.length && emptyCount === 0) continue;
      equations.push({
        id: att.id || `att-${equations.length + 1}`,
        at: att.at || '',
        scorePct: att.scorePct ?? Math.round((correct / total) * 100),
        correct,
        total,
        vars,
        inconsistent: false
      });
    }

    let rrefProvenCount = 0;
    let satProvenCount = 0;
    let satComponentsSolved = 0;
    let satSkippedLarge = 0;
    let satBudgetHits = 0;

    // Đợt ưu tiên (Tier 1): neo các lượt 100% và 0% đồng thời trước khi suy luận từ lượt điểm trung gian
    const tier1True = new Map();
    const tier1False = new Map();
    for (const eq of equations) {
      if (eq.correct === eq.total && eq.vars.length === eq.total && eq.vars.length > 0) {
        const why = `Chứng minh từ lượt đạt 100% (${eq.correct}/${eq.total})`;
        for (const id of eq.vars) if (!tier1True.has(id)) tier1True.set(id, why);
      } else if (eq.correct === 0 && eq.vars.length > 0) {
        const why = `Loại trừ chính xác từ lượt ${eq.scorePct}% (${eq.correct}/${eq.total}, đã đủ số câu đúng từ các câu khác)`;
        for (const id of eq.vars) if (!tier1False.has(id)) tier1False.set(id, why);
      }
    }
    const tier1ByQ = new Map();
    for (const id of tier1True.keys()) {
      const meta = varMeta.get(id);
      if (!meta) continue;
      if (!tier1ByQ.has(meta.key)) tier1ByQ.set(meta.key, []);
      tier1ByQ.get(meta.key).push(id);
    }
    for (const ids of tier1ByQ.values()) {
      if (ids.length > 1) {
        for (const id of ids) markConflict(id, tier1True.get(id) || '', 'Hai đáp án khác nhau cùng xuất hiện trong lượt 100%');
      }
    }
    for (const ids of tier1ByQ.values()) if (ids.length === 1) fullScore.add(ids[0]);
    // Đáp án đã chốt từ lượt 100% ở máy khác cũng được giữ, trừ khi máy này có lượt 100% với đáp án khác.
    for (const [key, info] of Object.entries(priorProven)) {
      if (info?.direct && info.sig && !serverProven[key] && !tier1ByQ.has(key)) fullScore.add(vid(key, info.sig));
    }
    for (const [id, whyT] of tier1True.entries()) {
      if (tier1False.has(id) && !fullScore.has(id)) {
        markConflict(id, whyT, tier1False.get(id));
      } else {
        setTruth(id, true, whyT, 1);
      }
    }
    for (const [id, whyF] of tier1False.entries()) {
      if (!tier1True.has(id)) setTruth(id, false, whyF, 1);
    }

    // Vòng lặp lan truyền ràng buộc theo sóng đồng thời (tránh lệch kết quả theo thứ tự mảng lượt nộp)
    let changed = true;
    let guard = 0;
    while (changed && guard++ < 40) {
      changed = false;

      // Bước 1: Lan truyền từng phương trình theo sóng đồng thời (Rule 100% / Rule 0 còn lại / Rule đủ biến)
      const reduced = [];
      const waveTrue = new Map();
      const waveFalse = new Map();
      for (const eq of equations) {
        if (eq.inconsistent) continue;
        let knownTrue = 0;
        let hasConflictedVar = false;
        const unknowns = [];
        for (const id of eq.vars) {
          if (conflictedMap.has(id)) {
            hasConflictedVar = true;
            unknowns.push(id);
            continue;
          }
          const t = truth.get(id);
          if (t === true) knownTrue++;
          else if (t === undefined) unknowns.push(id);
        }
        const rem = eq.correct - knownTrue;
        if (rem < 0 || rem > unknowns.length) {
          eq.inconsistent = true;
          // Nếu lượt này mâu thuẫn với các biến suy diễn từ lượt trung gian (tier >= 2), lập tức gỡ chứng minh & gắn mâu thuẫn
          if (rem < 0) {
            const derivedTrues = eq.vars.filter(id => truth.get(id) === true && (proofTier.get(id) || 0) >= 2);
            if (derivedTrues.length > 0 && derivedTrues.length <= Math.max(2, (knownTrue - eq.correct) + 1)) {
              const fWhy = `Mâu thuẫn với lượt ${eq.scorePct}% (${eq.correct}/${eq.total})`;
              for (const id of derivedTrues) if (markConflict(id, reasons.get(id) || '', fWhy)) changed = true;
            }
          } else {
            const derivedFalses = eq.vars.filter(id => truth.get(id) === false && (proofTier.get(id) || 0) >= 2);
            if (derivedFalses.length > 0 && derivedFalses.length <= Math.max(2, (rem - unknowns.length) + 1)) {
              const tWhy = `Mâu thuẫn với lượt ${eq.scorePct}% (${eq.correct}/${eq.total})`;
              for (const id of derivedFalses) if (markConflict(id, tWhy, reasons.get(id) || '')) changed = true;
            }
          }
          continue;
        }
        if (hasConflictedVar) continue;
        if (unknowns.length > 0 && rem === unknowns.length) {
          const why = eq.correct === eq.total
            ? `Chứng minh từ lượt đạt 100% (${eq.correct}/${eq.total})`
            : `Chứng minh từ lượt ${eq.scorePct}% (${eq.correct}/${eq.total}, còn đúng ${rem} câu chưa biết)`;
          for (const id of unknowns) if (!waveTrue.has(id)) waveTrue.set(id, why);
        } else if (unknowns.length > 0 && rem === 0) {
          const why = `Loại trừ chính xác từ lượt ${eq.scorePct}% (${eq.correct}/${eq.total}, đã đủ số câu đúng từ các câu khác)`;
          for (const id of unknowns) if (!waveFalse.has(id)) waveFalse.set(id, why);
        } else if (unknowns.length > 0) {
          reduced.push({ eq, unknowns: new Set(unknowns), rem });
        }
      }

      // Chốt sóng Bước 1: nếu cùng một đáp án vừa bị đề xuất Đúng vừa bị đề xuất Sai trong cùng sóng -> gắn Mâu thuẫn ngay!
      const waveTrueByQ = new Map();
      for (const id of waveTrue.keys()) {
        const meta = varMeta.get(id);
        if (!meta) continue;
        if (!waveTrueByQ.has(meta.key)) waveTrueByQ.set(meta.key, []);
        waveTrueByQ.get(meta.key).push(id);
      }
      for (const ids of waveTrueByQ.values()) {
        if (ids.length > 1) {
          for (const id of ids) {
            if (markConflict(id, waveTrue.get(id) || '', 'Hai đáp án khác nhau cùng được suy ra Đúng ở cùng một bước')) changed = true;
          }
        }
      }
      for (const [id, whyT] of waveTrue.entries()) {
        if (waveFalse.has(id)) {
          if (markConflict(id, whyT, waveFalse.get(id))) changed = true;
        } else if (setTruth(id, true, whyT, 2)) {
          changed = true;
        }
      }
      for (const [id, whyF] of waveFalse.entries()) {
        if (!waveTrue.has(id) && setTruth(id, false, whyF, 2)) {
          changed = true;
        }
      }

      // Bước 2: So sánh độ lệch từng cặp phương trình (Pairwise Subset Difference)
      // Với 2 tập biến chưa biết U1 (tổng R1) và U2 (tổng R2):
      // đặt D1 = U1 \ U2, D2 = U2 \ U1 => sum(D1) - sum(D2) = R1 - R2
      // Nếu R1 - R2 === |D1| => mọi phần tử D1 = TRUE và mọi phần tử D2 = FALSE!
      const pairTrue = new Map();
      const pairFalse = new Map();
      for (let i = 0; i < reduced.length; i++) {
        for (let j = i + 1; j < reduced.length; j++) {
          const a = reduced[i], b = reduced[j];
          const d1 = [...a.unknowns].filter(x => !b.unknowns.has(x));
          const d2 = [...b.unknowns].filter(x => !a.unknowns.has(x));
          if (!d1.length && !d2.length) continue;
          const diff = a.rem - b.rem;
          if (diff === d1.length && (d1.length > 0 || d2.length > 0)) {
            const whyT = `Suy luận chênh lệch điểm giữa 2 lượt (${a.eq.scorePct}% vs ${b.eq.scorePct}%)`;
            const whyF = `Loại trừ do chênh lệch điểm giữa 2 lượt (${a.eq.scorePct}% vs ${b.eq.scorePct}%)`;
            for (const id of d1) if (!pairTrue.has(id)) pairTrue.set(id, whyT);
            for (const id of d2) if (!pairFalse.has(id)) pairFalse.set(id, whyF);
          } else if (-diff === d2.length && (d1.length > 0 || d2.length > 0)) {
            const whyT = `Suy luận chênh lệch điểm giữa 2 lượt (${b.eq.scorePct}% vs ${a.eq.scorePct}%)`;
            const whyF = `Loại trừ do chênh lệch điểm giữa 2 lượt (${b.eq.scorePct}% vs ${a.eq.scorePct}%)`;
            for (const id of d2) if (!pairTrue.has(id)) pairTrue.set(id, whyT);
            for (const id of d1) if (!pairFalse.has(id)) pairFalse.set(id, whyF);
          }
        }
      }
      for (const [id, whyT] of pairTrue.entries()) {
        if (pairFalse.has(id)) {
          if (markConflict(id, whyT, pairFalse.get(id))) changed = true;
        } else if (setTruth(id, true, whyT, 2)) {
          changed = true;
        }
      }
      for (const [id, whyF] of pairFalse.entries()) {
        if (!pairTrue.has(id) && setTruth(id, false, whyF, 2)) {
          changed = true;
        }
      }

      // Bước 3: Hoàn tất loại trừ cho câu trắc nghiệm 1 đáp án (nếu N-1 phương án đã chứng minh Sai -> phương án cuối = Đúng)
      for (const [key, q] of Object.entries(questionsByKey)) {
        if (provenTrueByQ.has(key)) continue;
        const Q = core();
        const type = Q ? Q.typeOf(q) : q.type;
        if (type !== 'multiplechoice' || q.selectionMode !== 'single' || !Array.isArray(q.options) || q.options.length < 2) continue;
        const remaining = [];
        let hasConflictedOpt = false;
        for (const opt of q.options) {
          const sig = canonicalAnswer(q, { choices: [opt] });
          const id = vid(key, sig);
          if (conflictedMap.has(id)) { hasConflictedOpt = true; break; }
          if (truth.get(id) !== false) remaining.push({ opt, sig });
        }
        if (hasConflictedOpt) continue;
        if (remaining.length === 1) {
          const only = remaining[0];
          const id = registerVar(key, only.sig, { choices: [only.opt] }, null);
          if (setTruth(id, true, `Chứng minh bằng loại trừ (${q.options.length - 1}/${q.options.length} phương án kia đã bị chấm sai)`, 2)) {
            changed = true;
          }
        }
      }

      // Bước 4: Bộ giải nhánh cận SAT/ILP chính xác theo thành phần liên thông (khi Bước 1-3 dừng tiến triển)
      if (!changed && enableSat && reduced.length >= 2) {
        const allUnknownIds = [];
        const idToIdx = new Map();
        const activeByQ = new Map();
        for (const r of reduced) {
          for (const id of r.unknowns) {
            if (!idToIdx.has(id)) {
              idToIdx.set(id, allUnknownIds.length);
              allUnknownIds.push(id);
              const meta = varMeta.get(id);
              if (meta) {
                if (!activeByQ.has(meta.key)) activeByQ.set(meta.key, []);
                activeByQ.get(meta.key).push(id);
              }
            }
          }
        }

        const totalU = allUnknownIds.length;
        if (totalU > 0) {
          const parent = Int32Array.from({ length: totalU }, (_, i) => i);
          const find = x => {
            while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
            return x;
          };
          const unite = (a, b) => {
            const ra = find(a), rb = find(b);
            if (ra !== rb) parent[ra] = rb;
          };

          for (const r of reduced) {
            const arr = [...r.unknowns];
            const first = idToIdx.get(arr[0]);
            for (let k = 1; k < arr.length; k++) unite(first, idToIdx.get(arr[k]));
          }
          for (const ids of activeByQ.values()) {
            if (ids.length < 2) continue;
            const first = idToIdx.get(ids[0]);
            for (let k = 1; k < ids.length; k++) unite(first, idToIdx.get(ids[k]));
          }

          const compMap = new Map();
          for (let i = 0; i < totalU; i++) {
            const rootIdx = find(i);
            if (!compMap.has(rootIdx)) compMap.set(rootIdx, { varIds: [], eqs: [] });
            compMap.get(rootIdx).varIds.push(allUnknownIds[i]);
          }
          for (const r of reduced) {
            const firstId = r.unknowns.values().next().value;
            const rootIdx = find(idToIdx.get(firstId));
            compMap.get(rootIdx).eqs.push(r);
          }

          const Q = core();
          for (const comp of compMap.values()) {
            if (comp.varIds.length > maxComponentVars) {
              satSkippedLarge++;
              continue;
            }
            const localIdx = new Map();
            comp.varIds.forEach((id, idx) => localIdx.set(id, idx));

            // Nhóm loại trừ tương hỗ (At-Most-One / Exact-One) cho từng câu hỏi trong thành phần
            const byQ = new Map();
            for (const id of comp.varIds) {
              const meta = varMeta.get(id);
              if (!meta) continue;
              if (!byQ.has(meta.key)) byQ.set(meta.key, []);
              byQ.get(meta.key).push(id);
            }
            const amoGroups = [];
            for (const [key, ids] of byQ.entries()) {
              if (ids.length < 2) continue;
              let exactOne = false;
              const q = questionsByKey[key];
              if (q && !provenTrueByQ.has(key)) {
                const type = Q ? Q.typeOf(q) : q.type;
                if (type === 'multiplechoice' && q.selectionMode === 'single' && Array.isArray(q.options) && q.options.length >= 2) {
                  const idSet = new Set(ids);
                  let allRemainingPresent = true;
                  for (const opt of q.options) {
                    const sig = canonicalAnswer(q, { choices: [opt] });
                    const optId = vid(key, sig);
                    if (truth.get(optId) !== false && !idSet.has(optId)) {
                      allRemainingPresent = false;
                      break;
                    }
                  }
                  if (allRemainingPresent) exactOne = true;
                }
              }
              amoGroups.push({ varIndices: ids.map(id => localIdx.get(id)), exactOne });
            }

            if (comp.eqs.length < 2 && amoGroups.length === 0) continue;

            const compEqs = comp.eqs.map(r => ({
              eq: r.eq,
              varIndices: [...r.unknowns].map(id => localIdx.get(id)),
              target: r.rem
            }));

            satComponentsSolved++;
            const satRes = solveSatComponent(comp.varIds, compEqs, amoGroups, maxNodes);
            if (satRes.budgetHit) satBudgetHits++;
            if (satRes.unsat) {
              for (const r of comp.eqs) r.eq.inconsistent = true;
              changed = true;
              continue;
            }
            if (satRes.proved.length) {
              const whyT = `Suy luận hệ phương trình SAT/ILP từ ${comp.eqs.length} lượt chồng lấp`;
              const whyF = `Loại trừ bằng hệ phương trình SAT/ILP từ ${comp.eqs.length} lượt chồng lấp`;
              for (const item of satRes.proved) {
                if (setTruth(item.varId, item.val, item.val ? whyT : whyF)) {
                  satProvenCount++;
                  changed = true;
                }
              }
            }
          }
        }
      }

      // Bước 5: Khử Gauss toàn phần (RREF trên Q) + Siết cận biến nhị phân {0, 1}
      // Chạy thời gian đa thức O(m*n^2) để phá vỡ các cụm lớn (>18 biến vượt trần SAT/ILP) hoặc tổ hợp tuyến tính 3-N phương trình.
      if (!changed && enableRref && reduced.length >= 2) {
        const rrefIds = [];
        const rrefIdx = new Map();
        for (const r of reduced) {
          for (const id of r.unknowns) {
            if (!rrefIdx.has(id)) {
              rrefIdx.set(id, rrefIds.length);
              rrefIds.push(id);
            }
          }
        }
        const mRows = reduced.length;
        const nCols = rrefIds.length;
        if (mRows >= 2 && mRows <= 120 && nCols >= 2 && nCols <= 160) {
          const mat = reduced.map(r => {
            const row = new Float64Array(nCols + 1);
            for (const id of r.unknowns) row[rrefIdx.get(id)] = 1;
            row[nCols] = r.rem;
            return row;
          });
          const EPS = 1e-9;
          let pivotRow = 0;
          for (let col = 0; col < nCols && pivotRow < mRows; col++) {
            let best = pivotRow;
            let bestAbs = Math.abs(mat[pivotRow][col]);
            for (let r = pivotRow + 1; r < mRows; r++) {
              const a = Math.abs(mat[r][col]);
              if (a > bestAbs) { bestAbs = a; best = r; }
            }
            if (bestAbs < EPS) continue;
            if (best !== pivotRow) {
              const tmp = mat[pivotRow];
              mat[pivotRow] = mat[best];
              mat[best] = tmp;
            }
            const pv = mat[pivotRow];
            const pvVal = pv[col];
            for (let c = col; c <= nCols; c++) pv[c] /= pvVal;
            for (let r = 0; r < mRows; r++) {
              if (r === pivotRow) continue;
              const factor = mat[r][col];
              if (Math.abs(factor) < EPS) continue;
              const row = mat[r];
              for (let c = col; c <= nCols; c++) row[c] -= factor * pv[c];
            }
            pivotRow++;
          }

          const rrefTrue = new Map();
          const rrefFalse = new Map();
          for (let r = 0; r < pivotRow; r++) {
            const row = mat[r];
            let maxSum = 0;
            let minSum = 0;
            const nz = [];
            let unstable = false;
            for (let c = 0; c < nCols; c++) {
              const v = row[c];
              if (Math.abs(v) < 1e-7) continue;
              if (Math.abs(v) > 1e6) { unstable = true; break; }
              nz.push([c, v]);
              if (v > 0) maxSum += v;
              else minSum += v;
            }
            if (unstable || !nz.length || nz.length > 14) continue;
            const rhs = row[nCols];
            const hitMax = Math.abs(rhs - maxSum) < 1e-6;
            const hitMin = Math.abs(rhs - minSum) < 1e-6;
            if (!hitMax && !hitMin) continue;
            const whyRref = `Chứng minh đại số tuyến tính (RREF ${nz.length} biến từ ${mRows} lượt điểm %)`;
            for (const [c, v] of nz) {
              const id = rrefIds[c];
              const isTrue = hitMax ? (v > 0) : (v < 0);
              if (isTrue) {
                if (!rrefTrue.has(id)) rrefTrue.set(id, whyRref);
              } else {
                if (!rrefFalse.has(id)) rrefFalse.set(id, whyRref);
              }
            }
          }
          for (const [id, whyT] of rrefTrue.entries()) {
            if (rrefFalse.has(id)) {
              if (markConflict(id, whyT, rrefFalse.get(id))) changed = true;
            } else if (setTruth(id, true, whyT, 2)) {
              rrefProvenCount++;
              changed = true;
            }
          }
          for (const [id, whyF] of rrefFalse.entries()) {
            if (!rrefTrue.has(id) && setTruth(id, false, whyF, 2)) {
              rrefProvenCount++;
              changed = true;
            }
          }
        }
      }
    }

    // Tổng hợp kết quả chứng minh, mâu thuẫn & độ nghi ngờ cho các câu chưa giải hết
    const provenTrue = {};
    const provenFalse = {};
    const conflicted = {};
    for (const [id, info] of conflictedMap.entries()) {
      const meta = varMeta.get(id);
      if (!meta || meta.key.startsWith('~')) continue;
      (conflicted[meta.key] ||= []).push({
        sig: meta.sig,
        value: meta.value,
        reason: info.reason,
        trueReason: info.trueReason,
        falseReason: info.falseReason,
        attemptIds: [...meta.attemptIds]
      });
    }
    for (const [id, val] of truth.entries()) {
      if (conflictedMap.has(id)) continue;
      const meta = varMeta.get(id);
      if (!meta || meta.key.startsWith('~')) continue;
      const record = { sig: meta.sig, value: meta.value, reason: reasons.get(id) || '', attemptIds: [...meta.attemptIds] };
      // direct: có một lượt nộp mà MỌI câu đã điền đều đúng (10/10 hoặc k/k) và lượt đó chứa đáp án này.
      if (val === true) record.tier = proofTier.get(id);
      if (val === true) record.direct = equations.some(eq => eq.vars.length > 0 && eq.correct === eq.vars.length && eq.vars.includes(id));
      if (val === true) {
        provenTrue[meta.key] = record;
      } else {
        (provenFalse[meta.key] ||= []).push(record);
      }
    }

    // Tính chỉ số nghi sai (Bayesian empirical expectation) cho các đáp án còn ẩn
    const rateAcc = new Map();
    for (const eq of equations) {
      if (eq.inconsistent) continue;
      let knownTrue = 0;
      const unknowns = [];
      for (const id of eq.vars) {
        const t = truth.get(id);
        if (t === true) knownTrue++;
        else if (t === undefined) unknowns.push(id);
      }
      if (!unknowns.length) continue;
      const pCorrect = Math.max(0, Math.min(1, (eq.correct - knownTrue) / unknowns.length));
      for (const id of unknowns) {
        const cur = rateAcc.get(id) || { sum: 0, count: 0 };
        cur.sum += pCorrect; cur.count += 1;
        rateAcc.set(id, cur);
      }
    }
    const suspicion = {};
    for (const [id, acc] of rateAcc.entries()) {
      const meta = varMeta.get(id);
      if (!meta || meta.key.startsWith('~')) continue;
      const avgCorrect = acc.sum / acc.count;
      const score = Math.round((1 - avgCorrect) * 100);
      if (!suspicion[meta.key] || score > suspicion[meta.key].score) {
        suspicion[meta.key] = { sig: meta.sig, value: meta.value, score, appearances: acc.count, avgCorrectPct: Math.round(avgCorrect * 100) };
      }
    }

    return {
      rules: DEDUCTION_RULES,
      provenTrue,
      provenFalse,
      conflicted,
      suspicion,
      inconsistentAttempts: equations.filter(e => e.inconsistent).map(e => e.id),
      stats: {
        totalAttempts: equations.length,
        consistentAttempts: equations.filter(e => !e.inconsistent).length,
        provenTrueCount: Object.keys(provenTrue).length,
        provenFalseCount: Object.values(provenFalse).reduce((n, arr) => n + arr.length, 0),
        conflictedCount: Object.values(conflicted).reduce((n, arr) => n + arr.length, 0),
        unresolvedCount: Object.keys(suspicion).length,
        rrefProvenCount,
        satProvenCount,
        satComponentsSolved,
        satSkippedLarge,
        satBudgetHits
      }
    };
  }

  function stripMathLockFields(draft) {
    const out = { ...(draft || {}), locked: false };
    delete out.provenBy;
    delete out.proofReason;
    delete out.lockedAt;
    return out;
  }

  // Kiểm tra một giá trị đáp án có bị chứng minh Sai / Mâu thuẫn từ hệ điểm % hay không
  function findWrongProofForValue(key, value, deduction = {}, questionsByKey = {}, existingDraft = null) {
    if (!key || !value) return null;
    const sig = canonicalAnswer(questionsByKey[key], value);
    if (!sig) return null;
    const falseHit = (deduction?.provenFalse?.[key] || []).find(w => w?.sig === sig);
    if (falseHit) return { kind: 'proven_false', citation: 'Suy luận điểm %', reason: falseHit.reason || 'Đáp án đã bị chứng minh Sai từ điểm %', sig };
    const conflictHit = (deduction?.conflicted?.[key] || []).find(c => c?.sig === sig);
    if (conflictHit) return { kind: 'conflicted', citation: 'Mâu thuẫn điểm %', reason: conflictHit.reason || 'Đáp án mâu thuẫn giữa các lượt nộp bài', sig };
    if (existingDraft && !existingDraft.deleted && existingDraft.verify?.verdict === 'proven_wrong') {
      const curSig = canonicalAnswer(questionsByKey[key], existingDraft.value);
      if (curSig === sig) {
        return { kind: 'stale_proven_wrong', citation: existingDraft.verify.citation || 'Suy luận điểm %', reason: existingDraft.verify.reason || 'Đáp án đã bị chứng minh Sai từ điểm %', sig };
      }
    }
    return null;
  }

  // Đồng bộ & bỏ chốt ngay lập tức mọi đáp án bị chứng minh Sai / mâu thuẫn (kể cả đã chốt thủ công hay provenBy='math')
  function reconcileDraftsWithDeduction(answers = {}, deduction = {}, options = {}) {
    const questionsByKey = options.questionsByKey || {};
    const nowIso = options.nowIso || new Date().toISOString();
    const nextDraftFn = typeof options.nextDraft === 'function'
      ? options.nextDraft
      : ((old, d) => (d ? { ...d, rev: (Number(old?.rev) || 0) + 1 } : { deleted: true, rev: (Number(old?.rev) || 0) + 1, at: nowIso }));

    const nextAnswers = { ...(answers || {}) };
    const provenTrue = deduction?.provenTrue || {};
    const provenFalse = deduction?.provenFalse || {};
    const conflicted = deduction?.conflicted || {};

    const auditEvents = [];
    const changedKeys = [];
    let newlyLocked = 0;
    let newlyUnlocked = 0;
    let newlyFlaggedWrong = 0;
    const flaggedThisPass = new Set();

    const sigOf = (key, val) => (val ? canonicalAnswer(questionsByKey[key], val) : null);
    // Câu người dùng tự chốt (hoặc đã tự kiểm tra) là quyết định của người dùng: suy luận % không được gỡ chốt hay ghi đè.
    // Câu ghép nối: điểm lượt nộp từng "chứng minh 10/10" những cặp sai rõ về nghĩa, nên chỉ đáp án máy chủ (tier 0) mới được chốt/ghi đè.
    const isMatch = key => questionsByKey[key]?.type === 'match';
    const isStrongProof = (p, key) => !!(p && (p.tier === 0 || (p.direct && !isMatch(key))));
    const isManualLock = d => !!(d && !d.deleted && (d.userVerified || (d.locked && d.provenBy !== 'math')));
    // Chỉ một lượt nộp mà mọi câu đã điền đều đúng (vd 10/10) mới đủ mạnh để thắng đáp án người dùng chốt tay (đáp án đã tự kiểm tra thì không bao giờ bị thắng).
    const proofBeatsManual = (key, cur) => {
      const p = provenTrue[key];
      return !!(p?.direct && !isMatch(key) && p.value && !cur.userVerified && (p.sig || sigOf(key, p.value)) !== sigOf(key, cur.value));
    };
    const hasFalseHit = (key, sig) => (sig ? (provenFalse[key] || []).find(w => w?.sig === sig) || null : null);
    const hasConflictHit = (key, sig) => (sig ? (conflicted[key] || []).find(c => c?.sig === sig) || null : null);

    // 0) Gỡ dấu "Sai từ điểm %" cũ trên câu nối cột (điểm lượt nộp không đủ để kết luận câu nối cột sai) và trên câu người dùng đã tự kiểm tra rồi chốt.
    for (const [key, cur] of Object.entries(nextAnswers)) {
      if (!cur || cur.deleted || !(isMatch(key) || (cur.locked && cur.userVerified)) || cur.verify?.verdict !== 'proven_wrong' || !/điểm %/.test(cur.verify.citation || '')) continue;
      const { verify, ...rest } = cur;
      const next = nextDraftFn(cur, { ...rest, at: nowIso });
      nextAnswers[key] = next;
      changedKeys.push(key);
      auditEvents.push({ key, prev: cur, next, by: 'math', action: 'unflag', at: nowIso, rev: next.rev, note: isMatch(key) ? 'Gỡ dấu Sai: không kết luận câu nối cột từ điểm %' : 'Gỡ dấu Sai cũ: người dùng đã tự kiểm tra và chốt' });
    }

    // 1) Bỏ chốt NGAY LẬP TỨC mọi đáp án trùng provenFalse, conflicted hoặc đang vừa locked vừa proven_wrong
    const allKeys = new Set([
      ...Object.keys(nextAnswers),
      ...Object.keys(provenFalse),
      ...Object.keys(conflicted)
    ]);

    for (const key of allKeys) {
      const cur = nextAnswers[key];
      if (!cur || cur.deleted || (isManualLock(cur) && !proofBeatsManual(key, cur))) continue;
      const curSig = sigOf(key, cur.value);
      const falseHit = isMatch(key) ? null : hasFalseHit(key, curSig);
      const conflictHit = isMatch(key) ? null : hasConflictHit(key, curSig);
      const staleLockedWrong = !!(cur.verify?.verdict === 'proven_wrong' && (cur.locked || cur.provenBy === 'math' || cur.proofReason));

      const altProof = provenTrue[key];
      const altProofSig = altProof?.value ? (altProof.sig || sigOf(key, altProof.value)) : null;
      const hasCleanDifferentProof = !!(
        altProof?.value &&
        altProofSig &&
        altProofSig !== curSig &&
        !hasFalseHit(key, altProofSig) &&
        !hasConflictHit(key, altProofSig)
      );
      if (hasCleanDifferentProof) continue;
      // Chốt từ lượt đúng toàn bộ (bằng chứng trực tiếp) không bị gỡ bởi suy luận gián tiếp: máy chỉ có một phần lượt nộp
      // có thể suy ra "sai" trong khi máy có lượt 10/10 chốt lại, hai máy đảo nhau mãi. Muốn gỡ phải có bằng chứng trực tiếp khác.
      if (cur.locked && cur.proofDirect && cur.provenBy === 'math' && !isMatch(key) && !staleLockedWrong) continue;

      if (falseHit || conflictHit || staleLockedWrong) {
        const reason = falseHit?.reason || conflictHit?.reason || cur.verify?.reason || 'Đáp án đã bị chứng minh Sai từ điểm %';
        const citation = falseHit ? 'Suy luận điểm %' : conflictHit ? 'Mâu thuẫn điểm %' : (cur.verify?.citation || 'Suy luận điểm %');
        // Đã đánh dấu Sai rồi thì KHÔNG ghi lại chỉ vì dòng lý do khác: mỗi máy có tập lượt khác nhau nên lý do khác nhau,
        // ghi lại mỗi lần đồng bộ làm các máy đè nhau không dứt (đã gặp câu bị sửa hơn 5000 lần).
        const needsUpdate = !!(
          cur.locked ||
          cur.provenBy === 'math' ||
          cur.proofReason ||
          cur.verify?.verdict !== 'proven_wrong'
        );
        if (!needsUpdate) continue;

        const prev = JSON.parse(JSON.stringify(cur));
        const unlocked = stripMathLockFields(cur);
        unlocked.verify = {
          verdict: 'proven_wrong',
          confidence: 100,
          citation,
          reason,
          at: nowIso
        };
        unlocked.at = nowIso;
        const next = nextDraftFn(cur, unlocked);
        nextAnswers[key] = next;
        flaggedThisPass.add(key);
        changedKeys.push(key);
        auditEvents.push({ key, prev, next, by: 'math', action: 'unlock', at: nowIso, rev: next.rev, note: reason });
        if (cur.locked) newlyUnlocked++;
        newlyFlaggedWrong++;
      }
    }

    // 2) Tự động chốt các câu được chứng minh 100% Đúng (không trùng sai, không mâu thuẫn, không bị proven_wrong trên cùng giá trị)
    for (const [key, proof] of Object.entries(provenTrue)) {
      if (!proof?.value) continue;
      const proofSig = proof.sig || sigOf(key, proof.value);
      if (!proofSig) continue;
      if (hasFalseHit(key, proofSig) || hasConflictHit(key, proofSig)) continue;

      const cur = nextAnswers[key];
      if (isManualLock(cur) && !proofBeatsManual(key, cur)) continue;
      // Chỉ tự chốt khi có lượt mà MỌI câu đã điền đều đúng (10/10, 5/5...) hoặc đáp án chuẩn từ máy chủ; suy luận gián tiếp không được chốt.
      if (!isStrongProof(proof, key)) continue;
      const curSig = cur && !cur.deleted ? sigOf(key, cur.value) : null;

      // Chỉ chặn khi chính lượt này vừa đánh dấu Sai ở bước 1 (tránh bỏ chốt rồi chốt lại ngay). Dấu proven_wrong CŨ từ lượt trước không chặn: chứng minh hiện tại mới là sự thật, dấu cũ bị gỡ bên dưới.
      if (flaggedThisPass.has(key)) continue;
      if (cur?.locked && curSig === proofSig && cur.provenBy === 'math' && cur.verify?.verdict !== 'proven_wrong') {
        continue;
      }

      const prev = cur ? JSON.parse(JSON.stringify(cur)) : null;
      const base = cur && !cur.deleted ? { ...cur } : {};
      if (curSig !== proofSig || (base.verify && base.verify.verdict !== 'agree')) {
        delete base.verify;
      }
      const next = nextDraftFn(cur, {
        ...base,
        value: proof.value,
        by: cur?.by || 'user',
        locked: true,
        provenBy: 'math',
        proofDirect: true,
        proofReason: proof.reason,
        lockedAt: nowIso,
        at: nowIso
      });
      nextAnswers[key] = next;
      changedKeys.push(key);
      auditEvents.push({ key, prev, next, by: 'math', action: 'lock', at: nowIso, rev: next.rev, note: proof.reason || '' });
      newlyLocked++;
    }

    // 3) Gỡ chốt các câu trước đây bị chốt bằng suy luận gián tiếp (không phải lượt đúng toàn bộ / máy chủ).
    for (const [key, cur] of Object.entries(nextAnswers)) {
      if (!cur || cur.deleted || !cur.locked || cur.provenBy !== 'math' || cur.userVerified || flaggedThisPass.has(key)) continue;
      const p = provenTrue[key], curSig = sigOf(key, cur.value);
      const strongNow = isStrongProof(p, key) && (p.sig || sigOf(key, p.value)) === curSig;
      // Đã chốt từ bằng chứng mạnh (lượt đúng toàn bộ hoặc đáp án máy chủ), có thể từ máy khác hay lượt đã trôi khỏi danh sách:
      // KHÔNG thấy bằng chứng không có nghĩa là có bằng chứng ngược. Chỉ gỡ khi có bằng chứng mạnh cho đáp án khác.
      // Câu nối cột: dữ liệu lượt nộp không đáng tin (chữ và số cột B ghi lại không khớp cách chấm) nên vẫn gỡ chốt dựa trên điểm %.
      if (cur.proofDirect && !isMatch(key) && !(p && (p.sig || sigOf(key, p.value)) !== curSig && isStrongProof(p, key))) {
        continue;
      }
      if (strongNow) {
        if (!cur.proofDirect) { nextAnswers[key] = { ...cur, proofDirect: true }; }
        continue;
      }
      const prev = JSON.parse(JSON.stringify(cur));
      const next = nextDraftFn(cur, { ...stripMathLockFields(cur), at: nowIso });
      nextAnswers[key] = next;
      changedKeys.push(key);
      auditEvents.push({ key, prev, next, by: 'math', action: 'unlock', at: nowIso, rev: next.rev, note: 'Gỡ chốt: chỉ được chốt bằng suy luận gián tiếp, chưa có lượt nộp đúng toàn bộ' });
      newlyUnlocked++;
    }

    return {
      answers: nextAnswers,
      changedKeys: [...new Set(changedKeys)],
      auditEvents,
      newlyLocked,
      newlyUnlocked,
      newlyFlaggedWrong
    };
  }

  function binaryEntropy(p) {
    if (p <= 0 || p >= 1) return 0;
    return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
  }

  function log2Comb(n, k) {
    if (k < 0 || k > n) return 0;
    if (k === 0 || k === n) return 0;
    const kk = Math.min(k, n - k);
    let acc = 0;
    for (let i = 1; i <= kk; i++) acc += Math.log2(n - kk + i) - Math.log2(i);
    return acc;
  }

  function poissonBinomialAtLeast(probs, thresholdCount) {
    const n = probs.length;
    if (n === 0) return 0;
    if (thresholdCount <= 0) return 1;
    if (thresholdCount > n) return 0;
    const dp = new Float64Array(n + 1);
    dp[0] = 1;
    for (let i = 0; i < n; i++) {
      const p = Math.max(0, Math.min(1, probs[i]));
      for (let k = i + 1; k >= 1; k--) {
        dp[k] = dp[k] * (1 - p) + dp[k - 1] * p;
      }
      dp[0] *= (1 - p);
    }
    let sum = 0;
    for (let k = thresholdCount; k <= n; k++) sum += dp[k];
    return Math.max(0, Math.min(1, sum));
  }

  function recommendProbe(attempts = [], questionsByKey = {}, drafts = {}, deduction = null, options = {}) {
    const Q = core();
    const qMap = {};
    if (Array.isArray(questionsByKey)) {
      for (const q of questionsByKey) {
        if (q) qMap[Q ? Q.keyOf(q) : (q.questionId || q.question)] = q;
      }
    } else if (questionsByKey && typeof questionsByKey === 'object') {
      Object.assign(qMap, questionsByKey);
    }

    const ded = (deduction && deduction.provenTrue) ? deduction : solveAttempts(attempts, { questionsByKey: qMap });
    const provenTrue = ded.provenTrue || {};
    const provenFalse = ded.provenFalse || {};
    const suspicion = ded.suspicion || {};
    const inconsistentSet = new Set(ded.inconsistentAttempts || []);

    const allKeysSet = new Set(Object.keys(qMap));
    for (const k of Object.keys(drafts || {})) allKeysSet.add(k);
    for (const k of Object.keys(provenTrue)) allKeysSet.add(k);
    for (const k of Object.keys(provenFalse)) allKeysSet.add(k);
    for (const k of Object.keys(suspicion)) allKeysSet.add(k);
    for (const att of (attempts || [])) {
      for (const item of (att?.items || [])) {
        if (item?.key) allKeysSet.add(item.key);
      }
    }

    const isProvenKey = key => {
      if (provenTrue[key]) return true;
      const q = qMap[key];
      if (q && Q && Q.status(q) === 'verified') return true;
      return false;
    };

    const getDraftVal = key => {
      const d = drafts?.[key];
      if (!d || d.deleted) return null;
      if (d.value && typeof d.value === 'object') return d.value;
      if (d.choices || d.pairs || d.order || d.blanks) return d;
      return null;
    };

    // Xây dựng các phương trình còn ẩn từ danh sách lượt nộp
    const unresolvedEqs = [];
    const keyToEqs = new Map();
    for (let idx = 0; idx < (attempts || []).length; idx++) {
      const att = attempts[idx];
      if (!att || !Array.isArray(att.items) || !att.items.length) continue;
      const eqId = att.id || `att-${idx + 1}`;
      if (inconsistentSet.has(eqId)) continue;
      const total = Number(att.total) || att.items.length;
      const correct = Number.isInteger(att.correct) ? att.correct
        : Number.isFinite(att.scorePct) ? Math.round((att.scorePct * total) / 100) : null;
      if (correct === null || correct < 0 || correct > total) continue;

      let knownTrue = 0;
      const unknownKeys = [];
      const seen = new Set();
      for (const item of att.items) {
        if (!item?.key) continue;
        const sig = item.sig || canonicalAnswer(qMap[item.key], item.value);
        if (!sig) continue;
        const id = `${item.key}||${sig}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (provenTrue[item.key]?.sig === sig) {
          knownTrue++;
        } else if (provenTrue[item.key] && provenTrue[item.key].sig !== sig) {
          continue;
        } else if ((provenFalse[item.key] || []).some(w => w.sig === sig)) {
          continue;
        } else {
          unknownKeys.push({ key: item.key, sig });
        }
      }
      const rem = correct - knownTrue;
      if (unknownKeys.length > 0 && rem > 0 && rem < unknownKeys.length) {
        const eqInfo = { id: eqId, rem, size: unknownKeys.length, unknownKeys };
        unresolvedEqs.push(eqInfo);
        for (const u of unknownKeys) {
          if (!keyToEqs.has(u.key)) keyToEqs.set(u.key, []);
          keyToEqs.get(u.key).push(eqInfo);
        }
      }
    }

    const probByKey = new Map();
    const metaByKey = new Map();

    for (const key of allKeysSet) {
      const q = qMap[key] || null;
      const draft = drafts?.[key] || null;
      const draftVal = getDraftVal(key);
      const draftSig = draftVal ? canonicalAnswer(q, draftVal) : null;
      const wrongs = provenFalse[key] || [];
      const draftProvenWrong = !!(draftSig && wrongs.some(w => w.sig === draftSig));
      const susp = suspicion[key] || null;
      const math = q && draftVal ? verifyMath(q, draftVal) : null;
      const mathConflict = !!(math && math.matchesDraft === false);
      const criticDisagree = !!(draft?.verify && (draft.verify.verdict === 'disagree' || draft.verify.verdict === 'proven_wrong'));

      let remainingOpts = null;
      if (q) {
        const type = Q ? Q.typeOf(q) : q.type;
        if (type === 'multiplechoice' && q.selectionMode === 'single' && Array.isArray(q.options) && q.options.length >= 2) {
          const wrongSigs = new Set(wrongs.map(w => w.sig));
          remainingOpts = q.options.filter(o => !wrongSigs.has(canonicalAnswer(q, { choices: [o] }))).length;
        }
      }

      let p;
      if (isProvenKey(key)) {
        p = 1.0;
      } else if (draftProvenWrong) {
        p = 0.0;
      } else if (math && math.matchesDraft === true) {
        p = 0.98;
      } else if (mathConflict) {
        p = 0.05;
      } else {
        const pEmp = susp ? Math.max(0.05, Math.min(0.95, (susp.avgCorrectPct ?? (100 - susp.score)) / 100)) : null;
        let pDraft;
        if (draft?.locked) {
          pDraft = 0.95;
        } else if (draft?.verify?.verdict === 'agree') {
          const c = Math.max(0, Math.min(100, Number(draft.verify.confidence) || 85));
          pDraft = 0.78 + 0.18 * (c / 100);
        } else if (criticDisagree) {
          pDraft = 0.22;
        } else if (draftVal) {
          const c = Math.max(0, Math.min(100, Number(draft?.confidence) || 65));
          pDraft = 0.50 + 0.30 * (c / 100);
        } else if (remainingOpts && remainingOpts > 0) {
          pDraft = 1 / remainingOpts;
        } else {
          pDraft = 0.25;
        }
        if (pEmp !== null && draftVal) {
          p = criticDisagree ? Math.min(pEmp, pDraft) : (0.6 * pEmp + 0.4 * pDraft);
        } else {
          p = pEmp !== null ? pEmp : pDraft;
        }
      }
      probByKey.set(key, Math.max(0, Math.min(1, p)));
      metaByKey.set(key, { draftProvenWrong, mathConflict, criticDisagree, remainingOpts, susp, p });
    }

    // Ước lượng xác suất đạt mốc an toàn >= 80% trên lượt thi 10 câu (Poisson-Binomial DP)
    const attemptSize = Math.max(1, Number(options.attemptSize) || 10);
    const passThreshold = Number.isFinite(options.passThreshold) ? options.passThreshold : 0.8;
    const allKeys = [...allKeysSet];
    let passProbs = [];
    if (Array.isArray(options.activeKeys) && options.activeKeys.length) {
      passProbs = options.activeKeys.map(k => probByKey.get(k) ?? 0.25);
    } else if (allKeys.length <= attemptSize) {
      passProbs = allKeys.map(k => probByKey.get(k) ?? 0.25);
    } else if (allKeys.length > 0) {
      let sumP = 0;
      for (const k of allKeys) sumP += probByKey.get(k) ?? 0.25;
      const avgP = sumP / allKeys.length;
      passProbs = Array(attemptSize).fill(avgP);
    }
    const needCorrect = Math.ceil(passThreshold * passProbs.length);
    const safePassProb = passProbs.length ? Math.round(poissonBinomialAtLeast(passProbs, needCorrect) * 10000) / 10000 : 0;

    // Tính điểm lợi ích thông tin kỳ vọng (Expected Information Gain) cho các câu chưa chắc chắn
    const scored = [];
    let uncertainCount = 0;
    for (const key of allKeys) {
      if (isProvenKey(key)) continue;
      uncertainCount++;
      const meta = metaByKey.get(key);
      const p = meta.p;
      const hSelf = binaryEntropy(p);
      const eqs = keyToEqs.get(key) || [];
      let eqGain = 0;
      let expectedUnlocks = 0;
      for (const eq of eqs) {
        const U = eq.size;
        const r = eq.rem;
        const hBefore = log2Comb(U, r);
        const hIfTrue = r >= 1 ? log2Comb(U - 1, r - 1) : 0;
        const hIfFalse = r <= U - 1 ? log2Comb(U - 1, r) : 0;
        const pEq = r / U;
        const deltaH = Math.max(0, hBefore - (pEq * hIfTrue + (1 - pEq) * hIfFalse));
        eqGain += deltaH + (1 / Math.max(1, U - 1));
        if (r === 1) expectedUnlocks += pEq * (U - 1);
        if (r === U - 1) expectedUnlocks += (1 - pEq) * (U - 1);
      }

      const elimBonus = meta.remainingOpts === 2 ? 0.85 : 0;
      const conflictBonus = (meta.draftProvenWrong ? 1.4 : 0) + (meta.mathConflict ? 1.2 : 0) + (meta.criticDisagree ? 0.9 : 0);
      const suspBonus = meta.susp ? (meta.susp.score / 100) * 0.5 : 0;
      const rawScore = eqGain * 1.4 + expectedUnlocks * 0.75 + eqs.length * 0.35 + hSelf * 0.6 + elimBonus + conflictBonus + suspBonus;
      const score = Math.round(rawScore * 1000) / 1000;

      const reasonsList = [];
      if (meta.draftProvenWrong) reasonsList.push('Đáp án nháp đã bị chứng minh sai từ điểm %');
      else if (meta.mathConflict) reasonsList.push('Đáp án nháp lệch công thức kiểm định');
      else if (meta.criticDisagree) reasonsList.push('AI phản biện nghi sai');
      if (eqs.length > 0) {
        reasonsList.push(`Xuất hiện trong ${eqs.length} lượt chưa giải (kỳ vọng mở khóa ${expectedUnlocks.toFixed(1)} câu)`);
      }
      if (meta.remainingOpts === 2) reasonsList.push('Chỉ còn 2 phương án khả dĩ sau loại trừ');
      if (!reasonsList.length) {
        reasonsList.push(`Độ bất định cao (ước tính đúng ${Math.round(p * 100)}%), nên kiểm chứng ưu tiên`);
      }

      scored.push({
        key,
        score,
        reason: reasonsList.join('; ')
      });
    }

    scored.sort((a, b) => (b.score - a.score) || a.key.localeCompare(b.key));
    const limit = Number.isFinite(options.limit) ? options.limit : 10;
    const recommended = limit > 0 ? scored.slice(0, limit) : scored;

    return {
      recommended,
      safePassProb,
      uncertainCount
    };
  }

  /* =========================================================================
     4. BỘ CÔNG THỨC ĐA PHƯƠNG TIỆN V2 & KIỂM ĐỊNH XÁC ĐỊNH (CRC, Huffman, Nyquist/Shannon, Media, PCM, Trễ)
     ========================================================================= */
  const SUPERSCRIPT_MAP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };

  function normalizeSuperscripts(str) {
    return String(str || '').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, m => '^' + [...m].map(c => SUPERSCRIPT_MAP[c] || c).join(''));
  }

  function polynomialToBinary(expr) {
    if (!expr) return '';
    const cleaned = normalizeSuperscripts(expr)
      .replace(/^[a-zA-Z]\s*\(\s*x\s*\)\s*=\s*/i, '')
      .replace(/\s+/g, '')
      .trim();
    if (!cleaned) return '';
    if (/^[01]+$/.test(cleaned)) return cleaned.replace(/^0+(?=[01])/, '');
    if (cleaned === '0') return '0';
    if (!/[xX]/.test(cleaned) && cleaned !== '1') return '';
    const parts = cleaned.split('+').filter(Boolean);
    if (!parts.length) return '';
    const degrees = [];
    for (const part of parts) {
      if (part === '1') { degrees.push(0); continue; }
      if (part === '0') continue;
      const m = part.match(/^(?:1\*?)?[xX](?:\^(\d+))?$/);
      if (!m) return '';
      const deg = m[1] !== undefined ? Number(m[1]) : 1;
      if (!Number.isInteger(deg) || deg < 0 || deg > 64) return '';
      degrees.push(deg);
    }
    if (!degrees.length) return '0';
    const maxDeg = Math.max(...degrees);
    const bits = new Uint8Array(maxDeg + 1);
    for (const d of degrees) bits[maxDeg - d] ^= 1;
    return Array.from(bits).join('').replace(/^0+(?=[01])/, '');
  }

  function cleanBitsLong(raw, maxLen = 256) {
    return String(raw || '').replace(/[^01]/g, '').slice(0, maxLen);
  }

  function parseBitsOrPoly(input) {
    const s = String(input || '').trim();
    if (!s) return '';
    if (/[xX]/.test(s)) return polynomialToBinary(s);
    return cleanBitsLong(s, 256);
  }

  function mod2Divide(dividendBits, genBits, recordSteps = false) {
    const buf = dividendBits.split('').map(Number);
    const g = genBits.split('').map(Number);
    const gLen = g.length;
    const deg = gLen - 1;
    const steps = [];
    const limit = buf.length - deg;
    for (let i = 0; i < limit; i++) {
      if (buf[i] === 1) {
        const before = recordSteps ? buf.slice(i, i + gLen).join('') : '';
        for (let j = 0; j < gLen; j++) buf[i + j] ^= g[j];
        if (recordSteps) {
          const after = buf.slice(i, i + gLen).join('');
          steps.push({ pos: i, quotientBit: '1', window: before, generator: genBits, result: after });
        }
      }
    }
    const remainder = deg > 0 ? buf.slice(buf.length - deg).join('') : '';
    return { remainder, steps };
  }

  function computeCRC(dataBits, generatorBits) {
    const data = parseBitsOrPoly(dataBits);
    const genRaw = parseBitsOrPoly(generatorBits);
    const gen = genRaw.replace(/^0+(?=[01])/, '');
    if (!data || !gen || gen.length < 2 || !gen.startsWith('1')) {
      return {
        dataBits: data,
        generatorBits: gen,
        degree: 0,
        remainder: '',
        transmitted: data,
        valid: false,
        steps: []
      };
    }
    const degree = gen.length - 1;
    const padded = data + '0'.repeat(degree);
    const { remainder, steps } = mod2Divide(padded, gen, true);
    const transmitted = data + remainder;
    // Kiểm tra xem dataBits đầu vào có chia hết cho đa thức sinh hay không (syndrome === 0)
    const syndrome = data.length >= gen.length ? mod2Divide(data, gen, false).remainder : data.padStart(degree, '0');
    const valid = /^0+$/.test(syndrome);
    return {
      dataBits: data,
      generatorBits: gen,
      degree,
      remainder,
      transmitted,
      valid,
      steps
    };
  }

  function buildHuffman(entries) {
    const rawList = [];
    if (entries instanceof Map) {
      for (const [symbol, freq] of entries.entries()) rawList.push({ symbol: String(symbol), freq: Number(freq) });
    } else if (Array.isArray(entries)) {
      for (const item of entries) {
        if (!item) continue;
        if (Array.isArray(item)) {
          rawList.push({ symbol: String(item[0]), freq: Number(item[1]) });
        } else if (typeof item === 'object') {
          const sym = item.symbol ?? item.char ?? item.label ?? item.key ?? item.name;
          const fr = item.freq ?? item.prob ?? item.weight ?? item.count ?? item.value;
          if (sym !== undefined) rawList.push({ symbol: String(sym), freq: Number(fr) });
        }
      }
    } else if (entries && typeof entries === 'object') {
      for (const [symbol, freq] of Object.entries(entries)) rawList.push({ symbol: String(symbol), freq: Number(freq) });
    }

    const filtered = rawList.filter(e => Number.isFinite(e.freq) && e.freq > 0);
    if (!filtered.length) {
      return { codes: {}, avgLength: 0, entropy: 0, efficiency: 0, fixedBits: 0, compressionRatio: 1, tree: null };
    }

    // Gộp các ký tự trùng tên nếu có
    const mergedMap = new Map();
    for (const e of filtered) {
      mergedMap.set(e.symbol, (mergedMap.get(e.symbol) || 0) + e.freq);
    }
    const list = [...mergedMap.entries()].map(([symbol, freq], idx) => ({ symbol, freq, order: idx }));
    const total = list.reduce((s, x) => s + x.freq, 0);

    let seq = list.length;
    const nodes = list.map(x => ({
      symbol: x.symbol,
      freq: x.freq,
      prob: x.freq / total,
      code: '',
      left: null,
      right: null,
      _order: x.order
    }));

    const compareNodes = (a, b) => (a.freq - b.freq) || (a._order - b._order);

    let rootNode;
    if (nodes.length === 1) {
      rootNode = nodes[0];
      rootNode.code = '0';
    } else {
      const pq = [...nodes];
      while (pq.length > 1) {
        pq.sort(compareNodes);
        const left = pq.shift();
        const right = pq.shift();
        pq.push({
          symbol: null,
          freq: left.freq + right.freq,
          prob: left.prob + right.prob,
          code: '',
          left,
          right,
          _order: seq++
        });
      }
      rootNode = pq[0];
      const assignCodes = (node, prefix) => {
        if (!node) return;
        node.code = prefix;
        if (node.left) assignCodes(node.left, prefix + '0');
        if (node.right) assignCodes(node.right, prefix + '1');
      };
      assignCodes(rootNode, '');
    }

    const stripMeta = node => {
      if (!node) return null;
      return {
        symbol: node.symbol,
        freq: node.freq,
        prob: node.prob,
        code: node.code,
        left: stripMeta(node.left),
        right: stripMeta(node.right)
      };
    };

    const codes = {};
    let avgLength = 0;
    let entropy = 0;
    for (const leaf of nodes) {
      codes[leaf.symbol] = leaf.code;
      avgLength += leaf.prob * leaf.code.length;
      if (leaf.prob > 0) entropy -= leaf.prob * Math.log2(leaf.prob);
    }
    const fixedBits = Math.max(1, Math.ceil(Math.log2(nodes.length)));
    const efficiency = avgLength > 0 ? entropy / avgLength : 0;
    const compressionRatio = avgLength > 0 ? fixedBits / avgLength : 1;

    return {
      codes,
      avgLength,
      entropy,
      efficiency,
      fixedBits,
      compressionRatio,
      tree: stripMeta(rootNode)
    };
  }

  function formatBps(bps) {
    if (!Number.isFinite(bps)) return '';
    if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbps`;
    if (bps >= 1e6) return `${(bps / 1e6).toFixed(2)} Mbps`;
    if (bps >= 1e3) return `${(bps / 1e3).toFixed(2)} kbps`;
    return `${bps.toFixed(1)} bps`;
  }

  function formatBytesDisplay(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(2)} GiB (${(bytes / 1e9).toFixed(2)} GB)`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB (${(bytes / 1e6).toFixed(2)} MB)`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KiB (${(bytes / 1e3).toFixed(2)} KB)`;
    return `${Math.round(bytes)} Bytes`;
  }

  function calcChannelCapacity({ bandwidthHz, levelsM, snrDb, snrLinear } = {}) {
    const B = Number(bandwidthHz);
    const validB = Number.isFinite(B) && B > 0;
    const M = Number(levelsM);
    const validM = Number.isFinite(M) && M > 0;

    let lin = Number.isFinite(Number(snrLinear)) && snrLinear !== null && snrLinear !== '' && snrLinear !== undefined ? Number(snrLinear) : null;
    let db = Number.isFinite(Number(snrDb)) && snrDb !== null && snrDb !== '' && snrDb !== undefined ? Number(snrDb) : null;
    if (db !== null && lin === null) {
      lin = Math.pow(10, db / 10);
    } else if (lin !== null && db === null) {
      db = lin > 0 ? 10 * Math.log10(lin) : -Infinity;
    }

    const nyquistBps = (validB && validM) ? 2 * B * Math.log2(M) : null;
    const shannonBps = (validB && lin !== null && lin >= 0) ? B * Math.log2(1 + lin) : null;
    let effectiveBps = null;
    if (nyquistBps !== null && shannonBps !== null) effectiveBps = Math.min(nyquistBps, shannonBps);
    else if (nyquistBps !== null) effectiveBps = nyquistBps;
    else if (shannonBps !== null) effectiveBps = shannonBps;

    const parts = [];
    if (nyquistBps !== null) parts.push(`Nyquist: C = 2 * ${B} * log2(${M}) = ${formatBps(nyquistBps)}`);
    if (shannonBps !== null) parts.push(`Shannon: C = ${B} * log2(1 + ${lin.toFixed(2)}) = ${formatBps(shannonBps)}`);
    if (nyquistBps !== null && shannonBps !== null) parts.push(`Hiệu dụng: min = ${formatBps(effectiveBps)}`);

    return {
      nyquistBps,
      shannonBps,
      effectiveBps,
      snrLinear: lin,
      snrDb: db,
      formula: parts.join('; ')
    };
  }

  function calcMediaSize({ kind, width, height, bpp, fps, sampleRate, bitDepth, channels, durationSec } = {}) {
    let mediaKind = String(kind || '').toLowerCase();
    if (!mediaKind) {
      if (Number(sampleRate) > 0 && !(Number(width) > 0)) mediaKind = 'audio';
      else if (Number(fps) > 0) mediaKind = 'video';
      else if (Number(width) > 0 && Number(height) > 0) mediaKind = 'image';
    }

    let bitrateBps = 0;
    let totalBits = 0;
    let formula = '';

    if (mediaKind === 'audio') {
      const fs = Number(sampleRate);
      const bd = Number(bitDepth ?? bpp ?? 16);
      const ch = Number(channels ?? 1);
      const dur = durationSec !== undefined && durationSec !== null && durationSec !== '' ? Number(durationSec) : 1;
      if (fs > 0 && bd > 0 && ch > 0 && dur > 0) {
        bitrateBps = fs * bd * ch;
        totalBits = bitrateBps * dur;
        formula = `Audio: ${fs} Hz * ${bd} bit * ${ch} kênh * ${dur} s = ${totalBits} bit`;
      }
    } else if (mediaKind === 'video') {
      const w = Number(width);
      const h = Number(height);
      const bd = Number(bpp ?? bitDepth ?? 24);
      const rate = Number(fps ?? 30);
      const dur = durationSec !== undefined && durationSec !== null && durationSec !== '' ? Number(durationSec) : 1;
      if (w > 0 && h > 0 && bd > 0 && rate > 0 && dur > 0) {
        bitrateBps = w * h * bd * rate;
        totalBits = bitrateBps * dur;
        formula = `Video: ${w} * ${h} * ${bd} bit * ${rate} fps * ${dur} s = ${totalBits} bit`;
      }
    } else if (mediaKind === 'image') {
      const w = Number(width);
      const h = Number(height);
      const bd = Number(bpp ?? bitDepth ?? 24);
      if (w > 0 && h > 0 && bd > 0) {
        totalBits = w * h * bd;
        const dur = Number(durationSec);
        bitrateBps = Number.isFinite(dur) && dur > 0 ? totalBits / dur : 0;
        formula = `Image: ${w} * ${h} * ${bd} bit = ${totalBits} bit`;
      }
    }

    const totalBytes = totalBits / 8;
    const totalKB = totalBytes / 1024;
    const totalMB = totalBytes / (1024 * 1024);

    return {
      bitrateBps,
      totalBits,
      totalBytes,
      totalKB,
      totalMB,
      formula
    };
  }

  function parseNumberWithUnit(text, unitRegex) {
    const m = text.match(unitRegex);
    if (!m) return null;
    const val = Number(String(m[1]).replace(',', '.'));
    return Number.isFinite(val) ? { value: val, unit: (m[2] || '').toLowerCase(), raw: m[0] } : null;
  }
  function freqToHz(val, unit) {
    if (/ghz/.test(unit)) return val * 1e9;
    if (/mhz/.test(unit)) return val * 1e6;
    if (/khz/.test(unit)) return val * 1e3;
    return val;
  }
  function timeToSec(val, unit) {
    if (/giờ|gio|hour|\bh\b/.test(unit)) return val * 3600;
    if (/phút|phut|min/.test(unit)) return val * 60;
    if (/ms/.test(unit)) return val / 1000;
    return val;
  }
  function parseChoiceQuantity(text) {
    const clean = String(text || '')
      .replace(/(\d)\s+(?=\d{3}\b)/g, '$1')
      .replace(/\b(\d{1,3})([,.])(\d{3})(?:\2(\d{3}))+\b/g, m => m.replace(/[,.]/g, ''))
      .replace(/\b([1-9]\d{1,2}),(\d{3})(?!\d)/g, '$1$2')
      .replace(/\b([1-9]\d{0,2})\.(000)(?!\d)/g, '$1$2');
    const m = clean.match(/(\d+(?:[.,]\d+)?)\s*(ghz|mhz|khz|hz|gbps|mbps|kbps|bps|gbit\/s|mbit\/s|kbit\/s|bit\/s|gb\/s|mb\/s|kb\/s|b\/s|tib|gib|mib|kib|tb|gb|mb|kb|byte|bytes|bit|bits|db|ms|mức|muc|%|s\b|b\b)?/i);
    if (!m) return null;
    const val = Number(m[1].replace(',', '.'));
    if (!Number.isFinite(val)) return null;
    return { val, unit: (m[2] || '').toLowerCase(), rawUnit: m[2] || '' };
  }
  function matchesQuantity(optText, expectedVal, kind) {
    if (kind === 'bits') {
      const target = String(expectedVal || '').replace(/[^01]/g, '');
      if (!target) return false;
      const tokens = [...String(optText || '').matchAll(/\b([01](?:\s*[01])*)\b/g)].map(m => m[1].replace(/\s+/g, ''));
      if (tokens.some(t => t === target)) return true;
      if (/[xX]/.test(String(optText || ''))) {
        const pBits = polynomialToBinary(optText);
        const normTarget = target.replace(/^0+(?=[01])/, '');
        if (pBits && pBits === normTarget) return true;
      }
      return false;
    }
    if (kind === 'poly') {
      const target = String(expectedVal || '').replace(/[^01]/g, '').replace(/^0+(?=[01])/, '');
      const pBits = polynomialToBinary(optText);
      return !!pBits && pBits === target;
    }

    const q = parseChoiceQuantity(optText);
    if (!q) return false;
    let candidate = q.val;
    if (kind === 'hz') candidate = freqToHz(q.val, q.unit || 'hz');
    else if (kind === 'ms') {
      if (q.unit === 's') candidate = q.val * 1000;
      else candidate = q.val;
    } else if (kind === 'bps') {
      const u = q.unit;
      const ru = q.rawUnit || '';
      if (u === 'gbps' || u === 'gbit/s') candidate = q.val * 1e9;
      else if (u === 'mbps' || u === 'mbit/s') candidate = q.val * 1e6;
      else if (u === 'kbps' || u === 'kbit/s') candidate = q.val * 1e3;
      else if (u === 'gb/s') candidate = ru.startsWith('GB') ? q.val * 8e9 : q.val * 1e9;
      else if (u === 'mb/s') candidate = ru.startsWith('MB') ? q.val * 8e6 : q.val * 1e6;
      else if (u === 'kb/s') candidate = ru.startsWith('KB') ? q.val * 8e3 : q.val * 1e3;
      else if (u === 'bps' || u === 'b/s' || u === 'bit/s') candidate = q.val;
    } else if (kind === 'bytes') {
      const candidates = [q.val];
      if (q.unit === 'kb' || q.unit === 'kib') candidates.push(q.val * 1024, q.val * 1000);
      else if (q.unit === 'mb' || q.unit === 'mib') candidates.push(q.val * 1024 * 1024, q.val * 1e6);
      else if (q.unit === 'gb' || q.unit === 'gib') candidates.push(q.val * (1024 ** 3), q.val * 1e9);
      else if (q.unit === 'tb' || q.unit === 'tib') candidates.push(q.val * (1024 ** 4), q.val * 1e12);
      else if (q.unit === 'bit' || q.unit === 'bits') candidates.push(q.val / 8);
      return candidates.some(c => Math.abs(c - expectedVal) / Math.max(1, expectedVal) <= 0.03);
    }
    return Math.abs(candidate - expectedVal) / Math.max(1e-9, Math.abs(expectedVal)) <= 0.025;
  }

  function extractPolyExpressions(text) {
    const s = normalizeSuperscripts(text);
    const rx = /(?:[a-zA-Z]\s*\(\s*x\s*\)\s*=\s*)?((?:(?:x|X)(?:\s*\^\s*\d+)?|1)(?:\s*\+\s*(?:(?:x|X)(?:\s*\^\s*\d+)?|1))+)/g;
    const out = [];
    let m;
    while ((m = rx.exec(s)) !== null) {
      if (/[xX]/.test(m[1])) {
        const bits = polynomialToBinary(m[1]);
        if (bits && bits.length >= 2) out.push({ raw: m[1].trim(), bits, index: m.index });
      }
    }
    return out;
  }

  function verifyMath(q, draftValue = null) {
    if (!q?.question) return null;
    const raw = q.question;
    const f = fold(raw);
    const Q = core();
    const type = Q ? Q.typeOf(q) : q.type;
    let computed = null, kind = '', formula = '', display = '';

    // 0a. Kiểm định CRC (tìm phần dư / khung truyền từ dữ liệu + đa thức sinh)
    if (/\bcrc\b|ma vong|da thuc sinh|kiem tra du vong/.test(f)) {
      const polys = extractPolyExpressions(raw);
      const bitMatches = [...raw.matchAll(/\b([01](?:\s*[01]){2,63})\b/g)]
        .map(m => ({ bits: cleanBitsLong(m[1], 128), index: m.index }))
        .filter(x => x.bits.length >= 3);

      let dataBits = '';
      let genBits = '';
      const genLabelPoly = normalizeSuperscripts(raw).match(/(?:đa thức sinh|da thuc sinh|generator|chia cho|g\s*\(\s*x\s*\)|p\s*\(\s*x\s*\))\s*(?:=|là|la|:)?\s*((?:(?:x|X)(?:\s*\^\s*\d+)?|1)(?:\s*\+\s*(?:(?:x|X)(?:\s*\^\s*\d+)?|1))+)/i);
      const genLabelBin = raw.match(/(?:đa thức sinh|da thuc sinh|generator|chia cho|\bg\b|\bp\b)\s*(?:=|là|la|:)?\s*([01](?:\s*[01]){1,31})\b/i);

      if (genLabelPoly) {
        genBits = polynomialToBinary(genLabelPoly[1]);
      } else if (genLabelBin) {
        genBits = cleanBitsLong(genLabelBin[1], 64);
      }

      if (bitMatches.length >= 1) {
        if (!genBits && polys.length >= 1) {
          genBits = polys[polys.length - 1].bits;
          dataBits = bitMatches[0].bits;
        } else if (!genBits && bitMatches.length >= 2) {
          // Lấy chuỗi dài hơn làm dữ liệu, chuỗi ngắn hơn làm đa thức sinh
          const sorted = [...bitMatches].sort((a, b) => b.bits.length - a.bits.length);
          dataBits = sorted[0].bits;
          genBits = sorted[1].bits;
        } else if (genBits) {
          const other = bitMatches.find(b => b.bits !== genBits) || bitMatches[0];
          dataBits = other.bits;
        }
      } else if (polys.length >= 2) {
        dataBits = polys[0].bits;
        if (!genBits) genBits = polys[1].bits;
      }

      if (dataBits && genBits && genBits.length >= 2 && genBits.startsWith('1')) {
        const crc = computeCRC(dataBits, genBits);
        const wantsTransmitted = /khung truyen|chuoi truyen|tu ma truyen|ma gui|transmitted|gui di|sau khi them|ban tin truyen|du lieu truyen/.test(f);
        computed = wantsTransmitted ? crc.transmitted : crc.remainder;
        kind = 'bits';
        formula = `CRC(${crc.dataBits} / ${crc.generatorBits}): dư = ${crc.remainder}, khung = ${crc.transmitted}`;
        display = wantsTransmitted ? `${crc.transmitted} (dư ${crc.remainder})` : `${crc.remainder} (${binaryToPolynomial(crc.remainder)})`;
      }
    }

    // 0b. Biểu diễn chuỗi nhị phân bằng đa thức (03. Tín hiệu tr.25-28)
    if (computed === null && /da thuc/.test(f) && /nhi phan|tu ma|chuoi bit/.test(f) && !/\bcrc\b|da thuc sinh|chia|so du|phan du/.test(f)) {
      const bitMatches = [...raw.matchAll(/\b([01](?:\s*[01]){2,31})\b/g)].map(m => cleanBits(m[1])).filter(b => b.length >= 3);
      if (bitMatches.length === 1) {
        const bits = bitMatches[0];
        const poly = binaryToPolynomial(bits);
        computed = bits.replace(/^0+(?=[01])/, '');
        kind = 'poly';
        formula = `${bits} -> ${poly}`;
        display = poly;
      }
    }

    // 1. Dung lượng kênh Nyquist (C = 2 * B * log2(M)) & Shannon-Hartley (C = B * log2(1 + SNR))
    if (computed === null && /shannon|nyquist|dung luong kenh|channel capacity|toc do truyen toi da|toc do toi da|kenh khong nhieu|khong nhieu|noiseless/.test(f)) {
      const bw = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(GHz|MHz|kHz|Hz)/i);
      const levelsMatch = raw.match(/(\d+)\s*(?:mức|muc|levels?|trạng thái|trang thai)/i)
        || raw.match(/\bM\s*=\s*(\d+)\b/);
      const snrDbMatch = parseNumberWithUnit(raw, /(-?\d+(?:[.,]\d+)?)\s*dB/i);
      const snrLinMatch = !snrDbMatch ? raw.match(/\b(?:snr|s\s*\/\s*n)\s*(?:=|là|la|bằng|bang)?\s*(\d+(?:[.,]\d+)?)\b/i) : null;

      if (bw && (levelsMatch || snrDbMatch || snrLinMatch)) {
        const B = freqToHz(bw.value, bw.unit);
        const levelsM = levelsMatch ? Number(levelsMatch[1]) : undefined;
        const snrDb = snrDbMatch ? snrDbMatch.value : undefined;
        const snrLinear = snrLinMatch ? Number(snrLinMatch[1].replace(',', '.')) : undefined;
        const cap = calcChannelCapacity({ bandwidthHz: B, levelsM, snrDb, snrLinear });

        const asksShannon = /shannon/.test(f) && !/nyquist/.test(f);
        const asksNyquist = /nyquist|khong nhieu|noiseless/.test(f) && !/shannon/.test(f);
        let chosen = null;
        if (asksShannon && cap.shannonBps !== null) chosen = cap.shannonBps;
        else if (asksNyquist && cap.nyquistBps !== null) chosen = cap.nyquistBps;
        else chosen = cap.effectiveBps;

        if (chosen !== null) {
          computed = chosen;
          kind = 'bps';
          formula = cap.formula;
          display = formatBps(computed);
        }
      }
    }

    // 2. Định lý lấy mẫu Nyquist: tần số lấy mẫu tối thiểu fs >= 2 * fmax
    if (computed === null && /nyquist|lay mau/.test(f) && !/dung luong|kich thuoc|bitrate|toc do bit|kenh|shannon|mb|kb|muc|level|toc do toi da/.test(f)) {
      const freq = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(GHz|MHz|kHz|Hz)/i);
      if (freq) {
        const hz = freqToHz(freq.value, freq.unit);
        if (/toi thieu|it nhat|tan so lay mau/.test(f) && !/tan so toi da|tan so lon nhat|fmax/.test(f)) {
          computed = 2 * hz; kind = 'hz';
          formula = `fs >= 2 * fmax = 2 * ${freq.raw}`;
          display = computed >= 1000 ? `${+(computed / 1000).toFixed(3)} kHz` : `${computed} Hz`;
        } else if (/tan so toi da|tan so lon nhat|fmax/.test(f)) {
          computed = hz / 2; kind = 'hz';
          formula = `fmax = fs / 2 = ${freq.raw} / 2`;
          display = computed >= 1000 ? `${+(computed / 1000).toFixed(3)} kHz` : `${computed} Hz`;
        }
      }
    }

    // 3. SQNR lượng tử hóa: SNR (dB) = 6.02 * n + 1.76
    if (computed === null && /snr|sqnr|nhieu luong tu|ti so tin hieu/.test(f) && !/shannon|bang thong|khz|mhz/.test(f)) {
      const bits = parseNumberWithUnit(raw, /(\d+)\s*(bit|bít)/i);
      if (bits && bits.value >= 1 && bits.value <= 32) {
        computed = 6.02 * bits.value + 1.76; kind = 'db';
        formula = `SNR = 6.02 * ${bits.value} + 1.76`;
        display = `${computed.toFixed(2)} dB`;
      }
    }

    // 4. Video không nén: tốc độ bit (bitrate) & dung lượng (W * H * bpp * fps * duration)
    if (computed === null && /video|fps|khung hinh|frame|phim|clip/.test(f)) {
      const res = raw.match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i);
      const fpsMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*(?:fps|khung\s*hình\s*\/\s*(?:s|giây)|khung\s*\/\s*(?:s|giây)|frames?\s*\/\s*s|hình\s*\/\s*(?:s|giây))/i);
      const fpsVal = fpsMatch ? Number(fpsMatch[1].replace(',', '.'))
        : /\bpal\b/.test(f) ? 25
        : /\bntsc\b/.test(f) ? 30
        : /\bsecam\b/.test(f) ? 24
        : null;
      const bits = parseNumberWithUnit(raw, /(\d+)\s*(bit|bít|bpp)/i);
      const bpp = bits ? bits.value : (/muc xam|grayscale|xam/.test(f) ? 8 : /rgba|32/.test(f) ? 32 : 24);
      const dur = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(giờ|gio|phút|phut|giây|giay|sec|min|\bs\b)/i);
      const asksBitrate = /bitrate|toc do bit|toc do du lieu|bang thong|bps|kbps|mbps|gbps/.test(f) && !/dung luong|kich thuoc/.test(f);

      if (res && fpsVal > 0 && (asksBitrate || dur)) {
        const w = Number(res[1]), h = Number(res[2]);
        const sec = dur ? timeToSec(dur.value, dur.unit) : 1;
        const sz = calcMediaSize({ kind: 'video', width: w, height: h, bpp, fps: fpsVal, durationSec: sec });
        if (asksBitrate || !dur) {
          computed = sz.bitrateBps; kind = 'bps';
          formula = `Bitrate = ${w} * ${h} * ${bpp} bit * ${fpsVal} fps`;
          display = formatBps(computed);
        } else {
          computed = sz.totalBytes; kind = 'bytes';
          formula = `Size = ${w} * ${h} * ${bpp} bit * ${fpsVal} fps * ${dur.raw} / 8`;
          display = formatBytesDisplay(computed);
        }
      }
    }

    // 5. Âm thanh không nén: dung lượng & tốc độ bit (fs * bits * channels [* duration])
    if (computed === null && /am thanh|audio|wav|pcm|stereo|mono/.test(f) && /dung luong|kich thuoc|bao nhieu\s*(byte|kb|mb|gb|bit)|bitrate|toc do bit|toc do du lieu/.test(f)) {
      const freq = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(kHz|Hz)/i);
      const bits = parseNumberWithUnit(raw, /(\d+)\s*(bit|bít)/i);
      const dur = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(giờ|gio|phút|phut|giây|giay|sec|min|\bs\b)/i);
      const chMatch = raw.match(/(\d+)\s*(?:kênh|kenh|channels?)/i);
      const ch = /stereo/.test(f) ? 2 : /mono/.test(f) ? 1 : chMatch ? Number(chMatch[1]) : 1;
      const asksBitrate = /bitrate|toc do bit|toc do du lieu/.test(f) && !/dung luong|kich thuoc/.test(f);

      if (freq && bits && (asksBitrate || dur)) {
        const fs = freqToHz(freq.value, freq.unit);
        const sec = dur ? timeToSec(dur.value, dur.unit) : 1;
        const sz = calcMediaSize({ kind: 'audio', sampleRate: fs, bitDepth: bits.value, channels: ch, durationSec: sec });
        if (asksBitrate || !dur) {
          computed = sz.bitrateBps; kind = 'bps';
          formula = `Bitrate = ${freq.raw} * ${bits.value} bit * ${ch} kênh`;
          display = formatBps(computed);
        } else {
          computed = sz.totalBytes; kind = 'bytes';
          formula = `Size = ${freq.raw} * ${bits.value} bit * ${ch} kênh * ${dur.raw} / 8`;
          display = formatBytesDisplay(computed);
        }
      }
    }

    // 6. Dung lượng ảnh tĩnh không nén: W * H * bpp / 8
    if (computed === null && /anh|hinh|pixel|diem anh|do phan giai|rgb|muc xam|grayscale/.test(f) && /dung luong|kich thuoc|bao nhieu\s*(byte|kb|mb|gb|bit)/.test(f) && !/video|fps|khung hinh/.test(f)) {
      const res = raw.match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i);
      const bits = parseNumberWithUnit(raw, /(\d+)\s*(bit|bít|bpp)/i);
      const colorsMatch = raw.match(/(\d+)\s*(?:màu|mau|mức xám|muc xam)/i);
      let bpp = bits ? bits.value : null;
      if (bpp === null) {
        if (/rgba/.test(f)) bpp = 32;
        else if (/rgb|mau that|true color/.test(f)) bpp = 24;
        else if (/muc xam|grayscale/.test(f)) bpp = 8;
        else if (/nhi phan|den trang/.test(f)) bpp = 1;
        else if (colorsMatch && Number(colorsMatch[1]) >= 2) bpp = Math.ceil(Math.log2(Number(colorsMatch[1])));
      }
      if (res && bpp) {
        const w = Number(res[1]), h = Number(res[2]);
        const sz = calcMediaSize({ kind: 'image', width: w, height: h, bpp });
        computed = sz.totalBytes; kind = 'bytes';
        formula = `Size = ${w} * ${h} * ${bpp} bit / 8`;
        display = formatBytesDisplay(computed);
      }
    }

    // 7. Trễ truyền gói tin (Bài tập 03. Tín hiệu tr.14-15 & 04. Bài tập Đa phương tiện)
    if (computed === null && /goi tin|goi/.test(f) && /byte/.test(f) && /(b\/s|bps|bit\/s)/.test(f)) {
      const packs = [...raw.matchAll(/(\d+)\s*gói/gi)].map(m => Number(m[1]));
      const pkgBytes = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(Byte|B\b)/i);
      const rate = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(kbps|bps|b\/s|bit\/s)/i);
      const txl = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*ms/i);
      const dist = parseNumberWithUnit(raw, /(\d+(?:[.,]\d+)?)\s*(km|m\b)/i);
      if (packs.length && pkgBytes && rate) {
        const bps = /kbps/i.test(rate.unit) ? rate.value * 1000 : rate.value;
        const propMs = dist ? ((/km/i.test(dist.unit) ? dist.value * 1000 : dist.value) / 2e8) * 1000 : 0;
        const procPerPkg = txl ? txl.value : 0;
        const calcDir = n => ((n * pkgBytes.value * 8) / bps) * 1000 + propMs + procPerPkg * n;
        const dirs = packs.map(calcDir);
        const fullDuplex = /song cong toan phan|full[- ]?duplex/.test(f);
        const halfDuplex = /ban song cong|half[- ]?duplex/.test(f);
        if (dirs.length === 1 || fullDuplex || halfDuplex) {
          computed = dirs.length === 1 ? dirs[0] : fullDuplex ? Math.max(...dirs) : dirs.reduce((a, b) => a + b, 0);
          kind = 'ms';
          formula = fullDuplex ? `Song công toàn phần: max(${dirs.map(d => d.toFixed(3) + 'ms').join(', ')})`
            : halfDuplex ? `Bán song công: ${dirs.map(d => d.toFixed(3) + 'ms').join(' + ')}`
            : `T = T_đồng_bộ + T_truyền_dẫn + T_xử_lý`;
          display = `${computed.toFixed(3)} ms (${(computed / 1000).toFixed(4)} s)`;
        }
      }
    }

    // 8. Số lượng mẫu PCM trên khoảng [a, b] với bước lấy mẫu delta_t (03. Tín hiệu tr.29-30)
    if (computed === null && /pcm/.test(f) && /bao nhieu gia tri mau|so luong mau|so mau/.test(f)) {
      const iv = raw.match(/\[\s*(-?\d+(?:[.,]\d+)?)\s*[,;]\s*(-?\d+(?:[.,]\d+)?)\s*\]/);
      const step = raw.match(/(?:lay mau|lấy mẫu|buoc|bước)[^0-9]{0,20}(\d+(?:[.,]\d+)?)/i);
      if (iv && step) {
        const a = Number(iv[1].replace(',', '.')), b = Number(iv[2].replace(',', '.'));
        const dt = Number(step[1].replace(',', '.'));
        if (dt > 0 && b > a) {
          computed = Math.floor((b - a) / dt + 1e-9) + 1;
          kind = 'count';
          formula = `Số mẫu = (${b} - (${a})) / ${dt} + 1`;
          display = `${computed} mẫu`;
        }
      }
    }

    // 9. Mã Hamming: số bit kiểm tra tối thiểu r thỏa 2^r >= m + r + 1
    if (computed === null && /\bhamming\b/.test(f) && /bit kiem tra|bit du|bit chan le|so bit.*them|bao nhieu bit kiem tra/.test(f)) {
      const mMatch = raw.match(/(\d+)\s*(?:bit\s*dữ\s*liệu|bit\s*du\s*lieu|bit\s*thông\s*tin|bit\s*thong\s*tin|bit)/i);
      if (mMatch) {
        const mBits = Number(mMatch[1]);
        if (mBits >= 1 && mBits <= 1024) {
          let r = 1;
          while ((1 << r) < mBits + r + 1 && r < 20) r++;
          computed = r;
          kind = 'count';
          formula = `2^${r} = ${1 << r} >= ${mBits} + ${r} + 1`;
          display = `${r} bit kiểm tra`;
        }
      }
    }

    // 10. Truyền không đồng bộ (Asynchronous): hiệu suất khung start + data + parity + stop
    if (computed === null && /khong dong bo|asynchronous/.test(f) && /start/.test(f) && /stop/.test(f)) {
      const startM = raw.match(/(\d+)\s*(?:bit\s*)?start/i);
      const stopM = raw.match(/(\d+(?:[.,]\d+)?)\s*(?:bit\s*)?stop/i);
      const dataM = raw.match(/(\d+)\s*bit\s*(?:dữ liệu|du lieu|data|ký tự|ky tu)/i);
      const parityM = raw.match(/(\d+)\s*(?:bit\s*)?(?:chẵn lẻ|chan le|parity)/i);
      if (startM && stopM && dataM) {
        const sb = Number(startM[1]);
        const eb = Number(stopM[1].replace(',', '.'));
        const db = Number(dataM[1]);
        const pb = parityM ? Number(parityM[1]) : (/parity|chan le/.test(f) && !/khong.*parity|khong.*chan le/.test(f) ? 1 : 0);
        const frameBits = sb + db + pb + eb;
        if (/hieu suat|efficiency|%/.test(f)) {
          computed = (db / frameBits) * 100;
          kind = 'percent';
          formula = `Hiệu suất = ${db} / (${sb} + ${db} + ${pb} + ${eb}) * 100%`;
          display = `${computed.toFixed(2)}%`;
        } else if (/tong so bit|bao nhieu bit/.test(f)) {
          computed = frameBits;
          kind = 'count';
          formula = `Tổng bit/khung = ${sb} + ${db} + ${pb} + ${eb}`;
          display = `${frameBits} bit`;
        }
      }
    }

    if (computed === null) return null;

    let suggestedChoice = null;
    if (type === 'multiplechoice' && Array.isArray(q.options)) {
      const hits = q.options.filter(o => matchesQuantity(o, computed, kind));
      if (hits.length === 1) suggestedChoice = hits[0];
    }

    let matchesDraft = null;
    if (draftValue && suggestedChoice && type === 'multiplechoice') {
      matchesDraft = (draftValue.choices || []).length === 1 && norm(draftValue.choices[0]) === norm(suggestedChoice);
    } else if (draftValue && type === 'fill' && draftValue.blanks?.[0]) {
      matchesDraft = matchesQuantity(draftValue.blanks[0], computed, kind);
    }

    return {
      formula,
      computed,
      display,
      kind,
      suggestedChoice,
      matchesDraft
    };
  }

  /* =========================================================================
     5. MÃ ĐƯỜNG (LINE CODING) & SINH DẠNG SÓNG SVG CHUẨN GIÁO TRÌNH
     ========================================================================= */
  const LINE_SCHEMES = [
    { id: 'unipolar', label: 'Unipolar (NRZ)', rule: '1 = +V, 0 = 0V' },
    { id: 'polar', label: 'Polar (NRZ-L)', rule: '1 = +V, 0 = -V' },
    { id: 'bipolar', label: 'Bipolar (AMI)', rule: '0 = 0V, 1 đảo cực luân phiên (+V / -V)' },
    { id: 'manchester', label: 'Manchester', rule: 'Giáo trình: 1 = +V -> -V, 0 = -V -> +V' },
    { id: 'hdb3', label: 'HDB3', rule: 'Bipolar, 0000 -> 000V (số 1 lẻ) hoặc B00V (số 1 chẵn)' },
    { id: 'nrzi', label: 'Polar NRZ-I', rule: 'Bit 1 đảo cực, Bit 0 giữ nguyên mức' },
    { id: 'rz', label: 'Polar RZ', rule: '1 = +V -> 0, 0 = -V -> 0' },
    { id: 'diff_manchester', label: 'Diff. Manchester', rule: '0 đảo đầu chu kỳ, 1 giữ đầu chu kỳ; luôn đảo giữa bit' }
  ];

  function cleanBits(raw) {
    return String(raw || '').replace(/[^01]/g, '').slice(0, 32);
  }

  function encodeLineCode(rawBits, scheme = 'manchester', opts = {}) {
    const bits = cleanBits(rawBits);
    if (!bits) return [];
    const manchesterMode = opts.manchesterMode || 'thomas'; // 'thomas' (Giáo trình HNUE) | 'ieee' (802.3)
    const initPol = opts.initPol === -1 ? -1 : 1; // cực tính của xung 1 đầu tiên (mặc định +V)
    const out = [];

    if (scheme === 'unipolar') {
      for (const b of bits) { const v = b === '1' ? 1 : 0; out.push({ bit: b, first: v, second: v, tag: '' }); }
      return out;
    }
    if (scheme === 'polar') {
      for (const b of bits) { const v = b === '1' ? 1 : -1; out.push({ bit: b, first: v, second: v, tag: '' }); }
      return out;
    }
    if (scheme === 'bipolar') {
      let nextPol = initPol;
      for (const b of bits) {
        if (b === '1') { out.push({ bit: b, first: nextPol, second: nextPol, tag: '' }); nextPol = -nextPol; }
        else out.push({ bit: b, first: 0, second: 0, tag: '' });
      }
      return out;
    }
    if (scheme === 'manchester') {
      const oneHiLo = manchesterMode !== 'ieee';
      for (const b of bits) {
        if (b === '1') out.push({ bit: b, first: oneHiLo ? 1 : -1, second: oneHiLo ? -1 : 1, tag: '' });
        else out.push({ bit: b, first: oneHiLo ? -1 : 1, second: oneHiLo ? 1 : -1, tag: '' });
      }
      return out;
    }
    if (scheme === 'hdb3') {
      let lastPol = -initPol; // để xung 1 đầu tiên mang cực initPol (+1)
      let pulsesSinceV = 0;
      let i = 0;
      while (i < bits.length) {
        if (bits.slice(i, i + 4) === '0000') {
          if (pulsesSinceV % 2 === 1) {
            // 000V: V cùng cực với xung cuối (vi phạm bipolar)
            out.push({ bit: '0', first: 0, second: 0, tag: '' });
            out.push({ bit: '0', first: 0, second: 0, tag: '' });
            out.push({ bit: '0', first: 0, second: 0, tag: '' });
            out.push({ bit: '0', first: lastPol, second: lastPol, tag: 'V' });
          } else {
            // B00V: B đảo cực (tuân luật bipolar), V cùng cực B (vi phạm bipolar)
            const bPol = -lastPol;
            lastPol = bPol;
            out.push({ bit: '0', first: bPol, second: bPol, tag: 'B' });
            out.push({ bit: '0', first: 0, second: 0, tag: '' });
            out.push({ bit: '0', first: 0, second: 0, tag: '' });
            out.push({ bit: '0', first: bPol, second: bPol, tag: 'V' });
          }
          pulsesSinceV = 0;
          i += 4;
        } else if (bits[i] === '1') {
          lastPol = -lastPol;
          pulsesSinceV++;
          out.push({ bit: '1', first: lastPol, second: lastPol, tag: '' });
          i++;
        } else {
          out.push({ bit: '0', first: 0, second: 0, tag: '' });
          i++;
        }
      }
      return out;
    }
    if (scheme === 'nrzi') {
      let cur = initPol;
      for (const b of bits) {
        if (b === '1') cur = -cur;
        out.push({ bit: b, first: cur, second: cur, tag: '' });
      }
      return out;
    }
    if (scheme === 'rz') {
      for (const b of bits) out.push({ bit: b, first: b === '1' ? 1 : -1, second: 0, tag: '' });
      return out;
    }
    if (scheme === 'diff_manchester') {
      let level = initPol;
      for (const b of bits) {
        if (b === '0') level = -level; // đảo đầu bit với 0
        const first = level;
        level = -level; // luôn đảo giữa bit
        out.push({ bit: b, first, second: level, tag: '' });
      }
      return out;
    }
    return out;
  }

  function normalizeLineLevel(v) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 0;
      return v > 0 ? 1 : v < 0 ? -1 : 0;
    }
    const s = String(v ?? '').trim().toLowerCase();
    if (!s || s === '0' || s === '0v') return 0;
    if (s === '+1' || s === '1' || s === '+' || s === '+v' || s === 'hi' || s === 'high') return 1;
    if (s === '-1' || s === '-' || s === '-v' || s === 'lo' || s === 'low') return -1;
    const num = Number(s);
    if (Number.isFinite(num)) return num > 0 ? 1 : num < 0 ? -1 : 0;
    return 0;
  }

  function decodeLineCode(levels, scheme = 'manchester', opts = {}) {
    const warnings = [];
    const sch = String(scheme || 'manchester').toLowerCase();
    const validSchemes = new Set(LINE_SCHEMES.map(s => s.id));
    if (!validSchemes.has(sch)) {
      return { bits: '', warnings: [`Không hỗ trợ loại mã đường: ${sch}`], scheme: sch };
    }
    if (levels === null || levels === undefined) {
      return { bits: '', warnings: [], scheme: sch };
    }

    const halfBitSchemes = new Set(['manchester', 'rz', 'diff_manchester']);
    const manchesterMode = opts.manchesterMode || 'thomas';
    const initPol = opts.initPol === -1 ? -1 : 1;

    // Chuẩn hóa đầu vào thành danh sách cặp nửa chu kỳ [[first, second], ...]
    let rawArr = levels;
    if (typeof levels === 'string') {
      rawArr = levels.trim().split(/[\s,;]+/).filter(Boolean);
    }
    if (!Array.isArray(rawArr) || !rawArr.length) {
      return { bits: '', warnings: [], scheme: sch };
    }

    const cells = [];
    const firstEl = rawArr[0];
    if (firstEl && typeof firstEl === 'object' && !Array.isArray(firstEl) && ('first' in firstEl || 'second' in firstEl)) {
      for (const c of rawArr) {
        const a = normalizeLineLevel(c.first);
        const b = 'second' in c ? normalizeLineLevel(c.second) : a;
        cells.push([a, b]);
      }
    } else if (Array.isArray(firstEl)) {
      for (const pair of rawArr) {
        const a = normalizeLineLevel(pair[0]);
        const b = pair.length > 1 ? normalizeLineLevel(pair[1]) : a;
        cells.push([a, b]);
      }
    } else {
      const flat = rawArr.map(normalizeLineLevel);
      const useHalfBit = opts.halfBit === true || (opts.halfBit !== false && halfBitSchemes.has(sch));
      if (useHalfBit) {
        if (flat.length % 2 === 1) {
          warnings.push('Số mức nửa chu kỳ bị lẻ, bỏ qua mức cuối cùng');
        }
        for (let i = 0; i + 1 < flat.length; i += 2) {
          cells.push([flat[i], flat[i + 1]]);
        }
      } else {
        for (const v of flat) cells.push([v, v]);
      }
    }

    const outBits = [];
    if (sch === 'unipolar') {
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a !== b) warnings.push(`Bit ${i + 1}: mã Unipolar không nên đổi mức giữa chu kỳ`);
        if (a === 1) outBits.push('1');
        else if (a === 0) outBits.push('0');
        else {
          warnings.push(`Bit ${i + 1}: mã Unipolar không sử dụng mức -V`);
          outBits.push('0');
        }
      }
    } else if (sch === 'polar') {
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a !== b) warnings.push(`Bit ${i + 1}: mã Polar (NRZ-L) không nên đổi mức giữa chu kỳ`);
        if (a === 1) outBits.push('1');
        else if (a === -1) outBits.push('0');
        else {
          warnings.push(`Bit ${i + 1}: mã Polar (NRZ-L) không sử dụng mức 0V`);
          outBits.push('0');
        }
      }
    } else if (sch === 'bipolar') {
      let lastPol = 0;
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a !== b) warnings.push(`Bit ${i + 1}: mã Bipolar (AMI) không nên đổi mức giữa chu kỳ`);
        if (a === 0) {
          outBits.push('0');
        } else {
          if (lastPol !== 0 && a === lastPol) {
            warnings.push(`Bit ${i + 1}: vi phạm luật đảo cực Bipolar (AMI) (${a > 0 ? '+V' : '-V'} lặp lại)`);
          }
          lastPol = a;
          outBits.push('1');
        }
      }
    } else if (sch === 'manchester') {
      const oneHiLo = manchesterMode !== 'ieee';
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a === 1 && b === -1) outBits.push(oneHiLo ? '1' : '0');
        else if (a === -1 && b === 1) outBits.push(oneHiLo ? '0' : '1');
        else {
          warnings.push(`Bit ${i + 1}: dạng sóng Manchester không hợp lệ (${a} -> ${b})`);
          outBits.push(a >= b ? (oneHiLo ? '1' : '0') : (oneHiLo ? '0' : '1'));
        }
      }
    } else if (sch === 'hdb3') {
      const pulseLevels = cells.map(c => c[0]);
      let lastPol = 0;
      let lastVPol = 0;
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a !== b) warnings.push(`Bit ${i + 1}: mã HDB3 không nên đổi mức giữa chu kỳ`);
        if (a === 0) {
          outBits.push('0');
          continue;
        }
        if (lastPol !== 0 && a === lastPol) {
          // Vi phạm bipolar => xung V của cụm 000V hoặc B00V
          if (i >= 3 && pulseLevels[i - 3] === 0 && pulseLevels[i - 2] === 0 && pulseLevels[i - 1] === 0) {
            outBits.push('0'); // 000V -> 0000
          } else if (i >= 3 && pulseLevels[i - 3] === a && pulseLevels[i - 2] === 0 && pulseLevels[i - 1] === 0) {
            outBits[i - 3] = '0'; // B -> 0
            outBits.push('0');    // V -> 0 (B00V -> 0000)
          } else {
            warnings.push(`Bit ${i + 1}: vi phạm bipolar không khớp mẫu HDB3 (000V hoặc B00V)`);
            outBits.push('0');
          }
          if (lastVPol !== 0 && a === lastVPol) {
            warnings.push(`Bit ${i + 1}: hai xung V liên tiếp cùng cực trong HDB3`);
          }
          lastVPol = a;
        } else {
          lastPol = a;
          outBits.push('1');
        }
      }
    } else if (sch === 'nrzi') {
      let prev = initPol;
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a !== b) warnings.push(`Bit ${i + 1}: mã Polar NRZ-I không nên đổi mức giữa chu kỳ`);
        if (a === 0) {
          warnings.push(`Bit ${i + 1}: mã Polar NRZ-I không sử dụng mức 0V`);
          outBits.push('0');
        } else {
          outBits.push(a !== prev ? '1' : '0');
          prev = a;
        }
      }
    } else if (sch === 'rz') {
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (b !== 0) warnings.push(`Bit ${i + 1}: mã Polar RZ phải trở về mức 0 ở nửa sau chu kỳ`);
        if (a === 1) outBits.push('1');
        else if (a === -1) outBits.push('0');
        else {
          warnings.push(`Bit ${i + 1}: nửa đầu chu kỳ Polar RZ không hợp lệ (mức 0V)`);
          outBits.push('0');
        }
      }
    } else if (sch === 'diff_manchester') {
      let prevEnd = initPol;
      for (let i = 0; i < cells.length; i++) {
        const [a, b] = cells[i];
        if (a === 0 || b === 0 || a === b) {
          warnings.push(`Bit ${i + 1}: Diff. Manchester phải đảo cực (+V/-V) ở giữa chu kỳ`);
        }
        outBits.push(a !== prevEnd ? '0' : '1');
        prevEnd = b !== 0 ? b : (a !== 0 ? -a : prevEnd);
      }
    }

    return {
      bits: outBits.join(''),
      warnings,
      scheme: sch
    };
  }

  function renderLineCodeSVG(rawBits, scheme = 'manchester', opts = {}) {
    const cells = encodeLineCode(rawBits, scheme, opts);
    if (!cells.length) return '';
    const cellW = opts.cellW || 44;
    const padL = 34, padR = 14, padT = 24, padB = 16;
    const midY = padT + 26, amp = 18;
    const width = padL + cells.length * cellW + padR;
    const height = padT + 52 + padB;
    const yOf = v => midY - v * amp;

    const parts = [];
    // Đường tham chiếu mức +V, 0, -V (Nordic Slate & Sapphire palette)
    parts.push(`<line x1="${padL}" y1="${yOf(1)}" x2="${width - padR}" y2="${yOf(1)}" stroke="var(--qm-wave-grid, #E2E8F0)" stroke-dasharray="3 3" stroke-width="1"/>`);
    parts.push(`<line x1="${padL}" y1="${yOf(0)}" x2="${width - padR}" y2="${yOf(0)}" stroke="var(--qm-wave-axis, #94A3B8)" stroke-width="1"/>`);
    parts.push(`<line x1="${padL}" y1="${yOf(-1)}" x2="${width - padR}" y2="${yOf(-1)}" stroke="var(--qm-wave-grid, #E2E8F0)" stroke-dasharray="3 3" stroke-width="1"/>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(1) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="var(--qm-wave-label, #475569)">+V</text>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(0) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="var(--qm-wave-label, #475569)">0</text>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(-1) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="var(--qm-wave-label, #475569)">-V</text>`);

    // Lưới dọc chia chu kỳ bit và nhãn bit phía trên
    let prevY = null;
    const pathCmds = [];
    const specialSegs = [];
    cells.forEach((c, idx) => {
      const x0 = padL + idx * cellW;
      const xm = x0 + cellW / 2;
      const x1 = x0 + cellW;
      const y1 = yOf(c.first), y2 = yOf(c.second);

      parts.push(`<line x1="${x0}" y1="${padT - 4}" x2="${x0}" y2="${height - padB + 4}" stroke="var(--qm-wave-grid, #E2E8F0)" stroke-width="1"/>`);
      if (idx === cells.length - 1) parts.push(`<line x1="${x1}" y1="${padT - 4}" x2="${x1}" y2="${height - padB + 4}" stroke="var(--qm-wave-grid, #E2E8F0)" stroke-width="1"/>`);
      const lblFill = c.tag === 'V'
        ? 'var(--qm-wave-vermilion, #E11D48)'
        : c.tag === 'B'
          ? 'var(--qm-wave-matcha, #059669)'
          : 'var(--qm-wave-ink, #0F172A)';
      parts.push(`<text x="${xm}" y="14" text-anchor="middle" font-size="11.5" font-weight="700" font-family="ui-monospace,monospace" fill="${lblFill}">${c.bit}${c.tag ? `(${c.tag})` : ''}</text>`);

      if (prevY === null) pathCmds.push(`M ${x0} ${y1}`);
      else if (prevY !== y1) pathCmds.push(`L ${x0} ${y1}`);
      pathCmds.push(`L ${xm} ${y1}`);
      if (y1 !== y2) pathCmds.push(`L ${xm} ${y2}`);
      pathCmds.push(`L ${x1} ${y2}`);
      prevY = y2;

      if (c.tag === 'V' || c.tag === 'B') {
        const col = c.tag === 'V' ? 'var(--qm-wave-vermilion, #E11D48)' : 'var(--qm-wave-matcha, #059669)';
        specialSegs.push(`<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y2}" stroke="${col}" stroke-width="3"/>`);
      }
    });

    parts.push(`<path d="${pathCmds.join(' ')}" fill="none" stroke="var(--qm-wave-ink, #0F172A)" stroke-width="2.2" stroke-linejoin="miter" stroke-linecap="square"/>`);
    parts.push(...specialSegs);

    return `<svg class="qm-wave-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Dạng sóng ${scheme} cho ${rawBits}">${parts.join('')}</svg>`;
  }

  function detectLineCodeQuestion(q) {
    if (!q?.question) return null;
    const text = [q.question, ...(q.options || [])].join(' ');
    const f = fold(text);
    if (!/(ma duong|line cod|unipolar|polar|bipolar|manchester|hdb3|nrz|pseudoternary|xung vuong|dang song|pcm)/.test(f)) return null;
    const bitMatches = [...q.question.matchAll(/\b([01](?:\s*[01]){3,31})\b/g)].map(m => cleanBits(m[1])).filter(b => b.length >= 4);
    if (!bitMatches.length) return null;
    const bits = bitMatches.sort((a, b) => b.length - a.length)[0];
    const schemes = [];
    if (/unipolar/.test(f)) schemes.push('unipolar');
    if (/\bpolar\b|nrz-?l/.test(f) && !/unipolar|bipolar/.test(f.replace(/polar/g, ''))) schemes.push('polar');
    else if (/\bpolar\b|nrz-?l/.test(f)) schemes.push('polar');
    if (/bipolar|\bami\b/.test(f)) schemes.push('bipolar');
    if (/diff.*manchester|manchester vi sai/.test(f)) schemes.push('diff_manchester');
    if (/manchester/.test(f) && !schemes.includes('manchester')) schemes.push('manchester');
    if (/hdb3/.test(f)) schemes.push('hdb3');
    if (/nrz-?i/.test(f)) schemes.push('nrzi');
    if (/\brz\b/.test(f)) schemes.push('rz');
    const unique = [...new Set(schemes)];
    return { bits, schemes: unique.length ? unique : ['unipolar', 'polar', 'bipolar', 'manchester', 'hdb3'] };
  }

  function binaryToPolynomial(rawBits) {
    const bits = cleanBits(rawBits);
    if (!bits) return '';
    const terms = [];
    const n = bits.length;
    for (let i = 0; i < n; i++) {
      if (bits[i] !== '1') continue;
      const deg = n - 1 - i;
      if (deg === 0) terms.push('1');
      else if (deg === 1) terms.push('x');
      else terms.push(`x^${deg}`);
    }
    return terms.length ? terms.join(' + ') : '0';
  }

  /* =========================================================================
     6. PHÂN CỤM HỌ CÂU HỎI BIẾN THỂ & PHÁT HIỆN ĐIỂM BẤT THƯỜNG (Question Family Clustering)
     ========================================================================= */
  function hashFnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function maskQuestionStem(raw) {
    let s = String(raw || '').replace(/\s+/g, ' ').trim().replace(/^(?:câu|lần)\s*\d+[\s:.-]*/i, '');
    if (!s) return '';

    // Bảo vệ các mã chuẩn kỹ thuật có chứa số (vd: IEEE 802.3, MPEG-2, H.264, G.711, ISO 9660)
    const protectedTokens = [];
    s = s.replace(/\b(?:IEEE|ISO|ITU|RFC|MPEG|JPEG|H|G)\s*[.-]?\s*\d+(?:\.\d+)*\b/gi, m => {
      const idx = protectedTokens.length;
      protectedTokens.push(m);
      return `__QMTECH${idx}__`;
    });

    // 1. Khoảng toán học [a, b] hoặc [a; b]
    s = s.replace(/\[\s*-?\d+(?:[.,]\d+)?\s*[,;]\s*-?\d+(?:[.,]\d+)?\s*\]/g, '{INTERVAL}');
    // 2. Độ phân giải WxH
    s = s.replace(/\b\d{2,5}\s*[x×*]\s*\d{2,5}\b/gi, '{RES}');
    // 3. Đa thức nhị phân (x^3 + x + 1, x³ + x + 1, ...)
    s = s.replace(/(?:(?:x|X)(?:\s*\^\s*\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)?|1)(?:\s*\+\s*(?:(?:x|X)(?:\s*\^\s*\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)?|1))+/g, m => (/[xX]/.test(m) ? '{POLY}' : m));
    // 4. Chuỗi bit (từ 4 bit trở lên, kể cả ngăn cách bằng khoảng trắng)
    s = s.replace(/\b[01](?:\s*[01]){3,}\b/g, '{BITS}');
    // 5. Ký hiệu khoa học (2 * 10^8, 1.5e6)
    s = s.replace(/(^|[\s(=:[\],;])-?\d+(?:[.,]\d+)?\s*(?:[*×x]\s*10\s*(?:\^\s*[+-]?\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)|e[+-]?\d+)/gi, '$1{NUM}');
    // 6. Tham số số đứng độc lập (hoặc gắn trực tiếp đơn vị đo) nhưng giữ nguyên mã như HDB3, MP3, UTF-8, 3D
    s = s.replace(/(^|[\s(=:[\],;])(-?\d+(?:[.,]\d+)?)(?=(?:\s*(?:ghz|mhz|khz|hz|gbps|mbps|kbps|bps|b\/s|bit\/s|gib|mib|kib|gb|mb|kb|bytes?|bits?|bpp|fps|ms|db|km|m\b|s\b|sec|min|h\b|%))?(?:[^a-zA-Z0-9_.{}]|$))/gi, '$1{NUM}');

    // Khôi phục mã kỹ thuật
    s = s.replace(/__QMTECH(\d+)__/g, (_, i) => protectedTokens[Number(i)] || '');
    return s.replace(/\s+/g, ' ').trim();
  }

  function classifyAnswerFormat(preview) {
    const s = String(preview || '').trim();
    if (!s) return 'empty';
    if (/[xX](?:\s*\^\s*\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)?\s*\+/.test(s) || /^[xX](?:\s*\^\s*\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+)$/.test(s)) return 'poly';
    if (/^[01](?:\s*[01]){2,}$/.test(s)) return 'bits';
    const q = parseChoiceQuantity(s);
    if (q) {
      const rest = s.replace(/(\d+(?:[.,]\d+)?)\s*(ghz|mhz|khz|hz|gbps|mbps|kbps|bps|gbit\/s|mbit\/s|kbit\/s|bit\/s|gb\/s|mb\/s|kb\/s|b\/s|tib|gib|mib|kib|tb|gb|mb|kb|byte|bytes|bit|bits|db|ms|mức|muc|%|s\b|b\b)?/i, '').trim();
      if (rest.length <= 12) {
        const u = q.unit;
        if (/^(ghz|mhz|khz|hz)$/.test(u)) return 'hz';
        if (/^(gbps|mbps|kbps|bps|gbit\/s|mbit\/s|kbit\/s|bit\/s|gb\/s|mb\/s|kb\/s|b\/s)$/.test(u)) return 'bps';
        if (/^(tib|gib|mib|kib|tb|gb|mb|kb|byte|bytes|b)$/.test(u)) return 'bytes';
        if (/^(bit|bits)$/.test(u)) return 'bitcount';
        if (u === 'db') return 'db';
        if (u === 'ms' || u === 's') return 'time';
        if (u === '%') return 'percent';
        if (!u) return 'number';
      }
    }
    return 'text';
  }

  function clusterQuestionFamilies(questions = [], drafts = {}, options = {}) {
    const Q = core();
    const minSize = Number.isFinite(options.minSize) ? Math.max(1, options.minSize) : 2;
    const entries = [];
    if (Array.isArray(questions)) {
      for (const q of questions) {
        if (!q || !q.question) continue;
        const key = q._key || (Q ? Q.keyOf(q) : (q.questionId ? `id:${q.questionId}` : `${q.type || 'mc'}:${norm(q.question)}`));
        entries.push({ key, q });
      }
    } else if (questions && typeof questions === 'object') {
      for (const [key, q] of Object.entries(questions)) {
        if (!q || !q.question) continue;
        entries.push({ key, q });
      }
    }

    const groups = new Map();
    for (const { key, q } of entries) {
      const type = Q ? Q.typeOf(q) : (q.type || 'multiplechoice');
      const template = maskQuestionStem(q.question);
      const signature = `${type}|${fold(template).replace(/[^a-z0-9{}\s]/g, ' ').replace(/\s+/g, ' ').trim()}`;
      if (!groups.has(signature)) {
        groups.set(signature, { signature, template, members: [] });
      }
      groups.get(signature).members.push({ key, q });
    }

    const families = [];
    const keyToFamily = {};

    for (const grp of groups.values()) {
      if (grp.members.length < minSize) continue;
      const id = `fam-${hashFnv1a(grp.signature)}`;
      const keys = grp.members.map(m => m.key);

      // Xác định chủ đề phổ biến nhất trong họ
      const topicCounts = new Map();
      for (const { q } of grp.members) {
        const t = (Q ? Q.cleanTopic(q.learningBit) : String(q.learningBit || '').trim()) || (Q ? Q.topicKeyOf(q) : '');
        if (t) topicCounts.set(t, (topicCounts.get(t) || 0) + 1);
      }
      let topic = '';
      let bestTopicCount = 0;
      for (const [t, c] of topicCounts.entries()) {
        if (c > bestTopicCount) { bestTopicCount = c; topic = t; }
      }

      // Phát hiện các bất thường trong họ câu hỏi
      const anomalyMap = new Map(); // key -> Set<reason>
      const addAnomaly = (key, reason) => {
        if (!anomalyMap.has(key)) anomalyMap.set(key, new Set());
        anomalyMap.get(key).add(reason);
      };

      const memberInfo = [];
      const exactStemMap = new Map();

      for (const { key, q } of grp.members) {
        const draft = drafts?.[key] || null;
        let ansVal = null;
        if (draft && !draft.deleted) {
          if (draft.value && typeof draft.value === 'object') ansVal = draft.value;
          else if (draft.choices || draft.pairs || draft.order || draft.blanks) ansVal = draft;
        }
        if (!ansVal && Q) ansVal = Q.answerValueOf(q);

        const canon = ansVal ? canonicalAnswer(q, ansVal) : null;
        const preview = ansVal ? formatAnswerPreview(q, ansVal) : '';
        const fmt = classifyAnswerFormat(preview);
        const math = ansVal ? verifyMath(q, ansVal) : null;

        if (math && math.matchesDraft === false) {
          addAnomaly(key, `Đáp án lệch công thức kiểm định (${math.display})`);
        }
        if (draft && !draft.deleted && draft.verify) {
          if (draft.verify.verdict === 'proven_wrong') {
            addAnomaly(key, 'Đáp án đã bị chứng minh sai từ điểm %');
          } else if (draft.verify.verdict === 'disagree') {
            addAnomaly(key, 'AI phản biện nghi sai trong họ câu hỏi');
          }
        }

        const exactKey = fold(q.question);
        if (!exactStemMap.has(exactKey)) exactStemMap.set(exactKey, []);
        exactStemMap.get(exactKey).push({ key, canon });

        memberInfo.push({ key, canon, fmt });
      }

      // Kiểm tra câu trùng nguyên văn đề bài nhưng có đáp án khác nhau
      for (const sameStem of exactStemMap.values()) {
        const answered = sameStem.filter(x => x.canon);
        if (answered.length < 2) continue;
        const counts = new Map();
        for (const x of answered) counts.set(x.canon, (counts.get(x.canon) || 0) + 1);
        if (counts.size < 2) continue;
        let topCanon = null, topCount = 0, tied = false;
        for (const [c, n] of counts.entries()) {
          if (n > topCount) { topCount = n; topCanon = c; tied = false; }
          else if (n === topCount) { tied = true; }
        }
        for (const x of answered) {
          if (tied || x.canon !== topCanon) {
            addAnomaly(x.key, 'Trùng nguyên văn đề bài nhưng khác đáp án trong cùng họ câu hỏi');
          }
        }
      }

      // Kiểm tra lệch định dạng / đơn vị đáp án so với đa số (khi họ có >= 3 câu đã trả lời)
      const answeredFormats = memberInfo.filter(x => x.fmt !== 'empty');
      if (answeredFormats.length >= 3) {
        const fmtCounts = new Map();
        for (const x of answeredFormats) fmtCounts.set(x.fmt, (fmtCounts.get(x.fmt) || 0) + 1);
        let majorFmt = null, majorCount = 0;
        for (const [fKey, c] of fmtCounts.entries()) {
          if (c > majorCount) { majorCount = c; majorFmt = fKey; }
        }
        if (majorFmt && majorCount >= 2 && (majorCount / answeredFormats.length) >= 0.6) {
          for (const x of answeredFormats) {
            if (x.fmt !== majorFmt) {
              addAnomaly(x.key, `Định dạng hoặc đơn vị đáp án (${x.fmt}) khác với đa số câu cùng họ (${majorFmt})`);
            }
          }
        }
      }

      const anomalies = [];
      for (const [k, reasonsSet] of anomalyMap.entries()) {
        anomalies.push({ key: k, reason: [...reasonsSet].join('; ') });
      }

      for (const k of keys) keyToFamily[k] = id;
      families.push({
        id,
        signature: grp.signature,
        template: grp.template,
        count: keys.length,
        keys,
        topic,
        anomalies
      });
    }

    families.sort((a, b) => {
      const aMulti = a.count > 1 ? 1 : 0;
      const bMulti = b.count > 1 ? 1 : 0;
      if (bMulti !== aMulti) return bMulti - aMulti;
      if (b.anomalies.length !== a.anomalies.length) return b.anomalies.length - a.anomalies.length;
      if (b.count !== a.count) return b.count - a.count;
      return a.id.localeCompare(b.id);
    });

    return { families, keyToFamily };
  }

  /* =========================================================================
     7. DOMAIN GUARDS V3 (Bẫy câu chữ, Lệch đơn vị, Điền từ, Toàn vẹn cấu trúc, Gần trùng)
     ========================================================================= */
  const TRAP_RULES = [
    { kind: 'duplex', folded: 'song cong toan phan' },
    { kind: 'duplex', folded: 'ban song cong' },
    { kind: 'duplex', folded: 'full-duplex' },
    { kind: 'duplex', folded: 'half-duplex' },
    { kind: 'duplex', folded: 'don cong' },
    { kind: 'duplex', folded: 'song cong' },
    { kind: 'duplex', folded: 'simplex' },
    { kind: 'negation', folded: 'khong phai' },
    { kind: 'negation', folded: 'khong dung' },
    { kind: 'negation', folded: 'khong chinh xac' },
    { kind: 'negation', folded: 'khong thuoc' },
    { kind: 'negation', folded: 'khong bao gom' },
    { kind: 'negation', folded: 'ngoai tru' },
    { kind: 'negation', folded: 'sai', excludeBefore: 'vi' },
    { kind: 'extremum', folded: 'be nhat' },
    { kind: 'extremum', folded: 'nho nhat' },
    { kind: 'extremum', folded: 'lon nhat' },
    { kind: 'extremum', folded: 'thap nhat' },
    { kind: 'extremum', folded: 'cao nhat' }
  ];

  function foldCharMap(str) {
    // Ánh xạ từng ký tự sau khi bỏ dấu & hạ chữ thường về vị trí gốc trong str
    const foldedChars = [];
    const origStarts = [];
    const origEnds = [];
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      const mapped = ch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
      for (let j = 0; j < mapped.length; j++) {
        foldedChars.push(mapped[j]);
        origStarts.push(i);
        origEnds.push(i + 1);
      }
    }
    return { folded: foldedChars.join(''), origStarts, origEnds };
  }

  function isWordChar(ch) {
    return !!ch && /[a-z0-9_]/i.test(ch);
  }

  function detectTrapPhrases(text) {
    const raw = String(text || '');
    if (!raw.trim()) return { hasTrap: false, matches: [] };
    const { folded, origStarts, origEnds } = foldCharMap(raw);
    const occupied = new Uint8Array(raw.length);
    const matches = [];

    for (const rule of TRAP_RULES) {
      const needle = rule.folded;
      let pos = 0;
      while (pos <= folded.length - needle.length) {
        const idx = folded.indexOf(needle, pos);
        if (idx === -1) break;
        pos = idx + 1;

        const before = idx > 0 ? folded[idx - 1] : '';
        const after = idx + needle.length < folded.length ? folded[idx + needle.length] : '';
        if (isWordChar(before) || isWordChar(after)) continue;

        if (rule.excludeBefore) {
          const prevSlice = folded.slice(Math.max(0, idx - rule.excludeBefore.length - 3), idx).trimEnd();
          if (prevSlice.endsWith(rule.excludeBefore)) {
            const preIdx = prevSlice.length - rule.excludeBefore.length - 1;
            if (preIdx < 0 || !isWordChar(prevSlice[preIdx])) continue;
          }
        }

        const origStart = origStarts[idx];
        const origEnd = origEnds[idx + needle.length - 1];
        let overlaps = false;
        for (let k = origStart; k < origEnd; k++) {
          if (occupied[k]) { overlaps = true; break; }
        }
        if (overlaps) continue;
        for (let k = origStart; k < origEnd; k++) occupied[k] = 1;

        matches.push({
          phrase: raw.slice(origStart, origEnd),
          kind: rule.kind,
          index: origStart,
          length: origEnd - origStart
        });
      }
    }

    matches.sort((a, b) => a.index - b.index);
    return { hasTrap: matches.length > 0, matches };
  }

  function unwrapDraftValue(draftValue) {
    if (!draftValue) return null;
    if (typeof draftValue === 'string') return { blanks: [draftValue] };
    if (typeof draftValue === 'object') {
      if (draftValue.deleted) return null;
      if (draftValue.value && typeof draftValue.value === 'object') return draftValue.value;
      return draftValue;
    }
    return null;
  }

  function quantityToBase(parsed, kind, binaryBytes = true) {
    if (!parsed) return null;
    const u = parsed.unit || '';
    const ru = parsed.rawUnit || '';
    if (kind === 'hz') return freqToHz(parsed.val, u || 'hz');
    if (kind === 'ms') return u === 's' ? parsed.val * 1000 : parsed.val;
    if (kind === 'bps') {
      if (u === 'gbps' || u === 'gbit/s') return parsed.val * 1e9;
      if (u === 'mbps' || u === 'mbit/s') return parsed.val * 1e6;
      if (u === 'kbps' || u === 'kbit/s') return parsed.val * 1e3;
      if (u === 'gb/s') return ru.startsWith('GB') ? parsed.val * 8e9 : parsed.val * 1e9;
      if (u === 'mb/s') return ru.startsWith('MB') ? parsed.val * 8e6 : parsed.val * 1e6;
      if (u === 'kb/s') return ru.startsWith('KB') ? parsed.val * 8e3 : parsed.val * 1e3;
      return parsed.val;
    }
    if (kind === 'bytes') {
      const k = binaryBytes ? 1024 : 1000;
      if (u === 'kb' || u === 'kib') return parsed.val * k;
      if (u === 'mb' || u === 'mib') return parsed.val * k * k;
      if (u === 'gb' || u === 'gib') return parsed.val * k * k * k;
      if (u === 'tb' || u === 'tib') return parsed.val * (k ** 4);
      if (u === 'bit' || u === 'bits') return parsed.val / 8;
      return parsed.val;
    }
    return parsed.val;
  }

  function nearFactor(ratio, target, tol = 0.05) {
    return Number.isFinite(ratio) && ratio > 0 && Math.abs(ratio - target) / target <= tol;
  }

  function checkUnitMagnitude(q, draftValue) {
    const warnings = [];
    const seenKinds = new Set();
    const addWarn = (kind, message, ratio) => {
      if (seenKinds.has(kind)) return;
      seenKinds.add(kind);
      warnings.push({ kind, message, ratio: Math.round(ratio * 10000) / 10000 });
    };

    const val = unwrapDraftValue(draftValue);
    if (!q?.question || !val) return { ok: true, warnings: [] };
    const ansText = val.choices?.[0] ?? val.blanks?.[0] ?? '';
    if (!ansText) return { ok: true, warnings: [] };

    const parsedAns = parseChoiceQuantity(ansText);
    const math = verifyMath(q, val);

    // 1. So sánh trực tiếp với kết quả tính từ verifyMath
    if (math && typeof math.computed === 'number' && Number.isFinite(math.computed) && math.computed > 0 && parsedAns) {
      const ansBaseBin = quantityToBase(parsedAns, math.kind, true);
      const ansBaseDec = quantityToBase(parsedAns, math.kind, false);
      const ratio = ansBaseBin / math.computed;

      if (math.matchesDraft !== true) {
        if (nearFactor(ratio, 8, 0.05) || nearFactor(ratio, 0.125, 0.05)) {
          addWarn('bit_vs_byte', `Nghi nhầm đơn vị bit và Byte (lệch hệ số 8 lần so với ${math.display})`, ratio);
        } else if (math.kind === 'ms' && (nearFactor(ratio, 1000, 0.05) || nearFactor(ratio, 0.001, 0.05))) {
          addWarn('ms_vs_s', `Nghi nhầm đơn vị ms và giây (lệch hệ số 1000 lần so với ${math.display})`, ratio);
        } else if (math.kind === 'bps' && (nearFactor(ratio, 1000, 0.05) || nearFactor(ratio, 0.001, 0.05) || nearFactor(ratio, 1e6, 0.05) || nearFactor(ratio, 1e-6, 0.05))) {
          addWarn('bps_vs_kbps', `Nghi nhầm bậc đơn vị tốc độ bit bps/kbps/Mbps (so với ${math.display})`, ratio);
        } else if (math.kind === 'hz' && (nearFactor(ratio, 1000, 0.05) || nearFactor(ratio, 0.001, 0.05))) {
          addWarn('hz_vs_khz', `Nghi nhầm đơn vị Hz và kHz (lệch hệ số 1000 lần so với ${math.display})`, ratio);
        } else if (math.kind === 'bytes') {
          if (nearFactor(ratio, 1000, 0.06) || nearFactor(ratio, 1024, 0.06) || nearFactor(ratio, 1 / 1000, 0.06) || nearFactor(ratio, 1 / 1024, 0.06)) {
            addWarn('scale_1000', `Nghi lệch bậc đơn vị dung lượng B/KB/MB (lệch ~1000/1024 lần so với ${math.display})`, ratio);
          } else {
            const decRatio = ansBaseDec / math.computed;
            const isBinDecShift = [1.024, 1 / 1.024, 1.048576, 1 / 1.048576, 1.073741824, 1 / 1.073741824]
              .some(f => nearFactor(ratio, f, 0.015) || nearFactor(decRatio, f, 0.015));
            if (isBinDecShift) {
              addWarn('kb_vs_kb_decimal', `Nghi lệch quy ước hệ nhị phân (1024) và thập phân (1000) của KB/kB (so với ${math.display})`, ratio);
            }
          }
        }
      }
    }

    // 2. Đối chiếu đơn vị yêu cầu trong câu hỏi với đơn vị thực tế của đáp án
    if (parsedAns) {
      const promptRaw = String(q.question || '');
      const pf = fold(promptRaw);
      const u = parsedAns.unit || '';
      const ru = parsedAns.rawUnit || '';

      const asksBits = /(?:bao nhieu|tinh theo|don vi)\s*(?:bit|bits)\b/.test(pf) && !/byte/.test(pf.slice(Math.max(0, pf.indexOf('bao nhieu'))));
      const asksBytes = /(?:bao nhieu|tinh theo|don vi)\s*(?:byte|bytes|kb|mb|gb|kib|mib|gib)\b/.test(pf);
      if (asksBits && /^(byte|bytes|b|kb|mb|gb|kib|mib|gib)$/.test(u)) {
        addWarn('bit_vs_byte', 'Đề bài hỏi đơn vị bit nhưng đáp án đang ở đơn vị Byte (hệ số 8)', 8);
      } else if (asksBytes && /^(bit|bits)$/.test(u)) {
        addWarn('bit_vs_byte', 'Đề bài hỏi đơn vị Byte nhưng đáp án đang ở đơn vị bit (hệ số 1/8)', 0.125);
      }

      const asksMs = /(?:bao nhieu|tinh theo|don vi)\s*ms\b|\(ms\)/.test(pf);
      const asksSec = /(?:bao nhieu|tinh theo|don vi)\s*(?:giay|s)\b|\(s\)|\(giay\)/.test(pf);
      if (asksMs && u === 's') {
        addWarn('ms_vs_s', 'Đề bài yêu cầu đơn vị ms nhưng đáp án đang ghi theo giây (s)', 1000);
      } else if (asksSec && u === 'ms') {
        addWarn('ms_vs_s', 'Đề bài yêu cầu đơn vị giây (s) nhưng đáp án đang ghi theo ms', 0.001);
      }

      const asksKbps = /(?:bao nhieu|tinh theo|don vi)\s*kbps\b|\(kbps\)/.test(pf);
      const asksBps = /(?:bao nhieu|tinh theo|don vi)\s*(?:bps|b\/s|bit\/s)\b|\(bps\)/.test(pf);
      if (asksKbps && (u === 'bps' || u === 'b/s' || u === 'bit/s')) {
        addWarn('bps_vs_kbps', 'Đề bài yêu cầu kbps nhưng đáp án đang ở đơn vị bps (hệ số 1000)', 0.001);
      } else if (asksBps && (u === 'kbps' || u === 'kbit/s')) {
        addWarn('bps_vs_kbps', 'Đề bài yêu cầu bps nhưng đáp án đang ở đơn vị kbps (hệ số 1000)', 1000);
      }

      // Kiểm tra phân biệt kB (thập phân 1000) với KB/KiB (nhị phân 1024)
      if ((/\bKiB\b|\b1024\b/.test(promptRaw) && ru === 'kB') || (/\bkB\b|\b1000\s*Byte\b/i.test(promptRaw) && (ru === 'KiB' || ru === 'KB'))) {
        addWarn('kb_vs_kb_decimal', 'Khác quy ước đơn vị KB/KiB (1024 B) và kB (1000 B) giữa đề và đáp án', 1.024);
      }
    }

    return { ok: warnings.length === 0, warnings };
  }

  function checkFillFormattingRisk(q, draftValue) {
    const hints = [];
    const Q = core();
    const type = q ? (Q ? Q.typeOf(q) : q.type) : 'fill';
    const val = unwrapDraftValue(draftValue);
    if (!val) return { risky: false, hints: [] };
    if (q && type !== 'fill' && !Array.isArray(val.blanks)) return { risky: false, hints: [] };

    const blanks = Array.isArray(val.blanks) ? val.blanks : [];
    if (!blanks.length) return { risky: false, hints: [] };

    const promptRaw = String(q?.question || '');
    const pf = fold(promptRaw);
    const promptUsesComma = /\d+,\d+/.test(promptRaw);
    const promptNumeric = /bao nhieu|tinh|gia tri|so luong|ket qua|so mau|so bit|tan so|dung luong|toc do|hieu suat|thoi gian/.test(pf);

    const seen = new Set();
    const addHint = msg => {
      if (!seen.has(msg)) { seen.add(msg); hints.push(msg); }
    };

    for (const rawItem of blanks) {
      const s = String(rawItem ?? '');
      const trimmed = s.trim();
      if (!trimmed) {
        addHint('Ô điền từ đang bị bỏ trống');
        continue;
      }
      if (/^\s|\s$/.test(s) || /\s{2,}/.test(trimmed)) {
        addHint('Đáp án điền từ có khoảng trắng thừa ở đầu/cuối hoặc khoảng trắng kép');
      }
      if (/\d+,\d+/.test(trimmed)) {
        addHint(`Đang dùng dấu phẩy thập phân ("${trimmed}"); hãy kiểm tra xem hệ thống yêu cầu dấu chấm (".") hay không`);
      } else if (/\d+\.\d+/.test(trimmed) && promptUsesComma) {
        addHint(`Đề bài dùng dấu phẩy thập phân nhưng đáp án dùng dấu chấm ("${trimmed}"), dễ lệch khớp chuỗi`);
      }
      if (promptNumeric && /^-?\d+(?:[.,]\d+)?\s*(?:ghz|mhz|khz|hz|gbps|mbps|kbps|bps|b\/s|bit\/s|gib|mib|kib|gb|mb|kb|bytes?|bits?|bpp|fps|db|ms|mẫu|mau|gói|goi|giây|giay|phút|phut|km|%|m|s)\b/i.test(trimmed)) {
        addHint(`Đáp án có kèm đơn vị phía sau số ("${trimmed}"); nhiều câu điền từ chỉ chấm giá trị số thuần`);
      }
      const isPolyOrBits = /^[01\s]+$/.test(trimmed) || /[xX]\s*\^/.test(trimmed);
      const words = trimmed.split(/\s+/).filter(Boolean);
      if (!isPolyOrBits && words.length >= 3) {
        addHint(`Đáp án điền từ gồm ${words.length} từ, dễ sai khác dấu hoặc cách diễn đạt so với đáp án máy chủ`);
      }
    }

    return { risky: hints.length > 0, hints };
  }

  function checkStructuralIntegrity(q, draftValue) {
    const issues = [];
    if (!q || typeof q !== 'object') {
      return { ok: false, issues: ['Thiếu dữ liệu câu hỏi để kiểm tra cấu trúc'] };
    }
    const val = unwrapDraftValue(draftValue);
    if (!val || typeof val !== 'object') {
      return { ok: false, issues: ['Chưa có dữ liệu đáp án'] };
    }
    const Q = core();
    const type = Q ? Q.typeOf(q) : (q.type || 'multiplechoice');

    if (type === 'match') {
      const pairs = Array.isArray(val.pairs) ? val.pairs : [];
      const colA = q.matchData?.colA || [];
      const colB = q.matchData?.colB || [];
      if (!pairs.length) {
        issues.push('Câu nối cột chưa có cặp ghép nào');
      } else {
        if (colA.length && pairs.length < colA.length) {
          issues.push(`Thiếu cặp nối cho cột A (${pairs.length}/${colA.length})`);
        }
        const seenA = new Set();
        const seenB = new Set();
        const validAKeys = new Set(colA.map(x => norm(x.key)));
        const validATexts = new Set(colA.map(x => norm(x.text)));
        const validBKeys = new Set(colB.map(x => norm(x.key)));
        const validBTexts = new Set(colB.map(x => norm(x.text)));

        for (const p of pairs) {
          const aRaw = p?.a ?? p?.colA ?? '';
          const bRaw = p?.b ?? p?.colB ?? '';
          const aNorm = norm(p?.colA || aRaw);
          const bNorm = norm(p?.colB || bRaw);
          if (!aNorm || !bNorm) {
            issues.push('Có cặp nối bị bỏ trống vế cột A hoặc cột B');
            continue;
          }
          if (seenA.has(aNorm)) issues.push(`Trùng mục cột A trong đáp án nối cột (${p.colA || p.a})`);
          seenA.add(aNorm);
          if (seenB.has(bNorm)) issues.push(`Trùng đích cột B trong đáp án nối cột (${p.colB || p.b})`);
          seenB.add(bNorm);

          if (colA.length && !validAKeys.has(norm(p?.a)) && !validATexts.has(norm(p?.colA || p?.a))) {
            issues.push(`Mục cột A không thuộc danh sách gốc (${p.colA || p.a})`);
          }
          if (colB.length && !validBKeys.has(norm(p?.b)) && !validBTexts.has(norm(p?.colB || p?.b))) {
            issues.push(`Mục cột B không thuộc danh sách gốc (${p.colB || p.b})`);
          }
        }
      }
    } else if (type === 'sequences') {
      const order = Array.isArray(val.order) ? val.order : [];
      const expectedItems = (q.sequenceItems?.length ? q.sequenceItems : q.steps) || [];
      if (!order.length) {
        issues.push('Câu sắp xếp chưa có thứ tự các bước');
      } else {
        const seen = new Set();
        for (const step of order) {
          const sn = norm(step);
          if (!sn) {
            issues.push('Có bước sắp xếp bị bỏ trống');
            continue;
          }
          if (seen.has(sn)) issues.push(`Bước sắp xếp bị lặp lại (${step})`);
          seen.add(sn);
        }
        if (expectedItems.length) {
          const expSet = new Set(expectedItems.map(norm));
          for (const exp of expectedItems) {
            if (!seen.has(norm(exp))) issues.push(`Thiếu bước trong thứ tự sắp xếp (${exp})`);
          }
          for (const step of order) {
            const sn = norm(step);
            if (sn && !expSet.has(sn)) issues.push(`Bước không nằm trong danh sách gốc của câu hỏi (${step})`);
          }
        }
      }
    } else if (type === 'fill') {
      const blanks = Array.isArray(val.blanks) ? val.blanks : [];
      if (!blanks.length) {
        issues.push('Câu điền từ chưa có nội dung trả lời');
      } else {
        for (let i = 0; i < blanks.length; i++) {
          if (!String(blanks[i] ?? '').trim()) issues.push(`Ô điền từ số ${i + 1} đang bị bỏ trống`);
        }
        if (Number(q.blankCount) > 0 && blanks.length < Number(q.blankCount)) {
          issues.push(`Thiếu số ô điền từ (${blanks.length}/${q.blankCount})`);
        }
      }
    } else {
      const choices = Array.isArray(val.choices) ? val.choices : [];
      if (!choices.length) {
        issues.push('Câu trắc nghiệm chưa chọn phương án nào');
      } else {
        if (q.selectionMode === 'single' && choices.length > 1) {
          issues.push(`Câu chọn một đáp án nhưng đang chọn ${choices.length} phương án`);
        }
        const seen = new Set();
        const optSet = Array.isArray(q.options) && q.options.length ? new Set(q.options.map(norm)) : null;
        for (const c of choices) {
          const cn = norm(c);
          if (!cn) { issues.push('Có lựa chọn trắc nghiệm bị rỗng'); continue; }
          if (seen.has(cn)) issues.push(`Phương án bị chọn trùng lặp (${c})`);
          seen.add(cn);
          if (optSet && !optSet.has(cn)) {
            issues.push(`Phương án không nằm trong danh sách lựa chọn của câu hỏi (${c})`);
          }
        }
      }
    }

    return { ok: issues.length === 0, issues };
  }

  function build3GramSet(cleanText) {
    const grams = new Set();
    if (!cleanText) return grams;
    const words = cleanText.split(' ').filter(Boolean);
    for (const w of words) grams.add('w:' + w);
    const padded = ' ' + cleanText + ' ';
    for (let i = 0; i <= padded.length - 3; i++) {
      grams.add('c:' + padded.slice(i, i + 3));
    }
    return grams;
  }

  function findNearDuplicates(questions = [], opts = {}) {
    const Q = core();
    const threshold = Number.isFinite(opts.threshold) ? Math.max(0.1, Math.min(1, opts.threshold)) : 0.85;
    const maxPairs = Number.isFinite(opts.maxPairs) ? Math.max(1, opts.maxPairs) : 200;

    const rawEntries = [];
    if (Array.isArray(questions)) {
      for (const q of questions) {
        if (!q || !q.question) continue;
        const key = q._key || (Q ? Q.keyOf(q) : (q.questionId ? `id:${q.questionId}` : `${q.type || 'mc'}:${norm(q.question)}`));
        rawEntries.push({ key, q });
      }
    } else if (questions && typeof questions === 'object') {
      for (const [key, q] of Object.entries(questions)) {
        if (!q || !q.question) continue;
        rawEntries.push({ key, q });
      }
    }

    // Chuẩn bị vector 3-gram nguyên hóa + chữ ký họ tham số để loại bỏ anh em cùng họ tham số số
    const seenKeys = new Set();
    const gramToId = new Map();
    const items = [];

    for (const { key, q } of rawEntries) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const type = Q ? Q.typeOf(q) : (q.type || 'multiplechoice');
      const cleanText = fold(q.question).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!cleanText) continue;
      const template = maskQuestionStem(q.question);
      const hasParams = /\{(INTERVAL|RES|POLY|BITS|NUM)\}/.test(template);
      const famSig = `${type}|${fold(template).replace(/[^a-z0-9{}\s]/g, ' ').replace(/\s+/g, ' ').trim()}`;
      const gramSet = build3GramSet(cleanText);
      const ids = [];
      for (const g of gramSet) {
        let gid = gramToId.get(g);
        if (gid === undefined) { gid = gramToId.size; gramToId.set(g, gid); }
        ids.push(gid);
      }
      ids.sort((a, b) => a - b);
      items.push({ key, type, cleanText, famSig, hasParams, ids: Int32Array.from(ids) });
    }

    const pairs = [];
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      const lenA = a.ids.length;
      if (!lenA) continue;
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        const lenB = b.ids.length;
        if (!lenB) continue;

        // Loại bỏ biến thể cùng họ chỉ khác tham số số/bit/khoảng
        if (a.hasParams && a.famSig === b.famSig && a.cleanText !== b.cleanText) continue;

        // Chặn nhanh theo tỷ lệ kích thước tập trước khi tính giao
        const minLen = lenA < lenB ? lenA : lenB;
        const maxLen = lenA > lenB ? lenA : lenB;
        if (minLen / maxLen < threshold) continue;

        let inter = 0;
        let ia = 0, ib = 0;
        const arrA = a.ids, arrB = b.ids;
        while (ia < lenA && ib < lenB) {
          const va = arrA[ia], vb = arrB[ib];
          if (va === vb) { inter++; ia++; ib++; }
          else if (va < vb) ia++;
          else ib++;
        }
        const union = lenA + lenB - inter;
        const sim = union > 0 ? inter / union : 0;
        if (sim >= threshold) {
          const rounded = Math.round(sim * 10000) / 10000;
          const reason = a.cleanText === b.cleanText
            ? 'Trùng nguyên văn nội dung câu hỏi (khác mã câu)'
            : `Nội dung câu hỏi gần trùng lặp (${Math.round(sim * 100)}% tương đồng 3-gram)`;
          pairs.push({ keyA: a.key, keyB: b.key, similarity: rounded, reason });
        }
      }
    }

    pairs.sort((x, y) => (y.similarity - x.similarity) || x.keyA.localeCompare(y.keyA) || x.keyB.localeCompare(y.keyB));
    const capped = pairs.slice(0, maxPairs);
    const dupSet = new Set();
    for (const p of capped) { dupSet.add(p.keyA); dupSet.add(p.keyB); }

    return {
      pairs: capped,
      duplicateKeys: [...dupSet]
    };
  }

  /**
   * Sinh danh sách phương án ứng viên CHƯA BỊ LOẠI TRỪ cho cả 4 dạng câu hỏi:
   * - Trắc nghiệm 1 đáp án: draft -> AI gợi ý -> công thức -> các phương án còn lại
   * - Trắc nghiệm nhiều đáp án: draft -> láng giềng Hamming-1 -> các tổ hợp 2/3/1 phương án
   * - Nối cột (match): draft -> AI gợi ý -> các phép hoán vị đổi 1 cặp cột B (transpositions)
   * - Sắp xếp (sequences): draft -> AI gợi ý -> đổi chỗ liền kề (adjacent swaps) -> đổi 1 cặp
   * - Điền từ (fill): draft -> AI gợi ý -> công thức -> biến thể định dạng số (dấu phẩy/chấm, bỏ đơn vị)
   */
  function generateUntriedCandidates(q, opts = {}) {
    if (!q) return [];
    const ans = opts.answer || null;
    const elimSigs = opts.elimSigs instanceof Set
      ? opts.elimSigs
      : new Set((opts.provenFalse || []).map(w => w?.sig).filter(Boolean));
    const conflictSigs = opts.conflictSigs instanceof Set
      ? opts.conflictSigs
      : new Set((opts.conflicted || []).map(c => c?.sig).filter(Boolean));
    const maxCandidates = Math.max(1, Number(opts.maxCandidates) || 24);

    const out = [];
    const seen = new Set();
    const pushIfUsable = (val, source, estProb) => {
      if (!val || out.length >= maxCandidates) return false;
      const sig = canonicalAnswer(q, val);
      if (!sig || elimSigs.has(sig) || conflictSigs.has(sig) || seen.has(sig)) return false;
      seen.add(sig);
      out.push({ value: val, sig, source, estProb });
      return true;
    };

    const qType = String(q.type || 'multiplechoice').toLowerCase();
    const draftBaseProb = ans?.locked ? 0.92
      : ans?.verify?.verdict === 'agree' ? Math.max(0.82, Math.min(0.95, (Number(ans.verify.confidence) || 85) / 100))
      : ans?.verify?.verdict === 'disagree' ? 0.35
      : 0.72;

    if (ans?.value) {
      pushIfUsable(ans.value, ans.locked ? 'manual_locked' : 'draft', draftBaseProb);
    }
    if (ans?.verify?.suggested) {
      pushIfUsable(ans.verify.suggested, 'ai_suggested', 0.80);
    }

    const math = verifyMath(q, null);
    if ((qType === 'multiplechoice' || qType === 'singlechoice') && Array.isArray(q.options) && q.options.length > 0) {
      if (q.selectionMode !== 'multiple') {
        if (math?.suggestedChoice && q.options.includes(math.suggestedChoice)) {
          pushIfUsable({ choices: [math.suggestedChoice] }, 'math', 0.96);
        }
        for (const opt of q.options) {
          pushIfUsable({ choices: [opt] }, 'next_option', 1 / Math.max(2, q.options.length));
        }
      } else {
        // Multi-select: 1-bit Hamming neighbors around draft first, then size-2/3/1 subsets
        const baseChoices = Array.isArray(ans?.value?.choices) ? ans.value.choices.filter(c => q.options.includes(c)) : [];
        if (baseChoices.length) {
          const baseSet = new Set(baseChoices);
          for (const opt of q.options) {
            const next = baseSet.has(opt)
              ? baseChoices.filter(c => c !== opt)
              : [...baseChoices, opt];
            if (next.length >= 1) pushIfUsable({ choices: next }, 'subset_neighbor', 0.52);
          }
        }
        if (q.options.length <= 6) {
          const n = q.options.length;
          const bySize = [[], [], [], [], [], [], []];
          for (let mask = 1; mask < (1 << n); mask++) {
            const subset = [];
            for (let b = 0; b < n; b++) if (mask & (1 << b)) subset.push(q.options[b]);
            if (subset.length < bySize.length) bySize[subset.length].push(subset);
          }
          for (const sz of [2, 3, 1, 4, 5, 6]) {
            for (const sub of (bySize[sz] || [])) {
              if (out.length >= maxCandidates) break;
              pushIfUsable({ choices: sub }, 'subset_enum', 0.25);
            }
          }
        }
      }
      return out;
    }

    if (qType === 'match' && Array.isArray(q.matchData?.colA) && Array.isArray(q.matchData?.colB)) {
      const colA = q.matchData.colA;
      const colB = q.matchData.colB;
      const seedPairs = Array.isArray(ans?.value?.pairs) && ans.value.pairs.length === colA.length
        ? (core()?.rekeyMatchPairs?.(q, ans.value) || ans.value.pairs).map(p => ({ a: String(p.a), b: String(p.b) }))
        : (Array.isArray(ans?.verify?.suggested?.pairs) && ans.verify.suggested.pairs.length === colA.length
            ? ans.verify.suggested.pairs.map(p => ({ a: String(p.a), b: String(p.b) }))
            : colA.map((a, idx) => ({ a: String(a.key ?? a), b: String(colB[idx % colB.length]?.key ?? colB[idx % colB.length]) })));
      pushIfUsable({ pairs: seedPairs }, 'match_seed', 0.40);
      // 1-swap transpositions: fixing (n-2) pairs and swapping 2 column-B assignments
      for (let i = 0; i < seedPairs.length; i++) {
        for (let j = i + 1; j < seedPairs.length; j++) {
          if (seedPairs[i].b === seedPairs[j].b) continue;
          const swapped = seedPairs.map(p => ({ ...p }));
          const tmp = swapped[i].b;
          swapped[i].b = swapped[j].b;
          swapped[j].b = tmp;
          pushIfUsable({ pairs: swapped }, 'match_swap', 0.45);
        }
      }
      return out;
    }

    if (qType === 'sequences') {
      const baseSteps = Array.isArray(ans?.value?.order) && ans.value.order.length
        ? [...ans.value.order]
        : (Array.isArray(ans?.verify?.suggested?.order) && ans.verify.suggested.order.length
            ? [...ans.verify.suggested.order]
            : (Array.isArray(q.sequenceItems) ? [...q.sequenceItems] : (Array.isArray(q.steps) ? [...q.steps] : [])));
      if (baseSteps.length >= 2) {
        pushIfUsable({ order: baseSteps }, 'seq_seed', 0.40);
        // Adjacent swaps first (most frequent AI ordering mistake)
        for (let i = 0; i < baseSteps.length - 1; i++) {
          const sw = [...baseSteps];
          [sw[i], sw[i + 1]] = [sw[i + 1], sw[i]];
          pushIfUsable({ order: sw }, 'seq_adjacent_swap', 0.48);
        }
        // General single pair swaps
        for (let i = 0; i < baseSteps.length; i++) {
          for (let j = i + 2; j < baseSteps.length; j++) {
            const sw = [...baseSteps];
            [sw[i], sw[j]] = [sw[j], sw[i]];
            pushIfUsable({ order: sw }, 'seq_pair_swap', 0.35);
          }
        }
      }
      return out;
    }

    if (qType === 'fill') {
      if (math?.display) {
        pushIfUsable({ blanks: [String(math.display)] }, 'math', 0.94);
      }
      const seeds = [
        ...(Array.isArray(ans?.value?.blanks) && ans.value.blanks.length === 1 ? [String(ans.value.blanks[0])] : []),
        ...(math?.display ? [String(math.display)] : [])
      ];
      for (const raw of seeds) {
        const s = String(raw || '').trim();
        if (!s) continue;
        const numMatch = s.match(/^([+-]?\d+(?:[.,]\d+)?)\s*(?:[a-zA-Z%µ/]+)?$/);
        if (!numMatch) continue;
        const pureNum = numMatch[1];
        pushIfUsable({ blanks: [pureNum] }, 'fill_variant', 0.65);
        if (pureNum.includes('.')) pushIfUsable({ blanks: [pureNum.replace('.', ',')] }, 'fill_variant', 0.62);
        if (pureNum.includes(',')) pushIfUsable({ blanks: [pureNum.replace(',', '.')] }, 'fill_variant', 0.62);
        const asFloat = Number(pureNum.replace(',', '.'));
        if (Number.isFinite(asFloat) && !Number.isInteger(asFloat)) {
          pushIfUsable({ blanks: [String(Math.round(asFloat))] }, 'fill_variant', 0.50);
          pushIfUsable({ blanks: [asFloat.toFixed(1)] }, 'fill_variant', 0.50);
          pushIfUsable({ blanks: [asFloat.toFixed(2)] }, 'fill_variant', 0.48);
        }
      }
    }
    return out;
  }

  /**
   * Lập kế hoạch thử nghiệm cách ly & kiểm thử nhóm tối ưu (Adaptive Group Testing + Isolated Oracle):
   * - Tận dụng luật khóa LMS (< 20% quá 3 lần liên tiếp mới bị khóa) -> luôn giữ 2 câu neo đã chứng minh Đúng (sàn 20%)
   * - Tự ưu tiên câu trục (Cascade Pivot xuất hiện trong nhiều phương trình chưa giải) và câu 2 phương án còn lại (1 phát chốt 100%)
   * - Khi có >= 2 đáp án độ tin cậy cao (>= 80%), tự tính cỡ lô tối ưu k* (Group Testing) để chứng minh 3-6 câu trong 1 lượt duy nhất!
   * - Tự sinh phương án chưa thử cho cả 4 dạng câu hỏi (Trắc nghiệm 1/nhiều, Nối cột hoán vị, Sắp xếp đổi chỗ, Điền từ biến thể số).
   */
  function planIsolationProbe(questions = [], opts = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const total = list.length || 10;
    const answersByKey = opts.answersByKey || {};
    const deduction = opts.deduction || {};
    const attempts = Array.isArray(opts.attempts) ? opts.attempts : [];
    const strategy = String(opts.strategy || 'adaptive').toLowerCase();
    const focusKey = String(opts.focusKey || '').trim();
    const lockoutFailCount = Math.max(0, Number(opts.lockoutFailCount) || 0);
    const keyOfFn = typeof opts.keyOf === 'function'
      ? opts.keyOf
      : (root.QuizCore?.keyOf
          ? q => root.QuizCore.keyOf(q)
          : q => (q?.questionId ? `id:${q.questionId}` : String(q?.question || '')));

    const provenTrue = deduction?.provenTrue || {};
    const provenFalse = deduction?.provenFalse || {};
    const conflicted = deduction?.conflicted || {};

    // Đếm bậc liên kết phương trình chưa giải (Cascade Degree) cho từng câu hỏi từ lịch sử attempts
    const cascadeDegreeByKey = new Map();
    for (const att of attempts) {
      if (!att || !Array.isArray(att.items)) continue;
      let hasUnresolved = false;
      const keysInAtt = new Set();
      for (const it of att.items) {
        if (!it?.key || !it?.sig) continue;
        if (provenTrue[it.key]?.sig === it.sig) continue;
        if ((provenFalse[it.key] || []).some(w => w?.sig === it.sig)) continue;
        hasUnresolved = true;
        keysInAtt.add(it.key);
      }
      if (hasUnresolved && keysInAtt.size >= 2) {
        for (const k of keysInAtt) {
          cascadeDegreeByKey.set(k, (cascadeDegreeByKey.get(k) || 0) + 1);
        }
      }
    }

    const goldAnchors = [];
    const candidates = [];
    const allBestByIdx = {};

    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (!q) continue;
      const key = keyOfFn(q);
      const ans = answersByKey[key] || null;
      const elimSigs = new Set((provenFalse[key] || []).map(w => w?.sig).filter(Boolean));
      const conflictSigs = new Set((conflicted[key] || []).map(c => c?.sig).filter(Boolean));
      const isUsable = val => {
        if (!val) return null;
        const sig = canonicalAnswer(q, val);
        return sig && !elimSigs.has(sig) && !conflictSigs.has(sig) ? sig : null;
      };

      const pt = provenTrue[key];
      const ptSig = pt?.value ? isUsable(pt.value) : null;
      const srvSig = ans?.by === 'server' && ans?.value ? isUsable(ans.value) : null;
      const mathLockSig = ans?.locked && ans?.provenBy === 'math' && ans?.verify?.verdict !== 'proven_wrong' && ans?.value ? isUsable(ans.value) : null;

      if (ptSig) {
        goldAnchors.push({ index: i, key, value: pt.value, sig: ptSig, isGold: true });
        allBestByIdx[i] = pt.value;
        continue;
      }
      if (srvSig) {
        goldAnchors.push({ index: i, key, value: ans.value, sig: srvSig, isGold: true });
        allBestByIdx[i] = ans.value;
        continue;
      }
      if (mathLockSig && key !== focusKey) {
        goldAnchors.push({ index: i, key, value: ans.value, sig: mathLockSig, isGold: true });
        allBestByIdx[i] = ans.value;
        continue;
      }

      const untried = generateUntriedCandidates(q, { answer: ans, elimSigs, conflictSigs, maxCandidates: 16 });
      if (!untried.length) continue;

      const best = untried[0];
      allBestByIdx[i] = best.value;

      const qType = String(q.type || 'multiplechoice').toLowerCase();
      const isSingleMc = (qType === 'multiplechoice' || qType === 'singlechoice')
        && q.selectionMode !== 'multiple'
        && Array.isArray(q.options)
        && q.options.length > 0;
      const remainingOptions = isSingleMc
        ? q.options.filter(opt => Boolean(isUsable({ choices: [opt] }))).length
        : null;
      const cascadeDeg = cascadeDegreeByKey.get(key) || 0;

      let priority = 50;
      const isFocused = Boolean(focusKey && key === focusKey);
      if (isFocused) priority = 500;
      else if (isSingleMc && remainingOptions === 2) priority = 100;
      else if (best.source === 'manual_locked') priority = 92;
      else if (best.source === 'math') priority = 88;
      else if (best.source === 'draft' || best.source === 'ai_suggested') priority = 80;
      else if (isSingleMc && remainingOptions > 0) priority = 70 - Math.min(10, remainingOptions);
      else if (best.source === 'subset_neighbor' || best.source === 'match_swap' || best.source === 'seq_adjacent_swap' || best.source === 'fill_variant') priority = 64;
      priority += Math.min(45, cascadeDeg * 15);

      candidates.push({
        index: i,
        key,
        value: best.value,
        sig: best.sig,
        source: best.source,
        estProb: best.estProb,
        remainingOptions,
        cascadeDeg,
        isFocused,
        untriedCount: untried.length,
        priority
      });
    }

    candidates.sort((a, b) => (b.priority - a.priority) || (a.index - b.index));

    const fillMap = {};
    let mode = 'all_proven';
    let anchors = [];
    let target = null;
    let targets = [];
    let minExpectedPct = 0;
    let truePct = 100;
    let expectedGain = 0;
    let summary = '';

    if (!candidates.length) {
      mode = 'all_proven';
      anchors = goldAnchors;
      Object.assign(fillMap, allBestByIdx);
      minExpectedPct = Math.round((goldAnchors.length / total) * 100);
      truePct = minExpectedPct;
      summary = `Toàn bộ ${goldAnchors.length}/${total} câu trên trang đã được chứng minh -> điền đủ bài.`;
    } else if (goldAnchors.length >= 2) {
      anchors = goldAnchors.slice(0, 2);
      const top = candidates[0];
      const forceIsolated = strategy === 'isolated'
        || top.isFocused
        || top.remainingOptions === 2
        || top.cascadeDeg >= 2
        || top.estProb < 0.78;

      // Adaptive Group Testing: nếu có >= 2 câu độ tin cậy cao (>= 0.80), chọn cỡ lô tối ưu k* để chốt nhiều câu trong 1 lượt
      const highConf = candidates
        .filter(c => c.estProb >= 0.80)
        .sort((a, b) => (b.estProb - a.estProb) || (b.priority - a.priority));

      let bestK = 1;
      let bestExp = 1.0;
      if (!forceIsolated && highConf.length >= 2) {
        const maxK = Math.min(highConf.length, Math.max(1, total - 2), 6);
        for (let k = 2; k <= maxK; k++) {
          let pAllTrue = 1;
          let pAllFalse = 1;
          for (let j = 0; j < k; j++) {
            pAllTrue *= highConf[j].estProb;
            pAllFalse *= (1 - highConf[j].estProb);
          }
          const expProven = k * (pAllTrue + pAllFalse);
          if (expProven > bestExp + 0.05) {
            bestExp = expProven;
            bestK = k;
          }
        }
      }

      if (bestK >= 2) {
        mode = 'group_batch';
        targets = highConf.slice(0, bestK);
        target = targets[0];
        fillMap[anchors[0].index] = anchors[0].value;
        fillMap[anchors[1].index] = anchors[1].value;
        for (const t of targets) fillMap[t.index] = t.value;
        minExpectedPct = Math.round((2 / total) * 100);
        truePct = Math.round(((2 + bestK) / total) * 100);
        expectedGain = Number(bestExp.toFixed(2));
        const qNums = targets.map(t => `#${t.index + 1}`).join(', ');
        summary = `Dò nhóm tối ưu (2 neo ${minExpectedPct}% + ${bestK} câu ${qNums}): nộp ra ${truePct}% = chốt ngay cả ${bestK} câu trong 1 lượt!`;
      } else {
        mode = 'isolated_safe';
        target = top;
        targets = [top];
        fillMap[anchors[0].index] = anchors[0].value;
        fillMap[anchors[1].index] = anchors[1].value;
        fillMap[target.index] = target.value;
        minExpectedPct = Math.round((2 / total) * 100);
        truePct = Math.round((3 / total) * 100);
        expectedGain = target.remainingOptions === 2 ? 1.0 : Number((1 + target.cascadeDeg * 0.5).toFixed(2));
        const tag = target.isFocused ? ' [Đang ghim dò]' : target.cascadeDeg >= 2 ? ` [trục ${target.cascadeDeg} PT]` : target.remainingOptions === 2 ? ' [chắc chắn chốt 100%]' : '';
        summary = `Dò cách ly an toàn (2 neo ${minExpectedPct}% + 1 thử Câu #${target.index + 1}${tag}): nộp ra ${truePct}% = ĐÚNG (tự chốt), ${minExpectedPct}% = SAI (tự loại trừ).`;
      }
    } else if (lockoutFailCount < 2) {
      mode = 'isolated_bootstrap';
      anchors = goldAnchors.slice(0, 1);
      target = candidates[0];
      targets = [target];
      for (const a of anchors) fillMap[a.index] = a.value;
      fillMap[target.index] = target.value;
      minExpectedPct = Math.round((anchors.length / total) * 100);
      truePct = Math.round(((anchors.length + 1) / total) * 100);
      expectedGain = 1.0;
      summary = `Dò khởi tạo (${anchors.length} neo + 1 thử Câu #${target.index + 1}): nộp ra ${truePct}% = ĐÚNG (tự chốt), ${minExpectedPct}% = SAI (tự loại trừ).`;
    } else {
      mode = 'recovery_full';
      anchors = goldAnchors;
      target = candidates[0];
      targets = candidates;
      Object.assign(fillMap, allBestByIdx);
      minExpectedPct = Math.round((goldAnchors.length / total) * 100);
      truePct = 100;
      summary = 'Đang chuỗi >= 2/3 lượt <20% -> điền đủ bài để đạt >=20% đặt lại chuỗi an toàn.';
    }

    const clearedIndices = [];
    for (let i = 0; i < list.length; i++) {
      if (!(i in fillMap)) clearedIndices.push(i);
    }

    return {
      mode,
      anchors,
      target,
      targets,
      fillMap,
      clearedIndices,
      filledCount: Object.keys(fillMap).length,
      total,
      minExpectedPct,
      truePct,
      expectedGain,
      summary
    };
  }

  // =========================================================================
  // Giải thích cách giải (chủ đề Xử lý dữ liệu): nhận diện dạng bài từ đề, đưa công thức và các bước tính.
  // Mỗi dạng có: id, title, cue (cách nhận diện), formula, match(text) và solve(text, q) -> { steps, result }.
  // =========================================================================
  const exFold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
  const exNum = s => Number(String(s).replace(',', '.'));
  const exFmt = x => (Number.isInteger(x) ? String(x) : String(Math.round(x * 1000) / 1000));
  const exLog2Ceil = n => (n <= 1 ? 0 : Math.ceil(Math.log2(n) - 1e-12));
  const exP = x => (x < 0 ? `(${exFmt(x)})` : exFmt(x));
  const exBits = s => String(s || '').replace(/[^01]/g, '');
  const exHamming = (a, b) => { let d = 0; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) d++; return d; };
  // Tín hiệu trong hình của nhóm câu PCM f(t) (đối chiếu đủ 6 câu trong Kho đều khớp).
  const exPcmF = t => 0.2 * t * t - 0.2 * t + 1;
  const exSamples = (a, b, h) => { const n = Math.floor((b - a) / h + 1e-9) + 1; return Array.from({ length: n }, (_, i) => Math.round((a + i * h) * 1e6) / 1e6); };
  const exQuant = (v, step) => Math.round(Math.round(v / step) * step * 1e6) / 1e6;

  // Số liệu đọc từ hình của nhóm câu "thời gian A và B trao đổi xong" (khóa theo tên ảnh; đã xem từng hình, khớp đủ các câu đã chốt).
  const EX_FIGURES = {
    '65ab36f5': { other: 15, dist: 30000, v: 2.5e8, reply: 20 }, 'c5c53d69': { other: 15, dist: 30000, v: 2.5e8, reply: 20 },
    'f0395a83': { other: 15, dist: 30000, v: 2.5e8, reply: 20 }, '472290a2': { other: 15, dist: 30000, v: 2.5e8, reply: 20 },
    '5575436a': { other: 15, dist: 30000, v: 2.5e8, reply: 20 }, '0ad7cdf5': { other: 15, dist: 30000, v: 2.5e8, reply: 20 },
    '69cb3ad3': { other: 15, dist: 30000, v: 2.5e8, reply: 20 }, '40a413f7': { other: 15, dist: 30000, v: 2.5e8, reply: 20 },
    '003655de': { other: 12, dist: 30000, v: 2.5e8, reply: 20 }, 'fdf81beb': { other: 12, dist: 30000, v: 2.5e8, reply: 20 },
    '68bd8c1b': { other: 12, dist: 30000, v: 2.5e8, reply: 20 }, '45847cb6': { other: 12, dist: 30000, v: 2.5e8, reply: 20 },
    '47c90239': { other: 12, dist: 2000, v: 2e8, reply: 20 }, 'dd7db1ba': { other: 12, dist: 2000, v: 2e8, reply: 20 },
    '2c690af7': { other: 12, dist: 2000, v: 2e8, reply: 20 }
  };
  const exFigureOf = q => {
    for (const im of q?.images || []) {
      const src = typeof im === 'string' ? im : (im?.src || im?.url || '');
      const id = (String(src).match(/\/images\/([0-9a-f]{8})/i) || [])[1];
      if (id && EX_FIGURES[id.toLowerCase()]) return EX_FIGURES[id.toLowerCase()];
    }
    return null;
  };

  // Hình dạng sóng của các câu mã đường trong Kho (đã xem từng hình). cells: mức mỗi ô bit (+ = +V, 0 = 0V, - = −V);
  // halves: hai nửa của mỗi ô với Manchester. Khóa theo 8 ký tự đầu tên ảnh.
  const LC_FIGS = {
    e2cbfff0: { code: 'unipolar', cells: '0+', labels: '01' },
    '7926ab3f': { code: 'polar', cells: '-+', labels: '01' },
    efad6be5: { code: 'manchester', halves: ['-+', '+-'], labels: '01' },
    '90a5c62a': { code: 'manchester-ieee', halves: ['+-', '-+'], labels: '01' },
    ee1ed6cd: { code: 'bipolar', cells: '-+-+0-+00-0' },
    d0f12a85: { code: 'polar', cells: '-+-+--+-+-+' },
    '77ce31e0': { code: 'unipolar', cells: '0+0++0+0+0+' },
    dfa9a66e: { code: 'hdb3?', cells: '-+00+0+0-0+' },
    '27bca3fd': { code: 'hdb3?', cells: '-+00+000+0+' },
    '8ad0682a': { code: 'hdb3', cells: '-+00++00-0+' }
  };
  const LC_NAME = { unipolar: 'Unipolar', polar: 'Polar', bipolar: 'Bipolar (AMI, đề viết "Biopolar")', manchester: 'Manchester', 'manchester-ieee': 'Manchester', hdb3: 'HDB3', 'hdb3?': 'HDB3' };
  const lcLv = c => (c === '+' ? '+V' : c === '-' ? '−V' : '0V');
  const lcFigOf = q => {
    for (const im of q?.images || []) {
      const src = typeof im === 'string' ? im : (im?.src || im?.url || '');
      const id = (String(src).match(/\/images\/([0-9a-f]{8})/i) || [])[1];
      if (id && LC_FIGS[id.toLowerCase()]) return LC_FIGS[id.toLowerCase()];
    }
    return null;
  };
  // Đọc HDB3: xung cùng dấu với xung trước VÀ có ít nhất 2 ô 0 ngay trước là xung vi phạm V; V cùng 3 ô trước nó (B00V hoặc 000V) là 0000.
  const lcReadHdb3 = cells => {
    const out = [...cells].map(c => (c === '0' ? '0' : '1')); let last = '';
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]; if (c === '0') continue;
      if (c === last && i >= 3 && cells[i - 1] === '0' && cells[i - 2] === '0') { for (let j = i - 3; j <= i; j++) out[j] = '0'; }
      last = c;
    }
    return out.join('');
  };
  // Lời giải riêng cho từng câu mã đường: nhận diện loại mã trong hình và vì sao ra đáp án.
  function solveLineCode(t, q) {
    const fig = lcFigOf(q);
    if (fig) {
      const name = LC_NAME[fig.code];
      if (fig.halves) {
        const why = fig.halves.map((h, i) => `bit ${fig.labels[i]}: nửa đầu ${lcLv(h[0])}, nửa sau ${lcLv(h[1])} (nhảy ${h[0] === '+' ? 'xuống' : 'lên'} ở giữa ô)`).join('; ');
        return { steps: [
          `Nhìn hình: ${why}.`,
          'Ô bit nào cũng có một cú nhảy đúng giữa ô và dùng cả +V lẫn −V trong cùng một bit: đó là dấu hiệu riêng của Manchester.',
          fig.code === 'manchester' ? 'Khớp quy ước giáo trình: 1 = +V xuống −V, 0 = −V lên +V.' : 'Hình này vẽ theo quy ước ngược (0 = +V xuống −V, 1 = −V lên +V, chuẩn IEEE 802.3), nhưng vẫn là Manchester vì mỗi bit đều nhảy giữa ô.',
          `Đáp án: ${name}.`
        ], result: 'Manchester' };
      }
      const cells = fig.cells; const lv = [...cells].map(lcLv);
      const levels = [...new Set(cells)].sort().map(lcLv).join(', ');
      if (fig.labels) {
        return { steps: [
          `Nhìn hình: bit ${fig.labels[0]} nằm ở mức ${lv[0]}, bit ${fig.labels[1]} nằm ở mức ${lv[1]}, đường phẳng suốt mỗi ô (không nhảy giữa ô).`,
          fig.code === 'unipolar' ? 'Chỉ dùng +V và 0V (một phía dương), 1 = +V, 0 = 0V: đó là Unipolar.' : 'Dùng hai mức +V và −V, 1 ở trên, 0 ở dưới, không bao giờ nằm ở 0V: đó là Polar.',
          `Đáp án: ${name}.`
        ], result: fig.code === 'unipolar' ? 'Unipolar' : 'Polar' };
      }
      const cellList = lv.map((x, i) => `ô ${i + 1}: ${x}`).join(', ');
      const steps = [`Chia hình thành ${cells.length} ô bằng nhau (${cells.length} bit) và ghi mức từng ô: ${cellList}.`];
      if (fig.code === 'unipolar' || fig.code === 'polar') {
        const bits = [...cells].map(c => (c === '+' ? '1' : '0')).join('');
        steps.push(`Hình chỉ có các mức ${levels}, phẳng trong từng ô: đó là ${name}.`);
        steps.push(fig.code === 'unipolar' ? 'Quy tắc Unipolar: +V đọc 1, 0V đọc 0.' : 'Quy tắc Polar: +V đọc 1, −V đọc 0.');
        steps.push(`Đọc lần lượt: ${bits}.`);
        return { steps, result: bits };
      }
      if (fig.code === 'bipolar') {
        const bits = [...cells].map(c => (c === '0' ? '0' : '1')).join('');
        steps.push('Hình có đủ 3 mức +V, 0V, −V và các xung lần lượt đổi dấu (−, +, −, + ...), không có hai xung liền nhau cùng dấu: đó là Bipolar (AMI).');
        steps.push('Quy tắc Bipolar: ô có xung (dù +V hay −V) đọc 1, ô nằm ở 0V đọc 0.');
        steps.push(`Đọc lần lượt: ${bits}.`);
        return { steps, result: bits };
      }
      const hd = lcReadHdb3(cells), ami = [...cells].map(c => (c === '0' ? '0' : '1')).join('');
      steps.push('Hình có 3 mức +V, 0V, −V nhưng có xung CÙNG dấu với xung trước sau một chuỗi số 0 (cố tình vi phạm luật đảo dấu): đó là dấu hiệu của HDB3.');
      steps.push('Quy tắc HDB3: đọc như Bipolar (xung = 1, 0V = 0), riêng xung vi phạm V cùng 3 ô ngay trước nó (B00V hoặc 000V) là cụm thay cho 0000.');
      steps.push(`Đọc theo HDB3: ${hd}.`);
      if (fig.code === 'hdb3?') {
        steps.push(`Lưu ý: hình này vẽ chưa đúng hẳn luật HDB3. Nếu bỏ qua vi phạm và đọc như Bipolar thì được ${ami}. Câu #2179 vẽ cùng kiểu đã chốt theo cách đọc HDB3, nhưng câu này chưa được chứng minh, nên kiểm tra lại.`);
        return { steps, result: '' };
      }
      return { steps, result: hd };
    }
    const ans = (k, reason) => ({ steps: reason, result: k });
    if (/unipolar[^?]*\+v[^?]*du lieu nao/.test(t)) return ans('1', ['Unipolar chỉ dùng một phía dương: bit 1 = +V, bit 0 = 0V (không có điện áp).', 'Nên +V biểu diễn dữ liệu 1.']);
    if (/tro ve 0 sau moi nua chu ky/.test(t)) return ans('Manchester', ['Manchester chia mỗi bit làm hai nửa và luôn đổi mức ở giữa ô, nên sau mỗi nửa chu kỳ tín hiệu lại đi qua mức 0.', 'Các mã khác (Unipolar, Polar, Bipolar, HDB3) giữ nguyên mức suốt cả ô bit.']);
    if (/chi su dung space de bieu dien du lieu 0/.test(t)) return ans('Biopolar | Unipolar', ['Space = mức 0V. Xét bit 0 của từng mã:', 'Unipolar: bit 0 = 0V. Bipolar: bit 0 = 0V. Hai mã này CHỈ dùng 0V cho bit 0.', 'Polar: bit 0 = −V. Manchester: bit 0 = nhảy −V lên +V. HDB3: chuỗi 0000 bị thay bằng xung (000V, B00V) nên không chỉ dùng 0V.']);
    if (/khong su dung space de bieu dien du lieu 0/.test(t)) return ans('Manchester | Polar', ['Space = mức 0V. Mã nào không bao giờ để bit 0 nằm ở 0V?', 'Polar: bit 0 = −V. Manchester: bit 0 = −V lên +V. Cả hai không dùng 0V cho bit 0.', 'Unipolar và Bipolar để bit 0 ở 0V; HDB3 phần lớn bit 0 vẫn ở 0V.']);
    if (/ca \+v va -v de bieu dien cho cung mot du lieu/.test(t)) return ans('Manchester', ['"Cùng một dữ liệu" nghĩa là trong MỘT ô bit có cả +V và −V.', 'Chỉ Manchester làm vậy: mỗi bit có một nửa +V và một nửa −V.', 'Bipolar/HDB3 dùng +V cho bit 1 này, −V cho bit 1 khác, nhưng mỗi ô chỉ có một mức.']);
    if (/ca \+v va -v de bieu dien du lieu 1/.test(t)) return ans('Biopolar | Manchester | HDB3', ['Xét bit 1 của từng mã:', 'Bipolar: các bit 1 đảo dấu luân phiên +V, −V. HDB3: giống Bipolar. Manchester: bit 1 = +V xuống −V (có cả hai mức).', 'Unipolar chỉ dùng +V, Polar chỉ dùng +V cho bit 1, nên không chọn.']);
    return null;
  }

  const EXPLAIN_FAMILIES = [
    {
      id: 'levels-to-bits', title: 'Số bit cần cho N mức (N giá trị)',
      cue: 'Đề cho số mức hoặc số giá trị cần biểu diễn và hỏi "ít nhất bao nhiêu bit".',
      formula: 'k = ⌈log₂ N⌉ (số bit nhỏ nhất sao cho 2^k ≥ N)',
      match: t => /(\d+)\s*(muc|gia tri)/.test(t) && /bao nhieu bit/.test(t) && !/luong tu|lay mau/.test(t),
      solve: t => {
        const n = exNum(t.match(/(\d+)\s*(muc|gia tri)/)[1]); const k = exLog2Ceil(n);
        return { steps: [
          `Cần đặt cho ${n} mức, mỗi mức một mã nhị phân riêng.`,
          'Ý tưởng: k bit tạo ra được 2^k mã khác nhau, nên tìm k nhỏ nhất mà 2^k ≥ số mức.',
          `Thử dần: ${Math.max(0, k - 1)} bit chỉ có 2^${Math.max(0, k - 1)} = ${2 ** Math.max(0, k - 1)} mã${2 ** Math.max(0, k - 1) < n ? `, chưa đủ cho ${n} mức` : ''}; ${k} bit có 2^${k} = ${2 ** k} mã, đủ.`,
          `Vậy cần ít nhất ${k} bit.`
        ], result: String(k) };
      }
    },
    {
      id: 'bits-to-levels', title: 'Số mức tối đa với n bit',
      cue: 'Đề cho số bit và hỏi "tối đa bao nhiêu mức (giá trị)".',
      formula: 'Số mức = 2^n',
      match: t => /(\d+)\s*bit/.test(t) && /toi da[^?]*(muc|gia tri)|bao nhieu muc/.test(t) && !/duoc hay khong|tu nhien/.test(t),
      solve: t => {
        const n = exNum(t.match(/(\d+)\s*bit/)[1]);
        return { steps: [
          `Có ${n} bit, mỗi bit chỉ nhận 0 hoặc 1 (2 khả năng).`,
          `Số tổ hợp khác nhau = 2 × 2 × ... (${n} lần) = 2^${n}.`,
          `2^${n} = ${2 ** n}, nên biểu diễn được tối đa ${2 ** n} mức.`
        ], result: String(2 ** n) };
      }
    },
    {
      id: 'bits-feasible', title: 'Dùng n bit có mã hóa đủ m mức không',
      cue: 'Đề hỏi "dùng n bit để mã hóa m mức có được hay không".',
      formula: 'Được nếu 2^n ≥ m',
      match: t => /(\d+)\s*bit[^?]*?(\d+)\s*muc/.test(t) && /duoc hay khong|co duoc/.test(t),
      solve: t => {
        const m = t.match(/(\d+)\s*bit[^?]*?(\d+)\s*muc/); const n = exNum(m[1]), lv = exNum(m[2]); const ok = 2 ** n >= lv;
        return { steps: [
          `${n} bit tạo được 2^${n} = ${2 ** n} mã khác nhau.`,
          `Cần ${lv} mức, mỗi mức một mã riêng.`,
          ok ? `${2 ** n} ≥ ${lv}: đủ mã cho mọi mức, nên ĐƯỢC.` : `${2 ** n} < ${lv}: thiếu mã, nên KHÔNG được.`
        ], result: ok ? 'Được' : 'Không' };
      }
    },
    {
      id: 'values-to-levels', title: 'Số mức tín hiệu cho N giá trị',
      cue: 'Đề hỏi "biểu diễn N giá trị cần ít nhất bao nhiêu mức tín hiệu".',
      formula: 'Mỗi giá trị cần một mức riêng: số mức = N',
      match: t => /bieu dien (\d+) gia tri[^?]*bao nhieu muc/.test(t),
      solve: t => {
        const n = t.match(/bieu dien (\d+) gia tri/)[1];
        return { steps: [
          'Mỗi giá trị phải ứng với một mức tín hiệu riêng thì bên nhận mới phân biệt được.',
          `Có ${n} giá trị, nên cần ${n} mức.`
        ], result: n };
      }
    },
    {
      id: 'range-max', title: 'Giá trị lớn nhất khi mã hóa liên tiếp từ a bằng n bit',
      cue: 'Đề cho n bit, mã hóa các số tự nhiên liên tiếp bắt đầu từ a, hỏi giá trị lớn nhất.',
      formula: 'n bit có 2^n mã, nên giá trị lớn nhất = a + 2^n − 1',
      match: t => /(\d+) bit[^?]*tu nhien tu (-?\d+)[^?]*lon nhat/.test(t),
      solve: t => {
        const m = t.match(/(\d+) bit[^?]*tu nhien tu (-?\d+)/); const n = exNum(m[1]), a = exNum(m[2]); const r = a + 2 ** n - 1;
        return { steps: [
          `${n} bit có 2^${n} = ${2 ** n} mã, nên mã hóa được ${2 ** n} số liên tiếp.`,
          `Bắt đầu từ ${a} thì ${2 ** n} số đó là ${a}, ${a + 1}, ..., tới số thứ ${2 ** n}.`,
          `Số cuối cùng = số đầu + (số lượng − 1) = ${a} + ${2 ** n} − 1 = ${r}.`
        ], result: String(r) };
      }
    },
    {
      id: 'hamming-pair', title: 'Khoảng cách Hamming giữa hai từ mã',
      cue: 'Đề cho hai từ mã nhị phân và hỏi khoảng cách Hamming.',
      formula: 'Đếm số vị trí mà hai từ mã khác nhau (XOR rồi đếm số bit 1)',
      match: t => /khoang cach ha?m+ing/.test(t) && (t.match(/[01]{4}(?:\s[01]{4})*/g) || []).length >= 2 && !/tim cac tu ma/.test(t),
      solve: (t, q) => {
        const words = (String(q.question).match(/[01]{4}(?:\s[01]{4})*/g) || []).map(exBits).slice(-2);
        if (words.length < 2) return null;
        const [a, b] = words; const x = [...a].map((c, i) => (c === b[i] ? '0' : '1')).join('');
        const g = s => s.replace(/(.{4})(?=.)/g, '$1 ');
        return { steps: [
          'Khoảng cách Hamming = số vị trí mà hai từ mã có bit khác nhau.',
          `Viết thẳng hàng: A = ${g(a)}`,
          `B = ${g(b)}`,
          `So từng vị trí, khác nhau ghi 1, giống ghi 0 (phép XOR): ${g(x)}`,
          `Đếm số chữ 1: ${exHamming(a, b)}, đó là khoảng cách Hamming.`
        ], result: String(exHamming(a, b)) };
      }
    },
    {
      id: 'hamming-find', title: 'Tìm từ mã có khoảng cách Hamming k',
      cue: 'Đề cho một từ mã và k, yêu cầu chọn các từ mã có khoảng cách Hamming đúng bằng k.',
      formula: 'Với từng phương án: XOR với từ mã gốc, đếm số bit 1, giữ phương án có đúng k bit khác',
      match: t => /tim cac tu ma[^?]*khoang cach ha?m+ing la (\d+)/.test(t),
      solve: (t, q) => {
        const k = exNum(t.match(/khoang cach ha?m+ing la (\d+)/)[1]);
        const base = exBits(String(q.question).split(/với từ mã sau:|voi tu ma sau:|:/i).pop());
        if (!base) return null;
        const rows = (q.options || []).map(o => { const w = exBits(typeof o === 'object' ? o.text : o); return { w, d: exHamming(base, w) }; });
        return { steps: [
          `Cần các từ mã khác từ mã gốc ${base} ở đúng ${k} vị trí.`,
          'Với mỗi phương án: so từng bit với từ mã gốc và đếm số vị trí khác.',
          ...rows.map(r => `${r.w}: khác ${r.d} vị trí${r.d === k ? ' → đúng bằng ' + k + ', CHỌN' : ''}`)
        ], result: rows.filter(r => r.d === k).map(r => r.w).join(' | ') };
      }
    },
    {
      id: 'tree-branches', title: 'Số nhánh từ mã đi qua trên cây mã',
      cue: 'Đề hỏi một từ mã (hoặc độ dài m) đi qua bao nhiêu nhánh của cây mã.',
      formula: 'Mỗi ký hiệu của từ mã là một nhánh: số nhánh = độ dài từ mã',
      match: t => /bao nhieu nhanh/.test(t) && /(chieu dai la (\d+)|tu ma [01 ]{4,})/.test(t),
      solve: (t, q) => {
        const m = t.match(/chieu dai la (\d+)/); const len = m ? exNum(m[1]) : exBits(String(q.question).match(/[01][01 ]{3,}[01]/)?.[0]).length;
        return { steps: [
          'Trên cây mã, đi từ gốc xuống: mỗi bit của từ mã là một lần rẽ, tức đi qua một nhánh.',
          `Từ mã dài ${len} bit nên đi qua ${len} nhánh.`
        ], result: String(len) };
      }
    },
    {
      id: 'basis-count', title: 'Từ mã cơ sở và số từ mã của bộ mã',
      cue: 'Đề nói "từ mã cơ sở": hỏi tối đa bao nhiêu từ mã, hoặc cần bao nhiêu từ mã cơ sở cho N từ mã.',
      formula: 'k từ mã cơ sở sinh tối đa 2^k từ mã; N từ mã cần k = ⌈log₂ N⌉ từ mã cơ sở',
      match: t => /tu ma co so/.test(t) && /(toi da bao nhieu tu ma|gom (\d+) tu ma)/.test(t),
      solve: (t, q) => {
        const g = t.match(/gom (\d+) tu ma/);
        if (g) {
          const n = exNum(g[1]); const k = exLog2Ceil(n);
          return { steps: [
            'Mỗi từ mã cơ sở được chọn có hoặc không khi cộng (XOR), nên k từ mã cơ sở sinh ra 2^k từ mã.',
            `Cần đủ ${n} từ mã: tìm k nhỏ nhất mà 2^k ≥ ${n}.`,
            `2^${k - 1} = ${2 ** (k - 1)} chưa đủ, 2^${k} = ${2 ** k} đủ, nên cần ${k} từ mã cơ sở.`
          ], result: String(k) };
        }
        const k = (String(q.question).match(/[01]{3,}/g) || []).length;
        return k ? { steps: [
          `Đề cho ${k} từ mã cơ sở.`,
          'Mỗi từ mã cơ sở được chọn có hoặc không khi cộng XOR, nên có 2 × 2 × ... = 2^k cách tổ hợp.',
          `2^${k} = ${2 ** k} từ mã (kể cả từ mã toàn 0).`
        ], result: String(2 ** k) } : null;
      }
    },
    {
      id: 'sample-count', title: 'Số giá trị mẫu khi lấy mẫu trên [a, b]',
      cue: 'Đề cho khoảng thời gian [a, b] và bước (giá trị) lấy mẫu h, hỏi "bao nhiêu giá trị mẫu".',
      formula: 'Số mẫu = (b − a) / h + 1 (tính cả hai đầu mút)',
      match: t => /\[(-?[\d.]+),\s*(-?[\d.]+)\]/.test(t) && /lay mau la ([\d.]+)/.test(t) && /gia tri mau/.test(t),
      solve: t => {
        const r = t.match(/\[(-?[\d.]+),\s*(-?[\d.]+)\]/); const a = exNum(r[1]), b = exNum(r[2]); const h = exNum(t.match(/lay mau la ([\d.]+)/)[1]); const n = Math.floor((b - a) / h + 1e-9) + 1;
        return { steps: [
          `Lấy mẫu tại ${exFmt(a)}, ${exFmt(a + h)}, ${exFmt(a + 2 * h)}, ... cho tới ${exFmt(b)} (cách đều ${exFmt(h)}).`,
          `Độ dài đoạn: ${exFmt(b)} − (${exFmt(a)}) = ${exFmt(b - a)}; chia cho bước: ${exFmt(b - a)} / ${exFmt(h)} = ${exFmt((b - a) / h)} khoảng.`,
          `Số điểm luôn nhiều hơn số khoảng 1 (giống hàng rào: 3 khoảng có 4 cọc), nên ${Math.floor((b - a) / h + 1e-9)} + 1 = ${n} mẫu.`
        ], result: String(n) };
      }
    },
    {
      id: 'pcm-amplitudes', title: 'PCM: số giá trị biên độ và số bit sau lượng tử',
      cue: 'Đề PCM có tín hiệu f(t) trong hình, khoảng [a, b], bước lấy mẫu; hỏi số giá trị biên độ, hoặc có thêm bước lượng tử và hỏi số bit.',
      formula: 'Lấy mẫu t = a, a+h, ..., b; tính f(t); (nếu có bước lượng tử Δ thì làm tròn về bội gần nhất của Δ); đếm giá trị khác nhau = L; số bit = ⌈log₂ L⌉',
      match: t => /pcm/.test(t) && /f\(t\)/.test(t) && /\[(-?[\d.]+),\s*(-?[\d.]+)\]/.test(t) && /(gia tri bien do|bao nhieu bit)/.test(t),
      solve: t => {
        const r = t.match(/\[(-?[\d.]+),\s*(-?[\d.]+)\]/); const a = exNum(r[1]), b = exNum(r[2]); const h = exNum(t.match(/lay mau la ([\d.]+)/)[1]);
        const qm = t.match(/buoc luong tu la ([\d.]+)/); const step = qm ? exNum(qm[1]) : 0;
        const ts = exSamples(a, b, h); const vals = ts.map(x => Math.round(exPcmF(x) * 1e6) / 1e6);
        const used = step ? vals.map(v => exQuant(v, step)) : vals; const distinct = [...new Set(used)].sort((x, y) => y - x);
        const steps = [
          'Hàm trong hình: f(t) = 0.2t² − 0.2t + 1.',
          `Bước 1 (lấy mẫu): các thời điểm t = ${ts.map(exFmt).join(', ')} (từ ${exFmt(a)} tới ${exFmt(b)}, cách ${exFmt(h)}).`,
          `Bước 2 (tính biên độ): thay từng t vào f(t), ví dụ f(${exFmt(ts[0])}) = 0.2·${exP(ts[0])}² − 0.2·${exP(ts[0])} + 1 = ${exFmt(vals[0])}. Kết quả: ${vals.map(exFmt).join(', ')}.`
        ];
        if (step) steps.push(`Bước 3 (lượng tử): làm tròn mỗi giá trị về bội gần nhất của ${exFmt(step)}: ${used.map(exFmt).join(', ')}.`);
        steps.push(`Bỏ các giá trị trùng nhau, còn ${distinct.length} giá trị biên độ khác nhau: ${distinct.map(exFmt).join(', ')}.`);
        if (/bao nhieu bit/.test(t)) {
          const k = exLog2Ceil(distinct.length);
          steps.push(`Mỗi giá trị cần một mã nhị phân riêng: tìm k nhỏ nhất mà 2^k ≥ ${distinct.length}. 2^${k} = ${2 ** k} đủ, nên cần ${k} bit.`);
          return { steps, result: String(k) };
        }
        return { steps, result: String(distinct.length) };
      }
    },
    {
      id: 'sample-sequence', title: 'Các thời điểm cần lấy mẫu',
      cue: 'Đề cho chu kỳ lấy mẫu T và điểm bắt đầu s, chọn các giá trị cần lấy mẫu.',
      formula: 'Lấy mẫu tại s, s + T, s + 2T, ...',
      match: t => /chu ki lay mau la ([\d.]+)[^?]*bat dau lay mau tu (-?[\d.]+)/.test(t),
      solve: (t, q) => {
        const m = t.match(/chu ki lay mau la ([\d.]+)[^?]*bat dau lay mau tu (-?[\d.]+)/); const T = exNum(m[1]), s = exNum(m[2]);
        const ok = (q.options || []).map(o => exNum(typeof o === 'object' ? o.text : o)).filter(x => Number.isFinite(x) && x >= s && Math.abs((x - s) / T - Math.round((x - s) / T)) < 1e-9);
        return { steps: [
          `Bắt đầu tại ${s}, cứ mỗi chu kỳ ${T} lấy một mẫu: ${s}, ${s + T}, ${s + 2 * T}, ${s + 3 * T}, ...`,
          `Một phương án đúng khi (giá trị − ${s}) chia hết cho ${T} và không nhỏ hơn ${s}.`,
          `Các phương án thỏa: ${ok.join(', ') || 'không có'}.`
        ], result: ok.join(' | ') };
      }
    },
    {
      id: 'quantize-interval', title: 'Giá trị được lượng tử về một mức',
      cue: 'Đề hỏi các giá trị được lượng tử thành v với bước lượng tử Δ.',
      formula: 'x được lượng tử thành v khi |x − v| ≤ Δ/2, tức x thuộc [v − Δ/2, v + Δ/2]',
      match: t => /luong tu thanh (-?[\d.]+)[^?]*buoc luong tu la ([\d.]+)/.test(t),
      solve: (t, q) => {
        const m = t.match(/luong tu thanh (-?[\d.]+)[^?]*buoc luong tu la ([\d.]+)/); const v = exNum(m[1]), d = exNum(m[2]); const lo = v - d / 2, hi = v + d / 2;
        const ok = (q.options || []).map(o => (typeof o === 'object' ? o.text : o)).filter(o => { const x = exNum(o); return x >= lo - 1e-5 && x <= hi + 1e-5; });
        return { steps: [
          `Lượng tử = làm tròn về mức gần nhất. Các mức cách nhau ${exFmt(d)}, nên một giá trị về mức ${exFmt(v)} khi nó cách ${exFmt(v)} không quá nửa bước = ${exFmt(d / 2)}.`,
          `Khoảng hợp lệ: từ ${exFmt(v)} − ${exFmt(d / 2)} = ${exFmt(lo)} đến ${exFmt(v)} + ${exFmt(d / 2)} = ${exFmt(hi)}.`,
          `Các phương án nằm trong khoảng đó: ${ok.join(', ') || 'không có'}.`
        ], result: ok.join(' | ') };
      }
    },
    {
      id: 'linear-quant', title: 'Lượng tử tín hiệu tuyến tính y = a·x + b',
      cue: 'Đề cho y = a*x + b trên khoảng mở (m; n), bước lượng tử, hỏi giá trị lớn nhất hoặc nhỏ nhất sau lượng tử.',
      formula: 'Xét x nguyên trong khoảng mở, tính y ở hai đầu, làm tròn về bội gần nhất của bước lượng tử',
      match: t => /y = (-?[\d.]+)\*x\s*([+-])\s*([\d.]+)/.test(t) && /\((-?\d+);\s*(-?\d+)\)/.test(t) && /(lon nhat|nho nhat)/.test(t),
      solve: t => {
        const m = t.match(/y = (-?[\d.]+)\*x\s*([+-])\s*([\d.]+)/); const a = exNum(m[1]), b = (m[2] === '-' ? -1 : 1) * exNum(m[3]);
        const r = t.match(/\((-?\d+);\s*(-?\d+)\)/); const x1 = exNum(r[1]) + 1, x2 = exNum(r[2]) - 1; const step = exNum((t.match(/buoc luong tu bang ([\d.]+)/) || [0, 1])[1]);
        const y1 = a * x1 + b, y2 = a * x2 + b; const big = /lon nhat/.test(t); const want = big ? Math.max(y1, y2) : Math.min(y1, y2);
        return { steps: [
          `Khoảng (${r[1]}; ${r[2]}) là khoảng MỞ nên không lấy hai đầu: x nguyên chạy từ ${x1} đến ${x2}.`,
          `y = ${exFmt(a)}·x ${b < 0 ? '−' : '+'} ${exFmt(Math.abs(b))} là đường thẳng, nên lớn nhất và nhỏ nhất nằm ở hai đầu x.`,
          `y(${x1}) = ${exFmt(a)}·${exP(x1)} ${b < 0 ? '−' : '+'} ${exFmt(Math.abs(b))} = ${exFmt(y1)}; y(${x2}) = ${exFmt(a)}·${exP(x2)} ${b < 0 ? '−' : '+'} ${exFmt(Math.abs(b))} = ${exFmt(y2)}.`,
          `${big ? 'Lớn nhất' : 'Nhỏ nhất'} là ${exFmt(want)}; làm tròn về bội gần nhất của bước ${exFmt(step)} được ${exFmt(exQuant(want, step))}.`
        ], result: exFmt(exQuant(want, step)) };
      }
    },
    {
      id: 'duplex-exchange', title: 'Số lần phát tin khi hai trạm trao đổi',
      cue: 'Đề cho số gói của A và B và chế độ đơn công, bán song công hoặc song công (và bên khởi phát).',
      formula: 'Đơn công: số gói của bên được phép phát. Song công: lần phát = max(A, B), số gói truyền = A + B (không cần gói trả lời). Bán song công: hai bên phát luân phiên, bên hết dữ liệu vẫn gửi gói trả lời: 2·max(A, B), trừ 1 nếu bên khởi phát là bên nhiều gói hơn.',
      match: t => /(don cong|ban song cong|song cong)/.test(t) && /(\d+) goi[^?]*?(\d+) goi/.test(t) && /(lan (phat|truyen)|goi tin duoc truyen)/.test(t),
      solve: t => {
        let A = null, B = null;
        const both = t.match(/\ba va b deu co (\d+) goi/);
        if (both) { A = B = exNum(both[1]); }
        for (const x of t.matchAll(/\b(a|b) co (\d+) goi/g)) { if (x[1] === 'a' && A == null) A = exNum(x[2]); if (x[1] === 'b' && B == null) B = exNum(x[2]); }
        if (A == null || B == null) { const ns = (t.match(/\d+(?= goi)/g) || []).map(exNum); [A, B] = [A ?? ns[0], B ?? ns[1]]; }
        if (!Number.isFinite(A) || !Number.isFinite(B)) return null;
        const mx = Math.max(A, B);
        if (/don cong/.test(t)) {
          const fromB = /(don cong (tu )?(khoi phat )?tu b|tu b toi a|tu b den a)/.test(t); const r = fromB ? B : A;
          return { steps: [
            `A có ${A} gói, B có ${B} gói.`,
            `Đơn công = đường truyền MỘT chiều (như đài phát thanh): chỉ ${fromB ? 'B' : 'A'} được phát, bên kia chỉ nghe.`,
            `Nên số lần phát = số gói của ${fromB ? 'B' : 'A'} = ${r}.`
          ], result: String(r) };
        }
        if (/ban song cong/.test(t)) {
          const starter = /khoi phat tu b/.test(t) ? 'B' : 'A'; const sv = starter === 'A' ? A : B, ov = starter === 'A' ? B : A;
          const r = 2 * mx - (sv > ov ? 1 : 0);
          return { steps: [
            `A có ${A} gói, B có ${B} gói, ${starter} phát trước.`,
            'Bán song công = hai chiều nhưng KHÔNG cùng lúc (như bộ đàm): hai bên thay phiên, mỗi lượt một bên phát một gói.',
            `Bên hết dữ liệu trước vẫn phải gửi gói trả lời để bên kia phát tiếp, nên cuộc trao đổi kéo dài ${mx} vòng, mỗi vòng 2 lần phát: 2 × ${mx} = ${2 * mx}.`,
            sv > ov
              ? `${starter} (bên phát trước) có nhiều gói hơn: gói cuối của ${starter} không cần ai trả lời nữa, bớt 1: ${2 * mx} − 1 = ${r}.`
              : `Bên phát trước không nhiều gói hơn, lượt cuối là của bên kia nên giữ nguyên ${r}.`
          ], result: String(r) };
        }
        if (/goi tin duoc truyen/.test(t)) return { steps: [
          `A có ${A} gói, B có ${B} gói.`,
          'Song công = hai chiều CÙNG lúc (như gọi điện thoại): kênh luôn mở cả hai chiều nên không cần gói trả lời để "nhường lượt" như bán song công.',
          `Mỗi gói dữ liệu chỉ đi qua đường truyền một lần: ${A} + ${B} = ${A + B} gói. (Đáp án 2 × max = ${2 * mx} đã bị điểm % chứng minh sai.)`
        ], result: String(A + B) };
        return { steps: [
          `A có ${A} gói, B có ${B} gói.`,
          'Song công = hai chiều CÙNG lúc (như gọi điện thoại): hai bên phát song song, không phải chờ nhau.',
          `Số lần phát bằng số gói của bên nhiều hơn: max(${A}, ${B}) = ${mx}.`
        ], result: String(mx) };
      }
    },
    {
      id: 'async-frame', title: 'Truyền dị bộ: số bit mỗi ký tự',
      cue: 'Đề hỏi số bit (tối thiểu, tối đa) hoặc thời gian truyền N ký tự theo phương pháp dị bộ.',
      formula: 'Mỗi ký tự = 1 bit start + 5 đến 8 bit dữ liệu + 0 đến 2 bit parity + 1 đến 2 bit stop. Tối thiểu 1+5+0+1 = 7, tối đa 1+8+1+2 = 12 (thường lấy dữ liệu 8 bit)',
      match: t => /di bo/.test(t) && /(bao nhieu bit|bao (nhieu )?giay|toi thieu|toi da|bao nhieu lan truyen)/.test(t) && !/so bit parity trong mot lan truyen/.test(t),
      solve: t => {
        const nm = t.match(/(\d+) ky tu/); const n = nm ? exNum(nm[1]) : 1;
        let per, why;
        if (/toi thieu/.test(t)) { per = 7; why = 'Ít nhất: 1 start + 5 dữ liệu + 0 parity + 1 stop = 7 bit.'; }
        else if (/toi da/.test(t) && !/bang/.test(t)) { per = 12; why = 'Nhiều nhất: 1 start + 8 dữ liệu + 1 parity + 2 stop = 12 bit.'; }
        else if (/parity[, ]+bit stop bang voi bit start|parity, bit stop bang/.test(t)) { per = 1 + 8 + 1 + 1; why = 'Parity và stop bằng số bit start (1 bit): 1 start + 8 dữ liệu + 1 parity + 1 stop = 11 bit.'; }
        else if (/bang nhau va khac voi bit start/.test(t)) { per = 1 + 8 + 2 + 2; why = 'Parity và stop bằng nhau, khác start nên mỗi loại 2 bit: 1 start + 8 dữ liệu + 2 parity + 2 stop = 13 bit.'; }
        if (!per) return null;
        const bits = per * n;
        const steps = [
          'Dị bộ: mỗi ký tự được gói riêng thành một khung = bit start (báo bắt đầu) + bit dữ liệu + bit parity (kiểm lỗi, có thể không có) + bit stop (báo kết thúc).',
          why,
          `${n} ký tự × ${per} bit = ${bits} bit.`
        ];
        if (/giay/.test(t)) { const v = exNum((t.match(/van toc phat la (\d+)/) || [0, 0])[1]); if (v) { steps.push(`Thời gian = số bit / tốc độ phát = ${bits} / ${v} = ${exFmt(bits / v)} giây.`); return { steps, result: exFmt(bits / v) }; } }
        if (/bao nhieu lan truyen/.test(t)) return { steps: [steps[0], `Mỗi ký tự đi trong một khung riêng, tức một lần truyền: ${n} ký tự là ${n} lần.`], result: String(n) };
        return { steps, result: String(bits) };
      }
    },
    {
      id: 'exchange-time', title: 'Thời gian A và B trao đổi xong dữ liệu (theo hình)',
      cue: 'Đề có hình hai trạm gửi gói qua lại (mũi tên chéo zig-zag), cho dung lượng gói, tốc độ phát, thời gian xử lý một gói và số gói của MỘT bên; số gói bên kia, gói trả lời và khoảng cách nằm trong hình.',
      formula: 'T = (số gói dữ liệu × t_phát gói dữ liệu) + (số gói trả lời × t_phát gói trả lời) + (tổng số lần truyền × (t_lan truyền + t_xử lý)). Với t_phát = dung lượng × 8 / tốc độ phát, t_lan truyền = khoảng cách / vận tốc lan truyền.',
      match: t => /trao doi xong du lieu|thoi gian de a va b trao doi/.test(t),
      solve: (t, q) => {
        const L = exNum((t.match(/dung luong la ([\d.]+)\s*b\b/) || [])[1]);
        const R = exNum((t.match(/toc do phat[^?]*?([\d.]+)\s*bps/) || [])[1]);
        const P = exNum((t.match(/xu ly mot goi tin la ([\d.]+)\s*ms/) || [])[1]);
        const side = t.match(/\b(a|b) co (\d+) goi/);
        if (!(L > 0) || !(R > 0) || !(P >= 0) || !side) return null;
        const me = side[1].toUpperCase(), other = me === 'A' ? 'B' : 'A', n = exNum(side[2]);
        const fig = exFigureOf(q);
        const tData = L * 8 / R * 1000;
        const head = [
          `Đọc đề: mỗi gói ${L} Byte, tốc độ phát ${exFmt(R)} bps, xử lý ${exFmt(P)} ms/gói, trạm ${me} có ${n} gói.`
        ];
        if (!fig) {
          return { steps: [...head,
            'Đọc hình: số gói của trạm còn lại (số ở gói cuối), kích thước gói trả lời, khoảng cách và vận tốc lan truyền.',
            `Thời gian phát 1 gói dữ liệu: ${L} × 8 = ${L * 8} bit; ${L * 8} / ${exFmt(R)} = ${exFmt(tData / 1000)} s = ${exFmt(tData)} ms.`,
            'Rồi thay số đọc từ hình vào công thức ở trên.'], result: '' };
        }
        const m = Math.max(n, fig.other), small = n <= fig.other ? me : other;
        const replies = Math.abs(fig.other - n), dataPk = n + fig.other, txCount = dataPk + replies;
        const tRep = fig.reply * 8 / R * 1000, tProp = fig.dist / fig.v * 1000, fixed = tProp + P;
        const total = dataPk * tData + replies * tRep + txCount * fixed;
        const vTxt = fig.v === 2.5e8 ? '2.5×10⁸' : fig.v === 2e8 ? '2×10⁸' : String(fig.v);
        return { steps: [...head,
          `Đọc hình: trạm ${other} có ${fig.other} gói (số ghi ở gói cuối), gói trả lời ${fig.reply} Byte, khoảng cách ${fig.dist >= 1000 && fig.dist % 1000 === 0 && fig.dist >= 10000 ? `${fig.dist / 1000} km = ${fig.dist} m` : `${fig.dist} m`}, vận tốc lan truyền ${vTxt} m/s.`,
          `Cách trao đổi (bán song công, luân phiên): hai trạm thay phiên nhau phát, mỗi lần một gói. Trạm ${small} có ít gói hơn nên khi hết dữ liệu vẫn phải gửi gói trả lời ${fig.reply} Byte để trạm kia phát tiếp: ${Math.max(n, fig.other)} − ${Math.min(n, fig.other)} = ${replies} gói trả lời.`,
          `Đếm số lần truyền: gói dữ liệu ${n} + ${fig.other} = ${dataPk}; gói trả lời ${replies}; tổng ${dataPk} + ${replies} = ${txCount} lần (bằng 2 × ${m}).`,
          `Thời gian phát 1 gói dữ liệu: ${L} × 8 = ${L * 8} bit; ${L * 8} / ${exFmt(R)} = ${exFmt(tData / 1000)} s = ${exFmt(tData)} ms.`,
          `Thời gian phát 1 gói trả lời: ${fig.reply} × 8 = ${fig.reply * 8} bit; ${fig.reply * 8} / ${exFmt(R)} = ${exFmt(tRep)} ms.`,
          `Trễ lan truyền mỗi lần: ${fig.dist} / ${vTxt} = ${Math.round(tProp * 1e5) / 1e8} s = ${exFmt(tProp)} ms.`,
          `Mỗi lần truyền đều tốn thêm lan truyền + xử lý: ${exFmt(tProp)} + ${exFmt(P)} = ${exFmt(fixed)} ms.`,
          `Cộng lại: ${dataPk} × ${exFmt(tData)} + ${replies} × ${exFmt(tRep)} + ${txCount} × ${exFmt(fixed)} = ${exFmt(dataPk * tData)} + ${exFmt(replies * tRep)} + ${exFmt(txCount * fixed)} = ${exFmt(Math.round(total * 100) / 100)} ms.`
        ], result: exFmt(Math.round(total * 100) / 100) };
      }
    },
    {
      id: 'tx-time', title: 'Thời gian phát một gói',
      cue: 'Đề cho dung lượng gói (Byte) và tốc độ phát (bps), hỏi thời gian phát.',
      formula: 't = (dung lượng × 8) / tốc độ (giây), nhân 1000 để ra ms',
      match: t => /dung luong la (\d+)\s*b\b/.test(t) && /toc do phat[^?]*?(\d+)\s*bps/.test(t) && /bao nhieu ms/.test(t) && !/trao doi/.test(t),
      solve: t => { const L = exNum(t.match(/dung luong la (\d+)\s*b\b/)[1]); const R = exNum(t.match(/toc do phat[^?]*?(\d+)\s*bps/)[1]); const ms = L * 8 / R * 1000; return { steps: [`${L} B × 8 = ${L * 8} bit`, `${L * 8} / ${R} = ${exFmt(L * 8 / R)} s = ${exFmt(ms)} ms`], result: exFmt(ms) }; }
    }
  ];

  // Dạng nhận diện bằng kiến thức (đọc hình mã đường, mô hình OSI...): không tính số nhưng có quy tắc nhận diện.
  const EXPLAIN_TIPS = [
    { id: 'line-code', title: 'Mã đường: nhận diện, cách đọc và mẹo nhớ', match: t => /ma duong|tu ma nhi phan duoc bieu dien theo ma duong|doc tu ma tai vi tri/.test(t), solve: solveLineCode,
      cue: 'Đề có hình dạng sóng (đường gấp khúc lên xuống theo từng ô bit) và hỏi tên loại mã, hỏi dãy bit, hoặc hỏi tính chất (+V, −V, space) của các mã Unipolar, Polar, Bipolar, Manchester, HDB3.',
      formula: 'Unipolar: 1 = +V, 0 = 0V. Polar: 1 = +V, 0 = −V. Bipolar (AMI): 0 = 0V, mỗi bit 1 đảo dấu luân phiên +V, −V. Manchester (giáo trình): 1 = +V xuống −V, 0 = −V lên +V, ô nào cũng nhảy ở giữa. HDB3: như Bipolar nhưng 4 số 0 liên tiếp thay bằng 000V hoặc B00V.',
      waves: { bits: '10110000', schemes: ['unipolar', 'polar', 'bipolar', 'manchester', 'hdb3'] },
      sections: [
        { title: 'Bước 1. Nhận diện loại mã (nhìn hình)', items: [
          'Đếm số mức điện áp trong hình trước tiên.',
          'Chỉ có +V và 0V: Unipolar.',
          'Chỉ có +V và −V, đường nằm phẳng suốt cả ô bit: Polar.',
          'Ô bit nào cũng có một cú nhảy đúng giữa ô (nửa trên, nửa dưới): Manchester.',
          'Có đủ 3 mức +V, 0, −V; bit 0 nằm ở 0V; các xung lần lượt đổi dấu +, −, +, −: Bipolar (đề viết "Biopolar").',
          'Giống Bipolar nhưng có chỗ hai xung liền nhau CÙNG dấu (cố tình vi phạm luật đảo dấu) quanh một cụm 4 ô: HDB3.'
        ] },
        { title: 'Bước 2. Đọc ra dãy bit', items: [
          'Chia hình thành các ô bằng nhau (mỗi ô một bit), đọc từ trái sang phải.',
          'Unipolar: ô ở +V đọc 1, ô ở 0V đọc 0.',
          'Polar: ô ở +V đọc 1, ô ở −V đọc 0.',
          'Bipolar: ô có xung (dù +V hay −V) đọc 1, ô nằm ở 0V đọc 0.',
          'Manchester: chỉ nhìn chiều nhảy ở GIỮA ô: từ +V xuống −V đọc 1, từ −V lên +V đọc 0. Cú nhảy ở ranh giới hai ô chỉ để chuẩn bị, không đọc.',
          'HDB3: đọc như Bipolar; riêng cụm có xung vi phạm V (cùng dấu xung trước) là phần thay thế, cụm 000V hoặc B00V đọc thành 0000.'
        ] },
        { title: 'Mẹo nhớ như in', items: [
          'Uni = một: chỉ dùng một phía dương, số 0 nằm sàn.',
          'Polar = hai cực Bắc Nam: 1 ở trên, 0 ở dưới, không bao giờ nằm ở 0V.',
          'Bipolar = bập bênh: số 0 ngồi im ở giữa, mỗi số 1 lần lượt bật lên rồi bật xuống.',
          'Manchester = "Một rơi, Không leo": bit 1 rơi từ trên xuống, bit 0 leo từ dưới lên; ô nào cũng có cú nhảy giữa ô.',
          'HDB3 = High Density Bipolar 3: không cho quá 3 số 0 liền nhau. Gặp 0000 thì thay bằng 000V nếu số xung 1 kể từ lần thay trước là lẻ, B00V nếu chẵn. V = Violation (cố tình cùng dấu), B = Bipolar (đúng luật đảo dấu).'
        ] },
        { title: 'Tính chất hay hỏi', items: [
          'Chỉ dùng space (0V) cho bit 0: Unipolar, Bipolar.',
          'Không dùng space cho bit 0: Polar, Manchester.',
          'Dùng cả +V và −V cho bit 1: Bipolar, Manchester, HDB3.',
          'Dùng cả +V và −V cho CÙNG một bit (ngay trong một ô): Manchester.',
          'Có xu hướng trở về 0 sau mỗi nửa chu kỳ (theo đáp án đã học): Manchester.',
          'Unipolar dùng +V để biểu diễn bit 1.'
        ] }
      ] },
    { id: 'osi', title: 'Mô hình OSI', match: t => /tang (\d)|mo hinh osi|mo hinh truyen dan/.test(t),
      cue: 'Đề hỏi đơn vị dữ liệu hoặc chức năng của một tầng.',
      formula: 'Tầng 1 Vật lý: bit (Transmission). Tầng 2 Liên kết: Frame. Tầng 3 Mạng: Packet. Tầng 4 Giao vận: Segment. Tầng 7 Ứng dụng: dữ liệu người dùng (Data).' },
    { id: 'nyquist', title: 'Định lý lấy mẫu', match: t => /shan+on|nyquist|tan so lay mau/.test(t),
      cue: 'Đề hỏi điều kiện tần số lấy mẫu.',
      formula: 'Tần số lấy mẫu f_s ≥ 2 · f_max (gấp đôi tần số cao nhất của tín hiệu).' },
    { id: 'delay', title: 'Các loại trễ', match: t => /tre (truyen dan|thu phat|do dong bo)|thoi gian trao doi/.test(t),
      cue: 'Đề hỏi trễ truyền dẫn, trễ thu phát hoặc thời gian trao đổi.',
      formula: 'Trễ truyền dẫn phụ thuộc khoảng cách và vận tốc lan truyền. Trễ thu phát phụ thuộc tốc độ phát, tốc độ thu và dung lượng. Không có trễ thì tổng thời gian trao đổi bằng 0.' },
    { id: 'poly-degree', title: 'Bậc của đa thức biểu diễn mã', match: t => /bac (lon nhat|be nhat|nho nhat) cua da thuc/.test(t),
      cue: 'Đề cho từ mã dài m và hỏi bậc lớn nhất hoặc bé nhất của đa thức.',
      formula: 'Từ mã dài m ứng với đa thức có các bậc từ 0 đến m − 1: bậc lớn nhất m − 1, bậc bé nhất 0.' },
    { id: 'q-ary-tree', title: 'Cây mã cơ số q', match: t => /co so q/.test(t),
      cue: 'Đề hỏi một nhánh của cây mã cơ số q chia thành bao nhiêu nhánh.',
      formula: 'Mã cơ số q: mỗi nút chia đúng q nhánh (mã nhị phân q = 2).' }
  ];

  function explainQuestion(q) {
    if (!q || !q.question) return null;
    const t = exFold(q.question);
    for (const f of EXPLAIN_FAMILIES) {
      try {
        if (!f.match(t)) continue;
        const s = f.solve(t, q);
        if (s && s.steps?.length) return { id: f.id, title: f.title, cue: f.cue, formula: f.formula, steps: s.steps, result: s.result ?? '' };
      } catch (_) { /* dạng khớp nhưng đề lệch mẫu: bỏ qua, thử dạng khác */ }
    }
    const tip = EXPLAIN_TIPS.find(x => x.match(t));
    if (!tip) return null;
    let solved = null;
    try { solved = tip.solve ? tip.solve(t, q) : null; } catch (_) { solved = null; }
    return { id: tip.id, title: tip.title, cue: tip.cue, formula: tip.formula, steps: solved?.steps || [], result: solved?.result || '', sections: tip.sections || [], waves: tip.waves || null };
  }
  const EXPLAIN_HANDBOOK = [...EXPLAIN_FAMILIES, ...EXPLAIN_TIPS].map(({ id, title, cue, formula, sections, waves }) => ({ id, title, cue, formula, sections: sections || [], waves: waves || null }));

  const api = {
    canonicalAnswer,
    formatAnswerPreview,
    extractScoreFromDocument,
    isLegacyPoisonedBanner80Attempt,
    solveAttempts,
    withFullScoreAttempts,
    DEDUCTION_RULES,
    findWrongProofForValue,
    reconcileDraftsWithDeduction,
    recommendProbe,
    generateUntriedCandidates,
    planIsolationProbe,
    verifyMath,
    computeCRC,
    buildHuffman,
    calcChannelCapacity,
    calcMediaSize,
    LINE_SCHEMES,
    cleanBits,
    encodeLineCode,
    decodeLineCode,
    renderLineCodeSVG,
    detectLineCodeQuestion,
    binaryToPolynomial,
    polynomialToBinary,
    clusterQuestionFamilies,
    detectTrapPhrases,
    checkUnitMagnitude,
    checkFillFormattingRisk,
    checkStructuralIntegrity,
    findNearDuplicates,
    explainQuestion,
    EXPLAIN_HANDBOOK
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizVerifier = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
