const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const QuizCore = require('../extension/quiz-core.js');
const QuizVerifier = require('../extension/verifier.js');
const QuizLab = require('../extension/lab-visuals.js');

globalThis.QuizCore = QuizCore;
globalThis.QuizVerifier = QuizVerifier;
globalThis.QuizLab = QuizLab;

test('renderInteractiveLineCodeSVG renders clickable bit toggles and column overlays across schemes without inline handlers', () => {
  const svgMan = QuizLab.renderInteractiveLineCodeSVG('10110', 'manchester');
  assert.ok(svgMan.startsWith('<svg') && svgMan.endsWith('</svg>'));
  for (let i = 0; i < 5; i++) {
    assert.ok(svgMan.includes(`data-toggle-bit="${i}"`), `Missing data-toggle-bit="${i}"`);
    assert.ok(svgMan.includes(`data-bit-col="${i}"`), `Missing data-bit-col="${i}"`);
  }
  assert.ok(!/\son[a-z]+\s*=/i.test(svgMan), 'Must not contain inline event handlers');

  const svgHdb3 = QuizLab.renderInteractiveLineCodeSVG('10110000101', 'hdb3');
  assert.ok(svgHdb3.includes('0(V)'));
  assert.equal(QuizLab.renderInteractiveLineCodeSVG('', 'polar'), '');
});

test('renderHuffmanTreeSVG renders binary tree with 0/1 edge labels, frequencies, and leaf code badges', () => {
  const h = QuizVerifier.buildHuffman({ A: 17, B: 12, C: 12, D: 27, E: 32 });
  const svg = QuizLab.renderHuffmanTreeSVG(h);
  assert.ok(svg.startsWith('<svg') && svg.includes('qm-huffman-svg'));
  assert.ok(svg.includes('>0<') && svg.includes('>1<'), 'Should label branches 0 and 1');
  assert.ok(svg.includes('data-symbol="A"') && svg.includes('>00<'));
  assert.ok(svg.includes('data-symbol="B"') && svg.includes('>010<'));
  assert.ok(svg.includes('data-symbol="E"') && svg.includes('>11<'));
  assert.ok(svg.includes('>100<'), 'Root node frequency 100 should appear');

  const emptySvg = QuizLab.renderHuffmanTreeSVG(null);
  assert.ok(emptySvg.startsWith('<svg'));
});

test('renderCRCDivisionHTML renders aligned monospace XOR division steps, remainder, and transmitted frame', () => {
  const crc = QuizVerifier.computeCRC('11010011101100', '1011');
  const html = QuizLab.renderCRCDivisionHTML(crc);
  assert.ok(html.includes('qm-crc-div'));
  assert.ok(html.includes('11010011101100'));
  assert.ok(html.includes('1011'));
  assert.ok(html.includes('100'));
  assert.ok(html.includes('11010011101100100'));
  assert.ok(html.includes('qm-crc-gen-bits') && html.includes('qm-crc-rem-bits'));
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'Must not contain inline event handlers');

  const emptyHtml = QuizLab.renderCRCDivisionHTML(null);
  assert.ok(emptyHtml.includes('qm-crc-empty'));
});

test('renderWaveformPadHTML renders clickable half-bit and per-bit pads with data-pad-* attributes', () => {
  // Manchester (half-bit scheme: 2 halves per bit)
  const padMan = QuizLab.renderWaveformPadHTML([1, -1, -1, 1], 'manchester');
  assert.ok(padMan.includes('data-half-bit="true"'));
  assert.ok(padMan.includes('data-pad-idx="0" data-pad-half="0" data-pad-level="1"'));
  assert.ok(padMan.includes('data-pad-idx="0" data-pad-half="1" data-pad-level="-1"'));
  assert.ok(padMan.includes('<code>10</code>'), 'Should display live decoded Manchester bits');
  assert.ok(!/\son[a-z]+\s*=/i.test(padMan));

  // HDB3 (per-bit scheme: 1 column per bit)
  const padHdb3 = QuizLab.renderWaveformPadHTML([1, 0, -1, 1, 0, 0, 0, 1], 'hdb3');
  assert.ok(padHdb3.includes('data-half-bit="false"'));
  assert.ok(padHdb3.includes('data-pad-idx="7" data-pad-half="0" data-pad-level="1"'));
  assert.ok(padHdb3.includes('<code>10110000</code>'));
});

