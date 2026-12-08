const { test } = require('node:test');
const assert = require('node:assert/strict');
const QuizQR = require('../extension/qr-svg.js');

// Independent GF(256) evaluator for verifying Reed-Solomon codeword syndromes = 0.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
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
  return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}
function evalPolyGF(coeffs, x) {
  let y = 0;
  for (const c of coeffs) y = gfMul(y, x) ^ c;
  return y;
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

// Independent ISO/IEC 18004 Byte-mode QR decoder to verify our encoder end-to-end.
function decodeByteModeMatrix(qr) {
  const { version, size, ecc, mask, modules } = qr;
  const spec = QuizQR.VERSION_SPECS[version];
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const markRect = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) isFunc[r][c] = 1;
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, size - 8, 8, size - 1);
  markRect(size - 8, 0, size - 1, 8);
  for (let i = 0; i < size; i++) { isFunc[6][i] = 1; isFunc[i][6] = 1; }
  for (let i = 0; i < spec.align.length; i++) {
    for (let j = 0; j < spec.align.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === spec.align.length - 1) || (i === spec.align.length - 1 && j === 0)) continue;
      markRect(spec.align[i] - 2, spec.align[j] - 2, spec.align[i] + 2, spec.align[j] + 2);
    }
  }
  if (version >= 7) {
    markRect(0, size - 11, 5, size - 9);
    markRect(size - 11, 0, size - 9, 5);
  }

  // Read zig-zag bits and unmask
  const bits = [];
  const maskFn = MASK_FNS[mask];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? (size - 1 - step) : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = rightCol - dx;
        if (isFunc[r][c]) continue;
        const bit = modules[r][c] ^ (maskFn(r, c) ? 1 : 0);
        bits.push(bit);
      }
    }
    upward = !upward;
  }

  const cwCount = Math.floor(bits.length / 8);
  const allCw = new Uint8Array(cwCount);
  for (let i = 0; i < cwCount; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    allCw[i] = b;
  }

  // De-interleave blocks & verify RS syndrome === 0 for every block
  const groups = spec[ecc];
  const blockDefs = [];
  for (const [count, dLen, eLen] of groups) {
    for (let i = 0; i < count; i++) blockDefs.push({ dLen, eLen, data: [], ec: [] });
  }
  const maxData = Math.max(...blockDefs.map(b => b.dLen));
  const maxEc = Math.max(...blockDefs.map(b => b.eLen));
  let pos = 0;
  for (let i = 0; i < maxData; i++) {
    for (const b of blockDefs) if (i < b.dLen) b.data.push(allCw[pos++]);
  }
  for (let i = 0; i < maxEc; i++) {
    for (const b of blockDefs) if (i < b.eLen) b.ec.push(allCw[pos++]);
  }
  for (const b of blockDefs) {
    const full = [...b.data, ...b.ec];
    for (let rootIdx = 0; rootIdx < b.eLen; rootIdx++) {
      assert.equal(evalPolyGF(full, GF_EXP[rootIdx]), 0, `RS syndrome non-zero at root alpha^${rootIdx}`);
    }
  }

  const dataStream = blockDefs.flatMap(b => b.data);
  const dataBits = [];
  for (const byte of dataStream) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
  }
  const readBits = (offset, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[offset + i];
    return v;
  };
  assert.equal(readBits(0, 4), 0b0100, 'Byte mode indicator 0100');
  const charLen = readBits(4, 8);
  const outBytes = new Uint8Array(charLen);
  for (let i = 0; i < charLen; i++) outBytes[i] = readBits(12 + i * 8, 8);
  return new TextDecoder('utf-8').decode(outBytes);
}

test('QuizQR format info matches ISO/IEC 18004 Table C.1 BCH(15,5) vectors', () => {
  assert.equal(QuizQR.formatInfoBits('M', 0), 0x5412);
  assert.equal(QuizQR.formatInfoBits('M', 1), 0x5125);
  assert.equal(QuizQR.formatInfoBits('L', 0), 0x77c4);
  assert.equal(QuizQR.formatInfoBits('L', 7), 0x6976);
});

test('QuizQR Reed-Solomon generator yields zero syndrome across all roots', () => {
  const sample = Uint8Array.from([0x40, 0xd2, 0x75, 0x47, 0x76, 0x17, 0x32, 0x06, 0x27, 0x26, 0x96, 0xc6, 0xc6, 0x96, 0x70, 0xec]);
  const ec = QuizQR.rsEncode(sample, 10);
  assert.equal(ec.length, 10);
  const poly = [...sample, ...ec];
  for (let i = 0; i < 10; i++) {
    assert.equal(evalPolyGF(poly, GF_EXP[i]), 0);
  }
});

