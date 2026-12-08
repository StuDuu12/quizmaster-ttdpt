/* Zero-dependency IndexedDB storage layer with automatic in-memory fallback.
   Stores: images (#21), audit (#24), snapshots (#30), fsrs (#17), outbox (#23), notes (v3), meta (v3).
   Exposed as globalThis.QuizDB and module.exports. */
(function (root) {
  'use strict';

  const DB_NAME = 'quizmaster_pro_v2';
  const DB_VERSION = 2;
  const STORES = ['images', 'audit', 'snapshots', 'fsrs', 'outbox', 'notes', 'meta'];
  const MAX_SNAPSHOTS = 5;

  const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  // Pure-JS UTF-8 encoder (works even in minimal VM sandboxes without TextEncoder).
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

  // Standard FIPS 180-4 SHA-256 pure-JS implementation for deterministic checksums everywhere.
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function sha256Sync(str) {
    const bytes = encodeUtf8(str);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    view.setUint32(paddedLen - 8, hi, false);
    view.setUint32(paddedLen - 4, lo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const w15 = w[i - 15], w2 = w[i - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('');
  }

  async function sha256Hex(str) {
    try {
      const subtle = (root.crypto || (typeof require !== 'undefined' ? require('node:crypto').webcrypto : null))?.subtle;
      if (subtle && typeof subtle.digest === 'function') {
        const digest = await subtle.digest('SHA-256', encodeUtf8(str));
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch {}
    return sha256Sync(str);
  }

  function bytesToBase64(uint8) {
    const bytes = uint8 instanceof Uint8Array ? uint8 : new Uint8Array(uint8);
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let out = '';
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < len ? bytes[i + 1] : 0;
      const b2 = i + 2 < len ? bytes[i + 2] : 0;
      const triplet = (b0 << 16) | (b1 << 8) | b2;
      out += BASE64_CHARS[(triplet >>> 18) & 63];
      out += BASE64_CHARS[(triplet >>> 12) & 63];
      out += i + 1 < len ? BASE64_CHARS[(triplet >>> 6) & 63] : '=';
      out += i + 2 < len ? BASE64_CHARS[triplet & 63] : '=';
    }
    return out;
  }

  function decodeUtf8(uint8) {
    const bytes = uint8 instanceof Uint8Array ? uint8 : new Uint8Array(uint8);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    let out = '';
    for (let i = 0; i < bytes.length;) {
      const b0 = bytes[i++];
      if (b0 < 0x80) out += String.fromCharCode(b0);
      else if ((b0 & 0xe0) === 0xc0) {
        const b1 = bytes[i++] & 0x3f;
        out += String.fromCharCode(((b0 & 0x1f) << 6) | b1);
      } else if ((b0 & 0xf0) === 0xe0) {
        const b1 = bytes[i++] & 0x3f, b2 = bytes[i++] & 0x3f;
        out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
      } else {
        const b1 = bytes[i++] & 0x3f, b2 = bytes[i++] & 0x3f, b3 = bytes[i++] & 0x3f;
        let cp = (((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3) - 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  const BASE64_LOOKUP = (() => {
    const map = new Int16Array(128).fill(-1);
    for (let i = 0; i < BASE64_CHARS.length; i++) map[BASE64_CHARS.charCodeAt(i)] = i;
    return map;
  })();

  function base64ToBytes(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      const buf = Buffer.from(clean, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const len = clean.length;
    const out = [];
    for (let i = 0; i < len; i += 4) {
      const c0 = BASE64_LOOKUP[clean.charCodeAt(i) & 127];
      const c1 = BASE64_LOOKUP[clean.charCodeAt(i + 1) & 127];
      const c2 = i + 2 < len && clean[i + 2] !== '=' ? BASE64_LOOKUP[clean.charCodeAt(i + 2) & 127] : -1;
      const c3 = i + 3 < len && clean[i + 3] !== '=' ? BASE64_LOOKUP[clean.charCodeAt(i + 3) & 127] : -1;
      if (c0 < 0 || c1 < 0) break;
      out.push((c0 << 2) | (c1 >> 4));
      if (c2 >= 0) out.push(((c1 & 15) << 4) | (c2 >> 2));
      if (c3 >= 0) out.push(((c2 & 3) << 6) | c3);
    }
    return new Uint8Array(out);
  }

  function getWebCrypto() {
    if (root.crypto?.subtle && typeof root.crypto.getRandomValues === 'function') return root.crypto;
    if (typeof require !== 'undefined') {
      try {
        const wc = require('node:crypto').webcrypto;
        if (wc?.subtle && typeof wc.getRandomValues === 'function') return wc;
      } catch {}
    }
    return null;
  }

  async function runStreamTransform(bytes, streamCtor) {
    const stream = new streamCtor('gzip');
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(bytes).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks = [];
    let totalLen = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(u8);
      totalLen += u8.byteLength;
    }
    await writePromise;
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  async function compressJson(obj, opts = {}) {
    const jsonText = JSON.stringify(obj === undefined ? null : obj);
    const rawBytes = encodeUtf8(jsonText);
    const CS = opts.CompressionStream !== undefined
      ? opts.CompressionStream
      : (typeof root.CompressionStream === 'function' ? root.CompressionStream : (typeof CompressionStream === 'function' ? CompressionStream : null));
    if (typeof CS === 'function') {
      try {
        const compressed = await runStreamTransform(rawBytes, CS);
        return {
          encoding: 'gzip',
          data: bytesToBase64(compressed),
          rawBytes: rawBytes.byteLength,
          compressedBytes: compressed.byteLength,
          ratio: rawBytes.byteLength ? Math.round((compressed.byteLength / rawBytes.byteLength) * 1000) / 1000 : 1
        };
      } catch {}
    }
    return {
      encoding: 'raw',
      data: jsonText,
      rawBytes: rawBytes.byteLength,
      compressedBytes: rawBytes.byteLength,
      ratio: 1
    };
  }

  async function gunzipBytes(bytes, opts = {}) {
    const DS = opts.DecompressionStream !== undefined
      ? opts.DecompressionStream
      : (typeof root.DecompressionStream === 'function' ? root.DecompressionStream : (typeof DecompressionStream === 'function' ? DecompressionStream : null));
    if (typeof DS === 'function') {
      return runStreamTransform(bytes, DS);
    }
    if (typeof require !== 'undefined') {
      const zlib = require('node:zlib');
      const res = zlib.gunzipSync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return new Uint8Array(res.buffer, res.byteOffset, res.byteLength);
    }
    throw new Error('Trình duyệt không hỗ trợ giải nén gzip (DecompressionStream).');
  }

  async function decompressJson(blobOrBase64, opts = {}) {
    if (blobOrBase64 === null || blobOrBase64 === undefined) return null;
    if (typeof blobOrBase64 === 'object' && !(blobOrBase64 instanceof Uint8Array) && !(blobOrBase64 instanceof ArrayBuffer) && typeof blobOrBase64.arrayBuffer !== 'function') {
      if (blobOrBase64.encoding === 'raw') return JSON.parse(String(blobOrBase64.data ?? 'null'));
      if (blobOrBase64.encoding === 'gzip') {
        const raw = await gunzipBytes(base64ToBytes(blobOrBase64.data), opts);
        return JSON.parse(decodeUtf8(raw));
      }
      return cloneData(blobOrBase64);
    }

    let bytes = null;
    if (typeof blobOrBase64 === 'string') {
      const trimmed = blobOrBase64.trim();
      if (!trimmed) return null;
      if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"') || /^(true|false|null|-?\d)/.test(trimmed)) {
        try { return JSON.parse(trimmed); } catch {}
      }
      bytes = base64ToBytes(trimmed);
    } else if (typeof blobOrBase64.arrayBuffer === 'function') {
      bytes = new Uint8Array(await blobOrBase64.arrayBuffer());
    } else if (blobOrBase64 instanceof ArrayBuffer) {
      bytes = new Uint8Array(blobOrBase64);
    } else if (blobOrBase64 instanceof Uint8Array) {
      bytes = blobOrBase64;
    } else {
      throw new Error('Định dạng dữ liệu nén không hợp lệ.');
    }

    if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const decompressed = await gunzipBytes(bytes, opts);
      return JSON.parse(decodeUtf8(decompressed));
    }
    return JSON.parse(decodeUtf8(bytes));
  }

  // ---------- (v3.0.0) PIN Vault API: PBKDF2 + AES-GCM ----------
  async function deriveVaultKey(wc, pin, salt, iterations) {
    const keyMaterial = await wc.subtle.importKey(
      'raw',
      encodeUtf8(String(pin)),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return wc.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  const vault = {
    async encryptSecret(plaintext, pin, opts = {}) {
      const pinStr = String(pin ?? '');
      if (!pinStr.length) throw new Error('Vui lòng nhập mã PIN để khóa dữ liệu.');
      const wc = getWebCrypto();
      if (!wc) throw new Error('WebCrypto không khả dụng trong môi trường hiện tại.');
      const iterations = Math.max(10000, Number(opts.iterations || 100000));
      const salt = new Uint8Array(16);
      const iv = new Uint8Array(12);
      wc.getRandomValues(salt);
      wc.getRandomValues(iv);
      const key = await deriveVaultKey(wc, pinStr, salt, iterations);
      const ctBuf = await wc.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        encodeUtf8(String(plaintext ?? ''))
      );
      return {
        v: 1,
        alg: 'AES-GCM',
        kdf: 'PBKDF2',
        hash: 'SHA-256',
        iterations,
        salt: bytesToBase64(salt),
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(ctBuf))
      };
    },
    async decryptSecret(payload, pin) {
      const pinStr = String(pin ?? '');
      if (!pinStr.length) throw new Error('Vui lòng nhập mã PIN để mở khóa.');
      const wc = getWebCrypto();
      if (!wc) throw new Error('WebCrypto không khả dụng trong môi trường hiện tại.');
      const env = typeof payload === 'string' ? JSON.parse(payload) : payload;
      if (!env || !env.salt || !env.iv || !env.ct) {
        throw new Error('Dữ liệu két PIN không hợp lệ.');
      }
      const salt = base64ToBytes(env.salt);
      const iv = base64ToBytes(env.iv);
      const ct = base64ToBytes(env.ct);
      const iterations = Math.max(1000, Number(env.iterations || 100000));
      const key = await deriveVaultKey(wc, pinStr, salt, iterations);
      try {
        const plainBuf = await wc.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
        return decodeUtf8(new Uint8Array(plainBuf));
      } catch {
        throw new Error('Mã PIN không đúng hoặc dữ liệu mã hóa bị hỏng.');
      }
    }
  };

  function estimateDataUrlBytes(dataUrl) {
    const s = String(dataUrl || '');
    const comma = s.indexOf(',');
    if (comma < 0) return s.length;
    const header = s.slice(0, comma);
    const body = s.slice(comma + 1).trim();
    if (/;base64$/i.test(header)) {
      const padding = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0;
      return Math.max(0, Math.floor((body.length * 3) / 4) - padding);
    }
    return body.length;
  }

  function canonicalStringify(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(v => canonicalStringify(v === undefined ? null : v)).join(',') + ']';
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}';
  }

  function cloneData(val) {
    if (val === undefined) return undefined;
    if (val === null || typeof val !== 'object') return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch {
      return val;
    }
  }

  let idSeq = 0;
  function makeId(prefix) {
    idSeq = (idSeq + 1) % 1000000;
    return `${prefix}_${String(Date.now()).padStart(14, '0')}_${String(idSeq).padStart(6, '0')}`;
  }

  function guessMimeFromUrl(url) {
    const clean = String(url || '').split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
    if (clean.endsWith('.webp')) return 'image/webp';
    if (clean.endsWith('.gif')) return 'image/gif';
    if (clean.endsWith('.svg')) return 'image/svg+xml';
    if (clean.endsWith('.bmp')) return 'image/bmp';
    return 'image/png';
  }

  function inferAuditAction(prev, next) {
    if (!next || next.deleted) return 'delete';
    if (!prev || prev.deleted) return 'create';
    if (next.locked && !prev.locked) return 'lock';
    if (!next.locked && prev.locked) return 'unlock';
    return 'update';
  }

  function keyPathOf(storeName) {
    if (storeName === 'images') return 'url';
    if (storeName === 'fsrs' || storeName === 'notes') return 'key';
    return 'id';
  }

  function createQuizDB(options = {}) {
    const dbName = options.dbName || DB_NAME;
    const idbFactory = options.indexedDB !== undefined
      ? options.indexedDB
      : (typeof root.indexedDB !== 'undefined' ? root.indexedDB : null);

    let mode = 'uninitialized'; // 'indexeddb' | 'memory'
    let dbPromise = null;
    const mem = new Map(STORES.map(s => [s, new Map()]));

    function fallbackMemory() {
      mode = 'memory';
      return null;
    }

    function openDB() {
      if (mode === 'memory') return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      if (!idbFactory || typeof idbFactory.open !== 'function') {
        return Promise.resolve(fallbackMemory());
      }
      dbPromise = new Promise(resolve => {
        try {
          const req = idbFactory.open(dbName, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('images')) {
              db.createObjectStore('images', { keyPath: 'url' });
            }
            if (!db.objectStoreNames.contains('audit')) {
              const s = db.createObjectStore('audit', { keyPath: 'id' });
              if (typeof s.createIndex === 'function') {
                s.createIndex('by_key', 'key', { unique: false });
                s.createIndex('by_at', 'at', { unique: false });
              }
            }
            if (!db.objectStoreNames.contains('snapshots')) {
              const s = db.createObjectStore('snapshots', { keyPath: 'id' });
              if (typeof s.createIndex === 'function') {
                s.createIndex('by_createdAt', 'createdAt', { unique: false });
              }
            }
            if (!db.objectStoreNames.contains('fsrs')) {
              db.createObjectStore('fsrs', { keyPath: 'key' });
            }
            if (!db.objectStoreNames.contains('outbox')) {
              const s = db.createObjectStore('outbox', { keyPath: 'id' });
              if (typeof s.createIndex === 'function') {
                s.createIndex('by_createdAt', 'createdAt', { unique: false });
              }
            }
            if (!db.objectStoreNames.contains('notes')) {
              const s = db.createObjectStore('notes', { keyPath: 'key' });
              if (typeof s.createIndex === 'function') {
                s.createIndex('by_updatedAt', 'updatedAt', { unique: false });
              }
            }
            if (!db.objectStoreNames.contains('meta')) {
              db.createObjectStore('meta', { keyPath: 'id' });
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            mode = 'indexeddb';
            if (db && typeof db === 'object') {
              db.onversionchange = () => {
                try { db.close(); } catch {}
                dbPromise = null;
              };
            }
            resolve(db);
          };
          req.onerror = () => {
            dbPromise = null;
            resolve(fallbackMemory());
          };
          req.onblocked = () => {
            dbPromise = null;
            resolve(fallbackMemory());
          };
        } catch {
          dbPromise = null;
          resolve(fallbackMemory());
        }
      });
      return dbPromise;
    }

    function idbReq(request) {
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
      });
    }

    async function tx(storeName, txMode, fn) {
      if (!STORES.includes(storeName)) throw new Error(`Unknown store: ${storeName}`);
      const db = await openDB();
      if (!db) return fn(null, mem.get(storeName));
      return new Promise((resolve, reject) => {
        let settled = false;
        let txDone = false;
        let fnDone = false;
        let result;
        const failTx = err => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const maybeResolve = () => {
          if (!settled && txDone && fnDone) {
            settled = true;
            resolve(result);
          }
        };
        try {
          const transaction = db.transaction(storeName, txMode);
          const store = transaction.objectStore(storeName);
          transaction.oncomplete = () => { txDone = true; maybeResolve(); };
          transaction.onerror = () => failTx(transaction.error || new Error('IndexedDB transaction failed'));
          transaction.onabort = () => failTx(transaction.error || new Error('IndexedDB transaction aborted'));
          Promise.resolve(fn(store, null)).then(
            val => { result = val; fnDone = true; maybeResolve(); },
            err => {
              try { transaction.abort(); } catch {}
              failTx(err);
            }
          );
        } catch (err) {
          failTx(err);
        }
      });
    }

    async function putRecord(storeName, record) {
      const kp = keyPathOf(storeName);
      const safe = cloneData(record);
      return tx(storeName, 'readwrite', (store, map) => {
        if (!store) {
          map.set(safe[kp], safe);
          return cloneData(safe);
        }
        return idbReq(store.put(safe)).then(() => cloneData(safe));
      });
    }

    async function getRecord(storeName, key) {
      return tx(storeName, 'readonly', (store, map) => {
        if (!store) {
          const hit = map.get(key);
          return hit !== undefined ? cloneData(hit) : null;
        }
        return idbReq(store.get(key)).then(res => (res !== undefined ? cloneData(res) : null));
      });
    }

    async function getAllRecords(storeName) {
      return tx(storeName, 'readonly', (store, map) => {
        if (!store) return [...map.values()].map(cloneData);
        if (typeof store.getAll === 'function') {
          return idbReq(store.getAll()).then(list => (Array.isArray(list) ? list.map(cloneData) : []));
        }
        return new Promise((resolve, reject) => {
          const out = [];
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) { out.push(cloneData(cursor.value)); cursor.continue(); }
            else resolve(out);
          };
          req.onerror = () => reject(req.error || new Error('Cursor failed'));
        });
      });
    }

    async function deleteRecord(storeName, key) {
      return tx(storeName, 'readwrite', (store, map) => {
        if (!store) return map.delete(key);
        return new Promise((resolve, reject) => {
          const getReq = store.get(key);
          getReq.onerror = () => reject(getReq.error || new Error('IndexedDB get failed'));
          getReq.onsuccess = () => {
            if (getReq.result === undefined) {
              resolve(false);
              return;
            }
            const delReq = store.delete(key);
            delReq.onerror = () => reject(delReq.error || new Error('IndexedDB delete failed'));
            delReq.onsuccess = () => resolve(true);
          };
        });
      });
    }

    async function clearStore(storeName) {
      return tx(storeName, 'readwrite', (store, map) => {
        if (!store) { map.clear(); return true; }
        return idbReq(store.clear()).then(() => true);
      });
    }

    // ---------- (#21) Image Cache API ----------
    async function cacheImage(url, dataUrl, meta = {}) {
      const cleanUrl = String(url || '').trim();
      const cleanDataUrl = String(dataUrl || '').trim();
      if (!cleanUrl) throw new Error('Thiếu URL ảnh để lưu bộ nhớ đệm.');
      if (!cleanDataUrl) throw new Error('Thiếu dữ liệu ảnh (dataUrl).');
      const mimeMatch = cleanDataUrl.match(/^data:([^;,]+);base64,/i);
      const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : (meta?.mimeType || guessMimeFromUrl(cleanUrl));
      const bytes = Number.isFinite(meta?.bytes) ? meta.bytes : estimateDataUrlBytes(cleanDataUrl);
      const hash = meta?.hash || await sha256Hex(cleanDataUrl);
      const record = {
        url: cleanUrl,
        dataUrl: cleanDataUrl,
        mimeType,
        bytes,
        hash,
        cachedAt: new Date().toISOString(),
        meta: meta && typeof meta === 'object' ? cloneData(meta) : {}
      };
      return putRecord('images', record);
    }

    async function getImage(url) {
      const cleanUrl = String(url || '').trim();
      if (!cleanUrl) return null;
      return getRecord('images', cleanUrl);
    }

    async function hasImage(url) {
      const rec = await getImage(url);
      return !!(rec && rec.dataUrl);
    }

    async function listImageStats() {
      const list = await getAllRecords('images');
      let totalBytes = 0;
      let oldestAt = null;
      let newestAt = null;
      for (const rec of list) {
        totalBytes += Number(rec.bytes || estimateDataUrlBytes(rec.dataUrl) || 0);
        if (rec.cachedAt) {
          if (!oldestAt || rec.cachedAt < oldestAt) oldestAt = rec.cachedAt;
          if (!newestAt || rec.cachedAt > newestAt) newestAt = rec.cachedAt;
        }
      }
      list.sort((a, b) => String(b.cachedAt || '').localeCompare(String(a.cachedAt || '')));
      return {
        count: list.length,
        totalBytes,
        totalKB: Math.round((totalBytes / 1024) * 100) / 100,
        totalMB: Math.round((totalBytes / (1024 * 1024)) * 1000) / 1000,
        urls: list.map(r => r.url),
        oldestAt,
        newestAt
      };
    }

    async function fetchAndCacheImage(url, fetchImpl = root.fetch?.bind(root), opts = {}) {
      const cleanUrl = String(url || '').trim();
      if (!cleanUrl) throw new Error('Thiếu URL ảnh.');
      if (!opts.force) {
        const cached = await getImage(cleanUrl);
        if (cached?.dataUrl) return { ...cached, cached: true, fromCache: true };
      }
      if (cleanUrl.startsWith('data:image/')) {
        const saved = await cacheImage(cleanUrl, cleanUrl, { ...(opts.meta || {}), source: 'inline' });
        return { ...saved, cached: true, fromCache: false };
      }
      if (typeof fetchImpl !== 'function') throw new Error('Không có hàm fetch để tải ảnh.');
      const res = await fetchImpl(cleanUrl, { credentials: opts.credentials || 'include' });
      if (!res || !res.ok) {
        const status = res?.status || 0;
        throw new Error(`Không tải được ảnh (HTTP ${status}).`);
      }
      const headerMime = String(res.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
      if (headerMime && (headerMime.startsWith('text/html') || headerMime === 'application/json')) {
        throw new Error(`Phản hồi không phải định dạng ảnh (${headerMime}).`);
      }
      let bytes;
      if (typeof res.arrayBuffer === 'function') {
        bytes = new Uint8Array(await res.arrayBuffer());
      } else if (typeof res.bytes === 'function') {
        bytes = new Uint8Array(await res.bytes());
      } else if (typeof res.blob === 'function') {
        const blob = await res.blob();
        bytes = new Uint8Array(await blob.arrayBuffer());
      } else {
        throw new Error('Phản hồi fetch không hỗ trợ đọc dữ liệu nhị phân.');
      }
      if (!bytes.byteLength) throw new Error('Dữ liệu ảnh trống.');
      const mimeType = headerMime && headerMime.startsWith('image/') ? headerMime : guessMimeFromUrl(cleanUrl);
      const dataUrl = `data:${mimeType};base64,${bytesToBase64(bytes)}`;
      const saved = await cacheImage(cleanUrl, dataUrl, {
        ...(opts.meta || {}),
        mimeType,
        bytes: bytes.byteLength,
        source: 'fetch'
      });
      return { ...saved, cached: true, fromCache: false };
    }

    // ---------- (#24) Audit Trail API ----------
    async function recordAudit(key, entry = {}) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) throw new Error('Thiếu khóa câu hỏi để ghi lịch sử.');
      const prev = entry.prev !== undefined ? cloneData(entry.prev) : null;
      const next = entry.next !== undefined ? cloneData(entry.next) : null;
      const record = {
        id: entry.id || makeId('aud'),
        key: cleanKey,
        prev,
        next,
        by: String(entry.by || next?.by || prev?.by || 'user'),
        model: String(entry.model || next?.model || prev?.model || ''),
        action: String(entry.action || inferAuditAction(prev, next)),
        at: entry.at || new Date().toISOString(),
        rev: Number(entry.rev !== undefined ? entry.rev : (next?.rev ?? prev?.rev ?? 0)),
        note: String(entry.note || '')
      };
      return putRecord('audit', record);
    }

    function compareAuditDesc(a, b) {
      const atCmp = String(b.at || '').localeCompare(String(a.at || ''));
      if (atCmp !== 0) return atCmp;
      return String(b.id || '').localeCompare(String(a.id || ''));
    }

    async function getHistory(key, limit = 20) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey || limit <= 0) return [];
      const db = await openDB();
      let list;
      if (db) {
        list = await tx('audit', 'readonly', store => {
          if (typeof store.index === 'function') {
            try {
              const idx = store.index('by_key');
              if (typeof idx.getAll === 'function') {
                return idbReq(idx.getAll(cleanKey)).then(arr => (Array.isArray(arr) ? arr.map(cloneData) : []));
              }
            } catch {}
          }
          return idbReq(store.getAll()).then(arr => (Array.isArray(arr) ? arr.filter(r => r.key === cleanKey).map(cloneData) : []));
        });
      } else {
        list = [...mem.get('audit').values()].filter(r => r.key === cleanKey).map(cloneData);
      }
      list.sort(compareAuditDesc);
      return list.slice(0, limit);
    }

    async function getRecentAudits(limit = 50) {
      if (limit <= 0) return [];
      const list = await getAllRecords('audit');
      list.sort(compareAuditDesc);
      return list.slice(0, limit);
    }

    // ---------- (#30) Rolling Snapshot Backup API ----------
    function summarizeSnapshotPayload(payload) {
      if (!payload || typeof payload !== 'object') return {};
      const countMap = v => (Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0));
      return {
        rawCount: countMap(payload.quizmaster_raw_bank || payload.raw),
        bankCount: countMap(payload.quizmaster_bank || payload.bank),
        answerCount: countMap(payload.quizmaster_ai_answers || payload.answers),
        attemptCount: countMap(payload.quizmaster_attempts || payload.attempts)
      };
    }

    function compareSnapshotDesc(a, b) {
      const atCmp = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      if (atCmp !== 0) return atCmp;
      return String(b.id || '').localeCompare(String(a.id || ''));
    }

    async function computeChecksum(payload) {
      return sha256Hex(canonicalStringify(payload ?? null));
    }

    async function saveSnapshot(label, payload, opts = {}) {
      const id = makeId('snap');
      const createdAt = new Date().toISOString();
      const safePayload = cloneData(payload ?? {});
      const serialized = canonicalStringify(safePayload);
      const checksum = await sha256Hex(serialized);
      const sizeBytes = encodeUtf8(serialized).byteLength;
      const cleanLabel = String(label || '').trim() || `Bản sao lưu ${createdAt.slice(0, 19).replace('T', ' ')}`;
      const meta = { ...summarizeSnapshotPayload(safePayload), ...(opts.meta || {}) };
      const record = {
        id,
        label: cleanLabel,
        createdAt,
        checksum,
        sizeBytes,
        meta,
        payload: safePayload
      };
      await putRecord('snapshots', record);

      // Keep rolling newest N snapshots (default 5).
      const keep = Math.max(1, Number(opts.maxSnapshots || MAX_SNAPSHOTS));
      const all = await getAllRecords('snapshots');
      all.sort(compareSnapshotDesc);
      const expired = all.slice(keep);
      for (const old of expired) {
        await deleteRecord('snapshots', old.id);
      }

      return { id, label: cleanLabel, createdAt, checksum, sizeBytes, meta };
    }

    async function listSnapshots() {
      const all = await getAllRecords('snapshots');
      all.sort(compareSnapshotDesc);
      return all.map(({ id, label, createdAt, checksum, sizeBytes, meta }) => ({
        id,
        label,
        createdAt,
        checksum,
        sizeBytes,
        meta: meta || {}
      }));
    }

    async function restoreSnapshot(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) throw new Error('Thiếu mã bản sao lưu cần khôi phục.');
      const record = await getRecord('snapshots', cleanId);
      if (!record) throw new Error(`Không tìm thấy bản sao lưu: ${cleanId}`);
      const expected = await sha256Hex(canonicalStringify(record.payload ?? {}));
      if (expected !== record.checksum) {
        throw new Error('Bản sao lưu không toàn vẹn (sai mã kiểm tra checksum).');
      }
      return {
        id: record.id,
        label: record.label,
        createdAt: record.createdAt,
        checksum: record.checksum,
        sizeBytes: record.sizeBytes,
        meta: record.meta || {},
        verified: true,
        payload: cloneData(record.payload)
      };
    }

    async function deleteSnapshot(id) {
      const cleanId = String(id || '').trim();
      if (!cleanId) return false;
      return deleteRecord('snapshots', cleanId);
    }

    // ---------- (#17 storage) FSRS Progress API ----------
    async function getStudyCard(key) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) return null;
      return getRecord('fsrs', cleanKey);
    }

    async function saveStudyCard(key, card) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) throw new Error('Thiếu khóa câu hỏi cho thẻ ôn tập.');
      if (!card || typeof card !== 'object') throw new Error('Dữ liệu thẻ ôn tập không hợp lệ.');
      const record = {
        ...cloneData(card),
        key: cleanKey,
        updatedAt: card.updatedAt || new Date().toISOString()
      };
      return putRecord('fsrs', record);
    }

    async function getAllStudyCards() {
      const all = await getAllRecords('fsrs');
      const map = {};
      for (const card of all) {
        if (card?.key) map[card.key] = card;
      }
      return map;
    }

    async function clearStudyCards() {
      return clearStore('fsrs');
    }

    // ---------- (#23 offline queue) Outbox API ----------
    async function enqueueOutbox(item) {
      if (!item || typeof item !== 'object') throw new Error('Mục hàng đợi ngoại tuyến không hợp lệ.');
      const record = {
        ...cloneData(item),
        id: item.id || makeId('out'),
        createdAt: item.createdAt || new Date().toISOString(),
        retries: Number(item.retries || 0)
      };
      return putRecord('outbox', record);
    }

    async function listOutbox() {
      const all = await getAllRecords('outbox');
      all.sort((a, b) => {
        const atCmp = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
        if (atCmp !== 0) return atCmp;
        return String(a.id || '').localeCompare(String(b.id || ''));
      });
      return all;
    }

    async function removeOutbox(ids) {
      const list = Array.isArray(ids) ? ids : (ids ? [ids] : []);
      let removed = 0;
      for (const id of list) {
        if (await deleteRecord('outbox', String(id))) removed++;
      }
      return removed;
    }

    // ---------- (v3.0.0) Personal Notes, Tags, Pin & Viewed API ----------
    async function getNote(key) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) return null;
      return getRecord('notes', cleanKey);
    }

    async function saveNote(key, patch = {}) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) throw new Error('Thiếu khóa câu hỏi để lưu ghi chú.');
      const existing = (await getRecord('notes', cleanKey)) || {};
      const nextTagsRaw = patch.tags !== undefined ? patch.tags : existing.tags;
      const tags = Array.isArray(nextTagsRaw)
        ? [...new Set(nextTagsRaw.map(t => String(t || '').trim()).filter(Boolean))]
        : (typeof nextTagsRaw === 'string'
          ? [...new Set(nextTagsRaw.split(',').map(t => t.trim()).filter(Boolean))]
          : []);
      const record = {
        key: cleanKey,
        text: patch.text !== undefined ? String(patch.text ?? '') : String(existing.text || ''),
        tags,
        pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(existing.pinned),
        viewedAt: patch.viewedAt !== undefined ? (patch.viewedAt || null) : (existing.viewedAt || null),
        updatedAt: new Date().toISOString()
      };
      return putRecord('notes', record);
    }

    async function getAllNotes() {
      const all = await getAllRecords('notes');
      const map = {};
      for (const note of all) {
        if (note?.key) map[note.key] = note;
      }
      return map;
    }

    async function deleteNote(key) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) return false;
      return deleteRecord('notes', cleanKey);
    }

    // ---------- (v3.0.0) Daily Study Activity Heatmap API ----------
    const ACTIVITY_META_ID = 'daily_activity';
    const MIGRATION_META_ID = 'schema_migrations';

    function formatDateKey(ms = Date.now()) {
      const d = new Date(ms);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }

    async function recordDailyActivity(dateKey, delta = 1) {
      const key = String(dateKey || '').trim() || formatDateKey();
      const existing = (await getRecord('meta', ACTIVITY_META_ID)) || { id: ACTIVITY_META_ID, days: {} };
      const days = { ...(existing.days || {}) };
      const cur = days[key] && typeof days[key] === 'object'
        ? { ...days[key] }
        : { count: Number(days[key] || 0) };

      if (typeof delta === 'number') {
        cur.count = Math.max(0, Number(cur.count || 0) + delta);
      } else if (delta && typeof delta === 'object') {
        let added = 0;
        for (const [field, val] of Object.entries(delta)) {
          const n = Number(val || 0);
          if (!Number.isFinite(n)) continue;
          if (field === 'count') {
            added += n;
          } else {
            cur[field] = Math.max(0, Number(cur[field] || 0) + n);
            if (delta.count === undefined) added += n;
          }
        }
        cur.count = Math.max(0, Number(cur.count || 0) + added);
      }
      days[key] = cur;
      await putRecord('meta', { id: ACTIVITY_META_ID, days, updatedAt: new Date().toISOString() });
      return { dateKey: key, count: cur.count, entry: cur };
    }

    async function getActivityHeatmap(daysCount = 30, nowMs = Date.now()) {
      const count = Math.max(1, Math.min(365, Number(daysCount || 30)));
      const record = (await getRecord('meta', ACTIVITY_META_ID)) || { days: {} };
      const rawDays = record.days || {};
      const dayMs = 24 * 60 * 60 * 1000;
      const list = [];
      const map = {};
      let total = 0;
      let activeDays = 0;

      for (let offset = count - 1; offset >= 0; offset--) {
        const dk = formatDateKey(nowMs - offset * dayMs);
        const entry = rawDays[dk];
        const c = typeof entry === 'number' ? entry : Number(entry?.count || 0);
        const details = entry && typeof entry === 'object' ? cloneData(entry) : { count: c };
        list.push({ date: dk, count: c, details });
        map[dk] = c;
        total += c;
        if (c > 0) activeDays++;
      }

      let streak = 0;
      const startIdx = list.length - 1;
      let idx = list[startIdx]?.count > 0 ? startIdx : startIdx - 1;
      while (idx >= 0 && list[idx].count > 0) {
        streak++;
        idx--;
      }

      return { days: list, map, total, activeDays, streak };
    }

    // ---------- (v3.0.0) Schema Migration & Telemetry ----------
    async function migrate() {
      await openDB();
      const existing = (await getRecord('meta', MIGRATION_META_ID)) || {
        id: MIGRATION_META_ID,
        currentVersion: 0,
        history: []
      };
      const prevVer = Number(existing.currentVersion || 0);
      if (prevVer >= DB_VERSION) {
        return {
          currentVersion: prevVer,
          migrated: false,
          history: Array.isArray(existing.history) ? existing.history : []
        };
      }
      const history = Array.isArray(existing.history) ? [...existing.history] : [];
      history.push({
        from: prevVer,
        to: DB_VERSION,
        at: new Date().toISOString(),
        stores: [...STORES]
      });
      await putRecord('meta', {
        id: MIGRATION_META_ID,
        currentVersion: DB_VERSION,
        history,
        updatedAt: new Date().toISOString()
      });
      return { currentVersion: DB_VERSION, migrated: true, history };
    }

    function approxStoreBytes(storeName, records) {
      let bytes = 0;
      for (const rec of records) {
        if (storeName === 'images') {
          bytes += Number(rec.bytes || estimateDataUrlBytes(rec.dataUrl) || 0) + 128;
        } else {
          try { bytes += encodeUtf8(JSON.stringify(rec)).byteLength; } catch {}
        }
      }
      return bytes;
    }

    async function getTelemetry() {
      await openDB();
      const [images, audits, snapshots, fsrs, outbox, notes, meta] = await Promise.all([
        getAllRecords('images'),
        getAllRecords('audit'),
        getAllRecords('snapshots'),
        getAllRecords('fsrs'),
        getAllRecords('outbox'),
        getAllRecords('notes'),
        getAllRecords('meta')
      ]);
      const storesSummary = {
        images: { count: images.length, bytes: approxStoreBytes('images', images) },
        audit: { count: audits.length, bytes: approxStoreBytes('audit', audits) },
        snapshots: { count: snapshots.length, bytes: approxStoreBytes('snapshots', snapshots) },
        fsrs: { count: fsrs.length, bytes: approxStoreBytes('fsrs', fsrs) },
        outbox: { count: outbox.length, bytes: approxStoreBytes('outbox', outbox) },
        notes: { count: notes.length, bytes: approxStoreBytes('notes', notes) },
        meta: { count: meta.length, bytes: approxStoreBytes('meta', meta) }
      };
      const totalBytes = Object.values(storesSummary).reduce((sum, s) => sum + s.bytes, 0);
      const migRec = meta.find(m => m.id === MIGRATION_META_ID);
      return {
        backend: mode === 'indexeddb' ? 'indexeddb' : 'memory',
        dbName,
        schemaVersion: DB_VERSION,
        stores: storesSummary,
        totalBytes,
        totalKB: Math.round((totalBytes / 1024) * 100) / 100,
        migrations: Array.isArray(migRec?.history) ? migRec.history : []
      };
    }

    // ---------- Diagnostics & Maintenance ----------
    async function stats() {
      await openDB();
      const [images, audits, snapshots, fsrs, outbox, notes] = await Promise.all([
        listImageStats(),
        getAllRecords('audit'),
        getAllRecords('snapshots'),
        getAllRecords('fsrs'),
        getAllRecords('outbox'),
        getAllRecords('notes')
      ]);
      return {
        dbName,
        schemaVersion: DB_VERSION,
        backend: mode === 'indexeddb' ? 'indexeddb' : 'memory',
        images,
        auditCount: audits.length,
        snapshotCount: snapshots.length,
        fsrsCount: fsrs.length,
        outboxPending: outbox.length,
        notesCount: notes.length
      };
    }

    async function clearAll() {
      for (const storeName of STORES) await clearStore(storeName);
      return true;
    }

    return {
      DB_NAME: dbName,
      DB_VERSION,
      STORES: [...STORES],
      MAX_SNAPSHOTS,
      // Backend / diagnostics
      openDB,
      backend: () => (mode === 'indexeddb' ? 'indexeddb' : 'memory'),
      stats,
      migrate,
      getTelemetry,
      clearStore,
      clearAll,
      computeChecksum,
      _putRaw: putRecord,
      _getRaw: getRecord,
      // (#21) Image Cache API
      cacheImage,
      getImage,
      hasImage,
      listImageStats,
      fetchAndCacheImage,
      // (#24) Audit Trail API
      recordAudit,
      getHistory,
      getRecentAudits,
      // (#30) Rolling Snapshot Backup API
      saveSnapshot,
      listSnapshots,
      restoreSnapshot,
      deleteSnapshot,
      // (#17) FSRS Progress API
      getStudyCard,
      saveStudyCard,
      getAllStudyCards,
      clearStudyCards,
      // (#23) Outbox API
      enqueueOutbox,
      listOutbox,
      removeOutbox,
      // (v3.0.0) Notes, Tags, Pin, Activity Heatmap
      getNote,
      saveNote,
      getAllNotes,
      deleteNote,
      recordDailyActivity,
      getActivityHeatmap,
      // (v3.0.0) PIN Vault & Gzip Compression
      vault,
      compressJson,
      decompressJson,
      // Factory for isolated test instances
      createInstance: createQuizDB
    };
  }

  root.QuizDB = createQuizDB();
  if (typeof module !== 'undefined') module.exports = root.QuizDB;
})(typeof globalThis !== 'undefined' ? globalThis : this);