test('renderSamplingQuantizationSVG draws sine, stems, staircase, and explicit Aliasing warning when fs < 2*fmax', () => {
  const safeSvg = QuizLab.renderSamplingQuantizationSVG({ freqHz: 2, sampleRateHz: 10, bits: 3, durationSec: 1 });
  assert.ok(safeSvg.startsWith('<svg') && safeSvg.includes('data-aliasing="false"'));
  assert.ok(safeSvg.includes('Đạt chuẩn Nyquist'));
  assert.ok(safeSvg.includes('<polyline') && safeSvg.includes('<circle'));

  const aliasSvg = QuizLab.renderSamplingQuantizationSVG({ freqHz: 5, sampleRateHz: 6, bits: 3, durationSec: 1 });
  assert.ok(aliasSvg.includes('data-aliasing="true"'));
  assert.ok(aliasSvg.includes('Cảnh báo Aliasing'));
});

test('renderPacketTimelineSVG computes exact Simplex, Half-Duplex, and Full-Duplex timing and Space-Time SVG', () => {
  // Matches HNUE slide 15: 11 packets A->B, 8 packets B->A, 300B, 33600 b/s, 2ms proc, 1000m
  const full = QuizLab.renderPacketTimelineSVG({
    mode: 'full_duplex',
    packetsA: 11,
    packetsB: 8,
    packetBytes: 300,
    bitrateBps: 33600,
    processMs: 2
  });
  assert.ok(full.svg.startsWith('<svg') && full.svg.includes('qm-packet-svg'));
  assert.equal(full.turns, 1);
  assert.ok(Math.abs(full.totalMs - 807.719) < 0.1);
  assert.ok(full.summary.includes('Song công toàn phần'));

  const half = QuizLab.renderPacketTimelineSVG({
    mode: 'half_duplex',
    packetsA: 11,
    packetsB: 8,
    startFrom: 'B',
    packetBytes: 300,
    bitrateBps: 33600,
    processMs: 2
  });
  assert.equal(half.turns, 2);
  assert.ok(half.totalMs > full.totalMs);
  assert.ok(half.summary.includes('Bán song công'));

  const simp = QuizLab.renderPacketTimelineSVG({
    mode: 'simplex',
    packetsA: 11,
    packetsB: 8,
    startFrom: 'B',
    packetBytes: 300,
    bitrateBps: 33600,
    processMs: 2
  });
  assert.equal(simp.turns, 1);
  assert.ok(simp.totalMs < full.totalMs);
});

test('renderAsyncFrameSVG renders Start/Data/Parity/Stop diagram with accurate bitsPerChar, totalBits, and durationSec', () => {
  const res = QuizLab.renderAsyncFrameSVG({
    startBits: 1,
    dataBits: 8,
    parityBits: 1,
    stopBits: 2,
    chars: 100,
    bitrateBps: 9600
  });
  assert.ok(res.svg.startsWith('<svg') && res.svg.includes('Start') && res.svg.includes('Parity') && res.svg.includes('Stop'));
  assert.equal(res.bitsPerChar, 12);
  assert.equal(res.totalBits, 1200);
  assert.ok(Math.abs(res.durationSec - 0.125) < 1e-6);
});

test('encodeRLE and encodeLZW produce accurate step tables, dictionaries, and compression ratios', () => {
  const rle = QuizLab.encodeRLE('AAAAABBBCCDAA');
  assert.equal(rle.encoded, '5A3B2C1D2A');
  assert.equal(rle.runs.length, 5);
  assert.equal(rle.steps.length, 5);
  assert.ok(Math.abs(rle.compressionRatio - 1.3) < 1e-6);
  assert.equal(QuizLab.encodeRLE('').encoded, '');

  const lzw = QuizLab.encodeLZW('ABABABA');
  assert.deepEqual(lzw.codes, [0, 1, 2, 4]);
  assert.ok(lzw.dictionary.some(d => d.phrase === 'AB' && !d.isInitial));
  assert.ok(lzw.dictionary.some(d => d.phrase === 'ABA' && !d.isInitial));
  assert.ok(lzw.steps.length >= 4);
  assert.ok(lzw.compressionRatio > 1);
  assert.deepEqual(QuizLab.encodeLZW('').codes, []);
});

