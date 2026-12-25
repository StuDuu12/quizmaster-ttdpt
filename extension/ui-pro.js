/* QuizUIPro: Modular UI workbench components, analytics, spaced repetition, exam simulator,
   inverted search index, Anki TSV & A4 print exporter.
   Zero external dependencies. Safe in browser, Chrome extension, and Node.js. */
(function (root) {
  'use strict';

  /* =========================================================================
     0. SHARED HELPERS & FALLBACKS
     ========================================================================= */
  function getCore() {
    if (root.QuizCore) return root.QuizCore;
    if (typeof require === 'function') {
      try { return require('./quiz-core.js'); } catch (_) { return null; }
    }
    return null;
  }

  function getVerifier() {
    if (root.QuizVerifier) return root.QuizVerifier;
    if (typeof require === 'function') {
      try { return require('./verifier.js'); } catch (_) { return null; }
    }
    return null;
  }

  function clean(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function fold(value) {
    const Q = getCore();
    if (Q && typeof Q.fold === 'function') return Q.fold(value);
    return clean(value)
      .replace(/^(câu|lần)\s*\d+[\s:.-]*/i, '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd');
  }

  function foldRaw(value) {
    return String(value ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd');
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
  function safeUrl(value) {
    if (!value) return '';
    const s = String(value).trim();
    if (/^data:/i.test(s)) {
      return SAFE_DATA_IMG_RE.test(s) ? s.replace(/\s+/g, '') : '';
    }
    try {
      const u = new URL(s, typeof location !== 'undefined' ? location.href : 'https://localhost');
      return ['http:', 'https:', 'blob:', 'chrome-extension:'].includes(u.protocol) ? u.href : '';
    } catch (_) {
      return '';
    }
  }

  function typeOf(q) {
    const Q = getCore();
    if (Q && typeof Q.typeOf === 'function') return Q.typeOf(q || {});
    const t = String(q?.type || 'multiplechoice').toLowerCase();
    return { mc: 'multiplechoice', singlechoice: 'multiplechoice', multiple_choice: 'multiplechoice', sequence: 'sequences', matching: 'match' }[t] || t;
  }

  function keyOf(q) {
    if (!q) return '';
    if (q._key) return q._key;
    const Q = getCore();
    if (Q && typeof Q.keyOf === 'function') return Q.keyOf(q);
    return q.questionId ? `id:${q.questionId}` : `${typeOf(q)}:${fold(q.question)}`;
  }

  function topicKeyOf(q) {
    if (!q) return '';
    if (q.topicKey) return String(q.topicKey);
    const Q = getCore();
    if (Q && typeof Q.topicKeyOf === 'function') {
      const k = Q.topicKeyOf(q);
      if (k) return k;
    }
    if (q.bitId != null) return `bit:${q.bitId}`;
    if (q.learningBitId != null) return `bit:${q.learningBitId}`;
    return '';
  }

  function bitIdOf(q, topicKey) {
    if (q?.bitId != null && String(q.bitId).trim()) return String(q.bitId).trim();
    if (q?.learningBitId != null && String(q.learningBitId).trim()) return String(q.learningBitId).trim();
    const tk = topicKey || topicKeyOf(q);
    if (tk) {
      const parts = String(tk).split(':');
      const tail = parts[parts.length - 1];
      if (/^\d+$/.test(tail)) return tail;
    }
    if (q?.sourceUrl) {
      try {
        const u = new URL(q.sourceUrl);
        const id = u.searchParams.get('id_learning_bit_khoa_hoc');
        if (id) return String(id);
      } catch (_) {}
    }
    return '';
  }

  function resolveTopicName(q, topicNames = {}) {
    const Q = getCore();
    const tk = topicKeyOf(q);
    const bitId = bitIdOf(q, tk);
    if (tk && topicNames[tk]) return topicNames[tk];
    if (bitId && topicNames[bitId]) return topicNames[bitId];
    const cleaned = Q && typeof Q.cleanTopic === 'function' ? Q.cleanTopic(q?.learningBit) : clean(q?.learningBit);
    if (cleaned) return cleaned;
    if (bitId) return `Learning Bit ${bitId}`;
    return 'Chưa phân chủ đề';
  }

  function answerValueFromQuestion(q) {
    const Q = getCore();
    if (Q && typeof Q.answerValueOf === 'function') return Q.answerValueOf(q);
    if (!q || !q.answer) return null;
    const t = typeOf(q);
    if (t === 'sequences' && Array.isArray(q.correctSequence) && q.correctSequence.length) {
      return { order: [...q.correctSequence] };
    }
    if (t === 'match' && Array.isArray(q.matchData?.pairs) && q.matchData.pairs.length) {
      return { pairs: q.matchData.pairs.map(p => ({ a: p.letter, b: p.num, colA: p.colA, colB: p.colB })) };
    }
    if (t === 'fill') return { blanks: String(q.answer).split(/\s*\|\s*/) };
    if (Array.isArray(q.correctAnswers) && q.correctAnswers.length) return { choices: [...q.correctAnswers] };
    return { choices: String(q.answer).split(/\s*\|\s*/).filter(Boolean) };
  }

  function resolveDraft(q, drafts = {}) {
    const k = keyOf(q);
    const d = drafts && drafts[k];
    if (d && !d.deleted) return d;
    const val = answerValueFromQuestion(q);
    if (val) return { value: val, by: 'server', locked: true, at: q.capturedAt || q.createdAt || '', virtual: true };
    return null;
  }

  function formatAnswerValue(q, value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    const V = getVerifier();
    if (V && typeof V.formatAnswerPreview === 'function') {
      const preview = V.formatAnswerPreview(q, value);
      if (preview) return preview;
    }
    if (Array.isArray(value.choices) && value.choices.length) return value.choices.join(' | ');
    if (Array.isArray(value.blanks) && value.blanks.length) return value.blanks.join(' | ');
    if (Array.isArray(value.order) && value.order.length) return value.order.join(' -> ');
    if (Array.isArray(value.pairs) && value.pairs.length) {
      const colA = q?.matchData?.colA || [];
      const colB = q?.matchData?.colB || [];
      return value.pairs.map(p => {
        const a = p.colA || colA.find(x => String(x.key) === String(p.a))?.text || p.a;
        const b = p.colB || colB.find(x => String(x.key) === String(p.b))?.text || p.b;
        return `${a} -> ${b}`;
      }).join('; ');
    }
    return '';
  }

  function cloneData(obj) {
    if (typeof structuredClone === 'function') return structuredClone(obj);
    return JSON.parse(JSON.stringify(obj));
  }

  function hasDom() {
    return typeof document !== 'undefined' && !!document.body;
  }

  const TYPE_LABELS = {
    multiplechoice: 'Trắc nghiệm',
    match: 'Nối cột',
    fill: 'Điền từ',
    sequences: 'Sắp xếp'
  };

  const STATE_LABELS = {
    none: 'Chưa có đáp án',
    draft: 'Đáp án tạm',
    locked: 'Đã chốt',
    deleted: 'Đã xóa'
  };

  /* =========================================================================
     1. (#3) THEME ENGINE (Light / Dark / Sepia)
     ========================================================================= */
  const THEME_STORAGE_KEY = 'qm_theme';
  const THEMES = ['light', 'dark', 'sepia'];
  const THEME_LABELS = { light: 'Sáng', dark: 'Tối', sepia: 'Giấy ấm' };
  const themeListeners = new Set();
  let memoryTheme = 'light';

  function readStorage(key) {
    try {
      if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
    } catch (_) {}
    return null;
  }

  function writeStorage(key, val) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
    } catch (_) {}
  }

  const theme = {
    STORAGE_KEY: THEME_STORAGE_KEY,
    THEMES,
    LABELS: THEME_LABELS,

    get() {
      if (typeof document !== 'undefined' && document.documentElement?.dataset?.theme) {
        const cur = document.documentElement.dataset.theme;
        if (THEMES.includes(cur)) return cur;
      }
      const saved = readStorage(THEME_STORAGE_KEY);
      if (THEMES.includes(saved)) return saved;
      return memoryTheme;
    },

    set(name, opts = {}) {
      const valid = THEMES.includes(name) ? name : 'light';
      memoryTheme = valid;
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.theme = valid;
      }
      if (opts.persist !== false) writeStorage(THEME_STORAGE_KEY, valid);
      for (const fn of themeListeners) {
        try { fn(valid); } catch (_) {}
      }
      return valid;
    },

    setWithTransition(name, originEvt = null, opts = {}) {
      const valid = THEMES.includes(name) ? name : 'light';
      if (typeof document !== 'undefined' && document.documentElement) {
        const rootStyle = document.documentElement.style;
        if (rootStyle && originEvt) {
          let x = Number(originEvt.clientX);
          let y = Number(originEvt.clientY);
          if ((!Number.isFinite(x) || !Number.isFinite(y)) && typeof originEvt.currentTarget?.getBoundingClientRect === 'function') {
            const r = originEvt.currentTarget.getBoundingClientRect();
            x = r.left + r.width / 2;
            y = r.top + r.height / 2;
          } else if ((!Number.isFinite(x) || !Number.isFinite(y)) && typeof originEvt.target?.getBoundingClientRect === 'function') {
            const r = originEvt.target.getBoundingClientRect();
            x = r.left + r.width / 2;
            y = r.top + r.height / 2;
          }
          if (Number.isFinite(x) && Number.isFinite(y)) {
            rootStyle.setProperty('--qm-vt-x', `${Math.round(x)}px`);
            rootStyle.setProperty('--qm-vt-y', `${Math.round(y)}px`);
          }
        }
        const curMotion = document.documentElement.dataset?.motion || displayState?.motion || 'full';
        if (curMotion === 'full' && typeof document.startViewTransition === 'function') {
          try {
            document.startViewTransition(() => { this.set(valid, opts); });
            return valid;
          } catch (_) {}
        }
      }
      return this.set(valid, opts);
    },

    cycle() {
      const cur = this.get();
      const idx = THEMES.indexOf(cur);
      const next = THEMES[(idx + 1) % THEMES.length];
      return this.set(next);
    },

    init(defaultTheme = 'light') {
      const saved = readStorage(THEME_STORAGE_KEY);
      if (THEMES.includes(saved)) return this.set(saved, { persist: false });
      if (defaultTheme === 'auto' && typeof window !== 'undefined' && window.matchMedia) {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        return this.set(prefersDark ? 'dark' : 'light', { persist: false });
      }
      return this.set(THEMES.includes(defaultTheme) ? defaultTheme : 'light', { persist: false });
    },

    label(name) {
      return THEME_LABELS[name || this.get()] || THEME_LABELS.light;
    },

    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    }
  };

  /* =========================================================================
     2. (#1, #18) IMAGE LIGHTBOX + BIT-GRID RULER OVERLAY + PER-IMAGE CONFIG
     ========================================================================= */
  let activeLightbox = null;
  const LIGHTBOX_GRIDS_KEY = 'qm_lightbox_grids';
  let memLightboxGrids = {};

  function normalizeGridKey(src) {
    const s = String(src || '').trim();
    if (!s) return '';
    if (s.startsWith('data:')) return `data:${s.length}:${s.slice(0, 64)}:${s.slice(-24)}`;
    return s.slice(0, 260);
  }

  const lightboxGrids = {
    STORAGE_KEY: LIGHTBOX_GRIDS_KEY,

    getAll() {
      const raw = readStorage(LIGHTBOX_GRIDS_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            memLightboxGrids = parsed;
            return { ...parsed };
          }
        } catch (_) {}
      }
      return { ...memLightboxGrids };
    },

    load(src) {
      const key = normalizeGridKey(src);
      if (!key) return null;
      const all = this.getAll();
      return all[key] ? { ...all[key] } : null;
    },

    save(src, cfg) {
      const key = normalizeGridKey(src);
      if (!key || !cfg || typeof cfg !== 'object') return null;
      const all = this.getAll();
      const entry = {
        bits: Math.max(4, Math.min(32, Math.round(Number(cfg.bits) || 8))),
        marginLeft: Math.max(0, Math.min(40, Number(cfg.marginLeft) || 0)),
        marginRight: Math.max(0, Math.min(40, Number(cfg.marginRight) || 0)),
        marginTop: Math.max(2, Math.min(40, Number(cfg.marginTop) || 16)),
        marginBottom: Math.max(2, Math.min(40, Number(cfg.marginBottom) || 16)),
        showGrid: !!cfg.showGrid,
        showHalf: !!cfg.showHalf,
        showLevels: !!cfg.showLevels,
        smartInvert: cfg.smartInvert !== undefined ? !!cfg.smartInvert : undefined,
        savedAt: Date.now()
      };
      all[key] = entry;
      const entries = Object.entries(all);
      if (entries.length > 100) {
        entries.sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
        const trimmed = Object.fromEntries(entries.slice(0, 100));
        memLightboxGrids = trimmed;
        writeStorage(LIGHTBOX_GRIDS_KEY, JSON.stringify(trimmed));
      } else {
        memLightboxGrids = all;
        writeStorage(LIGHTBOX_GRIDS_KEY, JSON.stringify(all));
      }
      return entry;
    },

    clear() {
      memLightboxGrids = {};
      writeStorage(LIGHTBOX_GRIDS_KEY, '{}');
    }
  };

  function buildBitGridSvg(opts) {
    const bits = Math.max(4, Math.min(32, Math.round(Number(opts.bits) || 8)));
    const ml = Math.max(0, Math.min(40, Number(opts.marginLeft) || 0));
    const mr = Math.max(0, Math.min(40, Number(opts.marginRight) || 0));
    const mt = Math.max(2, Math.min(40, Number(opts.marginTop) || 14));
    const mb = Math.max(2, Math.min(40, Number(opts.marginBottom) || 14));
    const showGrid = opts.showGrid !== false;
    const showHalf = !!opts.showHalf;
    const showLevels = opts.showLevels !== false;

    const w = 1000;
    const h = 400;
    const xStart = (ml / 100) * w;
    const xEnd = w - (mr / 100) * w;
    const span = Math.max(10, xEnd - xStart);
    const colW = span / bits;
    const yTop = (mt / 100) * h;
    const yBot = h - (mb / 100) * h;
    const yMid = (yTop + yBot) / 2;

    const parts = [];
    if (showLevels) {
      parts.push(`<line x1="${xStart.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${xEnd.toFixed(1)}" y2="${yTop.toFixed(1)}" stroke="#16a34a" stroke-width="1.5" stroke-dasharray="6 4"/>`);
      parts.push(`<line x1="${xStart.toFixed(1)}" y1="${yMid.toFixed(1)}" x2="${xEnd.toFixed(1)}" y2="${yMid.toFixed(1)}" stroke="#2563eb" stroke-width="1.8" stroke-dasharray="8 4"/>`);
      parts.push(`<line x1="${xStart.toFixed(1)}" y1="${yBot.toFixed(1)}" x2="${xEnd.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="6 4"/>`);
      const lx = Math.max(26, xStart - 6);
      parts.push(`<rect x="${(lx - 24).toFixed(1)}" y="${(yTop - 9).toFixed(1)}" width="24" height="17" rx="3" fill="rgba(9,9,11,0.82)"/>`);
      parts.push(`<text x="${(lx - 12).toFixed(1)}" y="${(yTop + 3.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" font-family="ui-monospace,monospace" fill="#4ade80">+V</text>`);
      parts.push(`<rect x="${(lx - 24).toFixed(1)}" y="${(yMid - 9).toFixed(1)}" width="24" height="17" rx="3" fill="rgba(9,9,11,0.82)"/>`);
      parts.push(`<text x="${(lx - 12).toFixed(1)}" y="${(yMid + 3.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" font-family="ui-monospace,monospace" fill="#93c5fd">0</text>`);
      parts.push(`<rect x="${(lx - 24).toFixed(1)}" y="${(yBot - 9).toFixed(1)}" width="24" height="17" rx="3" fill="rgba(9,9,11,0.82)"/>`);
      parts.push(`<text x="${(lx - 12).toFixed(1)}" y="${(yBot + 3.5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" font-family="ui-monospace,monospace" fill="#f87171">-V</text>`);
    }

    if (showGrid) {
      for (let i = 0; i <= bits; i++) {
        const x = xStart + i * colW;
        parts.push(`<line x1="${x.toFixed(1)}" y1="0" x2="${x.toFixed(1)}" y2="${h}" stroke="#ef4444" stroke-opacity="0.85" stroke-width="1.5"/>`);
        if (i < bits) {
          const xm = x + colW / 2;
          if (showHalf) {
            parts.push(`<line x1="${xm.toFixed(1)}" y1="0" x2="${xm.toFixed(1)}" y2="${h}" stroke="#f59e0b" stroke-opacity="0.7" stroke-width="1" stroke-dasharray="4 4"/>`);
          }
          const lbl = `b${i + 1}`;
          const pillW = lbl.length >= 3 ? 28 : 24;
          parts.push(`<rect x="${(xm - pillW / 2).toFixed(1)}" y="4" width="${pillW}" height="17" rx="3" fill="rgba(9,9,11,0.84)"/>`);
          parts.push(`<text x="${xm.toFixed(1)}" y="16" text-anchor="middle" font-size="11" font-weight="700" font-family="ui-monospace,monospace" fill="#fafafa">${lbl}</text>`);
        }
      }
    }

    return `<svg class="qm-bitgrid-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${parts.join('')}</svg>`;
  }

  function detectImageEdgeMargins(imgEl) {
    if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight || typeof document === 'undefined') return null;
    try {
      const cw = Math.min(320, imgEl.naturalWidth);
      const ch = Math.min(200, imgEl.naturalHeight);
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(imgEl, 0, 0, cw, ch);
      const data = ctx.getImageData(0, 0, cw, ch).data;
      let minX = cw, maxX = -1, minY = ch, maxY = -1;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const idx = (y * cw + x) * 4;
          const a = data[idx + 3];
          if (a < 20) continue;
          const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          if (lum < 232) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX <= minX || maxY <= minY) return null;
      const ml = Math.max(0, Math.min(35, Math.round((minX / cw) * 100 * 2) / 2));
      const mr = Math.max(0, Math.min(35, Math.round(((cw - 1 - maxX) / cw) * 100 * 2) / 2));
      const mt = Math.max(4, Math.min(38, Math.round((minY / ch) * 100)));
      const mb = Math.max(4, Math.min(38, Math.round(((ch - 1 - maxY) / ch) * 100)));
      return { marginLeft: ml, marginRight: mr, marginTop: mt, marginBottom: mb };
    } catch (_) {
      return null;
    }
  }

  function openLightbox(src, caption = '', opts = {}) {
    if (!hasDom()) return null;
    if (activeLightbox) activeLightbox.close();
    const url = safeUrl(src);
    if (!url) return null;

    const saved = lightboxGrids.load(url) || {};
    const defaultInvert = theme.get() === 'dark';
    const state = {
      zoom: Math.max(50, Math.min(400, Number(opts.zoom) || 100)),
      panX: 0,
      panY: 0,
      showGrid: opts.showGrid !== undefined ? !!opts.showGrid : (saved.showGrid !== undefined ? !!saved.showGrid : false),
      showHalf: opts.showHalf !== undefined ? !!opts.showHalf : (saved.showHalf !== undefined ? !!saved.showHalf : true),
      showLevels: opts.showLevels !== undefined ? !!opts.showLevels : (saved.showLevels !== undefined ? !!saved.showLevels : false),
      smartInvert: opts.smartInvert !== undefined ? !!opts.smartInvert : (saved.smartInvert !== undefined ? !!saved.smartInvert : defaultInvert),
      loupe: !!opts.loupe,
      bits: Math.max(4, Math.min(32, Number(opts.bits ?? saved.bits) || 8)),
      marginLeft: Number.isFinite(opts.marginLeft) ? opts.marginLeft : (Number.isFinite(saved.marginLeft) ? saved.marginLeft : 6),
      marginRight: Number.isFinite(opts.marginRight) ? opts.marginRight : (Number.isFinite(saved.marginRight) ? saved.marginRight : 4),
      marginTop: Number.isFinite(opts.marginTop) ? opts.marginTop : (Number.isFinite(saved.marginTop) ? saved.marginTop : 16),
      marginBottom: Number.isFinite(opts.marginBottom) ? opts.marginBottom : (Number.isFinite(saved.marginBottom) ? saved.marginBottom : 16)
    };

    const snapPresets = [
      { marginLeft: 8, marginRight: 3, marginTop: 14, marginBottom: 14 },
      { marginLeft: 4, marginRight: 4, marginTop: 12, marginBottom: 12 },
      { marginLeft: 0, marginRight: 0, marginTop: 8, marginBottom: 8 }
    ];
    let snapIdx = 0;

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop qm-lightbox-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', caption || 'Xem ảnh phóng to và thước đo bit');

    backdrop.innerHTML = `
      <div class="qm-lightbox">
        <div class="qm-lightbox-bar">
          <div class="qm-lightbox-group">
            <button type="button" class="btn btn-outline qm-lb-btn" data-lb-zoom="-25" aria-label="Thu nhỏ">-</button>
            <input type="range" class="qm-lb-range" data-lb-zoom-range min="50" max="400" step="5" value="${state.zoom}" aria-label="Tỷ lệ phóng to">
            <button type="button" class="btn btn-outline qm-lb-btn" data-lb-zoom="25" aria-label="Phóng to">+</button>
            <span class="qm-lb-val" data-lb-zoom-val>${state.zoom}%</span>
            <button type="button" class="btn btn-outline qm-lb-btn" data-lb-reset>Đặt lại</button>
          </div>
          <div class="qm-lightbox-group">
            <label class="qm-lb-check"><input type="checkbox" data-lb-grid ${state.showGrid ? 'checked' : ''}> Lưới chia bit</label>
            <label class="qm-lb-check"><input type="checkbox" data-lb-levels ${state.showLevels ? 'checked' : ''}> Đường +V / 0 / -V</label>
            <label class="qm-lb-check"><input type="checkbox" data-lb-half ${state.showHalf ? 'checked' : ''}> Nửa bit</label>
            <label class="qm-lb-check"><input type="checkbox" data-lb-invert ${state.smartInvert ? 'checked' : ''}> Đảo màu tối</label>
            <label class="qm-lb-check"><input type="checkbox" data-lb-loupe ${state.loupe ? 'checked' : ''}> Kính lúp 2.5x</label>
            <button type="button" class="btn btn-outline qm-lb-btn" data-lb-snap title="Tự khớp lưới theo biên sóng">Khớp biên</button>
          </div>
          <button type="button" class="btn btn-outline qm-lb-close" data-lb-close aria-label="Đóng">Đóng (Esc)</button>
        </div>
        <div class="qm-lightbox-ruler-bar" data-lb-ruler-bar ${state.showGrid || state.showLevels ? '' : 'hidden'}>
          <label>Số cột bit (<b data-lb-bits-val>${state.bits}</b>)
            <input type="range" data-lb-bits min="4" max="32" step="1" value="${state.bits}">
          </label>
          <label>Lề trái (<b data-lb-ml-val>${state.marginLeft}%</b>)
            <input type="range" data-lb-ml min="0" max="35" step="0.5" value="${state.marginLeft}">
          </label>
          <label>Lề phải (<b data-lb-mr-val>${state.marginRight}%</b>)
            <input type="range" data-lb-mr min="0" max="35" step="0.5" value="${state.marginRight}">
          </label>
          <label>Biên +V/-V (<b data-lb-mv-val>${state.marginTop}%</b>)
            <input type="range" data-lb-mv min="4" max="38" step="1" value="${state.marginTop}">
          </label>
        </div>
        <div class="qm-lightbox-stage" data-lb-stage>
          <div class="qm-lightbox-canvas" data-lb-canvas>
            <img class="qm-lightbox-img${state.smartInvert ? ' qm-img-smart-invert' : ''}" src="${escapeHtml(url)}" alt="${escapeHtml(caption || 'Hình minh họa')}" draggable="false">
            <div class="qm-lightbox-overlay" data-lb-overlay></div>
          </div>
          <div class="qm-lb-loupe" data-lb-loupe-lens hidden aria-hidden="true"></div>
        </div>
        ${caption ? `<div class="qm-lightbox-caption">${escapeHtml(caption)}</div>` : ''}
      </div>
    `;

    const canvas = backdrop.querySelector('[data-lb-canvas]');
    const stage = backdrop.querySelector('[data-lb-stage]');
    const imgEl = backdrop.querySelector('.qm-lightbox-img');
    const overlay = backdrop.querySelector('[data-lb-overlay]');
    const loupeEl = backdrop.querySelector('[data-lb-loupe-lens]');
    const rulerBar = backdrop.querySelector('[data-lb-ruler-bar]');
    const zoomRange = backdrop.querySelector('[data-lb-zoom-range]');
    const zoomVal = backdrop.querySelector('[data-lb-zoom-val]');
    const LOUPE_SIZE = 152;
    const LOUPE_ZOOM = 2.5;

    function hideLoupe() {
      if (loupeEl) loupeEl.hidden = true;
    }

    function updateLoupe(e) {
      if (!loupeEl || !state.loupe || dragging || !imgEl || !stage) {
        hideLoupe();
        return;
      }
      const ir = imgEl.getBoundingClientRect();
      if (!ir.width || !ir.height) { hideLoupe(); return; }
      const x = e.clientX;
      const y = e.clientY;
      if (x < ir.left || x > ir.right || y < ir.top || y > ir.bottom) {
        hideLoupe();
        return;
      }
      const sr = stage.getBoundingClientRect();
      const px = ((x - ir.left) / ir.width) * 100;
      const py = ((y - ir.top) / ir.height) * 100;
      const lx = x - sr.left - LOUPE_SIZE / 2;
      const ly = y - sr.top - LOUPE_SIZE / 2;
      loupeEl.classList.toggle('qm-img-smart-invert', !!state.smartInvert);
      loupeEl.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
      loupeEl.style.backgroundSize = `${Math.round(ir.width * LOUPE_ZOOM)}px ${Math.round(ir.height * LOUPE_ZOOM)}px`;
      loupeEl.style.backgroundPosition = `${px.toFixed(2)}% ${py.toFixed(2)}%`;
      loupeEl.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0)`;
      loupeEl.hidden = false;
    }

    function persistGrid() {
      lightboxGrids.save(url, state);
    }

    function applyTransform() {
      canvas.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom / 100})`;
      zoomRange.value = String(state.zoom);
      zoomVal.textContent = `${state.zoom}%`;
    }

    function applyOverlay(shouldSave = false) {
      const any = state.showGrid || state.showLevels;
      rulerBar.hidden = !any;
      overlay.innerHTML = any ? buildBitGridSvg(state) : '';
      imgEl?.classList.toggle('qm-img-smart-invert', !!state.smartInvert);
      const bInp = backdrop.querySelector('[data-lb-bits]');
      const mlInp = backdrop.querySelector('[data-lb-ml]');
      const mrInp = backdrop.querySelector('[data-lb-mr]');
      const mvInp = backdrop.querySelector('[data-lb-mv]');
      const gInp = backdrop.querySelector('[data-lb-grid]');
      if (bInp) bInp.value = String(state.bits);
      if (mlInp) mlInp.value = String(state.marginLeft);
      if (mrInp) mrInp.value = String(state.marginRight);
      if (mvInp) mvInp.value = String(state.marginTop);
      if (gInp) gInp.checked = !!state.showGrid;

      const bVal = backdrop.querySelector('[data-lb-bits-val]');
      const mlVal = backdrop.querySelector('[data-lb-ml-val]');
      const mrVal = backdrop.querySelector('[data-lb-mr-val]');
      const mvVal = backdrop.querySelector('[data-lb-mv-val]');
      if (bVal) bVal.textContent = String(state.bits);
      if (mlVal) mlVal.textContent = `${state.marginLeft}%`;
      if (mrVal) mrVal.textContent = `${state.marginRight}%`;
      if (mvVal) mvVal.textContent = `${state.marginTop}%`;
      if (shouldSave) persistGrid();
    }

    function setZoom(nextZoom) {
      state.zoom = Math.max(50, Math.min(400, Math.round(nextZoom)));
      applyTransform();
    }

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;

    stage.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      dragging = true;
      hideLoupe();
      startX = e.clientX;
      startY = e.clientY;
      origX = state.panX;
      origY = state.panY;
      stage.classList.add('is-dragging');
      if (stage.setPointerCapture) try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    });

    stage.addEventListener('pointermove', e => {
      if (dragging) {
        state.panX = origX + (e.clientX - startX);
        state.panY = origY + (e.clientY - startY);
        applyTransform();
        return;
      }
      if (state.loupe) updateLoupe(e);
    });

    stage.addEventListener('pointerleave', hideLoupe);

    const endDrag = () => {
      dragging = false;
      stage.classList.remove('is-dragging');
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('wheel', e => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 15 : -15;
      setZoom(state.zoom + delta);
    }, { passive: false });

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-lb-close]')) {
        handle.close();
        return;
      }
      const zBtn = e.target.closest('[data-lb-zoom]');
      if (zBtn) {
        setZoom(state.zoom + Number(zBtn.dataset.lbZoom));
        return;
      }
      if (e.target.closest('[data-lb-reset]')) {
        state.zoom = 100;
        state.panX = 0;
        state.panY = 0;
        applyTransform();
        return;
      }
      if (e.target.closest('[data-lb-snap]')) {
        state.showGrid = true;
        const detected = detectImageEdgeMargins(imgEl);
        const snap = detected || snapPresets[snapIdx++ % snapPresets.length];
        state.marginLeft = snap.marginLeft;
        state.marginRight = snap.marginRight;
        state.marginTop = snap.marginTop;
        state.marginBottom = snap.marginBottom;
        applyOverlay(true);
      }
    });

    zoomRange.addEventListener('input', () => setZoom(Number(zoomRange.value)));
    backdrop.querySelector('[data-lb-grid]').addEventListener('change', e => { state.showGrid = e.target.checked; applyOverlay(true); });
    backdrop.querySelector('[data-lb-levels]').addEventListener('change', e => { state.showLevels = e.target.checked; applyOverlay(true); });
    backdrop.querySelector('[data-lb-half]').addEventListener('change', e => { state.showHalf = e.target.checked; applyOverlay(true); });
    backdrop.querySelector('[data-lb-invert]').addEventListener('change', e => { state.smartInvert = e.target.checked; applyOverlay(true); });
    backdrop.querySelector('[data-lb-loupe]').addEventListener('change', e => {
      state.loupe = e.target.checked;
      stage.classList.toggle('has-loupe', state.loupe);
      if (!state.loupe) hideLoupe();
    });
    backdrop.querySelector('[data-lb-bits]').addEventListener('input', e => { state.bits = Number(e.target.value); applyOverlay(true); });
    backdrop.querySelector('[data-lb-ml]').addEventListener('input', e => { state.marginLeft = Number(e.target.value); applyOverlay(true); });
    backdrop.querySelector('[data-lb-mr]').addEventListener('input', e => { state.marginRight = Number(e.target.value); applyOverlay(true); });
    backdrop.querySelector('[data-lb-mv]').addEventListener('input', e => {
      const v = Number(e.target.value);
      state.marginTop = v;
      state.marginBottom = v;
      applyOverlay(true);
    });

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        handle.close();
      } else if (e.key === '+' || e.key === '=') {
        setZoom(state.zoom + 20);
      } else if (e.key === '-') {
        setZoom(state.zoom - 20);
      } else if (e.key === '0') {
        state.zoom = 100; state.panX = 0; state.panY = 0; applyTransform();
      }
    }
    document.addEventListener('keydown', onKey);

    document.body.appendChild(backdrop);
    applyTransform();
    applyOverlay(false);
    backdrop.querySelector('[data-lb-close]')?.focus();

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        if (loupeEl) loupeEl.style.backgroundImage = '';
        backdrop.remove();
        if (activeLightbox === handle) activeLightbox = null;
      },
      setZoom,
      setGrid(patch = {}) {
        Object.assign(state, patch);
        applyOverlay(true);
      },
      getState() {
        return { ...state };
      }
    };
    activeLightbox = handle;
    return handle;
  }

  /* =========================================================================
     3. (#2) SPLIT-PANE SYLLABUS REFERENCE DRAWER
     ========================================================================= */
  const STOP_WORDS = new Set([
    'cau', 'hoi', 'nao', 'sau', 'day', 'la', 'cua', 'cac', 'mot', 'nhung', 'duoc',
    'trong', 'voi', 'cho', 'khi', 'thi', 'va', 'hay', 'hoac', 'khong', 'co', 'de',
    'den', 'tu', 'theo', 'tren', 'duoi', 've', 'bang', 'nhu', 'bao', 'nhieu', 'gi',
    'the', 'is', 'are', 'of', 'to', 'in', 'for', 'and', 'or', 'a', 'an'
  ]);

  function extractQueryTerms(raw) {
    const folded = foldRaw(raw);
    const words = folded.match(/[a-z0-9]{2,}/g) || [];
    const seen = new Set();
    const out = [];
    for (const w of words) {
      if (STOP_WORDS.has(w) || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
      if (out.length >= 10) break;
    }
    return out;
  }

  function highlightText(text, rawQuery) {
    const src = String(text ?? '');
    const terms = Array.isArray(rawQuery) ? rawQuery.map(foldRaw).filter(t => t.length >= 2) : extractQueryTerms(rawQuery);
    if (!src || !terms.length) return { html: escapeHtml(src), matchCount: 0 };

    // Build character-by-character folded map back to original string indices
    const origIdx = [];
    let folded = '';
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      const f = ch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
      for (let j = 0; j < f.length; j++) {
        folded += f[j];
        origIdx.push(i);
      }
    }

    const ranges = [];
    for (const term of terms) {
      let pos = 0;
      while (pos < folded.length) {
        const hit = folded.indexOf(term, pos);
        if (hit < 0) break;
        const start = origIdx[hit];
        const end = origIdx[Math.min(origIdx.length - 1, hit + term.length - 1)] + 1;
        ranges.push([start, end]);
        pos = hit + term.length;
      }
    }

    if (!ranges.length) return { html: escapeHtml(src), matchCount: 0 };
    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged = [ranges[0]];
    for (let i = 1; i < ranges.length; i++) {
      const prev = merged[merged.length - 1];
      if (ranges[i][0] <= prev[1]) prev[1] = Math.max(prev[1], ranges[i][1]);
      else merged.push(ranges[i]);
    }

    let html = '';
    let cursor = 0;
    for (let i = 0; i < merged.length; i++) {
      const [s, e] = merged[i];
      if (s > cursor) html += escapeHtml(src.slice(cursor, s));
      html += `<mark class="qm-hl" data-hl-idx="${i}">${escapeHtml(src.slice(s, e))}</mark>`;
      cursor = e;
    }
    if (cursor < src.length) html += escapeHtml(src.slice(cursor));
    return { html, matchCount: merged.length };
  }

  function resolveSyllabusTarget({ docs, citation, query, question } = {}) {
    const list = Array.isArray(docs) && docs.length
      ? docs
      : (root.QuizSyllabus?.getDocs?.() || root.DEFAULT_SYLLABUS_DOCS || []);

    const citeStr = typeof citation === 'string'
      ? citation
      : citation && typeof citation === 'object'
        ? [citation.docTitle, citation.slideRef, citation.snippet].filter(Boolean).join(' ')
        : '';

    const pageMatch = citeStr.match(/(?:trang|slide|tr\.?|page|p\.?)\s*#?\s*(\d{1,3})/i);
    const pageNum = pageMatch ? Number(pageMatch[1]) : null;
    const effectiveQuery = clean(query)
      || (citation && typeof citation === 'object' && clean(citation.snippet))
      || (question && typeof question === 'object' ? clean(question.question) : clean(question))
      || citeStr;
    const terms = extractQueryTerms(effectiveQuery);

    let chosenDoc = null;
    if (citation && typeof citation === 'object' && citation.docId) {
      chosenDoc = list.find(d => d.id === citation.docId) || null;
    }
    if (!chosenDoc && citeStr) {
      const cf = foldRaw(citeStr);
      chosenDoc = list.find(d => {
        const tf = foldRaw(d.title || '');
        const numPrefix = (d.title || '').match(/^(\d{2})\./)?.[1];
        return (tf && cf.includes(tf))
          || (d.fileName && cf.includes(foldRaw(d.fileName.replace(/\.pdf$/i, ''))))
          || (numPrefix && new RegExp(`\\b0?${Number(numPrefix)}\\b`).test(cf) && /bai|chuong|slide|tin hieu|ma duong|gioi thieu|bai tap/.test(cf));
      }) || null;
    }

    if (!chosenDoc && list.length && terms.length) {
      let bestScore = -1;
      for (const doc of list) {
        const hay = foldRaw(`${doc.title || ''} ${doc.content || ''}`);
        let score = 0;
        for (const t of terms) {
          if (hay.includes(t)) score += t.length >= 5 ? 3 : 1;
        }
        if (score > bestScore) {
          bestScore = score;
          chosenDoc = doc;
        }
      }
    }

    if (!chosenDoc && list.length) chosenDoc = list[0];
    return { docs: list, doc: chosenDoc, pageNum, query: effectiveQuery, terms };
  }

  let activeDrawer = null;

  function openSyllabusDrawer({ docs, citation, query, question } = {}) {
    if (!hasDom()) return null;
    if (activeDrawer) activeDrawer.close();

    const target = resolveSyllabusTarget({ docs, citation, query, question });
    const list = target.docs;
    let currentDocId = target.doc?.id || '';
    let currentQuery = target.query || '';
    let activeHit = 0;

    const wrap = document.createElement('div');
    wrap.className = 'qm-drawer-root';
    wrap.innerHTML = `
      <div class="qm-drawer-scrim" data-drawer-close></div>
      <aside class="qm-drawer" role="dialog" aria-modal="false" aria-label="Tra cứu giáo trình song song">
        <div class="qm-split-handle qm-drawer-resize" data-drawer-resize role="separator" aria-orientation="vertical" aria-label="Kéo để đổi chiều rộng ngăn giáo trình" tabindex="0"></div>
        <header class="qm-drawer-head">
          <div class="qm-drawer-title-wrap">
            <h3>Giáo trình đối chiếu</h3>
            <span class="qm-drawer-cite" data-drawer-cite></span>
          </div>
          <button type="button" class="btn btn-outline qm-drawer-close" data-drawer-close aria-label="Đóng ngăn giáo trình">Đóng</button>
        </header>
        <div class="qm-drawer-controls">
          <select class="filter-select qm-drawer-doc-select" data-drawer-select aria-label="Chọn tài liệu giáo trình">
            ${list.map(d => `<option value="${escapeHtml(d.id)}" ${d.id === currentDocId ? 'selected' : ''}>${escapeHtml(d.title || d.fileName || d.id)}</option>`).join('')}
          </select>
          <div class="qm-drawer-search-row">
            <input type="search" class="search-input" data-drawer-search placeholder="Lọc và tô sáng thuật ngữ..." value="${escapeHtml(currentQuery)}">
            <span class="qm-drawer-hits" data-drawer-hit-count>0/0</span>
            <button type="button" class="btn btn-outline qm-drawer-nav" data-drawer-prev aria-label="Khớp trước">↑</button>
            <button type="button" class="btn btn-outline qm-drawer-nav" data-drawer-next aria-label="Khớp sau">↓</button>
          </div>
        </div>
        <div class="qm-drawer-body" data-drawer-body></div>
        <footer class="qm-drawer-foot" data-drawer-foot></footer>
      </aside>
    `;

    const citeEl = wrap.querySelector('[data-drawer-cite]');
    const selectEl = wrap.querySelector('[data-drawer-select]');
    const searchEl = wrap.querySelector('[data-drawer-search]');
    const hitCountEl = wrap.querySelector('[data-drawer-hit-count]');
    const bodyEl = wrap.querySelector('[data-drawer-body]');
    const footEl = wrap.querySelector('[data-drawer-foot]');

    const citeLabel = typeof citation === 'string'
      ? citation
      : citation && typeof citation === 'object'
        ? [citation.docTitle, citation.slideRef].filter(Boolean).join(' - ')
        : '';
    citeEl.textContent = citeLabel || (target.pageNum ? `Trang ${target.pageNum}` : 'Xem song song không mất vị trí Kho');

    function jumpToHit(idx) {
      const marks = [...bodyEl.querySelectorAll('mark.qm-hl')];
      if (!marks.length) {
        hitCountEl.textContent = '0/0';
        return;
      }
      activeHit = ((idx % marks.length) + marks.length) % marks.length;
      marks.forEach((m, i) => m.classList.toggle('is-active', i === activeHit));
      hitCountEl.textContent = `${activeHit + 1}/${marks.length}`;
      if (typeof marks[activeHit].scrollIntoView === 'function') {
        marks[activeHit].scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }

    function renderDoc(scrollToPage) {
      const doc = list.find(d => d.id === currentDocId) || list[0] || null;
      if (!doc) {
        bodyEl.innerHTML = '<p class="qm-empty-note">Chưa có tài liệu giáo trình nào được nạp.</p>';
        footEl.innerHTML = '';
        hitCountEl.textContent = '0/0';
        return;
      }
      currentDocId = doc.id;
      if (selectEl) selectEl.value = doc.id;

      const rawContent = String(doc.content || '');
      const chunks = rawContent.split(/(?=\[(?:Trang|Slide)\s+\d+\])/i).filter(Boolean);
      const terms = extractQueryTerms(currentQuery);

      let totalMatches = 0;
      const sectionsHtml = chunks.map(chunk => {
        const hdr = chunk.match(/^\[(Trang|Slide)\s+(\d+)\]/i);
        const pageAttr = hdr ? ` data-page="${hdr[2]}"` : '';
        const isTargetPage = hdr && target.pageNum && Number(hdr[2]) === target.pageNum;
        const { html, matchCount } = highlightText(chunk.trim(), terms);
        totalMatches += matchCount;
        return `<section class="qm-drawer-slide${isTargetPage ? ' is-cited' : ''}"${pageAttr}>${html}</section>`;
      }).join('');

      bodyEl.innerHTML = sectionsHtml || '<p class="qm-empty-note">Tài liệu này chưa có nội dung văn bản trích xuất.</p>';
      footEl.innerHTML = `
        <span>${escapeHtml(doc.fileName || doc.title || '')}${doc.pages ? ` (${doc.pages} trang)` : ''}</span>
        ${doc.fileUrl ? `<a class="btn btn-outline" href="${escapeHtml(safeUrl(doc.fileUrl) || doc.fileUrl)}" target="_blank" rel="noopener noreferrer">Mở PDF gốc</a>` : ''}
      `;

      // Re-index marks globally
      const marks = [...bodyEl.querySelectorAll('mark.qm-hl')];
      hitCountEl.textContent = marks.length ? `1/${marks.length}` : '0/0';
      activeHit = 0;

      if (scrollToPage && target.pageNum) {
        const slideEl = bodyEl.querySelector(`[data-page="${target.pageNum}"]`);
        if (slideEl && typeof slideEl.scrollIntoView === 'function') {
          slideEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
          return;
        }
      }
      if (marks.length) jumpToHit(0);
    }

    selectEl.addEventListener('change', () => {
      currentDocId = selectEl.value;
      renderDoc(false);
    });
    searchEl.addEventListener('input', () => {
      currentQuery = searchEl.value;
      renderDoc(false);
    });
    wrap.addEventListener('click', e => {
      if (e.target.closest('[data-drawer-close]')) { handle.close(); return; }
      if (e.target.closest('[data-drawer-prev]')) { jumpToHit(activeHit - 1); return; }
      if (e.target.closest('[data-drawer-next]')) { jumpToHit(activeHit + 1); }
    });

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        handle.close();
      }
    }
    document.addEventListener('keydown', onKey);

    document.body.appendChild(wrap);
    const drawerEl = wrap.querySelector('.qm-drawer');
    const resizeHandle = wrap.querySelector('[data-drawer-resize]');
    const splitResize = makeResizableSplit(drawerEl, resizeHandle, 'qm_drawer_width', { mode: 'drawer', minPx: 320, maxPx: 780 });
    renderDoc(true);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        splitResize.destroy();
        wrap.remove();
        if (activeDrawer === handle) activeDrawer = null;
      },
      selectDoc(id) {
        currentDocId = id;
        renderDoc(false);
      },
      setQuery(q) {
        currentQuery = String(q || '');
        if (searchEl) searchEl.value = currentQuery;
        renderDoc(false);
      }
    };
    activeDrawer = handle;
    return handle;
  }

  /* =========================================================================
     4. (#27) PRE-INDEXED INVERTED SEARCH INDEX
     ========================================================================= */
  function tokenizeFolded(foldedStr) {
    return foldedStr.match(/[a-z0-9]+/g) || [];
  }

  function buildSearchableText(q, opts = {}) {
    const Q = getCore();
    const parts = [];
    if (Q && typeof Q.searchable === 'function') {
      parts.push(Q.searchable(q, opts.scope || 'all'));
    } else {
      const textOf = v => (typeof v === 'object' ? v?.text || '' : String(v ?? ''));
      parts.push(
        q.question,
        q.answer,
        q.questionId,
        q.learningBit,
        ...(Array.isArray(q.options) ? q.options.map(textOf) : []),
        ...(Array.isArray(q.correctAnswers) ? q.correctAnswers : []),
        ...(Array.isArray(q.sequenceItems) ? q.sequenceItems.map(textOf) : []),
        ...(Array.isArray(q.correctSequence) ? q.correctSequence.map(textOf) : []),
        ...(Array.isArray(q.steps) ? q.steps.map(textOf) : []),
        ...(Array.isArray(q.matchData?.colA) ? q.matchData.colA.map(textOf) : []),
        ...(Array.isArray(q.matchData?.colB) ? q.matchData.colB.map(textOf) : [])
      );
    }
    if (typeof opts.extraText === 'function') {
      const extra = opts.extraText(q);
      if (extra) parts.push(extra);
    }
    return foldRaw(parts.filter(Boolean).join(' '));
  }

  function lowerBound(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function intersectSorted(a, b) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        out.push(a[i]);
        i++;
        j++;
      } else if (a[i] < b[j]) {
        i++;
      } else {
        j++;
      }
    }
    return out;
  }

  function createSearchIndex(questions = [], opts = {}) {
    const getKey = typeof opts.keyOf === 'function' ? opts.keyOf : keyOf;
    let items = [];
    let keys = [];
    let foldedDocs = [];
    let postings = new Map();
    let vocab = [];
    let vocabDirty = false;

    function addOne(q) {
      const idx = items.length;
      const k = getKey(q) || String(idx);
      const folded = buildSearchableText(q, opts);
      items.push(q);
      keys.push(k);
      foldedDocs.push(folded);

      const seen = new Set();
      const tokens = tokenizeFolded(folded);
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (seen.has(tok)) continue;
        seen.add(tok);
        let list = postings.get(tok);
        if (!list) {
          list = [];
          postings.set(tok, list);
          vocabDirty = true;
        }
        list.push(idx);
      }
    }

    function rebuild(nextQuestions = []) {
      items = [];
      keys = [];
      foldedDocs = [];
      postings = new Map();
      vocab = [];
      vocabDirty = false;
      for (let i = 0; i < nextQuestions.length; i++) {
        if (nextQuestions[i]) addOne(nextQuestions[i]);
      }
      vocab = Array.from(postings.keys()).sort();
      vocabDirty = false;
    }

    function ensureVocab() {
      if (vocabDirty) {
        vocab = Array.from(postings.keys()).sort();
        vocabDirty = false;
      }
    }

    function docsForToken(tok) {
      ensureVocab();
      const exact = postings.get(tok);
      // Find prefix matches via binary search on sorted vocabulary
      const start = lowerBound(vocab, tok);
      const matchedLists = [];
      for (let i = start; i < vocab.length; i++) {
        const w = vocab[i];
        if (!w.startsWith(tok)) break;
        matchedLists.push(postings.get(w));
      }

      if (matchedLists.length === 1) return matchedLists[0];
      if (matchedLists.length > 1) {
        const seen = new Set();
        for (let i = 0; i < matchedLists.length; i++) {
          const lst = matchedLists[i];
          for (let j = 0; j < lst.length; j++) seen.add(lst[j]);
        }
        return Array.from(seen).sort((a, b) => a - b);
      }
      if (exact) return exact;

      // Substring fallback on vocabulary (mid-word substring like "plex" -> "duplex")
      if (tok.length >= 2) {
        const seen = new Set();
        for (let i = 0; i < vocab.length; i++) {
          if (vocab[i].includes(tok)) {
            const lst = postings.get(vocab[i]);
            for (let j = 0; j < lst.length; j++) seen.add(lst[j]);
          }
        }
        if (seen.size) return Array.from(seen).sort((a, b) => a - b);
      }
      return [];
    }

    function nowMs() {
      return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    }

    function search(query, searchOpts = {}) {
      const t0 = nowMs();
      const raw = String(query ?? '').trim();
      const limit = Number.isFinite(searchOpts.limit) && searchOpts.limit > 0 ? searchOpts.limit : Infinity;

      if (!raw) {
        const n = Math.min(items.length, limit);
        const indices = new Array(n);
        const outKeys = new Array(n);
        const outItems = new Array(n);
        for (let i = 0; i < n; i++) {
          indices[i] = i;
          outKeys[i] = keys[i];
          outItems[i] = items[i];
        }
        return {
          indices,
          keys: outKeys,
          keySet: new Set(outKeys),
          items: outItems,
          count: items.length,
          elapsedMs: Math.max(0, nowMs() - t0)
        };
      }

      const rawTerms = raw.match(/"[^"]+"|\S+/g) || [];
      const phrases = [];
      const tokenLists = [];

      for (let i = 0; i < rawTerms.length; i++) {
        const term = rawTerms[i];
        const isQuoted = term.startsWith('"') && term.endsWith('"') && term.length >= 2;
        const inner = foldRaw(isQuoted ? term.slice(1, -1) : term).trim();
        if (!inner) continue;
        const subTokens = tokenizeFolded(inner);
        if (isQuoted || subTokens.length > 1 || inner !== subTokens[0]) {
          phrases.push(inner);
        }
        for (let j = 0; j < subTokens.length; j++) {
          const list = docsForToken(subTokens[j]);
          if (!list.length) {
            return { indices: [], keys: [], keySet: new Set(), items: [], count: 0, elapsedMs: Math.max(0, nowMs() - t0) };
          }
          tokenLists.push(list);
        }
      }

      let candidates;
      if (!tokenLists.length) {
        // Query had only punctuation / symbols
        candidates = [];
        for (let i = 0; i < foldedDocs.length; i++) {
          if (phrases.every(p => foldedDocs[i].includes(p))) candidates.push(i);
        }
      } else {
        tokenLists.sort((a, b) => a.length - b.length);
        candidates = tokenLists[0];
        for (let i = 1; i < tokenLists.length && candidates.length; i++) {
          candidates = intersectSorted(candidates, tokenLists[i]);
        }
        if (phrases.length && candidates.length) {
          candidates = candidates.filter(idx => phrases.every(p => foldedDocs[idx].includes(p)));
        }
      }

      const totalCount = candidates.length;
      const sliced = candidates.length > limit ? candidates.slice(0, limit) : candidates;
      const outKeys = sliced.map(i => keys[i]);
      const outItems = sliced.map(i => items[i]);

      return {
        indices: sliced,
        keys: outKeys,
        keySet: new Set(outKeys),
        items: outItems,
        count: totalCount,
        elapsedMs: Math.max(0, nowMs() - t0)
      };
    }

    rebuild(questions);

    return {
      get size() { return items.length; },
      search,
      matchKeys(query) { return search(query).keySet; },
      matchIndices(query) { return search(query).indices; },
      matchItems(query) { return search(query).items; },
      add(q) { if (q) addOne(q); },
      rebuild
    };
  }

  /* =========================================================================
     5. (#4) COMMAND PALETTE (Ctrl+K / Cmd+K)
     ========================================================================= */
  function scoreCommand(cmd, terms) {
    if (!terms.length) return 1;
    const titleF = foldRaw(cmd.title || '');
    const subF = foldRaw(`${cmd.subtitle || ''} ${cmd.category || ''} ${(cmd.keywords || []).join(' ')}`);
    let score = 0;
    for (const t of terms) {
      if (titleF.startsWith(t)) score += 6;
      else if (titleF.includes(t)) score += 4;
      else if (subF.includes(t)) score += 2;
      else return 0;
    }
    return score;
  }

  function initCommandPalette(getCommands, opts = {}) {
    if (!hasDom()) {
      return { open() {}, close() {}, toggle() {}, isOpen: () => false, destroy() {} };
    }

    let overlayEl = null;
    let activeIdx = 0;
    let currentItems = [];

    function resolveItems(query) {
      let raw = [];
      try {
        raw = typeof getCommands === 'function' ? (getCommands(query) || []) : (Array.isArray(getCommands) ? getCommands : []);
      } catch (_) {
        raw = [];
      }
      const q = String(query || '').trim();
      const terms = q ? foldRaw(q).split(/\s+/).filter(Boolean) : [];
      const filtered = [];
      for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item) continue;
        if (item.preFiltered || !terms.length) {
          filtered.push({ item, score: 100 - i * 0.001 });
        } else {
          const s = scoreCommand(item, terms);
          if (s > 0) filtered.push({ item, score: s });
        }
      }
      if (terms.length) filtered.sort((a, b) => b.score - a.score);
      const maxItems = opts.maxResults || 40;
      return filtered.slice(0, maxItems).map(x => x.item);
    }

    function renderList(query) {
      if (!overlayEl) return;
      const listEl = overlayEl.querySelector('[data-cp-list]');
      const metaEl = overlayEl.querySelector('[data-cp-meta]');
      currentItems = resolveItems(query);
      if (activeIdx >= currentItems.length) activeIdx = Math.max(0, currentItems.length - 1);
      metaEl.textContent = `${currentItems.length} kết quả`;

      if (!currentItems.length) {
        listEl.innerHTML = '<div class="qm-palette-empty">Không tìm thấy lệnh, chủ đề, giáo trình hay câu hỏi phù hợp.</div>';
        return;
      }

      let lastCat = null;
      const html = [];
      currentItems.forEach((cmd, idx) => {
        const cat = cmd.category || 'Thao tác';
        if (cat !== lastCat) {
          html.push(`<div class="qm-palette-group">${escapeHtml(cat)}</div>`);
          lastCat = cat;
        }
        html.push(`
          <button type="button" class="qm-palette-item${idx === activeIdx ? ' is-active' : ''}" data-cp-idx="${idx}" role="option" aria-selected="${idx === activeIdx}">
            <span class="qm-palette-item-main">
              <span class="qm-palette-item-title">${escapeHtml(cmd.title || '')}</span>
              ${cmd.subtitle ? `<span class="qm-palette-item-sub">${escapeHtml(cmd.subtitle)}</span>` : ''}
            </span>
            ${cmd.shortcut ? `<kbd class="qm-kbd">${escapeHtml(cmd.shortcut)}</kbd>` : ''}
          </button>
        `);
      });
      listEl.innerHTML = html.join('');
    }

    function updateHighlight() {
      if (!overlayEl) return;
      const btns = overlayEl.querySelectorAll('[data-cp-idx]');
      btns.forEach(btn => {
        const isAct = Number(btn.dataset.cpIdx) === activeIdx;
        btn.classList.toggle('is-active', isAct);
        btn.setAttribute('aria-selected', String(isAct));
        if (isAct && typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'nearest' });
      });
    }

    function executeActive() {
      const cmd = currentItems[activeIdx];
      if (!cmd) return;
      close();
      if (typeof cmd.run === 'function') cmd.run(cmd);
    }

    function close() {
      if (!overlayEl) return;
      overlayEl.remove();
      overlayEl = null;
    }

    function open(initialQuery = '') {
      if (overlayEl) {
        const inp = overlayEl.querySelector('[data-cp-input]');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      activeIdx = 0;
      overlayEl = document.createElement('div');
      overlayEl.className = 'qm-modal-backdrop qm-palette-backdrop';
      overlayEl.setAttribute('role', 'dialog');
      overlayEl.setAttribute('aria-modal', 'true');
      overlayEl.setAttribute('aria-label', 'Bảng lệnh nhanh');
      overlayEl.innerHTML = `
        <div class="qm-palette">
          <div class="qm-palette-head">
            <input type="search" class="qm-palette-input" data-cp-input placeholder="Tìm câu hỏi, chủ đề, công cụ Lab, giáo trình hoặc thao tác..." value="${escapeHtml(initialQuery)}" autocomplete="off" spellcheck="false">
            <kbd class="qm-kbd">Esc</kbd>
          </div>
          <div class="qm-palette-list" data-cp-list role="listbox"></div>
          <div class="qm-palette-foot">
            <span><kbd class="qm-kbd">↑</kbd> <kbd class="qm-kbd">↓</kbd> di chuyển, <kbd class="qm-kbd">Enter</kbd> mở, <kbd class="qm-kbd">Esc</kbd> đóng</span>
            <span data-cp-meta></span>
          </div>
        </div>
      `;

      const input = overlayEl.querySelector('[data-cp-input]');
      input.addEventListener('input', () => {
        activeIdx = 0;
        renderList(input.value);
      });
      input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (currentItems.length) { activeIdx = (activeIdx + 1) % currentItems.length; updateHighlight(); }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (currentItems.length) { activeIdx = (activeIdx - 1 + currentItems.length) % currentItems.length; updateHighlight(); }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          executeActive();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      });

      overlayEl.addEventListener('click', e => {
        if (e.target === overlayEl) { close(); return; }
        const btn = e.target.closest('[data-cp-idx]');
        if (btn) {
          activeIdx = Number(btn.dataset.cpIdx);
          executeActive();
        }
      });

      overlayEl.addEventListener('mousemove', e => {
        const btn = e.target.closest('[data-cp-idx]');
        if (!btn) return;
        const idx = Number(btn.dataset.cpIdx);
        if (idx !== activeIdx) {
          activeIdx = idx;
          updateHighlight();
        }
      });

      document.body.appendChild(overlayEl);
      renderList(initialQuery);
      input.focus();
    }

    function onGlobalKey(e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        if (overlayEl) close();
        else open();
      }
    }

    document.addEventListener('keydown', onGlobalKey);

    return {
      open,
      close,
      toggle() { if (overlayEl) close(); else open(); },
      isOpen() { return !!overlayEl; },
      destroy() {
        close();
        document.removeEventListener('keydown', onGlobalKey);
      }
    };
  }

  function openCommandPalette(getCommands, opts) {
    const inst = initCommandPalette(getCommands, opts);
    inst.open();
    return inst;
  }

  /* =========================================================================
     5B. INSTANT QUESTION FINDER (Ctrl+F / Cmd+F)
     ========================================================================= */
  function rankQuickFinderHits(questions = [], query = '', opts = {}) {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const list = Array.isArray(questions) ? questions : [];
    const getAnswer = typeof opts.getAnswer === 'function' ? opts.getAnswer : (q => ({ text: q?.answer || '', locked: false }));
    const getKey = typeof opts.getKey === 'function' ? opts.getKey : keyOf;
    const getType = typeof opts.getType === 'function'
      ? opts.getType
      : (q => (getCore()?.typeOf ? getCore().typeOf(q) : (q?.type || 'multiplechoice')));
    const filterType = String(opts.filterType || 'all');
    const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : 24;
    const raw = String(query ?? '').trim();
    const cleanForIndex = raw.replace(/^#(?=\d)/, '').trim();
    const foldedQ = foldRaw(cleanForIndex);
    const idQuery = /^#?(\d{2,10})$/.exec(raw)?.[1] || '';
    const terms = (cleanForIndex.match(/"[^"]+"|\S+/g) || [])
      .map(t => t.replace(/^"|"$/g, '').trim())
      .filter(Boolean);
    const foldedTokens = tokenizeFolded(foldedQ);

    let candidates;
    if (!cleanForIndex) {
      candidates = list;
    } else if (opts.searchIndex && typeof opts.searchIndex.search === 'function') {
      const idxRes = opts.searchIndex.search(cleanForIndex);
      candidates = idxRes.items || [];
      // If user typed a pure numeric ID that wasn't matched by searchIndex extraText, check direct IDs too
      if (!candidates.length && idQuery) {
        candidates = list.filter(q => String(q?.questionId || '').includes(idQuery));
      }
    } else {
      candidates = list.filter(q => {
        const hay = buildSearchableText(q, { extraText: opts.extraText });
        return foldedTokens.length ? foldedTokens.every(tok => hay.includes(tok)) : hay.includes(foldedQ);
      });
    }

    const scored = [];
    for (let i = 0; i < candidates.length; i++) {
      const q = candidates[i];
      if (!q) continue;
      const qType = getType(q);
      const ansInfo = getAnswer(q) || {};
      const locked = !!ansInfo.locked;
      if (filterType === 'locked') {
        if (!locked) continue;
      } else if (filterType !== 'all' && qType !== filterType) {
        continue;
      }

      const ansText = String(ansInfo.text || '').trim();
      let score = locked ? 12 : (ansText ? 4 : 0);
      if (cleanForIndex) {
        const stemFolded = foldRaw(q.question || '');
        const ansFolded = ansText ? foldRaw(ansText) : '';
        const qid = String(q.questionId || '');
        if (idQuery && qid === idQuery) score += 160;
        else if (idQuery && qid.includes(idQuery)) score += 90;
        if (foldedQ && stemFolded.includes(foldedQ)) score += 85;
        if (foldedTokens.length && foldedTokens.every(tok => stemFolded.includes(tok))) score += 45;
        if (foldedQ && ansFolded && ansFolded.includes(foldedQ)) score += 30;
        else if (foldedTokens.length && ansFolded && foldedTokens.every(tok => ansFolded.includes(tok))) score += 18;
      }
      scored.push({
        q,
        key: getKey(q),
        type: qType,
        answerText: ansText,
        locked,
        hasDraft: Boolean(ansInfo.hasDraft || ansText),
        score,
        order: i
      });
    }

    if (cleanForIndex) {
      scored.sort((a, b) => (b.score - a.score) || (a.order - b.order));
    }
    const total = scored.length;
    const hits = scored.length > limit ? scored.slice(0, limit) : scored;
    const elapsedMs = Math.max(0, (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0);
    return { hits, total, totalBank: list.length, elapsedMs, terms };
  }

  function initQuickFinder(opts = {}) {
    if (!hasDom()) {
      return { open() {}, close() {}, toggle() {}, isOpen: () => false, refresh() {}, destroy() {} };
    }

    let barEl = null;
    let inputEl = null;
    let countEl = null;
    let prevBtn = null;
    let nextBtn = null;
    let activeIdx = 0;
    let totalMatches = 0;
    let currentQuery = '';
    let ownedQuery = false;
    let fScope = 'all', fType = 'all', fState = 'all';
    let resultsEl = null;
    let typeTimer = 0;
    // Gõ liên tục chỉ tìm một lần sau khi dừng ~140ms (mỗi lần tìm vẽ lại cả trang thẻ nên gõ từng phím sẽ bị giật).
    const flushTyping = () => { if (typeTimer) { clearTimeout(typeTimer); typeTimer = 0; if (inputEl) runSearch(inputEl.value); } };

    const getSelectedPageText = () => {
      try {
        const txt = String(window.getSelection?.()?.toString() || '').replace(/\s+/g, ' ').trim();
        return txt.length >= 2 && txt.length <= 80 ? txt : '';
      } catch { return ''; }
    };

    function updateCounter() {
      if (!countEl) return;
      const hasQ = Boolean(currentQuery.trim());
      if (!hasQ) {
        const bankTotal = typeof opts.getTotalBank === 'function' ? Number(opts.getTotalBank() || 0) : 0;
        countEl.textContent = `${bankTotal} câu`;
        countEl.classList.remove('is-empty');
      } else if (totalMatches > 0) {
        activeIdx = Math.max(0, Math.min(activeIdx, totalMatches - 1));
        countEl.textContent = `${activeIdx + 1}/${totalMatches}`;
        countEl.classList.remove('is-empty');
      } else {
        activeIdx = 0;
        countEl.textContent = '0/0';
        countEl.classList.add('is-empty');
      }
      const navDisabled = !hasQ || totalMatches <= 1;
      if (prevBtn) prevBtn.disabled = navDisabled;
      if (nextBtn) nextBtn.disabled = navDisabled;
    }

    function runSearch(queryText, { navigateFirst = true } = {}) {
      currentQuery = String(queryText ?? '');
      ownedQuery = true;
      totalMatches = typeof opts.onSearch === 'function' ? Number(opts.onSearch(currentQuery, { scope: fScope, type: fType, state: fState }) || 0) : 0;
      activeIdx = 0;
      updateCounter();
      if (navigateFirst && currentQuery.trim() && totalMatches > 0) {
        opts.onNavigate?.(0, { scroll: true });
      } else {
        opts.onNavigate?.(-1, { scroll: false });
      }
      renderResults();
    }

    // Danh sách kết quả nhanh: đoạn trích có tô sáng, loại câu, trạng thái và trang; bấm hoặc dùng phím mũi tên để nhảy tới câu.
    function renderResults() {
      if (!resultsEl) return;
      if (!currentQuery.trim()) { resultsEl.innerHTML = '<p class="qm-find-hint">Gõ để tìm trong đề, lựa chọn và đáp án. Dùng mũi tên lên xuống để chọn, Enter để nhảy tới câu.</p>'; return; }
      if (totalMatches <= 0) { resultsEl.innerHTML = '<p class="qm-find-hint">Không có câu nào khớp. Thử bỏ bớt bộ lọc hoặc đổi từ khóa.</p>'; return; }
      const size = 40;
      const start = Math.max(0, Math.min(activeIdx - 6, totalMatches - size));
      let html = '';
      for (let i = start; i < Math.min(totalMatches, start + size); i++) {
        const h = typeof opts.getHitInfo === 'function' ? opts.getHitInfo(i) : null;
        if (!h) continue;
        html += `<button type="button" class="qm-find-hit${i === activeIdx ? ' is-active' : ''}" data-find-hit="${i}" role="option" aria-selected="${i === activeIdx}"><span class="qm-find-hit-meta"><span class="qm-find-hit-id">${escapeHtml(h.id || '')}</span><span class="qm-find-hit-type">${escapeHtml(h.type || '')}</span><span class="qm-find-hit-state is-${escapeHtml(h.state || 'none')}">${escapeHtml(h.stateLabel || '')}</span><span class="qm-find-hit-page">Trang ${escapeHtml(String(h.page || 1))}</span></span><span class="qm-find-hit-snippet">${h.snippetHtml || ''}</span></button>`;
      }
      resultsEl.innerHTML = html + (totalMatches > size ? `<p class="qm-find-more">Hiển thị ${size} quanh kết quả đang chọn, tổng ${totalMatches} câu khớp.</p>` : '');
      const act = resultsEl.querySelector?.('.qm-find-hit.is-active');
      if (act?.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
    }

    function step(delta) {
      if (!currentQuery.trim() || totalMatches <= 0) return;
      activeIdx = (activeIdx + delta + totalMatches) % totalMatches;
      updateCounter();
      opts.onNavigate?.(activeIdx, { scroll: true });
      renderResults();
    }

    function close(closeOpts = {}) {
      if (!barEl) return;
      clearTimeout(typeTimer); typeTimer = 0;
      const shouldClear = closeOpts.clearQuery !== undefined ? Boolean(closeOpts.clearQuery) : ownedQuery;
      barEl.remove();
      barEl = null;
      inputEl = null;
      countEl = null;
      prevBtn = null;
      nextBtn = null;
      resultsEl = null;
      activeIdx = 0;
      totalMatches = 0;
      currentQuery = '';
      ownedQuery = false;
      opts.onClose?.({ clearQuery: shouldClear });
    }

    function open(initialQuery = '') {
      const seed = String(initialQuery || '').trim();
      if (barEl && inputEl) {
        if (seed && seed !== inputEl.value.trim()) {
          inputEl.value = seed;
          runSearch(seed);
        }
        inputEl.focus();
        inputEl.select?.();
        return;
      }

      const existingQuery = typeof opts.getQuery === 'function' ? String(opts.getQuery() || '').trim() : '';
      const startVal = seed || existingQuery;

      barEl = document.createElement('div');
      barEl.className = 'qm-find-bar';
      barEl.setAttribute('role', 'search');
      barEl.setAttribute('aria-label', 'Tìm nhanh trong Kho câu hỏi (Ctrl+F)');

      const bankTotal = typeof opts.getTotalBank === 'function' ? Number(opts.getTotalBank() || 0) : 0;
      const chip = (attr, val, label, on) => `<button type="button" class="qm-find-chip${on ? ' is-on' : ''}" ${attr}="${val}" aria-pressed="${on ? 'true' : 'false'}">${label}</button>`;
      barEl.innerHTML = `
        <div class="qm-find-row">
          <span class="qm-find-icon" aria-hidden="true">${icon('search', 15)}</span>
          <input type="search" id="qm-find-input" class="qm-find-input" placeholder="Tìm trong ${bankTotal} câu (không dấu, #ID)..." autocomplete="off" spellcheck="false" aria-label="Tìm câu hỏi trong Kho">
          <span class="qm-find-count qm-mono" id="qm-find-count" aria-live="polite">${bankTotal} câu</span>
          <span class="qm-find-sep" aria-hidden="true"></span>
          <button type="button" class="qm-find-btn" data-find-prev title="Kết quả trước (Shift+Enter)" aria-label="Kết quả trước">↑</button>
          <button type="button" class="qm-find-btn" data-find-next title="Kết quả kế tiếp (Enter)" aria-label="Kết quả kế tiếp">↓</button>
          <button type="button" class="qm-find-btn is-close" data-find-close title="Đóng thanh tìm (Esc)" aria-label="Đóng thanh tìm kiếm">×</button>
        </div>
        <div class="qm-find-filters" data-find-filters>
          <span class="qm-find-group" role="group" aria-label="Tìm trong">${chip('data-find-scope', 'all', 'Đề và đáp án', true)}${chip('data-find-scope', 'question', 'Chỉ đề', false)}${chip('data-find-scope', 'answer', 'Chỉ đáp án', false)}</span>
          <span class="qm-find-group" role="group" aria-label="Dạng câu">${chip('data-find-type', 'all', 'Mọi dạng', true)}${chip('data-find-type', 'multiplechoice', 'Trắc nghiệm', false)}${chip('data-find-type', 'match', 'Nối cột', false)}${chip('data-find-type', 'sequences', 'Sắp xếp', false)}${chip('data-find-type', 'fill', 'Điền từ', false)}</span>
          <span class="qm-find-group" role="group" aria-label="Trạng thái">${chip('data-find-state', 'all', 'Mọi trạng thái', true)}${chip('data-find-state', 'locked', 'Đã chốt', false)}${chip('data-find-state', 'draft', 'Đáp án tạm', false)}${chip('data-find-state', 'none', 'Chưa có', false)}</span>
        </div>
        <div class="qm-find-results" data-find-results role="listbox" aria-label="Kết quả tìm kiếm"></div>
      `;

      resultsEl = barEl.querySelector('[data-find-results]');
      inputEl = barEl.querySelector('#qm-find-input');
      countEl = barEl.querySelector('#qm-find-count');
      prevBtn = barEl.querySelector('[data-find-prev]');
      nextBtn = barEl.querySelector('[data-find-next]');

      inputEl.value = startVal;
      inputEl.addEventListener('input', () => { clearTimeout(typeTimer); typeTimer = setTimeout(() => { typeTimer = 0; if (inputEl) runSearch(inputEl.value); }, 140); });
      inputEl.addEventListener('keydown', e => {
        if (e.key !== 'Escape') flushTyping();
        if (e.key === 'Escape') {
          clearTimeout(typeTimer); typeTimer = 0;
          e.preventDefault();
          close({ clearQuery: true });
        } else if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          step(-1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          step(1);
        } else if (e.key === 'ArrowDown' && !e.altKey) {
          e.preventDefault();
          step(1);
        } else if (e.key === 'ArrowUp' && !e.altKey) {
          e.preventDefault();
          step(-1);
        } else if (e.key === 'ArrowDown' && e.altKey) {
          e.preventDefault();
          step(1);
        } else if (e.key === 'ArrowUp' && e.altKey) {
          e.preventDefault();
          step(-1);
        }
      });

      barEl.addEventListener('click', e => {
        if (e.target.closest('[data-find-close]')) {
          close({ clearQuery: true });
        } else if (e.target.closest('[data-find-hit]')) {
          const idx = Number(e.target.closest('[data-find-hit]').dataset.findHit);
          if (Number.isFinite(idx) && idx >= 0 && idx < totalMatches) {
            activeIdx = idx;
            updateCounter();
            opts.onNavigate?.(idx, { scroll: true });
            renderResults();
          }
        } else if (e.target.closest('[data-find-scope], [data-find-type], [data-find-state]')) {
          clearTimeout(typeTimer); typeTimer = 0;
          const b = e.target.closest('[data-find-scope], [data-find-type], [data-find-state]');
          if (b.dataset.findScope) fScope = b.dataset.findScope;
          else if (b.dataset.findType) fType = b.dataset.findType;
          else if (b.dataset.findState) fState = b.dataset.findState;
          const group = b.parentElement;
          (group?.querySelectorAll?.('.qm-find-chip') || []).forEach(c => { const on = c === b; c.classList.toggle('is-on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
          runSearch(inputEl?.value || currentQuery, { navigateFirst: true });
          inputEl?.focus();
        } else if (e.target.closest('[data-find-prev]')) {
          step(-1);
          inputEl?.focus();
        } else if (e.target.closest('[data-find-next]')) {
          step(1);
          inputEl?.focus();
        }
      });

      document.body.appendChild(barEl);
      if (startVal) {
        ownedQuery = Boolean(seed);
        runSearch(startVal, { navigateFirst: true });
      } else {
        currentQuery = '';
        totalMatches = 0;
        updateCounter();
        renderResults();
      }
      inputEl.focus();
      if (startVal) inputEl.select?.();
    }

    function onGlobalKey(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'f') {
        if (typeof opts.isEnabled === 'function' && !opts.isEnabled()) return;
        e.preventDefault();
        if (barEl && inputEl) {
          inputEl.focus();
          inputEl.select?.();
        } else {
          open(getSelectedPageText());
        }
        return;
      }
      if (e.key === 'Escape' && barEl && !document.querySelector('.qm-modal-backdrop')) {
        e.preventDefault();
        close({ clearQuery: true });
      }
    }

    document.addEventListener('keydown', onGlobalKey);
    return {
      open,
      close,
      toggle() { if (barEl) close({ clearQuery: true }); else open(getSelectedPageText()); },
      isOpen() { return !!barEl; },
      refresh() {
        if (!barEl || !inputEl) return;
        const latestQ = typeof opts.getQuery === 'function' ? String(opts.getQuery() || '') : currentQuery;
        if (document.activeElement !== inputEl && inputEl.value !== latestQ) {
          inputEl.value = latestQ;
        }
        currentQuery = inputEl.value;
        totalMatches = typeof opts.getMatchCount === 'function' ? Number(opts.getMatchCount() || 0) : totalMatches;
        updateCounter();
      },
      destroy() {
        close({ clearQuery: false });
        document.removeEventListener('keydown', onGlobalKey);
      }
    };
  }

  /* =========================================================================
     6. (#5) KEYBOARD-FIRST REVIEW CONTROLLER & CHEATSHEET MODAL
     ========================================================================= */
  const SHORTCUT_LIST = [
    { key: 'Ctrl + F', desc: 'Tìm câu hỏi siêu nhanh toàn Kho kèm đáp án tức thì' },
    { key: 'Ctrl + K', desc: 'Mở bảng lệnh nhanh (Command Palette)' },
    { key: 'J / K', desc: 'Chuyển xuống / lên câu hỏi kế tiếp hoặc trước đó' },
    { key: '1 - 4', desc: 'Chọn nhanh phương án 1 đến 4 của câu đang đánh dấu' },
    { key: 'A', desc: 'Hỏi AI giải câu hỏi hiện tại' },
    { key: 'V', desc: 'Kiểm định chéo câu hỏi hiện tại' },
    { key: 'L', desc: 'Chốt hoặc bỏ chốt đáp án câu hiện tại' },
    { key: 'X', desc: 'Chọn / bỏ chọn câu để thao tác hàng loạt' },
    { key: '?', desc: 'Mở hoặc đóng bảng phím tắt này' },
    { key: 'Esc', desc: 'Đóng hộp thoại hoặc ngăn trượt đang mở' }
  ];

  let activeShortcutsModal = null;

  const SHORTCUT_GROUPS = [
    {
      title: 'Điều hướng',
      items: [
        { key: 'J / K', desc: 'Câu kế tiếp / trước đó' },
        { key: '← / →', desc: 'Chuyển câu trong Luyện tập & Rà soát' },
        { key: '[', desc: 'Thu gọn / mở thanh bộ lọc bên trái' },
        { key: 'Esc', desc: 'Đóng hộp thoại hoặc ngăn trượt' }
      ]
    },
    {
      title: 'Chấm & Chốt',
      items: [
        { key: '1 - 4', desc: 'Chọn nhanh phương án 1 đến 4' },
        { key: 'L', desc: 'Chốt hoặc bỏ chốt đáp án' },
        { key: 'X', desc: 'Chọn / bỏ chọn thao tác hàng loạt' },
        { key: 'Ctrl + Z', desc: 'Hoàn tác thao tác vừa thực hiện' }
      ]
    },
    {
      title: 'AI & Tra cứu',
      items: [
        { key: 'A', desc: 'Hỏi AI giải câu hiện tại' },
        { key: 'V', desc: 'Kiểm định chéo câu hiện tại' },
        { key: 'F', desc: 'Gắn cờ câu trong Luyện tập / Thi thử' },
        { key: 'Space', desc: 'Lật thẻ Flashcard / hiện đáp án trình chiếu' }
      ]
    },
    {
      title: 'Giao diện & Lệnh',
      items: [
        { key: 'Ctrl + F', desc: 'Tìm nhanh câu hỏi & đáp án toàn Kho (<2ms)' },
        { key: 'Ctrl + K', desc: 'Mở bảng lệnh nhanh (Command Palette)' },
        { key: '?', desc: 'Mở / đóng sơ đồ phím tắt' },
        { key: '+ / - / 0', desc: 'Phóng to / thu nhỏ / đặt lại Lightbox' },
        { key: 'Alt + V', desc: 'Bật / tắt lớp phủ trên LMS' }
      ]
    }
  ];

  function openShortcutsModal() {
    if (!hasDom()) return null;
    if (activeShortcutsModal) {
      activeShortcutsModal.close();
      return null;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Sơ đồ phím tắt ôn tập nhanh');
    backdrop.innerHTML = `
      <div class="qm-modal qm-shortcuts-modal qm-keycap-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Sơ đồ phím tắt bàn phím</h3>
            <p class="qm-modal-sub">Tự động bỏ qua khi con trỏ đang nằm trong ô nhập liệu hoặc tìm kiếm.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-keycap-grid">
            ${SHORTCUT_GROUPS.map(g => `
              <section class="qm-keycap-group">
                <h4>${escapeHtml(g.title)}</h4>
                <div class="qm-shortcuts-grid">
                  ${g.items.map(s => `
                    <div class="qm-shortcut-row">
                      <kbd class="qm-kbd qm-keycap-pill">${escapeHtml(s.key)}</kbd>
                      <span>${escapeHtml(s.desc)}</span>
                    </div>
                  `).join('')}
                </div>
              </section>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        handle.close();
      }
    }
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) handle.close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const focusTrap = trapFocus(backdrop);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        focusTrap.release();
        backdrop.remove();
        if (activeShortcutsModal === handle) activeShortcutsModal = null;
      }
    };
    activeShortcutsModal = handle;
    return handle;
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    if (typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"]')) {
      return true;
    }
    return false;
  }

  function initKeyboardReview(handlers = {}) {
    const doc = handlers.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) {
      return { focusIndex() {}, getActiveIndex: () => -1, getActiveCard: () => null, clearActive() {}, openHelp() {}, destroy() {} };
    }

    let activeIndex = -1;

    function getCards() {
      if (typeof handlers.getCards === 'function') return handlers.getCards() || [];
      if (typeof doc.querySelectorAll === 'function') {
        return [...doc.querySelectorAll('#bank-items-grid .kho-card, #bank-items-grid .qm-compact-row')];
      }
      return [];
    }

    function clearActive() {
      if (typeof doc.querySelectorAll === 'function') {
        doc.querySelectorAll('.qm-kbd-active').forEach(el => el.classList.remove('qm-kbd-active'));
      }
      activeIndex = -1;
    }

    function focusIndex(idx) {
      const cards = getCards();
      if (!cards.length) { activeIndex = -1; return null; }
      const next = Math.max(0, Math.min(cards.length - 1, idx));
      cards.forEach((c, i) => c.classList && c.classList.toggle('qm-kbd-active', i === next));
      activeIndex = next;
      const card = cards[next];
      if (card && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      if (typeof handlers.onFocus === 'function') {
        handlers.onFocus({ index: next, card, key: card?.dataset?.key || '' });
      }
      return card;
    }

    function getActiveCard() {
      const cards = getCards();
      if (!cards.length) return null;
      if (activeIndex < 0 || activeIndex >= cards.length) {
        const existing = cards.findIndex(c => c.classList?.contains('qm-kbd-active'));
        if (existing >= 0) activeIndex = existing;
        else return null;
      }
      return cards[activeIndex] || null;
    }

    function ensureActiveCard() {
      return getActiveCard() || focusIndex(0);
    }

    function onKeyDown(e) {
      if (!e || e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (typeof handlers.isEnabled === 'function' && !handlers.isEnabled()) return;
      // Do not intercept while another modal (lightbox / palette / analytics / diff) is open
      if (typeof doc.querySelector === 'function' && doc.querySelector('.qm-modal-backdrop') && e.key !== '?') {
        return;
      }

      const rawKey = String(e.key || '');
      const key = rawKey.toLowerCase();

      if (rawKey === '?') {
        e.preventDefault();
        if (typeof handlers.onHelp === 'function') handlers.onHelp();
        else openShortcutsModal();
        return;
      }

      if (key === 'j') {
        e.preventDefault();
        focusIndex(activeIndex < 0 ? 0 : activeIndex + 1);
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        focusIndex(activeIndex <= 0 ? 0 : activeIndex - 1);
        return;
      }

      if (/^[1-4]$/.test(key)) {
        const card = ensureActiveCard();
        if (!card) return;
        e.preventDefault();
        const optIdx = Number(key) - 1;
        const ctx = { index: activeIndex, card, key: card.dataset?.key || '', optionIndex: optIdx };
        if (typeof handlers.onPickOption === 'function') {
          handlers.onPickOption(optIdx, ctx);
        } else if (typeof card.querySelectorAll === 'function') {
          const inputs = [...card.querySelectorAll('.raw-options input[data-choice]:not(:disabled), .mc-option-card')];
          const target = inputs[optIdx];
          if (target && typeof target.click === 'function') target.click();
        }
        return;
      }

      if (key === 'a' || key === 'v' || key === 'l' || key === 'x') {
        const card = ensureActiveCard();
        if (!card) return;
        e.preventDefault();
        const ctx = { index: activeIndex, card, key: card.dataset?.key || '' };

        if (key === 'a') {
          if (typeof handlers.onAskAI === 'function') handlers.onAskAI(ctx);
          else card.querySelector?.('[data-ai-ask]')?.click?.();
        } else if (key === 'v') {
          if (typeof handlers.onVerify === 'function') handlers.onVerify(ctx);
          else card.querySelector?.('[data-ai-verify]')?.click?.();
        } else if (key === 'l') {
          if (typeof handlers.onLock === 'function') handlers.onLock(ctx);
          else (card.querySelector?.('[data-lock]') || card.querySelector?.('[data-unlock]'))?.click?.();
        } else if (key === 'x') {
          if (typeof handlers.onToggleSelect === 'function') handlers.onToggleSelect(ctx);
          else card.querySelector?.('[data-select]')?.click?.();
        }
      }
    }

    doc.addEventListener('keydown', onKeyDown);

    return {
      focusIndex,
      getActiveIndex() { return activeIndex; },
      getActiveCard,
      clearActive,
      openHelp: openShortcutsModal,
      destroy() {
        doc.removeEventListener('keydown', onKeyDown);
        clearActive();
      }
    };
  }

  /* =========================================================================
     7. (#6, #24) COMPACT TABLE VIEW RENDERER + SORTABLE HEADERS + HOVER PREVIEW
     ========================================================================= */
  function renderCompactHeader(opts = {}) {
    const sortKey = opts.sortKey || '';
    const sortDir = opts.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBtn = (col, label, extraCls = '') => {
      const active = sortKey === col;
      const ariaSort = active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
      const arrow = active ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '';
      return `<button type="button" class="qm-sort-btn${active ? ' is-sorted' : ''}${extraCls ? ' ' + extraCls : ''}" data-sort-col="${escapeHtml(col)}" aria-sort="${ariaSort}">${escapeHtml(label)}<span class="qm-sort-dir" aria-hidden="true">${arrow}</span></button>`;
    };
    return `
      <div class="qm-compact-head" role="row">
        <span class="qm-ch-num">${sortBtn('id', '#')}</span>
        <span class="qm-ch-type">${sortBtn('type', 'Dạng')} / ${sortBtn('topic', 'Chủ đề')}</span>
        <span class="qm-ch-q">Câu hỏi</span>
        <span class="qm-ch-ans">${sortBtn('conf', 'Đáp án / Độ tin cậy')}</span>
        <span class="qm-ch-state">${sortBtn('status', 'Trạng thái')}</span>
        <span class="qm-ch-actions">Thao tác</span>
      </div>
    `;
  }

  function renderCompactRow(q, meta = {}) {
    const key = meta.key || keyOf(q);
    const type = typeOf(q);
    const typeLabel = meta.typeLabel || TYPE_LABELS[type] || type;
    const state = meta.inDeleted ? 'deleted' : (meta.state || 'none');
    const stateLabel = meta.stateLabel || STATE_LABELS[state] || state;
    const num = meta.index != null ? meta.index : '';
    const topic = meta.topic || resolveTopicName(q, meta.topicNames);
    const answerPreview = meta.answerPreview !== undefined
      ? meta.answerPreview
      : formatAnswerValue(q, meta.draft?.value || answerValueFromQuestion(q));
    const selectedAttr = meta.selected ? ' checked' : '';
    const hasImg = meta.hasImages !== undefined ? meta.hasImages : !!(q?.images?.length || q?.imageUrl);
    const stateMod = meta.disputed ? ' is-alert' : (state === 'locked' ? ' is-locked' : state === 'draft' ? ' is-draft-quiet' : '');
    const rowMod = meta.disputed ? ' is-alert' : (state === 'locked' ? ' is-locked' : '');

    const badges = [];
    if (hasImg) badges.push('<span class="qm-mini-tag">Ảnh</span>');
    if (meta.disputed) badges.push('<span class="qm-mini-tag is-warn">Kiểm tra</span>');
    if (meta.familyBadge) badges.push(`<span class="qm-mini-tag">${escapeHtml(meta.familyBadge)}</span>`);

    const actions = meta.inDeleted
      ? '<button type="button" class="btn btn-outline qm-row-btn" data-restore>Khôi phục</button>'
      : [
          state !== 'locked' ? '<button type="button" class="btn btn-outline qm-row-btn" data-ai-ask title="Hỏi AI (A)">AI</button>' : '',
          state === 'draft' ? '<button type="button" class="btn btn-outline qm-row-btn" data-ai-verify title="Kiểm định (V)">Kiểm</button>' : '',
          state === 'locked'
            ? '<button type="button" class="btn btn-outline qm-row-btn" data-unlock title="Bỏ chốt (L)">Mở chốt</button>'
            : '<button type="button" class="btn btn-outline btn-lock-subtle qm-row-btn" data-lock title="Chốt đáp án (L)">Chốt</button>',
          '<button type="button" class="btn btn-outline qm-row-btn" data-open-syllabus title="Xem slide liên quan">Slide</button>',
          '<button type="button" class="btn btn-outline qm-row-btn" data-open-diff title="So sánh / Lịch sử">Diff</button>'
        ].filter(Boolean).join('');

    return `
      <article class="qm-compact-row kho-card state-${escapeHtml(state)}${rowMod}" data-key="${escapeHtml(key)}" data-type="${escapeHtml(type)}" role="row">
        <div class="qm-compact-cell qm-cc-num" role="cell">
          <label class="kho-pick" title="Chọn câu này">
            <input type="checkbox" data-select${selectedAttr} aria-label="Chọn câu ${escapeHtml(String(num))}">
            <span class="kho-num">${escapeHtml(String(num))}</span>
          </label>
        </div>
        <div class="qm-compact-cell qm-cc-type" role="cell">
          <span class="q-type-badge">${escapeHtml(typeLabel)}</span>
          <span class="qm-compact-topic" title="${escapeHtml(topic)}">${escapeHtml(topic)}</span>
        </div>
        <div class="qm-compact-cell qm-cc-q" role="cell">
          <div class="qm-compact-stem" title="${escapeHtml(q?.question || '')}">${formatAcademicText(q?.question || '')}</div>
          ${badges.length ? `<div class="qm-compact-tags">${badges.join('')}</div>` : ''}
        </div>
        <div class="qm-compact-cell qm-cc-ans" role="cell" title="${escapeHtml(answerPreview || 'Chưa có đáp án')}">
          ${answerPreview ? `<span class="qm-compact-ans-text">${formatAcademicText(answerPreview)}</span>` : '<span class="qm-compact-ans-empty">Chưa có</span>'}
        </div>
        <div class="qm-compact-cell qm-cc-state" role="cell">
          <span class="kho-state kho-state-${escapeHtml(state)}${stateMod}">${escapeHtml(stateLabel)}</span>
        </div>
        <div class="qm-compact-cell qm-cc-actions ai-editor${state === 'locked' ? ' is-locked' : ''}" data-key="${escapeHtml(key)}" data-type="${escapeHtml(type)}" role="cell">
          ${actions}
        </div>
      </article>
    `;
  }

  const boundPreviewGrids = new WeakMap();

  function bindTablePreview(gridEl, getQuestion, opts = {}) {
    if (!hasDom() || !gridEl || typeof getQuestion !== 'function') {
      return { hide() {}, destroy() {} };
    }
    if (boundPreviewGrids.has(gridEl)) {
      boundPreviewGrids.get(gridEl).destroy();
    }

    const delayMs = Number.isFinite(opts.delayMs) ? opts.delayMs : 180;
    let timer = null;
    let currentKey = '';
    let popover = null;

    function ensurePopover() {
      if (!popover) {
        popover = document.createElement('div');
        popover.className = 'qm-table-preview';
        popover.setAttribute('role', 'tooltip');
        popover.hidden = true;
        document.body.appendChild(popover);
      }
      return popover;
    }

    function hide() {
      clearTimeout(timer);
      timer = null;
      currentKey = '';
      if (popover) popover.hidden = true;
    }

    function showForRow(row) {
      const key = row?.dataset?.key;
      if (!key) return;
      const data = getQuestion(key, row);
      const q = data?.q || data;
      if (!q?.question) return;
      const draft = data?.draft || null;
      const ansText = data?.answerPreview ?? formatAnswerValue(q, draft?.value || answerValueFromQuestion(q));
      const type = typeOf(q);
      const el = ensurePopover();

      let optsHtml = '';
      if (type === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
        const chosenSet = new Set((draft?.value?.choices || []).map(fold));
        optsHtml = `<ul class="qm-tp-list">${q.options.slice(0, 6).map((o, i) => `<li class="${chosenSet.has(fold(o)) ? 'is-chosen' : ''}"><span class="kho-opt-key">${i + 1}</span><span>${formatAcademicText(o)}</span></li>`).join('')}</ul>`;
      } else if (type === 'match' && q.matchData) {
        const colA = (q.matchData.colA || []).map(x => `${escapeHtml(x.key)}. ${escapeHtml(x.text)}`).join(' | ');
        const colB = (q.matchData.colB || []).map(x => `${escapeHtml(x.key)}. ${escapeHtml(x.text)}`).join(' | ');
        optsHtml = `<div class="qm-tp-meta"><div><b>A:</b> ${colA}</div><div><b>B:</b> ${colB}</div></div>`;
      } else if (type === 'sequences') {
        const steps = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
        if (steps.length) optsHtml = `<ol class="qm-tp-list">${steps.slice(0, 6).map(s => `<li>${formatAcademicText(s)}</li>`).join('')}</ol>`;
      }

      el.innerHTML = `
        <div class="qm-tp-head">
          <span class="q-type-badge">${escapeHtml(TYPE_LABELS[type] || type)}</span>
          ${q.questionId ? `<span class="qm-mono">#${escapeHtml(q.questionId)}</span>` : ''}
        </div>
        <div class="qm-tp-stem">${formatAcademicText(q.question)}</div>
        ${optsHtml}
        <div class="qm-tp-ans"><b>Đáp án:</b> ${ansText ? formatAcademicText(ansText) : '<span class="qm-compact-ans-empty">Chưa có</span>'}</div>
      `;
      el.hidden = false;

      const rect = row.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const pw = Math.min(460, vw - 24);
      el.style.width = `${pw}px`;
      const ph = el.offsetHeight || 220;
      let top = rect.bottom + 8;
      if (top + ph > vh - 12) top = Math.max(12, rect.top - ph - 8);
      const left = Math.max(12, Math.min(vw - pw - 12, rect.left + 80));
      el.style.top = `${Math.round(top)}px`;
      el.style.left = `${Math.round(left)}px`;
    }

    function onOver(e) {
      const row = e.target?.closest?.('.qm-compact-row');
      if (!row || !gridEl.contains(row)) return;
      if (e.target.closest('button, input, a, select')) { hide(); return; }
      const key = row.dataset.key || '';
      if (key === currentKey && popover && !popover.hidden) return;
      currentKey = key;
      clearTimeout(timer);
      timer = setTimeout(() => showForRow(row), delayMs);
    }

    function onOut(e) {
      const row = e.target?.closest?.('.qm-compact-row');
      const next = e.relatedTarget?.closest?.('.qm-compact-row');
      if (row && row !== next) hide();
    }

    gridEl.addEventListener('mouseover', onOver);
    gridEl.addEventListener('mouseout', onOut);
    gridEl.addEventListener('mousedown', hide);
    window.addEventListener('scroll', hide, true);

    const handle = {
      hide,
      destroy() {
        hide();
        gridEl.removeEventListener('mouseover', onOver);
        gridEl.removeEventListener('mouseout', onOut);
        gridEl.removeEventListener('mousedown', hide);
        window.removeEventListener('scroll', hide, true);
        if (popover) { popover.remove(); popover = null; }
        boundPreviewGrids.delete(gridEl);
      }
    };
    boundPreviewGrids.set(gridEl, handle);
    return handle;
  }

  /* =========================================================================
     8. (#7) COVERAGE & MASTERY ANALYTICS ENGINE & MODAL
     ========================================================================= */
  const KNOWN_POOLS = {
    '31': 260,
    '34': 87,
    '45': 70
  };

  /**
   * Expected remaining rounds of size `roundSize` (default 10) to grow from `collected`
   * distinct items to ceil(targetPct * poolSize) distinct items under Coupon-Collector.
   */
  function expectedRoundsToCoverage(poolSize, collected, targetPct = 0.95, roundSize = 10) {
    const N = Math.floor(Number(poolSize) || 0);
    const k = Math.max(0, Math.floor(Number(collected) || 0));
    const r = Math.max(1, Number(roundSize) || 10);
    const p = Math.max(0, Math.min(1, Number(targetPct) || 0.95));
    if (N <= 0) return null;
    const target = Math.min(N, Math.ceil(p * N));
    if (k >= target) return 0;
    let expectedDraws = 0;
    for (let i = k; i < target; i++) {
      expectedDraws += N / (N - i);
    }
    return Math.ceil(expectedDraws / r);
  }

  function fallbackClusterFamilies(questions, drafts) {
    const groups = new Map();
    for (const q of questions) {
      if (!q?.question) continue;
      const sig = fold(q.question)
        .replace(/\b[01]{4,32}\b/g, '<BITS>')
        .replace(/\[\s*-?\d+(?:[.,]\d+)?\s*[,;]\s*-?\d+(?:[.,]\d+)?\s*\]/g, '<INTERVAL>')
        .replace(/\b\d+(?:[.,]\d+)?\b/g, '<NUM>')
        .replace(/\s+/g, ' ')
        .trim();
      if (!sig || sig.length < 15) continue;
      if (!groups.has(sig)) groups.set(sig, []);
      groups.get(sig).push(q);
    }

    let familyCount = 0;
    let clusteredQuestionCount = 0;
    const anomalies = [];
    for (const [sig, arr] of groups.entries()) {
      if (arr.length < 2) continue;
      familyCount++;
      clusteredQuestionCount += arr.length;
      const answered = arr.map(q => ({ q, key: keyOf(q), draft: resolveDraft(q, drafts) })).filter(x => x.draft);
      if (answered.length >= 2) {
        const sameStem = new Map();
        for (const item of answered) {
          const exactStem = fold(item.q.question);
          const ansText = fold(formatAnswerValue(item.q, item.draft.value));
          if (!sameStem.has(exactStem)) sameStem.set(exactStem, new Set());
          sameStem.get(exactStem).add(ansText);
        }
        for (const [stem, set] of sameStem.entries()) {
          if (set.size > 1) {
            anomalies.push({ key: answered[0].key, signature: sig, reason: `Câu trùng đề nhưng có ${set.size} đáp án khác nhau` });
          }
        }
      }
      for (const q of arr) {
        const d = resolveDraft(q, drafts);
        if (d?.verify && ['disagree', 'proven_wrong'].includes(d.verify.verdict)) {
          anomalies.push({ key: keyOf(q), signature: sig, reason: d.verify.reason || 'AI phản biện nghi sai trong cụm câu hỏi tương tự' });
        }
      }
    }
    return { familyCount, clusteredQuestionCount, anomalyCount: anomalies.length, anomalies };
  }

  function computeAnalytics(questions = [], drafts = {}, topicNames = {}, deduction = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const poolMap = { ...KNOWN_POOLS, ...(opts.poolSizes || {}) };
    const roundSize = opts.roundSize || 10;

    const states = { locked: 0, draft: 0, none: 0 };
    const typeCounts = { multiplechoice: 0, match: 0, fill: 0, sequences: 0 };
    const topicBuckets = new Map();

    let checkedCount = 0;
    let agreeCount = 0;
    let disagreeCount = 0;
    let uncertainCount = 0;
    let provenWrongCount = 0;
    let crossModelCount = 0;
    let crossModelAgreeCount = 0;
    let mathProvenCount = 0;
    let serverVerifiedCount = 0;

    for (const q of list) {
      const k = keyOf(q);
      const t = typeOf(q);
      typeCounts[t] = (typeCounts[t] || 0) + 1;

      const d = resolveDraft(q, drafts);
      const st = !d ? 'none' : d.locked ? 'locked' : 'draft';
      states[st]++;

      if (q.answerStatus === 'verified') serverVerifiedCount++;
      if ((d?.provenBy === 'math' || deduction?.provenTrue?.[k]) && d?.verify?.verdict !== 'proven_wrong') mathProvenCount++;

      if (d?.verify) {
        checkedCount++;
        const v = d.verify.verdict;
        if (v === 'agree') agreeCount++;
        else if (v === 'disagree') disagreeCount++;
        else if (v === 'proven_wrong') provenWrongCount++;
        else uncertainCount++;

        if (d.verify.crossModel) {
          crossModelCount++;
          if (v === 'agree') crossModelAgreeCount++;
        }
      }

      const tk = topicKeyOf(q);
      const bitId = bitIdOf(q, tk);
      const name = resolveTopicName(q, topicNames);
      const bucketId = tk || (bitId ? `bit:${bitId}` : `name:${fold(name)}`);
      if (!topicBuckets.has(bucketId)) {
        const poolSize = (tk && poolMap[tk]) || (bitId && poolMap[bitId]) || null;
        topicBuckets.set(bucketId, {
          topicKey: tk || bucketId,
          bitId,
          name,
          collected: 0,
          poolSize: poolSize ? Number(poolSize) : null,
          locked: 0,
          draft: 0,
          none: 0,
          verified: 0,
          disputed: 0
        });
      }
      const b = topicBuckets.get(bucketId);
      b.collected++;
      b[st]++;
      if (st === 'locked' || q.answerStatus === 'verified') b.verified++;
      if (d?.verify && ['disagree', 'proven_wrong', 'uncertain'].includes(d.verify.verdict)) b.disputed++;
    }

    const total = list.length;
    const pct = (n, denom) => denom > 0 ? Math.round((n / denom) * 1000) / 10 : 0;

    let totalPool = 0;
    let totalCollectedInKnown = 0;
    let eta95TotalRounds = 0;
    let eta99TotalRounds = 0;

    const topics = [...topicBuckets.values()].map(b => {
      const coveragePct = b.poolSize ? Math.min(100, pct(b.collected, b.poolSize)) : null;
      const eta95Rounds = b.poolSize ? expectedRoundsToCoverage(b.poolSize, b.collected, 0.95, roundSize) : null;
      const eta99Rounds = b.poolSize ? expectedRoundsToCoverage(b.poolSize, b.collected, 0.99, roundSize) : null;
      if (b.poolSize) {
        totalPool += b.poolSize;
        totalCollectedInKnown += Math.min(b.collected, b.poolSize);
        eta95TotalRounds += eta95Rounds || 0;
        eta99TotalRounds += eta99Rounds || 0;
      }
      return {
        ...b,
        coveragePct,
        eta95Rounds,
        eta99Rounds
      };
    }).sort((a, b) => {
      const na = Number(a.bitId) || 99999;
      const nb = Number(b.bitId) || 99999;
      return na !== nb ? na - nb : a.name.localeCompare(b.name, 'vi');
    });

    // Family clustering anomaly count (delegates to QuizVerifier if available)
    let families;
    const V = getVerifier();
    if (V && typeof V.clusterQuestionFamilies === 'function') {
      const res = V.clusterQuestionFamilies(list, drafts);
      const famList = Array.isArray(res?.families) ? res.families : [];
      const anomalies = famList.flatMap(f => Array.isArray(f.anomalies) ? f.anomalies : []);
      families = {
        familyCount: famList.length,
        clusteredQuestionCount: famList.reduce((s, f) => s + (f.count || f.keys?.length || 0), 0),
        anomalyCount: anomalies.length,
        anomalies
      };
    } else {
      families = fallbackClusterFamilies(list, drafts);
    }

    const typeDistribution = {};
    for (const [k, count] of Object.entries(typeCounts)) {
      typeDistribution[k] = { label: TYPE_LABELS[k] || k, count, pct: pct(count, total) };
    }

    const dualAiAgreementPct = crossModelCount > 0
      ? pct(crossModelAgreeCount, crossModelCount)
      : checkedCount > 0 ? pct(agreeCount, checkedCount) : null;

    return {
      total,
      states: {
        ...states,
        lockedPct: pct(states.locked, total),
        draftPct: pct(states.draft, total),
        nonePct: pct(states.none, total),
        answeredPct: pct(states.locked + states.draft, total)
      },
      verification: {
        checkedCount,
        agreeCount,
        disagreeCount,
        uncertainCount,
        provenWrongCount,
        crossModelCount,
        crossModelAgreeCount,
        dualAiAgreementPct,
        mathProvenCount,
        serverVerifiedCount,
        verifiedOrLockedPct: pct(states.locked, total)
      },
      typeDistribution,
      topics,
      knownPoolSummary: {
        totalPool,
        totalCollectedInKnown,
        coveragePct: totalPool > 0 ? pct(totalCollectedInKnown, totalPool) : null,
        eta95TotalRounds,
        eta99TotalRounds
      },
      families,
      deductionSummary: {
        totalAttempts: deduction?.stats?.totalAttempts || 0,
        provenTrueCount: deduction?.stats?.provenTrueCount || Object.keys(deduction?.provenTrue || {}).length,
        provenFalseCount: deduction?.stats?.provenFalseCount || 0,
        unresolvedCount: deduction?.stats?.unresolvedCount || 0
      }
    };
  }

  let activeAnalyticsModal = null;

  function openAnalyticsModal(stats) {
    if (!hasDom() || !stats) return null;
    if (activeAnalyticsModal) activeAnalyticsModal.close();

    const dualTxt = stats.verification.dualAiAgreementPct !== null
      ? `${stats.verification.dualAiAgreementPct}%`
      : 'Chưa kiểm';
    const dualSub = stats.verification.crossModelCount > 0
      ? `${stats.verification.crossModelAgreeCount}/${stats.verification.crossModelCount} câu chéo 2 model`
      : `${stats.verification.agreeCount}/${stats.verification.checkedCount} câu đã kiểm định`;

    const poolPct = stats.knownPoolSummary.coveragePct !== null
      ? `${stats.knownPoolSummary.coveragePct}% (${stats.knownPoolSummary.totalCollectedInKnown}/${stats.knownPoolSummary.totalPool})`
      : `${stats.total} câu đã thu thập`;

    const topicRows = stats.topics.map(t => {
      const poolText = t.poolSize ? `${t.collected} / ${t.poolSize}` : `${t.collected} / ?`;
      const barWidth = t.coveragePct !== null ? t.coveragePct : (stats.total ? Math.round((t.collected / stats.total) * 100) : 0);
      const pctTxt = t.coveragePct !== null ? `${t.coveragePct}%` : '-';
      const eta95 = t.eta95Rounds !== null ? (t.eta95Rounds === 0 ? 'Đạt' : `~${t.eta95Rounds} lượt`) : '-';
      const eta99 = t.eta99Rounds !== null ? (t.eta99Rounds === 0 ? 'Đạt' : `~${t.eta99Rounds} lượt`) : '-';
      return `
        <tr>
          <td>
            <div class="qm-ana-topic-name">${escapeHtml(t.name)}</div>
            <div class="qm-ana-bar"><span style="width:${Math.min(100, barWidth)}%"></span></div>
          </td>
          <td class="qm-mono">${escapeHtml(poolText)}</td>
          <td class="qm-mono">${escapeHtml(pctTxt)}</td>
          <td class="qm-mono">${t.locked}/${t.collected}</td>
          <td class="qm-mono">${escapeHtml(eta95)}</td>
          <td class="qm-mono">${escapeHtml(eta99)}</td>
        </tr>
      `;
    }).join('');

    const typeSegs = ['multiplechoice', 'match', 'fill', 'sequences'].map(k => {
      const d = stats.typeDistribution[k] || { label: TYPE_LABELS[k], count: 0, pct: 0 };
      return `<div class="qm-type-chip"><span class="qm-type-dot qm-type-${k}"></span><span>${escapeHtml(d.label)}</span><b>${d.count} (${d.pct}%)</b></div>`;
    }).join('');

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Phân tích độ phủ và mức độ hoàn thiện Kho câu hỏi');
    backdrop.innerHTML = `
      <div class="qm-modal qm-analytics-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Thống kê độ phủ & chất lượng Kho</h3>
            <p class="qm-modal-sub">Ước lượng Coupon-Collector theo lượt 10 câu (đạt 95% / 99% ngân hàng đề) và tỷ lệ đối chiếu AI.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-kpi-grid">
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Độ phủ nguồn biết trước</span>
              <strong class="qm-kpi-val">${escapeHtml(poolPct)}</strong>
              <span class="qm-kpi-sub">Tổng Kho: ${stats.total} câu</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Đã chốt / Xác nhận</span>
              <strong class="qm-kpi-val is-ok">${stats.verification.verifiedOrLockedPct}%</strong>
              <span class="qm-kpi-sub">${stats.states.locked} chốt, ${stats.states.draft} tạm, ${stats.states.none} chưa giải</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Đồng thuận kiểm định AI</span>
              <strong class="qm-kpi-val">${escapeHtml(dualTxt)}</strong>
              <span class="qm-kpi-sub">${escapeHtml(dualSub)}</span>
            </div>
            <div class="qm-kpi-card">
              <span class="qm-kpi-label">Bất thường cụm câu hỏi</span>
              <strong class="qm-kpi-val ${stats.families.anomalyCount > 0 ? 'is-warn' : ''}">${stats.families.anomalyCount}</strong>
              <span class="qm-kpi-sub">${stats.families.familyCount} cụm tương tự (${stats.families.clusteredQuestionCount} câu)</span>
            </div>
          </div>

          <section class="qm-ana-section">
            <h4>Độ phủ theo chủ đề & số lượt 10 câu dự kiến (Coupon-Collector)</h4>
            <div class="table-container">
              <table class="exam-review-table qm-ana-table">
                <thead>
                  <tr>
                    <th>Chủ đề</th>
                    <th>Đã thu / Tổng</th>
                    <th>Độ phủ</th>
                    <th>Đã chốt</th>
                    <th>ETA 95%</th>
                    <th>ETA 99%</th>
                  </tr>
                </thead>
                <tbody>${topicRows || '<tr><td colspan="6">Chưa có dữ liệu chủ đề.</td></tr>'}</tbody>
              </table>
            </div>
          </section>

          <section class="qm-ana-section">
            <h4>Phân bố dạng câu hỏi</h4>
            <div class="qm-type-bar">
              ${['multiplechoice', 'match', 'fill', 'sequences'].map(k => `<span class="qm-type-seg qm-type-${k}" style="width:${stats.typeDistribution[k]?.pct || 0}%"></span>`).join('')}
            </div>
            <div class="qm-type-legend">${typeSegs}</div>
          </section>

          <section class="qm-ana-section qm-ana-meta-strip">
            <span>Chứng minh toán học (%): <b>${stats.verification.mathProvenCount}</b></span>
            <span>Lượt nộp % đã ghi: <b>${stats.deductionSummary.totalAttempts}</b></span>
            <span>Đáp án loại trừ sai: <b>${stats.deductionSummary.provenFalseCount}</b></span>
            <span>Nghi sai cần kiểm tra: <b>${stats.verification.disagreeCount + stats.verification.provenWrongCount}</b></span>
          </section>
        </div>
      </div>
    `;

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); handle.close(); }
    }
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) handle.close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        if (activeAnalyticsModal === handle) activeAnalyticsModal = null;
      }
    };
    activeAnalyticsModal = handle;
    return handle;
  }

  /* =========================================================================
     9. (#8) SIDE-BY-SIDE CONFLICT DIFF & AUDIT ROLLBACK MODAL
     ========================================================================= */
  function diffAnswerValues(q, leftVal, rightVal) {
    const type = typeOf(q);
    const leftText = formatAnswerValue(q, leftVal);
    const rightText = formatAnswerValue(q, rightVal);
    const rows = [];

    if (type === 'match') {
      const colA = q?.matchData?.colA || [];
      const colB = q?.matchData?.colB || [];
      const mapSide = val => {
        const m = new Map();
        for (const p of (val?.pairs || [])) {
          const aKey = String(p.a || '');
          const bTxt = p.colB || colB.find(x => String(x.key) === String(p.b))?.text || String(p.b || '');
          m.set(aKey, `${p.b || ''}${bTxt && bTxt !== p.b ? '. ' + bTxt : ''}`);
        }
        return m;
      };
      const lMap = mapSide(leftVal);
      const rMap = mapSide(rightVal);
      const keys = [...new Set([...colA.map(x => String(x.key)), ...lMap.keys(), ...rMap.keys()])];
      for (const k of keys) {
        const l = lMap.get(k) || '';
        const r = rMap.get(k) || '';
        const status = fold(l) === fold(r) ? 'same' : !l ? 'added' : !r ? 'removed' : 'changed';
        rows.push({ label: `Mục ${k}`, left: l || '-', right: r || '-', status });
      }
    } else if (type === 'sequences') {
      const lArr = leftVal?.order || [];
      const rArr = rightVal?.order || [];
      const maxLen = Math.max(lArr.length, rArr.length);
      for (let i = 0; i < maxLen; i++) {
        const l = lArr[i] || '';
        const r = rArr[i] || '';
        const status = fold(l) === fold(r) ? 'same' : !l ? 'added' : !r ? 'removed' : 'changed';
        rows.push({ label: `Bước ${i + 1}`, left: l || '-', right: r || '-', status });
      }
    } else if (type === 'fill') {
      const lArr = leftVal?.blanks || [];
      const rArr = rightVal?.blanks || [];
      const maxLen = Math.max(lArr.length, rArr.length, 1);
      for (let i = 0; i < maxLen; i++) {
        const l = lArr[i] || '';
        const r = rArr[i] || '';
        const status = fold(l) === fold(r) ? 'same' : !l ? 'added' : !r ? 'removed' : 'changed';
        rows.push({ label: `Ô ${i + 1}`, left: l || '-', right: r || '-', status });
      }
    } else {
      const lSet = new Set((leftVal?.choices || []).map(fold));
      const rSet = new Set((rightVal?.choices || []).map(fold));
      const all = [...new Set([...(leftVal?.choices || []), ...(rightVal?.choices || [])])];
      if (!all.length) {
        rows.push({ label: 'Lựa chọn', left: '-', right: '-', status: 'same' });
      } else {
        for (const opt of all) {
          const inL = lSet.has(fold(opt));
          const inR = rSet.has(fold(opt));
          const status = inL && inR ? 'same' : inR ? 'added' : 'removed';
          rows.push({ label: 'Phương án', left: inL ? opt : '-', right: inR ? opt : '-', status });
        }
      }
    }

    const same = rows.every(r => r.status === 'same');
    return { same, leftText, rightText, rows };
  }

  let activeDiffModal = null;

  function openDiffModal({ q, draft, critic, history = [], onApply, onRollback } = {}) {
    if (!hasDom()) return null;
    if (activeDiffModal) activeDiffModal.close();

    const effCritic = critic || draft?.verify || null;
    const suggestedVal = effCritic?.suggested || null;
    const diff = diffAnswerValues(q, draft?.value || null, suggestedVal);
    const auditList = Array.isArray(history) ? history : [];

    const fmtDate = iso => {
      if (!iso) return '-';
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('vi-VN');
    };

    const verdictLabel = !effCritic ? 'Chưa có phản biện'
      : effCritic.verdict === 'agree' ? `Khớp chuẩn (${effCritic.confidence || 0}%)`
      : effCritic.verdict === 'proven_wrong' ? 'Chứng minh Sai từ %'
      : effCritic.verdict === 'disagree' ? `Phản biện nghi sai (${effCritic.confidence || 0}%)`
      : `Cần kiểm tra (${effCritic.confidence || 0}%)`;

    const diffRowsHtml = diff.rows.map(r => `
      <tr class="qm-diff-row is-${r.status}">
        <td class="qm-mono">${escapeHtml(r.label)}</td>
        <td class="qm-diff-left">${escapeHtml(r.left)}</td>
        <td class="qm-diff-right">${escapeHtml(r.right)}</td>
      </tr>
    `).join('');

    const historyHtml = auditList.length
      ? auditList.map((entry, idx) => {
          const targetDraft = entry?.next?.value ? entry.next : entry?.prev;
          const prevTxt = formatAnswerValue(q, entry?.prev?.value) || '(trống)';
          const nextTxt = formatAnswerValue(q, entry?.next?.value) || '(trống)';
          return `
            <div class="qm-audit-item">
              <div class="qm-audit-meta">
                <b>${escapeHtml(entry.action || 'Cập nhật')}</b>
                <span>${escapeHtml(entry.by || 'user')}${entry.model ? ' / ' + escapeHtml(entry.model) : ''}</span>
                <span class="qm-mono">${escapeHtml(fmtDate(entry.at))}</span>
                ${entry.rev != null ? `<span class="qm-mono">rev ${entry.rev}</span>` : ''}
              </div>
              <div class="qm-audit-delta">
                <span class="qm-audit-prev">Trước: ${escapeHtml(prevTxt)}</span>
                <span class="qm-audit-next">Sau: ${escapeHtml(nextTxt)}</span>
              </div>
              <div class="qm-audit-actions">
                ${targetDraft ? `<button type="button" class="btn btn-outline" data-diff-rollback="${idx}">Khôi phục bản này</button>` : ''}
              </div>
            </div>
          `;
        }).join('')
      : '<p class="qm-empty-note">Chưa có lịch sử chỉnh sửa nào được ghi cho câu hỏi này.</p>';

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'So sánh xung đột đáp án và lịch sử khôi phục');
    backdrop.innerHTML = `
      <div class="qm-modal qm-diff-modal">
        <header class="qm-modal-head">
          <div>
            <h3>So sánh đáp án & Lịch sử kiểm duyệt</h3>
            <p class="qm-modal-sub">${escapeHtml(q?.question || '')}</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-diff-columns">
            <div class="qm-diff-pane">
              <div class="qm-diff-pane-head">
                <strong>Đáp án hiện tại (Draft)</strong>
                <span class="kho-state kho-state-${draft?.locked ? 'locked' : draft ? 'draft' : 'none'}">${draft?.locked ? 'Đã chốt' : draft ? 'Đáp án tạm' : 'Chưa có'}</span>
              </div>
              <p class="qm-diff-summary">${escapeHtml(diff.leftText || 'Chưa có đáp án')}</p>
              <p class="qm-diff-meta">Nguồn: ${escapeHtml(draft?.by || '-')} ${draft?.model ? `(${escapeHtml(draft.model)})` : ''} | Cập nhật: ${escapeHtml(fmtDate(draft?.lockedAt || draft?.at))}</p>
            </div>
            <div class="qm-diff-pane">
              <div class="qm-diff-pane-head">
                <strong>Đề xuất kiểm định (Critic)</strong>
                <span class="qm-diff-verdict">${escapeHtml(verdictLabel)}</span>
              </div>
              <p class="qm-diff-summary">${escapeHtml(diff.rightText || (effCritic?.verdict === 'agree' ? 'Khớp với đáp án hiện tại' : 'Không có đề xuất thay thế'))}</p>
              ${effCritic?.reason ? `<p class="qm-diff-reason">${escapeHtml(effCritic.reason)}</p>` : ''}
              ${effCritic?.citation ? `<p class="qm-diff-meta">Trích dẫn: ${escapeHtml(effCritic.citation)}</p>` : ''}
              ${suggestedVal && typeof onApply === 'function' ? '<div class="qm-diff-pane-actions"><button type="button" class="btn btn-primary" data-diff-apply>Áp dụng đề xuất AI</button></div>' : ''}
            </div>
          </div>

          <section class="qm-ana-section">
            <h4>Bảng đối chiếu từng mục</h4>
            <div class="table-container">
              <table class="exam-review-table qm-diff-table">
                <thead>
                  <tr>
                    <th style="width:110px;">Mục</th>
                    <th>Hiện tại</th>
                    <th>Đề xuất AI</th>
                  </tr>
                </thead>
                <tbody>${diffRowsHtml}</tbody>
              </table>
            </div>
          </section>

          <section class="qm-ana-section">
            <h4>Lịch sử chỉnh sửa (${auditList.length})</h4>
            <div class="qm-audit-list">${historyHtml}</div>
          </section>
        </div>
      </div>
    `;

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); handle.close(); }
    }

    backdrop.addEventListener('click', async e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) {
        handle.close();
        return;
      }
      if (e.target.closest('[data-diff-apply]') && typeof onApply === 'function') {
        const btn = e.target.closest('[data-diff-apply]');
        btn.disabled = true;
        try {
          await onApply(suggestedVal, effCritic);
          handle.close();
        } catch (_) {
          btn.disabled = false;
        }
        return;
      }
      const rb = e.target.closest('[data-diff-rollback]');
      if (rb && typeof onRollback === 'function') {
        const idx = Number(rb.dataset.diffRollback);
        const entry = auditList[idx];
        const targetDraft = entry?.next?.value ? entry.next : entry?.prev;
        if (!entry) return;
        rb.disabled = true;
        try {
          await onRollback(entry, targetDraft);
          handle.close();
        } catch (_) {
          rb.disabled = false;
        }
      }
    });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        if (activeDiffModal === handle) activeDiffModal = null;
      }
    };
    activeDiffModal = handle;
    return handle;
  }

  /* =========================================================================
     10. (#16) REALISTIC EXAM SIMULATOR HELPER & HISTORY STATS
     ========================================================================= */
  function shuffleCopy(arr, rng = Math.random) {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function prepareExamQuestion(rawQ, rng = Math.random) {
    const q = cloneData(rawQ);
    const type = typeOf(q);

    if (type === 'multiplechoice' && Array.isArray(q.options) && q.options.length > 1) {
      const indices = shuffleCopy(q.options.map((_, i) => i), rng);
      q.options = indices.map(i => rawQ.options[i]);
      if (Array.isArray(rawQ.optionValues) && rawQ.optionValues.length === rawQ.options.length) {
        q.optionValues = indices.map(i => cloneData(rawQ.optionValues[i]));
      }
      // Correct answers are stored by text (correctAnswers / answer), so text mapping stays exact.
    } else if (type === 'match' && q.matchData && Array.isArray(q.matchData.colB) && q.matchData.colB.length > 1) {
      const origColB = q.matchData.colB.map((item, idx) => (
        typeof item === 'object' ? { key: String(item.key ?? idx + 1), text: String(item.text ?? '') } : { key: String(idx + 1), text: String(item) }
      ));
      const shuffledB = shuffleCopy(origColB, rng);
      const oldKeyToNewKey = new Map();
      const newColB = shuffledB.map((item, idx) => {
        const newKey = String(idx + 1);
        oldKeyToNewKey.set(String(item.key), newKey);
        return { key: newKey, text: item.text };
      });
      q.matchData.colB = newColB;

      // Update pairs so each pair's num matches the new shuffled key for the exact same colB text
      if (Array.isArray(q.matchData.pairs)) {
        q.matchData.pairs = q.matchData.pairs.map(p => {
          const byText = p.colB
            ? newColB.find(b => fold(b.text) === fold(p.colB))
            : null;
          const mappedNum = byText ? byText.key : (oldKeyToNewKey.get(String(p.num)) || p.num);
          return { ...p, num: mappedNum };
        });
      }
      q._matchRef = { matchData: { colA: q.matchData.colA, colB: origColB } }; // để đọc đáp án chỉ có số theo thứ tự trước khi xáo
    } else if (type === 'sequences') {
      const srcSteps = Array.isArray(q.sequenceItems) && q.sequenceItems.length
        ? q.sequenceItems
        : Array.isArray(q.correctSequence) && q.correctSequence.length
          ? q.correctSequence
          : Array.isArray(q.steps) ? q.steps : [];
      if (srcSteps.length > 1) {
        q.sequenceItems = shuffleCopy(srcSteps, rng);
      }
    }

    return q;
  }

  function buildExamSession(questions = [], opts = {}) {
    const topicKey = opts.topicKey || 'all';
    const count = Math.max(1, Number(opts.count) || 10);
    const durationSec = Math.max(30, Number(opts.durationSec) || 300);
    const passPct = Number.isFinite(opts.passPct) ? opts.passPct : 80;
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
    const topicNames = opts.topicNames || {};

    let pool = Array.isArray(questions) ? questions.filter(Boolean) : [];
    if (topicKey && topicKey !== 'all') {
      const wantFold = fold(topicKey);
      pool = pool.filter(q => {
        const tk = topicKeyOf(q);
        const bid = bitIdOf(q, tk);
        const tName = resolveTopicName(q, topicNames);
        return tk === topicKey
          || (bid && (bid === String(topicKey) || tk.endsWith(`:${topicKey}`)))
          || fold(tName) === wantFold;
      });
    }

    const picked = shuffleCopy(pool, rng).slice(0, count).map(q => prepareExamQuestion(q, rng));
    return {
      id: `exam-${Date.now()}-${Math.floor(rng() * 1e6).toString(36)}`,
      topicKey,
      createdAt: new Date().toISOString(),
      durationSec,
      passPct,
      total: picked.length,
      questions: picked
    };
  }

  function gradeExamSession(session, userAnswers = {}, drafts = {}) {
    const Q = getCore();
    const qs = Array.isArray(session?.questions) ? session.questions : [];
    let correct = 0;
    let gradable = 0;
    const details = [];

    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const userAns = userAnswers[i];
      let isCorrect = Q && typeof Q.grade === 'function' ? Q.grade(q, userAns) : null;

      // Fallback grading against Kho drafts when server answer is absent
      if (isCorrect === null) {
        const d = resolveDraft(q, drafts);
        if (d?.value) {
          const type = typeOf(q);
          if (type === 'multiplechoice' && d.value.choices?.length) {
            const given = (Array.isArray(userAns) ? userAns : userAns ? [userAns] : []).map(fold).sort();
            const exp = d.value.choices.map(fold).sort();
            isCorrect = JSON.stringify(given) === JSON.stringify(exp);
          } else if (type === 'fill' && d.value.blanks?.length) {
            isCorrect = fold(userAns) === fold(d.value.blanks[0]);
          } else if (type === 'sequences' && d.value.order?.length) {
            isCorrect = Array.isArray(userAns) && userAns.length === d.value.order.length &&
              d.value.order.every((s, idx) => fold(s) === fold(userAns[idx]));
          } else if (type === 'match' && d.value.pairs?.length) {
            // Câu nối bỏ trống tính là sai (trước đây bị loại khỏi mẫu số làm điểm cao giả).
            isCorrect = !!(userAns && typeof userAns === 'object') && getCore().rekeyMatchPairs(q, d.value, q._matchRef).every(p => p.b !== '' && String(userAns[p.a]) === String(p.b));
          }
        }
      }

      if (isCorrect !== null) {
        gradable++;
        if (isCorrect) correct++;
      }
      details.push({ index: i, key: keyOf(q), isCorrect, userAns });
    }

    const scorePct = gradable > 0 ? Math.round((correct / gradable) * 100) : 0;
    const passPct = session?.passPct ?? 80;
    return {
      correct,
      gradable,
      total: qs.length,
      scorePct,
      passPct,
      passed: gradable > 0 && scorePct >= passPct,
      details
    };
  }

  const EXAM_HISTORY_KEY = 'qm_exam_history';
  let memExamHistory = [];

  const examHistory = {
    STORAGE_KEY: EXAM_HISTORY_KEY,

    load() {
      const raw = readStorage(EXAM_HISTORY_KEY);
      if (raw) {
        try {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) { memExamHistory = arr; return arr; }
        } catch (_) {}
      }
      return [...memExamHistory];
    },

    save(list) {
      const trimmed = (Array.isArray(list) ? list : []).slice(0, 100);
      memExamHistory = trimmed;
      writeStorage(EXAM_HISTORY_KEY, JSON.stringify(trimmed));
      return trimmed;
    },

    record(attempt) {
      const list = this.load();
      const scorePct = Number.isFinite(attempt?.scorePct)
        ? Math.round(attempt.scorePct)
        : (attempt?.total ? Math.round((Number(attempt.correct || 0) / attempt.total) * 100) : 0);
      const passPct = Number.isFinite(attempt?.passPct) ? attempt.passPct : 80;
      const rec = {
        id: attempt?.id || `eh-${Date.now()}`,
        topicKey: attempt?.topicKey || 'all',
        topicName: attempt?.topicName || attempt?.topicKey || 'Tất cả chủ đề',
        correct: Number(attempt?.correct || 0),
        total: Number(attempt?.total || 10),
        scorePct,
        passPct,
        passed: attempt?.passed !== undefined ? !!attempt.passed : scorePct >= passPct,
        elapsedSec: Math.max(0, Number(attempt?.elapsedSec || 0)),
        durationSec: Number(attempt?.durationSec || 300),
        at: attempt?.at || new Date().toISOString()
      };
      const next = this.save([rec, ...list]);
      return { record: rec, stats: this.summarize(next) };
    },

    summarize(history) {
      const list = Array.isArray(history) ? history : this.load();
      if (!list.length) {
        return {
          totalAttempts: 0,
          passedCount: 0,
          passRatePct: 0,
          avgScorePct: 0,
          bestScorePct: 0,
          avgElapsedSec: 0,
          streak: 0,
          byTopic: {}
        };
      }
      let passedCount = 0;
      let sumPct = 0;
      let bestPct = 0;
      let sumElapsed = 0;
      let streak = 0;
      let streakBroken = false;
      const byTopic = {};

      for (const item of list) {
        const pctVal = Number(item.scorePct || 0);
        sumPct += pctVal;
        if (pctVal > bestPct) bestPct = pctVal;
        sumElapsed += Number(item.elapsedSec || 0);
        if (item.passed) {
          passedCount++;
          if (!streakBroken) streak++;
        } else {
          streakBroken = true;
        }
        const tk = item.topicKey || 'all';
        if (!byTopic[tk]) byTopic[tk] = { attempts: 0, passed: 0, sumPct: 0, bestPct: 0, lastAt: item.at || '' };
        const bt = byTopic[tk];
        bt.attempts++;
        if (item.passed) bt.passed++;
        bt.sumPct += pctVal;
        if (pctVal > bt.bestPct) bt.bestPct = pctVal;
      }

      const byTopicSummary = {};
      for (const [tk, bt] of Object.entries(byTopic)) {
        byTopicSummary[tk] = {
          attempts: bt.attempts,
          passed: bt.passed,
          avgPct: Math.round((bt.sumPct / bt.attempts) * 10) / 10,
          bestPct: bt.bestPct,
          lastAt: bt.lastAt
        };
      }

      return {
        totalAttempts: list.length,
        passedCount,
        passRatePct: Math.round((passedCount / list.length) * 1000) / 10,
        avgScorePct: Math.round((sumPct / list.length) * 10) / 10,
        bestScorePct: bestPct,
        avgElapsedSec: Math.round(sumElapsed / list.length),
        streak,
        byTopic: byTopicSummary
      };
    },

    clear() {
      memExamHistory = [];
      writeStorage(EXAM_HISTORY_KEY, '[]');
    }
  };

  /* =========================================================================
     11. (#17) FSRS / SM-2 SPACED REPETITION SCHEDULER & MISTAKE NOTEBOOK
     ========================================================================= */
  const DAY_MS = 86400000;
  const RELEARN_MS = 10 * 60 * 1000; // 10 minutes on Again

  /**
   * Pure SM-2 / FSRS-inspired card scheduler.
   * quality: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy
   */
  function scheduleReview(card, quality, nowMs = Date.now()) {
    const q = Math.max(1, Math.min(4, Math.round(Number(quality) || 3)));
    const prev = card && typeof card === 'object' ? card : {};
    const prevInterval = Math.max(0, Number(prev.intervalDays) || 0);
    const prevEase = Number.isFinite(prev.ease) ? Math.max(1.3, Math.min(3.5, prev.ease)) : 2.5;
    const prevReps = Math.max(0, Math.floor(Number(prev.reps) || 0));
    const prevLapses = Math.max(0, Math.floor(Number(prev.lapses) || 0));
    const prevReviews = Math.max(0, Math.floor(Number(prev.reviews) || 0));

    let intervalDays;
    let ease = prevEase;
    let reps = prevReps;
    let lapses = prevLapses;
    let dueAt;

    if (q === 1) {
      // Again: lapse, reset repetitions, reduce ease, schedule short relearn
      lapses = prevLapses + 1;
      reps = 0;
      ease = Math.max(1.3, Math.round((prevEase - 0.2) * 100) / 100);
      intervalDays = 0;
      dueAt = nowMs + RELEARN_MS;
    } else if (q === 2) {
      // Hard
      ease = Math.max(1.3, Math.round((prevEase - 0.15) * 100) / 100);
      reps = prevReps + 1;
      if (prevReps === 0) intervalDays = 0.5;
      else if (prevReps === 1) intervalDays = 2;
      else intervalDays = Math.max(1, Math.round(prevInterval * 1.2));
      dueAt = nowMs + Math.round(intervalDays * DAY_MS);
    } else if (q === 3) {
      // Good
      reps = prevReps + 1;
      if (prevReps === 0) intervalDays = 1;
      else if (prevReps === 1) intervalDays = 6;
      else intervalDays = Math.max(prevInterval + 1, Math.round(prevInterval * ease));
      dueAt = nowMs + Math.round(intervalDays * DAY_MS);
    } else {
      // Easy (4)
      ease = Math.min(3.5, Math.round((prevEase + 0.15) * 100) / 100);
      reps = prevReps + 1;
      if (prevReps === 0) intervalDays = 4;
      else if (prevReps === 1) intervalDays = 8;
      else intervalDays = Math.max(prevInterval + 2, Math.round(prevInterval * ease * 1.3));
      dueAt = nowMs + Math.round(intervalDays * DAY_MS);
    }

    const state = q === 1 ? 'relearning' : (reps >= 2 && intervalDays >= 6 ? 'review' : 'learning');
    return {
      intervalDays,
      ease,
      reps,
      lapses,
      dueAt,
      state,
      lastQuality: q,
      lastReviewedAt: nowMs,
      reviews: prevReviews + 1
    };
  }

  function isMistakeCard(card, opts = {}) {
    if (!card || typeof card !== 'object') return false;
    const lowEase = Number.isFinite(opts.lowEaseThreshold) ? opts.lowEaseThreshold : 2.1;
    return (Number(card.lapses) || 0) > 0
      || (Number.isFinite(card.ease) && card.ease <= lowEase)
      || card.lastQuality === 1;
  }

  function getCardFromMap(cardsMap, q) {
    if (!cardsMap) return null;
    const k = keyOf(q);
    if (cardsMap instanceof Map) return cardsMap.get(k) || null;
    return cardsMap[k] || null;
  }

  function sortDueQuestions(questions = [], cardsMap = {}, nowMs = Date.now(), opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const decorated = list.map((q, origIdx) => {
      const card = getCardFromMap(cardsMap, q);
      const isDue = !!(card && Number.isFinite(card.dueAt) && card.dueAt <= nowMs);
      const isNew = !card;
      const bucket = isDue ? 0 : isNew ? 1 : 2;
      return { q, card, origIdx, bucket, isDue, isNew };
    });

    let filtered = decorated;
    if (opts.mistakesOnly) {
      filtered = filtered.filter(d => isMistakeCard(d.card, opts));
    }
    if (opts.dueOnly) {
      filtered = filtered.filter(d => d.isDue || (opts.includeNew !== false && d.isNew));
    }

    filtered.sort((a, b) => {
      if (a.bucket !== b.bucket) return a.bucket - b.bucket;
      if (a.bucket === 0) {
        // Most overdue first; tie-break by higher lapses, then lower ease
        if (a.card.dueAt !== b.card.dueAt) return a.card.dueAt - b.card.dueAt;
        if ((b.card.lapses || 0) !== (a.card.lapses || 0)) return (b.card.lapses || 0) - (a.card.lapses || 0);
        return (a.card.ease || 2.5) - (b.card.ease || 2.5);
      }
      if (a.bucket === 1) return a.origIdx - b.origIdx;
      return (a.card.dueAt || Infinity) - (b.card.dueAt || Infinity);
    });

    return filtered.map(d => d.q);
  }

  function filterMistakeNotebook(questions = [], cardsMap = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    return list
      .map(q => ({ q, card: getCardFromMap(cardsMap, q) }))
      .filter(x => isMistakeCard(x.card, opts))
      .sort((a, b) => {
        const lDiff = (b.card.lapses || 0) - (a.card.lapses || 0);
        if (lDiff !== 0) return lDiff;
        return (a.card.ease || 2.5) - (b.card.ease || 2.5);
      })
      .map(x => x.q);
  }

  function getReviewStats(questions = [], cardsMap = {}, nowMs = Date.now()) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    let dueCount = 0;
    let newCount = 0;
    let masteredCount = 0;
    let mistakeCount = 0;
    let learningCount = 0;

    for (const q of list) {
      const card = getCardFromMap(cardsMap, q);
      if (!card) {
        newCount++;
        continue;
      }
      if (isMistakeCard(card)) mistakeCount++;
      if (Number.isFinite(card.dueAt) && card.dueAt <= nowMs) dueCount++;
      if ((card.intervalDays || 0) >= 6 && (card.reps || 0) >= 2) masteredCount++;
      else learningCount++;
    }
    return { total: list.length, dueCount, newCount, learningCount, masteredCount, mistakeCount };
  }

  /* =========================================================================
     12. (#19) ANKI TSV EXPORTER & PRINTABLE A4 STUDY SHEET
     ========================================================================= */
  function sanitizeTsvField(str) {
    return String(str ?? '')
      .replace(/\t/g, ' ')
      .replace(/\r?\n/g, '<br>')
      .trim();
  }

  function slugTag(str) {
    return foldRaw(str)
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  }

  function formatQuestionFrontHtml(q) {
    const lines = [escapeHtml(q?.question || '')];
    const type = typeOf(q);
    if (type === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
      q.options.forEach((opt, i) => {
        lines.push(`${String.fromCharCode(65 + i)}. ${escapeHtml(opt)}`);
      });
    } else if (type === 'match' && q.matchData) {
      const a = (q.matchData.colA || []).map(x => `${escapeHtml(x.key)}. ${escapeHtml(x.text)}`).join(' ; ');
      const b = (q.matchData.colB || []).map(x => `${escapeHtml(x.key)}. ${escapeHtml(x.text)}`).join(' ; ');
      if (a) lines.push(`Cột A: ${a}`);
      if (b) lines.push(`Cột B: ${b}`);
    } else if (type === 'sequences') {
      const steps = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
      if (steps.length) lines.push(`Các bước: ${steps.map(escapeHtml).join(' | ')}`);
    }
    return lines.join('<br>');
  }

  function exportAnkiTSV(questions = [], drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const topicNames = opts.topicNames || {};
    const rows = [];

    if (opts.includeHeader) {
      rows.push('#separator:tab');
      rows.push('#html:true');
      rows.push('#tags column:3');
    }

    for (const q of list) {
      const d = resolveDraft(q, drafts);
      const ansText = formatAnswerValue(q, d?.value) || clean(q.answer);
      if (!ansText && opts.skipUnanswered) continue;

      const front = sanitizeTsvField(formatQuestionFrontHtml(q));
      const backParts = [escapeHtml(ansText || '(Chưa có đáp án)')];
      if (opts.includeExplanation !== false) {
        if (d?.proofReason) backParts.push(`<i>Chứng minh: ${escapeHtml(d.proofReason)}</i>`);
        else if (d?.verify?.reason) backParts.push(`<i>${escapeHtml(d.verify.reason)}</i>`);
        if (d?.verify?.citation) backParts.push(`[${escapeHtml(d.verify.citation)}]`);
      }
      const back = sanitizeTsvField(backParts.join('<br>'));

      const tk = topicKeyOf(q);
      const bid = bitIdOf(q, tk);
      const tName = resolveTopicName(q, topicNames);
      const tags = [
        opts.deckTag || 'quizmaster',
        slugTag(typeOf(q)),
        bid ? `bit_${bid}` : '',
        slugTag(tName),
        d?.locked ? 'locked' : d ? 'draft' : 'unanswered'
      ].filter(Boolean);
      const uniqueTags = [...new Set(tags)].join(' ');

      rows.push(`${front}\t${back}\t${sanitizeTsvField(uniqueTags)}`);
    }

    return rows.join('\n');
  }

  function downloadAnkiTSV(questions, drafts = {}, opts = {}) {
    const tsv = exportAnkiTSV(questions, drafts, opts);
    if (!hasDom() || typeof Blob === 'undefined' || typeof URL === 'undefined') return tsv;
    const blob = new Blob(['\ufeff' + tsv], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = opts.fileName || `quizmaster_anki_${new Date().toISOString().slice(0, 10)}.tsv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return tsv;
  }

  function buildPrintSheetHTML(questions = [], drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const title = opts.title || 'QuizMaster - Phiếu ôn tập Truyền thông đa phương tiện';
    const hideAnswers = !!opts.hideAnswers;
    const answerKeyAtEnd = opts.answerKeyAtEnd !== false;
    const columns = Number(opts.columns) === 2 ? 2 : 1;
    const paperSize = String(opts.paperSize || 'A4').toUpperCase() === 'A5' ? 'A5' : 'A4';
    const includeImages = opts.includeImages !== false;
    const includeExplanations = opts.includeExplanations !== false;
    const topicNames = opts.topicNames || {};
    const V = getVerifier();
    const dateStr = opts.dateStr || new Date().toLocaleDateString('vi-VN');

    const answerKeyItems = [];

    const cardsHtml = list.map((q, idx) => {
      const type = typeOf(q);
      const topic = resolveTopicName(q, topicNames);
      const d = resolveDraft(q, drafts);
      const ansText = formatAnswerValue(q, d?.value) || clean(q.answer) || 'Chưa có đáp án';
      answerKeyItems.push({ num: idx + 1, ans: ansText, locked: !!d?.locked });

      let bodyHtml = '';
      if (type === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
        const chosenSet = new Set((d?.value?.choices || []).map(fold));
        bodyHtml = `<ol class="ps-options" type="A">${q.options.map(opt => {
          const isAns = !hideAnswers && chosenSet.has(fold(opt));
          return `<li class="${isAns ? 'is-ans' : ''}">${formatAcademicText(opt)}</li>`;
        }).join('')}</ol>`;
      } else if (type === 'match' && q.matchData) {
        const colA = (q.matchData.colA || []).map(x => `<p><b>${escapeHtml(x.key)}.</b> ${formatAcademicText(x.text)}</p>`).join('');
        const colB = (q.matchData.colB || []).map(x => `<p><b>${escapeHtml(x.key)}.</b> ${formatAcademicText(x.text)}</p>`).join('');
        bodyHtml = `<div class="ps-match"><div><strong>Cột A</strong>${colA}</div><div><strong>Cột B</strong>${colB}</div></div>`;
      } else if (type === 'sequences') {
        const steps = q.sequenceItems?.length ? q.sequenceItems : q.steps || [];
        bodyHtml = `<ul class="ps-seq">${steps.map(s => `<li>${formatAcademicText(s)}</li>`).join('')}</ul>`;
      } else if (type === 'fill') {
        bodyHtml = `<div class="ps-fill-line">Trả lời: ............................................................</div>`;
      }

      const imgs = includeImages ? [...new Set([...(q.images || []), q.imageUrl].filter(Boolean))].map(safeUrl).filter(Boolean) : [];
      const imgHtml = imgs.map(src => `<img class="ps-img" src="${escapeHtml(src)}" alt="Hình minh họa câu ${idx + 1}">`).join('');

      let waveHtml = '';
      if (opts.includeWaveforms !== false && V && typeof V.detectLineCodeQuestion === 'function' && typeof V.renderLineCodeSVG === 'function') {
        const info = V.detectLineCodeQuestion(q);
        if (info && info.bits && info.schemes?.length) {
          const sid = info.schemes[0];
          waveHtml = `<div class="ps-wave"><div class="ps-wave-label">Dạng sóng tham chiếu (${escapeHtml(sid.toUpperCase())}, bit ${escapeHtml(info.bits)}):</div>${V.renderLineCodeSVG(info.bits, sid, { manchesterMode: 'thomas', cellW: 32 })}</div>`;
        }
      }

      const explainText = includeExplanations ? (d?.proofReason || d?.verify?.reason || '') : '';
      const explainHtml = explainText
        ? `<div class="ps-explain${hideAnswers ? ' is-hidden' : ''}"><b>Giải thích:</b> ${formatAcademicText(explainText)}${d?.verify?.citation ? ` [${escapeHtml(d.verify.citation)}]` : ''}</div>`
        : '';
      const inlineAnswer = `<div class="ps-answer${hideAnswers ? ' is-hidden' : ''}"><b>Đáp án${d?.locked ? ' (đã chốt)' : ''}:</b> ${formatAcademicText(ansText)}</div>${explainHtml}`;

      return `
        <article class="ps-card">
          <div class="ps-card-meta">
            <span class="ps-num">Câu ${idx + 1}</span>
            <span>${escapeHtml(TYPE_LABELS[type] || type)}</span>
            <span>${escapeHtml(topic)}</span>
          </div>
          <h2 class="ps-q">${formatAcademicText(q.question || '')}</h2>
          ${imgHtml}
          ${bodyHtml}
          ${waveHtml}
          ${inlineAnswer}
        </article>
      `;
    }).join('');

    const keySection = hideAnswers && answerKeyAtEnd && answerKeyItems.length
      ? `
        <section class="ps-key-page">
          <h2>Bảng đáp án đối chiếu</h2>
          <div class="ps-key-grid">
            ${answerKeyItems.map(it => `<div class="ps-key-item"><b>Câu ${it.num}:</b> ${escapeHtml(it.ans)}</div>`).join('')}
          </div>
        </section>
      `
      : '';

    const sheetWidth = paperSize === 'A5' ? '148mm' : '210mm';
    const baseFont = paperSize === 'A5' ? '11.5px' : '13px';
    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: ${paperSize}; margin: ${paperSize === 'A5' ? '10mm' : '14mm'}; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: "Inter", "Segoe UI", Arial, sans-serif; color: #09090b; background: #f6f6f7; font-size: ${baseFont}; line-height: 1.5; }
    .ps-toolbar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 20px; background: #18181b; color: #fafafa; }
    .ps-toolbar-actions { display: flex; gap: 8px; }
    .ps-btn { height: 32px; padding: 0 12px; border-radius: 6px; border: 1px solid #3f3f46; background: #27272a; color: #fafafa; font: inherit; font-size: 12.5px; cursor: pointer; }
    .ps-btn-primary { background: #fafafa; color: #09090b; border-color: #fafafa; font-weight: 600; }
    .ps-sheet { max-width: ${sheetWidth}; margin: 18px auto 40px; padding: ${paperSize === 'A5' ? '10mm' : '16mm 14mm'}; background: #ffffff; border: 1px solid #e4e4e7; border-radius: 8px; }
    .ps-header { border-bottom: 2px solid #18181b; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
    .ps-header h1 { font-size: ${paperSize === 'A5' ? '15px' : '18px'}; font-weight: 700; letter-spacing: -0.02em; }
    .ps-header-meta { font-size: 11.5px; color: #52525b; text-align: right; }
    .ps-cards { ${columns === 2 ? 'column-count: 2; column-gap: 16px;' : ''} }
    .ps-card { padding: 10px 0 12px; border-bottom: 1px solid #e4e4e7; break-inside: avoid; page-break-inside: avoid; }
    .ps-card:last-child { border-bottom: 0; }
    .ps-card-meta { display: flex; gap: 10px; font-size: 11px; color: #52525b; margin-bottom: 4px; }
    .ps-num { font-family: ui-monospace, monospace; font-weight: 700; color: #09090b; }
    .ps-q { font-size: ${paperSize === 'A5' ? '12.5px' : '14px'}; font-weight: 600; margin-bottom: 6px; color: #09090b; }
    .qm-bits-chip { font-family: ui-monospace, monospace; background: #f1f1f3; padding: 0 4px; border-radius: 3px; font-size: 0.92em; }
    .ps-img { display: block; max-width: 100%; max-height: 190px; object-fit: contain; margin: 6px 0; border: 1px solid #d4d4d8; border-radius: 6px; }
    .ps-options { padding-left: 20px; display: grid; grid-template-columns: ${columns === 2 ? '1fr' : '1fr 1fr'}; gap: 4px 16px; margin-top: 4px; }
    .ps-options li.is-ans { font-weight: 700; color: #15803d; }
    .ps-match { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 6px; font-size: 12px; }
    .ps-match > div { border: 1px solid #e4e4e7; border-radius: 6px; padding: 6px 9px; }
    .ps-seq { padding-left: 18px; margin-top: 4px; }
    .ps-fill-line { margin-top: 6px; color: #52525b; }
    .ps-wave { margin-top: 8px; padding: 6px 8px; border: 1px solid #e4e4e7; border-radius: 6px; overflow-x: auto; }
    .ps-wave-label { font-size: 11px; color: #52525b; margin-bottom: 4px; }
    .ps-answer { margin-top: 6px; padding: 5px 9px; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; font-size: 12px; color: #15803d; }
    .ps-explain { margin-top: 4px; font-size: 11.5px; color: #52525b; }
    .ps-answer.is-hidden, .ps-explain.is-hidden { display: none; }
    .ps-key-page { margin-top: 24px; padding-top: 14px; border-top: 2px solid #18181b; page-break-before: always; break-before: page; }
    .ps-key-page h2 { font-size: 15px; margin-bottom: 10px; }
    .ps-key-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px 16px; font-size: 12px; }
    @media print {
      body { background: #ffffff; }
      .ps-toolbar { display: none !important; }
      .ps-sheet { max-width: none; margin: 0; padding: 0; border: 0; border-radius: 0; }
    }
  </style>
</head>
<body>
  <div class="ps-toolbar">
    <span>${escapeHtml(title)} (${list.length} câu · ${paperSize} · ${columns} cột)</span>
    <div class="ps-toolbar-actions">
      <button type="button" class="ps-btn" data-ps-toggle>Ẩn / Hiện đáp án</button>
      <button type="button" class="ps-btn ps-btn-primary" data-ps-print>In / Lưu PDF (${paperSize})</button>
      <button type="button" class="ps-btn" data-ps-close>Đóng</button>
    </div>
  </div>
  <main class="ps-sheet">
    <header class="ps-header">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <div>Chế độ: ${hideAnswers ? 'Đề tự luyện (ẩn đáp án)' : 'Phiếu ôn tập kèm đáp án'}</div>
      </div>
      <div class="ps-header-meta">
        <div>Ngày xuất: ${escapeHtml(dateStr)}</div>
        <div>Tổng số: ${list.length} câu hỏi (${paperSize}, ${columns} cột)</div>
      </div>
    </header>
    <div class="ps-cards">${cardsHtml || '<p>Không có câu hỏi nào để in.</p>'}</div>
    ${keySection}
  </main>
</body>
</html>`;
  }

  function bindPrintSheetEvents(targetDoc, targetWin, onClose) {
    if (!targetDoc || typeof targetDoc.addEventListener !== 'function') return;
    targetDoc.addEventListener('click', e => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('[data-ps-toggle]')) {
        targetDoc.querySelectorAll('.ps-answer').forEach(el => el.classList.toggle('is-hidden'));
      } else if (target.closest('[data-ps-print]')) {
        targetWin?.print?.();
      } else if (target.closest('[data-ps-close]')) {
        if (typeof onClose === 'function') onClose();
        else targetWin?.close?.();
      }
    });
  }

  function openPrintSheet(questions = [], drafts = {}, opts = {}) {
    const html = buildPrintSheetHTML(questions, drafts, opts);
    if (typeof window === 'undefined') return { html, win: null };
    let win = null;
    try {
      win = window.open('', '_blank');
      if (win && win.document) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        bindPrintSheetEvents(win.document, win);
      }
    } catch (_) {
      win = null;
    }
    if (!win && hasDom()) {
      // Fallback preview modal with iframe if popups are blocked
      const backdrop = document.createElement('div');
      backdrop.className = 'qm-modal-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.innerHTML = `
        <div class="qm-modal qm-print-fallback-modal">
          <header class="qm-modal-head">
            <h3>Xem trước bản in A4</h3>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-primary" data-ps-print>In / Lưu PDF</button>
              <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
            </div>
          </header>
          <iframe class="qm-print-iframe" title="Bản in A4"></iframe>
        </div>
      `;
      const iframe = backdrop.querySelector('iframe');
      document.body.appendChild(backdrop);
      if (iframe && iframe.contentDocument) {
        iframe.contentDocument.open();
        iframe.contentDocument.write(html);
        iframe.contentDocument.close();
        bindPrintSheetEvents(iframe.contentDocument, iframe.contentWindow, () => backdrop.remove());
      }
      backdrop.addEventListener('click', e => {
        if (e.target === backdrop || e.target.closest('[data-qm-close]')) backdrop.remove();
        if (e.target.closest('[data-ps-print]')) iframe?.contentWindow?.print?.();
      });
    }
    return { html, win };
  }

  /* =========================================================================
     13. v2.1.0 DOMAIN UX & HIGH-SPEED TRIAGE MODULES (#13, #15, #19, #22, #26, #27)
     ========================================================================= */

  /* --- (#15) Academic Text Formatter: Superscripts + 4-bit Nibble Binary Chips --- */
  function groupBitNibbles(rawBits) {
    const compact = String(rawBits || '').replace(/\s+/g, '');
    const parts = [];
    for (let i = 0; i < compact.length; i += 4) {
      parts.push(compact.slice(i, i + 4));
    }
    return parts.join(' ');
  }

  function formatAcademicText(rawText) {
    const escaped = escapeHtml(rawText ?? '');
    if (!escaped) return '';

    // 1. Format binary strings >= 4 bits (e.g. "0000 1111", "101100001") while avoiding decimal powers of 10 like "1000 m"
    const BIT_CTX_RE = /(?:bit|bits|chuỗi|chuoi|dòng|dong|mã|ma|nhị phân|nhi phan|pcm|crc|từ mã|tu ma|đa thức|da thuc|hdb3|manchester|unipolar|polar|bipolar)\s*[:=]?\s*$/i;
    const withBits = escaped.replace(
      /(^|[^A-Za-z0-9_.,])([01](?:[01 ]{2,38}[01]))(?=$|[^A-Za-z0-9_.,])/g,
      (full, lead, candidate, offset, str) => {
        // Reject multiple consecutive spaces or stray single-bit fragments
        if (/  /.test(candidate)) return full;
        const compact = candidate.replace(/\s+/g, '');
        if (compact.length < 4 || compact.length > 32) return full;
        const hasSpaces = /\s/.test(candidate);
        const isDecimalTenPow = /^10+$/.test(compact);
        if (isDecimalTenPow && !hasSpaces) {
          const before = str.slice(Math.max(0, offset - 32), offset + lead.length);
          const after = str.slice(offset + full.length, offset + full.length + 12);
          if (!BIT_CTX_RE.test(before) && !/^\s*bit/i.test(after)) {
            return full;
          }
        }
        return `${lead}<code class="qm-bits-chip">${groupBitNibbles(compact)}</code>`;
      }
    );

    // 2. Convert math superscripts outside HTML tags: x^5, 2^n, 10^-3, x^(k-1), 2^{n-1}
    const parts = withBits.split(/(<[^>]+>)/g);
    let insideCode = false;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (seg.startsWith('<')) {
        if (/^<code\b/i.test(seg)) insideCode = true;
        else if (/^<\/code>/i.test(seg)) insideCode = false;
        continue;
      }
      if (insideCode) continue;
      parts[i] = seg.replace(
        /([A-Za-z0-9)])\^(?:\(([^()]{1,18})\)|\{([^{}]{1,18})\}|(-?[A-Za-z0-9]{1,8}))/g,
        (_, base, pExp, bExp, sExp) => `${base}<sup>${pExp ?? bExp ?? sExp}</sup>`
      );
    }
    return parts.join('');
  }

  /* --- (#27) Compact Relative Time Formatter --- */
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatShortRelativeTime(iso, nowMs = Date.now()) {
    if (!iso) return { short: 'Ban đầu', full: 'Không rõ thời gian' };
    const d = iso instanceof Date ? iso : new Date(iso);
    const ts = d.getTime();
    if (Number.isNaN(ts)) return { short: 'Ban đầu', full: 'Không rõ thời gian' };

    const full = `${pad2(d.getHours())}:${pad2(d.getMinutes())} ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));

    let short;
    if (diffSec < 45) short = 'Vừa xong';
    else if (diffSec < 3600) short = `${Math.floor(diffSec / 60)}p trước`;
    else if (diffSec < 86400) short = `${Math.floor(diffSec / 3600)}g trước`;
    else if (diffSec < 86400 * 30) short = `${Math.floor(diffSec / 86400)}ng trước`;
    else short = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;

    return { short, full };
  }

  /* --- (#26 + v3.0.0 + v3.1.0) Display Preferences Engine --- */
  const DISPLAY_STORAGE_KEY = 'qm_display';
  const FONT_SIZES = ['sm', 'md', 'lg'];
  const DENSITIES = ['comfortable', 'compact'];
  const ACCENTS = ['cobalt', 'emerald', 'slate'];
  const FONT_FAMILIES = ['inter', 'plex', 'atkinson'];
  const READING_WIDTHS = ['standard', 'wide', 'two-col'];
  const MOTIONS = ['full', 'lite', 'off'];
  const DEFAULT_DISPLAY = {
    fontSize: 'md',
    density: 'comfortable',
    sidebarCollapsed: false,
    accent: 'cobalt',
    fontFamily: 'inter',
    colorblind: false,
    readingWidth: 'standard',
    recallBlur: false,
    motion: 'full'
  };
  const displayListeners = new Set();
  let displayState = { ...DEFAULT_DISPLAY };

  function detectDefaultMotion() {
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'off';
      }
    } catch (_) {}
    return 'full';
  }

  function currentMotionMode() {
    if (typeof document !== 'undefined' && document.documentElement?.dataset?.motion) {
      const m = document.documentElement.dataset.motion;
      if (MOTIONS.includes(m)) return m;
    }
    return displayState.motion || 'full';
  }

  function isMotionOff() {
    return currentMotionMode() === 'off';
  }

  function isMotionFull() {
    return currentMotionMode() === 'full';
  }

  function applyDisplayDom(st) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const ds = document.documentElement.dataset;
    ds.fontSize = st.fontSize;
    ds.density = st.density;
    ds.sidebar = st.sidebarCollapsed ? 'collapsed' : 'open';
    ds.accent = st.accent;
    ds.fontFamily = st.fontFamily;
    ds.colorblind = st.colorblind ? 'true' : 'false';
    ds.width = st.readingWidth;
    ds.recallBlur = st.recallBlur ? 'true' : 'false';
    ds.motion = MOTIONS.includes(st.motion) ? st.motion : 'full';
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.kho-layout, .bank-section.kho').forEach(el => {
        el.classList.toggle('is-sidebar-collapsed', !!st.sidebarCollapsed);
      });
    }
  }

  function emitDisplay(persist = true) {
    const snap = { ...displayState };
    applyDisplayDom(snap);
    if (persist) writeStorage(DISPLAY_STORAGE_KEY, JSON.stringify(snap));
    for (const fn of displayListeners) {
      try { fn(snap); } catch (_) {}
    }
    return snap;
  }

  const display = {
    STORAGE_KEY: DISPLAY_STORAGE_KEY,
    FONT_SIZES,
    DENSITIES,
    ACCENTS,
    FONT_FAMILIES,
    READING_WIDTHS,
    MOTIONS,

    init(defaults = {}) {
      let saved = null;
      const raw = readStorage(DISPLAY_STORAGE_KEY);
      if (raw) {
        try { saved = JSON.parse(raw); } catch (_) {}
      }
      const hasSavedMotion = saved && typeof saved === 'object' && MOTIONS.includes(saved.motion);
      const hasDefaultMotion = defaults && MOTIONS.includes(defaults.motion);
      const fallbackMotion = hasDefaultMotion ? defaults.motion : detectDefaultMotion();
      const src = { ...DEFAULT_DISPLAY, ...defaults, ...(saved && typeof saved === 'object' ? saved : {}) };
      displayState = {
        fontSize: FONT_SIZES.includes(src.fontSize) ? src.fontSize : 'md',
        density: DENSITIES.includes(src.density) ? src.density : 'comfortable',
        sidebarCollapsed: !!src.sidebarCollapsed,
        accent: ACCENTS.includes(src.accent) ? src.accent : 'cobalt',
        fontFamily: FONT_FAMILIES.includes(src.fontFamily) ? src.fontFamily : 'inter',
        colorblind: !!src.colorblind,
        readingWidth: READING_WIDTHS.includes(src.readingWidth) ? src.readingWidth : 'standard',
        recallBlur: !!src.recallBlur,
        motion: hasSavedMotion ? saved.motion : fallbackMotion
      };
      return emitDisplay(false);
    },

    get() {
      return { ...displayState };
    },

    setFontSize(size) {
      displayState = { ...displayState, fontSize: FONT_SIZES.includes(size) ? size : 'md' };
      return emitDisplay(true);
    },

    setDensity(density) {
      displayState = { ...displayState, density: DENSITIES.includes(density) ? density : 'comfortable' };
      return emitDisplay(true);
    },

    setSidebarCollapsed(collapsed) {
      displayState = { ...displayState, sidebarCollapsed: !!collapsed };
      return emitDisplay(true);
    },

    toggleSidebar() {
      return this.setSidebarCollapsed(!displayState.sidebarCollapsed);
    },

    setAccent(accent) {
      displayState = { ...displayState, accent: ACCENTS.includes(accent) ? accent : 'cobalt' };
      return emitDisplay(true);
    },

    setFontFamily(fontFamily) {
      displayState = { ...displayState, fontFamily: FONT_FAMILIES.includes(fontFamily) ? fontFamily : 'inter' };
      return emitDisplay(true);
    },

    setColorblind(enabled) {
      displayState = { ...displayState, colorblind: !!enabled };
      return emitDisplay(true);
    },

    setReadingWidth(readingWidth) {
      displayState = { ...displayState, readingWidth: READING_WIDTHS.includes(readingWidth) ? readingWidth : 'standard' };
      return emitDisplay(true);
    },

    setRecallBlur(enabled) {
      displayState = { ...displayState, recallBlur: !!enabled };
      return emitDisplay(true);
    },

    toggleRecallBlur() {
      return this.setRecallBlur(!displayState.recallBlur);
    },

    setMotion(mode) {
      displayState = { ...displayState, motion: MOTIONS.includes(mode) ? mode : 'full' };
      return emitDisplay(true);
    },

    reset() {
      displayState = { ...DEFAULT_DISPLAY, motion: detectDefaultMotion() };
      return emitDisplay(true);
    },

    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      displayListeners.add(fn);
      return () => displayListeners.delete(fn);
    }
  };

  /* --- (#13) Match Pair Cross-Highlight Hover --- */
  const wiredMatchRoots = new WeakMap();

  function wireMatchHover(rootEl) {
    if (!rootEl || typeof rootEl.addEventListener !== 'function') {
      return { destroy() {} };
    }
    if (wiredMatchRoots.has(rootEl)) {
      return wiredMatchRoots.get(rootEl);
    }

    function clearScope(scope) {
      if (!scope || typeof scope.querySelectorAll !== 'function') return;
      scope.classList?.remove('has-pair-hover');
      scope.querySelectorAll('.is-pair-hover').forEach(el => el.classList.remove('is-pair-hover'));
    }

    function highlightPair(target) {
      const item = target?.closest?.('[data-match-pair], [data-pair-a], [data-pair-b]');
      if (!item || !rootEl.contains(item)) return;
      const scope = item.closest('.kho-card, .match-container, .ai-editor, .qm-triage-left') || rootEl;
      clearScope(scope);

      const pairId = item.dataset.matchPair;
      const aKey = item.dataset.pairA;
      const bKey = item.dataset.pairB;
      const matches = [];

      if (pairId !== undefined && pairId !== '') {
        scope.querySelectorAll(`[data-match-pair="${pairId}"]`).forEach(el => matches.push(el));
      } else if (aKey) {
        scope.querySelectorAll(`[data-pair-a="${aKey}"]`).forEach(el => matches.push(el));
        const sel = scope.querySelector(`select[data-a="${aKey}"]`);
        if (sel?.value) {
          scope.querySelectorAll(`[data-pair-b="${sel.value}"]`).forEach(el => matches.push(el));
        }
      } else if (bKey) {
        scope.querySelectorAll(`[data-pair-b="${bKey}"]`).forEach(el => matches.push(el));
        scope.querySelectorAll('select[data-a]').forEach(sel => {
          if (sel.value === bKey) {
            matches.push(sel.closest('.ai-match-row') || sel);
            scope.querySelectorAll(`[data-pair-a="${sel.dataset.a}"]`).forEach(el => matches.push(el));
          }
        });
      }

      if (matches.length) {
        scope.classList?.add('has-pair-hover');
        matches.forEach(el => el.classList.add('is-pair-hover'));
      }
    }

    function onLeave(e) {
      const item = e.target?.closest?.('[data-match-pair], [data-pair-a], [data-pair-b]');
      if (!item) return;
      const next = e.relatedTarget?.closest?.('[data-match-pair], [data-pair-a], [data-pair-b]');
      if (item === next) return;
      const scope = item.closest('.kho-card, .match-container, .ai-editor, .qm-triage-left') || rootEl;
      clearScope(scope);
    }

    const onEnter = e => highlightPair(e.target);
    rootEl.addEventListener('mouseover', onEnter);
    rootEl.addEventListener('focusin', onEnter);
    rootEl.addEventListener('mouseout', onLeave);
    rootEl.addEventListener('focusout', onLeave);

    const handle = {
      destroy() {
        rootEl.removeEventListener('mouseover', onEnter);
        rootEl.removeEventListener('focusin', onEnter);
        rootEl.removeEventListener('mouseout', onLeave);
        rootEl.removeEventListener('focusout', onLeave);
        wiredMatchRoots.delete(rootEl);
      }
    };
    wiredMatchRoots.set(rootEl, handle);
    return handle;
  }

  /* --- (#22) Undo Toast with Ctrl+Z Listener --- */
  let activeUndoToast = null;

  function showUndoToast(message, onUndo, opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const setTimer = opts.setTimeout || setTimeout;
    const clearTimer = opts.clearTimeout || clearTimeout;
    const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
    const durationMs = Math.max(1000, Number(opts.durationMs) || 5000);
    const undoLabel = opts.undoLabel || 'Hoàn tác';

    if (activeUndoToast && activeUndoToast.isActive()) {
      activeUndoToast.dismiss();
    }

    let active = true;
    let undone = false;
    let timerId = null;
    let toastEl = null;
    let remainingMs = durationMs;
    let startedAt = nowFn();
    let paused = false;

    function startCountdown(ms) {
      if (!active) return;
      if (timerId !== null) { clearTimer(timerId); timerId = null; }
      remainingMs = Math.max(120, Number(ms) || durationMs);
      startedAt = nowFn();
      timerId = setTimer(() => cleanup(), remainingMs);
    }

    function pauseCountdown() {
      if (!active || paused) return;
      paused = true;
      const elapsed = Math.max(0, nowFn() - startedAt);
      remainingMs = Math.max(250, remainingMs - elapsed);
      if (timerId !== null) { clearTimer(timerId); timerId = null; }
      toastEl?.classList?.add('is-paused');
    }

    function resumeCountdown() {
      if (!active || !paused) return;
      paused = false;
      toastEl?.classList?.remove('is-paused');
      startCountdown(remainingMs);
    }

    function cleanup() {
      if (!active) return;
      active = false;
      if (timerId !== null) { clearTimer(timerId); timerId = null; }
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('keydown', onKeyDown);
      }
      if (toastEl && typeof toastEl.remove === 'function') {
        toastEl.remove();
        toastEl = null;
      }
      if (activeUndoToast === handle) activeUndoToast = null;
    }

    function triggerUndo() {
      if (!active || undone) return false;
      undone = true;
      cleanup();
      if (typeof onUndo === 'function') onUndo();
      return true;
    }

    function onKeyDown(e) {
      if (!active || !e) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'z') {
        if (isEditableTarget(e.target)) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        triggerUndo();
      }
    }

    if (doc && doc.body && typeof doc.createElement === 'function') {
      let stack = doc.querySelector?.('.qm-toast-stack');
      if (!stack) {
        stack = doc.createElement('div');
        stack.className = 'qm-toast-stack';
        stack.setAttribute('aria-live', 'polite');
        stack.setAttribute('aria-atomic', 'false');
        doc.body.appendChild(stack);
      }
      toastEl = doc.createElement('div');
      toastEl.className = 'qm-undo-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.innerHTML = `
        <span class="qm-toast-msg">${escapeHtml(message || '')}</span>
        ${typeof onUndo === 'function' ? `<button type="button" class="btn btn-outline qm-toast-undo" data-toast-undo>${escapeHtml(undoLabel)} <kbd class="qm-kbd">Ctrl+Z</kbd></button>` : ''}
        <button type="button" class="qm-toast-close" data-toast-close aria-label="Đóng thông báo">×</button>
        <span class="qm-toast-progress" style="animation-duration:${durationMs}ms"></span>
      `;
      toastEl.addEventListener('click', e => {
        if (e.target?.closest?.('[data-toast-undo]')) triggerUndo();
        else if (e.target?.closest?.('[data-toast-close]')) cleanup();
      });
      toastEl.addEventListener('mouseenter', pauseCountdown);
      toastEl.addEventListener('mouseleave', resumeCountdown);
      stack.appendChild(toastEl);
    }

    if (doc && typeof doc.addEventListener === 'function' && typeof onUndo === 'function') {
      doc.addEventListener('keydown', onKeyDown);
    }

    startCountdown(durationMs);

    const handle = {
      undo: triggerUndo,
      dismiss: cleanup,
      isActive: () => active,
      wasUndone: () => undone
    };
    activeUndoToast = handle;
    return handle;
  }

  /* --- (#19) Focus Triage Modal + Pure State Controller --- */
  function createTriageController(opts = {}) {
    const items = Array.isArray(opts.items) ? opts.items.filter(Boolean) : [];
    let index = items.length ? Math.max(0, Math.min(items.length - 1, Number(opts.startIndex) || 0)) : -1;
    let lockedCount = 0;

    function current() {
      return index >= 0 && index < items.length ? items[index] : null;
    }

    function currentMeta() {
      const q = current();
      if (!q) return {};
      return typeof opts.getMeta === 'function' ? (opts.getMeta(q, index) || {}) : {};
    }

    function goTo(nextIdx) {
      if (!items.length) { index = -1; return null; }
      index = Math.max(0, Math.min(items.length - 1, Number(nextIdx) || 0));
      return current();
    }

    function next() {
      if (!items.length) return null;
      if (index < items.length - 1) index++;
      return current();
    }

    function prev() {
      if (!items.length) return null;
      if (index > 0) index--;
      return current();
    }

    async function lockAndAdvance() {
      const q = current();
      if (!q) return { advanced: false, done: true };
      const meta = currentMeta();
      if (typeof opts.onLock === 'function') {
        await opts.onLock(q, meta, index);
      }
      lockedCount++;
      const atEnd = index >= items.length - 1;
      if (!atEnd) index++;
      return { advanced: !atEnd, done: atEnd, index, lockedCount };
    }

    async function pickChoice(choiceIdx) {
      const q = current();
      if (!q || typeOf(q) !== 'multiplechoice' || !Array.isArray(q.options)) return null;
      const opt = q.options[choiceIdx];
      if (opt === undefined) return null;
      const meta = currentMeta();
      if (typeof opts.onPickChoice === 'function') {
        await opts.onPickChoice(q, opt, meta, index);
      }
      return opt;
    }

    return {
      get size() { return items.length; },
      getIndex: () => index,
      getLockedCount: () => lockedCount,
      current,
      currentMeta,
      goTo,
      next,
      prev,
      lockAndAdvance,
      pickChoice,
      getState: () => ({
        index,
        total: items.length,
        lockedCount,
        item: current(),
        hasPrev: index > 0,
        hasNext: index >= 0 && index < items.length - 1
      })
    };
  }

  let activeTriageModal = null;

  function openTriageModal(opts = {}) {
    const ctrl = createTriageController(opts);
    if (!hasDom() || !ctrl.size) return null;
    if (activeTriageModal) activeTriageModal.close();

    const docs = Array.isArray(opts.docs) && opts.docs.length
      ? opts.docs
      : (root.QuizSyllabus?.getDocs?.() || root.DEFAULT_SYLLABUS_DOCS || []);

    let activeDocId = '';
    let slideQuery = '';

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop qm-triage-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Chế độ rà soát tập trung');

    backdrop.innerHTML = `
      <div class="qm-triage-shell">
        <header class="qm-triage-header">
          <div class="qm-triage-head-left">
            <h3>Rà soát tập trung</h3>
            <span class="qm-triage-counter qm-mono" data-tr-counter>1 / ${ctrl.size}</span>
            <div class="qm-triage-progress"><span data-tr-bar></span></div>
          </div>
          <div class="qm-triage-head-right">
            <span class="qm-triage-hints"><kbd class="qm-kbd">1-4</kbd> chọn · <kbd class="qm-kbd">L</kbd> chốt & tiếp · <kbd class="qm-kbd">J/K</kbd> chuyển · <kbd class="qm-kbd">Esc</kbd> đóng</span>
            <button type="button" class="btn btn-outline" data-tr-close>Đóng</button>
          </div>
        </header>
        <div class="qm-triage-minimap" data-tr-minimap role="navigation" aria-label="Bản đồ chấm câu hỏi"></div>
        <div class="qm-triage-split" data-tr-split>
          <section class="qm-triage-left" data-tr-left></section>
          <div class="qm-split-handle qm-triage-resize" data-tr-resize role="separator" aria-orientation="vertical" aria-label="Kéo đổi tỷ lệ hai khung" tabindex="0"></div>
          <aside class="qm-triage-right">
            <div class="qm-triage-slide-bar">
              <select class="filter-select" data-tr-doc-select aria-label="Chọn giáo trình đối chiếu">
                ${docs.map(d => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.title || d.fileName || d.id)}</option>`).join('')}
              </select>
              <input type="search" class="search-input" data-tr-slide-search placeholder="Tô sáng thuật ngữ trong slide...">
            </div>
            <div class="qm-triage-slide-body" data-tr-slide-body></div>
          </aside>
        </div>
        <footer class="qm-triage-footer">
          <button type="button" class="btn btn-outline" data-tr-prev>← Trước (K)</button>
          <div class="qm-triage-foot-mid">
            <button type="button" class="btn btn-outline" data-tr-ask>Hỏi AI (A)</button>
            <button type="button" class="btn btn-outline" data-tr-verify>Kiểm định (V)</button>
            <button type="button" class="btn btn-primary" data-tr-lock>Chốt & Tiếp (L)</button>
          </div>
          <button type="button" class="btn btn-outline" data-tr-next>Sau (J) →</button>
        </footer>
      </div>
    `;

    const leftEl = backdrop.querySelector('[data-tr-left]');
    const splitEl = backdrop.querySelector('[data-tr-split]');
    const resizeEl = backdrop.querySelector('[data-tr-resize]');
    const minimapEl = backdrop.querySelector('[data-tr-minimap]');
    const counterEl = backdrop.querySelector('[data-tr-counter]');
    const barEl = backdrop.querySelector('[data-tr-bar]');
    const docSel = backdrop.querySelector('[data-tr-doc-select]');
    const slideSearch = backdrop.querySelector('[data-tr-slide-search]');
    const slideBody = backdrop.querySelector('[data-tr-slide-body]');
    const prevBtn = backdrop.querySelector('[data-tr-prev]');
    const nextBtn = backdrop.querySelector('[data-tr-next]');
    const lockBtn = backdrop.querySelector('[data-tr-lock]');
    const matchHoverHandle = wireMatchHover(leftEl);
    const splitHandle = makeResizableSplit(splitEl, resizeEl, 'qm_triage_split', { mode: 'split', minPct: 36, maxPct: 74 });
    const rawItems = Array.isArray(opts.items) ? opts.items.filter(Boolean) : [];

    function renderMinimap(curIdx) {
      if (!minimapEl) return;
      let lockedTotal = 0;
      const states = rawItems.map((item, idx) => {
        const m = typeof opts.getMeta === 'function' ? (opts.getMeta(item, idx) || {}) : {};
        const d = m.draft || null;
        const st = m.state || (!d ? 'none' : d.locked ? 'locked' : 'draft');
        if (st === 'locked') lockedTotal++;
        return m.disputed ? 'alert' : st;
      });
      counterEl.textContent = `Câu ${curIdx + 1}/${rawItems.length} · ${lockedTotal} đã chốt`;
      // Window dots around curIdx if > 80 items so DOM stays super fast
      const maxDots = 80;
      let start = 0;
      let end = rawItems.length;
      if (rawItems.length > maxDots) {
        start = Math.max(0, Math.min(rawItems.length - maxDots, curIdx - Math.floor(maxDots / 2)));
        end = start + maxDots;
      }
      const dots = [];
      for (let i = start; i < end; i++) {
        dots.push(`<button type="button" class="qm-triage-dot is-${states[i]}${i === curIdx ? ' is-current' : ''}" data-tr-dot="${i}" title="Câu ${i + 1}" aria-label="Tới câu ${i + 1}"></button>`);
      }
      minimapEl.innerHTML = dots.join('');
    }

    function renderSlidePane(q, meta, autoResolve = true) {
      const citation = meta?.citation || meta?.draft?.verify?.citation || '';
      const target = resolveSyllabusTarget({
        docs,
        citation: autoResolve ? citation : '',
        query: autoResolve ? '' : slideQuery,
        question: q
      });
      if (autoResolve) {
        activeDocId = target.doc?.id || docs[0]?.id || '';
        slideQuery = target.query || '';
        if (slideSearch) slideSearch.value = slideQuery;
      }
      const doc = docs.find(d => d.id === activeDocId) || docs[0] || null;
      if (docSel && doc) docSel.value = doc.id;
      if (!doc) {
        slideBody.innerHTML = '<p class="qm-empty-note">Chưa có tài liệu giáo trình để đối chiếu.</p>';
        return;
      }
      const chunks = String(doc.content || '').split(/(?=\[(?:Trang|Slide)\s+\d+\])/i).filter(Boolean);
      const terms = extractQueryTerms(slideQuery);
      slideBody.innerHTML = chunks.map(chunk => {
        const hdr = chunk.match(/^\[(Trang|Slide)\s+(\d+)\]/i);
        const pageAttr = hdr ? ` data-page="${hdr[2]}"` : '';
        const isCited = hdr && target.pageNum && Number(hdr[2]) === target.pageNum;
        const { html } = highlightText(chunk.trim(), terms);
        return `<section class="qm-drawer-slide${isCited ? ' is-cited' : ''}"${pageAttr}>${html}</section>`;
      }).join('') || '<p class="qm-empty-note">Tài liệu chưa có văn bản trích xuất.</p>';

      if (autoResolve && target.pageNum) {
        const cited = slideBody.querySelector(`[data-page="${target.pageNum}"]`);
        if (cited && typeof cited.scrollIntoView === 'function') cited.scrollIntoView({ block: 'start' });
      } else {
        const firstMark = slideBody.querySelector('mark.qm-hl');
        if (firstMark && typeof firstMark.scrollIntoView === 'function') firstMark.scrollIntoView({ block: 'center' });
      }
    }

    function renderCurrent(autoResolveSlide = true) {
      const q = ctrl.current();
      if (!q) return;
      const st = ctrl.getState();
      const meta = ctrl.currentMeta();
      const draft = meta.draft || null;
      const state = meta.state || (!draft ? 'none' : draft.locked ? 'locked' : 'draft');
      const type = typeOf(q);
      const topic = meta.topic || resolveTopicName(q);

      renderMinimap(st.index);
      barEl.style.width = `${Math.round(((st.index + 1) / Math.max(1, st.total)) * 100)}%`;
      prevBtn.disabled = !st.hasPrev;
      nextBtn.disabled = !st.hasNext;
      lockBtn.textContent = state === 'locked' ? (st.hasNext ? 'Đã chốt - Sang câu tiếp (L)' : 'Đã chốt') : (st.hasNext ? 'Chốt & Tiếp (L)' : 'Chốt đáp án (L)');

      const imgs = [...new Set([...(q.images || []), q.imageUrl].filter(Boolean))].map(safeUrl).filter(Boolean);
      const imgHtml = imgs.map(src => `
        <div class="kho-img-frame">
          <img class="bank-question-image qm-img-smart-invert" src="${escapeHtml(src)}" data-tr-zoom-src="${escapeHtml(src)}" alt="Hình minh họa câu hỏi" loading="lazy" decoding="async">
          <span class="kho-img-zoom-badge">Phóng to + Lưới bit</span>
        </div>
      `).join('');

      let bodyHtml = '';
      if (type === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
        const isSingle = q.selectionMode === 'single';
        const chosenSet = new Set((draft?.value?.choices || []).map(fold));
        bodyHtml = `<div class="qm-triage-options">${q.options.map((opt, idx) => {
          const picked = chosenSet.has(fold(opt));
          const indicatorCls = isSingle ? 'kho-opt-radio' : 'kho-opt-check';
          return `
            <button type="button" class="qm-triage-opt${picked ? ' is-selected' : ''}${state === 'locked' ? ' is-locked' : ''}" data-tr-choice="${idx}">
              <span class="${indicatorCls}${picked ? ' is-checked' : ''}" aria-hidden="true"></span>
              ${idx < 4 ? `<span class="kho-opt-key">${idx + 1}</span>` : ''}
              <span class="qm-triage-opt-text">${formatAcademicText(opt)}</span>
            </button>
          `;
        }).join('')}</div>`;
      } else if (type === 'match' && q.matchData) {
        const pairMap = new Map(getCore().rekeyMatchPairs(q, draft?.value).map((p, idx) => [String(p.a), { b: String(p.b), idx }]));
        const colA = (q.matchData.colA || []).map((a, idx) => {
          const hit = pairMap.get(String(a.key));
          const pCls = hit ? ` qm-match-pair-${hit.idx % 6}` : '';
          return `<div class="qm-match-item${pCls}" data-pair-a="${escapeHtml(a.key)}"${hit ? ` data-match-pair="${hit.idx}"` : ''}><b>${escapeHtml(a.key)}.</b> ${formatAcademicText(a.text)}</div>`;
        }).join('');
        const colB = (q.matchData.colB || []).map(b => {
          const matchedEntry = [...pairMap.values()].find(v => v.b === String(b.key));
          const pCls = matchedEntry ? ` qm-match-pair-${matchedEntry.idx % 6}` : '';
          return `<div class="qm-match-item${pCls}" data-pair-b="${escapeHtml(b.key)}"${matchedEntry ? ` data-match-pair="${matchedEntry.idx}"` : ''}><b>${escapeHtml(b.key)}.</b> ${formatAcademicText(b.text)}</div>`;
        }).join('');
        bodyHtml = `<div class="bank-source-columns"><div><strong>Cột A</strong>${colA}</div><div><strong>Cột B</strong>${colB}</div></div>`;
      } else {
        const ans = formatAnswerValue(q, draft?.value || answerValueFromQuestion(q));
        bodyHtml = `<div class="qm-triage-plain-ans"><b>Đáp án hiện tại:</b> ${ans ? formatAcademicText(ans) : 'Chưa có đáp án'}</div>`;
      }

      const evidenceText = meta.evidenceText
        || draft?.proofReason
        || (draft?.verify?.reason ? `${draft.verify.citation ? `[${draft.verify.citation}] ` : ''}${draft.verify.reason}` : '');
      const evidenceTone = draft?.provenBy === 'math' || draft?.verify?.verdict === 'agree'
        ? 'is-ok'
        : draft?.verify?.verdict === 'disagree' || draft?.verify?.verdict === 'proven_wrong'
          ? 'is-err'
          : '';
      const evidenceHtml = evidenceText
        ? `<div class="kho-evidence-strip ${evidenceTone}"><span class="kho-evidence-text">${formatAcademicText(evidenceText)}</span></div>`
        : '';

      const statePillCls = meta.disputed ? 'is-alert' : (state === 'locked' ? 'is-locked' : state === 'draft' ? 'is-draft-quiet' : '');
      leftEl.innerHTML = `
        <div class="qm-triage-meta">
          <span class="q-type-badge">${escapeHtml(TYPE_LABELS[type] || type)}</span>
          <span class="kho-topic">${escapeHtml(topic)}</span>
          ${q.questionId ? `<span class="qm-mono">#${escapeHtml(q.questionId)}</span>` : ''}
          <span class="kho-state kho-state-${escapeHtml(state)} ${statePillCls}">${escapeHtml(STATE_LABELS[state] || state)}</span>
        </div>
        <h2 class="kho-q-text qm-triage-stem">${formatAcademicText(q.question || '')}</h2>
        ${imgHtml}
        ${bodyHtml}
        ${evidenceHtml}
      `;

      renderSlidePane(q, meta, autoResolveSlide);
    }

    async function handleLock() {
      lockBtn.disabled = true;
      try {
        await ctrl.lockAndAdvance();
        renderCurrent(true);
      } finally {
        lockBtn.disabled = false;
      }
    }

    async function handleAction(fn, btn) {
      const q = ctrl.current();
      if (!q || typeof fn !== 'function') return;
      if (btn) btn.disabled = true;
      try {
        await fn(q, ctrl.currentMeta(), ctrl.getIndex());
        renderCurrent(false);
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    backdrop.addEventListener('click', async e => {
      if (e.target === backdrop || e.target.closest('[data-tr-close]')) { handle.close(); return; }
      if (e.target.closest('[data-tr-prev]')) { ctrl.prev(); renderCurrent(true); return; }
      if (e.target.closest('[data-tr-next]')) { ctrl.next(); renderCurrent(true); return; }
      if (e.target.closest('[data-tr-lock]')) { await handleLock(); return; }
      if (e.target.closest('[data-tr-ask]')) { await handleAction(opts.onAsk, e.target.closest('[data-tr-ask]')); return; }
      if (e.target.closest('[data-tr-verify]')) { await handleAction(opts.onVerify, e.target.closest('[data-tr-verify]')); return; }
      const chBtn = e.target.closest('[data-tr-choice]');
      if (chBtn) {
        await ctrl.pickChoice(Number(chBtn.dataset.trChoice));
        renderCurrent(false);
        return;
      }
      const dotBtn = e.target.closest('[data-tr-dot]');
      if (dotBtn) {
        ctrl.goTo(Number(dotBtn.dataset.trDot));
        renderCurrent(true);
        return;
      }
      const zoomImg = e.target.closest('[data-tr-zoom-src]');
      if (zoomImg) {
        openLightbox(zoomImg.dataset.trZoomSrc, ctrl.current()?.question || '');
      }
    });

    // Mobile swipe left/right navigation on left question pane
    let touchStartX = 0;
    let touchStartY = 0;
    leftEl?.addEventListener('touchstart', e => {
      const t = e.touches?.[0];
      if (!t) return;
      touchStartX = t.clientX;
      touchStartY = t.clientY;
    }, { passive: true });
    leftEl?.addEventListener('touchend', e => {
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (dx < 0) ctrl.next();
        else ctrl.prev();
        renderCurrent(true);
      }
    }, { passive: true });

    docSel?.addEventListener('change', () => {
      activeDocId = docSel.value;
      renderSlidePane(ctrl.current(), ctrl.currentMeta(), false);
    });
    slideSearch?.addEventListener('input', () => {
      slideQuery = slideSearch.value;
      renderSlidePane(ctrl.current(), ctrl.currentMeta(), false);
    });

    function onKey(e) {
      if (!e || e.defaultPrevented) return;
      if (activeLightbox) return; // Let Lightbox own Esc/+/- while open
      if (e.key === 'Escape') {
        e.preventDefault();
        handle.close();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'j' || e.key === 'ArrowRight') {
        e.preventDefault();
        ctrl.next();
        renderCurrent(true);
      } else if (k === 'k' || e.key === 'ArrowLeft') {
        e.preventDefault();
        ctrl.prev();
        renderCurrent(true);
      } else if (k === 'l') {
        e.preventDefault();
        handleLock();
      } else if (k === 'a') {
        e.preventDefault();
        handleAction(opts.onAsk, backdrop.querySelector('[data-tr-ask]'));
      } else if (k === 'v') {
        e.preventDefault();
        handleAction(opts.onVerify, backdrop.querySelector('[data-tr-verify]'));
      } else if (/^[1-4]$/.test(k)) {
        e.preventDefault();
        ctrl.pickChoice(Number(k) - 1).then(() => renderCurrent(false));
      }
    }

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const focusTrap = trapFocus(backdrop);
    renderCurrent(true);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        focusTrap.release();
        splitHandle.destroy();
        matchHoverHandle.destroy();
        backdrop.remove();
        if (activeTriageModal === handle) activeTriageModal = null;
        if (typeof opts.onClose === 'function') opts.onClose(ctrl.getState());
      },
      goTo(i) { ctrl.goTo(i); renderCurrent(true); },
      next() { ctrl.next(); renderCurrent(true); },
      prev() { ctrl.prev(); renderCurrent(true); },
      refresh() { renderCurrent(false); },
      getIndex: ctrl.getIndex,
      getState: ctrl.getState
    };
    activeTriageModal = handle;
    return handle;
  }

  /* =========================================================================
     14. v3.0.0 SVG ICONS, SEARCH DSL, AI DOCK, RESIZABLE SPLITS, EXPORTERS,
         ONBOARDING, CHANGELOG & ACCESSIBILITY HELPERS
     ========================================================================= */

  /* --- Unified 1.75px SVG Iconography --- */
  const ICON_PATHS = {
    search: '<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>',
    sliders: '<line x1="4" y1="6" x2="20" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="20" y2="18"></line><circle cx="9" cy="6" r="2"></circle><circle cx="15" cy="12" r="2"></circle><circle cx="10" cy="18" r="2"></circle>',
    tools: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>',
    'chevron-down': '<path d="m6 9 6 6 6-6"></path>',
    'arrow-left': '<path d="M19 12H5"></path><path d="m12 19-7-7 7-7"></path>',
    'arrow-right': '<path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path>',
    'arrow-up': '<path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path>',
    close: '<path d="M18 6 6 18"></path><path d="m6 6 12 12"></path>',
    check: '<path d="M20 6 9 17l-5-5"></path>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path><line x1="4" y1="22" x2="4" y2="15"></line>',
    pin: '<path d="M12 17v5"></path><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"></path>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
    sun: '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m4.93 4.93 1.41 1.41"></path><path d="m17.66 17.66 1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="m6.34 17.66-1.41 1.41"></path><path d="m19.07 4.93-1.41 1.41"></path>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path>',
    book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"></path>',
    lab: '<path d="M9 3h6"></path><path d="M10 3v6.5L5.5 18a2 2 0 0 0 1.7 3h9.6a2 2 0 0 0 1.7-3L14 9.5V3"></path><path d="M8.5 14h7"></path>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>',
    list: '<line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line>',
    qr: '<rect x="3" y="3" width="6" height="6" rx="1"></rect><rect x="15" y="3" width="6" height="6" rx="1"></rect><rect x="3" y="15" width="6" height="6" rx="1"></rect><path d="M15 15h2v2h-2z"></path><path d="M19 19h2v2h-2z"></path><path d="M19 15h2"></path><path d="M15 19v2"></path>',
    expand: '<polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>',
    sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"></path>'
  };

  function icon(name, opts = {}) {
    const inner = ICON_PATHS[String(name || '').toLowerCase()];
    if (!inner) return '';
    const size = Math.max(12, Math.min(48, Number(opts.size) || 16));
    const cls = opts.className ? ` ${escapeHtml(opts.className)}` : '';
    return `<svg class="qm-ico qm-ico-${escapeHtml(name)}${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }

  /* --- Click-Outside <details> Auto-Closer --- */
  let menuAutoCloseInst = null;

  function initMenuAutoClose(rootDoc) {
    const doc = rootDoc || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.addEventListener !== 'function') return { destroy() {} };
    if (menuAutoCloseInst && !rootDoc) return menuAutoCloseInst;

    const MENU_SEL = 'details.qm-header-menu[open], details.kho-more-menu[open], details.bank-menu[open]';

    function onClick(e) {
      const target = e.target;
      const inside = target?.closest?.('details.qm-header-menu, details.kho-more-menu, details.bank-menu');
      const openMenus = doc.querySelectorAll?.(MENU_SEL) || [];
      openMenus.forEach(menu => {
        if (menu !== inside) menu.open = false;
      });
    }

    function onKey(e) {
      if (e.key !== 'Escape') return;
      const openMenus = doc.querySelectorAll?.(MENU_SEL) || [];
      openMenus.forEach(menu => { menu.open = false; });
    }

    doc.addEventListener('click', onClick);
    doc.addEventListener('keydown', onKey);

    const handle = {
      destroy() {
        doc.removeEventListener('click', onClick);
        doc.removeEventListener('keydown', onKey);
        if (menuAutoCloseInst === handle) menuAutoCloseInst = null;
      }
    };
    if (!rootDoc) menuAutoCloseInst = handle;
    return handle;
  }

  /* --- Accessible Focus-Trap Helper --- */
  const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function trapFocus(modalEl) {
    if (!modalEl || typeof modalEl.addEventListener !== 'function') {
      return { release() {}, destroy() {} };
    }
    const prevFocused = typeof document !== 'undefined' ? document.activeElement : null;

    function getFocusable() {
      if (typeof modalEl.querySelectorAll !== 'function') return [];
      return [...modalEl.querySelectorAll(FOCUSABLE_SEL)].filter(el => !el.hidden && el.offsetParent !== null);
    }

    function onKeyDown(e) {
      if (e.key !== 'Tab') return;
      const nodes = getFocusable();
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (e.shiftKey) {
        if (active === first || !modalEl.contains(active)) {
          e.preventDefault();
          last.focus?.();
        }
      } else if (active === last || !modalEl.contains(active)) {
        e.preventDefault();
        first.focus?.();
      }
    }

    modalEl.addEventListener('keydown', onKeyDown);

    function release() {
      modalEl.removeEventListener('keydown', onKeyDown);
      if (prevFocused && typeof prevFocused.focus === 'function') {
        try { prevFocused.focus(); } catch (_) {}
      }
    }

    return { release, destroy: release };
  }

  /* --- Search Query DSL & Safe HTML Highlighter --- */
  const TYPE_ALIAS = {
    mc: 'multiplechoice',
    multiplechoice: 'multiplechoice',
    tracnghiem: 'multiplechoice',
    match: 'match',
    matching: 'match',
    noicot: 'match',
    fill: 'fill',
    dientu: 'fill',
    seq: 'sequences',
    sequence: 'sequences',
    sequences: 'sequences',
    sapxep: 'sequences'
  };

  function parseSearchQuery(raw) {
    const src = String(raw ?? '').trim();
    const out = {
      raw: src,
      terms: [],
      phrases: [],
      excludeTerms: [],
      filters: {
        types: [],
        excludeTypes: [],
        topics: [],
        excludeTopics: [],
        statuses: [],
        excludeStatuses: [],
        has: [],
        excludeHas: [],
        tags: [],
        excludeTags: [],
        conf: null,
        pinned: null
      },
      hasDSL: false
    };
    if (!src) return out;

    const tokens = src.match(/-?"[^"]+"|\S+/g) || [];
    for (const rawTok of tokens) {
      const neg = rawTok.startsWith('-') && rawTok.length > 1;
      const body = neg ? rawTok.slice(1) : rawTok;

      // Quoted phrase
      if (body.startsWith('"') && body.endsWith('"') && body.length >= 2) {
        const inner = foldRaw(body.slice(1, -1)).trim();
        if (inner) {
          if (neg) { out.excludeTerms.push(inner); out.hasDSL = true; }
          else out.phrases.push(inner);
        }
        continue;
      }

      const lower = foldRaw(body);

      // Shorthand flags
      if (lower === 'pinned' || lower === 'is:pinned') {
        out.filters.pinned = !neg;
        out.hasDSL = true;
        continue;
      }
      if (neg && ['locked', 'draft', 'none', 'disputed', 'deleted'].includes(lower)) {
        out.filters.excludeStatuses.push(lower);
        out.hasDSL = true;
        continue;
      }

      const kv = body.match(/^([a-zA-Z]+):(.*)$/);
      if (kv) {
        const k = kv[1].toLowerCase();
        const vRaw = kv[2].replace(/^"|"$/g, '').trim();
        const v = foldRaw(vRaw);
        if (k === 'type' && v) {
          const normType = TYPE_ALIAS[v.replace(/[^a-z]/g, '')] || v;
          (neg ? out.filters.excludeTypes : out.filters.types).push(normType);
          out.hasDSL = true;
          continue;
        }
        if (k === 'topic' && v) {
          (neg ? out.filters.excludeTopics : out.filters.topics).push(v);
          out.hasDSL = true;
          continue;
        }
        if (k === 'status' && v) {
          (neg ? out.filters.excludeStatuses : out.filters.statuses).push(v);
          out.hasDSL = true;
          continue;
        }
        if (k === 'has' && v) {
          const normHas = { img: 'image', anh: 'image', formula: 'math', toan: 'math', bay: 'trap' }[v] || v;
          (neg ? out.filters.excludeHas : out.filters.has).push(normHas);
          out.hasDSL = true;
          continue;
        }
        if (k === 'tag' && v) {
          (neg ? out.filters.excludeTags : out.filters.tags).push(v);
          out.hasDSL = true;
          continue;
        }
        if (k === 'conf' && vRaw) {
          const cm = vRaw.match(/^(<=|>=|<|>|=)?\s*(\d{1,3})$/);
          if (cm) {
            out.filters.conf = { op: cm[1] || '<=', value: Number(cm[2]) };
            out.hasDSL = true;
            continue;
          }
        }
      }

      if (lower) {
        if (neg) {
          out.excludeTerms.push(lower);
          out.hasDSL = true;
        } else {
          out.terms.push(lower);
        }
      }
    }
    return out;
  }

  function matchesQueryDSL(q, parsedOrRaw, meta = {}) {
    if (!q) return false;
    const parsed = typeof parsedOrRaw === 'string' ? parseSearchQuery(parsedOrRaw) : (parsedOrRaw || parseSearchQuery(''));
    const f = parsed.filters || {};
    const qType = typeOf(q);
    const draft = meta.draft !== undefined ? meta.draft : null;
    const state = meta.state || (meta.deleted ? 'deleted' : !draft ? 'none' : draft.locked ? 'locked' : 'draft');
    const disputed = meta.disputed !== undefined ? !!meta.disputed : !!(draft?.verify && ['disagree', 'proven_wrong', 'uncertain'].includes(draft.verify.verdict));

    if (f.types?.length && !f.types.includes(qType)) return false;
    if (f.excludeTypes?.length && f.excludeTypes.includes(qType)) return false;

    if (f.statuses?.length) {
      const ok = f.statuses.some(s => (s === 'disputed' ? disputed : state === s));
      if (!ok) return false;
    }
    if (f.excludeStatuses?.length) {
      const bad = f.excludeStatuses.some(s => (s === 'disputed' ? disputed : state === s));
      if (bad) return false;
    }

    if (f.topics?.length || f.excludeTopics?.length) {
      const tk = meta.topicKey || topicKeyOf(q);
      const bid = meta.bitId || bitIdOf(q, tk);
      const tName = foldRaw(meta.topic || resolveTopicName(q));
      const matchTopic = t => t === bid || t === foldRaw(tk) || tName.includes(t);
      if (f.topics?.length && !f.topics.some(matchTopic)) return false;
      if (f.excludeTopics?.length && f.excludeTopics.some(matchTopic)) return false;
    }

    const V = getVerifier();
    const checkHas = flag => {
      if (flag === 'image') return !!(q.images?.length || q.imageUrl);
      if (flag === 'math') return meta.hasMath !== undefined ? !!meta.hasMath : !!(V?.verifyMath?.(q, draft?.value));
      if (flag === 'trap') return meta.hasTrap !== undefined ? !!meta.hasTrap : !!(V?.detectTrapPhrases?.(q.question)?.hasTrap);
      if (flag === 'wave') return !!(V?.detectLineCodeQuestion?.(q));
      if (flag === 'note') return !!(meta.note?.text || (typeof meta.note === 'string' && meta.note.trim()));
      return false;
    };
    if (f.has?.length && !f.has.every(checkHas)) return false;
    if (f.excludeHas?.length && f.excludeHas.some(checkHas)) return false;

    if (f.pinned !== null && f.pinned !== undefined) {
      const isPinned = !!(meta.pinned || meta.note?.pinned);
      if (isPinned !== f.pinned) return false;
    }

    if (f.tags?.length || f.excludeTags?.length) {
      const tagList = (meta.tags || meta.note?.tags || []).map(t => foldRaw(t));
      if (f.tags?.length && !f.tags.every(t => tagList.some(x => x.includes(t)))) return false;
      if (f.excludeTags?.length && f.excludeTags.some(t => tagList.some(x => x.includes(t)))) return false;
    }

    if (f.conf) {
      const confVal = Number.isFinite(meta.confidence)
        ? meta.confidence
        : Number.isFinite(draft?.verify?.confidence)
          ? draft.verify.confidence
          : null;
      if (confVal === null) return false;
      const { op, value } = f.conf;
      if (op === '<' && !(confVal < value)) return false;
      if (op === '<=' && !(confVal <= value)) return false;
      if (op === '>' && !(confVal > value)) return false;
      if (op === '>=' && !(confVal >= value)) return false;
      if (op === '=' && !(confVal === value)) return false;
    }

    if (parsed.terms?.length || parsed.phrases?.length || parsed.excludeTerms?.length) {
      const extraNote = typeof meta.note === 'string' ? meta.note : (meta.note?.text || '');
      const hay = buildSearchableText(q) + (extraNote ? ' ' + foldRaw(extraNote) : '');
      for (const t of (parsed.terms || [])) {
        if (!hay.includes(t)) return false;
      }
      for (const p of (parsed.phrases || [])) {
        if (!hay.includes(p)) return false;
      }
      for (const ex of (parsed.excludeTerms || [])) {
        if (hay.includes(ex)) return false;
      }
    }

    return true;
  }

  /**
   * Safely highlights matched terms inside already-escaped HTML without breaking tags or entities.
   */
  function highlightQueryHtml(html, terms) {
    const src = String(html ?? '');
    const termList = Array.isArray(terms)
      ? terms.map(foldRaw).filter(t => t.length >= 2)
      : parseSearchQuery(String(terms || '')).terms.concat(parseSearchQuery(String(terms || '')).phrases).filter(t => t.length >= 2);
    if (!src || !termList.length) return src;

    const parts = src.split(/(<[^>]+>)/g);
    let skipDepth = 0;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (!seg) continue;
      if (seg.startsWith('<')) {
        if (/^<(script|style|mark)\b/i.test(seg)) skipDepth++;
        else if (/^<\/(script|style|mark)>/i.test(seg)) skipDepth = Math.max(0, skipDepth - 1);
        continue;
      }
      if (skipDepth > 0) continue;

      // Split out HTML entities so entities like &lt; are never partially sliced
      const subParts = seg.split(/(&[a-zA-Z0-9#]+;)/g);
      for (let k = 0; k < subParts.length; k++) {
        const piece = subParts[k];
        if (!piece || (piece.startsWith('&') && piece.endsWith(';'))) continue;
        // Build folded index map directly on this unescaped text fragment
        const origIdx = [];
        let folded = '';
        for (let c = 0; c < piece.length; c++) {
          const f = piece[c].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
          for (let j = 0; j < f.length; j++) {
            folded += f[j];
            origIdx.push(c);
          }
        }
        const ranges = [];
        for (const t of termList) {
          let pos = 0;
          while (pos < folded.length) {
            const hit = folded.indexOf(t, pos);
            if (hit < 0) break;
            const s = origIdx[hit];
            const e = origIdx[Math.min(origIdx.length - 1, hit + t.length - 1)] + 1;
            ranges.push([s, e]);
            pos = hit + t.length;
          }
        }
        if (!ranges.length) continue;
        ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
        const merged = [ranges[0]];
        for (let r = 1; r < ranges.length; r++) {
          const prev = merged[merged.length - 1];
          if (ranges[r][0] <= prev[1]) prev[1] = Math.max(prev[1], ranges[r][1]);
          else merged.push(ranges[r]);
        }
        let rebuilt = '';
        let cur = 0;
        for (const [s, e] of merged) {
          if (s > cur) rebuilt += piece.slice(cur, s);
          rebuilt += `<mark class="qm-hl">${piece.slice(s, e)}</mark>`;
          cur = e;
        }
        if (cur < piece.length) rebuilt += piece.slice(cur);
        subParts[k] = rebuilt;
      }
      parts[i] = subParts.join('');
    }
    return parts.join('');
  }

  /* --- Non-Blocking AI Batch Corner Dock --- */
  let aiDockEl = null;
  let aiDockState = { visible: false, finished: false, paused: false, title: '', done: 0, total: 0, speed: '', etaSec: null, label: '', summary: '' };
  let aiDockHandlers = { onPause: null, onStop: null };

  function renderAiDock() {
    if (!hasDom()) return;
    if (!aiDockState.visible) {
      if (aiDockEl) { aiDockEl.remove(); aiDockEl = null; }
      return;
    }
    if (!aiDockEl) {
      aiDockEl = document.createElement('aside');
      aiDockEl.className = 'qm-ai-dock';
      aiDockEl.setAttribute('role', 'status');
      aiDockEl.setAttribute('aria-live', 'polite');
      aiDockEl.addEventListener('click', e => {
        if (e.target.closest('[data-dock-close]')) { aiDock.hide(); return; }
        if (e.target.closest('[data-dock-stop]')) { aiDockHandlers.onStop?.(); return; }
        if (e.target.closest('[data-dock-pause]')) {
          aiDockState.paused = !aiDockState.paused;
          aiDockHandlers.onPause?.(aiDockState.paused);
          renderAiDock();
        }
      });
      document.body.appendChild(aiDockEl);
    }

    const pct = aiDockState.total > 0 ? Math.min(100, Math.round((aiDockState.done / aiDockState.total) * 100)) : 0;
    const etaStr = Number.isFinite(aiDockState.etaSec) && aiDockState.etaSec > 0
      ? (aiDockState.etaSec >= 60 ? `${Math.floor(aiDockState.etaSec / 60)}p ${Math.round(aiDockState.etaSec % 60)}s` : `${Math.round(aiDockState.etaSec)}s`)
      : '';
    const subParts = [
      `${aiDockState.done}/${aiDockState.total} (${pct}%)`,
      aiDockState.speed ? String(aiDockState.speed) : '',
      etaStr ? `còn ~${etaStr}` : ''
    ].filter(Boolean);

    const doneCheckSvg = aiDockState.finished
      ? '<svg class="qm-check-draw qm-ai-dock-check" viewBox="0 0 18 18" width="16" height="16" aria-hidden="true"><circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path class="qm-check-draw-path" pathLength="100" d="M5.2 9.4l2.5 2.5 5.1-5.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '';
    const isRunning = !aiDockState.finished && !aiDockState.paused;

    aiDockEl.innerHTML = `
      <div class="qm-ai-dock-head">
        <strong class="qm-ai-dock-title">${doneCheckSvg}${escapeHtml(aiDockState.title || 'Trợ lý AI đang xử lý')}</strong>
        <span class="qm-mono">${escapeHtml(subParts.join(' · '))}</span>
      </div>
      <div class="qm-ai-dock-track"><span class="qm-ai-dock-fill${aiDockState.finished ? ' is-done' : ''}${isRunning ? ' is-running' : ''}" style="width:${aiDockState.finished ? 100 : pct}%"></span></div>
      <div class="qm-ai-dock-foot">
        <span class="qm-ai-dock-label">${escapeHtml(aiDockState.finished ? (aiDockState.summary || 'Hoàn tất.') : (aiDockState.label || (aiDockState.paused ? 'Đang tạm dừng...' : 'Đang chạy nền...')))}</span>
        <div class="qm-ai-dock-actions">
          ${aiDockState.finished
            ? '<button type="button" class="btn btn-primary qm-row-btn" data-dock-close>Đóng</button>'
            : `
              ${typeof aiDockHandlers.onPause === 'function' ? `<button type="button" class="btn btn-outline qm-row-btn" data-dock-pause>${aiDockState.paused ? 'Tiếp tục' : 'Tạm dừng'}</button>` : ''}
              ${typeof aiDockHandlers.onStop === 'function' ? '<button type="button" class="btn btn-outline qm-row-btn kho-danger-btn" data-dock-stop>Dừng</button>' : ''}
            `}
        </div>
      </div>
    `;
  }

  const aiDock = {
    start({ title = 'Đang chạy AI hàng loạt', total = 0, onPause = null, onStop = null } = {}) {
      aiDockHandlers = { onPause, onStop };
      aiDockState = { visible: true, finished: false, paused: false, title, done: 0, total: Math.max(0, Number(total) || 0), speed: '', etaSec: null, label: 'Đang khởi chạy...', summary: '' };
      renderAiDock();
      return this.getState();
    },

    update(patch = {}) {
      if (!aiDockState.visible) aiDockState.visible = true;
      aiDockState = {
        ...aiDockState,
        done: patch.done !== undefined ? Math.max(0, Number(patch.done) || 0) : aiDockState.done,
        total: patch.total !== undefined ? Math.max(0, Number(patch.total) || 0) : aiDockState.total,
        speed: patch.speed !== undefined ? patch.speed : aiDockState.speed,
        etaSec: patch.etaSec !== undefined ? patch.etaSec : aiDockState.etaSec,
        paused: patch.paused !== undefined ? !!patch.paused : aiDockState.paused,
        label: patch.label !== undefined ? patch.label : aiDockState.label
      };
      renderAiDock();
      return this.getState();
    },

    finish(summary = 'Hoàn tất.') {
      aiDockState = { ...aiDockState, visible: true, finished: true, paused: false, done: aiDockState.total || aiDockState.done, etaSec: 0, summary: String(summary || 'Hoàn tất.') };
      renderAiDock();
      return this.getState();
    },

    hide() {
      aiDockState = { ...aiDockState, visible: false };
      renderAiDock();
    },

    getState() {
      return { ...aiDockState };
    }
  };

  /* --- Resizable Split Handle --- */
  function makeResizableSplit(containerEl, handleEl, storageKey = '', opts = {}) {
    const mode = opts.mode || 'split'; // 'drawer' (px width from right) | 'split' (left pane %)
    const minVal = mode === 'drawer' ? (opts.minPx || 320) : (opts.minPct || 35);
    const maxVal = mode === 'drawer' ? (opts.maxPx || 780) : (opts.maxPct || 75);
    const defaultVal = mode === 'drawer' ? (opts.defaultPx || 460) : (opts.defaultPct || 58);

    let currentVal = defaultVal;
    if (storageKey) {
      const saved = Number(readStorage(storageKey));
      if (Number.isFinite(saved) && saved >= minVal && saved <= maxVal) currentVal = saved;
    }

    function applySize(val, persist = false) {
      currentVal = Math.max(minVal, Math.min(maxVal, Math.round(val)));
      if (containerEl && containerEl.style) {
        if (mode === 'drawer') {
          containerEl.style.width = `${currentVal}px`;
        } else {
          containerEl.style.setProperty('--qm-split-left', `${currentVal}%`);
          containerEl.style.gridTemplateColumns = `minmax(0, ${currentVal}%) 6px minmax(0, ${100 - currentVal}%)`;
        }
      }
      if (persist && storageKey) writeStorage(storageKey, String(currentVal));
      return currentVal;
    }

    if (!containerEl || !handleEl || typeof handleEl.addEventListener !== 'function') {
      return { setSize: v => applySize(v, true), getSize: () => currentVal, reset: () => applySize(defaultVal, true), destroy() {} };
    }

    applySize(currentVal, false);
    let dragging = false;

    function onMove(e) {
      if (!dragging) return;
      if (mode === 'drawer') {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        applySize(vw - e.clientX, false);
      } else {
        const rect = containerEl.getBoundingClientRect();
        if (rect.width > 0) {
          const pct = ((e.clientX - rect.left) / rect.width) * 100;
          applySize(pct, false);
        }
      }
    }

    function onUp() {
      if (!dragging) return;
      dragging = false;
      handleEl.classList.remove('is-resizing');
      if (storageKey) writeStorage(storageKey, String(currentVal));
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      }
    }

    function onDown(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      handleEl.classList.add('is-resizing');
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      }
    }

    function onKey(e) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        applySize(mode === 'drawer' ? currentVal + 24 : currentVal - 3, true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        applySize(mode === 'drawer' ? currentVal - 24 : currentVal + 3, true);
      }
    }

    handleEl.addEventListener('pointerdown', onDown);
    handleEl.addEventListener('keydown', onKey);

    return {
      setSize: v => applySize(v, true),
      getSize: () => currentVal,
      reset: () => applySize(defaultVal, true),
      destroy() {
        onUp();
        handleEl.removeEventListener('pointerdown', onDown);
        handleEl.removeEventListener('keydown', onKey);
      }
    };
  }

  /* --- Multi-Platform Exporters: Notion CSV, Quizlet Text, Markdown Study --- */
  function csvCell(val) {
    const s = String(val ?? '').replace(/\r?\n/g, ' ');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportNotionCSV(questions = [], drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const topicNames = opts.topicNames || {};
    const rows = ['ID,Topic,Type,Status,Question,Options,Answer,Explanation,Citation'];
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      const d = resolveDraft(q, drafts);
      const st = !d ? 'none' : d.locked ? 'locked' : 'draft';
      const ans = formatAnswerValue(q, d?.value) || clean(q.answer);
      const optsStr = Array.isArray(q.options) ? q.options.join(' | ') : '';
      const explain = d?.proofReason || d?.verify?.reason || '';
      const cite = d?.verify?.citation || '';
      rows.push([
        q.questionId || String(i + 1),
        resolveTopicName(q, topicNames),
        TYPE_LABELS[typeOf(q)] || typeOf(q),
        STATE_LABELS[st] || st,
        q.question || '',
        optsStr,
        ans,
        explain,
        cite
      ].map(csvCell).join(','));
    }
    return rows.join('\n');
  }

  function exportQuizletText(questions = [], drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const termSep = opts.termSep || '\t';
    const cardSep = opts.cardSep || '\n\n';
    const cards = [];
    for (const q of list) {
      const d = resolveDraft(q, drafts);
      const ans = formatAnswerValue(q, d?.value) || clean(q.answer);
      if (!ans && opts.skipUnanswered) continue;
      const front = clean(q.question || '').replace(/\t/g, ' ');
      const back = clean(ans || '(Chưa có đáp án)').replace(/\t/g, ' ');
      cards.push(`${front}${termSep}${back}`);
    }
    return cards.join(cardSep);
  }

  function exportMarkdownStudy(questions = [], drafts = {}, opts = {}) {
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];
    const topicNames = opts.topicNames || {};
    const includeImages = opts.includeImages !== false;
    const imageMap = opts.imageMap && typeof opts.imageMap === 'object' ? opts.imageMap : null;
    const title = opts.title || 'QuizMaster - Tài liệu ôn tập Truyền thông đa phương tiện';
    const lines = [`# ${title}`, '', `Tổng số câu hỏi: **${list.length}**`, ''];

    list.forEach((q, idx) => {
      const d = resolveDraft(q, drafts);
      const topic = resolveTopicName(q, topicNames);
      const qType = typeOf(q);
      const ans = formatAnswerValue(q, d?.value) || clean(q.answer) || 'Chưa có đáp án';
      lines.push(`## Câu ${idx + 1}. ${clean(q.question || '')}`);
      const metaParts = [`Chủ đề: ${topic}`, `Dạng: ${TYPE_LABELS[qType] || qType}`];
      if (qType === 'multiplechoice' && q.selectionMode === 'multiple') metaParts.push('Chế độ: nhiều đáp án');
      if (q.questionId) metaParts.push(`#${q.questionId}`);
      lines.push(`- ${metaParts.join(' | ')}`);
      if (includeImages) {
        const imgs = [...new Set([...(Array.isArray(q.images) ? q.images : []), q.imageUrl].filter(Boolean))]
          .map(u => safeUrl(imageMap?.[u] || u))
          .filter(Boolean);
        imgs.forEach((src, imgIdx) => {
          const dest = /\s/.test(src) ? `<${src}>` : src;
          lines.push(`![Hình minh họa ${imgIdx + 1}](${dest})`);
        });
      }
      if (qType === 'multiplechoice' && Array.isArray(q.options) && q.options.length) {
        q.options.forEach((o, oi) => lines.push(`  - ${String.fromCharCode(65 + oi)}. ${clean(o)}`));
      } else if (qType === 'match' && q.matchData) {
        const a = (q.matchData.colA || []).map(x => `${x.key}. ${x.text}`).join('; ');
        const b = (q.matchData.colB || []).map(x => `${x.key}. ${x.text}`).join('; ');
        if (a) lines.push(`  - Cột A: ${a}`);
        if (b) lines.push(`  - Cột B: ${b}`);
      } else if (qType === 'sequences') {
        const steps = (Array.isArray(q.sequenceItems) && q.sequenceItems.length) ? q.sequenceItems : (Array.isArray(q.steps) ? q.steps : []);
        steps.forEach((s, si) => lines.push(`  - ${si + 1}. ${clean(s)}`));
      } else if (qType === 'fill' && Number(q.blankCount) > 1) {
        lines.push(`  - Số ô trống: ${Number(q.blankCount)}`);
      }
      lines.push(`- **Đáp án${d?.locked ? ' (đã chốt)' : ''}:** ${clean(ans)}`);
      const explain = d?.proofReason || d?.verify?.reason || '';
      if (explain) lines.push(`> Giải thích: ${clean(explain)}${d?.verify?.citation ? ` (${clean(d.verify.citation)})` : ''}`);
      lines.push('');
    });
    return lines.join('\n').trim() + '\n';
  }

  function parseMarkdownQuestions(mdText = '', opts = {}) {
    const raw = String(mdText ?? '').replace(/\r\n?/g, '\n');
    const getKey = typeof opts.keyOf === 'function' ? opts.keyOf : keyOf;
    const nowIso = new Date().toISOString();

    // 1. Collect Markdown reference-style image/link definitions: [id]: https://... or data:image/...
    const refDefs = new Map();
    const rawLines = raw.split('\n');
    const contentLines = [];
    for (const line of rawLines) {
      const refM = line.match(/^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/);
      if (refM) {
        const url = safeUrl(refM[2] || refM[3]);
        if (url) refDefs.set(refM[1].trim().toLowerCase(), url);
        continue;
      }
      contentLines.push(line);
    }

    const extractImagesFromText = text => {
      const found = [];
      let stripped = String(text || '');
      // a) Inline Markdown images: ![alt](url "title") or ![alt](<url>)
      stripped = stripped.replace(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (m, u1, u2) => {
        const u = safeUrl(u1 || u2);
        if (u) found.push(u);
        return '';
      });
      // b) Reference-style Markdown images: ![alt][ref]
      stripped = stripped.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (m, alt, ref) => {
        const key = (ref || alt || '').trim().toLowerCase();
        const u = refDefs.get(key);
        if (u) {
          found.push(u);
          return '';
        }
        return m;
      });
      // c) HTML <img> tags
      stripped = stripped.replace(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*\/?>/gi, (m, u1, u2, u3) => {
        const u = safeUrl(u1 || u2 || u3);
        if (u) found.push(u);
        return '';
      });
      return { images: found, text: stripped.replace(/\s+/g, ' ').trim() };
    };

    const parseTypeLabel = rawLabel => {
      const f = foldRaw(rawLabel || '');
      if (!f) return '';
      if (f.includes('noi cot') || f === 'match' || f === 'matching') return 'match';
      if (f.includes('sap xep') || f === 'sequences' || f === 'sequence') return 'sequences';
      if (f.includes('dien tu') || f === 'fill' || f === 'fillblank') return 'fill';
      if (f.includes('trac nghiem') || f === 'multiplechoice' || f === 'mc' || f === 'singlechoice') return 'multiplechoice';
      return '';
    };

    const parseMatchColumn = text => {
      const s = String(text || '').trim();
      if (!s) return [];
      const chunks = s.split(/;\s*(?=[A-Za-z0-9]{1,4}\.\s)/).map(x => x.trim()).filter(Boolean);
      const out = [];
      for (const ch of chunks) {
        const m = ch.match(/^([A-Za-z0-9]{1,4})\.\s*(.+)$/);
        if (m) out.push({ key: m[1].trim(), text: m[2].trim() });
      }
      return out;
    };

    // 2. Split document into candidate question blocks
    const blocks = [];
    let current = null;
    for (const line of contentLines) {
      const hQuiz = line.match(/^#{2,4}\s+(?:(?:Câu|Question|Bài|Q)\s*\d+\s*[\.\:\)\-\u2013\u2014]?\s*|\d+\s*[\.\:\)]\s*)(.+)$/i);
      const hBold = !hQuiz ? line.match(/^\*{2}(?:Câu|Question|Bài)\s*\d+\s*[\.\:\)]?\s*\*{2}\s*[\:\.\-]?\s*(.+)$/i) : null;
      const hSub = (!hQuiz && !hBold) ? line.match(/^#{2,3}\s+(.+)$/) : null;
      if (hQuiz || hBold || hSub) {
        if (current) blocks.push(current);
        current = {
          explicit: Boolean(hQuiz || hBold),
          heading: (hQuiz?.[1] || hBold?.[1] || hSub?.[1] || '').trim(),
          lines: []
        };
      } else if (current) {
        current.lines.push(line);
      }
    }
    if (current) blocks.push(current);

    const questions = [];
    const drafts = {};
    let withImages = 0;
    let totalImages = 0;
    let withAnswers = 0;
    let lockedCount = 0;

    for (const blk of blocks) {
      const imgSet = new Set();
      const headParsed = extractImagesFromText(blk.heading);
      headParsed.images.forEach(u => imgSet.add(u));
      let stem = headParsed.text;
      let learningBit = '';
      let declaredType = '';
      let questionId = '';
      let selectionMode = '';
      let blankCount = 0;
      const options = [];
      const checkedChoices = [];
      const seqSteps = [];
      let colA = [];
      let colB = [];
      let rawAnswer = '';
      let isLocked = false;
      let explanation = '';
      const extraStemLines = [];
      let seenStructure = false;

      for (const rawLine of blk.lines) {
        const trimmed = rawLine.trim();
        if (!trimmed || /^---+$/.test(trimmed)) continue;

        // Metadata line: - Chủ đề: ... | Dạng: ... | #1234
        const metaM = trimmed.match(/^(?:[-*]\s+)?(?:Chủ đề|Topic)\s*:\s*(.+)$/i);
        if (metaM) {
          seenStructure = true;
          const parts = metaM[1].split('|').map(p => p.trim()).filter(Boolean);
          for (const part of parts) {
            const idM = part.match(/^#([A-Za-z0-9_-]+)$/);
            if (idM) { questionId = idM[1]; continue; }
            const dM = part.match(/^(?:Dạng|Type)\s*:\s*(.+)$/i);
            if (dM) { declaredType = parseTypeLabel(dM[1]); continue; }
            const mM = part.match(/^(?:Chế độ|Mode)\s*:\s*(.+)$/i);
            if (mM && /nhiều|multiple/i.test(mM[1])) { selectionMode = 'multiple'; continue; }
            if (!learningBit) learningBit = part.replace(/^(?:Chủ đề|Topic)\s*:\s*/i, '').trim();
          }
          continue;
        }

        // Explicit image label line: - Ảnh: https://...
        const imgLabelM = trimmed.match(/^(?:[-*]\s+)?(?:\*\*)?(?:Ảnh|Hình ảnh|Hình minh họa|Image)(?:\*\*)?\s*:\s*(.+)$/i);
        if (imgLabelM) {
          seenStructure = true;
          const ext = extractImagesFromText(imgLabelM[1]);
          ext.images.forEach(u => imgSet.add(u));
          const direct = safeUrl(imgLabelM[1].replace(/^<|>$/g, '').trim());
          if (direct) imgSet.add(direct);
          continue;
        }

        // Answer line: - **Đáp án (đã chốt):** ... or **Đáp án:** ... or Answer: ...
        const ansM = trimmed.match(/^(?:[-*]\s+)?(?:\*\*)?(?:Đáp án|Answer)(\s*\([^)]*\))?\s*:?\s*(?:\*\*)?\s*:?\s*(.+)$/i);
        if (ansM && !/^(?:Cột\s+[AB]|Số ô trống)/i.test(trimmed.replace(/^[-*]\s+/, ''))) {
          seenStructure = true;
          const tag = ansM[1] || '';
          if (/đã chốt|chốt|locked/i.test(tag)) isLocked = true;
          const ansParsed = extractImagesFromText(ansM[2]);
          ansParsed.images.forEach(u => imgSet.add(u));
          const cleanedAns = ansParsed.text.replace(/^\*\*|\*\*$/g, '').trim();
          if (cleanedAns && !/^chưa có đáp án$/i.test(cleanedAns)) rawAnswer = cleanedAns;
          continue;
        }

        // Explanation quote: > Giải thích: ...
        const expM = trimmed.match(/^>\s*(?:Giải thích|Explanation)\s*:\s*(.+)$/i);
        if (expM) {
          seenStructure = true;
          const expParsed = extractImagesFromText(expM[1]);
          expParsed.images.forEach(u => imgSet.add(u));
          explanation = expParsed.text;
          continue;
        }

        // Match columns: - Cột A: ... / - Cột B: ...
        const colAM = trimmed.match(/^(?:[-*]\s+)?(?:\*\*)?Cột\s*A(?:\*\*)?\s*:\s*(.+)$/i);
        if (colAM) {
          seenStructure = true;
          const colParsed = extractImagesFromText(colAM[1]);
          colParsed.images.forEach(u => imgSet.add(u));
          colA = parseMatchColumn(colParsed.text);
          continue;
        }
        const colBM = trimmed.match(/^(?:[-*]\s+)?(?:\*\*)?Cột\s*B(?:\*\*)?\s*:\s*(.+)$/i);
        if (colBM) {
          seenStructure = true;
          const colParsed = extractImagesFromText(colBM[1]);
          colParsed.images.forEach(u => imgSet.add(u));
          colB = parseMatchColumn(colParsed.text);
          continue;
        }

        // Fill blank count: - Số ô trống: 2
        const blankM = trimmed.match(/^(?:[-*]\s+)?Số ô trống\s*:\s*(\d+)/i);
        if (blankM) {
          seenStructure = true;
          blankCount = Math.max(1, Number(blankM[1]) || 1);
          continue;
        }

        // Standalone image line(s)
        const lineImg = extractImagesFromText(trimmed);
        if (lineImg.images.length && !lineImg.text) {
          lineImg.images.forEach(u => imgSet.add(u));
          continue;
        }

        // Checkbox option: - [x] Option text or - [ ] A. Option text
        const chkM = trimmed.match(/^[-*]\s+\[([ xX\u2713\u2714])\]\s+(.+)$/);
        if (chkM) {
          seenStructure = true;
          const optParsed = extractImagesFromText(chkM[2]);
          optParsed.images.forEach(u => imgSet.add(u));
          const optText = optParsed.text.replace(/^[A-H][\.\)]\s+/, '').trim();
          if (optText) {
            options.push(optText);
            if (chkM[1] !== ' ') checkedChoices.push(optText);
          }
          continue;
        }

        // Numbered step (for sequences): - 1. Step text or 1. Step text
        const seqM = trimmed.match(/^(?:[-*]\s+)?(\d{1,2})[\.\)]\s+(.+)$/);
        if (seqM && (declaredType === 'sequences' || (!options.length && !declaredType && seqSteps.length > 0))) {
          seenStructure = true;
          const stepParsed = extractImagesFromText(seqM[2]);
          stepParsed.images.forEach(u => imgSet.add(u));
          if (stepParsed.text) seqSteps.push(stepParsed.text);
          continue;
        }

        // Lettered choice: - A. text / A. text / A) text
        const optM = trimmed.match(/^(?:[-*]\s+)?([A-H])[\.\)]\s+(.+)$/);
        if (optM && declaredType !== 'match' && declaredType !== 'sequences') {
          seenStructure = true;
          const optParsed = extractImagesFromText(optM[2]);
          optParsed.images.forEach(u => imgSet.add(u));
          if (optParsed.text) options.push(optParsed.text);
          continue;
        }

        // Fallback numbered item when declaredType is sequences or empty
        if (seqM && declaredType === 'sequences') {
          seenStructure = true;
          const stepParsed = extractImagesFromText(seqM[2]);
          stepParsed.images.forEach(u => imgSet.add(u));
          if (stepParsed.text) seqSteps.push(stepParsed.text);
          continue;
        }

        // Any other line with inline images or continuation of stem
        if (lineImg.images.length) lineImg.images.forEach(u => imgSet.add(u));
        if (!seenStructure && lineImg.text) extraStemLines.push(lineImg.text);
      }

      if (extraStemLines.length) {
        stem = stem ? `${stem} ${extraStemLines.join(' ')}` : extraStemLines.join(' ');
      }
      const images = [...imgSet];
      if (!stem && images.length) stem = 'Quan sát hình minh họa và chọn đáp án đúng:';
      if (!stem) continue;

      // Skip plain non-quiz Markdown headings (e.g. syllabus notes without any quiz fields)
      const hasQuizSignals = blk.explicit || options.length > 0 || colA.length > 0 || seqSteps.length > 0 || Boolean(rawAnswer) || Boolean(declaredType);
      if (!hasQuizSignals) continue;

      // Resolve question type
      let qType = declaredType;
      if (!qType) {
        if (colA.length && colB.length) qType = 'match';
        else if (seqSteps.length >= 2) qType = 'sequences';
        else if (options.length >= 2) qType = 'multiplechoice';
        else if (rawAnswer && /\s*(?:->|→)\s*/.test(rawAnswer) && !options.length) qType = 'sequences';
        else qType = 'fill';
      }

      const q = {
        type: qType,
        question: stem,
        learningBit: learningBit || 'Nhập từ Markdown',
        sourceSite: 'markdown',
        images,
        imageUrl: images[0] || null,
        createdAt: nowIso
      };
      if (questionId) q.questionId = questionId;

      let draftValue = null;
      if (qType === 'multiplechoice') {
        q.options = options;
        let picked = [...checkedChoices];
        if (!picked.length && rawAnswer) {
          const parts = rawAnswer.split(/\s*(?:\||;)\s*/).map(s => s.trim()).filter(Boolean);
          const resolved = [];
          for (const part of parts) {
            const exact = options.find(o => foldRaw(o) === foldRaw(part));
            if (exact) { resolved.push(exact); continue; }
            // Check letter shorthand like "A" or "A, C"
            const letterTokens = part.split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
            if (letterTokens.length && letterTokens.every(tok => /^[A-H]$/i.test(tok))) {
              for (const tok of letterTokens) {
                const idx = tok.toUpperCase().charCodeAt(0) - 65;
                if (options[idx]) resolved.push(options[idx]);
              }
            } else {
              // Strip leading "A. " if answer included label
              const strippedOpt = part.replace(/^[A-H][\.\)]\s+/, '').trim();
              const byStripped = options.find(o => foldRaw(o) === foldRaw(strippedOpt));
              resolved.push(byStripped || strippedOpt);
            }
          }
          picked = [...new Set(resolved.filter(Boolean))];
        }
        q.selectionMode = selectionMode || (picked.length > 1 ? 'multiple' : 'single');
        if (picked.length) {
          draftValue = { choices: picked };
          q.answer = picked.join(' | ');
        }
      } else if (qType === 'match') {
        q.matchData = { colA, colB, pairs: [] };
        if (rawAnswer) {
          const pairChunks = rawAnswer.split(/\s*;\s*/).map(s => s.trim()).filter(Boolean);
          const pairs = [];
          for (const ch of pairChunks) {
            const pm = ch.match(/^(.+?)\s*(?:->|→)\s*(.+)$/);
            if (!pm) continue;
            const left = pm[1].trim(), right = pm[2].trim();
            const aItem = colA.find(x => foldRaw(x.key) === foldRaw(left) || foldRaw(x.text) === foldRaw(left));
            const bItem = colB.find(x => foldRaw(x.key) === foldRaw(right) || foldRaw(x.text) === foldRaw(right));
            pairs.push({ a: aItem ? aItem.key : left, b: bItem ? bItem.key : right });
          }
          if (pairs.length) {
            draftValue = { pairs };
            q.answer = rawAnswer;
          }
        }
      } else if (qType === 'sequences') {
        let parsedOrder = [];
        if (rawAnswer) {
          const rawSteps = rawAnswer.split(/\s*(?:->|→)\s*/).map(s => s.trim()).filter(Boolean);
          parsedOrder = rawSteps.map(rs => {
            const stripped = rs.replace(/^\d+[\.\)]\s*/, '').trim();
            const matched = seqSteps.find(st => foldRaw(st) === foldRaw(stripped) || foldRaw(st) === foldRaw(rs));
            return matched || stripped;
          }).filter(Boolean);
        }
        q.sequenceItems = seqSteps.length ? seqSteps : parsedOrder;
        if (parsedOrder.length) {
          draftValue = { order: parsedOrder };
          q.answer = parsedOrder.join(' -> ');
        }
      } else {
        const blanks = rawAnswer ? rawAnswer.split(/\s*\|\s*/).map(s => s.trim()).filter(Boolean) : [];
        q.blankCount = Math.max(blankCount || 1, blanks.length || 1);
        if (blanks.length) {
          draftValue = { blanks };
          q.answer = blanks.join(' | ');
        }
      }

      const key = getKey(q);
      questions.push(q);
      if (images.length) {
        withImages++;
        totalImages += images.length;
      }
      if (draftValue) {
        withAnswers++;
        if (isLocked) lockedCount++;
        drafts[key] = {
          value: draftValue,
          by: 'user',
          locked: isLocked,
          ...(isLocked ? { lockedAt: nowIso } : {}),
          ...(explanation ? { proofReason: explanation } : {}),
          at: nowIso
        };
      }
    }

    return {
      questions,
      drafts,
      stats: {
        total: questions.length,
        withImages,
        totalImages,
        withAnswers,
        locked: lockedCount
      }
    };
  }

  /* --- Custom Print Builder Modal --- */
  let activePrintBuilder = null;

  function openPrintBuilderModal(questions = [], drafts = {}, opts = {}) {
    if (!hasDom()) return null;
    if (activePrintBuilder) activePrintBuilder.close();
    const list = Array.isArray(questions) ? questions.filter(Boolean) : [];

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Tùy chỉnh bố cục in phiếu ôn tập');
    backdrop.innerHTML = `
      <div class="qm-modal qm-print-builder-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Tùy chỉnh phiếu in / Xuất PDF</h3>
            <p class="qm-modal-sub">Đang chuẩn bị in ${list.length} câu hỏi theo cấu hình giấy và mật độ cột.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-pb-grid">
            <label>Khổ giấy
              <select class="filter-select" data-pb-paper>
                <option value="A4" selected>A4 chuẩn (210 x 297 mm)</option>
                <option value="A5">A5 bỏ túi (148 x 210 mm)</option>
              </select>
            </label>
            <label>Bố cục cột
              <select class="filter-select" data-pb-cols>
                <option value="1" selected>1 cột rộng dễ đọc</option>
                <option value="2">2 cột tiết kiệm giấy</option>
              </select>
            </label>
          </div>
          <div class="qm-pb-checks">
            <label class="ai-check"><input type="checkbox" data-pb-hide> Ẩn đáp án ngay dưới câu (chế độ đề tự luyện)</label>
            <label class="ai-check"><input type="checkbox" data-pb-key checked> Kèm bảng đáp án đối chiếu ở trang cuối (khi ẩn đáp án)</label>
            <label class="ai-check"><input type="checkbox" data-pb-imgs checked> Kèm hình minh họa dạng sóng / sơ đồ</label>
            <label class="ai-check"><input type="checkbox" data-pb-explain checked> Kèm giải thích & trích dẫn giáo trình</label>
            <label class="ai-check"><input type="checkbox" data-pb-wave checked> Kèm dạng sóng SVG mã đường tự sinh</label>
          </div>
          <div class="qm-pb-actions">
            <button type="button" class="btn btn-outline" data-qm-close>Hủy</button>
            <button type="button" class="btn btn-primary" data-pb-go>Mở bản in / Lưu PDF</button>
          </div>
        </div>
      </div>
    `;

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); handle.close(); }
    }
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) { handle.close(); return; }
      if (e.target.closest('[data-pb-go]')) {
        const printOpts = {
          ...opts,
          paperSize: backdrop.querySelector('[data-pb-paper]')?.value || 'A4',
          columns: Number(backdrop.querySelector('[data-pb-cols]')?.value) || 1,
          hideAnswers: !!backdrop.querySelector('[data-pb-hide]')?.checked,
          answerKeyAtEnd: !!backdrop.querySelector('[data-pb-key]')?.checked,
          includeImages: !!backdrop.querySelector('[data-pb-imgs]')?.checked,
          includeExplanations: !!backdrop.querySelector('[data-pb-explain]')?.checked,
          includeWaveforms: !!backdrop.querySelector('[data-pb-wave]')?.checked
        };
        handle.close();
        openPrintSheet(list, drafts, printOpts);
      }
    });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const focusTrap = trapFocus(backdrop);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        focusTrap.release();
        backdrop.remove();
        if (activePrintBuilder === handle) activePrintBuilder = null;
      }
    };
    activePrintBuilder = handle;
    return handle;
  }

  /* --- 4-Step Interactive Onboarding Spotlight Modal --- */
  const ONBOARDING_STEPS = [
    {
      title: '1. Tìm kiếm nhanh & Cú pháp DSL',
      body: 'Gõ trực tiếp hoặc dùng bộ lọc thông minh như type:match, has:image, has:trap, -locked, conf:<80. Nhấn Ctrl+K bất kỳ lúc nào để mở Bảng lệnh nhanh.'
    },
    {
      title: '2. Đối chiếu Slide song song & Thước lưới bit',
      body: 'Bấm Xem slide trên mỗi câu để mở ngăn giáo trình kéo giãn chiều rộng mà không mất vị trí cuộn. Bấm vào ảnh sóng PNG để phóng to, đảo màu tối và đặt lưới chia b1..b32.'
    },
    {
      title: '3. Rà soát tập trung & Phím tắt tốc độ cao',
      body: 'Mở Rà soát tập trung để chốt hàng loạt câu hỏi với phím 1-4 chọn phương án, L chốt và tự chuyển câu, Ctrl+Z hoàn tác tức thì không cần hộp thoại xác nhận.'
    },
    {
      title: '4. Ôn tập FSRS, Phòng Lab v3 & Thi thử 5 phút',
      body: 'Luyện thi theo chuẩn 10 câu / 5 phút / 80%, theo dõi 417 ô Mastery Grid, dùng Flashcard / Cloze / Match Sprint và phòng Lab SVG cho Mã đường, CRC, Huffman, PCM.'
    }
  ];

  let activeOnboarding = null;

  function openOnboardingModal(opts = {}) {
    if (!hasDom()) return null;
    if (activeOnboarding) activeOnboarding.close();
    let step = 0;

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Hướng dẫn nhanh QuizMaster');
    backdrop.innerHTML = `
      <div class="qm-modal qm-onboarding-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Làm quen QuizMaster v3.0</h3>
            <p class="qm-modal-sub">4 bước ngắn để khai thác trọn vẹn công cụ ôn tập đa phương tiện.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Bỏ qua</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-ob-dots" data-ob-dots></div>
          <div class="qm-ob-card">
            <h4 data-ob-title></h4>
            <p data-ob-body></p>
          </div>
          <div class="qm-pb-actions">
            <button type="button" class="btn btn-outline" data-ob-prev>Trước</button>
            <button type="button" class="btn btn-primary" data-ob-next>Tiếp theo</button>
          </div>
        </div>
      </div>
    `;

    const titleEl = backdrop.querySelector('[data-ob-title]');
    const bodyEl = backdrop.querySelector('[data-ob-body]');
    const dotsEl = backdrop.querySelector('[data-ob-dots]');
    const prevBtn = backdrop.querySelector('[data-ob-prev]');
    const nextBtn = backdrop.querySelector('[data-ob-next]');

    function renderStep() {
      const cur = ONBOARDING_STEPS[step];
      titleEl.textContent = cur.title;
      bodyEl.textContent = cur.body;
      prevBtn.disabled = step === 0;
      nextBtn.textContent = step === ONBOARDING_STEPS.length - 1 ? 'Bắt đầu sử dụng' : 'Tiếp theo';
      dotsEl.innerHTML = ONBOARDING_STEPS.map((_, i) => `<button type="button" class="qm-ob-dot${i === step ? ' is-active' : ''}" data-ob-step="${i}" aria-label="Bước ${i + 1}"></button>`).join('');
    }

    function finish() {
      writeStorage('qm_onboarding_done', '3.0.0');
      handle.close();
      opts.onDone?.();
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); finish(); }
      else if (e.key === 'ArrowRight') { if (step < ONBOARDING_STEPS.length - 1) { step++; renderStep(); } }
      else if (e.key === 'ArrowLeft') { if (step > 0) { step--; renderStep(); } }
    }

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) { finish(); return; }
      if (e.target.closest('[data-ob-prev]') && step > 0) { step--; renderStep(); return; }
      if (e.target.closest('[data-ob-next]')) {
        if (step < ONBOARDING_STEPS.length - 1) { step++; renderStep(); }
        else finish();
        return;
      }
      const d = e.target.closest('[data-ob-step]');
      if (d) { step = Number(d.dataset.obStep); renderStep(); }
    });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const focusTrap = trapFocus(backdrop);
    renderStep();

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        focusTrap.release();
        backdrop.remove();
        if (activeOnboarding === handle) activeOnboarding = null;
      }
    };
    activeOnboarding = handle;
    return handle;
  }

  /* =========================================================================
     16. (v3.1.0) LOW-RAM MOTION & VISUAL CRAFT ENGINE
     Pure one-shot CSS class triggers, event-driven listeners, zero idle loops.
     ========================================================================= */
  const oneShotTimers = typeof WeakMap === 'function' ? new WeakMap() : null;

  function triggerOneShotClass(el, className, fallbackMs = 450) {
    if (!el || !el.classList || isMotionOff()) return false;
    if (oneShotTimers && oneShotTimers.has(el)) {
      const prev = oneShotTimers.get(el);
      if (prev && prev.cls === className) {
        clearTimeout(prev.tid);
        if (typeof el.removeEventListener === 'function' && prev.onEnd) {
          el.removeEventListener('animationend', prev.onEnd);
        }
      }
    }

    el.classList.remove(className);
    if (typeof el.offsetWidth === 'number') {
      void el.offsetWidth;
    }
    el.classList.add(className);

    const done = () => {
      el.classList.remove(className);
      if (oneShotTimers && oneShotTimers.get(el)?.onEnd === done) {
        clearTimeout(oneShotTimers.get(el).tid);
        oneShotTimers.delete(el);
      }
    };
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('animationend', done, { once: true });
    }
    const tid = setTimeout(done, Math.max(80, Number(fallbackMs) || 450));
    if (tid && typeof tid.unref === 'function') tid.unref();
    if (oneShotTimers) oneShotTimers.set(el, { cls: className, tid, onEnd: done });
    return true;
  }

  /* --- (#11) Sliding Segmented Tab Pill --- */
  const slidePillBindings = typeof WeakMap === 'function' ? new WeakMap() : null;

  function attachSlidingPill(containerEl, activeSelector = '.active') {
    if (!containerEl || typeof containerEl.querySelector !== 'function') {
      return { update: () => false, destroy() {} };
    }
    if (slidePillBindings && slidePillBindings.has(containerEl)) {
      try { slidePillBindings.get(containerEl).destroy(); } catch (_) {}
    }

    const doc = containerEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!doc || typeof doc.createElement !== 'function') {
      return { update: () => false, destroy() {} };
    }

    const pill = doc.createElement('span');
    pill.className = 'qm-slide-pill';
    pill.setAttribute('aria-hidden', 'true');
    containerEl.classList?.add('qm-has-slide-pill');
    if (typeof containerEl.prepend === 'function') containerEl.prepend(pill);
    else if (typeof containerEl.insertBefore === 'function') containerEl.insertBefore(pill, containerEl.firstChild || null);
    else if (typeof containerEl.appendChild === 'function') containerEl.appendChild(pill);

    let placedOnce = false;
    let destroyed = false;

    function update(explicitActive = null) {
      if (destroyed) return false;
      const active = explicitActive || containerEl.querySelector(activeSelector);
      if (!active) {
        pill.style.opacity = '0';
        return false;
      }
      let x = 0;
      let y = 0;
      let w = 0;
      let h = 0;
      if (typeof active.offsetWidth === 'number' && active.offsetWidth > 0 && active.offsetParent === containerEl) {
        x = active.offsetLeft || 0;
        y = active.offsetTop || 0;
        w = active.offsetWidth;
        h = active.offsetHeight || 0;
      } else if (typeof active.getBoundingClientRect === 'function' && typeof containerEl.getBoundingClientRect === 'function') {
        const cr = containerEl.getBoundingClientRect();
        const ar = active.getBoundingClientRect();
        x = ar.left - cr.left + (containerEl.scrollLeft || 0);
        y = ar.top - cr.top + (containerEl.scrollTop || 0);
        w = ar.width;
        h = ar.height;
      }
      if (w <= 0 || h <= 0) {
        pill.style.opacity = '0';
        return false;
      }
      pill.style.width = `${Math.round(w)}px`;
      pill.style.height = `${Math.round(h)}px`;
      pill.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      pill.style.opacity = '1';
      if (!placedOnce) {
        placedOnce = true;
        Promise.resolve().then(() => {
          if (!destroyed) pill.classList.add('is-ready');
        });
      }
      return true;
    }

    function onClick() {
      Promise.resolve().then(() => update());
    }

    function onResize() {
      update();
    }

    if (typeof containerEl.addEventListener === 'function') {
      containerEl.addEventListener('click', onClick);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', onResize, { passive: true });
    }
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      try {
        ro = new ResizeObserver(() => update());
        ro.observe(containerEl);
      } catch (_) { ro = null; }
    }

    update();

    const handle = {
      update,
      getPillEl: () => pill,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (typeof containerEl.removeEventListener === 'function') {
          containerEl.removeEventListener('click', onClick);
        }
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('resize', onResize);
        }
        if (ro) { try { ro.disconnect(); } catch (_) {} ro = null; }
        pill.remove?.();
        containerEl.classList?.remove('qm-has-slide-pill');
        if (slidePillBindings) slidePillBindings.delete(containerEl);
      }
    };
    if (slidePillBindings) slidePillBindings.set(containerEl, handle);
    return handle;
  }

  /* --- (#13) Directional Question Slide --- */
  function animateSlide(el, dir = 'next') {
    if (!el || !el.classList || isMotionOff()) return false;
    el.classList.remove('qm-slide-next', 'qm-slide-prev');
    const cls = dir === 'prev' ? 'qm-slide-prev' : 'qm-slide-next';
    return triggerOneShotClass(el, cls, 260);
  }

  /* --- (#19) Back-to-Top Scroll Progress Ring --- */
  const scrollRingBindings = typeof WeakMap === 'function' ? new WeakMap() : null;

  function bindScrollRing(btnEl, opts = {}) {
    if (!btnEl) return { update: () => 0, destroy() {} };
    if (scrollRingBindings && scrollRingBindings.has(btnEl)) {
      try { scrollRingBindings.get(btnEl).destroy(); } catch (_) {}
    }

    const doc = btnEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    const target = opts.scrollTarget || win;
    const threshold = Math.max(0, Number(opts.threshold ?? 220));
    let svgWrap = null;
    let arcEl = null;

    if (doc && typeof doc.createElement === 'function' && typeof btnEl.appendChild === 'function') {
      const existing = btnEl.querySelector?.('.qm-scroll-ring-svg');
      if (existing) existing.remove?.();
      svgWrap = doc.createElement('span');
      svgWrap.className = 'qm-scroll-ring-wrap';
      svgWrap.setAttribute('aria-hidden', 'true');
      svgWrap.innerHTML =
        '<svg class="qm-scroll-ring-svg" viewBox="0 0 36 36" width="36" height="36">' +
        '<circle class="qm-scroll-ring-track" cx="18" cy="18" r="15.5" fill="none" stroke-width="2.5"/>' +
        '<circle class="qm-scroll-ring-arc" cx="18" cy="18" r="15.5" fill="none" stroke-width="2.5" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" transform="rotate(-90 18 18)"/>' +
        '</svg>';
      btnEl.classList?.add('qm-has-scroll-ring');
      btnEl.appendChild(svgWrap);
      arcEl = svgWrap.querySelector?.('.qm-scroll-ring-arc') || null;
    }

    function readScrollMetrics() {
      if (opts.scrollTarget && typeof opts.scrollTarget.scrollTop === 'number') {
        const el = opts.scrollTarget;
        const max = Math.max(1, (el.scrollHeight || 0) - (el.clientHeight || 0));
        return { y: Math.max(0, el.scrollTop), max };
      }
      const de = doc?.documentElement;
      const y = Math.max(0, Number(win?.scrollY ?? de?.scrollTop ?? 0));
      const sh = Number(de?.scrollHeight ?? doc?.body?.scrollHeight ?? 0);
      const ch = Number(win?.innerHeight ?? de?.clientHeight ?? 0);
      return { y, max: Math.max(1, sh - ch) };
    }

    function update() {
      const { y, max } = readScrollMetrics();
      const pct = Math.max(0, Math.min(100, (y / max) * 100));
      const dashOffset = (100 - pct).toFixed(2);
      if (arcEl && arcEl.style) arcEl.style.strokeDashoffset = dashOffset;
      if (btnEl.style) btnEl.style.setProperty('--qm-scroll-pct', `${pct.toFixed(1)}%`);
      btnEl.classList?.toggle('is-visible', y > threshold);
      return Math.round(pct);
    }

    if (target && typeof target.addEventListener === 'function') {
      target.addEventListener('scroll', update, { passive: true });
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', update, { passive: true });
    }

    update();

    const handle = {
      update,
      destroy() {
        if (target && typeof target.removeEventListener === 'function') {
          target.removeEventListener('scroll', update);
        }
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('resize', update);
        }
        svgWrap?.remove?.();
        btnEl.classList?.remove('qm-has-scroll-ring', 'is-visible');
        if (scrollRingBindings) scrollRingBindings.delete(btnEl);
      }
    };
    if (scrollRingBindings) scrollRingBindings.set(btnEl, handle);
    return handle;
  }

  /* --- (#20) Jump-to-Card Focus Pulse --- */
  function pulseTarget(el) {
    return triggerOneShotClass(el, 'qm-pulse-target', 820);
  }

  /* --- (#23) Pure FLIP Reorder for Sequence Items --- */
  function flipReorder(listEl, mutateFn) {
    if (typeof mutateFn !== 'function') return false;
    if (!listEl || !isMotionFull() || !listEl.children || typeof listEl.children.length !== 'number') {
      mutateFn();
      return false;
    }

    const beforeRects = new Map();
    const initialChildren = Array.from(listEl.children);
    for (const child of initialChildren) {
      if (typeof child.getBoundingClientRect === 'function') {
        beforeRects.set(child, child.getBoundingClientRect());
      }
    }

    mutateFn();

    if (!beforeRects.size) return false;
    const moved = [];
    for (const child of Array.from(listEl.children)) {
      const first = beforeRects.get(child);
      if (!first || typeof child.getBoundingClientRect !== 'function' || !child.style) continue;
      const last = child.getBoundingClientRect();
      const dx = first.left - last.left;
      const dy = first.top - last.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        child.style.transition = 'none';
        child.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
        moved.push(child);
      }
    }

    if (!moved.length) return false;
    if (typeof listEl.offsetHeight === 'number') void listEl.offsetHeight;

    for (const child of moved) {
      child.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
      child.style.transform = '';
      const cleanup = () => {
        child.style.transition = '';
        child.style.transform = '';
      };
      if (typeof child.addEventListener === 'function') {
        child.addEventListener('transitionend', cleanup, { once: true });
      }
      const tid = setTimeout(cleanup, 250);
      if (tid && typeof tid.unref === 'function') tid.unref();
    }
    return true;
  }

  /* --- (#24) Match Pair Cubic Bezier SVG Connectors --- */
  function computeBezierPath(x1, y1, x2, y2) {
    const sx = Number(x1) || 0;
    const sy = Number(y1) || 0;
    const ex = Number(x2) || 0;
    const ey = Number(y2) || 0;
    const span = Math.abs(ex - sx);
    const cpOffset = Math.max(24, span * 0.45);
    const dir = ex >= sx ? 1 : -1;
    const cx1 = sx + cpOffset * dir;
    const cx2 = ex - cpOffset * dir;
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cx1.toFixed(1)} ${sy.toFixed(1)}, ${cx2.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  }

  const matchConnectorBindings = typeof WeakMap === 'function' ? new WeakMap() : null;

  function renderMatchConnectors(matchWrapEl) {
    if (!matchWrapEl || typeof matchWrapEl.querySelectorAll !== 'function') {
      return { update: () => 0, destroy() {} };
    }
    if (matchConnectorBindings && matchConnectorBindings.has(matchWrapEl)) {
      try { matchConnectorBindings.get(matchWrapEl).destroy(); } catch (_) {}
    }

    const doc = matchWrapEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    const svgNs = 'http://www.w3.org/2000/svg';
    let svgEl = matchWrapEl.querySelector?.('.qm-match-wires-svg') || null;
    if (!svgEl && doc && typeof doc.createElementNS === 'function') {
      svgEl = doc.createElementNS(svgNs, 'svg');
      svgEl.setAttribute('class', 'qm-match-wires-svg');
      svgEl.setAttribute('aria-hidden', 'true');
      matchWrapEl.classList?.add('qm-has-match-wires');
      matchWrapEl.appendChild(svgEl);
    }

    function update() {
      if (!svgEl || typeof matchWrapEl.getBoundingClientRect !== 'function') return 0;
      const wr = matchWrapEl.getBoundingClientRect();
      if (!wr.width || !wr.height) {
        svgEl.innerHTML = '';
        return 0;
      }

      const colAItems = Array.from(matchWrapEl.querySelectorAll('[data-pair-a]'));
      const colBMap = new Map();
      for (const bEl of matchWrapEl.querySelectorAll('[data-pair-b]')) {
        const bk = String(bEl.dataset?.pairB || '');
        if (bk) colBMap.set(bk, bEl);
      }

      const scope = matchWrapEl.closest?.('.kho-card, .match-container, .ai-editor, .qm-triage-left') || matchWrapEl;
      const selectMap = new Map();
      for (const sel of scope.querySelectorAll?.('select[data-a]') || []) {
        if (sel.dataset?.a && sel.value) selectMap.set(String(sel.dataset.a), String(sel.value));
      }

      const wires = [];
      colAItems.forEach((aEl, idx) => {
        const aKey = String(aEl.dataset?.pairA || '');
        if (!aKey) return;
        let bKey = selectMap.get(aKey) || aEl.dataset?.matchTarget || '';
        if (!bKey && aEl.dataset?.matchPair !== undefined && aEl.dataset.matchPair !== '') {
          const peer = Array.from(colBMap.values()).find(b => b.dataset?.matchPair === aEl.dataset.matchPair);
          if (peer) bKey = String(peer.dataset?.pairB || '');
        }
        const bEl = bKey ? colBMap.get(bKey) : null;
        if (!bEl || typeof aEl.getBoundingClientRect !== 'function' || typeof bEl.getBoundingClientRect !== 'function') return;

        const ar = aEl.getBoundingClientRect();
        const br = bEl.getBoundingClientRect();
        // Skip stacked mobile layout (when Col B is below Col A instead of beside it)
        if (br.left < ar.right - 6) return;

        const x1 = ar.right - wr.left;
        const y1 = ar.top + ar.height / 2 - wr.top;
        const x2 = br.left - wr.left;
        const y2 = br.top + br.height / 2 - wr.top;
        const d = computeBezierPath(x1, y1, x2, y2);
        const clsIdx = idx % 6;
        wires.push(
          `<g class="qm-wire-group qm-wire-pair-${clsIdx}" data-wire-a="${escapeHtml(aKey)}" data-wire-b="${escapeHtml(bKey)}">` +
          `<path class="qm-match-wire" d="${d}" fill="none"/>` +
          `<circle class="qm-wire-dot" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="3"/>` +
          `<circle class="qm-wire-dot" cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="3"/>` +
          `</g>`
        );
      });

      svgEl.setAttribute('width', String(Math.round(wr.width)));
      svgEl.setAttribute('height', String(Math.round(wr.height)));
      svgEl.setAttribute('viewBox', `0 0 ${Math.round(wr.width)} ${Math.round(wr.height)}`);
      svgEl.innerHTML = wires.join('');
      return wires.length;
    }

    function clearWireHover() {
      svgEl?.classList?.remove('has-wire-hover');
      svgEl?.querySelectorAll?.('.is-wire-active')?.forEach(g => g.classList.remove('is-wire-active'));
    }

    function onHover(e) {
      const el = e.target?.closest?.('[data-pair-a], [data-pair-b]');
      if (!el || !svgEl) return;
      clearWireHover();
      const aKey = el.dataset?.pairA;
      const bKey = el.dataset?.pairB;
      const sel = aKey ? `[data-wire-a="${aKey}"]` : bKey ? `[data-wire-b="${bKey}"]` : '';
      if (!sel) return;
      const groups = svgEl.querySelectorAll?.(sel);
      if (groups && groups.length) {
        svgEl.classList.add('has-wire-hover');
        groups.forEach(g => g.classList.add('is-wire-active'));
      }
    }

    function onLeave(e) {
      if (!e.relatedTarget?.closest?.('[data-pair-a], [data-pair-b]')) clearWireHover();
    }

    const scopeEl = matchWrapEl.closest?.('.kho-card, .match-container, .ai-editor, .qm-triage-left') || matchWrapEl;
    const onSelectChange = e => { if (e.target?.matches?.('select[data-a]')) update(); };

    if (typeof matchWrapEl.addEventListener === 'function') {
      matchWrapEl.addEventListener('mouseover', onHover);
      matchWrapEl.addEventListener('mouseout', onLeave);
      matchWrapEl.addEventListener('focusin', onHover);
      matchWrapEl.addEventListener('focusout', onLeave);
    }
    if (typeof scopeEl.addEventListener === 'function') {
      scopeEl.addEventListener('change', onSelectChange);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', update, { passive: true });
    }

    update();

    const handle = {
      update,
      destroy() {
        if (typeof matchWrapEl.removeEventListener === 'function') {
          matchWrapEl.removeEventListener('mouseover', onHover);
          matchWrapEl.removeEventListener('mouseout', onLeave);
          matchWrapEl.removeEventListener('focusin', onHover);
          matchWrapEl.removeEventListener('focusout', onLeave);
        }
        if (typeof scopeEl.removeEventListener === 'function') {
          scopeEl.removeEventListener('change', onSelectChange);
        }
        if (win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('resize', update);
        }
        svgEl?.remove?.();
        matchWrapEl.classList?.remove('qm-has-match-wires');
        if (matchConnectorBindings) matchConnectorBindings.delete(matchWrapEl);
      }
    };
    if (matchConnectorBindings) matchConnectorBindings.set(matchWrapEl, handle);
    return handle;
  }

  /* --- (#26) Tactile Keycap Press Pulse --- */
  function pulseKeycap(selectorOrEl) {
    let el = selectorOrEl;
    if (typeof selectorOrEl === 'string') {
      el = typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector(selectorOrEl)
        : null;
    }
    return triggerOneShotClass(el, 'qm-key-pressed', 200);
  }

  /* --- (#29) Micro-Rolling Counter Pop --- */
  function rollNumber(el, nextText) {
    if (!el) return false;
    const next = String(nextText ?? '');
    const prev = String(el.textContent ?? '');
    el.textContent = next;
    if (prev !== next) {
      triggerOneShotClass(el, 'qm-roll-pop', 240);
      return true;
    }
    return false;
  }

  /* --- (#41) Bespoke <1KB Academic Monochrome Line-Art Illustrations --- */
  const ILLUSTRATIONS = {
    'empty-search': '<rect x="14" y="14" width="38" height="46" rx="4" opacity="0.5"/><line x1="22" y1="25" x2="44" y2="25" opacity="0.5"/><line x1="22" y1="33" x2="38" y2="33" opacity="0.5"/><line x1="22" y1="41" x2="34" y2="41" opacity="0.5"/><circle cx="52" cy="46" r="13" fill="var(--bg-card, #FFFFFF)" stroke="var(--primary, #2563EB)"/><line x1="61.5" y1="55.5" x2="70" y2="64" stroke="var(--primary, #2563EB)"/>',
    'welcome-totp': '<path d="M40 12L62 20v16c0 14.5-9.2 25.5-22 30-12.8-4.5-22-15.5-22-30V20L40 12z" opacity="0.55"/><circle cx="40" cy="39" r="11" stroke="var(--primary, #2563EB)"/><polyline points="40 33 40 39 45 42" stroke="var(--primary, #2563EB)"/><circle cx="40" cy="39" r="1.5" fill="var(--primary, #2563EB)" stroke="none"/>',
    'all-done': '<rect x="16" y="22" width="40" height="44" rx="4" opacity="0.45"/><rect x="22" y="16" width="40" height="44" rx="4" fill="var(--bg-card, #FFFFFF)"/><line x1="30" y1="28" x2="54" y2="28" opacity="0.55"/><line x1="30" y1="36" x2="48" y2="36" opacity="0.55"/><circle cx="56" cy="54" r="12" fill="var(--bg-card, #FFFFFF)" stroke="var(--success, #059669)"/><polyline points="50.5 54.5 54.2 58.2 61.5 50.5" stroke="var(--success, #059669)"/>',
    'no-mistakes': '<rect x="18" y="13" width="44" height="54" rx="4" opacity="0.55"/><line x1="26" y1="26" x2="54" y2="26" opacity="0.5"/><line x1="26" y1="35" x2="46" y2="35" opacity="0.5"/><path d="M30 49l6 6 14-14" stroke="var(--success, #059669)"/>'
  };

  function illustration(name, opts = {}) {
    const body = ILLUSTRATIONS[name];
    if (!body) return '';
    const size = Math.max(40, Math.min(180, Number(opts.size) || 72));
    const cls = opts.className ? `qm-illustration ${escapeHtml(opts.className)}` : 'qm-illustration';
    const label = opts.label ? ` role="img" aria-label="${escapeHtml(opts.label)}"` : ' aria-hidden="true"';
    return `<svg class="${cls}" viewBox="0 0 80 80" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"${label}>${body}</svg>`;
  }

  /* --- (v3.3.0) Nordic Slate & Sapphire Brand SVG & Semantic Color Helpers --- */
  function brandLogoSVG(opts = {}) {
    const size = Math.max(14, Math.min(48, Number(opts.size) || 24));
    const cls = opts.className ? `qm-brand-logo-svg ${escapeHtml(opts.className)}` : 'qm-brand-logo-svg';
    return `<svg class="${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<rect width="24" height="24" rx="6" fill="#2563EB"/>` +
      `<path d="M4 13.5H6.5V8H9.8V13.5H11.5L14.3 16.5L20 8.5" stroke="#FFFFFF" stroke-width="2.1"/>` +
      `</svg>`;
  }

  function headerWaveMotifSVG(opts = {}) {
    const cls = opts.className ? `qm-header-wave-motif ${escapeHtml(opts.className)}` : 'qm-header-wave-motif';
    return `<svg class="${cls}" viewBox="0 0 260 56" width="260" height="56" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.075" aria-hidden="true">` +
      `<path d="M0 40H24V16H52V40H78V16H104V28H132V16H160V40H188V28H216V16H242V40H260"/>` +
      `<line x1="0" y1="28" x2="260" y2="28" stroke-dasharray="3 4" opacity="0.6"/>` +
      `</svg>`;
  }

  function typeColorClass(type) {
    const norm = typeof type === 'object' && type ? typeOf(type) : typeOf({ type });
    if (norm === 'match') return 'is-type-match';
    if (norm === 'sequences' || norm === 'seq') return 'is-type-seq';
    if (norm === 'fill' || norm === 'fillin' || norm === 'fill_in') return 'is-type-fill';
    return 'is-type-mc';
  }

  function topicColorClass(topicKeyOrName) {
    const raw = topicKeyOrName && typeof topicKeyOrName === 'object'
      ? (topicKeyOf(topicKeyOrName) || topicKeyOrName.learningBit || '')
      : String(topicKeyOrName || '');
    const trimmed = clean(raw);
    if (!trimmed) return 'is-topic-0';
    const folded = foldRaw(trimmed);

    if (/(?:^|:)31$/.test(trimmed) || folded.includes('tong quan') || folded.includes('co so') || folded.includes('nhap mon')) {
      return 'is-topic-0';
    }
    if (/(?:^|:)45$/.test(trimmed) || folded.includes('bai tap') || /\bbt\b/.test(folded) || folded.includes('tinh toan')) {
      return 'is-topic-2';
    }
    if (/(?:^|:)34$/.test(trimmed) || folded.includes('xu ly du lieu') || folded.includes('du lieu')) {
      return 'is-topic-1';
    }

    let hash = 0;
    for (let i = 0; i < folded.length; i++) {
      hash = ((hash * 31) + folded.charCodeAt(i)) >>> 0;
    }
    return `is-topic-${hash % 3}`;
  }

  /* --- (#43) Circular 30s TOTP Countdown Ring SVG --- */
  function renderTotpRingSVG(remainingSec, totalSec = 30, opts = {}) {
    const safeTotal = Math.max(1, Number(totalSec) || 30);
    const safeRem = Math.max(0, Math.min(safeTotal, Math.ceil(Number(remainingSec) || 0)));
    const pct = (safeRem / safeTotal) * 100;
    const dashOffset = (100 - pct).toFixed(2);
    const size = Math.max(28, Number(opts.size) || 40);
    const toneCls = safeRem <= 6 ? 'is-expiring' : safeRem <= 10 ? 'is-warn' : 'is-ok';
    return `<svg class="qm-totp-ring-svg ${toneCls}" viewBox="0 0 40 40" width="${size}" height="${size}" role="img" aria-label="Mã TOTP làm mới sau ${safeRem} giây">` +
      `<circle class="qm-totp-ring-track" cx="20" cy="20" r="16" fill="none" stroke-width="3"/>` +
      `<circle class="qm-totp-ring-arc" cx="20" cy="20" r="16" fill="none" stroke-width="3" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${dashOffset}" transform="rotate(-90 20 20)"/>` +
      `<text class="qm-totp-ring-text" x="20" y="23.5" text-anchor="middle" font-size="11" font-weight="700">${safeRem}s</text>` +
      `</svg>`;
  }

  /* --- (#48) One-Shot Realtime Sync Radar Ripple --- */
  function triggerSyncRipple(dotEl) {
    return triggerOneShotClass(dotEl, 'qm-sync-ripple', 750);
  }

  /* --- In-App What's New Changelog Modal --- */
  const CHANGELOG_ENTRIES = {
    '3.4.68': [
      { group: 'Sua loi xuat Word sau khi len ban moi', items: ['Moi file code cua app luon lay cung mot phien ban, het loi Xlsx.zip is not a function'] },
    ],
    '3.4.67': [
      { group: 'Noi cot ghep theo noi dung chu', items: ['Trang LMS dao cot B moi luot: dap an trong Kho gan theo noi dung, khi dien se tu tim dung so cua luot do', 'Trong Kho, Luyen tap va Lich su luot cung so theo noi dung, khong theo so'] },
      { group: 'Het nhan Cau sai oan', items: ['Dap an nam trong luot dat 100% khong con bi suy luan gian tiep ghi la Sai', 'Tinh ca cac luot 100% cu, khong chi 500 luot moi nhat'] },
      { group: 'Xuat Word .docx', items: ['Menu Xuat / Nhap: xuat cau dang loc ra Word, chia theo chu de, co anh, dap an ABCD va dau Dung/Sai'] }
    ],
    '3.4.66': [
      { group: 'Nut thu gon bo loc khong con de len the cau hoi', items: ['Khi cua so rong tu 960px tro xuong, bo loc nam phia tren danh sach nen nut thu gon o mep duoc an di; van dung duoc nut Bo loc canh tieu de'] }
    ],
    '3.4.65': [
      { group: 'The cau hoi moi: o co mau la dap an', items: ['Trac nghiem xep mot cot; Noi cot moi cap mot hang A -> B, bam ve phai de doi; Sap xep danh so lon noi bang duong doc; Dien tu dien thang dap an vao cho trong trong de', 'Giai thich, bang chung va trich dan luot chuyen sang ben phai dap an (man hep thi xuong duoi)', 'Lam mo dap an che ca ve phai cua Noi cot va chu dien trong de', 'Bo ghi chu sai ve viec LMS cham cau noi cot theo so'] }
    ],
    '3.4.64': [
      { group: 'Trich dan luot ngay duoi dong Chung minh', items: ['Duoi dong Chung minh 100% Dung hien so luot trong Lich su co dung dap an nay (uu tien luot dat 100%) va 3 luot moi nhat', 'Bam mot luot de mo ngay tab luot do trong Lich su luot, cuon toi dung cau va to vien de kiem tra dap an da nop'] }
    ],
    '3.4.63': [
      { group: 'Khung Giai thich khong tu dong nua', items: ['Khung Giai thich ban da mo se giu nguyen khi the duoc ve lai (sau dong bo, tu cap nhat hay luu dap an); khung da dong cung giu dong'] }
    ],
    '3.4.62': [
      { group: 'Xem nhat ky ghi luot ngay tren trang web', items: ['Tab Lich su luot tren trang web hien phien ban Extension cua trinh duyet dang mo, so luot tren may, lan dong bo cuoi va nhat ky ghi luot (truoc day chi hien trong trang cua Extension)', 'Bao ro khi Extension dang chay ban cu hoac trinh duyet chua cai Extension: luot lam tren trinh duyet do se khong vao Lich su', 'Ghi them buoc Bam Nop bai (so cau da chon, tu lam hay chay tu dong) de biet luot lam tay co duoc theo doi khong'] }
    ],
    '3.4.61': [
      { group: 'Het vong ghi de giua cac may', items: ['Cau da bi danh dau chung minh Sai khong con bi ghi lai moi lan dong bo chi vi dong ly do khac nhau giua cac may (truoc day 111 cau bi sua hon 500 lan, co cau hon 5000 lan)', 'Cau da chot tu luot dung toan bo (10/10) khong con bi may chi co mot phan luot nop go chot bang suy luan gian tiep roi may kia chot lai', 'Sua dap an tren mot may se khong con bi may khac dao lai'] }
    ],
    '3.4.60': [
      { group: 'Sua loi giai so goi tin song cong', items: ['So goi tin truyen o che do song cong = A + B (khong can goi tra loi); dap an cu 2 x max da bi diem % chung minh sai'] }
    ],
    '3.4.59': [
      { group: 'Nhat ky ghi luot luon hien', items: ['Muc Nhat ky ghi luot o tab Lich su luot (Extension) hien ngay ca khi chua co dong nao, kem huong dan va so phien ban dang chay'] }
    ],
    '3.4.58': [
      { group: 'Nhat ky ghi luot', items: ['Tab Lich su luot co muc Nhat ky ghi luot: moi lan mo trang diem ghi lai co tim thay bai lam hay khong, da ghi hay that bai, de biet chinh xac vi sao mot luot khong vao Lich su'] }
    ],
    '3.4.57': [
      { group: 'Ghi luot khong bao gio mat', items: ['Neu kho luot cu bi loi (vd het dung luong), luot vua nop van duoc ghi vao Lich su, cac luot du duoc giu lai thay vi cat bo', 'Chi day khoi luot cu len nhom khi du 250 luot: truoc day moi lan nop bai sinh them mot dong nho (da thay 1349 dong), gay nang va cham dong bo'] }
    ],
    '3.4.56': [
      { group: 'Bao ro danh sach dang bi loc', items: ['Canh phan trang hien "Dang hien thi X / Y cau (loc theo tu khoa ...)" khi co tu khoa hoac bo loc dang bat, kem nut Xoa tu khoa / Bo moi bo loc', 'Tranh nham phan trang thieu cau khi o tim kiem o thanh ben bi khuat'] }
    ],
    '3.4.55': [
      { group: 'Cau noi cot: so theo SO o cot B', items: ['Doi chieu 500 luot: trang LMS cham cau noi cot theo so o cot B, chu canh moi so bi xao lai moi luot (41/47 cau nop cung mot bo so, luot 100% co cap chu vo nghia)', 'Bo suy luan nay so dap an noi cot theo cap chu cai cot A => so cot B, het cac ket luan mau thuan va het viec de len dap an da chot bang mot bo so khac', 'Dien dap an tro lai theo so (bo thay doi dien theo chu cua 3.4.53)', 'The cau noi cot trong Kho co ghi chu: nho va chot dap an theo so'] }
    ],
    '3.4.54': [
      { group: 'Loi giai de hieu cho moi dang tinh toan', items: ['Viet lai cac buoc cua 18 dang tinh: noi ro vi sao lam vay (vd k bit tao 2^k ma, so diem nhieu hon so khoang 1, don cong / ban song cong / song cong vi nhu dai phat thanh / bo dam / dien thoai)', 'Dap so khong doi o ca 164 cau'] },
      { group: 'Ma duong: nhan dien va vi sao ra dap an tung cau', items: ['10 hinh dang song trong Kho da duoc doc: moi cau ghi ro hinh la ma gi (Unipolar, Polar, Bipolar, Manchester, HDB3), doc tung o va ra day bit', 'Cau hoi tinh chat (+V, -V, space) giai thich vi sao chon tung ma; khop du cac cau da chot', 'Cau #2177, #2178 ve chua dung luat HDB3: hien ca hai cach doc va nhac kiem tra lai'] }
    ],
    '3.4.53': [
      { group: 'Sua dien sai cau noi cot', items: ['Trang LMS xao thu tu cot B moi luot; truoc day tool dien theo so thu tu cot B cua lan chup cu nen lech cap du Kho da chot', 'Nay dien, hien thi va dien trong Luyen tap theo noi dung chu cua tung cap (vd Tuyen tinh -> Movie), khong phu thuoc so thu tu'] }
    ],
    '3.4.52': [
      { group: 'Giai thich chi tiet: thoi gian A va B trao doi xong', items: ['Tung buoc: doc de, doc hinh (so goi ben kia, goi tra loi, khoang cach), dem so lan truyen, thoi gian phat goi du lieu va goi tra loi, tre lan truyen, cong lai', 'So lieu trong hinh cua 15 hinh trong Kho da duoc doc san; ket qua khop du 15 cau da chot'] },
      { group: 'Ma duong: nhan dien, cach doc va meo nho', items: ['Huong dan nhan dien 5 loai ma (Unipolar, Polar, Bipolar, Manchester, HDB3), cach doc ra day bit, meo nho va bang tinh chat hay hoi', 'Kem hinh song mau cung mot day bit ve theo tung ma; co trong the cau hoi va So tay cach giai'] }
    ],
    '3.4.51': [
      { group: 'Lich su luot: nut Tai lai va tu cap nhat', items: ['Them nut Tai lai o tab Lich su luot: doc lai luot moi nhat, dong bo nhom, giai lai he luot de chot cau theo luot 100%', 'Tu cap nhat khi co luot moi (luot vua nop hien ngay), khi quay lai tab trinh duyet va moi 20 giay luc dang xem Lich su'] },
      { group: 'Ghi luot khi nop bai chac chan hon', items: ['Ghi luot thu lai toi 3 lan neu Extension dang ngu; chi danh dau da ghi sau khi ghi thanh cong, tai lai trang diem trong 30 phut se ghi lai', 'Neu trang diem khong co bai lam tuong ung se bao ro ly do thay vi im lang'] }
    ],
    '3.4.50': [
      { group: 'Ctrl+F nhanh va rong hon', items: ['Het giat khi go: tim kiem chay mot lan sau khi dung go ~0,14 giay va chi ve lai trang mot lan thay vi moi phim', 'Bang tim rong o giua man hinh, ket qua 2 cot, hien toi 40 cau quanh ket qua dang chon', 'Chuyen ket qua bang mui ten / Enter gan nhu tuc thi'] },
      { group: 'Thu gon / mo rong thanh loc', items: ['Them nut o mep thanh loc ben trai de thu gon hoac mo rong ngay trong Kho (phim tat [ van dung)'] }
    ],
    '3.4.49': [
      { group: 'Giai thich sua duoc cho ca 3 chu de', items: ['Doi ten muc Cach giai thanh Giai thich', 'Moi cau hoi trong Kho (ca 3 chu de) co o Giai thich cua ban: tu viet, sua, xoa; hien lai o goi y Luyen tap va bang ket qua Thi thu', 'Cau co cong thuc van giu phan giai thich tu dong, phan cua ban nam ngay duoi'] }
    ],
    '3.4.48': [
      { group: 'Lich su luot luu toi 10000 luot', items: ['500 luot moi nhat van dung de suy luan dap an; luot cu hon chuyen vao kho luot cu thay vi bi xoa', 'Kho luot cu luu tren may (Extension: chrome.storage, web: IndexedDB) va dong bo nhom thanh cac khoi 250 luot tren Supabase', 'Tab Lich su luot hien ca luot moi lan luot cu, co phan trang; Xoa lich su xoa ca kho luot cu', 'Extension them quyen unlimitedStorage, can nap lai Extension'] }
    ],
    '3.4.47': [
      { group: 'Cach giai cho chu de Xu ly du lieu', items: ['Moi cau thuoc dang tinh toan co muc Cach giai: nhan dien dang bai, cong thuc va tung buoc tinh (so bit cho N muc, 2^n muc, khoang cach Hamming, so mau va so bien do PCM, luong tu, don cong / ban song cong / song cong, truyen di bo, thoi gian phat goi...)', 'Cau dang ly thuyet (ma duong, OSI, dinh ly lay mau, cac loai tre, thoi gian trao doi theo hinh) co quy tac nhan dien va cong thuc', 'Neu dap an trong Kho khac ket qua tinh, muc Cach giai bao de ban kiem tra lai', 'Hien o the cau hoi trong Kho, goi y Luyen tap, bang ket qua Thi thu va khung Doi chieu tren trang LMS; them So tay cach giai trong tab Giao trinh'] }
    ],
    '3.4.46': [
      { group: 'Bang cau hoi gon cho de lon (tren 400 cau)', items: ['De hon 60 cau (vd toan bo Kho 428 cau) chia thanh nhom 50 cau: chi ve nhom dang xem, nhom tu chuyen theo cau hien tai, moi nhom hien so cau da lam', 'Them o Den cau (nhap so roi Enter), nut Chua lam ke tiep va Co ke tiep de nhay nhanh', 'Khung danh sach cuon trong khung thay vi keo dai ca trang; da lam het mot nhom thi nhom do doi mau xanh'] }
    ],
    '3.4.45': [
      { group: 'Sua thanh che do bi de len va tab Thi thu', items: ['Go pill trung lap tren thanh che do (da co pill truot san nen hai lop de len nhau); pill moi chi con tren thanh dieu huong duoi cua dien thoai', 'Ban web hien lai tab Luyen tap va Thi thu tren thanh che do (truoc day bi an nen mo trang Thi thu khong co tab nao duoc to sang)'] }
    ],
    '3.4.44': [
      { group: 'Giao dien Indigo moi va Ctrl+F nang cap', items: ['Doi mau chu dao sang Indigo, nen xanh tim nhat, vien va bong do mem hon; chu de toi chuyen sang Midnight Indigo; bo goc lon hon (the 18px, o nhap 12px, chip dang vien thuoc)', 'The cau hoi: de lon dam de doc, lua chon thanh o rieng co ky hieu so tron, chan the tach thong tin va hanh dong, nut Chot dap an noi bat', 'Ctrl+F co bo loc ngay tren thanh: tim trong de hoac dap an, loc theo dang cau va trang thai', 'Ctrl+F hien danh sach ket qua co doan trich to sang, loai cau, trang thai va so trang; dung mui ten len xuong hoac bam de nhay toi cau'] }
    ],
    '3.4.43': [
      { group: 'Lop chuyen dong moi cho giao dien', items: ['Tab pill: nen chung truot muot giua cac che do tren thanh dau trang va thanh dieu huong duoi tren dien thoai', 'Nut lun nhe khi nhan, the cau hoi va the phan thi nang len khi re chuot, menu tha xuong bat ra tu goc nut', 'So dem lan len khi doi gia tri, nut Chep doi sang trang thai Da chep', 'Tat hoan toan khi chon che do chuyen dong Lite/Off hoac he thong yeu cau giam chuyen dong'] }
    ],
    '3.4.42': [
      { group: 'Sua responsive khi thu hep cua so', items: ['Thanh dau trang khong con chong lan o do rong 720-1360px: cac che do xuong hang rieng, an goi y phim tat va so dem khi chat; extension (6 che do) xuong hang som hon ban web (4 che do)', 'Thanh tien ich tren dien thoai can trai, tu xuong dong; da do lai o 320, 360, 420, 600, 740, 860, 1000, 1100, 1200, 1340px'] }
    ],
    '3.4.41': [
      { group: 'Thi thu 4 phan va Ctrl+F khong loc danh sach', items: ['Trang Thi thu co 4 phan: 3 chu de (Tong quan, Xu ly du lieu, Xu ly du lieu BT) va Tong hop toan bo; moi phan thi toan bo cau cua phan do, nop de xem so cau dung roi Lam lai de nay hoac De moi ngau nhien de lam tiep lien tuc', 'Them cau hinh Toan bo Kho (30 giay moi cau); cau noi bo trong gio tinh la sai thay vi bi loai khoi diem (truoc day diem cao gia)', 'Ctrl+F chi tim va to sang, khong loc danh sach Kho nua: giu nguyen phan trang, Enter nhay giua cac ket qua o moi trang'] }
    ],
    '3.4.40': [
      { group: 'Het dem doi cau hoi trong Kho', items: ['Ban ghi khong co nguon (sourceUrl) nhung cung questionId va cung noi dung voi ban da co nguon gio duoc gop thanh mot cau thay vi dem them (do may cu hoac nhap JSON day khoa id:N len nhom)', 'Cau cung questionId nhung khac noi dung van giu rieng'] }
    ],
    '3.4.39': [
      { group: 'Lich su luot hien hinh anh cua cau hoi', items: ['Chi tiet tung luot hien kem hinh anh cua cau hoi (neu co) ngay duoi de bai; bam vao anh de phong to, co nut dao mau o che do toi', 'Dung chung cach hien thi anh voi the cau hoi trong Kho'] }
    ],
    '3.4.38': [
      { group: 'Lich su luot: cau noi va cau sap xep dep hon', items: ['Cau noi cot hien thanh danh sach, moi cap mot dong (cot A -> cot B); cau sap xep hien thanh danh sach danh so thu tu', 'Dap an Kho hien tai khac dap an da nop duoc to do tung cap / tung buoc de thay ngay cho sai', 'Tren dien thoai moi cap xep doc, de doc khong bi tran'] }
    ],
    '3.4.37': [
      { group: 'Nut Dung Kho chung khi may chu bi lech', items: ['Extension dang tro sang may chu Supabase khac may chu Kho chung cua trang deploy (config cu hoac tu nhap) gio hien nut Dung Kho chung cua du an: bam mot cu la doi may chu, vao nhom mac dinh va dong bo ngay', 'Thong bao ro may chu dang dung va may chu Kho chung de thay ngay vi sao Kho bao 0 cau'] }
    ],
    '3.4.36': [
      { group: 'Extension tu dong bo giong ban deploy', items: ['Extension chua co config.js (ban clone tu GitHub) gio tu lay cau hinh Kho mac dinh tu trang deploy, luu lai va tu noi nhom mac dinh, khong can nhap gi', 'Chi nhan URL *.supabase.co va khoa publishable hop le; khong bao gio de cau hinh dung san; them quyen truy cap quizmaster-ttdpt.vercel.app trong manifest'] }
    ],
    '3.4.35': [
      { group: 'O nhap ma moi 6 so ngay trong panel Dong bo nhom', items: ['Them o Co ma moi tu may khac trong panel Dong bo nhom (extension va ban deploy): nhap 6 so, ma nhom hoac dan lien ket moi roi bam Tham gia, ke ca khi may dang o che do chu Kho', 'Dong trang thai dong bo hien them may chu Supabase dang dung va canh bao khi may chu chua co cau nao, de phat hien may bi tro sai du an'] }
    ],
    '3.4.34': [
      { group: 'Hien thi phien ban tren dau trang', items: ['Huy hieu phien ban (vd v3.4.47) canh logo: extension doc tu manifest (ban dang thuc su chay), web ghi ro la Web; bam vao de xem Co gi moi'] }
    ],
    '3.4.33': [
      { group: 'Ma moi 6 so va QR dung duoc tren may chua cau hinh', items: ['QR va nut Chep lien ket moi gio kem dia chi may chu Supabase va khoa publishable (khong kem ma nhom): may moi quet QR hoac dan lien ket vao o Nhap ma so la vao duoc Kho cua ban, khong can file cau hinh', 'Man hinh Nhap ma so cung hien trong extension khi chua ket noi; o nhap nhan ma 6 so, ma nhom hoac ca lien ket moi', 'Lien ket moi co may chu khac may hien tai se hoi xac nhan truoc khi doi, va may chu tu lien ket thang cau hinh dung san', 'Ma 6 so chi vao duoc khi may chu Kho (may ban) dang mo QuizMaster de phat ma'] }
    ],
    '3.4.32': [
      { group: 'Het giat khi cuon Kho cau hoi', items: ['Bo content-visibility tren the cau hoi: chieu cao the that (anh, noi cot) khac chieu cao gia dinh nen trang nhay len xuong khi cuon; gio chieu cao on dinh, cuon muot'] }
    ],
    '3.4.31': [
      { group: 'Lich su luot: luu toi 500 luot va co phan trang', items: ['Nang gioi han luu tu 200 len 500 luot (dong bo nhom cung 500); tab Lich su luot chia 30 luot moi trang voi nut Truoc / Sau, tu ve trang 1 khi doi bo loc hoac tim kiem', 'Luot cu nhat van bi bo khi vuot 500; cau da chot tu luot dung toan bo van duoc giu'] }
    ],
    '3.4.30': [
      { group: 'Giao dien dien thoai, may tinh bang va side panel hep', items: ['Menu tha xuong (Hien thi, Cong cu, Nhap/Xuat) tren man hinh nho thanh bang noi gon nam tren thanh dieu huong, khong con tran ra ngoai man hinh', 'Thanh tien ich (Tim cau, Lenh...) xuong hang rieng, khong de len logo; an goi y phim tat tren man hinh cam ung', 'Sua trang Thi thu bi keo rong ngang va thanh phan trang tran o man hinh 320px; vung cham toi thieu 40px tren cam ung; ho tro tai tho (viewport-fit=cover)'] }
    ],
    '3.4.29': [
      { group: 'Het tu nhay len dau trang', items: ['Kho cau hoi giu nguyen vi tri cuon khi danh sach duoc ve lai (dong bo, sua dap an, chot, loc), khong con tu dong keo len tren'] }
    ],
    '3.4.28': [
      { group: 'Xoa dap an van o nguyen tab dang xem', items: ['Bam Xoa dap an tam trong tab Can kiem tra / Cau sai / Dap an tam: the cau o lai dung tab do (chuyen thanh Chua co dap an) thay vi bien mat khoi tab. Ctrl+F chi la tim kiem, khong lien quan'] }
    ],
    '3.4.27': [
      { group: 'Sua nut Tiep tuc LT khong tu dien va nop', items: ['Bam Tiep tuc LT tren mot topic gio bat lai trinh chay (ke ca khi da bam Dung): de moi mo ra se tu Dien theo Kho va tu nop bai, khong con chi mo trang de roi dung lai'] }
    ],
    '3.4.26': [
      { group: 'Chi chot khi nop dung du so cau', items: ['Chi tu chot khi mot luot nop co so cau dung bang so cau da dien (10/10, 5/5...) hoac co dap an chuan tu may chu; suy luan gian tiep tu diem % (80%, 90%) khong con tu chot', 'Cac cau truoc day bi chot bang suy luan gian tiep duoc tu dong go chot de kiem tra lai', 'Cau ghep noi: diem luot nop khong con tu chot hay ghi de dap an (da co truong hop 10/10 nhung cap ghep sai ro nghia); chi chot khi co dap an may chu hoac ban tu chot', 'Da ra soat lai 20 cau ghep noi theo giao trinh va sua dap an'] }
    ],
    '3.4.25': [
      { group: 'Tab moi: Lich su luot', items: ['Them tab Lich su luot tren thanh dau trang (va thanh duoi tren dien thoai): xem tung luot nop bai cua tung topic, loc theo topic, theo diem (100% / duoi 100%) va tim theo noi dung cau hoi', 'Bam mot luot de mo thanh tab rieng nhu trinh duyet; mo duoc nhieu tab cung luc, Ctrl+bam mo o nen, bam x hoac chuot giua de dong', 'Trong moi tab: tung cau voi dap an da nop, trang thai Dung (da chung minh) / Sai (da loai tru) / Mau thuan / Chua ro, va dap an Kho hien tai de so sanh', 'Thanh dieu huong duoi day tren dien thoai gon tren mot hang'] }
    ],
    '3.4.24': [
      { group: 'Nop bai dung 100% thi chot het, khong con cau sot', items: ['Sua loi cau van de la Cau sai/Can kiem tra du da duoc chung minh dung tu luot 100%: dau Chung minh Sai cu tren dap an khong con chan viec chot, dau cu se duoc go khi chot', 'Khuyen nghi: bam Xoa lich su % mot lan de bo cac luot cu bi doc nham diem (80%) truoc khi Chay 3 Topic'] }
    ],
    '3.4.23': [
      { group: 'Doi dap an roi nop bai: dung toan bo thi tu chung minh va chot', items: ['Dap an ban doi roi nop bai ma moi cau da dien deu dung (10/10, hoac k/k so cau da lam) duoc chung minh dung truc tiep va tu chot, ke ca khi truoc do ban da chot tay gia tri cu cho cau do', 'Dap an da duoc ban chot kem xac nhan Da kiem tra thi khong bao gio bi luot nao ghi de', 'Anh chup luot nop doc thang tu trang LMS nen gia tri ban tu go tren trang cung duoc ghi lai va kiem tra'] }
    ],
    '3.4.22': [
      { group: 'Kho: sua dap an khong con nhay tab, chot moi chuyen sang Da chot', items: ['Sua dap an o tab Can kiem tra / Cau sai thi the van o lai tab dang xem (moi dang cau), chi roi di khi ban tu doi bo loc hoac doi tab; bam Chot thi the chuyen sang tab Da chot', 'Nut Chot dap an chi sang len khi re dung vao nut (khong con tu sang khi re chuot vao the)', 'Chot mot dap an dang bi danh dau Sai: hoi xac nhan thay vi tu choi; dap an da tu kiem tra duoc coi la dung tuyet doi, bo suy luan % khong danh dau Sai hay bo chot nua'] },
      { group: 'Suy luan diem % khong con ghi de dap an ban da chot', items: ['Cau ban tu chot la quyet dinh cuoi cung: sau moi luot nop bai (ke ca Chay 3 Topic), suy luan % khong duoc go chot hay doi dap an cua cau do; chi sua cau chua chot hoac cau do chinh no chot', 'Doc diem tu nhan "Diem cua ban: N%" truoc tien va bo qua cac so nguong dat (>=80%, toi thieu 80%...) - sua loi moi luot bi ghi thanh 80% (8/10)', 'Dap an Noi cot luu kem chu cua hai cot va ghep lai theo chu khi hien thi: LMS xao thu tu cot khong con lam sai dap an hay gay bao "Mau thuan trong luot 100%"'] }
    ],
    '3.4.21': [
      { group: 'Do rieng tung cau cho tung topic mot + Hang doi & Ghim cau uu tien', items: ['Them nut "Do rieng tung cau" ngay tren tung cot topic (#31, #34, #45) trong Chay 3 Topic: tu dong tam dung 2 topic con lai, bat che do 2 neo 20%+ va tap trung do chot tung cau cho dung topic dang chon', 'Bo sung Hang doi do tung cau ngay tren moi cot topic (hien ro so cau chua chot, tien do loai tru tung cau) kem nut "Ghim do" de uu tien do cach ly dung cau dang ghim ngay khi xuat hien tren de, va tu bo ghim khi da chot xong', 'Tai su dung cac cau da chung minh % dong bo tu Kho nhom (priorProven Tier 2) lam cau neo 20% ngay ca tren trinh duyet moi hoac qua 200 luot (tu go neu phat hien mau thuan)'] }
    ],
    '3.4.20': [
      { group: 'Nang cap thuat toan toan hoc sau (RREF + Group Testing + 4 dang cau hoi)', items: ['Bo sung bo giai Khu Gauss toan phan (RREF tren Q) + siet can bien nhi phan {0, 1} trong verifier.js: chung minh them dap an tu to hop tuyen tinh 3-N phuong trinh (vi du x1 - x4 = 1 => x1=1, x4=0) ngay ca tren cum >18 bien ma SAT/ILP khong quet het', 'Nang cap planIsolationProbe len Kiem thu nhom thich ung (Adaptive Group Testing): khi co nhieu dap an do tin cay cao (>=80%), tu tinh co lo toi uu k* (2 neo 20% + 3-6 cau thu) de chung minh & chot nhieu cau trong 1 luot duy nhat (nhanh gap 3-6 lan, 0% rui ro khoa)', 'Tu dong uu tien Cau truc (Cascade Pivot) xuat hien trong nhieu phuong trinh chua giai de 1 lan do pha vo day chuyen nhieu cau cu', 'Bo sung bo sinh ung vien chua thu (generateUntriedCandidates) cho ca 4 dang cau hoi: Trac nghiem nhieu dap an (lang gieng Hamming-1 & to hop), Noi cot (hoan vi doi 1 cap), Sap xep (doi cho lien ke & cap), Dien tu (bien the dau cham/phay & bo don vi)'] }
    ],
    '3.4.19': [
      { group: 'Che do Thu nghiem Do dap an chuan he thong (2 neo 20% + 1 thu, 0 rui ro khoa)', items: ['Tan dung luat khoa LMS (duoi 20% qua 3 lan lien tiep moi bi khoa): them thuat toan planIsolationProbe tu dong giu dung 2 cau da chung minh Dung (neo 20%) + 1 cau thu nghiem chua biet (de trong 7 cau con lai). Nop ra 30% = chung minh 100% DUNG & tu chot ngay; nop ra 20% = chung minh 100% SAI & tu loai tru, ket hop loai tru N-1 de chot dap an dung ma khong bao gio cham chuoi khoa <20%', 'Tu dong khoi tao an toan (0/1 neo + 1 thu) cho chu de moi chua du 2 cau neo va tu chuyen dien du bai khi chuoi >= 2/3 luot <20% de dat lai chuoi an toan', 'Them nut 1 cham "Do dap an he thong (2 neo + 1 thu)" ngay tren HUD trang luyentap.php va tuy chon "Do dap an he thong (2 neo 20% + 1 thu)" trong tab Chay 3 Topic de chay tu dong lien tuc 3 tab'] }
    ],
    '3.4.18': [
      { group: 'Cap nhat dung luat khoa LMS: duoi 20% qua 3 lan lien tiep moi bi khoa', items: ['Dieu chinh nguong canh bao khoa tu <80% sang <20% lien tiep (LOCKOUT_PASS_PCT = 20) tren ca thanh canh bao learning2ne1.com, bieu tuong Extension va man hinh Chay 3 Topic', 'Chi tinh chuoi luot <20% lien tiep gan nhat: bat ky luot nao dat >= 20% se tu dong dat lai chuoi canh bao ve 0 va loai bo bao dong gia tu cac luot 30%-70% cu'] }
    ],
    '3.4.17': [
      { group: 'Tu dong go badge "Cau sai" khi chot dap an dung & chong spam loi WebSocket', items: ['Khi nguoi dung khac tim duoc dap an dung va bam Chot dap an (hoac sua dap an trong Kho), badge "Cau sai" tu dong bien mat ngay lap tuc; neu dap an do sau nay van bi he thong % chung minh sai thi tu dong bo chot va gan lai badge "Cau sai"', 'Khong chan chot nham tu trang thai proven_wrong cu da het hieu luc va cap nhat the tai cho khong can F5', 'Gioi han thu lai WebSocket Realtime ban dau (toi da 2 lan) roi chuyen em sang che do Dong bo 15s (HTTP) de khong bao loi WebSocket lien tuc trong Console'] }
    ],
    '3.4.16': [
      { group: 'Xu ly thong minh trang khoa LMS & tranh vong lap "Khong doc duoc cau hoi"', items: ['Phan tich ro ly do khi trang luyentap.php tra ve 0 cau hoi (bi khoa 12 gio, het phien dang nhap hoac thong bao tu LMS) va doc an toan khong bao gio loi TypeError innerText tren phan tu null', 'Tu dong bo qua chu de dang bi khoa LMS de tiep tuc quet cac chu de con mo, hien thi nhan (khoa LMS) ngay tren thanh trang thai', 'Khi toan bo chu de deu bi he thong khoa, trinh quet dung gon voi ly do cu the thay vi quay vong tu dong thu lai moi 20 giay'] }
    ],
    '3.4.15': [
      { group: 'Gan badge "Cau sai" rieng khi chung minh chac chan 100% dap an sai (khong phong doan)', items: ['Phan biet ro rang giua "Cau sai | Chac chan 100%" (chung minh bang diem % tu LMS) voi "Can kiem tra" (AI nghi ngo, do tin cay thap hoac mau thuan) tren ca bang doi chieu HUD, nhan tung cau tren luyentap.php, man hinh Chay 3 Topic va Kho cau hoi', 'Bo sung badge "Cau sai", nhan trang thai "CAU SAI" va bo loc "Cau sai (100%)" ben trong Kho cau hoi de xu ly nhanh cac cau bi cham sai'] }
    ],
    '3.4.14': [
      { group: 'Nut Bo chon cac cau da chot de kiem tra rieng cac cau dap an tam', items: ['Them nut "Bo chon cac cau da chot" ngay tren bang doi chieu QuizMaster trong trang luyentap.php', 'Tu dong xoa lua chon tren bai lam cua tat ca cac cau Da chot / Da chung minh (ca 4 dang Trac nghiem, Noi cot, Sap xep, Dien tu), chi giu lai cac cau Dap an tam dang chon de nop bai kiem tra chinh xac xem dap an tam co sai that khong', 'Tu dong cap nhat ban chup bai lam de khi nop 0% (hoac X%) bo suy luan loai tru hoac chung minh dung ngay lap tuc cho rieng nhom cau dap an tam'] }
    ],
    '3.4.13': [
      { group: 'Go bo hoan toan cac chuc nang cua Trang test da ngung hoat dong', items: ['Xoa tab Trang test, cac nut cao Trang test (Quet co nop bai trang test, lien ket test.learning2ne1.com) va tuy chon Trang test trong Chay 3 Topic', 'Giu tinh nang loc cach ly khoa site:test.learning2ne1.com va bo muc Da xoa de Kho cau hoi sach se hoan toan', 'Don sach dong bo test pullTest/pushTestRows va quyen host_permissions test.learning2ne1.com khoi Extension'] }
    ],
    '3.4.12': [
      { group: 'Tach rieng trang cao Trang test day du Chot / Sua / Xoa va bo muc Da xoa o Kho', items: ['Go bo muc loc Da xoa (331 cau test cu) khoi thanh ben Kho cau hoi va cach ly hoan toan cau test.learning2ne1.com khoi Kho chinh', 'Nang cap tab Trang test thanh trinh cao va quan ly cau hoi doc lap giong het Kho cau hoi: cao de an toan, cao nop bai lay dap an, chon/sua dap an, Chot / Bo chot, Sua noi dung cau, + Them cau, Xoa cau (co Hoan tac) va thao tac hang loat', 'Dong bo hai chieu du lieu Trang test voi nhom rieng -test tren Supabase va chong ghi de nham khi Extension dong bo'] }
    ],
    '3.4.11': [
      { group: 'Sua triet de loi ghi nhan 100% bi lech thanh 80% khi nop bai LMS', items: ['Ho tro chuan hoa Unicode NFD/NFC cho nhan "Diem cua ban: 100%" tren trang score_luyen_tap cua learning2ne1.com va loai bo toan bo giao dien QuizMaster (#qm-collector-banner co chu "An toan 80%") khi doc diem', 'Uu tien ghi nhan diem truoc khi chen banner quet tren trang ket qua va gan dau scoreParserVersion: 2 cho moi luot moi', 'Tu dong cach ly va don sach cac luot 80% gia cu (truoc v3.4.11) trong bo suy luan cuc bo lan Supabase ma khong anh huong cac cau da chot dung'] }
    ],
    '3.4.10': [
      { group: 'Loại bỏ hoàn toàn 2 thẻ cũ bị kẹt mục Thiếu cột / lựa chọn', items: ['Nâng cấp absorbLegacy trong quiz-core.js để tự động gộp và ẩn các bản sao cũ không có ID và thiếu lựa chọn khi toàn bộ các mã câu hỏi thật trùng nội dung (như #8828/#8886 và #8829/#8887) đều đã thu thập đủ lựa chọn mà không làm mất đáp án riêng nào', 'Xóa sạch 2 cảnh báo ảo ở mục Thiếu cột / lựa chọn và nút Quét bù câu thiếu trên cả Kho câu hỏi lẫn trang learning2ne1.com'] }
    ],
    '3.4.9': [
      { group: 'Bật và giữ ổn định chế độ Cào liên tục qua mọi chu kỳ', items: ['Tự động nâng cấp cấu hình quét cũ để bật sẵn ô Cào liên tục (prefsVersion 2) thay vì bị kẹt tắt và tự dừng ngay sau chu kỳ đầu 3 lượt', 'Tự động lưu và áp dụng ngay mỗi khi bật/tắt Cào liên tục, Tự động tiếp tục, Tự căn theo giờ đề mới, Giãn cách hoặc Nghỉ dự phòng mà không cần bấm thêm nút Áp dụng', 'Khi Cào liên tục đang bật, thanh quét tiếp tục xoay vòng qua các chu kỳ để quét bổ sung câu thiếu/đề đổi cho tới khi người dùng chủ động bấm Dừng thay vì tự ngắt ở 1 chu kỳ'] }
    ],
    '3.4.8': [
      { group: 'Tự động đồng bộ giữa Chrome, Brave và Web Vercel', items: ['Nhúng sẵn thông tin Kho nhóm mặc định vào cấu hình Extension (extension/config.js) để khi cài trên Chrome, Brave hoặc hồ sơ trình duyệt mới tự động kết nối & đồng bộ ngay ở chế độ cộng tác mà không cần nhập mã nhóm thủ công', 'Bổ sung tự động đồng bộ nền khi vừa mở trình duyệt (onStartup), ngay sau khi cài/cập nhật Extension (onInstalled), mỗi khi mở trang learning2ne1.com quá 25 giây chưa kéo delta và rút chu kỳ quét nền xuống 1 phút', 'Cho phép trang Kho của Extension tự động kết nối nhóm mặc định, tải đầy đủ Kho khi bộ nhớ trống và tự làm mới giao diện ngay sau khi đồng bộ delta hoặc WebSocket mà không cần bấm F5'] }
    ],
    '3.4.7': [
      { group: 'Bỏ chốt ngay lập tức khi đáp án bị chứng minh Sai hoặc mâu thuẫn điểm %', items: ['Gỡ điều kiện bỏ qua provenBy=math khi đối chiếu danh sách chứng minh Sai: bất kỳ đáp án nào bị điểm % chứng minh Sai (kể cả đã chốt thủ công hay từng được suy luận %) đều bị bỏ chốt ngay lập tức, xóa trạng thái chứng minh đúng cũ và đồng bộ lên Kho nhóm', 'Nâng cấp bộ giải hệ điểm % sang lan truyền sóng đồng thời (ưu tiên lượt 100%/0%) kèm phát hiện mâu thuẫn trực tiếp giữa các lượt điểm %: nếu cùng một đáp án vừa bị suy ra Đúng vừa bị suy ra Sai sẽ lập tức đưa vào diện mâu thuẫn và bỏ chốt thay vì hiển thị 2 thanh Đúng/Sai trái ngược nhau', 'Tự động rà soát & sửa ngay các thẻ cũ đang bị kẹt vừa Đã chốt vừa Chứng minh Sai ngay khi mở Web Vercel, nạp lại Extension hoặc kéo đồng bộ Supabase; đồng thời chặn chốt nhầm các đáp án đã bị chứng minh Sai'] }
    ],
    '3.4.6': [
      { group: 'Sửa triệt để lỗi tràn ngang thẻ Kho & bố cục thanh điều hướng', items: ['Khóa khung CSS Grid (minmax(0, 1fr), min-width: 0, overflow-x: clip) cho .kho-verify-stack, .kho-evidence-strip, .kho-card, .ai-editor và 2 cột nối Cột A / Cột B để thẻ câu hỏi không bao giờ bị kéo dãn ngang đẩy lệch Cột B hay thanh bên', 'Gom danh sách các phương án Đã loại trừ (chứng minh sai) trùng lặp/dài thành khối thu gọn gọn gàng (bấm để xem chi tiết) thay vì trải 1 dòng siêu dài', 'Tối ưu độ rộng thanh điều hướng 5 tab trên màn hình laptop để không bị cắt tên học phần ở mức thu phóng 100%'] }
    ],
    '3.4.5': [
      { group: 'Sửa lỗi tự động nộp bài bị kẹt ở tab nền', items: ['Khắc phục triệt để tình trạng Chrome tự hủy hộp thoại confirm() khi bấm Nộp bài ở tab nền: sau khi bấm nút Nộp bài và kiểm tra hộp thoại xác nhận, nếu sau 950ms vẫn chưa rời luyentap.php sẽ tự hoàn tất nộp biểu mẫu score_luyen_tap kèm đủ đáp án đã lưu', 'Ưu tiên chọn đúng nút Nộp bài đang hiển thị bên trong form luyện tập và thêm bộ canh thời gian 9 giây tự gỡ trạng thái kẹt'] }
    ],
    '3.4.4': [
      { group: 'Tùy chọn bật/tắt Tự động nộp bài trên trang luyện tập 3 Topic', items: ['Thêm công tắc Tự động nộp bài (tắt mặc định) cùng thời gian chờ Chờ nộp (2-30 giây) ngay trên thanh cài đặt của tab Chạy 3 Topic', 'Bật công tắc trong khi 3 tab đang ở trạng thái Sẵn sàng nộp bài sẽ tự hẹn nộp lần lượt giãn cách 1.2s từng tab và quay vòng sang lượt mới; tắt công tắc sẽ hủy ngay hẹn nộp và giữ chờ kiểm tra thủ công', 'Chỉ áp dụng trên trang luyện tập luyentap.php sau khi đã lưu đầy đủ bản chụp đáp án 10/10 để suy luận điểm % và tự chốt 100% luôn chính xác'] }
    ],
    '3.4.3': [
      { group: 'Chạy 3 Topic mượt trực tiếp ngay trên Web Vercel', items: ['Nâng cấp cầu nối Web-Extension chạy sớm từ document_start, gắn dấu DOM nhận diện tức thì, thử kết nối lại nhiều nhịp và hỗ trợ cả tên miền chính lẫn bản xem trước của Vercel', 'Mở khóa toàn bộ nút Chạy 3 Topic ngay trên Web Vercel kể cả khi chưa cài Extension: mở/quản lý trực tiếp 3 tab learning2ne1.com, xếp 3 cửa sổ song song bằng trình duyệt và tích hợp ô tra cứu đáp án nhanh riêng trên từng cột chủ đề', 'Tự động kéo đồng bộ Kho nhóm trên Vercel ngay khi 1 trong 3 tab vừa chốt đáp án mới từ Extension'] }
    ],
    '3.4.2': [
      { group: 'Chạy liên tục 3 Topic cho tới khi hệ thống LMS thực sự khóa', items: ['Tắt mặc định chế độ dừng sớm theo bộ đếm cục bộ 2/3 (tự nâng cấp trạng thái cũ đang bị dừng để mở chạy lại ngay cả 3 topic)', 'Tự động phát hiện thông báo khóa thật từ hệ thống learning2ne1.com trên từng tab: chỉ dừng đúng topic bị hệ thống khóa, các topic còn lại vẫn chạy bình thường', 'Vẫn giữ tùy chọn Dừng sớm khi >= 2/3 lượt <80% cho người muốn bật thủ công'] }
    ],
    '3.4.1': [
      { group: 'Sửa lỗi bấm nút Chạy 3 Topic không phản hồi khi Service Worker cũ', items: ['Thêm kiểm tra bắt tay thực với tiện ích nền (Service Worker) và thanh thông báo trạng thái trực tiếp ngay trong tab Chạy 3 Topic kèm nút 1 chạm Nạp lại Extension ngay', 'Tự động tải lại các tab learning2ne1.com đã mở từ trước khi kết nối script cũ bị ngắt để tự động Điền cả bài theo Kho không bị đứng im', 'Gắn sẵn sự kiện điều khiển 3 Topic ngay từ bước khởi động chính và mở 3 tab ngay trong cửa sổ hiện tại'] }
    ],
    '3.4.0': [
      { group: 'Trình chạy luyện tập 3 Topic & Màn hình giám sát 3 cột Live', items: ['Thêm tab Chạy 3 Topic ngay cạnh Kho câu hỏi để mở và theo dõi song song 3 chủ đề (Tổng quan #31, XỬ LÝ DỮ LIỆU #34, XỬ LÝ DỮ LIỆU (BT) #45) trên 3 cột màn hình riêng biệt', 'Tự động hóa quy trình an toàn trên cả 3 tab Chrome: mở đề, tự bấm Tiếp tục luyện tập, tự Điền cả bài theo Kho (10/10) và dừng chờ bạn xem lại rồi bấm Nộp bài thủ công; sau khi ghi điểm & tự chốt đáp án 100%, hệ thống tự quay vòng sang lượt mới', 'Hỗ trợ xếp 3 cửa sổ Chrome song song 1 chạm, theo dõi trực tiếp 10 câu hỏi + đèn độ tin cậy + đồng hồ + ngân sách bảo vệ khóa 12 giờ (>= 2/3 tự dừng) và tự dừng khi một topic đã chốt đủ 100%', 'Nâng cấp lưu lượt làm theo từng tab/chủ đề riêng biệt (không ghi đè nhau khi chạy song song 3 tab) và cầu nối Web-Extension giúp điều khiển trực tiếp từ cả trang Vercel lẫn Extension'] }
    ],
    '3.3.9': [
      { group: 'Xuất & Nhập Markdown kèm ảnh đầy đủ', items: ['Xuất Markdown ôn tập tự động kèm toàn bộ ảnh câu hỏi (URL hoặc ảnh nhúng Base64) cùng đủ 4 dạng câu hỏi (Trắc nghiệm, Nối cột, Sắp xếp, Điền từ)', 'Thêm chức năng Nhập câu hỏi Markdown (.md) và kéo thả tệp .md thông minh: tự đọc ảnh từ cú pháp ![...](url), ![...](data:image/...), ảnh tham chiếu và thẻ <img>', 'Hiển thị trực tiếp ảnh đã nhập trên cả Kho câu hỏi (có phóng to & lưới bit), Luyện tập, Thi thử và tự đồng bộ lên Kho nhóm'] }
    ],
    '3.3.8': [
      { group: 'Mở quyền cùng sửa & chốt đáp án cho cả nhóm trên Web', items: ['Đổi quyền mặc định khi mở https://quizmaster-ttdpt.vercel.app/ từ chỉ đọc (viewer) sang cộng tác (editor) để mọi thành viên cùng chọn, sửa và bấm Chốt đáp án / Bỏ chốt đồng bộ trực tiếp lên Kho nhóm', 'Tự động nâng quyền cho các trình duyệt từng vào web ở chế độ chỉ đọc trước đó (giữ nguyên chế độ chỉ đọc với Link chỉ đọc riêng)', 'Chủ Kho vẫn có thể bật Đóng băng Kho chuẩn bất cứ lúc nào để khóa chỉnh sửa sau khi cả nhóm đã thống nhất đáp án'] }
    ],
    '3.3.7': [
      { group: 'Thanh tìm kiếm Ctrl + F ngay trên trang (không che giao diện)', items: ['Bỏ hoàn toàn hộp thoại popup tối nền; nhấn Ctrl + F trong Kho câu hỏi hiện thanh tìm gọn ở góc trên phải như trình duyệt', 'Gom trực tiếp toàn bộ câu trùng khớp trong 417 câu lên trang Kho và tô vàng từ khóa ở cả đề bài, lựa chọn trắc nghiệm, hai cột nối, các bước sắp xếp lẫn ô điền từ', 'Hỗ trợ đếm 1/N và nút ↑ / ↓ (Enter / Shift+Enter) để nhảy cuộn giữa từng câu (tô nổi thẻ đang xem bằng khung Sapphire & điểm sáng cam) mà không cản trở chỉnh sửa hay đối chiếu', 'Giữ nguyên trang đang mở khi nhấn Ctrl + F trong Giáo trình, Luyện tập hoặc Thi thử'] }
    ],
    '3.3.6': [
      { group: 'Cập nhật dữ liệu tức thì không cần F5 hay render lại', items: ['Bật mặc định đồng bộ trực tiếp WebSocket + kéo delta nhẹ mỗi 15 giây (và ngay khi quay lại tab), tự đẩy thay đổi lên Supabase sau 0.8 giây', 'Đồng bộ tức thì giữa các tab cùng trình duyệt qua BroadcastChannel & sự kiện storage, tự làm mới cả khung tìm kiếm Ctrl + F đang mở', 'Chọn tất cả, bỏ chọn, xóa/khôi phục câu, chốt hàng loạt, hỏi AI hàng loạt, khôi phục lịch sử và sửa câu hỏi đều vá trực tiếp đúng thẻ bị ảnh hưởng mà không xóa vẽ lại cả trang'] }
    ],
    '3.3.5': [
      { group: 'Tìm kiếm siêu nhanh toàn hệ thống (Ctrl + F)', items: ['Nhấn Ctrl + F ở bất kỳ tab nào (Kho, Giáo trình, Luyện tập, Thi thử) để tìm tức thì trên toàn bộ 417 câu hỏi dưới 2ms qua chỉ mục đảo ngược không dấu', 'Hiển thị trực tiếp nội dung câu hỏi được tô sáng từ khóa kèm đáp án ngay trong danh sách kết quả và nút Chép đáp án 1 chạm (hoặc Alt + C)', 'Hỗ trợ lọc nhanh theo loại câu & Đã chốt, tự điền đoạn chữ đang bôi đen, nhấn Enter mở thẳng câu hoặc Shift + Enter lọc toàn bộ vào Kho'] }
    ],
    '3.3.4': [
      { group: 'Khắc phục triệt để cache tab thường trên Web', items: ['Chuyển Service Worker sang chế độ Network-First cho trang chính, config.js, app.js và style.css để tab thường luôn nhận ngay bản mới mà không bị dính cache cũ', 'Tự động dọn cache cũ và làm mới tab đang mở một lần khi nâng cấp Service Worker + gắn hậu tố phiên bản ?v=3.3.4 và header Cache-Control: no-cache trên Vercel', 'Thêm nút Mở Kho mặc định ngay màn hình chào cho người từng rời nhóm muốn quay lại Kho 417 câu chỉ với 1 bấm'] }
    ],
    '3.3.3': [
      { group: 'Mở sẵn Kho câu hỏi mặc định trên Web', items: ['Khách mở thẳng https://quizmaster-ttdpt.vercel.app/ tự động tải đủ 417 câu hỏi & đáp án mới nhất từ Supabase ở chế độ chỉ đọc an toàn, không cần nhập mã', 'Vẫn hỗ trợ quét QR 40s, nhập mã mời 6 số hoặc bấm Đổi nhóm trong mục Đồng bộ nhóm khi muốn chuyển sang Kho khác', 'Bọc an toàn lưu bộ nhớ cục bộ webStore để hiển thị ổn định ngay cả trong tab ẩn danh'] }
    ],
    '3.3.2': [
      { group: 'Mã nhóm dạng số & QR 6 số (40 giây)', items: ['Tạo mã nhóm hoàn toàn bằng số (10 chữ số, không dùng chữ) và mở bàn phím số trực tiếp trên di động', 'Hiển thị trực tiếp thẻ Mã mời 6 số + mã QR sống 40 giây ngay trong bảng Đồng bộ nhóm với vòng đếm ngược và nút Chép 1 chạm', 'Tự động dọn hash #join sau khi quét QR vào Kho và ưu tiên xác thực khe 40s trên Supabase'] }
    ],
    '3.3.1': [
      { group: 'Đồng bộ nhóm 1 chạm (tối giản)', items: ['Đưa ô nhập Mã nhóm (hiển thị rõ, không ẩn dấu chấm), nút Chép, Tạo mã nhóm và Đồng bộ ngay lên ngay đầu mục Đồng bộ nhóm', 'Bấm Tạo mã nhóm tự sinh mã kho-..., tự sao chép và đồng bộ ngay trên cả Extension lẫn Web Vercel; bấm Đồng bộ ngay tự bật đồng bộ khi có mã hợp lệ', 'Gom các tùy chọn kỹ thuật (tên hiển thị, WebSocket, đóng băng Kho, kiểm tra, sao lưu, mã mời 30s & QR) vào mục Tùy chọn nâng cao gọn gàng'] }
    ],
    '3.3.0': [
      { group: 'Giao diện Nordic Slate & Sapphire', items: ['Thay toàn bộ nền tối/nâu cũ bằng bảng màu sáng hiện đại: nền sương Slate (#F1F5F9), thanh lọc tuyết trắng (#F8FAFC), thẻ trắng tinh (#FFFFFF) và nhấn xanh Sapphire (#2563EB)', 'Thanh điều hướng trắng tinh sạch kèm viền Sapphire 2px, phông chữ Sans đồng nhất dễ đọc và chế độ Tối Deep Slate (#0B0F19) + Giấy ấm sáng (#FAF8F4)'] },
      { group: 'Sửa triệt để lỗi giao diện & không nhấp nháy', items: ['Chỉnh sửa đáp án, sắp xếp, nối cột, chốt câu cập nhật tại chỗ 100% không tải lại cả danh sách hay nhấp nháy màn hình', 'Sửa bố cục thanh lọc (khoảng cách chấm loại câu, tiêu đề Trợ lý AI một dòng, ô nhập API không cắt chữ, menu Chủ đề đủ rộng)', 'Phân biệt rõ nút tròn Radio (chọn 1) và ô vuông Checkbox (chọn nhiều), thay gạch đỏ gợn sóng bằng thẻ tô nhấn dịu mắt, bỏ viền vàng thừa trên thẻ tạm'] }
    ],
    '3.2.0': [
      { group: 'Bản sắc Kyoto Academic Atelier', items: ['Bảng màu giấy Washi ấm (#F6F2E9), thẻ Ivory (#FFFDF9), thanh điều hướng Chàm đậm (#1B2A4A) kèm dải 3 sắc Indigo / Ochre / Vermilion', 'Tiêu đề Serif học thuật kết hợp JetBrains Mono cho mã số, dãy bit và bộ đếm', 'Giao diện Tối Obsidian Studio (#111318) tông pastel dịu mắt và chế độ Giấy ấm archival'] },
      { group: '20 chi tiết phân mã màu ngữ nghĩa', items: ['Phân biệt tức thì 4 dạng câu hỏi (Indigo / Teal / Ochre / Terracotta), 3 chấm màu chủ đề và viền gáy sách theo trạng thái', 'Tem chỉ mục 01, 02, con dấu ĐÃ CHỐT viền đôi màu Matcha, thước tiến độ có vạch 25% / 50% / 75% và chip bit nền Chàm', 'Thanh Smart Views phân cấp màu, bước sắp xếp chuyển sắc, dải chương giáo trình và bảng câu hỏi thi thử 4 sắc hài hòa'] },
      { group: 'Sổ tay kỹ sư cho Phòng Lab & Tiện ích', items: ['Đồ thị SVG Phòng Lab và dạng sóng mã đường đồng bộ hoàn toàn bảng mực Kyoto qua CSS variables trên cả 3 chủ đề', 'Popup và thanh quét Chrome MV3 đồng nhất phong cách Kyoto Washi / Deep Indigo cùng chế độ tiết kiệm RAM nghiêm ngặt'] }
    ],
    '3.1.0': [
      { group: 'Bề mặt & Thủ công quang học', items: ['Độ sâu đa tầng, viền specular 1px tinh tế, phân cấp chữ 4 mức Ink và bán kính đồng tâm trên cả 3 chủ đề Sáng / Tối / Giấy ấm', 'Thanh điều hướng cố định bán trong suốt, lưới chấm tinh tế cho phòng Lab SVG và tự đóng khung ảnh sóng PNG'] },
      { group: 'Chuyển động siêu nhẹ (Low-RAM)', items: ['Thanh chọn chế độ chuyển động Đầy đủ / Nhẹ / Tắt tự nhận diện prefers-reduced-motion và tôn trọng giới hạn RAM trình duyệt', 'Thanh tab trượt mượt, lật thẻ Flashcard 3D, dây nối Bezier cho câu nối cột, FLIP sắp xếp và kính lúp 2.5x trong Lightbox'] },
      { group: 'Biểu đồ & Tương tác tức thì', items: ['Biểu đồ Donut, Sparkline, cột chủ đề và vòng đếm TOTP 30s chạy một lần bằng CSS thuần không dùng vòng lặp nền', 'Tooltip nổi dùng chung 1 phần tử duy nhất cho lưới 417 ô Mastery Grid và gợn sóng đồng bộ một lần khi có dữ liệu mới'] }
    ],
    '3.0.0': [
      { group: 'Kho câu hỏi & Tìm kiếm', items: ['Tìm kiếm cú pháp DSL (type:, has:image, has:trap, -locked, conf:<80) kèm tô sáng an toàn', 'Ghi chú cá nhân, gắn thẻ, ghim lên đầu, phát hiện trùng lặp mờ và cảnh báo bẫy câu chữ', 'Rà soát tập trung có bản đồ chấm tiến độ, chia đôi kéo giãn và vuốt chuyển câu trên di động'] },
      { group: 'AI Tutor & Đồng bộ', items: ['Hỗ trợ nhà cung cấp thứ 3 (OpenAI / Ollama cục bộ), bỏ phiếu đồng thuận và giải thích phương án nhiễu', 'Trợ lý hỏi đáp trực tiếp theo từng câu hỏi và khung tiến độ AI chạy nền góc phải', 'Mã QR SVG động 30s cho TOTP, khóa bảo mật PIN Vault cho API key và bản vá delta .qmpatch.json'] },
      { group: 'Học tập & Phòng Lab v3', items: ['Bản đồ làm chủ 417 ô, Kế hoạch đếm ngược ngày thi, Bản đồ hoạt động 30 ngày và Trình chiếu 32px', 'Chế độ Flashcard lật thẻ, Cloze gõ đáp án, Match Sprint và đọc giọng nói tiếng Việt (TTS)', 'Phòng Lab v3 với Mã đường bấm từng bit, Cây Huffman SVG, Phép chia CRC, PCM/Aliasing, Hamming & LZW'] },
      { group: 'Tiện ích Chrome MV3', items: ['Mở trực tiếp trên Chrome Side Panel (Alt+Shift+Q) và tìm nhanh ngay trong Popup', 'Thanh Mini-Dock thu gọn khi quét, phát hiện hết phiên và huy hiệu độ tin cậy ngay trên bài thi'] }
    ]
  };

  let activeChangelog = null;

  function openChangelogModal(version = '3.4.68', opts = {}) {
    if (!hasDom()) return null;
    if (activeChangelog) activeChangelog.close();
    const sections = CHANGELOG_ENTRIES[version] || CHANGELOG_ENTRIES['3.4.68'];

    const backdrop = document.createElement('div');
    backdrop.className = 'qm-modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', `Có gì mới trong QuizMaster v${version}`);
    backdrop.innerHTML = `
      <div class="qm-modal qm-changelog-modal">
        <header class="qm-modal-head">
          <div>
            <h3>Có gì mới trong QuizMaster v${escapeHtml(version)}</h3>
            <p class="qm-modal-sub">Tổng hợp các nâng cấp nổi bật về học tập, AI, phòng Lab trực quan và tiện ích Chrome.</p>
          </div>
          <button type="button" class="btn btn-outline" data-qm-close>Đóng</button>
        </header>
        <div class="qm-modal-body">
          <div class="qm-cl-grid">
            ${sections.map(sec => `
              <section class="qm-cl-card">
                <h4>${escapeHtml(sec.group)}</h4>
                <ul>${sec.items.map(it => `<li>${escapeHtml(it)}</li>`).join('')}</ul>
              </section>
            `).join('')}
          </div>
          <div class="qm-pb-actions">
            <button type="button" class="btn btn-primary" data-qm-close>Đã hiểu</button>
          </div>
        </div>
      </div>
    `;

    function closeAndMark() {
      writeStorage('qm_changelog_seen', String(version));
      handle.close();
      opts.onClose?.();
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); closeAndMark(); }
    }

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-qm-close]')) closeAndMark();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    const focusTrap = trapFocus(backdrop);

    const handle = {
      close() {
        document.removeEventListener('keydown', onKey);
        focusTrap.release();
        backdrop.remove();
        if (activeChangelog === handle) activeChangelog = null;
      }
    };
    activeChangelog = handle;
    return handle;
  }

  /* =========================================================================
     PUBLIC EXPORT
     ========================================================================= */
  const api = {
    theme,
    display,
    icon,
    ICON_NAMES: Object.keys(ICON_PATHS),
    initMenuAutoClose,
    trapFocus,
    parseSearchQuery,
    matchesQueryDSL,
    highlightQueryHtml,
    aiDock,
    makeResizableSplit,
    openLightbox,
    lightboxGrids,
    buildBitGridSvg,
    openSyllabusDrawer,
    resolveSyllabusTarget,
    highlightText,
    initCommandPalette,
    openCommandPalette,
    rankQuickFinderHits,
    initQuickFinder,
    initKeyboardReview,
    openShortcutsModal,
    isEditableTarget,
    SHORTCUT_LIST,
    SHORTCUT_GROUPS,
    renderCompactHeader,
    renderCompactRow,
    bindTablePreview,
    KNOWN_POOLS,
    expectedRoundsToCoverage,
    computeAnalytics,
    openAnalyticsModal,
    diffAnswerValues,
    openDiffModal,
    buildExamSession,
    gradeExamSession,
    examHistory,
    scheduleReview,
    sortDueQuestions,
    isMistakeCard,
    filterMistakeNotebook,
    getReviewStats,
    exportAnkiTSV,
    downloadAnkiTSV,
    exportNotionCSV,
    exportQuizletText,
    exportMarkdownStudy,
    parseMarkdownQuestions,
    buildPrintSheetHTML,
    openPrintSheet,
    openPrintBuilderModal,
    openOnboardingModal,
    openChangelogModal,
    createSearchIndex,
    formatAcademicText,
    formatShortRelativeTime,
    wireMatchHover,
    showUndoToast,
    createTriageController,
    openTriageModal,
    attachSlidingPill,
    animateSlide,
    bindScrollRing,
    pulseTarget,
    flipReorder,
    computeBezierPath,
    renderMatchConnectors,
    pulseKeycap,
    rollNumber,
    illustration,
    brandLogoSVG,
    headerWaveMotifSVG,
    typeColorClass,
    topicColorClass,
    renderTotpRingSVG,
    triggerSyncRipple,
    escapeHtml,
    fold,
    formatAnswerValue
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizUIPro = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
