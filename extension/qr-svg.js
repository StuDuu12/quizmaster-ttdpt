/* Zero-dependency ISO/IEC 18004 Byte-mode QR Code encoder and SVG renderer.
   Supports Versions 1-8, ECC-L and ECC-M, standard finder/alignment/timing/format/version
   patterns, and full 4-rule penalty mask selection.
   Exposed as globalThis.QuizQR and module.exports. */
(function (root) {
  'use strict';

  // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGaloisField() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const rootVal = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], rootVal);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
      rem[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // Pure-JS UTF-8 encoder (safe even in minimal VM sandboxes).
  function encodeUtf8(str) {
    const s = String(str ?? '');
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          c = ((c - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  // ISO/IEC 18004 Table 9 & Annex E for Versions 1-8, ECC-L and ECC-M.
  // Each block tuple is [blockCount, dataCodewordsPerBlock, ecCodewordsPerBlock].
  const VERSION_SPECS = {
    1: { align: [], L: [[1, 19, 7]], M: [[1, 16, 10]] },
    2: { align: [6, 18], L: [[1, 34, 10]], M: [[1, 28, 16]] },
    3: { align: [6, 22], L: [[1, 55, 15]], M: [[1, 44, 26]] },
    4: { align: [6, 26], L: [[1, 80, 20]], M: [[2, 32, 18]] },
    5: { align: [6, 30], L: [[1, 108, 26]], M: [[2, 43, 24]] },
    6: { align: [6, 34], L: [[2, 68, 18]], M: [[4, 27, 16]] },
    7: { align: [6, 22, 38], L: [[2, 78, 20]], M: [[4, 31, 18]] },
    8: { align: [6, 24, 42], L: [[2, 97, 24]], M: [[2, 38, 22], [2, 39, 22]] }
  };

  // ISO/IEC 18004 Table 12 format indicator bits: L = 01, M = 00
  const ECC_INDICATOR = { L: 0b01, M: 0b00 };

  function totalDataCodewords(version, ecc) {
    const blocks = VERSION_SPECS[version]?.[ecc];
    if (!blocks) return 0;
    return blocks.reduce((sum, [count, dataCw]) => sum + count * dataCw, 0);
  }

  // BCH(15, 5) format information with generator 0x537 and XOR mask 0x5412.
  function formatInfoBits(ecc, mask) {
    const data = ((ECC_INDICATOR[ecc] & 3) << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i;
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  // BCH(18, 6) version information for Versions >= 7 (generator 0x1f25).
  function versionInfoBits(version) {
    let rem = version << 12;
    for (let i = 5; i >= 0; i--) {
      if ((rem >>> (i + 12)) & 1) rem ^= 0x1f25 << i;
    }
    return (version << 12) | rem;
  }

  function selectVersionAndEcc(byteLen, opts = {}) {
    const reqEcc = String(opts.ecc || 'M').toUpperCase() === 'L' ? 'L' : 'M';
    const minVersion = Math.max(1, Math.min(8, Number(opts.minVersion || 1)));
    const maxVersion = Math.max(minVersion, Math.min(8, Number(opts.maxVersion || 8)));
    // Byte mode overhead for Versions 1-8: 4-bit mode (0100) + 8-bit length = 12 bits -> ceil((12 + 8*n)/8) = n + 2 bytes.
    const neededDataCw = byteLen + 2;

    for (let v = minVersion; v <= maxVersion; v++) {
      if (totalDataCodewords(v, reqEcc) >= neededDataCw) {
        return { version: v, ecc: reqEcc };
      }
    }
    if (reqEcc === 'M' && !opts.strictEcc) {
      for (let v = minVersion; v <= maxVersion; v++) {
        if (totalDataCodewords(v, 'L') >= neededDataCw) {
          return { version: v, ecc: 'L' };
        }
      }
    }
    throw new Error(`Dữ liệu quá dài cho mã QR (${byteLen} byte).`);
  }

  function buildDataCodewords(bytes, totalDataCw) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8); // 8-bit char count for Versions 1-9
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxBits = totalDataCw * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (codewords.length < totalDataCw) {
      codewords.push(padBytes[padIdx & 1]);
      padIdx++;
    }
    return new Uint8Array(codewords);
  }

  function interleaveBlocks(dataCodewords, version, ecc) {
    const groups = VERSION_SPECS[version][ecc];
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    let maxDataLen = 0;
    let maxEcLen = 0;

    for (const [count, dataLen, ecLen] of groups) {
      for (let b = 0; b < count; b++) {
        const slice = dataCodewords.subarray(offset, offset + dataLen);
        offset += dataLen;
        dataBlocks.push(slice);
        ecBlocks.push(rsEncode(slice, ecLen));
        if (dataLen > maxDataLen) maxDataLen = dataLen;
        if (ecLen > maxEcLen) maxEcLen = ecLen;
      }
    }

    const out = [];
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) {
        if (i < blk.length) out.push(blk[i]);
      }
    }
    for (let i = 0; i < maxEcLen; i++) {
      for (const blk of ecBlocks) {
        if (i < blk.length) out.push(blk[i]);
      }
    }
    return new Uint8Array(out);
  }

  function createBaseMatrix(version) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunction[r][c] = 1;
    };

    // Finder patterns (7x7) + 1-module white separators
    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const dark = dist !== 2 && dist !== 4;
          setFunc(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      const dark = (i % 2) === 0;
      setFunc(6, i, dark);
      setFunc(i, 6, dark);
    }

    // Alignment patterns
    const centers = VERSION_SPECS[version].align;
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        const cr = centers[i];
        const cc = centers[j];
        // Skip alignment centers overlapping the 3 finder corners
        if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
          continue;
        }
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }

    // Dark module (ISO/IEC 18004 Section 7.9)
    setFunc(4 * version + 9, 8, true);

    // Reserve format information cells (written after mask selection)
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, false);
    }
    for (let i = 0; i < 7; i++) {
      setFunc(size - 1 - i, 8, false);
    }

    // Version information strips for Versions >= 7
    if (version >= 7) {
      const vBits = versionInfoBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = ((vBits >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { size, modules, isFunction };
  }

  function writeFormatInfo(modules, size, ecc, mask) {
    const bits = formatInfoBits(ecc, mask);
    const bitAt = idx => (bits >>> idx) & 1;

    // Copy 1: around top-left finder (bits 14 down to 0)
    const copy1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = copy1[i];
      modules[r][c] = bitAt(14 - i);
    }

    // Copy 2: bottom-left (bits 14..8) and top-right (bits 7..0)
    for (let i = 0; i < 7; i++) {
      modules[size - 1 - i][8] = bitAt(14 - i);
    }
    for (let i = 0; i < 8; i++) {
      modules[8][size - 8 + i] = bitAt(7 - i);
    }
  }

  function placeDataBits(modules, isFunction, size, allCodewords) {
    const totalBits = allCodewords.length * 8;
    let bitIdx = 0;
    let upward = true;

    for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
      if (rightCol === 6) rightCol = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? (size - 1 - step) : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = rightCol - dx;
          if (isFunction[r][c]) continue;
          let dark = 0;
          if (bitIdx < totalBits) {
            dark = (allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          modules[r][c] = dark;
        }
      }
      upward = !upward;
    }
  }

  const MASK_FNS = [
    (r, c) => ((r + c) % 2) === 0,
    (r) => (r % 2) === 0,
    (_r, c) => (c % 3) === 0,
    (r, c) => ((r + c) % 3) === 0,
    (r, c) => ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) === 0,
    (r, c) => ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0,
    (r, c) => ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0
  ];

  function applyMask(baseModules, isFunction, size, mask) {
    const fn = MASK_FNS[mask];
    const out = Array.from({ length: size }, (_, r) => {
      const row = new Uint8Array(size);
      for (let c = 0; c < size; c++) {
        const bit = baseModules[r][c];
        row[c] = !isFunction[r][c] && fn(r, c) ? (bit ^ 1) : bit;
      }
      return row;
    });
    return out;
  }

  function computePenalty(modules, size) {
    let penalty = 0;

    // Rule 1: 5+ consecutive same-color modules in rows & columns
    for (let r = 0; r < size; r++) {
      let runColor = modules[r][0], runLen = 1;
      for (let c = 1; c < size; c++) {
        if (modules[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = modules[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runColor = modules[0][c], runLen = 1;
      for (let r = 1; r < size; r++) {
        if (modules[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = modules[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // Rule 2: 2x2 blocks of the same color
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 3: Finder-like 1:1:3:1:1 patterns bordered by 4 light modules
    const checkLineFinder = (getBit) => {
      for (let i = 0; i <= size - 11; i++) {
        let bits = 0;
        for (let k = 0; k < 11; k++) bits = (bits << 1) | getBit(i + k);
        if (bits === 0b10111010000 || bits === 0b00001011101) penalty += 40;
      }
    };
    for (let r = 0; r < size; r++) checkLineFinder(c => modules[r][c]);
    for (let c = 0; c < size; c++) checkLineFinder(r => modules[r][c]);

    // Rule 4: Dark/light balance deviation from 50%
    let darkCount = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) darkCount += modules[r][c];
    }
    const pct = (darkCount * 100) / (size * size);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    penalty += k * 10;

    return penalty;
  }

  function encodeMatrix(text, opts = {}) {
    const str = String(text ?? '');
    if (!str.length) throw new Error('Thiếu nội dung để tạo mã QR.');
    const bytes = encodeUtf8(str);
    const { version, ecc } = selectVersionAndEcc(bytes.length, opts);
    const dataCw = buildDataCodewords(bytes, totalDataCodewords(version, ecc));
    const finalCodewords = interleaveBlocks(dataCw, version, ecc);
    const { size, modules: base, isFunction } = createBaseMatrix(version);
    placeDataBits(base, isFunction, size, finalCodewords);

    const fixedMask = opts.mask !== undefined && opts.mask !== null && opts.mask >= 0 && opts.mask <= 7
      ? Number(opts.mask)
      : null;

    let bestMask = 0;
    let bestModules = null;
    let bestPenalty = Infinity;

    const masksToTry = fixedMask !== null ? [fixedMask] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (const m of masksToTry) {
      const candidate = applyMask(base, isFunction, size, m);
      writeFormatInfo(candidate, size, ecc, m);
      const score = computePenalty(candidate, size);
      if (score < bestPenalty) {
        bestPenalty = score;
        bestMask = m;
        bestModules = candidate;
      }
    }

    return {
      version,
      size,
      ecc,
      mask: bestMask,
      modules: bestModules.map(row => Array.from(row))
    };
  }

  function escapeAttr(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderSvg(text, opts = {}) {
    const qr = encodeMatrix(text, opts);
    const quietZone = Math.max(0, Math.min(12, Number(opts.quietZone ?? 4)));
    const total = qr.size + quietZone * 2;
    const px = Math.max(64, Number(opts.size || 200));
    const fg = String(opts.fg || '#18181b');
    const bg = String(opts.bg || '#ffffff');
    const label = String(opts.label || opts.title || 'Mã QR kết nối nhóm QuizMaster');
    const cls = opts.className ? ` class="${escapeAttr(opts.className)}"` : '';

    // Merge consecutive horizontal dark modules into compact SVG path commands.
    const parts = [];
    for (let r = 0; r < qr.size; r++) {
      const row = qr.modules[r];
      let c = 0;
      while (c < qr.size) {
        if (!row[c]) { c++; continue; }
        const start = c;
        while (c < qr.size && row[c]) c++;
        const run = c - start;
        parts.push(`M${start + quietZone},${r + quietZone}h${run}v1h-${run}z`);
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg"${cls} viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="${escapeAttr(label)}"><rect width="${total}" height="${total}" fill="${escapeAttr(bg)}"/><path d="${parts.join('')}" fill="${escapeAttr(fg)}"/></svg>`;
  }

  root.QuizQR = {
    VERSION_SPECS,
    encodeMatrix,
    renderSvg,
    formatInfoBits,
    rsEncode
  };
  if (typeof module !== 'undefined') module.exports = root.QuizQR;
})(typeof globalThis !== 'undefined' ? globalThis : this);