test('computeHammingCode inserts parity bits, locates any single-bit flip via syndrome, and renders bit-strip HTML', () => {
  const clean = QuizLab.computeHammingCode('1011001');
  assert.equal(clean.parityCount, 4); // m=7 => r=4 (n=11)
  assert.equal(clean.encoded.length, 11);
  assert.equal(clean.syndromeValue, 0);
  assert.equal(clean.corrected, clean.encoded);
  assert.ok(clean.html.includes('qm-ham-strip') && clean.html.includes('P1') && clean.html.includes('P8'));
  assert.ok(!/\son[a-z]+\s*=/i.test(clean.html));

  // Verify EVERY single-bit flip position 1..11 is located and corrected exactly
  for (let pos = 1; pos <= clean.encoded.length; pos++) {
    const flipped = QuizLab.computeHammingCode('1011001', pos);
    assert.equal(flipped.errorPos, pos, `Syndrome failed to locate error at position ${pos}`);
    assert.equal(flipped.syndromeValue, pos);
    assert.equal(flipped.corrected, clean.encoded, `Correction failed for position ${pos}`);
    assert.ok(flipped.html.includes(`data-ham-pos="${pos}"`) && flipped.html.includes('is-error'));
  }
});

test('renderColorSubsamplingSVG, renderDCTZigZagSVG, and renderFilterResponseSVG render clean parameterized SVGs', () => {
  for (const mode of ['4:4:4', '4:2:2', '4:2:0']) {
    const svg = QuizLab.renderColorSubsamplingSVG(mode);
    assert.ok(svg.startsWith('<svg') && svg.includes(`data-mode="${mode}"`));
  }

  const dctLow = QuizLab.renderDCTZigZagSVG(2);
  const dctHigh = QuizLab.renderDCTZigZagSVG(30);
  const retLow = Number(dctLow.match(/data-retained="(\d+)"/)[1]);
  const retHigh = Number(dctHigh.match(/data-retained="(\d+)"/)[1]);
  assert.ok(dctLow.startsWith('<svg') && dctHigh.startsWith('<svg'));
  assert.ok(retLow > retHigh, 'Higher quantFactor should zero out more high-frequency DCT coefficients');

  for (const fType of ['lowpass', 'highpass', 'bandpass']) {
    const svg = QuizLab.renderFilterResponseSVG(fType, 3400);
    assert.ok(svg.startsWith('<svg') && svg.includes(`data-filter-type="${fType}"`) && svg.includes('-3dB'));
  }
});

test('FORMULA_CHEAT_CARDS contains 20 complete structured cards with zero emojis or em/en-dashes', () => {
  assert.equal(QuizLab.FORMULA_CHEAT_CARDS.length, 20);
  const ids = new Set();
  for (const card of QuizLab.FORMULA_CHEAT_CARDS) {
    assert.ok(card.id && !ids.has(card.id), `Duplicate or missing card id: ${card.id}`);
    ids.add(card.id);
    for (const field of ['topic', 'title', 'formula', 'units', 'note', 'example']) {
      assert.equal(typeof card[field], 'string');
      assert.ok(card[field].trim().length > 0, `Empty field ${field} on card ${card.id}`);
      assert.ok(!/[\u2013\u2014]/.test(card[field]), `Found em/en-dash in card ${card.id}.${field}`);
      assert.ok(!/[\u2600-\u27BF\uD800-\uDFFF]/.test(card[field]), `Found emoji in card ${card.id}.${field}`);
    }
  }
});