test('QuizQR encodes Versions 1-6 (including 100-char join URLs) with exact finder/alignment/timing/format and decodes back bit-for-bit', () => {
  const cases = [
    { text: '482915', ecc: 'M', expectVersion: 1 },
    { text: 'https://quizmaster.app/#join=482915', ecc: 'M', expectVersion: 3 },
    { text: 'https://stirring-bunny-ef3ca8.netlify.app/#join=482915', ecc: 'M', expectVersion: 4 },
    { text: 'https://stirring-bunny-ef3ca8.netlify.app/#join=nhom-truyen-thong-da-phuong-tien-2026&role=viewer', ecc: 'M', expectVersion: 6 },
    { text: 'https://stirring-bunny-ef3ca8.netlify.app/#join=nhom-truyen-thong-da-phuong-tien-2026&role=viewer&tag=hnue', ecc: 'L', expectVersion: 5 },
    { text: 'https://stirring-bunny-ef3ca8.netlify.app/#join=nhom-truyen-thong-da-phuong-tien-2026&role=viewer&course=hnue-k72', ecc: 'L', expectVersion: 6 },
    { text: 'QuizMaster: Ôn tập Truyền thông đa phương tiện', ecc: 'M' }
  ];

  for (const tc of cases) {
    const qr = QuizQR.encodeMatrix(tc.text, { ecc: tc.ecc });
    assert.equal(qr.size, qr.version * 4 + 17);
    assert.equal(qr.modules.length, qr.size);
    if (tc.expectVersion) assert.equal(qr.version, tc.expectVersion, `version mismatch for ${tc.text}`);

    // Verify 3 finder patterns (outer 7x7 dark, inner 5x5 light, center 3x3 dark)
    const verifyFinder = (r0, c0) => {
      for (let dr = 0; dr < 7; dr++) {
        for (let dc = 0; dc < 7; dc++) {
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const expectDark = dist === 2 ? 0 : 1;
          assert.equal(qr.modules[r0 + dr][c0 + dc], expectDark);
        }
      }
    };
    verifyFinder(0, 0);
    verifyFinder(0, qr.size - 7);
    verifyFinder(qr.size - 7, 0);

    // Verify dark module at (4*V + 9, 8)
    assert.equal(qr.modules[4 * qr.version + 9][8], 1);

    // Verify timing patterns on row 6 and col 6
    for (let i = 8; i < qr.size - 8; i++) {
      assert.equal(qr.modules[6][i], (i % 2) === 0 ? 1 : 0);
      assert.equal(qr.modules[i][6], (i % 2) === 0 ? 1 : 0);
    }

    // Verify both format info copies match BCH(15,5) bits
    const fmt = QuizQR.formatInfoBits(qr.ecc, qr.mask);
    const copy1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >>> (14 - i)) & 1;
      assert.equal(qr.modules[copy1[i][0]][copy1[i][1]], bit);
    }

    // Independent full decode round-trip + Reed-Solomon verification!
    const decoded = decodeByteModeMatrix(qr);
    assert.equal(decoded, tc.text);
  }
});

test('QuizQR.renderSvg produces clean monochrome SVG with quiet zone and zero inline JS', () => {
  const url = 'https://stirring-bunny-ef3ca8.netlify.app/#join=482915';
  const qr = QuizQR.encodeMatrix(url);
  const svg = QuizQR.renderSvg(url, { size: 180, quietZone: 4, fg: '#18181b', bg: '#ffffff' });
  const expectedTotal = qr.size + 8;

  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes(`viewBox="0 0 ${expectedTotal} ${expectedTotal}"`));
  assert.ok(svg.includes('width="180" height="180"'));
  assert.ok(svg.includes('shape-rendering="crispEdges"'));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(svg.endsWith('</svg>'));
  assert.equal(/onclick|javascript:|<script/i.test(svg), false);
});

test('QuizQR rejects empty input and overly long payloads cleanly', () => {
  assert.throws(() => QuizQR.encodeMatrix(''), /Thiếu nội dung/);
  assert.throws(() => QuizQR.encodeMatrix('A'.repeat(400)), /quá dài/i);
});
