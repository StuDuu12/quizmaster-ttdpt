/* QuizStudy: Pure study drills, SVG results/analytics visuals, 417-tile Mastery Grid,
   Exam Countdown Planner, Activity Heatmap, Vietnamese TTS, and Classroom Projector Mode.
   Zero external dependencies. MV3 CSP clean. Safe in browser, extension, and Node.js. */
(function (root) {
  'use strict';

  function getCore() {
    if (root.QuizCore) return root.QuizCore;
    if (typeof require === 'function') {
      try { return require('./quiz-core.js'); } catch (_) { return null; }
    }
    return null;
  }

  function getUIPro() {
    if (root.QuizUIPro) return root.QuizUIPro;
    if (typeof require === 'function') {
      try { return require('./ui-pro.js'); } catch (_) { return null; }
    }
    return null;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clean(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function fold(value) {
    const Q = getCore();
    if (Q && typeof Q.fold === 'function') return Q.fold(value);
    return clean(value)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd');
  }

  function keyOf(q) {
    if (!q) return '';
    if (q._key) return q._key;
    const Q = getCore();
    if (Q && typeof Q.keyOf === 'function') return Q.keyOf(q);
    return q.questionId ? `id:${q.questionId}` : `${q.type || 'multiplechoice'}:${fold(q.question)}`;
  }

  function typeOf(q) {
    const Q = getCore();
    if (Q && typeof Q.typeOf === 'function') return Q.typeOf(q || {});
    return String(q?.type || 'multiplechoice').toLowerCase();
  }

  function formatAcademic(text) {
    const UI = getUIPro();
    if (UI && typeof UI.formatAcademicText === 'function') return UI.formatAcademicText(text);
    return escapeHtml(text);
  }

  function formatAns(q, draftOrVal) {
    const val = draftOrVal && typeof draftOrVal === 'object' && draftOrVal.value ? draftOrVal.value : draftOrVal;
    const UI = getUIPro();
    if (UI && typeof UI.formatAnswerValue === 'function') {
      const s = UI.formatAnswerValue(q, val);
      if (s) return s;
    }
    if (typeof val === 'string') return val;
    if (Array.isArray(val?.choices) && val.choices.length) return val.choices.join(' | ');
    if (Array.isArray(val?.blanks) && val.blanks.length) return val.blanks.join(' | ');
    if (Array.isArray(val?.order) && val.order.length) return val.order.join(' -> ');
    if (Array.isArray(val?.pairs) && val.pairs.length) {
      const colA = q?.matchData?.colA || [];
      const colB = q?.matchData?.colB || [];
      return val.pairs.map(p => {
        const a = p.colA || colA.find(x => String(x.key) === String(p.a))?.text || p.a;
        const b = p.colB || colB.find(x => String(x.key) === String(p.b))?.text || p.b;
        return `${a} -> ${b}`;
      }).join('; ');
    }
    return clean(q?.answer || '');
  }

  function resolveDraft(q, drafts = {}) {
    const k = keyOf(q);
    const d = drafts && drafts[k];
    if (d && !d.deleted) return d;
    if (q?.answer && q.answerStatus === 'verified') {
      return { value: null, text: q.answer, locked: true, by: 'server', virtual: true };
    }
    return null;
  }

  function hasDom() {
    return typeof document !== 'undefined' && !!document.body;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo));
  }

  /* =========================================================================
     1. RESULTS & ANALYTICS SVG VISUALS
     ========================================================================= */

  /**
   * Renders a crisp SVG donut ring with an explicit passPct (default 80%) threshold tick mark.
   */
  function renderPassDonutSVG(pct, passPct = 80, opts = {}) {
    const safePct = clamp(Number(pct), 0, 100);
    const safePass = clamp(Number(passPct), 1, 100);
    const size = Math.max(96, Number(opts.size) || 148);
    const cx = 70;
    const cy = 70;
    const r = 52;
    const strokeW = 12;
    const circ = 2 * Math.PI * r;
    const dashOffset = circ * (1 - safePct / 100);
    const passed = safePct >= safePass;
    const ringColor = passed ? 'var(--success, #059669)' : 'var(--danger, #E11D48)';

    // Pass threshold tick mark along the circumference (0% starts at 12 o'clock / -90 deg)
    const angleRad = ((safePass / 100) * 360 - 90) * (Math.PI / 180);
    const rIn = r - strokeW / 2 - 4;
    const rOut = r + strokeW / 2 + 4;
    const tx1 = cx + rIn * Math.cos(angleRad);
    const ty1 = cy + rIn * Math.sin(angleRad);
    const tx2 = cx + rOut * Math.cos(angleRad);
    const ty2 = cy + rOut * Math.sin(angleRad);
    const dashOffsetPct = (100 - safePct).toFixed(2);
    const statusLabel = passed ? `Đạt (>= ${safePass}%)` : `Chưa đạt (${safePass}%)`;

    return `<svg class="qm-donut-svg" viewBox="0 0 140 140" width="${size}" height="${size}" role="img" aria-label="Tỷ lệ đúng ${Math.round(safePct)}%, mốc đạt ${safePass}%">` +
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--bg-subtle, #F1F5F9)" stroke-width="${strokeW}"/>` +
      `<circle class="qm-donut-arc" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${ringColor}" stroke-width="${strokeW}" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${dashOffsetPct}" style="--qm-dash-target:${dashOffsetPct}" transform="rotate(-90 ${cx} ${cy})"/>` +
      `<line class="qm-donut-threshold" x1="${tx1.toFixed(2)}" y1="${ty1.toFixed(2)}" x2="${tx2.toFixed(2)}" y2="${ty2.toFixed(2)}" stroke="var(--text-main, #0F172A)" stroke-width="2.5" stroke-linecap="round"><title>Mốc đạt ${safePass}%</title></line>` +
      `<text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="24" font-weight="700" font-family="var(--font-mono, ui-monospace, monospace)" fill="var(--text-main, #0F172A)">${Math.round(safePct)}%</text>` +
      `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="10.5" font-weight="600" font-family="var(--font-body, sans-serif)" fill="${ringColor}">${escapeHtml(statusLabel)}</text>` +
      `</svg>`;
  }

  /**
   * Renders an SVG score trend sparkline with a dashed passPct (80%) threshold line.
   */
  function renderSparklineSVG(scores = [], passPct = 80, opts = {}) {
    const w = Math.max(180, Number(opts.width) || 320);
    const h = Math.max(64, Number(opts.height) || 96);
    const padL = 28;
    const padR = 12;
    const padT = 12;
    const padB = 18;
    const safePass = clamp(Number(passPct), 0, 100);
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yOf = val => padT + plotH * (1 - clamp(val, 0, 100) / 100);

    const pts = (Array.isArray(scores) ? scores : [])
      .map((s, idx) => {
        if (typeof s === 'number') return { val: clamp(s, 0, 100), label: `Lượt ${idx + 1}` };
        if (s && typeof s === 'object' && Number.isFinite(Number(s.scorePct ?? s.val))) {
          return { val: clamp(Number(s.scorePct ?? s.val), 0, 100), label: s.label || `Lượt ${idx + 1}` };
        }
        return null;
      })
      .filter(Boolean);

    const passY = yOf(safePass);
    const parts = [
      `<line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--border-color, #E2E8F0)" stroke-width="1"/>`,
      `<line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border-color, #E2E8F0)" stroke-width="1"/>`,
      `<line class="qm-spark-threshold" x1="${padL}" y1="${passY.toFixed(1)}" x2="${w - padR}" y2="${passY.toFixed(1)}" stroke="var(--success, #059669)" stroke-width="1.25" stroke-dasharray="4 3"/>`,
      `<text x="${padL - 4}" y="${(passY + 3).toFixed(1)}" text-anchor="end" font-size="9.5" font-family="var(--font-mono, monospace)" fill="var(--success, #059669)">${safePass}%</text>`,
      `<text x="${padL - 4}" y="${padT + plotH + 3}" text-anchor="end" font-size="9" font-family="var(--font-mono, monospace)" fill="var(--text-dim, #64748B)">0%</text>`
    ];

    if (!pts.length) {
      parts.push(`<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + plotH / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" fill="var(--text-dim, #64748B)">Chưa có lịch sử lượt thi</text>`);
      return `<svg class="qm-sparkline-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Biểu đồ xu hướng điểm">${parts.join('')}</svg>`;
    }

    const coords = pts.map((p, i) => {
      const x = pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW;
      const y = yOf(p.val);
      return { x, y, val: p.val, label: p.label };
    });

    if (coords.length > 1) {
      const lineStr = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const areaStr = `${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ${lineStr} ${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)}`;
      parts.push(`<polygon class="qm-spark-area" points="${areaStr}" fill="var(--primary-soft, rgba(37,99,235,0.12))"/>`);
      parts.push(`<polyline class="qm-spark-path" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0" points="${lineStr}" fill="none" stroke="var(--primary, #2563EB)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
    }

    for (const c of coords) {
      const col = c.val >= safePass ? 'var(--success, #059669)' : 'var(--danger, #E11D48)';
      parts.push(`<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" fill="${col}" stroke="var(--bg-card, #FFFFFF)" stroke-width="1.5"><title>${escapeHtml(c.label)}: ${Math.round(c.val)}%</title></circle>`);
    }

    return `<svg class="qm-sparkline-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Biểu đồ xu hướng ${pts.length} lượt thi">${parts.join('')}</svg>`;
  }

  /**
   * Renders horizontal accuracy breakdown bars for topics or question types.
   */
  function renderBreakdownBarsHTML(items = [], opts = {}) {
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    const passPct = clamp(Number(opts.passPct ?? 80), 0, 100);
    if (!list.length) {
      return '<p class="qm-empty-note">Chưa có dữ liệu phân tích chi tiết.</p>';
    }
    const rows = list.map(it => {
      const total = Math.max(0, Number(it.total) || 0);
      const correct = Math.max(0, Number(it.correct) || 0);
      const pct = Number.isFinite(Number(it.pct))
        ? clamp(Number(it.pct), 0, 100)
        : (total > 0 ? Math.round((correct / total) * 100) : 0);
      const cls = pct >= passPct ? 'is-pass' : pct >= 50 ? 'is-warn' : 'is-fail';
      const frac = total > 0 ? `${correct}/${total}` : `${Math.round(pct)}%`;
      return `
        <div class="qm-breakdown-row">
          <div class="qm-breakdown-head">
            <span class="qm-breakdown-label">${escapeHtml(it.label || 'Chưa rõ')}</span>
            <span class="qm-breakdown-val qm-mono">${escapeHtml(frac)} (${Math.round(pct)}%)</span>
          </div>
          <div class="qm-breakdown-track">
            <span class="qm-breakdown-fill ${cls} qm-ana-bar-grow" style="width:${pct.toFixed(1)}%"></span>
          </div>
        </div>
      `;
    }).join('');
    return `<div class="qm-breakdown-list">${rows}</div>`;
  }

  function computeReadinessScore(stats) {
    if (!stats || !stats.total) {
      return { score: 0, coverageScore: 0, lockedScore: 0, agreementScore: 0, label: 'Chưa có dữ liệu' };
    }
    const lockedScore = clamp(Number(stats.states?.lockedPct ?? stats.verification?.verifiedOrLockedPct ?? 0), 0, 100);
    const coverageScore = stats.knownPoolSummary?.coveragePct != null
      ? clamp(Number(stats.knownPoolSummary.coveragePct), 0, 100)
      : 100;
    const agreementScore = stats.verification?.dualAiAgreementPct != null
      ? clamp(Number(stats.verification.dualAiAgreementPct), 0, 100)
      : lockedScore;

    const score = Math.round(lockedScore * 0.5 + coverageScore * 0.3 + agreementScore * 0.2);
    const label = score >= 85 ? 'Sẵn sàng thi' : score >= 65 ? 'Khá vững' : score >= 40 ? 'Đang hoàn thiện' : 'Cần bổ sung';
    return { score, coverageScore, lockedScore, agreementScore, label };
  }

  /**
   * Renders Analytics Dashboard Visuals: 3-topic stacked SVG bars + Readiness Gauge + Weak-Spot Heatmap.
   */
  function renderAnalyticsDashboardSVG(stats = {}) {
    const topics = Array.isArray(stats?.topics) ? stats.topics : [];
    const readiness = computeReadinessScore(stats);

    // 1. Stacked Topic SVG Bar Chart
    const barW = 460;
    const rowH = 38;
    const svgH = Math.max(60, topics.length * rowH + 26);
    const labelW = 148;
    const chartW = barW - labelW - 54;
    const maxScale = Math.max(1, ...topics.map(t => Math.max(t.collected || 0, t.poolSize || 0)));

    const barParts = topics.map((t, i) => {
      const y = 8 + i * rowH;
      const denom = t.poolSize || maxScale;
      const wLocked = ((t.locked || 0) / denom) * chartW;
      const wDraft = ((t.draft || 0) / denom) * chartW;
      const wNone = ((t.none || 0) / denom) * chartW;
      const nameShort = String(t.name || `Chủ đề ${i + 1}`).slice(0, 22);
      const ratioTxt = t.poolSize ? `${t.collected}/${t.poolSize}` : `${t.collected}`;
      return [
        `<text x="${labelW - 8}" y="${y + 15}" text-anchor="end" font-size="11" font-weight="600" fill="var(--text-main, #0F172A)">${escapeHtml(nameShort)}</text>`,
        `<rect x="${labelW}" y="${y + 4}" width="${chartW}" height="14" rx="4" fill="var(--bg-subtle, #F1F5F9)"/>`,
        wLocked > 0 ? `<rect class="qm-ana-bar-grow" x="${labelW}" y="${y + 4}" width="${Math.min(chartW, wLocked).toFixed(1)}" height="14" rx="3" fill="var(--success, #059669)"><title>Đã chốt: ${t.locked}</title></rect>` : '',
        wDraft > 0 ? `<rect class="qm-ana-bar-grow" x="${(labelW + Math.min(chartW, wLocked)).toFixed(1)}" y="${y + 4}" width="${Math.min(chartW - wLocked, wDraft).toFixed(1)}" height="14" fill="var(--warning, #D97706)"><title>Đáp án tạm: ${t.draft}</title></rect>` : '',
        wNone > 0 ? `<rect class="qm-ana-bar-grow" x="${(labelW + Math.min(chartW, wLocked + wDraft)).toFixed(1)}" y="${y + 4}" width="${Math.min(Math.max(0, chartW - wLocked - wDraft), wNone).toFixed(1)}" height="14" fill="var(--border-strong, #CBD5E1)"><title>Chưa có đáp án: ${t.none}</title></rect>` : '',
        `<text x="${labelW + chartW + 6}" y="${y + 15}" font-size="10.5" font-family="var(--font-mono, monospace)" fill="var(--text-muted, #475569)">${escapeHtml(ratioTxt)}</text>`
      ].join('');
    }).join('');

    const stackedSvg = `<svg class="qm-ana-stacked-svg" viewBox="0 0 ${barW} ${svgH}" width="100%" role="img" aria-label="Biểu đồ cột chồng tiến độ theo chủ đề">${barParts || '<text x="12" y="28" font-size="12" fill="var(--text-dim, #64748B)">Chưa có chủ đề</text>'}</svg>`;

    // 2. Semi-Circle Readiness Gauge SVG
    const gR = 54;
    const gCx = 80;
    const gCy = 72;
    const semiCirc = Math.PI * gR;
    const fillLen = semiCirc * (readiness.score / 100);
    const gaugeDashTarget = (100 - readiness.score).toFixed(2);
    const gaugeColor = readiness.score >= 80 ? 'var(--success, #059669)' : readiness.score >= 55 ? 'var(--primary, #2563EB)' : 'var(--warning, #D97706)';
    const gaugeSvg = `<svg class="qm-readiness-gauge-svg" viewBox="0 0 160 98" width="160" height="98" role="img" aria-label="Chỉ số sẵn sàng ${readiness.score}%">` +
      `<path d="M ${gCx - gR} ${gCy} A ${gR} ${gR} 0 0 1 ${gCx + gR} ${gCy}" fill="none" stroke="var(--bg-subtle, #F1F5F9)" stroke-width="12" stroke-linecap="round"/>` +
      `<path class="qm-gauge-arc" d="M ${gCx - gR} ${gCy} A ${gR} ${gR} 0 0 1 ${gCx + gR} ${gCy}" fill="none" stroke="${gaugeColor}" stroke-width="12" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${gaugeDashTarget}" style="--qm-dash-target:${gaugeDashTarget}"/>` +
      `<text x="${gCx}" y="${gCy - 8}" text-anchor="middle" font-size="22" font-weight="700" font-family="var(--font-mono, monospace)" fill="var(--text-main, #0F172A)">${readiness.score}%</text>` +
      `<text x="${gCx}" y="${gCy + 14}" text-anchor="middle" font-size="11" font-weight="600" fill="${gaugeColor}">${escapeHtml(readiness.label)}</text>` +
      `</svg>`;

    // 3. Weak-Spot Heatmap (Topic x Risk Metrics)
    const heatRows = topics.map(t => {
      const col = Math.max(1, t.collected || 0);
      const unlockedRate = Math.round(((col - (t.locked || 0)) / col) * 100);
      const disputedRate = Math.round(((t.disputed || 0) / col) * 100);
      const missingRate = t.poolSize ? Math.round((Math.max(0, t.poolSize - (t.collected || 0)) / t.poolSize) * 100) : 0;
      const lvl = pct => (pct >= 50 ? 3 : pct >= 25 ? 2 : pct > 0 ? 1 : 0);
      return `
        <div class="qm-heat-row">
          <span class="qm-heat-topic">${escapeHtml(t.name)}</span>
          <span class="qm-heat-cell is-lvl-${lvl(unlockedRate)}" title="Chưa chốt: ${unlockedRate}%">${unlockedRate}%</span>
          <span class="qm-heat-cell is-lvl-${lvl(disputedRate)}" title="Nghi sai / Cần kiểm: ${disputedRate}%">${disputedRate}%</span>
          <span class="qm-heat-cell is-lvl-${lvl(missingRate)}" title="Thiếu so với nguồn: ${missingRate}%">${t.poolSize ? missingRate + '%' : '-'}</span>
        </div>
      `;
    }).join('');

    return `
      <div class="qm-ana-visuals">
        <div class="qm-ana-vis-card qm-ana-vis-bars">
          <h5>Tiến độ chốt theo chủ đề</h5>
          ${stackedSvg}
        </div>
        <div class="qm-ana-vis-card qm-ana-vis-gauge">
          <h5>Chỉ số sẵn sàng</h5>
          ${gaugeSvg}
          <div class="qm-ana-gauge-sub qm-mono">Chốt ${readiness.lockedScore}% · Phủ ${readiness.coverageScore}% · AI ${readiness.agreementScore}%</div>
        </div>
        <div class="qm-ana-vis-card qm-ana-vis-heat">
          <h5>Bản đồ điểm yếu (Weak-Spot Heatmap)</h5>
          <div class="qm-weakspot-heatmap">
            <div class="qm-heat-row is-head">
              <span>Chủ đề</span><span>Chưa chốt</span><span>Nghi sai</span><span>Còn thiếu</span>
            </div>
            ${heatRows || '<p class="qm-empty-note">Không có điểm yếu nổi bật.</p>'}
          </div>
        </div>
      </div>
    `;
  }

  /* --- Word-Level Diff & 4-Column Conflict Matrix --- */
  function computeWordDiff(leftStr, rightStr) {
    const a = clean(leftStr).split(/\s+/).filter(Boolean);
    const b = clean(rightStr).split(/\s+/).filter(Boolean);
    if (!a.length && !b.length) return [];
    const m = a.length;
    const n = b.length;
    // LCS DP (capped for huge strings)
    if (m * n > 20000) {
      return [
        ...a.map(t => ({ text: t, kind: 'del' })),
        ...b.map(t => ({ text: t, kind: 'add' }))
      ];
    }
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (fold(a[i]) === fold(b[j])) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    const tokens = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (fold(a[i]) === fold(b[j])) {
        tokens.push({ text: b[j], kind: 'same' });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        tokens.push({ text: a[i], kind: 'del' });
        i++;
      } else {
        tokens.push({ text: b[j], kind: 'add' });
        j++;
      }
    }
    while (i < m) tokens.push({ text: a[i++], kind: 'del' });
    while (j < n) tokens.push({ text: b[j++], kind: 'add' });
    return tokens;
  }

  function renderWordDiffHTML(leftStr, rightStr) {
    const tokens = computeWordDiff(leftStr, rightStr);
    if (!tokens.length) return '<span class="qm-compact-ans-empty">-</span>';
    return tokens.map(t => {
      if (t.kind === 'add') return `<ins class="qm-wdiff-add">${escapeHtml(t.text)}</ins>`;
      if (t.kind === 'del') return `<del class="qm-wdiff-del">${escapeHtml(t.text)}</del>`;
      return escapeHtml(t.text);
    }).join(' ');
  }

  function renderConflictMatrixHTML({ q, draft, critic, mathCheck, deduction } = {}) {
    const effCritic = critic || draft?.verify || null;
    const draftText = formatAns(q, draft) || '(Chưa có)';
    const criticText = effCritic?.suggested
      ? formatAns(q, effCritic.suggested)
      : effCritic?.verdict === 'agree'
        ? draftText
        : '(Chưa có đề xuất)';
    const mathText = mathCheck
      ? `${mathCheck.formula || ''} = ${mathCheck.display || ''}`.trim()
      : '(Không áp dụng)';

    const qKey = keyOf(q);
    const isProvenWrong = draft?.verify?.verdict === 'proven_wrong';
    const provenT = isProvenWrong ? null : (deduction?.provenTrue?.[qKey] || (draft?.provenBy === 'math' ? { reason: draft.proofReason } : null));
    const provenF = deduction?.provenFalse?.[qKey] || [];
    const susp = deduction?.suspicion?.[qKey] || null;
    let dedText = '(Chưa có dữ liệu %)';
    let dedTone = '';
    if (provenT) {
      dedText = `Chứng minh Đúng: ${provenT.reason || 'Hệ %'}`;
      dedTone = 'is-ok';
    } else if (provenF.length) {
      dedText = `Loại trừ Sai: ${provenF.map(w => formatAns(q, w.value)).filter(Boolean).join('; ')}`;
      dedTone = 'is-err';
    } else if (susp && susp.score >= 30) {
      dedText = `Nghi sai ${susp.score}% (${susp.appearances || 1} lượt)`;
      dedTone = 'is-warn';
    }

    const diffTokensHtml = effCritic?.suggested
      ? renderWordDiffHTML(draftText, criticText)
      : mathCheck?.suggestedChoice
        ? renderWordDiffHTML(draftText, mathCheck.suggestedChoice)
        : '';

    const criticTone = !effCritic ? '' : effCritic.verdict === 'agree' ? 'is-ok' : effCritic.verdict === 'disagree' || effCritic.verdict === 'proven_wrong' ? 'is-err' : 'is-warn';
    const mathTone = !mathCheck ? '' : mathCheck.matchesDraft === true ? 'is-ok' : mathCheck.matchesDraft === false ? 'is-err' : 'is-math';

    return `
      <div class="qm-conflict-matrix">
        <div class="qm-cm-grid">
          <div class="qm-cm-col">
            <div class="qm-cm-head">1. Đáp án hiện tại</div>
            <div class="qm-cm-val">${formatAcademic(draftText)}</div>
            <div class="qm-cm-meta">${escapeHtml(draft?.by || '-')} ${draft?.locked ? '(Đã chốt)' : '(Tạm)'}</div>
          </div>
          <div class="qm-cm-col ${criticTone}">
            <div class="qm-cm-head">2. AI Phản biện</div>
            <div class="qm-cm-val">${formatAcademic(criticText)}</div>
            <div class="qm-cm-meta">${escapeHtml(effCritic?.verdict ? `${effCritic.verdict} (${effCritic.confidence || 0}%)` : 'Chưa kiểm')}</div>
          </div>
          <div class="qm-cm-col ${mathTone}">
            <div class="qm-cm-head">3. Công thức toán</div>
            <div class="qm-cm-val">${formatAcademic(mathText)}</div>
            <div class="qm-cm-meta">${mathCheck ? (mathCheck.matchesDraft === true ? 'Khớp công thức' : mathCheck.matchesDraft === false ? 'Lệch công thức' : 'Tham khảo') : 'Lý thuyết'}</div>
          </div>
          <div class="qm-cm-col ${dedTone}">
            <div class="qm-cm-head">4. Suy luận điểm %</div>
            <div class="qm-cm-val">${escapeHtml(dedText)}</div>
            <div class="qm-cm-meta">${provenT ? '100% toán học' : provenF.length ? `${provenF.length} phương án loại` : 'Đang theo dõi'}</div>
          </div>
        </div>
        ${diffTokensHtml ? `<div class="qm-cm-word-diff"><span class="qm-cm-diff-label">Khác biệt từ ngữ:</span> ${diffTokensHtml}</div>` : ''}
      </div>
    `;
  }

  /* =========================================================================
     2. LEARNING SCIENCE MODULES
     ========================================================================= */

  /**
   * Renders the 417-Tile Mastery Grid where each clickable tile jumps to a question key.
   */
  function renderMasteryGridHTML(questions = [], cardsMap = {}, drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const counts = { mastered: 0, learning: 0, mistake: 0, draft: 0, unseen: 0 };

    const getCard = k => (cardsMap instanceof Map ? cardsMap.get(k) : cardsMap?.[k]) || null;

    const tiles = list.map((q, idx) => {
      const k = keyOf(q);
      const card = getCard(k);
      const d = resolveDraft(q, drafts);
      const disputed = !!(d?.verify && ['disagree', 'proven_wrong', 'uncertain'].includes(d.verify.verdict));

      let status;
      if (disputed || (card && ((card.lapses || 0) > 0 || (Number.isFinite(card.ease) && card.ease <= 2.1)))) {
        status = 'mistake';
      } else if (card && (card.reps || 0) >= 2 && (card.intervalDays || 0) >= 6) {
        status = 'mastered';
      } else if (d?.locked || (card && (card.reps || 0) >= 1)) {
        status = 'learning';
      } else if (d) {
        status = 'draft';
      } else {
        status = 'unseen';
      }
      counts[status]++;
      const tip = `Câu ${idx + 1}${q.questionId ? ' #' + q.questionId : ''}: ${String(q.question || '').slice(0, 72)}`;
      return `<button type="button" class="qm-mastery-tile is-${status}" data-jump-key="${escapeHtml(k)}" data-tile-idx="${idx}" data-tile-status="${status}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"></button>`;
    }).join('');

    return `
      <div class="qm-mastery-wrap">
        <div class="qm-mastery-legend">
          <span class="qm-ml-item"><i class="qm-mastery-dot is-mastered"></i>Thuộc vững <b class="qm-mono">${counts.mastered}</b></span>
          <span class="qm-ml-item"><i class="qm-mastery-dot is-learning"></i>Đã chốt / Đang học <b class="qm-mono">${counts.learning}</b></span>
          <span class="qm-ml-item"><i class="qm-mastery-dot is-mistake"></i>Hay sai / Nghi sai <b class="qm-mono">${counts.mistake}</b></span>
          <span class="qm-ml-item"><i class="qm-mastery-dot is-draft"></i>Đáp án tạm <b class="qm-mono">${counts.draft}</b></span>
          <span class="qm-ml-item"><i class="qm-mastery-dot is-unseen"></i>Chưa giải <b class="qm-mono">${counts.unseen}</b></span>
          <span class="qm-ml-total qm-mono">${list.length} câu</span>
        </div>
        <div class="qm-mastery-grid" role="grid" aria-label="Bản đồ làm chủ ${list.length} câu hỏi">${tiles || '<p class="qm-empty-note">Chưa có câu hỏi nào.</p>'}</div>
      </div>
    `;
  }

  const MASTERY_STATUS_LABELS = {
    mastered: 'Thuộc vững',
    learning: 'Đã chốt / Đang học',
    mistake: 'Hay sai / Nghi sai',
    draft: 'Đáp án tạm',
    unseen: 'Chưa giải'
  };

  const masteryTooltipBindings = typeof WeakMap === 'function' ? new WeakMap() : null;

  /**
   * Binds ONE shared floating tooltip DOM node to a 417-tile Mastery Grid using
   * a single delegated listener (zero per-tile tooltip nodes, strict cleanup on destroy).
   */
  function bindMasteryGridTooltip(gridEl, lookupFn) {
    if (!gridEl || typeof gridEl.addEventListener !== 'function') {
      return { hide() {}, destroy() {}, getTooltipEl: () => null };
    }
    if (masteryTooltipBindings && masteryTooltipBindings.has(gridEl)) {
      try { masteryTooltipBindings.get(gridEl).destroy(); } catch (_) {}
    }

    const doc = gridEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!doc || !doc.body) {
      return { hide() {}, destroy() {}, getTooltipEl: () => null };
    }

    let tipEl = null;
    let activeTile = null;
    let destroyed = false;

    function ensureTipEl() {
      if (tipEl && tipEl.parentNode) return tipEl;
      tipEl = doc.createElement('div');
      tipEl.className = 'qm-mastery-tooltip';
      tipEl.setAttribute('role', 'tooltip');
      tipEl.hidden = true;
      doc.body.appendChild(tipEl);
      return tipEl;
    }

    function positionTip(tile) {
      if (!tipEl || !tile || typeof tile.getBoundingClientRect !== 'function') return;
      const r = tile.getBoundingClientRect();
      const vw = win?.innerWidth || 1024;
      const tipW = tipEl.offsetWidth || 240;
      const tipH = tipEl.offsetHeight || 52;
      let left = r.left + r.width / 2 - tipW / 2;
      left = Math.max(8, Math.min(vw - tipW - 8, left));
      let top = r.top - tipH - 10;
      let place = 'top';
      if (top < 8) {
        top = r.bottom + 10;
        place = 'bottom';
      }
      tipEl.dataset.place = place;
      tipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    }

    function showForTile(tile) {
      if (destroyed || !tile) return;
      activeTile = tile;
      // Suppress overlapping native browser tooltip while custom tooltip is active
      if (tile.getAttribute && tile.getAttribute('title')) {
        tile.dataset.tileTip = tile.getAttribute('title');
        tile.removeAttribute('title');
      }

      const key = tile.dataset?.jumpKey || '';
      const idx = Number(tile.dataset?.tileIdx) || 0;
      const status = tile.dataset?.tileStatus || '';
      const statusFallback = MASTERY_STATUS_LABELS[status] || '';
      const fallbackText = tile.dataset?.tileTip || tile.getAttribute?.('aria-label') || `Câu ${idx + 1}`;

      let data = null;
      if (typeof lookupFn === 'function') {
        try { data = lookupFn(key, idx, tile); } catch (_) { data = null; }
      }

      const el = ensureTipEl();
      if (typeof data === 'string') {
        el.innerHTML = `<div class="qm-mt-title">${escapeHtml(data || fallbackText)}</div>` +
          (statusFallback ? `<div class="qm-mt-meta"><span class="qm-mastery-dot is-${escapeHtml(status)}"></span>${escapeHtml(statusFallback)}</div>` : '');
      } else if (data && typeof data === 'object') {
        const title = data.title || fallbackText;
        const subtitle = data.subtitle || '';
        const statusLabel = data.statusLabel || statusFallback;
        const badge = data.badge || '';
        el.innerHTML =
          `<div class="qm-mt-head"><span class="qm-mt-title">${escapeHtml(title)}</span>${badge ? `<span class="qm-mt-badge qm-mono">${escapeHtml(badge)}</span>` : ''}</div>` +
          (subtitle ? `<div class="qm-mt-sub">${escapeHtml(subtitle)}</div>` : '') +
          (statusLabel ? `<div class="qm-mt-meta"><span class="qm-mastery-dot is-${escapeHtml(status || data.status || 'unseen')}"></span>${escapeHtml(statusLabel)}</div>` : '');
      } else {
        el.innerHTML = `<div class="qm-mt-title">${escapeHtml(fallbackText)}</div>` +
          (statusFallback ? `<div class="qm-mt-meta"><span class="qm-mastery-dot is-${escapeHtml(status)}"></span>${escapeHtml(statusFallback)}</div>` : '');
      }

      el.hidden = false;
      el.classList.add('is-visible');
      positionTip(tile);
    }

    function hide() {
      activeTile = null;
      if (!tipEl) return;
      tipEl.classList.remove('is-visible');
      tipEl.hidden = true;
    }

    function findTile(target) {
      if (!target || typeof target.closest !== 'function') return null;
      const tile = target.closest('.qm-mastery-tile');
      return tile && (typeof gridEl.contains !== 'function' || gridEl.contains(tile)) ? tile : null;
    }

    function onEnter(e) {
      const tile = findTile(e.target);
      if (!tile || tile === activeTile) return;
      showForTile(tile);
    }

    function onLeave(e) {
      if (!activeTile) return;
      const next = findTile(e.relatedTarget);
      if (next === activeTile) return;
      if (next) showForTile(next);
      else hide();
    }

    gridEl.addEventListener('mouseover', onEnter);
    gridEl.addEventListener('mouseout', onLeave);
    gridEl.addEventListener('focusin', onEnter);
    gridEl.addEventListener('focusout', onLeave);
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('scroll', hide, { passive: true, capture: true });
      win.addEventListener('resize', hide, { passive: true });
    }

    const handle = {
      hide,
      getTooltipEl: () => tipEl,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        gridEl.removeEventListener('mouseover', onEnter);
        gridEl.removeEventListener('mouseout', onLeave);
        gridEl.removeEventListener('focusin', onEnter);
        gridEl.removeEventListener('focusout', onLeave);
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('scroll', hide, { capture: true });
          win.removeEventListener('resize', hide);
        }
        if (tipEl) {
          tipEl.remove();
          tipEl = null;
        }
        activeTile = null;
        if (masteryTooltipBindings) masteryTooltipBindings.delete(gridEl);
      }
    };

    if (masteryTooltipBindings) masteryTooltipBindings.set(gridEl, handle);
    return handle;
  }

  /**
   * Computes daily lock & FSRS review targets until examDateIso.
   */
  function computeCountdownPlan({ examDateIso, totalQuestions = 0, lockedCount = 0, dueCount = 0, masteredCount = 0, nowMs = Date.now() } = {}) {
    const total = Math.max(0, Math.floor(Number(totalQuestions) || 0));
    const locked = Math.max(0, Math.min(total, Math.floor(Number(lockedCount) || 0)));
    const due = Math.max(0, Math.floor(Number(dueCount) || 0));
    const mastered = Math.max(0, Math.min(total, Math.floor(Number(masteredCount) || 0)));

    const examTs = examDateIso ? Date.parse(examDateIso) : NaN;
    const rawDays = Number.isFinite(examTs) ? Math.ceil((examTs - nowMs) / 86400000) : 7;
    const daysLeft = Math.max(0, rawDays);
    const effectiveDays = Math.max(1, daysLeft);

    const remainingToLock = Math.max(0, total - locked);
    const remainingToMaster = Math.max(0, total - mastered);
    const dailyLockTarget = Math.ceil(remainingToLock / effectiveDays);
    const dailyReviewTarget = Math.max(
      Math.ceil(due / Math.min(effectiveDays, 3)),
      Math.ceil(remainingToMaster / effectiveDays)
    );

    const totalDailyLoad = dailyLockTarget + dailyReviewTarget;
    let pace;
    if (daysLeft === 0) pace = 'exam-day';
    else if (totalDailyLoad <= 25) pace = 'on-track';
    else if (totalDailyLoad <= 60) pace = 'moderate';
    else pace = 'intensive';

    const summary = daysLeft === 0
      ? `Hôm nay là ngày thi: tập trung ôn ${due} thẻ đến hạn và Sổ tay câu hay sai.`
      : `Còn ${daysLeft} ngày: mục tiêu mỗi ngày chốt ${dailyLockTarget} câu và ôn FSRS ${dailyReviewTarget} thẻ.`;

    return {
      examDateIso: examDateIso || null,
      daysLeft,
      effectiveDays,
      totalQuestions: total,
      lockedCount: locked,
      remainingToLock,
      dueCount: due,
      dailyLockTarget,
      dailyReviewTarget,
      totalDailyLoad,
      pace,
      summary
    };
  }

  /* --- Flashcard Flip Session --- */
  function createFlashcardSession(questions = [], drafts = {}, opts = {}) {
    const list = (Array.isArray(questions) ? questions : []).filter(Boolean).map((q, i) => {
      const d = resolveDraft(q, drafts);
      const answerText = formatAns(q, d) || '(Chưa có đáp án)';
      const topic = opts.topicName ? opts.topicName(q) : (q.learningBit || 'Ôn tập');
      return {
        key: keyOf(q),
        index: i,
        q,
        type: typeOf(q),
        topic,
        answerText,
        citation: d?.verify?.citation || '',
        reason: d?.proofReason || d?.verify?.reason || '',
        locked: !!d?.locked
      };
    });

    let index = 0;
    let flipped = false;
    const stats = { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 };

    function current() {
      return list[index] || null;
    }

    function flip(force) {
      flipped = force !== undefined ? !!force : !flipped;
      return flipped;
    }

    function goTo(i) {
      if (!list.length) return null;
      index = clamp(i, 0, list.length - 1);
      flipped = false;
      return current();
    }

    function next() {
      if (!list.length) return null;
      if (index < list.length - 1) index++;
      flipped = false;
      return current();
    }

    function prev() {
      if (!list.length) return null;
      if (index > 0) index--;
      flipped = false;
      return current();
    }

    function rate(quality) {
      const qVal = clamp(Math.round(Number(quality) || 3), 1, 4);
      const item = current();
      if (!item) return null;
      stats.reviewed++;
      if (qVal === 1) stats.again++;
      else if (qVal === 2) stats.hard++;
      else if (qVal === 3) stats.good++;
      else stats.easy++;
      const atEnd = index >= list.length - 1;
      if (!atEnd) index++;
      flipped = false;
      return { item, quality: qVal, advanced: !atEnd, done: atEnd, stats: { ...stats } };
    }

    return {
      get size() { return list.length; },
      getIndex: () => index,
      isFlipped: () => flipped,
      current,
      flip,
      goTo,
      next,
      prev,
      rate,
      getStats: () => ({ ...stats, index, total: list.length })
    };
  }

  function renderFlashcardHTML(item, flipped = false) {
    if (!item || !item.q) {
      return '<div class="kho-empty-card"><h3>Chưa có thẻ ghi nhớ</h3><p>Hãy chọn chủ đề hoặc bật danh sách câu đã có đáp án.</p></div>';
    }
    const q = item.q;
    const optsHtml = typeOf(q) === 'multiplechoice' && Array.isArray(q.options) && q.options.length
      ? `<ul class="qm-fc-opts">${q.options.map((o, i) => `<li><span class="kho-opt-key">${i + 1}</span><span>${formatAcademic(o)}</span></li>`).join('')}</ul>`
      : '';

    return `
      <div class="qm-flashcard${flipped ? ' is-flipped' : ''}" data-fc-key="${escapeHtml(item.key)}">
        <div class="qm-fc-head">
          <span class="q-type-badge">${escapeHtml(item.topic || 'Thẻ ghi nhớ')}</span>
          <span class="qm-mono">${flipped ? 'Mặt sau (Đáp án)' : 'Mặt trước (Câu hỏi)'}</span>
        </div>
        <div class="qm-fc-stage qm-fc-surface" data-fc-flip role="button" tabindex="0" aria-pressed="${flipped}">
          <div class="qm-fc-inner">
            <div class="qm-fc-face qm-fc-front" aria-hidden="${flipped}">
              <span class="qm-fc-gleam" aria-hidden="true"></span>
              <div class="qm-fc-q">${formatAcademic(q.question || '')}</div>
              ${optsHtml}
              <p class="qm-fc-hint">Bấm thẻ hoặc nhấn Space để lật xem đáp án</p>
            </div>
            <div class="qm-fc-face qm-fc-back" aria-hidden="${!flipped}">
              <span class="qm-fc-gleam" aria-hidden="true"></span>
              <div class="qm-fc-ans-label">Đáp án chuẩn</div>
              <div class="qm-fc-ans">${formatAcademic(item.answerText || '')}</div>
              ${item.reason ? `<p class="qm-fc-reason">${formatAcademic(item.reason)}</p>` : ''}
              ${item.citation ? `<span class="kho-verify-cite">${escapeHtml(item.citation)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="qm-fc-footer">
          <button type="button" class="btn btn-outline" data-fc-flip>${flipped ? 'Xem câu hỏi' : 'Lật xem đáp án (Space)'}</button>
          <div class="qm-fsrs-actions">
            <button type="button" class="btn btn-outline qm-fsrs-btn is-again" data-fc-rate="1">1. Quên</button>
            <button type="button" class="btn btn-outline qm-fsrs-btn is-hard" data-fc-rate="2">2. Khó</button>
            <button type="button" class="btn btn-outline qm-fsrs-btn is-good" data-fc-rate="3">3. Tốt</button>
            <button type="button" class="btn btn-outline qm-fsrs-btn is-easy" data-fc-rate="4">4. Dễ</button>
          </div>
        </div>
      </div>
    `;
  }

  /* --- Cloze Typing Drill --- */
  function normalizeClozeAnswer(str) {
    return fold(str).replace(/,/g, '.').replace(/\s+/g, ' ').trim();
  }

  function createClozeDrill(questions = [], drafts = {}, opts = {}) {
    const items = [];
    for (const q of (Array.isArray(questions) ? questions : [])) {
      if (!q?.question) continue;
      const d = resolveDraft(q, drafts);
      const t = typeOf(q);
      let expected = '';
      let prompt = q.question;

      if (t === 'fill') {
        expected = d?.value?.blanks?.[0] || clean(q.answer);
      } else if (opts.includeShortMC !== false && t === 'multiplechoice') {
        const ans = formatAns(q, d);
        if (ans && ans.length >= 2 && ans.length <= 48 && !ans.includes('|')) {
          expected = ans;
        }
      }
      if (!expected) continue;
      if (!prompt.includes('___') && !prompt.includes('...')) {
        prompt = `${prompt} [_____]`;
      }
      items.push({ key: keyOf(q), q, prompt, expected });
    }

    let index = 0;
    const results = new Map();

    function current() {
      return items[index] || null;
    }

    function check(userInput) {
      const item = current();
      if (!item) return null;
      const given = clean(userInput);
      const ok = normalizeClozeAnswer(given) === normalizeClozeAnswer(item.expected);
      results.set(index, { correct: ok, given, expected: item.expected });
      return { correct: ok, given, expected: item.expected, index };
    }

    function next() {
      if (index < items.length - 1) index++;
      return current();
    }

    function prev() {
      if (index > 0) index--;
      return current();
    }

    function getStats() {
      let correct = 0;
      let wrong = 0;
      for (const r of results.values()) {
        if (r.correct) correct++;
        else wrong++;
      }
      const answered = correct + wrong;
      return {
        index,
        total: items.length,
        answered,
        correct,
        wrong,
        accuracyPct: answered > 0 ? Math.round((correct / answered) * 100) : 0,
        done: items.length > 0 && answered >= items.length
      };
    }

    return {
      get size() { return items.length; },
      current,
      check,
      next,
      prev,
      goTo(i) { if (items.length) index = clamp(i, 0, items.length - 1); return current(); },
      getStats
    };
  }

  /* --- Match Sprint Drill --- */
  function shuffleWithRng(arr, rng = Math.random) {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function createMatchSprint(questions = [], drafts = {}, opts = {}) {
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const pairSize = Math.max(2, Math.min(8, Number(opts.pairCount) || 5));
    const allPairs = [];

    for (const q of (Array.isArray(questions) ? questions : [])) {
      if (typeOf(q) !== 'match' || !q.matchData) continue;
      const d = resolveDraft(q, drafts);
      const colA = q.matchData.colA || [];
      const colB = q.matchData.colB || [];
      const srcPairs = (d?.value?.pairs?.length ? d.value.pairs : q.matchData.pairs || []);
      for (const p of srcPairs) {
        const textA = p.colA || colA.find(x => String(x.key) === String(p.a ?? p.letter))?.text || '';
        const textB = p.colB || colB.find(x => String(x.key) === String(p.b ?? p.num))?.text || '';
        if (clean(textA) && clean(textB)) {
          allPairs.push({ id: `p${allPairs.length}`, left: clean(textA), right: clean(textB), questionKey: keyOf(q) });
        }
      }
    }

    const rounds = [];
    const shuffledAll = shuffleWithRng(allPairs, rng);
    for (let i = 0; i < shuffledAll.length; i += pairSize) {
      const slice = shuffledAll.slice(i, i + pairSize);
      if (slice.length >= 2) rounds.push(slice);
    }

    let roundIdx = 0;
    let startedAt = Date.now();
    let matchedIds = new Set();
    let mistakes = 0;
    let totalMatched = 0;
    let leftList = [];
    let rightList = [];

    function loadRound(idx) {
      roundIdx = rounds.length ? clamp(idx, 0, rounds.length - 1) : 0;
      const slice = rounds[roundIdx] || [];
      matchedIds = new Set();
      leftList = shuffleWithRng(slice.map(p => ({ id: p.id, text: p.left })), rng);
      rightList = shuffleWithRng(slice.map(p => ({ id: p.id, text: p.right })), rng);
      startedAt = Date.now();
    }

    loadRound(0);

    function tryPair(leftId, rightId) {
      if (!rounds.length || matchedIds.has(leftId)) {
        return { matched: false, finished: false, mistakes, matchedCount: matchedIds.size, totalPairs: leftList.length, elapsedMs: Date.now() - startedAt };
      }
      const ok = String(leftId) === String(rightId);
      if (ok) {
        matchedIds.add(leftId);
        totalMatched++;
      } else {
        mistakes++;
      }
      const finished = leftList.length > 0 && matchedIds.size === leftList.length;
      return {
        matched: ok,
        finished,
        mistakes,
        matchedCount: matchedIds.size,
        totalPairs: leftList.length,
        elapsedMs: Date.now() - startedAt
      };
    }

    return {
      get totalRounds() { return rounds.length; },
      getRound: () => ({
        roundIndex: roundIdx,
        totalRounds: rounds.length,
        left: leftList.map(x => ({ ...x, matched: matchedIds.has(x.id) })),
        right: rightList.map(x => ({ ...x, matched: matchedIds.has(x.id) })),
        matchedCount: matchedIds.size,
        totalPairs: leftList.length,
        mistakes
      }),
      tryPair,
      nextRound() {
        if (roundIdx < rounds.length - 1) loadRound(roundIdx + 1);
        return this.getRound();
      },
      getStats: () => ({ roundIndex: roundIdx, totalRounds: rounds.length, totalMatched, mistakes, elapsedMs: Date.now() - startedAt })
    };
  }

  /* --- 30-Day Activity Heatmap & Daily Goal Ring --- */
  function toDateKey(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function renderActivityHeatmapSVG(activityMap = {}, days = 30, opts = {}) {
    const countDays = Math.max(7, Math.min(90, Math.round(Number(days) || 30)));
    const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const lookup = new Map();

    if (Array.isArray(activityMap)) {
      for (const row of activityMap) {
        if (row?.date) lookup.set(String(row.date).slice(0, 10), Number(row.count) || 0);
      }
    } else if (activityMap && typeof activityMap === 'object') {
      for (const [k, v] of Object.entries(activityMap)) {
        lookup.set(String(k).slice(0, 10), Number(v) || 0);
      }
    }

    const cells = [];
    let totalCount = 0;
    let streak = 0;
    let streakOpen = true;
    for (let offset = countDays - 1; offset >= 0; offset--) {
      const dk = toDateKey(nowMs - offset * 86400000);
      const count = Math.max(0, lookup.get(dk) || 0);
      totalCount += count;
      cells.push({ dk, count });
    }
    for (let i = cells.length - 1; i >= 0; i--) {
      if (cells[i].count > 0 && streakOpen) streak++;
      else streakOpen = false;
    }

    const cellSize = 14;
    const gap = 3;
    const rows = 7;
    const cols = Math.ceil(cells.length / rows);
    const padX = 8;
    const padY = 8;
    const w = padX * 2 + cols * (cellSize + gap) - gap;
    const h = padY * 2 + rows * (cellSize + gap) - gap;
    const palette = [
      'var(--bg-subtle, #F1F5F9)',
      'var(--success-border, #A7F3D0)',
      '#34D399',
      '#10B981',
      'var(--success, #059669)'
    ];
    const levelOf = c => (c <= 0 ? 0 : c <= 3 ? 1 : c <= 10 ? 2 : c <= 20 ? 3 : 4);

    const rects = cells.map((c, idx) => {
      const col = Math.floor(idx / rows);
      const row = idx % rows;
      const x = padX + col * (cellSize + gap);
      const y = padY + row * (cellSize + gap);
      const fill = palette[levelOf(c.count)];
      return `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="3" fill="${fill}" data-date="${escapeHtml(c.dk)}" data-count="${c.count}"><title>${escapeHtml(c.dk)}: ${c.count} hoạt động</title></rect>`;
    }).join('');

    return `<svg class="qm-heatmap-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Bản đồ hoạt động ${countDays} ngày: tổng ${totalCount} hoạt động, chuỗi ${streak} ngày">${rects}</svg>`;
  }

  function renderDailyGoalRingSVG(doneToday = 0, goal = 20, opts = {}) {
    const done = Math.max(0, Math.floor(Number(doneToday) || 0));
    const target = Math.max(1, Math.floor(Number(goal) || 20));
    const pct = Math.min(100, (done / target) * 100);
    const size = Math.max(56, Number(opts.size) || 84);
    const r = 34;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - pct / 100);
    const goalDashTarget = (100 - pct).toFixed(2);
    const col = done >= target ? 'var(--success, #059669)' : 'var(--primary, #2563EB)';

    return `<svg class="qm-goal-ring-svg" viewBox="0 0 88 88" width="${size}" height="${size}" role="img" aria-label="Mục tiêu hôm nay ${done}/${target}">` +
      `<circle cx="44" cy="44" r="${r}" fill="none" stroke="var(--bg-subtle, #F1F5F9)" stroke-width="7"/>` +
      `<circle class="qm-donut-arc" cx="44" cy="44" r="${r}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${goalDashTarget}" style="--qm-dash-target:${goalDashTarget}" transform="rotate(-90 44 44)"/>` +
      `<text x="44" y="42" text-anchor="middle" font-size="14" font-weight="700" font-family="var(--font-mono, monospace)" fill="var(--text-main, #0F172A)">${done}/${target}</text>` +
      `<text x="44" y="56" text-anchor="middle" font-size="9.5" fill="var(--text-muted, #475569)">hôm nay</text>` +
      `</svg>`;
  }

  /* --- Vietnamese Text-to-Speech (Web Speech API) --- */
  const tts = {
    isSupported() {
      return typeof window !== 'undefined'
        && typeof window.speechSynthesis !== 'undefined'
        && typeof SpeechSynthesisUtterance === 'function';
    },

    isSpeaking() {
      return this.isSupported() && !!window.speechSynthesis.speaking;
    },

    stop() {
      if (this.isSupported()) {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
    },

    speak(text, opts = {}) {
      if (!this.isSupported()) return { ok: false, speaking: false, reason: 'Trình duyệt không hỗ trợ đọc giọng nói.' };
      const cleaned = clean(text);
      if (!cleaned) return { ok: false, speaking: false, reason: 'Không có nội dung để đọc.' };
      this.stop();
      const utter = new SpeechSynthesisUtterance(cleaned);
      utter.lang = opts.lang || 'vi-VN';
      utter.rate = clamp(Number(opts.rate ?? 1), 0.5, 2.0);
      utter.pitch = clamp(Number(opts.pitch ?? 1), 0.5, 2.0);
      try {
        const voices = window.speechSynthesis.getVoices?.() || [];
        const vi = voices.find(v => /vi[-_]?vn/i.test(v.lang)) || voices.find(v => /^vi/i.test(v.lang));
        if (vi) utter.voice = vi;
      } catch (_) {}
      if (typeof opts.onEnd === 'function') utter.onend = opts.onEnd;
      if (typeof opts.onError === 'function') utter.onerror = opts.onError;
      window.speechSynthesis.speak(utter);
      return { ok: true, speaking: true };
    }
  };

  /* --- Classroom / Discord High-Contrast 32px Projector Mode --- */
  function createProjectorController(opts = {}) {
    const items = Array.isArray(opts.items) ? opts.items.filter(Boolean) : [];
    let index = items.length ? clamp(Number(opts.startIndex) || 0, 0, items.length - 1) : -1;
    let revealed = false;

    function current() {
      return index >= 0 && index < items.length ? items[index] : null;
    }

    function goTo(i) {
      if (!items.length) return null;
      index = clamp(i, 0, items.length - 1);
      revealed = false;
      return current();
    }

    function next() {
      if (index < items.length - 1) { index++; revealed = false; }
      return current();
    }

    function prev() {
      if (index > 0) { index--; revealed = false; }
      return current();
    }

    function reveal(force) {
      revealed = force !== undefined ? !!force : !revealed;
      return revealed;
    }

    return {
      get size() { return items.length; },
      current,
      goTo,
      next,
      prev,
      reveal,
      getState: () => ({ index, total: items.length, revealed, item: current(), hasPrev: index > 0, hasNext: index >= 0 && index < items.length - 1 })
    };
  }

  let activeProjector = null;

  function openProjectorModal({ items = [], startIndex = 0, getAnswer, onClose } = {}) {
    const ctrl = createProjectorController({ items, startIndex });
    if (!hasDom() || !ctrl.size) return null;
    if (activeProjector) activeProjector.close();

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop qm-projector-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Chế độ trình chiếu lớp học');

    backdrop.innerHTML = `
      <div class="qm-projector-shell qm-projector-vignette">
        <header class="qm-projector-head">
          <div class="qm-projector-meta">
            <span class="qm-projector-badge">Trình chiếu 32px</span>
            <span class="qm-mono" data-proj-counter></span>
          </div>
          <div class="qm-projector-actions">
            <span class="qm-triage-hints"><kbd class="qm-kbd">Space</kbd> hiện đáp án · <kbd class="qm-kbd">←/→</kbd> chuyển · <kbd class="qm-kbd">F</kbd> toàn màn hình · <kbd class="qm-kbd">Esc</kbd> đóng</span>
            <button type="button" class="btn btn-outline" data-proj-fs>Toàn màn hình (F)</button>
            <button type="button" class="btn btn-outline" data-proj-close>Đóng</button>
          </div>
        </header>
        <main class="qm-projector-body" data-proj-body></main>
        <footer class="qm-projector-foot">
          <button type="button" class="btn btn-outline" data-proj-prev>← Câu trước</button>
          <button type="button" class="btn btn-primary" data-proj-reveal>Hiện đáp án (Space)</button>
          <button type="button" class="btn btn-outline" data-proj-next>Câu tiếp →</button>
        </footer>
      </div>
    `;

    const bodyEl = backdrop.querySelector('[data-proj-body]');
    const counterEl = backdrop.querySelector('[data-proj-counter]');
    const prevBtn = backdrop.querySelector('[data-proj-prev]');
    const nextBtn = backdrop.querySelector('[data-proj-next]');
    const revBtn = backdrop.querySelector('[data-proj-reveal]');

    function render() {
      const st = ctrl.getState();
      const q = st.item;
      if (!q) return;
      counterEl.textContent = `Câu ${st.index + 1} / ${st.total}`;
      prevBtn.disabled = !st.hasPrev;
      nextBtn.disabled = !st.hasNext;
      revBtn.textContent = st.revealed ? 'Ẩn đáp án (Space)' : 'Hiện đáp án (Space)';

      const ansRaw = typeof getAnswer === 'function' ? getAnswer(q, st.index) : formatAns(q, q.answer);
      const ansText = typeof ansRaw === 'string' ? ansRaw : formatAns(q, ansRaw);

      let bodyHtml = '';
      if (typeOf(q) === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
        bodyHtml = `<ol class="qm-projector-opts" type="A">${q.options.map((o, i) => `<li><span class="qm-proj-key">${String.fromCharCode(65 + i)}</span><span>${formatAcademic(o)}</span></li>`).join('')}</ol>`;
      } else if (typeOf(q) === 'match' && q.matchData) {
        const a = (q.matchData.colA || []).map(x => `<p><b>${escapeHtml(x.key)}.</b> ${formatAcademic(x.text)}</p>`).join('');
        const b = (q.matchData.colB || []).map(x => `<p><b>${escapeHtml(x.key)}.</b> ${formatAcademic(x.text)}</p>`).join('');
        bodyHtml = `<div class="qm-projector-match"><div><strong>Cột A</strong>${a}</div><div><strong>Cột B</strong>${b}</div></div>`;
      } else if (typeOf(q) === 'sequences') {
        const steps = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
        if (steps.length) bodyHtml = `<ol class="qm-projector-opts">${steps.map(s => `<li>${formatAcademic(s)}</li>`).join('')}</ol>`;
      }

      bodyEl.innerHTML = `
        <h2 class="qm-projector-q">${formatAcademic(q.question || '')}</h2>
        ${bodyHtml}
        <div class="qm-projector-ans${st.revealed ? ' qm-proj-reveal-in' : ' hidden'}" ${st.revealed ? '' : 'hidden'}>
          <span class="qm-projector-ans-label">Đáp án</span>
          <div class="qm-projector-ans-val">${formatAcademic(ansText || 'Chưa có đáp án')}</div>
        </div>
      `;
    }

    function navSlide(dir) {
      const UI = getUIPro();
      if (UI && typeof UI.animateSlide === 'function') UI.animateSlide(bodyEl, dir);
    }

    function toggleFullscreen() {
      const shell = backdrop.querySelector('.qm-projector-shell');
      if (!document.fullscreenElement) shell?.requestFullscreen?.().catch?.(() => {});
      else document.exitFullscreen?.().catch?.(() => {});
    }

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-proj-close]')) { handle.close(); return; }
      if (e.target.closest('[data-proj-prev]')) { ctrl.prev(); render(); navSlide('prev'); return; }
      if (e.target.closest('[data-proj-next]')) { ctrl.next(); render(); navSlide('next'); return; }
      if (e.target.closest('[data-proj-reveal]')) { ctrl.reveal(); render(); return; }
      if (e.target.closest('[data-proj-fs]')) toggleFullscreen();
    });

    function onKey(e) {
      if (!e || e.defaultPrevented) return;
      if (e.key === 'Escape') { e.preventDefault(); handle.close(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = String(e.key || '').toLowerCase();
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); ctrl.reveal(); render(); }
      else if (e.key === 'ArrowRight' || k === 'j') { e.preventDefault(); ctrl.next(); render(); navSlide('next'); }
      else if (e.key === 'ArrowLeft' || k === 'k') { e.preventDefault(); ctrl.prev(); render(); navSlide('prev'); }
      else if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
    }

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    render();

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        if (document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {});
        backdrop.remove();
        if (activeProjector === handle) activeProjector = null;
        if (typeof onClose === 'function') onClose(ctrl.getState());
      },
      goTo(i) { ctrl.goTo(i); render(); },
      next() { ctrl.next(); render(); },
      prev() { ctrl.prev(); render(); },
      reveal(v) { ctrl.reveal(v); render(); },
      getState: ctrl.getState
    };
    activeProjector = handle;
    return handle;
  }

  const api = {
    renderPassDonutSVG,
    renderSparklineSVG,
    renderBreakdownBarsHTML,
    computeReadinessScore,
    renderAnalyticsDashboardSVG,
    computeWordDiff,
    renderWordDiffHTML,
    renderConflictMatrixHTML,
    renderMasteryGridHTML,
    bindMasteryGridTooltip,
    computeCountdownPlan,
    createFlashcardSession,
    renderFlashcardHTML,
    createClozeDrill,
    createMatchSprint,
    renderActivityHeatmapSVG,
    renderDailyGoalRingSVG,
    tts,
    createProjectorController,
    openProjectorModal
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizStudy = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