test('generatePracticeProblem produces deterministic, mathematically valid problems for all 6 kinds', () => {
  const kinds = ['pcm', 'hamming', 'async', 'packet', 'nyquist', 'crc'];
  for (const kind of kinds) {
    const p1 = QuizLab.generatePracticeProblem(kind, 12345);
    const p2 = QuizLab.generatePracticeProblem(kind, 12345);
    assert.deepEqual(p1, p2, `Generator for ${kind} must be deterministic for same seed`);
    assert.equal(p1.kind, kind);
    assert.ok(p1.prompt.length > 15);
    assert.ok(p1.answer.length > 0);
    assert.ok(p1.unit.length > 0);
    assert.ok(Array.isArray(p1.steps) && p1.steps.length >= 2);

    // Cross-verify generated prompt with QuizVerifier.verifyMath!
    const vm = QuizVerifier.verifyMath({ type: 'fill', question: p1.prompt }, { blanks: [p1.answer] });
    assert.ok(vm, `QuizVerifier.verifyMath should auto-detect generated ${kind} prompt: ${p1.prompt}`);
    if (kind === 'crc') {
      assert.equal(vm.computed, p1.answer);
    } else if (kind === 'nyquist') {
      const expectedBase = p1.unit === 'kbps' || p1.unit === 'kHz' ? Number(p1.answer) * 1000 : Number(p1.answer);
      assert.ok(Math.abs(vm.computed - expectedBase) / Math.max(1, expectedBase) < 0.01);
    } else {
      assert.ok(Math.abs(vm.computed - Number(p1.answer)) / Math.max(1, Math.abs(vm.computed)) < 0.01,
        `Mismatch for ${kind}: generated ${p1.answer} vs verifyMath ${vm.computed}`);
    }
  }
});

