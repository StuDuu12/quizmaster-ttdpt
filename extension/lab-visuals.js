/* QuizLab: Bộ trực quan hóa SVG, thuật toán nén/mã hóa và trình sinh bài tập cho Phòng Lab Đa phương tiện v3.
   Chạy độc lập trên trình duyệt (MV3 CSP sạch, không inline onclick), Service Worker và Node.js. */
(function (root) {
  'use strict';

  function verifier() {
    return root.QuizVerifier || (typeof require === 'function' ? require('./verifier.js') : null);
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(v, digits = 2) {
    if (!Number.isFinite(v)) return '0';
    return Number(v.toFixed(digits)).toString();
  }

  function fmtFreq(hz) {
    if (!Number.isFinite(hz)) return '0 Hz';
    if (hz >= 1e6) return `${fmtNum(hz / 1e6, 2)} MHz`;
    if (hz >= 1e3) return `${fmtNum(hz / 1e3, 2)} kHz`;
    return `${fmtNum(hz, 1)} Hz`;
  }

  // Bảng màu mực Nordic Slate & Sapphire (tự thích ứng Light / Deep Slate Dark / Warm Sepia)
  const KYOTO = {
    ink: 'var(--qm-wave-ink, #0F172A)',
    accent: 'var(--qm-wave-accent, #2563EB)',
    vermilion: 'var(--qm-wave-vermilion, #E11D48)',
    matcha: 'var(--qm-wave-matcha, #059669)',
    ochre: 'var(--qm-wave-ochre, #D97706)',
    grid: 'var(--qm-wave-grid, #E2E8F0)',
    axis: 'var(--qm-wave-axis, #94A3B8)',
    label: 'var(--qm-wave-label, #475569)',
    surface: 'var(--surface-bg, #FFFFFF)',
    subtle: 'var(--surface-subtle, #F8FAFC)',
    badgeBg: 'var(--qm-wave-badge-bg, #1E293B)',
    badgeFg: 'var(--qm-wave-badge-fg, #F8FAFC)',
    accentSoft: 'rgba(37, 99, 235, 0.12)',
    ochreSoft: 'rgba(217, 119, 6, 0.12)',
    matchaSoft: 'rgba(5, 150, 105, 0.12)',
    vermilionSoft: 'rgba(225, 29, 72, 0.10)',
    vermilionHatch: 'rgba(225, 29, 72, 0.22)'
  };

  /* =========================================================================
     1. DẠNG SÓNG MÃ ĐƯỜNG TƯƠNG TÁC (Oscilloscope Trace Draw + Clickable bits + Crosshair)
     ========================================================================= */
  function renderInteractiveLineCodeSVG(rawBits, scheme = 'manchester', opts = {}) {
    const V = verifier();
    if (!V) return '';
    const bits = V.cleanBits(rawBits);
    const cells = V.encodeLineCode(bits, scheme, opts);
    if (!cells.length) return '';

    const cellW = Math.max(28, Number(opts.cellW) || 46);
    const hasSpecialTags = cells.some(c => c.tag === 'V' || c.tag === 'B');
    const padL = 36, padR = 16, padT = 30, padB = hasSpecialTags ? 28 : 18;
    const midY = padT + 28, amp = 20;
    const width = padL + cells.length * cellW + padR;
    const height = padT + 56 + padB;
    const yOf = v => midY - v * amp;

    const rawHl = opts.highlightCol;
    const highlightCol = Number.isInteger(rawHl) && rawHl >= 0 && rawHl < cells.length ? rawHl : -1;

    const parts = [];
    // Đường tham chiếu mức +V, 0, -V
    parts.push(`<line x1="${padL}" y1="${yOf(1)}" x2="${width - padR}" y2="${yOf(1)}" stroke="${KYOTO.grid}" stroke-dasharray="3 3" stroke-width="1"/>`);
    parts.push(`<line x1="${padL}" y1="${yOf(0)}" x2="${width - padR}" y2="${yOf(0)}" stroke="${KYOTO.axis}" stroke-width="1"/>`);
    parts.push(`<line x1="${padL}" y1="${yOf(-1)}" x2="${width - padR}" y2="${yOf(-1)}" stroke="${KYOTO.grid}" stroke-dasharray="3 3" stroke-width="1"/>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(1) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">+V</text>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(0) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">0</text>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(-1) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">-V</text>`);

    let prevY = null;
    const pathCmds = [];
    const specialSegs = [];
    const specialBadges = [];
    const overlays = [];
    const toggles = [];

    cells.forEach((c, idx) => {
      const x0 = padL + idx * cellW;
      const xm = x0 + cellW / 2;
      const x1 = x0 + cellW;
      const y1 = yOf(c.first), y2 = yOf(c.second);
      const isHl = idx === highlightCol;

      // Cột overlay cho hover crosshair đồng bộ + đánh dấu cột vừa đổi bit
      const colFill = isHl ? KYOTO.accentSoft : 'transparent';
      overlays.push(`<rect class="qm-bit-col${isHl ? ' is-highlighted' : ''}" data-bit-col="${idx}" x="${x0}" y="${padT - 6}" width="${cellW}" height="${height - padT - padB + 12}" fill="${colFill}"/>`);
      if (isHl) {
        overlays.push(`<line class="qm-bit-col-marker" data-bit-col="${idx}" x1="${x0 + 2}" y1="${padT - 5}" x2="${x1 - 2}" y2="${padT - 5}" stroke="${KYOTO.accent}" stroke-width="2.4" stroke-linecap="round"/>`);
      }

      parts.push(`<line x1="${x0}" y1="${padT - 4}" x2="${x0}" y2="${height - padB + 4}" stroke="${KYOTO.grid}" stroke-width="1"/>`);
      if (idx === cells.length - 1) {
        parts.push(`<line x1="${x1}" y1="${padT - 4}" x2="${x1}" y2="${height - padB + 4}" stroke="${KYOTO.grid}" stroke-width="1"/>`);
      }

      const tagFill = c.tag === 'V' ? KYOTO.vermilion : c.tag === 'B' ? KYOTO.matcha : (isHl ? KYOTO.accent : KYOTO.ink);
      const boxFill = c.tag === 'V' ? KYOTO.vermilionSoft : c.tag === 'B' ? KYOTO.matchaSoft : (isHl ? KYOTO.accentSoft : KYOTO.subtle);
      const boxStroke = c.tag === 'V' ? KYOTO.vermilion : c.tag === 'B' ? KYOTO.matcha : (isHl ? KYOTO.accent : KYOTO.grid);
      const badgeLabel = `${c.bit}${c.tag ? `(${c.tag})` : ''}`;
      toggles.push(
        `<g class="qm-bit-toggle${isHl ? ' is-highlighted' : ''}${c.tag ? ` has-tag-${c.tag.toLowerCase()}` : ''}" data-toggle-bit="${idx}" data-bit-col="${idx}" role="button" tabindex="0" aria-label="Đổi bit vị trí ${idx + 1} (hiện tại ${c.bit})" style="cursor:pointer">` +
        `<rect x="${x0 + 3}" y="3" width="${cellW - 6}" height="20" rx="5" fill="${boxFill}" stroke="${boxStroke}" stroke-width="${isHl || c.tag ? '1.5' : '1'}"/>` +
        `<text x="${xm}" y="17" text-anchor="middle" font-size="11.5" font-weight="700" font-family="ui-monospace,monospace" fill="${tagFill}">${escHtml(badgeLabel)}</text>` +
        `</g>`
      );

      if (prevY === null) pathCmds.push(`M ${x0} ${y1}`);
      else if (prevY !== y1) pathCmds.push(`L ${x0} ${y1}`);
      pathCmds.push(`L ${xm} ${y1}`);
      if (y1 !== y2) pathCmds.push(`L ${xm} ${y2}`);
      pathCmds.push(`L ${x1} ${y2}`);
      prevY = y2;

      if (c.tag === 'V' || c.tag === 'B') {
        const isV = c.tag === 'V';
        const col = isV ? KYOTO.vermilion : KYOTO.matcha;
        const badgeBg = isV ? KYOTO.vermilionSoft : KYOTO.matchaSoft;
        const badgeTxt = isV ? 'V' : 'B';
        specialSegs.push(`<line class="qm-wave-special is-${c.tag.toLowerCase()}" x1="${x0}" y1="${y1}" x2="${x1}" y2="${y2}" stroke="${col}" stroke-width="3" pointer-events="none"/>`);
        specialBadges.push(
          `<g class="qm-hdb3-badge ${isV ? 'is-violation' : 'is-balance'}" data-tag="${c.tag}" data-bit-col="${idx}" pointer-events="none">` +
          `<rect x="${xm - 10}" y="${height - 19}" width="20" height="15" rx="4" fill="${badgeBg}" stroke="${col}" stroke-width="1.2"/>` +
          `<text x="${xm}" y="${height - 8}" text-anchor="middle" font-size="9.5" font-weight="700" font-family="ui-monospace,monospace" fill="${col}">${badgeTxt}</text>` +
          `</g>`
        );
      }
    });

    parts.push(...overlays);
    parts.push(`<path class="qm-wave-trace" pathLength="100" d="${pathCmds.join(' ')}" fill="none" stroke="${KYOTO.ink}" stroke-width="2.2" stroke-linejoin="miter" stroke-linecap="square" pointer-events="none"/>`);
    parts.push(...specialSegs);
    parts.push(...specialBadges);
    parts.push(...toggles);

    const hlAttr = highlightCol >= 0 ? ` data-highlight-col="${highlightCol}"` : '';
    return `<svg class="qm-wave-svg qm-lab-svg qm-interactive-wave" data-scheme="${escHtml(scheme)}" data-bits="${escHtml(bits)}"${hlAttr} viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Dạng sóng tương tác ${escHtml(scheme)} cho chuỗi ${escHtml(bits)}">${parts.join('')}</svg>`;
  }

  /* =========================================================================
     2. CÂY HUFFMAN SVG (Cascading Growth theo --depth & Highlight đường gốc-lá)
     ========================================================================= */
  function renderHuffmanTreeSVG(huffmanResult) {
    let huff = huffmanResult;
    if (huff && !huff.tree && verifier()) {
      huff = verifier().buildHuffman(huff);
    }
    if (!huff || !huff.tree) {
      return `<svg class="qm-lab-svg qm-huffman-svg" viewBox="0 0 360 80" width="360" height="80" role="img" aria-label="Cây Huffman trống"><text x="180" y="44" text-anchor="middle" font-size="12" fill="${KYOTO.label}">Chưa có dữ liệu tần suất ký tự để vẽ cây Huffman</text></svg>`;
    }

    const leaves = [];
    let maxDepth = 0;
    const layout = (node, depth) => {
      if (!node) return null;
      if (depth > maxDepth) maxDepth = depth;
      const isLeaf = !node.left && !node.right;
      if (isLeaf) {
        const xIdx = leaves.length;
        const symStr = String(node.symbol ?? '');
        const item = { node, depth, xIdx, isLeaf: true, left: null, right: null, symbols: [symStr] };
        leaves.push(item);
        return item;
      }
      const left = layout(node.left, depth + 1);
      const right = layout(node.right, depth + 1);
      const xIdx = left && right ? (left.xIdx + right.xIdx) / 2 : (left ? left.xIdx : right.xIdx);
      const symbols = [...(left ? left.symbols : []), ...(right ? right.symbols : [])];
      return { node, depth, xIdx, isLeaf: false, left, right, symbols };
    };

    const rootLayout = layout(huff.tree, 0);
    const leafGap = 86;
    const levelH = 74;
    const padX = 52;
    const padTop = 36;
    const padBot = 52;
    const width = Math.max(360, padX * 2 + Math.max(1, leaves.length - 1) * leafGap);
    const height = Math.max(170, padTop + maxDepth * levelH + padBot);
    const cx = item => (leaves.length === 1 ? width / 2 : padX + item.xIdx * leafGap);
    const cy = item => padTop + item.depth * levelH;

    const edges = [];
    const nodesSvg = [];

    const draw = item => {
      if (!item) return;
      const x = cx(item);
      const y = cy(item);
      const nodeSyms = escHtml(item.symbols.join(','));

      const drawChild = (child, bitLabel) => {
        if (!child) return;
        const x2 = cx(child);
        const y2 = cy(child);
        const childSyms = escHtml(child.symbols.join(','));
        const d = child.depth;
        edges.push(
          `<line class="qm-huff-edge" data-depth="${d}" data-huff-symbols="${childSyms}" style="--depth:${d}" ` +
          `x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="${KYOTO.axis}" stroke-width="1.6"/>`
        );
        const mx = (x + x2) / 2;
        const my = (y + y2) / 2;
        edges.push(
          `<g class="qm-huff-edge-label" data-depth="${d}" data-huff-symbols="${childSyms}" style="--depth:${d}">` +
          `<rect x="${mx - 9}" y="${my - 9}" width="18" height="18" rx="9" fill="${KYOTO.surface}" stroke="${KYOTO.axis}" stroke-width="1"/>` +
          `<text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="ui-monospace,monospace" fill="${bitLabel === '0' ? KYOTO.accent : KYOTO.ochre}">${bitLabel}</text>` +
          `</g>`
        );
        draw(child);
      };

      drawChild(item.left, '0');
      drawChild(item.right, '1');

      const freqText = fmtNum(item.node.freq, 2);
      const d = item.depth;
      if (item.isLeaf) {
        const sym = escHtml(item.node.symbol ?? '');
        const code = escHtml(item.node.code ?? '');
        nodesSvg.push(
          `<g class="qm-huff-leaf" data-symbol="${sym}" data-huff-symbol="${sym}" data-huff-symbols="${nodeSyms}" data-depth="${d}" style="--depth:${d}">` +
          `<rect x="${x - 32}" y="${y - 18}" width="64" height="36" rx="8" fill="${KYOTO.surface}" stroke="${KYOTO.ink}" stroke-width="1.6"/>` +
          `<text x="${x}" y="${y - 3}" text-anchor="middle" font-size="12" font-weight="700" fill="${KYOTO.ink}">${sym}</text>` +
          `<text x="${x}" y="${y + 12}" text-anchor="middle" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">${escHtml(freqText)}</text>` +
          `<rect x="${x - 28}" y="${y + 22}" width="56" height="18" rx="5" fill="${KYOTO.badgeBg}"/>` +
          `<text x="${x}" y="${y + 34}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="ui-monospace,monospace" fill="${KYOTO.badgeFg}">${code}</text>` +
          `</g>`
        );
      } else {
        nodesSvg.push(
          `<g class="qm-huff-node" data-huff-symbols="${nodeSyms}" data-depth="${d}" style="--depth:${d}">` +
          `<circle cx="${x}" cy="${y}" r="18" fill="${KYOTO.subtle}" stroke="${KYOTO.ink}" stroke-width="1.4"/>` +
          `<text x="${x}" y="${y + 4}" text-anchor="middle" font-size="10.5" font-weight="600" font-family="ui-monospace,monospace" fill="${KYOTO.ink}">${escHtml(freqText)}</text>` +
          `</g>`
        );
      }
    };

    draw(rootLayout);
    const meta = `L_tb = ${fmtNum(huff.avgLength, 3)} bit | H = ${fmtNum(huff.entropy, 3)} bit | Hiệu suất = ${fmtNum((huff.efficiency || 0) * 100, 2)}%`;
    return `<svg class="qm-lab-svg qm-huffman-svg" data-max-depth="${maxDepth}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Cây Huffman (${escHtml(meta)})">${edges.join('')}${nodesSvg.join('')}</svg>`;
  }

  function bindHuffmanHighlight(wrapEl) {
    if (!wrapEl || typeof wrapEl.addEventListener !== 'function') {
      return { highlight() {}, clear() {}, destroy() {} };
    }

    let currentSym = null;

    const getTagged = () => (typeof wrapEl.querySelectorAll === 'function'
      ? [...wrapEl.querySelectorAll('[data-huff-symbols]')]
      : []);
    const getRows = () => (typeof wrapEl.querySelectorAll === 'function'
      ? [...wrapEl.querySelectorAll('[data-huff-symbol], [data-symbol]')]
      : []);
    const getSvg = () => (typeof wrapEl.querySelector === 'function'
      ? wrapEl.querySelector('.qm-huffman-svg')
      : null);

    const hasSymbol = (el, sym) => {
      const leafSym = el.getAttribute?.('data-symbol');
      if (leafSym !== null && leafSym !== undefined && leafSym === sym) return true;
      const listStr = el.getAttribute?.('data-huff-symbols') || '';
      if (!listStr) return false;
      return listStr.split(',').includes(sym);
    };

    const clear = () => {
      if (currentSym === null) return;
      currentSym = null;
      const svg = getSvg();
      if (svg) {
        svg.classList?.remove('is-huff-highlighting');
        if (svg.dataset) delete svg.dataset.activeSymbol;
      }
      for (const el of getTagged()) {
        el.classList?.remove('is-huff-active', 'is-huff-dim');
        if (el.style) {
          el.style.opacity = '';
          el.style.stroke = '';
          el.style.strokeWidth = '';
        }
      }
      for (const row of getRows()) {
        row.classList?.remove('is-huff-row-active');
      }
    };

    const highlight = symbol => {
      const sym = symbol === null || symbol === undefined ? '' : String(symbol);
      if (!sym) { clear(); return; }
      if (currentSym === sym) return;
      currentSym = sym;

      const svg = getSvg();
      if (svg) {
        svg.classList?.add('is-huff-highlighting');
        if (svg.dataset) svg.dataset.activeSymbol = sym;
      }

      for (const el of getTagged()) {
        const match = hasSymbol(el, sym);
        el.classList?.toggle('is-huff-active', match);
        el.classList?.toggle('is-huff-dim', !match);
        if (el.style) {
          el.style.opacity = match ? '1' : '0.24';
          if (el.classList?.contains('qm-huff-edge')) {
            el.style.stroke = match ? KYOTO.accent : '';
            el.style.strokeWidth = match ? '2.6' : '';
          }
        }
      }
      for (const row of getRows()) {
        const rSym = row.getAttribute?.('data-huff-symbol') ?? row.getAttribute?.('data-symbol');
        row.classList?.toggle('is-huff-row-active', rSym === sym);
      }
    };

    const onEnter = evt => {
      const target = evt?.target?.closest?.('[data-huff-symbol], [data-symbol]');
      if (!target || (typeof wrapEl.contains === 'function' && !wrapEl.contains(target))) {
        if (currentSym !== null) clear();
        return;
      }
      const sym = target.getAttribute('data-huff-symbol') ?? target.getAttribute('data-symbol');
      if (sym) highlight(sym);
    };

    const onLeave = () => clear();

    const onFocusOut = evt => {
      const next = evt?.relatedTarget;
      if (!next || (typeof wrapEl.contains === 'function' && !wrapEl.contains(next))) clear();
    };

    wrapEl.addEventListener('mouseover', onEnter);
    wrapEl.addEventListener('focusin', onEnter);
    wrapEl.addEventListener('mouseleave', onLeave);
    wrapEl.addEventListener('focusout', onFocusOut);

    const destroy = () => {
      clear();
      wrapEl.removeEventListener('mouseover', onEnter);
      wrapEl.removeEventListener('focusin', onEnter);
      wrapEl.removeEventListener('mouseleave', onLeave);
      wrapEl.removeEventListener('focusout', onFocusOut);
    };

    return { highlight, clear, destroy };
  }

  /* =========================================================================
     3. PHÉP CHIA ĐA THỨC CRC MOD-2 CĂN CỘT MONOSPACE
     ========================================================================= */
  function renderCRCDivisionHTML(crcResult, optionalGen) {
    let crc = crcResult;
    if (typeof crcResult === 'string' && verifier()) {
      crc = verifier().computeCRC(crcResult, optionalGen || '1011');
    }
    if (!crc || !crc.dataBits || !crc.generatorBits) {
      return '<div class="qm-crc-div qm-crc-empty">Nhập chuỗi bit dữ liệu và đa thức sinh hợp lệ (bắt đầu bằng 1, độ dài tối thiểu 2 bit).</div>';
    }

    const padded = crc.dataBits + '0'.repeat(crc.degree || 0);
    const totalW = padded.length;
    const gLen = crc.generatorBits.length;
    const rows = [];

    rows.push(`<div class="qm-crc-line qm-crc-dividend"><span class="qm-crc-lbl">Bị chia</span><code>${escHtml(crc.dataBits)}<span class="qm-crc-pad">${escHtml('0'.repeat(crc.degree || 0))}</span></code><span class="qm-crc-note">/ ${escHtml(crc.generatorBits)} (bậc ${crc.degree})</span></div>`);

    for (const step of (crc.steps || [])) {
      const padLeft = ' '.repeat(step.pos);
      const padRight = ' '.repeat(Math.max(0, totalW - step.pos - gLen));
      rows.push(`<div class="qm-crc-line qm-crc-window"><span class="qm-crc-lbl">Bước @${step.pos}</span><code>${padLeft}${escHtml(step.window)}${padRight}</code></div>`);
      rows.push(`<div class="qm-crc-line qm-crc-gen"><span class="qm-crc-lbl">XOR G</span><code>${padLeft}<span class="qm-crc-gen-bits">${escHtml(step.generator)}</span>${padRight}</code></div>`);
      rows.push(`<div class="qm-crc-line qm-crc-bar"><span class="qm-crc-lbl"></span><code>${padLeft}${'-'.repeat(gLen)}${padRight}</code></div>`);
      rows.push(`<div class="qm-crc-line qm-crc-res"><span class="qm-crc-lbl">Kết quả</span><code>${padLeft}${escHtml(step.result)}${padRight}</code></div>`);
    }

    const remPad = ' '.repeat(Math.max(0, totalW - (crc.remainder || '').length));
    rows.push(`<div class="qm-crc-line qm-crc-rem"><span class="qm-crc-lbl">Phần dư</span><code>${remPad}<span class="qm-crc-rem-bits">${escHtml(crc.remainder || '0')}</span></code></div>`);

    const statusText = crc.valid
      ? 'Đầu vào chia hết cho đa thức sinh (syndrome = 0, khung hợp lệ)'
      : `Khung truyền gửi đi: ${crc.transmitted} (phần dư ${crc.remainder})`;

    return (
      `<div class="qm-crc-div" data-degree="${crc.degree}">` +
      `<div class="qm-crc-summary">` +
      `<span class="qm-crc-chip">Dữ liệu: <code>${escHtml(crc.dataBits)}</code></span>` +
      `<span class="qm-crc-chip">Đa thức sinh: <code>${escHtml(crc.generatorBits)}</code></span>` +
      `<span class="qm-crc-chip qm-crc-chip-rem">Phần dư CRC: <code>${escHtml(crc.remainder)}</code></span>` +
      `<span class="qm-crc-chip qm-crc-chip-tx">Khung truyền: <code>${escHtml(crc.transmitted)}</code></span>` +
      `</div>` +
      `<div class="qm-crc-steps">${rows.join('')}</div>` +
      `<div class="qm-crc-foot">${escHtml(statusText)}</div>` +
      `</div>`
    );
  }

  /* =========================================================================
     4. BÀN PHÍM CHỌN MỨC SÓNG NGƯỢC (Interactive Waveform Pad HTML)
     ========================================================================= */
  function renderWaveformPadHTML(levels = [], scheme = 'manchester') {
    const sch = String(scheme || 'manchester').toLowerCase();
    const halfBitSchemes = new Set(['manchester', 'rz', 'diff_manchester']);
    const isHalf = halfBitSchemes.has(sch);

    // Chuẩn hóa levels thành mảng [[first, second], ...]
    const pairs = [];
    if (Array.isArray(levels) && levels.length) {
      const first = levels[0];
      if (first && typeof first === 'object' && !Array.isArray(first) && 'first' in first) {
        for (const c of levels) pairs.push([Number(c.first) || 0, Number('second' in c ? c.second : c.first) || 0]);
      } else if (Array.isArray(first)) {
        for (const p of levels) pairs.push([Number(p[0]) || 0, Number(p.length > 1 ? p[1] : p[0]) || 0]);
      } else if (isHalf) {
        for (let i = 0; i < levels.length; i += 2) {
          const a = Number(levels[i]) || 0;
          const b = i + 1 < levels.length ? (Number(levels[i + 1]) || 0) : 0;
          pairs.push([a, b]);
        }
      } else {
        for (const v of levels) { const n = Number(v) || 0; pairs.push([n, n]); }
      }
    } else {
      for (let i = 0; i < 8; i++) pairs.push([0, 0]);
    }

    const V = verifier();
    const decoded = V ? V.decodeLineCode(pairs.map(([a, b]) => ({ first: a, second: b })), sch) : { bits: '', warnings: [] };

    const levelRows = [
      { val: 1, label: '+V' },
      { val: 0, label: '0' },
      { val: -1, label: '-V' }
    ];

    const colsHtml = pairs.map(([a, b], idx) => {
      const halves = isHalf ? [a, b] : [a];
      const halfCols = halves.map((curVal, half) => {
        const btns = levelRows.map(r => {
          const active = curVal === r.val;
          return (
            `<button type="button" class="qm-pad-cell${active ? ' is-active' : ''}" ` +
            `data-pad-idx="${idx}" data-pad-half="${half}" data-pad-level="${r.val}" ` +
            `aria-pressed="${active ? 'true' : 'false'}" ` +
            `aria-label="Bit ${idx + 1}${isHalf ? ` nửa ${half + 1}` : ''}: mức ${r.label}">${r.label}</button>`
          );
        }).join('');
        return `<div class="qm-pad-half" data-pad-half="${half}">${btns}</div>`;
      }).join('');

      const bitChar = decoded.bits[idx] || '?';
      return (
        `<div class="qm-pad-col" data-pad-idx="${idx}">` +
        `<div class="qm-pad-head">B${idx + 1}: <strong>${escHtml(bitChar)}</strong></div>` +
        `<div class="qm-pad-halves${isHalf ? ' is-split' : ''}">${halfCols}</div>` +
        `</div>`
      );
    }).join('');

    const warnHtml = decoded.warnings?.length
      ? `<div class="qm-pad-warns">${decoded.warnings.map(w => `<div class="qm-pad-warn">${escHtml(w)}</div>`).join('')}</div>`
      : '';

    return (
      `<div class="qm-wave-pad" data-scheme="${escHtml(sch)}" data-half-bit="${isHalf ? 'true' : 'false'}">` +
      `<div class="qm-pad-grid">${colsHtml}</div>` +
      `<div class="qm-pad-result">Chuỗi bit giải mã (${escHtml(sch)}): <code>${escHtml(decoded.bits)}</code></div>` +
      warnHtml +
      `</div>`
    );
  }

  /* =========================================================================
     5. MÔ PHỎNG LẤY MẪU & LƯỢNG TỬ HÓA PCM (Kèm cảnh báo Aliasing)
     ========================================================================= */
  function renderSamplingQuantizationSVG({ freqHz = 2, sampleRateHz = 10, bits = 3, durationSec = 1 } = {}) {
    const f = Math.max(0.1, Number(freqHz) || 2);
    const fs = Math.max(0.5, Number(sampleRateHz) || 10);
    const nBits = Math.max(1, Math.min(8, Math.round(Number(bits) || 3)));
    const dur = Math.max(0.1, Number(durationSec) || 1);
    const levels = 1 << nBits;
    const isAliased = fs < 2 * f;

    const width = 560, height = 220;
    const padL = 44, padR = 18, padT = 36, padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const midY = padT + plotH / 2;
    const ampY = plotH / 2 - 8;
    const xOf = t => padL + (t / dur) * plotW;
    const yOf = v => midY - v * ampY;

    const parts = [];
    if (isAliased) {
      parts.push(
        '<defs><pattern id="qm-alias-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
        `<line x1="0" y1="0" x2="0" y2="8" stroke="${KYOTO.vermilionHatch}" stroke-width="2"/>` +
        '</pattern></defs>'
      );
    }
    // Nền & lưới mức lượng tử
    parts.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" rx="4" fill="${KYOTO.surface}" stroke="${KYOTO.grid}" stroke-width="1"/>`);
    if (isAliased) {
      parts.push(`<rect class="qm-alias-band" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" rx="4" fill="url(#qm-alias-hatch)" pointer-events="none"/>`);
    }
    const gridSteps = Math.min(levels, 16);
    for (let i = 0; i <= gridSteps; i++) {
      const v = -1 + (2 * i) / gridSteps;
      const y = yOf(v);
      parts.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="${KYOTO.grid}" stroke-width="0.8" opacity="0.7"/>`);
    }
    parts.push(`<line x1="${padL}" y1="${midY}" x2="${width - padR}" y2="${midY}" stroke="${KYOTO.axis}" stroke-dasharray="4 3" stroke-width="1"/>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(1) + 3}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">+1</text>`);
    parts.push(`<text x="${padL - 6}" y="${midY + 3}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">0</text>`);
    parts.push(`<text x="${padL - 6}" y="${yOf(-1) + 3}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">-1</text>`);

    // Sóng sin liên tục gốc
    const sinePts = [];
    const N_SINE = 220;
    for (let i = 0; i <= N_SINE; i++) {
      const t = (i / N_SINE) * dur;
      const v = Math.sin(2 * Math.PI * f * t);
      sinePts.push(`${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`);
    }
    parts.push(`<polyline class="qm-pcm-sine" points="${sinePts.join(' ')}" fill="none" stroke="${KYOTO.ink}" stroke-width="1.9" opacity="0.9"/>`);

    // Lấy mẫu & lượng tử hóa đều trên [-1, 1]
    const dt = 1 / fs;
    const sampleCount = Math.min(120, Math.floor(dur * fs + 1e-9) + 1);
    const quantize = v => {
      const idx = Math.max(0, Math.min(levels - 1, Math.round(((v + 1) / 2) * (levels - 1))));
      return -1 + (2 * idx) / (levels - 1);
    };

    const sampleCol = isAliased ? KYOTO.vermilion : KYOTO.matcha;
    const stairCmds = [];
    const stems = [];
    const aliasPts = [];
    for (let k = 0; k < sampleCount; k++) {
      const t = Math.min(dur, k * dt);
      const tNext = Math.min(dur, (k + 1) * dt);
      const exact = Math.sin(2 * Math.PI * f * t);
      const qv = quantize(exact);
      const x = xOf(t), xNext = xOf(tNext);
      const yExact = yOf(exact), yQ = yOf(qv);

      stems.push(`<line class="qm-pcm-stem" x1="${x.toFixed(1)}" y1="${midY}" x2="${x.toFixed(1)}" y2="${yExact.toFixed(1)}" stroke="${sampleCol}" stroke-width="1.15" opacity="0.75"/>`);
      stems.push(`<circle class="qm-pcm-dot" cx="${x.toFixed(1)}" cy="${yExact.toFixed(1)}" r="2.8" fill="${sampleCol}"/>`);
      if (isAliased) aliasPts.push(`${x.toFixed(1)},${yExact.toFixed(1)}`);

      if (k === 0) stairCmds.push(`M ${x.toFixed(1)} ${yQ.toFixed(1)}`);
      else stairCmds.push(`L ${x.toFixed(1)} ${yQ.toFixed(1)}`);
      stairCmds.push(`L ${xNext.toFixed(1)} ${yQ.toFixed(1)}`);
    }
    if (isAliased && aliasPts.length >= 2) {
      parts.push(`<polyline class="qm-alias-curve" points="${aliasPts.join(' ')}" fill="none" stroke="${KYOTO.vermilion}" stroke-dasharray="5 3" stroke-width="1.5" opacity="0.88"/>`);
    }
    parts.push(`<path class="qm-pcm-quant" d="${stairCmds.join(' ')}" fill="none" stroke="${KYOTO.ochre}" stroke-width="2" stroke-linejoin="miter"/>`);
    parts.push(...stems);

    // Tiêu đề & cảnh báo Aliasing
    const statusBanner = isAliased
      ? `Cảnh báo Aliasing: fs = ${fmtFreq(fs)} < 2*fmax (${fmtFreq(2 * f)})`
      : `Đạt chuẩn Nyquist: fs = ${fmtFreq(fs)} >= 2*fmax (${fmtFreq(2 * f)}) | ${levels} mức (${nBits} bit)`;
    const bannerColor = isAliased ? KYOTO.vermilion : KYOTO.matcha;
    const bannerBg = isAliased ? KYOTO.vermilionSoft : KYOTO.matchaSoft;
    parts.push(`<rect x="${padL}" y="6" width="${plotW}" height="22" rx="5" fill="${bannerBg}" stroke="${bannerColor}" stroke-width="1"/>`);
    parts.push(`<text x="${padL + 10}" y="20" font-size="11" font-weight="700" fill="${bannerColor}">${escHtml(statusBanner)}</text>`);

    // Chú giải dưới trục thời gian
    parts.push(`<text x="${padL}" y="${height - 10}" font-size="10" fill="${KYOTO.ink}">Sóng sin gốc (${fmtFreq(f)})</text>`);
    parts.push(`<text x="${padL + 145}" y="${height - 10}" font-size="10" fill="${sampleCol}">Mẫu (${sampleCount} điểm)</text>`);
    parts.push(`<text x="${padL + 265}" y="${height - 10}" font-size="10" fill="${KYOTO.ochre}">Bậc thang lượng tử (${nBits} bit)</text>`);
    parts.push(`<text x="${width - padR}" y="${height - 10}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">T = ${fmtNum(dur, 2)} s</text>`);

    return `<svg class="qm-lab-svg qm-sampling-svg" data-aliasing="${isAliased ? 'true' : 'false'}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escHtml(statusBanner)}">${parts.join('')}</svg>`;
  }

  /* =========================================================================
     6. BIỂU ĐỒ KHÔNG GIAN - THỜI GIAN TRUYỀN GÓI TIN (Simplex / Half / Full Duplex)
     ========================================================================= */
  function renderPacketTimelineSVG({
    mode = 'full_duplex',
    packetsA = 11,
    packetsB = 8,
    startFrom = 'A',
    packetBytes = 300,
    bitrateBps = 33600,
    processMs = 2,
    distanceM = 1000,
    animate = false
  } = {}, opts = {}) {
    const animated = Boolean(animate || opts?.animate);
    const m = String(mode || 'full_duplex').toLowerCase();
    const nA = Math.max(0, Math.round(Number(packetsA) || 0));
    const nB = Math.max(0, Math.round(Number(packetsB) || 0));
    const pBytes = Math.max(1, Number(packetBytes) || 300);
    const bps = Math.max(1, Number(bitrateBps) || 33600);
    const txl = Math.max(0, Number(processMs) || 0);
    const dist = Math.max(0, Number(distanceM ?? 1000));
    const firstDir = String(startFrom || 'A').toUpperCase() === 'B' ? 'B' : 'A';

    const txPerPkgMs = ((pBytes * 8) / bps) * 1000;
    const propMs = (dist / 2e8) * 1000;
    const calcDir = count => (count > 0 ? count * txPerPkgMs + propMs + count * txl : 0);

    const timeA = calcDir(nA);
    const timeB = calcDir(nB);

    const flows = [];
    let turns = 0;
    let totalMs = 0;
    let modeLabel = '';

    if (m === 'simplex') {
      modeLabel = 'Đơn công (Simplex)';
      const useB = firstDir === 'B';
      const dur = useB ? timeB : timeA;
      const cnt = useB ? nB : nA;
      turns = cnt > 0 ? 1 : 0;
      totalMs = dur;
      if (cnt > 0) {
        flows.push({ from: useB ? 'B' : 'A', to: useB ? 'A' : 'B', count: cnt, startMs: 0, endMs: dur });
      }
    } else if (m === 'half_duplex') {
      modeLabel = 'Bán song công (Half-duplex)';
      const order = firstDir === 'B'
        ? [{ from: 'B', to: 'A', count: nB, dur: timeB }, { from: 'A', to: 'B', count: nA, dur: timeA }]
        : [{ from: 'A', to: 'B', count: nA, dur: timeA }, { from: 'B', to: 'A', count: nB, dur: timeB }];
      let cursor = 0;
      for (const leg of order) {
        if (leg.count <= 0) continue;
        flows.push({ from: leg.from, to: leg.to, count: leg.count, startMs: cursor, endMs: cursor + leg.dur });
        cursor += leg.dur;
        turns++;
      }
      totalMs = cursor;
    } else {
      modeLabel = 'Song công toàn phần (Full-duplex)';
      if (nA > 0) flows.push({ from: 'A', to: 'B', count: nA, startMs: 0, endMs: timeA });
      if (nB > 0) flows.push({ from: 'B', to: 'A', count: nB, startMs: 0, endMs: timeB });
      turns = flows.length > 0 ? 1 : 0;
      totalMs = Math.max(timeA, timeB);
    }

    const width = 520, height = 250;
    const xA = 100, xB = 420;
    const yTop = 44, yBot = 206;
    const scaleT = totalMs > 0 ? (yBot - yTop) / totalMs : 1;
    const yAt = t => yTop + t * scaleT;

    const parts = [];
    parts.push(`<defs><marker id="qm-arrow-ab" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${KYOTO.accent}"/></marker><marker id="qm-arrow-ba" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${KYOTO.ochre}"/></marker></defs>`);
    parts.push(`<text x="${width / 2}" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="${KYOTO.ink}">${escHtml(modeLabel)}: Tổng ${fmtNum(totalMs, 2)} ms</text>`);

    // Trục thời gian Trạm A và Trạm B
    parts.push(`<rect x="${xA - 36}" y="28" width="72" height="22" rx="6" fill="${KYOTO.badgeBg}"/><text x="${xA}" y="43" text-anchor="middle" font-size="11" font-weight="700" fill="${KYOTO.badgeFg}">Trạm A</text>`);
    parts.push(`<rect x="${xB - 36}" y="28" width="72" height="22" rx="6" fill="${KYOTO.badgeBg}"/><text x="${xB}" y="43" text-anchor="middle" font-size="11" font-weight="700" fill="${KYOTO.badgeFg}">Trạm B</text>`);
    parts.push(`<line x1="${xA}" y1="50" x2="${xA}" y2="${yBot + 10}" stroke="${KYOTO.ink}" stroke-width="2"/>`);
    parts.push(`<line x1="${xB}" y1="50" x2="${xB}" y2="${yBot + 10}" stroke="${KYOTO.ink}" stroke-width="2"/>`);

    // Vẽ dải truyền gói tin
    for (const fl of flows) {
      const isAB = fl.from === 'A';
      const x1 = isAB ? xA + 4 : xB - 4;
      const x2 = isAB ? xB - 4 : xA + 4;
      const y1 = yAt(fl.startMs);
      const y2 = yAt(fl.endMs);
      const slope = Math.min(18, Math.max(6, (y2 - y1) * 0.16));
      const color = isAB ? KYOTO.accent : KYOTO.ochre;
      const fill = isAB ? KYOTO.accentSoft : KYOTO.ochreSoft;
      const marker = isAB ? 'url(#qm-arrow-ab)' : 'url(#qm-arrow-ba)';

      const poly = `${x1},${y1.toFixed(1)} ${x2},${(y1 + slope).toFixed(1)} ${x2},${y2.toFixed(1)} ${x1},${Math.max(y1, y2 - slope).toFixed(1)}`;
      parts.push(`<polygon points="${poly}" fill="${fill}" stroke="${color}" stroke-width="1.2"/>`);
      parts.push(`<line x1="${x1}" y1="${y1.toFixed(1)}" x2="${x2}" y2="${(y1 + slope).toFixed(1)}" stroke="${color}" stroke-width="1.8" marker-end="${marker}"/>`);
      const labelY = (y1 + y2) / 2 + 4;
      const durLeg = fl.endMs - fl.startMs;
      parts.push(`<text x="${(xA + xB) / 2}" y="${labelY.toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${color}">${fl.from} -> ${fl.to}: ${fl.count} gói (${fmtNum(durLeg, 2)} ms)</text>`);
      parts.push(`<text x="${isAB ? xA - 8 : xB + 8}" y="${y2.toFixed(1)}" text-anchor="${isAB ? 'end' : 'start'}" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">${fmtNum(fl.endMs, 1)} ms</text>`);

      // Chỉ chạy hoạt ảnh chấm gói tin khi người dùng bật "Chạy mô phỏng" (0 CPU/RAM khi tạm dừng)
      if (animated && totalMs > 0) {
        const dotCount = Math.min(3, Math.max(1, fl.count));
        const legSpanY = Math.max(4, (y2 - y1) - slope);
        const legDurSec = Math.max(0.7, (durLeg / totalMs) * 2.2);
        const startOffsetSec = (fl.startMs / totalMs) * 2.2;
        for (let d = 0; d < dotCount; d++) {
          const frac = dotCount === 1 ? 0.5 : (d + 0.5) / dotCount;
          const yStart = y1 + frac * legSpanY;
          const yEnd = yStart + slope;
          const beginSec = startOffsetSec + (d * (legDurSec / dotCount));
          const motionPath = `M ${x1} ${yStart.toFixed(1)} L ${x2} ${yEnd.toFixed(1)}`;
          parts.push(
            `<circle class="qm-packet-pulse" data-dir="${fl.from}-${fl.to}" r="4" fill="${color}" stroke="${KYOTO.surface}" stroke-width="1.2">` +
            `<animateMotion dur="${legDurSec.toFixed(2)}s" begin="${beginSec.toFixed(2)}s" repeatCount="indefinite" path="${motionPath}"/>` +
            `</circle>`
          );
        }
      }
    }

    parts.push(`<text x="${xA - 8}" y="${yTop + 4}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">0 ms</text>`);
    const summary = `${modeLabel} | A->B: ${nA} gói (${fmtNum(timeA, 2)} ms) | B->A: ${nB} gói (${fmtNum(timeB, 2)} ms) | Tổng: ${fmtNum(totalMs, 3)} ms (${turns} lượt)`;
    parts.push(`<text x="${width / 2}" y="${height - 10}" text-anchor="middle" font-size="10" fill="${KYOTO.label}">${escHtml(`${pBytes} B/gói, ${bps} b/s, T_xl=${txl} ms, S=${dist} m`)}</text>`);

    const svg = `<svg class="qm-lab-svg qm-packet-svg${animated ? ' is-animated' : ''}" data-mode="${escHtml(m)}" data-animated="${animated ? 'true' : 'false'}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escHtml(summary)}">${parts.join('')}</svg>`;
    return {
      svg,
      turns,
      totalMs: Math.round(totalMs * 1000) / 1000,
      summary,
      animated
    };
  }

  /* =========================================================================
     7. KHUNG TRUYỀN KHÔNG ĐỒNG BỘ (Start | Data | Parity | Stop)
     ========================================================================= */
  function renderAsyncFrameSVG({
    dataBits = 8,
    parityBits = 0,
    stopBits = 1,
    startBits = 1,
    chars = 1,
    bitrateBps = 9600
  } = {}) {
    const sb = Math.max(0, Number(startBits) || 0);
    const db = Math.max(1, Math.min(16, Math.round(Number(dataBits) || 8)));
    const pb = Math.max(0, Math.min(2, Math.round(Number(parityBits) || 0)));
    const eb = Math.max(0, Number(stopBits) || 0);
    const chCount = Math.max(1, Math.round(Number(chars) || 1));
    const bps = Math.max(1, Number(bitrateBps) || 9600);

    const bitsPerChar = sb + db + pb + eb;
    const totalBits = bitsPerChar * chCount;
    const durationSec = totalBits / bps;
    const effPct = bitsPerChar > 0 ? (db / bitsPerChar) * 100 : 0;

    const segments = [];
    for (let i = 0; i < Math.ceil(sb); i++) {
      segments.push({ label: sb > 1 ? `S${i}` : 'Start', sub: '0', units: Math.min(1, sb - i), fill: KYOTO.accentSoft, stroke: KYOTO.accent, color: KYOTO.accent });
    }
    for (let i = 0; i < db; i++) {
      segments.push({ label: `D${i}`, sub: 'data', units: 1, fill: KYOTO.subtle, stroke: KYOTO.ink, color: KYOTO.ink });
    }
    for (let i = 0; i < pb; i++) {
      segments.push({ label: pb > 1 ? `P${i}` : 'Parity', sub: 'P', units: 1, fill: KYOTO.ochreSoft, stroke: KYOTO.ochre, color: KYOTO.ochre });
    }
    let remStop = eb;
    let stopIdx = 0;
    while (remStop > 1e-6) {
      const u = Math.min(1, remStop);
      segments.push({ label: eb > 1 ? `Stop ${stopIdx + 1}` : 'Stop', sub: '1', units: u, fill: KYOTO.matchaSoft, stroke: KYOTO.matcha, color: KYOTO.matcha });
      remStop -= u;
      stopIdx++;
    }

    const unitW = 42;
    const padL = 16, padR = 16, padT = 30, boxH = 48;
    const totalUnits = segments.reduce((s, x) => s + x.units, 0);
    const width = Math.max(320, Math.round(padL + totalUnits * unitW + padR));
    const height = 114;

    const parts = [];
    parts.push(`<text x="${padL}" y="19" font-size="11.5" font-weight="700" fill="${KYOTO.ink}">Khung truyền không đồng bộ: ${fmtNum(bitsPerChar, 1)} bit/ký tự (Hiệu suất ${fmtNum(effPct, 2)}%)</text>`);

    let x = padL;
    for (const seg of segments) {
      const w = seg.units * unitW;
      parts.push(`<rect x="${x.toFixed(1)}" y="${padT}" width="${(w - 2).toFixed(1)}" height="${boxH}" rx="5" fill="${seg.fill}" stroke="${seg.stroke}" stroke-width="1.4"/>`);
      parts.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="${padT + 22}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="ui-monospace,monospace" fill="${seg.color}">${escHtml(seg.label)}</text>`);
      parts.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="${padT + 38}" text-anchor="middle" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">${escHtml(seg.sub)}</text>`);
      x += w;
    }

    const foot = `${chCount} ký tự = ${fmtNum(totalBits, 1)} bit | Tốc độ ${bps} bps -> Thời gian ${fmtNum(durationSec * 1000, 3)} ms (${fmtNum(durationSec, 5)} s)`;
    parts.push(`<text x="${padL}" y="${height - 12}" font-size="10" font-family="ui-monospace,monospace" fill="${KYOTO.label}">${escHtml(foot)}</text>`);

    const svg = `<svg class="qm-lab-svg qm-async-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escHtml(foot)}">${parts.join('')}</svg>`;
    return {
      svg,
      bitsPerChar,
      totalBits,
      durationSec
    };
  }

  /* =========================================================================
     8. MÃ HÓA NÉN KHÔNG MẤT DỮ LIỆU: RLE & LZW (Kèm bảng từ điển & tỷ lệ nén)
     ========================================================================= */
  function encodeRLE(input) {
    const str = String(input ?? '');
    if (!str.length) {
      return { input: '', encoded: '', runs: [], steps: [], originalLength: 0, encodedLength: 0, compressionRatio: 1 };
    }
    const runs = [];
    const steps = [];
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      let count = 1;
      while (i + count < str.length && str[i + count] === ch) count++;
      const token = `${count}${ch}`;
      runs.push({ char: ch, count, token });
      steps.push({ step: runs.length, start: i, char: ch, count, token });
      i += count;
    }
    const encoded = runs.map(r => r.token).join('');
    const originalLength = str.length;
    const encodedLength = encoded.length;
    const compressionRatio = encodedLength > 0 ? originalLength / encodedLength : 1;
    return {
      input: str,
      encoded,
      runs,
      steps,
      originalLength,
      encodedLength,
      compressionRatio
    };
  }

  function encodeLZW(input) {
    const str = String(input ?? '');
    if (!str.length) {
      return { input: '', codes: [], dictionary: [], steps: [], originalBits: 0, encodedBits: 0, compressionRatio: 1 };
    }

    // Khởi tạo từ điển ban đầu từ tập ký tự phân biệt theo thứ tự mã ký tự
    const uniqueChars = [...new Set([...str])].sort();
    const dict = new Map();
    const dictionary = [];
    for (let i = 0; i < uniqueChars.length; i++) {
      dict.set(uniqueChars[i], i);
      dictionary.push({ code: i, phrase: uniqueChars[i], isInitial: true });
    }
    let nextCode = uniqueChars.length;

    const codes = [];
    const steps = [];
    let w = str[0];
    let stepNo = 1;

    for (let i = 1; i < str.length; i++) {
      const c = str[i];
      const wc = w + c;
      if (dict.has(wc)) {
        steps.push({ step: stepNo++, current: w, next: c, combined: wc, outputCode: null, addedCode: null, addedPhrase: null });
        w = wc;
      } else {
        const outCode = dict.get(w);
        codes.push(outCode);
        dict.set(wc, nextCode);
        dictionary.push({ code: nextCode, phrase: wc, isInitial: false });
        steps.push({ step: stepNo++, current: w, next: c, combined: wc, outputCode: outCode, addedCode: nextCode, addedPhrase: wc });
        nextCode++;
        w = c;
      }
    }
    const lastCode = dict.get(w);
    codes.push(lastCode);
    steps.push({ step: stepNo++, current: w, next: '', combined: w, outputCode: lastCode, addedCode: null, addedPhrase: null });

    const codeBits = Math.max(1, Math.ceil(Math.log2(Math.max(2, dictionary.length))));
    const originalBits = str.length * 8;
    const encodedBits = codes.length * codeBits;
    const compressionRatio = encodedBits > 0 ? originalBits / encodedBits : 1;

    return {
      input: str,
      codes,
      dictionary,
      steps,
      originalBits,
      encodedBits,
      compressionRatio
    };
  }

  /* =========================================================================
     9. MÃ HAMMING (Chèn P1, P2, P4, P8, giả lập lỗi 1 bit, tính Syndrome & Bit-strip HTML)
     ========================================================================= */
  function computeHammingCode(rawDataBits, flipPos = null) {
    const dataBits = String(rawDataBits || '').replace(/[^01]/g, '').slice(0, 64);
    if (!dataBits) {
      return {
        dataBits: '',
        encoded: '',
        received: '',
        corrected: '',
        parityCount: 0,
        parityBits: [],
        flipPos: null,
        syndromeBits: '',
        syndromeValue: 0,
        errorPos: 0,
        html: '<div class="qm-ham-strip qm-ham-empty">Nhập chuỗi bit dữ liệu (gồm 0 và 1).</div>'
      };
    }

    const m = dataBits.length;
    let r = 1;
    while ((1 << r) < m + r + 1) r++;
    const n = m + r;

    const isPow2 = x => x > 0 && (x & (x - 1)) === 0;
    const code = new Uint8Array(n + 1); // 1-based
    const labels = new Array(n + 1);
    let dIdx = 0;
    for (let pos = 1; pos <= n; pos++) {
      if (isPow2(pos)) {
        labels[pos] = `P${pos}`;
        code[pos] = 0;
      } else {
        code[pos] = Number(dataBits[dIdx]);
        dIdx++;
        labels[pos] = `D${dIdx}`;
      }
    }

    // Tính các bit chẵn lẻ P1, P2, P4, P8... (chẵn / even parity)
    const parityBits = [];
    for (let k = 0; k < r; k++) {
      const pPos = 1 << k;
      let xorVal = 0;
      const covers = [];
      for (let pos = 1; pos <= n; pos++) {
        if ((pos & pPos) !== 0) {
          covers.push(pos);
          if (pos !== pPos) xorVal ^= code[pos];
        }
      }
      code[pPos] = xorVal;
      parityBits.push({ pos: pPos, label: `P${pPos}`, bit: xorVal, covers });
    }

    const encoded = Array.from(code.slice(1)).join('');
    const rx = Uint8Array.from(code);
    const parsedFlip = Number(flipPos);
    const appliedFlip = Number.isInteger(parsedFlip) && parsedFlip >= 1 && parsedFlip <= n ? parsedFlip : null;
    if (appliedFlip !== null) {
      rx[appliedFlip] ^= 1;
    }
    const received = Array.from(rx.slice(1)).join('');

    // Tính Syndrome trên chuỗi nhận
    let syndromeValue = 0;
    const synArr = [];
    for (let k = 0; k < r; k++) {
      const pPos = 1 << k;
      let sBit = 0;
      for (let pos = 1; pos <= n; pos++) {
        if ((pos & pPos) !== 0) sBit ^= rx[pos];
      }
      synArr.unshift(sBit);
      if (sBit) syndromeValue += pPos;
    }
    const syndromeBits = synArr.join('');

    const fixed = Uint8Array.from(rx);
    if (syndromeValue >= 1 && syndromeValue <= n) {
      fixed[syndromeValue] ^= 1;
    }
    const corrected = Array.from(fixed.slice(1)).join('');

    const cellsHtml = [];
    for (let pos = 1; pos <= n; pos++) {
      const pFlag = isPow2(pos);
      const isErr = syndromeValue === pos;
      const cls = ['qm-ham-cell', pFlag ? 'is-parity' : 'is-data', isErr ? 'is-error' : ''].filter(Boolean).join(' ');
      cellsHtml.push(
        `<div class="${cls}" data-ham-pos="${pos}">` +
        `<span class="qm-ham-pos">${pos}</span>` +
        `<span class="qm-ham-lbl">${escHtml(labels[pos])}</span>` +
        `<strong class="qm-ham-bit">${rx[pos]}</strong>` +
        `</div>`
      );
    }

    const statusLine = syndromeValue === 0
      ? `Syndrome = ${syndromeBits} (0): Không phát hiện lỗi bit`
      : `Syndrome = ${syndromeBits} (vị trí ${syndromeValue} - ${labels[syndromeValue] || ''}): Phát hiện và sửa lỗi bit tại vị trí ${syndromeValue}`;

    const html = (
      `<div class="qm-ham-wrap" data-error-pos="${syndromeValue}">` +
      `<div class="qm-ham-strip">${cellsHtml.join('')}</div>` +
      `<div class="qm-ham-meta">` +
      `<span>Mã phát: <code>${escHtml(encoded)}</code></span>` +
      `<span>Mã nhận: <code>${escHtml(received)}</code></span>` +
      `<span>Sau sửa: <code>${escHtml(corrected)}</code></span>` +
      `</div>` +
      `<div class="qm-ham-status">${escHtml(statusLine)}</div>` +
      `</div>`
    );

    return {
      dataBits,
      encoded,
      received,
      corrected,
      parityCount: r,
      parityBits,
      flipPos: appliedFlip,
      syndromeBits,
      syndromeValue,
      errorPos: syndromeValue,
      html
    };
  }

  /* =========================================================================
     10. MÔ PHỎNG MÀU CHROMA SUBSAMPLING, DCT ZIG-ZAG & BỘ LỌC TẦN SỐ
     ========================================================================= */
  function renderColorSubsamplingSVG(mode = '4:2:0') {
    const m = ['4:4:4', '4:2:2', '4:2:0'].includes(mode) ? mode : '4:2:0';
    const width = 460, height = 160;
    const cell = 28;
    const y0 = 44;

    const drawGrid = (xStart, title, sampleCols, sampleRows, accent, softFill) => {
      const g = [];
      g.push(`<text x="${xStart + cell * 2}" y="${y0 - 10}" text-anchor="middle" font-size="11" font-weight="700" fill="${KYOTO.ink}">${escHtml(title)}</text>`);
      const blockW = (4 / sampleCols) * cell;
      const blockH = (2 / sampleRows) * cell;
      let idx = 0;
      for (let r = 0; r < sampleRows; r++) {
        for (let c = 0; c < sampleCols; c++) {
          const bx = xStart + c * blockW;
          const by = y0 + r * blockH;
          const op = (idx % 2 === 0 ? 0.22 : 0.12).toFixed(2);
          g.push(`<rect x="${bx}" y="${by}" width="${blockW}" height="${blockH}" fill="${softFill}" fill-opacity="${op}" stroke="${accent}" stroke-width="1.4"/>`);
          g.push(`<circle cx="${bx + blockW / 2}" cy="${by + blockH / 2}" r="4" fill="${accent}"/>`);
          idx++;
        }
      }
      // Đường chia 4x2 điểm ảnh gốc
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 4; c++) {
          g.push(`<rect x="${xStart + c * cell}" y="${y0 + r * cell}" width="${cell}" height="${cell}" fill="none" stroke="${KYOTO.axis}" stroke-dasharray="2 2" stroke-width="0.8"/>`);
        }
      }
      return g.join('');
    };

    const chromaCols = m === '4:4:4' ? 4 : 2;
    const chromaRows = m === '4:2:0' ? 1 : 2;
    const ratioLabel = m === '4:4:4' ? '100% băng thông gốc (không giảm mẫu sắc độ)'
      : m === '4:2:2' ? '66.7% băng thông (giảm 50% mẫu sắc độ theo chiều ngang)'
      : '50% băng thông (giảm 75% mẫu sắc độ ngang và dọc)';

    const parts = [
      `<text x="${width / 2}" y="18" text-anchor="middle" font-size="12" font-weight="700" fill="${KYOTO.ink}">Lấy mẫu sắc độ YCbCr ${escHtml(m)}</text>`,
      drawGrid(24, 'Kênh chói Y (4x2)', 4, 2, KYOTO.ink, KYOTO.ink),
      drawGrid(174, `Sắc độ Cb (${chromaCols}x${chromaRows})`, chromaCols, chromaRows, KYOTO.accent, KYOTO.accent),
      drawGrid(324, `Sắc độ Cr (${chromaCols}x${chromaRows})`, chromaCols, chromaRows, KYOTO.vermilion, KYOTO.vermilion),
      `<text x="${width / 2}" y="${height - 18}" text-anchor="middle" font-size="10.5" fill="${KYOTO.label}">${escHtml(ratioLabel)}</text>`
    ];

    return `<svg class="qm-lab-svg qm-chroma-svg" data-mode="${escHtml(m)}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Chroma subsampling ${escHtml(m)}: ${escHtml(ratioLabel)}">${parts.join('')}</svg>`;
  }

  function renderDCTZigZagSVG(quantFactor = 8) {
    const qf = Math.max(1, Math.min(100, Number(quantFactor) || 8));
    const cell = 30;
    const padL = 24, padT = 34;
    const gridSize = cell * 8;
    const width = padL * 2 + gridSize;
    const height = padT + gridSize + 38;

    // Sinh thứ tự quét Zig-Zag chuẩn 8x8 (64 hệ số)
    const zigzag = [];
    for (let s = 0; s <= 14; s++) {
      if (s % 2 === 0) {
        for (let r = Math.min(7, s); r >= Math.max(0, s - 7); r--) zigzag.push([r, s - r]);
      } else {
        for (let c = Math.min(7, s); c >= Math.max(0, s - 7); c--) zigzag.push([s - c, c]);
      }
    }

    const parts = [];
    let retained = 0;
    const pathPts = [];

    for (let idx = 0; idx < zigzag.length; idx++) {
      const [r, c] = zigzag[idx];
      const x = padL + c * cell;
      const y = padT + r * cell;
      const rawCoeff = Math.round(128 * Math.exp(-0.24 * (r + c)));
      const qStep = qf * (1 + 0.35 * (r + c));
      const qVal = (r === 0 && c === 0) ? Math.max(1, Math.round(rawCoeff / Math.max(1, qf * 0.5))) : Math.round(rawCoeff / qStep);
      const isZero = qVal === 0;
      if (!isZero) retained++;

      const fill = (r === 0 && c === 0) ? KYOTO.accentSoft : isZero ? KYOTO.subtle : KYOTO.matchaSoft;
      const txtCol = (r === 0 && c === 0) ? KYOTO.accent : isZero ? KYOTO.axis : KYOTO.matcha;
      parts.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${fill}" stroke="${KYOTO.grid}" stroke-width="1"/>`);
      parts.push(`<text x="${x + cell / 2}" y="${y + cell / 2 + 4}" text-anchor="middle" font-size="10" font-weight="${isZero ? '400' : '700'}" font-family="ui-monospace,monospace" fill="${txtCol}">${qVal}</text>`);
      pathPts.push(`${(x + cell / 2).toFixed(1)},${(y + cell / 2).toFixed(1)}`);
    }

    parts.push(`<polyline points="${pathPts.join(' ')}" fill="none" stroke="${KYOTO.accent}" stroke-width="1.3" opacity="0.5"/>`);
    parts.push(`<text x="${width / 2}" y="20" text-anchor="middle" font-size="11.5" font-weight="700" fill="${KYOTO.ink}">Khối DCT 8x8 và quét Zig-Zag (Hệ số lượng tử Q = ${fmtNum(qf, 1)})</text>`);
    const foot = `Giữ lại ${retained}/64 hệ số khác 0 | Triệt tiêu ${64 - retained} hệ số tần số cao (${Math.round(((64 - retained) / 64) * 100)}%)`;
    parts.push(`<text x="${width / 2}" y="${height - 12}" text-anchor="middle" font-size="10" fill="${KYOTO.label}">${escHtml(foot)}</text>`);

    return `<svg class="qm-lab-svg qm-dct-svg" data-quant="${fmtNum(qf, 1)}" data-retained="${retained}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escHtml(foot)}">${parts.join('')}</svg>`;
  }

  function renderFilterResponseSVG(type = 'lowpass', cutoffHz = 3400) {
    const kind = ['lowpass', 'highpass', 'bandpass'].includes(String(type || '').toLowerCase())
      ? String(type).toLowerCase()
      : 'lowpass';

    let fc1 = 300;
    let fc2 = 3400;
    if (kind === 'bandpass') {
      if (Array.isArray(cutoffHz) && cutoffHz.length >= 2) {
        fc1 = Math.max(10, Number(cutoffHz[0]) || 300);
        fc2 = Math.max(fc1 + 10, Number(cutoffHz[1]) || 3400);
      } else if (cutoffHz && typeof cutoffHz === 'object') {
        fc1 = Math.max(10, Number(cutoffHz.lowHz) || 300);
        fc2 = Math.max(fc1 + 10, Number(cutoffHz.highHz) || 3400);
      } else {
        fc2 = Math.max(100, Number(cutoffHz) || 3400);
        fc1 = Math.max(10, Math.round(fc2 * 0.25));
      }
    } else {
      fc1 = Math.max(10, Number(cutoffHz) || 3400);
      fc2 = fc1;
    }

    const fMax = Math.max(fc2 * 2, 100);
    const width = 500, height = 200;
    const padL = 46, padR = 20, padT = 32, padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const xOf = f => padL + (f / fMax) * plotW;
    const yOf = mag => padT + (1 - mag) * plotH;

    const magAt = f => {
      const ff = Math.max(1e-3, f);
      if (kind === 'lowpass') return 1 / Math.sqrt(1 + Math.pow(ff / fc1, 8));
      if (kind === 'highpass') return 1 / Math.sqrt(1 + Math.pow(fc1 / ff, 8));
      const hp = 1 / Math.sqrt(1 + Math.pow(fc1 / ff, 8));
      const lp = 1 / Math.sqrt(1 + Math.pow(ff / fc2, 8));
      return hp * lp;
    };

    const parts = [];
    parts.push(`<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" rx="4" fill="${KYOTO.surface}" stroke="${KYOTO.grid}" stroke-width="1"/>`);

    // Tô vùng dải thông (passband)
    if (kind === 'lowpass') {
      parts.push(`<rect x="${padL}" y="${padT}" width="${(xOf(fc1) - padL).toFixed(1)}" height="${plotH}" fill="${KYOTO.matchaSoft}"/>`);
    } else if (kind === 'highpass') {
      parts.push(`<rect x="${xOf(fc1).toFixed(1)}" y="${padT}" width="${(width - padR - xOf(fc1)).toFixed(1)}" height="${plotH}" fill="${KYOTO.matchaSoft}"/>`);
    } else {
      parts.push(`<rect x="${xOf(fc1).toFixed(1)}" y="${padT}" width="${(xOf(fc2) - xOf(fc1)).toFixed(1)}" height="${plotH}" fill="${KYOTO.matchaSoft}"/>`);
    }

    // Đường tham chiếu -3 dB (0.707)
    const y3db = yOf(0.7071);
    parts.push(`<line x1="${padL}" y1="${y3db.toFixed(1)}" x2="${width - padR}" y2="${y3db.toFixed(1)}" stroke="${KYOTO.axis}" stroke-dasharray="4 3" stroke-width="1"/>`);
    parts.push(`<text x="${padL - 5}" y="${y3db.toFixed(1)}" text-anchor="end" font-size="9" font-family="ui-monospace,monospace" fill="${KYOTO.label}">-3dB</text>`);
    parts.push(`<text x="${padL - 5}" y="${padT + 4}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">1.0</text>`);
    parts.push(`<text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">0.0</text>`);

    const curvePts = [];
    const N = 160;
    for (let i = 0; i <= N; i++) {
      const f = (i / N) * fMax;
      curvePts.push(`${xOf(f).toFixed(1)},${yOf(magAt(f)).toFixed(1)}`);
    }
    parts.push(`<polyline points="${curvePts.join(' ')}" fill="none" stroke="${KYOTO.ink}" stroke-width="2.2"/>`);

    // Đánh dấu tần số cắt
    const markCutoff = (freq, lbl) => {
      const xf = xOf(freq);
      parts.push(`<line x1="${xf.toFixed(1)}" y1="${padT}" x2="${xf.toFixed(1)}" y2="${padT + plotH}" stroke="${KYOTO.vermilion}" stroke-dasharray="3 3" stroke-width="1.4"/>`);
      parts.push(`<text x="${xf.toFixed(1)}" y="${padT + plotH + 14}" text-anchor="middle" font-size="10" font-weight="700" font-family="ui-monospace,monospace" fill="${KYOTO.vermilion}">${escHtml(lbl)}</text>`);
    };

    if (kind === 'bandpass') {
      markCutoff(fc1, `f1=${fmtFreq(fc1)}`);
      markCutoff(fc2, `f2=${fmtFreq(fc2)}`);
    } else {
      markCutoff(fc1, `fc=${fmtFreq(fc1)}`);
    }

    const titleMap = {
      lowpass: `Bộ lọc thông thấp (Low-pass, fc = ${fmtFreq(fc1)})`,
      highpass: `Bộ lọc thông cao (High-pass, fc = ${fmtFreq(fc1)})`,
      bandpass: `Bộ lọc thông dải (Band-pass, ${fmtFreq(fc1)} đến ${fmtFreq(fc2)})`
    };
    const title = titleMap[kind];
    parts.push(`<text x="${width / 2}" y="20" text-anchor="middle" font-size="11.5" font-weight="700" fill="${KYOTO.ink}">${escHtml(title)}</text>`);
    parts.push(`<text x="${width - padR}" y="${padT + plotH + 26}" text-anchor="end" font-size="9.5" font-family="ui-monospace,monospace" fill="${KYOTO.label}">f_max = ${escHtml(fmtFreq(fMax))}</text>`);

    return `<svg class="qm-lab-svg qm-filter-svg" data-filter-type="${escHtml(kind)}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escHtml(title)}">${parts.join('')}</svg>`;
  }

  /* =========================================================================
     11. 20 THẺ CÔNG THỨC ĐA PHƯƠNG TIỆN (FORMULA_CHEAT_CARDS)
     ========================================================================= */
  const FORMULA_CHEAT_CARDS = [
    {
      id: 'nyquist-sampling',
      topic: 'Lấy mẫu & PCM',
      title: 'Định lý lấy mẫu Nyquist',
      formula: 'fs >= 2 * f_max',
      units: 'Hz, kHz, MHz',
      note: 'Nếu fs < 2 * f_max sẽ xảy ra hiện tượng chồng phổ (Aliasing).',
      example: 'f_max = 20 kHz => fs tối thiểu = 40 kHz.'
    },
    {
      id: 'nyquist-capacity',
      topic: 'Dung lượng kênh',
      title: 'Dung lượng kênh không nhiễu Nyquist',
      formula: 'C = 2 * B * log2(M)',
      units: 'bps (B tính theo Hz, M là số mức tín hiệu)',
      note: 'Áp dụng cho kênh lý tưởng không nhiễu có băng thông B và M mức rời rạc.',
      example: 'B = 3 kHz, M = 4 => C = 2 * 3000 * 2 = 12 kbps.'
    },
    {
      id: 'shannon-hartley',
      topic: 'Dung lượng kênh',
      title: 'Định lý Shannon-Hartley (kênh nhiễu)',
      formula: 'C = B * log2(1 + SNR_linear); SNR_linear = 10^(SNR_dB / 10)',
      units: 'bps, Hz, dB',
      note: 'Phải đổi SNR từ dB sang tỷ số tuyến tính trước khi thay vào log2.',
      example: 'B = 3 kHz, SNR = 30 dB (1000) => C = 3000 * log2(1001) ~ 29.9 kbps.'
    },
    {
      id: 'sqnr',
      topic: 'Lấy mẫu & PCM',
      title: 'Tỷ số tín hiệu trên nhiễu lượng tử (SQNR)',
      formula: 'SNR_dB = 6.02 * n + 1.76',
      units: 'dB (n là số bit lượng tử hóa mỗi mẫu)',
      note: 'Mỗi bit tăng thêm cải thiện khoảng 6.02 dB tỷ số tín hiệu trên nhiễu.',
      example: 'n = 8 bit => SNR = 49.92 dB; n = 16 bit => SNR = 98.08 dB.'
    },
    {
      id: 'pcm-samples',
      topic: 'Lấy mẫu & PCM',
      title: 'Số lượng giá trị mẫu PCM trên đoạn [a, b]',
      formula: 'N_mẫu = floor((b - a) / delta_t) + 1',
      units: 'mẫu (a, b, delta_t cùng đơn vị thời gian)',
      note: 'Luôn cộng thêm 1 để tính cả hai đầu mút [a, b] theo giáo trình HNUE.',
      example: '[1, 3], bước 0.5 => (3 - 1) / 0.5 + 1 = 5 mẫu.'
    },
    {
      id: 'pcm-levels-bits',
      topic: 'Lấy mẫu & PCM',
      title: 'Số bit tối thiểu mã hóa M mức biên độ',
      formula: 'n = ceil(log2(M))',
      units: 'bit (M là số giá trị biên độ phân biệt sau làm tròn)',
      note: 'Áp dụng cho cả mã hóa liệt kê N ký tự và mức lượng tử PCM.',
      example: 'M = 6 mức => n = ceil(log2(6)) = 3 bit.'
    },
    {
      id: 'audio-size',
      topic: 'Âm thanh & Video',
      title: 'Tốc độ bit và dung lượng âm thanh không nén',
      formula: 'Bitrate = fs * bitDepth * channels; Size_B = (Bitrate * T) / 8',
      units: 'bps, Byte (mono=1, stereo=2)',
      note: 'Chuẩn CD Audio: 44.1 kHz, 16 bit, stereo => 1411.2 kbps.',
      example: '44.1 kHz, 16 bit, stereo, 10 s => 1,764,000 B (~1.76 MB).'
    },
    {
      id: 'image-size',
      topic: 'Ảnh tĩnh',
      title: 'Dung lượng ảnh tĩnh bitmap không nén',
      formula: 'Size_B = (W * H * bpp) / 8',
      units: 'Byte, KB (1024 B), MB (1048576 B)',
      note: 'Ảnh nhị phân 1 bpp, đa mức xám 8 bpp, RGB true color 24 bpp, RGBA 32 bpp.',
      example: '1024x768 RGB 24 bit => 2,359,296 B = 2304 KB = 2.25 MB.'
    },
    {
      id: 'video-size',
      topic: 'Âm thanh & Video',
      title: 'Bitrate và dung lượng video không nén',
      formula: 'Bitrate = W * H * bpp * fps; Size_B = (Bitrate * T) / 8',
      units: 'bps, Mbps, Gbps, Byte',
      note: 'Tỷ lệ khung hình chuẩn: SECAM 24 fps, PAL 25 fps, NTSC 30 fps.',
      example: '640x480, 24 bit, 25 fps, 10 s => 230.4 MB.'
    },
    {
      id: 'packet-delay',
      topic: 'Truyền dữ liệu',
      title: 'Thành phần trễ truyền gói tin',
      formula: 'T = (N * Size_B * 8) / v_phát + S / (2 * 10^8) + N * T_xl',
      units: 'giây hoặc ms (v_lan trên cáp lấy 2 * 10^8 m/s)',
      note: 'Gồm trễ đồng bộ (transmission), trễ truyền dẫn (propagation) và trễ xử lý.',
      example: '11 gói * 300 B ở 33600 b/s, T_xl=2 ms, S=1000 m => 807.7 ms.'
    },
    {
      id: 'duplex-modes',
      topic: 'Truyền dữ liệu',
      title: 'Tổng thời gian trao đổi theo phương thức liên lạc',
      formula: 'Bán song công: T_AB + T_BA; Song công toàn phần: max(T_AB, T_BA)',
      units: 'ms, s',
      note: 'Đơn công chỉ truyền 1 chiều; bán song công luân phiên; song công đồng thời.',
      example: 'T_AB = 807.7 ms, T_BA = 593 ms => Full-duplex = 807.7 ms, Half = 1400.7 ms.'
    },
    {
      id: 'binary-poly',
      topic: 'Mã vòng & CRC',
      title: 'Biểu diễn từ mã nhị phân bằng đa thức',
      formula: 'f(x) = sum(m_i * x^i) từ MSB (trái) đến LSB (phải)',
      units: 'Đa thức trên GF(2)',
      note: 'Bit 1 ở vị trí bậc k tạo hạng tử x^k; bit cuối cùng là hằng số 1.',
      example: '1101001 => x^6 + x^5 + x^3 + 1.'
    },
    {
      id: 'crc-division',
      topic: 'Mã vòng & CRC',
      title: 'Tính phần dư CRC bằng phép chia modulo-2',
      formula: 'R(x) = (M(x) * x^r) mod G(x); T(x) = M(x)*x^r XOR R(x)',
      units: 'chuỗi bit (r = bậc G(x))',
      note: 'Phép cộng/trừ modulo-2 chính là phép XOR không nhớ; bên thu kiểm tra T(x) mod G(x) = 0.',
      example: 'M = 11010011101100, G = 1011 => R = 100.'
    },
    {
      id: 'hamming-bits',
      topic: 'Phát hiện & sửa lỗi',
      title: 'Số bit kiểm tra tối thiểu của mã Hamming',
      formula: '2^r >= m + r + 1',
      units: 'bit (m: số bit dữ liệu, r: số bit kiểm tra)',
      note: 'Bit kiểm tra đặt ở các vị trí lũy thừa của 2 (1, 2, 4, 8...); sửa được lỗi 1 bit.',
      example: 'm = 8 bit dữ liệu => r = 4 (vì 2^4 = 16 >= 13).'
    },
    {
      id: 'async-framing',
      topic: 'Truyền dữ liệu',
      title: 'Hiệu suất truyền không đồng bộ (Asynchronous)',
      formula: 'Hiệu suất = D / (Start + D + Parity + Stop) * 100%',
      units: '%, bit/ký tự',
      note: 'Mỗi ký tự bọc thêm bit Start và Stop để đồng bộ bộ thu.',
      example: '1 Start + 8 Data + 1 Stop = 10 bit => Hiệu suất = 80%.'
    },
    {
      id: 'huffman-metrics',
      topic: 'Nén dữ liệu',
      title: 'Entropy và hiệu suất mã Huffman',
      formula: 'H = -sum(p_i * log2(p_i)); L_tb = sum(p_i * l_i); eta = H / L_tb',
      units: 'bit/ký tự, %',
      note: 'Bộ mã tiền tố tối ưu luôn thỏa H <= L_tb < H + 1.',
      example: 'A=17, B=12, C=12, D=27, E=32 => L_tb = 2.24, H ~ 2.205, eta ~ 98.4%.'
    },
    {
      id: 'compression-ratio',
      topic: 'Nén dữ liệu',
      title: 'Tỷ số nén dữ liệu (RLE / LZW / Huffman)',
      formula: 'CR = Kích_thước_gốc / Kích_thước_sau_nén',
      units: 'tỷ lệ không thứ nguyên (CR > 1 là nén có lợi)',
      note: 'Nén không mất dữ liệu (RLE, Huffman, LZW) khôi phục chính xác 100% dữ liệu gốc.',
      example: 'Gốc 3 bit/ký tự, Huffman 2.24 bit/ký tự => CR = 1.34.'
    },
    {
      id: 'line-coding-hnue',
      topic: 'Mã đường (Line Coding)',
      title: 'Quy ước mã Manchester & HDB3 theo giáo trình HNUE',
      formula: 'Manchester: 1 = +V->-V, 0 = -V->+V; HDB3: 0000 -> 000V (lẻ) | B00V (chẵn)',
      units: 'Mức điện áp +V, 0, -V',
      note: 'Giáo trình HNUE dùng quy ước Thomas cho Manchester (ngược pha IEEE 802.3).',
      example: '10110000101 (HDB3): 3 bit 1 trước 0000 (lẻ) => thay bằng 000V.'
    },
    {
      id: 'chroma-subsampling',
      topic: 'Ảnh & Video số',
      title: 'Giảm mẫu sắc độ YCbCr (Chroma Subsampling)',
      formula: '4:4:4 (100%) | 4:2:2 (66.7%) | 4:2:0 (50%) dữ liệu so với RGB',
      units: 'tỷ lệ mẫu ngang/dọc',
      note: 'Mắt người nhạy với độ chói (Y) hơn màu sắc (Cb, Cr) nên có thể nén sắc độ.',
      example: 'JPEG và H.264/MPEG thường dùng 4:2:0 để giảm ngay 50% dung lượng thô.'
    },
    {
      id: 'signal-bands',
      topic: 'Tín hiệu & Nhiễu',
      title: 'Băng thông tín hiệu và tỷ số SNR theo dBm',
      formula: 'B = f_max - f_min; SNR(dB) = P_tín_hiệu(dBm) - P_nhiễu(dBm)',
      units: 'Hz, dB, dBm',
      note: 'Tai người nghe 20 đến 20000 Hz; thoại PSTN 300 đến 3400 Hz; video PAL ~ 6.5 MHz.',
      example: 'P_tín_hiệu = 2 dBm, P_nhiễu = -22 dBm => SNR = 24 dB.'
    }
  ];

  /* =========================================================================
     12. TRÌNH SINH BÀI TẬP NGẪU NHIÊN CÓ SEED (Procedural Practice Generator)
     ========================================================================= */
  function createRng(seed) {
    let s = (Number(seed) >>> 0) || (Date.now() >>> 0) || 1;
    return function next() {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pick(rng, arr) {
    return arr[Math.floor(rng() * arr.length) % arr.length];
  }

  function generatePracticeProblem(kind = 'pcm', seed = null) {
    const k = String(kind || 'pcm').toLowerCase();
    const rng = createRng(seed !== null && seed !== undefined ? seed : Date.now());

    if (k === 'pcm') {
      const a = pick(rng, [-4, -3, -2, -1, 0, 1, 2]);
      const span = pick(rng, [2, 3, 4, 5, 6]);
      const b = a + span;
      const dt = pick(rng, [0.25, 0.5, 1]);
      const ans = Math.floor((b - a) / dt + 1e-9) + 1;
      return {
        kind: 'pcm',
        prompt: `Để biến đổi PCM của tín hiệu f(t) trong khoảng thời gian [${a}, ${b}] với bước lấy mẫu là ${dt} thì có bao nhiêu giá trị mẫu?`,
        answer: String(ans),
        unit: 'mẫu',
        steps: [
          `Độ dài khoảng thời gian: L = b - a = ${b} - (${a}) = ${b - a}`,
          `Áp dụng công thức: Số mẫu = (b - a) / delta_t + 1 = ${b - a} / ${dt} + 1`,
          `Kết quả: ${ans} mẫu`
        ]
      };
    }

    if (k === 'hamming') {
      const m = pick(rng, [4, 5, 7, 8, 10, 11, 12, 16, 20]);
      let r = 1;
      while ((1 << r) < m + r + 1) r++;
      return {
        kind: 'hamming',
        prompt: `Với mã sửa lỗi Hamming cho chuỗi dữ liệu gồm ${m} bit dữ liệu, cần tối thiểu bao nhiêu bit kiểm tra?`,
        answer: String(r),
        unit: 'bit',
        steps: [
          `Điều kiện mã Hamming: 2^r >= m + r + 1 với m = ${m}`,
          `Thử r = ${r - 1}: 2^${r - 1} = ${1 << (r - 1)} < ${m + (r - 1) + 1} (chưa đạt)`,
          `Thử r = ${r}: 2^${r} = ${1 << r} >= ${m} + ${r} + 1 = ${m + r + 1} (thỏa mãn)`,
          `Vậy cần tối thiểu ${r} bit kiểm tra`
        ]
      };
    }

    if (k === 'async') {
      const start = 1;
      const data = pick(rng, [7, 8]);
      const parity = pick(rng, [0, 1]);
      const stop = pick(rng, [1, 2]);
      const total = start + data + parity + stop;
      const eff = Math.round((data / total) * 10000) / 100;
      const parityText = parity ? `, ${parity} bit parity` : '';
      return {
        kind: 'async',
        prompt: `Truyền không đồng bộ gồm ${start} bit start, ${data} bit dữ liệu${parityText}, ${stop} bit stop. Hiệu suất truyền là bao nhiêu phần trăm?`,
        answer: String(eff),
        unit: '%',
        steps: [
          `Tổng số bit mỗi khung ký tự: ${start} + ${data}${parity ? ` + ${parity}` : ''} + ${stop} = ${total} bit`,
          `Hiệu suất truyền = (${data} / ${total}) * 100% = ${eff}%`
        ]
      };
    }

    if (k === 'packet') {
      const nA = pick(rng, [6, 8, 10, 11, 12, 14]);
      const nB = pick(rng, [5, 7, 8, 9, 10, 12]);
      const pkgBytes = pick(rng, [200, 250, 300, 400, 500]);
      const rate = pick(rng, [19200, 33600, 56000, 64000]);
      const txl = pick(rng, [1, 2, 3]);
      const dist = pick(rng, [500, 1000, 2000]);
      const full = rng() >= 0.5;
      const modeName = full ? 'Song công toàn phần' : 'Bán song công';

      const propMs = (dist / 2e8) * 1000;
      const calc = n => ((n * pkgBytes * 8) / rate) * 1000 + propMs + n * txl;
      const tA = calc(nA);
      const tB = calc(nB);
      const total = full ? Math.max(tA, tB) : (tA + tB);
      const ans = Math.round(total * 100) / 100;

      return {
        kind: 'packet',
        prompt: `Trạm A có ${nA} gói tin truyền cho B, Trạm B có ${nB} gói tin truyền cho A. Mỗi gói ${pkgBytes} Byte, v_phát = ${rate} b/s, T_xl = ${txl} ms, S_AB = ${dist} m, trao đổi theo phương thức ${modeName}. Tổng thời gian truyền (ms)?`,
        answer: String(ans),
        unit: 'ms',
        steps: [
          `Trễ truyền dẫn: T_prop = ${dist} / (2 * 10^8) = ${fmtNum(propMs, 4)} ms`,
          `Chiều A -> B: (${nA} * ${pkgBytes} * 8 / ${rate}) * 1000 + ${fmtNum(propMs, 4)} + ${nA} * ${txl} = ${fmtNum(tA, 2)} ms`,
          `Chiều B -> A: (${nB} * ${pkgBytes} * 8 / ${rate}) * 1000 + ${fmtNum(propMs, 4)} + ${nB} * ${txl} = ${fmtNum(tB, 2)} ms`,
          `${modeName}: ${full ? `max(${fmtNum(tA, 2)}, ${fmtNum(tB, 2)})` : `${fmtNum(tA, 2)} + ${fmtNum(tB, 2)}`} = ${ans} ms`
        ]
      };
    }

    if (k === 'nyquist') {
      const capMode = rng() >= 0.5;
      if (capMode) {
        const bwKhz = pick(rng, [2, 3, 4, 5, 8, 10]);
        const levelsM = pick(rng, [2, 4, 8, 16]);
        const kbps = 2 * bwKhz * Math.log2(levelsM);
        return {
          kind: 'nyquist',
          prompt: `Một kênh không nhiễu có băng thông ${bwKhz} kHz sử dụng ${levelsM} mức tín hiệu. Theo định lý Nyquist, tốc độ truyền dữ liệu tối đa là bao nhiêu kbps?`,
          answer: String(kbps),
          unit: 'kbps',
          steps: [
            `Áp dụng định lý Nyquist cho kênh không nhiễu: C = 2 * B * log2(M)`,
            `Thay B = ${bwKhz} kHz và M = ${levelsM} (log2(${levelsM}) = ${Math.log2(levelsM)})`,
            `C = 2 * ${bwKhz} * ${Math.log2(levelsM)} = ${kbps} kbps`
          ]
        };
      }
      const fmax = pick(rng, [4, 8, 12, 16, 20, 22]);
      const fs = 2 * fmax;
      return {
        kind: 'nyquist',
        prompt: `Tần số tín hiệu cao nhất là ${fmax} kHz. Theo định lý Nyquist, tần số lấy mẫu tối thiểu là bao nhiêu kHz?`,
        answer: String(fs),
        unit: 'kHz',
        steps: [
          `Theo định lý lấy mẫu Nyquist: fs >= 2 * f_max`,
          `Thay f_max = ${fmax} kHz => fs tối thiểu = 2 * ${fmax} = ${fs} kHz`
        ]
      };
    }

    // Mặc định / 'crc'
    const len = pick(rng, [6, 7, 8, 9]);
    let dataBits = '1';
    for (let i = 1; i < len; i++) dataBits += rng() >= 0.5 ? '1' : '0';
    const gen = pick(rng, ['1011', '1101', '10011']);
    const V = verifier();
    const crc = V ? V.computeCRC(dataBits, gen) : { remainder: '000', transmitted: dataBits + '000', degree: gen.length - 1 };
    const genPoly = V ? V.binaryToPolynomial(gen) : gen;
    return {
      kind: 'crc',
      prompt: `Cho chuỗi bit dữ liệu ${dataBits} và đa thức sinh G(x) = ${genPoly} (${gen}). Tìm phần dư CRC?`,
      answer: crc.remainder,
      unit: 'bits',
      steps: [
        `Bậc đa thức sinh r = ${crc.degree}; nối thêm ${crc.degree} bit 0 vào dữ liệu: ${dataBits + '0'.repeat(crc.degree)}`,
        `Thực hiện phép chia đa thức modulo-2 (XOR) cho ${gen}`,
        `Thu được phần dư CRC = ${crc.remainder} và khung truyền = ${crc.transmitted}`
      ]
    };
  }

  const api = {
    renderInteractiveLineCodeSVG,
    renderHuffmanTreeSVG,
    bindHuffmanHighlight,
    renderCRCDivisionHTML,
    renderWaveformPadHTML,
    renderSamplingQuantizationSVG,
    renderPacketTimelineSVG,
    renderAsyncFrameSVG,
    encodeRLE,
    encodeLZW,
    computeHammingCode,
    renderColorSubsamplingSVG,
    renderDCTZigZagSVG,
    renderFilterResponseSVG,
    FORMULA_CHEAT_CARDS,
    generatePracticeProblem
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizLab = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