test('extension/verifier.js and extension/lab-visuals.js pass strict MV3 CSP, Low-RAM, and zero-emoji/zero-dash audit', () => {
  for (const rel of ['extension/verifier.js', 'extension/lab-visuals.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    assert.equal((src.match(/\u2014/g) || []).length, 0, `${rel} must have zero em-dashes`);
    assert.equal((src.match(/\u2013/g) || []).length, 0, `${rel} must have zero en-dashes`);
    assert.equal((src.match(/[\u2600-\u27BF\uD800-\uDFFF]/g) || []).length, 0, `${rel} must have zero emojis`);
    assert.equal((src.match(/\sonclick\s*=/gi) || []).length, 0, `${rel} must have zero inline onclick attributes`);
    assert.equal((src.match(/will-change/gi) || []).length, 0, `${rel} must have zero will-change declarations`);
    assert.equal((src.match(/feTurbulence/gi) || []).length, 0, `${rel} must have zero feTurbulence filters`);
    assert.equal((src.match(/requestAnimationFrame/g) || []).length, 0, `${rel} must have zero requestAnimationFrame loops`);
  }
});

/* =========================================================================
   V3.1.0 LOW-RAM INTERACTIVE LAB SVG MOTION (#32, #33, #34, #35)
   ========================================================================= */
test('(#32) renderInteractiveLineCodeSVG adds qm-wave-trace pathLength="100", highlightCol marker, and crisp HDB3 V/B badges', () => {
  const svg = QuizLab.renderInteractiveLineCodeSVG('110000', 'hdb3', { highlightCol: 2 });
  assert.ok(svg.includes('class="qm-wave-trace"'), 'Waveform path must include qm-wave-trace');
  assert.ok(svg.includes('pathLength="100"'), 'Waveform path must include pathLength="100"');
  assert.ok(svg.includes('data-highlight-col="2"'));
  assert.ok(svg.includes('qm-bit-col is-highlighted'));
  assert.ok(svg.includes('qm-bit-col-marker'));
  assert.ok(svg.includes('qm-hdb3-badge is-balance') && svg.includes('data-tag="B"'));
  assert.ok(svg.includes('qm-hdb3-badge is-violation') && svg.includes('data-tag="V"'));
});

test('(#33) renderPacketTimelineSVG keeps zero idle animation by default and emits packet pulses only when animate=true', () => {
  const idle = QuizLab.renderPacketTimelineSVG({ mode: 'full_duplex', packetsA: 11, packetsB: 8 });
  assert.equal(idle.animated, false);
  assert.ok(idle.svg.includes('data-animated="false"'));
  assert.ok(!idle.svg.includes('qm-packet-pulse'), 'Idle packet diagram must emit zero pulse circles');
  assert.ok(!idle.svg.includes('<animateMotion'), 'Idle packet diagram must emit zero animateMotion tags');

  const live = QuizLab.renderPacketTimelineSVG({ mode: 'half_duplex', packetsA: 6, packetsB: 4, animate: true });
  assert.equal(live.animated, true);
  assert.ok(live.svg.includes('data-animated="true"') && live.svg.includes('is-animated'));
  assert.ok(live.svg.includes('class="qm-packet-pulse"'));
  assert.ok(live.svg.includes('<animateMotion'));

  // Also works when passed via optional 2nd opts argument
  const viaOpts = QuizLab.renderPacketTimelineSVG({ mode: 'simplex', packetsA: 5 }, { animate: true });
  assert.equal(viaOpts.animated, true);
  assert.ok(viaOpts.svg.includes('class="qm-packet-pulse"'));
});

test('(#34) renderSamplingQuantizationSVG adds transition classes and lightweight diagonal pattern hatch on Aliasing', () => {
  const clean = QuizLab.renderSamplingQuantizationSVG({ freqHz: 2, sampleRateHz: 10, bits: 3, durationSec: 1 });
  assert.ok(clean.includes('class="qm-pcm-stem"'));
  assert.ok(clean.includes('class="qm-pcm-quant"'));
  assert.ok(!clean.includes('qm-alias-hatch'), 'Non-aliased view should not render aliasing hatch pattern');
  assert.ok(!clean.includes('feTurbulence'));

  const aliased = QuizLab.renderSamplingQuantizationSVG({ freqHz: 5, sampleRateHz: 6, bits: 3, durationSec: 1 });
  assert.ok(aliased.includes('class="qm-pcm-stem"') && aliased.includes('class="qm-pcm-quant"'));
  assert.ok(aliased.includes('<pattern id="qm-alias-hatch"'));
  assert.ok(aliased.includes('class="qm-alias-band"') && aliased.includes('url(#qm-alias-hatch)'));
  assert.ok(aliased.includes('class="qm-alias-curve"'));
  assert.ok(!aliased.includes('feTurbulence'));
});

test('(#35) renderHuffmanTreeSVG tags depth & leaf symbol sets and bindHuffmanHighlight highlights root-to-leaf path with clean destroy()', () => {
  const h = QuizVerifier.buildHuffman({ A: 17, B: 12, C: 12, D: 27, E: 32 });
  const svg = QuizLab.renderHuffmanTreeSVG(h);

  // Depth tags & CSS variable --depth for 40ms/level cascading draw-in
  assert.ok(svg.includes('data-depth="0"') && svg.includes('style="--depth:0"'));
  assert.ok(svg.includes('data-depth="3"') && svg.includes('style="--depth:3"'));
  // Root-to-leaf symbol membership sets
  assert.ok(svg.includes('data-huff-symbols="A,B,C,D,E"'));
  assert.ok(svg.includes('data-huff-symbols="A,B,C"'));
  assert.ok(svg.includes('data-huff-symbols="B,C"'));
  assert.ok(svg.includes('data-huff-symbols="D,E"'));

  // Minimal DOM mock to test delegated bindHuffmanHighlight + destroy()
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add(...cls) { for (const c of cls) set.add(c); },
      remove(...cls) { for (const c of cls) set.delete(c); },
      contains(c) { return set.has(c); },
      toggle(c, force) {
        if (force === undefined) { if (set.has(c)) { set.delete(c); return false; } set.add(c); return true; }
        if (force) { set.add(c); return true; }
        set.delete(c); return false;
      }
    };
  };
  const makeEl = (classes, attrs = {}) => ({
    classList: makeClassList(classes),
    attrs,
    dataset: {},
    style: {},
    getAttribute(name) { return name in attrs ? attrs[name] : null; },
    closest(sel) {
      if (sel.includes('data-huff-symbol') && ('data-huff-symbol' in attrs || 'data-symbol' in attrs)) return this;
      return null;
    }
  });

  const edgeABC = makeEl(['qm-huff-edge'], { 'data-huff-symbols': 'A,B,C' });
  const edgeDE = makeEl(['qm-huff-edge'], { 'data-huff-symbols': 'D,E' });
  const leafB = makeEl(['qm-huff-leaf'], { 'data-symbol': 'B', 'data-huff-symbol': 'B', 'data-huff-symbols': 'B' });
  const rowB = makeEl(['qm-huff-row'], { 'data-huff-symbol': 'B' });
  const svgEl = makeEl(['qm-huffman-svg']);
  const listeners = new Map();

  const wrapEl = {
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    contains(el) { return [edgeABC, edgeDE, leafB, rowB, svgEl].includes(el); },
    querySelector(sel) { return sel === '.qm-huffman-svg' ? svgEl : null; },
    querySelectorAll(sel) {
      if (sel === '[data-huff-symbols]') return [edgeABC, edgeDE, leafB];
      if (sel.includes('data-huff-symbol')) return [leafB, rowB];
      return [];
    }
  };

  const handle = QuizLab.bindHuffmanHighlight(wrapEl);
  // Single delegated listener per event type
  assert.equal(listeners.get('mouseover').size, 1);

  // Trigger delegated hover on symbol row B
  for (const fn of listeners.get('mouseover')) fn({ target: rowB });
  assert.equal(svgEl.dataset.activeSymbol, 'B');
  assert.equal(edgeABC.classList.contains('is-huff-active'), true);
  assert.equal(edgeABC.style.stroke, 'var(--qm-wave-accent, #2563EB)');
  assert.equal(edgeDE.classList.contains('is-huff-dim'), true);
  assert.equal(edgeDE.style.opacity, '0.24');
  assert.equal(leafB.classList.contains('is-huff-active'), true);
  assert.equal(rowB.classList.contains('is-huff-row-active'), true);

  // Mouseleave clears everything cleanly
  for (const fn of listeners.get('mouseleave')) fn({});
  assert.equal(svgEl.dataset.activeSymbol, undefined);
  assert.equal(edgeABC.classList.contains('is-huff-active'), false);
  assert.equal(edgeABC.style.stroke, '');
  assert.equal(edgeDE.style.opacity, '');

  // Destroy removes all delegated listeners cleanly
  handle.destroy();
  for (const set of listeners.values()) assert.equal(set.size, 0);

  // Headless null guard never throws
  const noop = QuizLab.bindHuffmanHighlight(null);
  noop.highlight('A');
  noop.clear();
  noop.destroy();
});

test('(#17 Nordic Slate & Sapphire Ink) QuizLab SVGs emit CSS-var ink tokens with Nordic Slate & Sapphire hex fallbacks', () => {
  const wave = QuizLab.renderInteractiveLineCodeSVG('110000', 'hdb3', { highlightCol: 1 });
  assert.ok(wave.includes('var(--qm-wave-ink, #0F172A)'));
  assert.ok(wave.includes('var(--qm-wave-accent, #2563EB)'));
  assert.ok(wave.includes('var(--qm-wave-vermilion, #E11D48)'));
  assert.ok(wave.includes('var(--qm-wave-matcha, #059669)'));
  assert.ok(wave.includes('var(--qm-wave-grid, #E2E8F0)'));
  assert.ok(wave.includes('var(--qm-wave-axis, #94A3B8)'));
  assert.ok(wave.includes('var(--qm-wave-label, #475569)'));

  const huff = QuizLab.renderHuffmanTreeSVG(QuizVerifier.buildHuffman({ A: 17, B: 12, C: 12, D: 27, E: 32 }));
  assert.ok(huff.includes('var(--qm-wave-ink, #0F172A)'));
  assert.ok(huff.includes('var(--qm-wave-accent, #2563EB)'));
  assert.ok(huff.includes('var(--qm-wave-ochre, #D97706)'));
  assert.ok(huff.includes('var(--qm-wave-badge-bg, #1E293B)'));
  assert.ok(huff.includes('var(--qm-wave-badge-fg, #F8FAFC)'));

  const pcm = QuizLab.renderSamplingQuantizationSVG({ freqHz: 5, sampleRateHz: 6, bits: 3, durationSec: 1 });
  assert.ok(pcm.includes('var(--qm-wave-ink, #0F172A)'));
  assert.ok(pcm.includes('var(--qm-wave-vermilion, #E11D48)'));
  assert.ok(pcm.includes('var(--qm-wave-ochre, #D97706)'));

  const pkt = QuizLab.renderPacketTimelineSVG({ mode: 'full_duplex', packetsA: 11, packetsB: 8 });
  assert.ok(pkt.svg.includes('var(--qm-wave-accent, #2563EB)'));
  assert.ok(pkt.svg.includes('var(--qm-wave-ochre, #D97706)'));

  const flt = QuizLab.renderFilterResponseSVG('lowpass', 3400);
  assert.ok(flt.includes('var(--qm-wave-ink, #0F172A)'));
  assert.ok(flt.includes('var(--qm-wave-vermilion, #E11D48)'));
});
