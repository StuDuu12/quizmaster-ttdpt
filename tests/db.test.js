const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const QuizDB = require('../extension/db.js');

// Minimal synchronous/microtask mock IndexedDB for verifying onupgradeneeded and IDB transactions in Node.
function createMockIndexedDB() {
  const stores = new Map();
  const makeReq = (executor) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore(name, opts = {}) {
      const s = { name, keyPath: opts.keyPath, data: new Map(), indexes: new Map() };
      stores.set(name, s);
      return { createIndex(idxName, field) { s.indexes.set(idxName, field); } };
    },
    transaction(storeName) {
      const s = stores.get(storeName);
      if (!s) throw new Error('Missing store ' + storeName);
      const tx = { oncomplete: null, onerror: null, onabort: null, abort() { tx.onabort?.(); } };
      let pending = 0;
      const track = (fn) => {
        pending++;
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          try {
            req.result = fn();
            req.onsuccess?.();
          } catch (err) {
            req.error = err;
            req.onerror?.();
            tx.error = err;
            tx.onerror?.();
          } finally {
            pending--;
            if (pending === 0) queueMicrotask(() => tx.oncomplete?.());
          }
        });
        return req;
      };
      const storeApi = {
        put: val => track(() => { s.data.set(val[s.keyPath], val); return val[s.keyPath]; }),
        get: key => track(() => s.data.get(key)),
        getAll: () => track(() => [...s.data.values()]),
        delete: key => track(() => { s.data.delete(key); }),
        clear: () => track(() => { s.data.clear(); }),
        index: idxName => ({
          getAll: matchVal => track(() => {
            const field = s.indexes.get(idxName);
            return [...s.data.values()].filter(v => v[field] === matchVal);
          })
        })
      };
      tx.objectStore = () => storeApi;
      return tx;
    },
    close() {}
  };
  return {
    stores,
    open() {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }
  };
}

test('QuizDB exposes schema metadata and falls back to memory in Node and restricted webview', async () => {
  assert.equal(QuizDB.DB_NAME, 'quizmaster_pro_v2');
  assert.equal(QuizDB.DB_VERSION, 2);
  assert.deepEqual(QuizDB.STORES, ['images', 'audit', 'snapshots', 'fsrs', 'outbox', 'notes', 'meta']);

  const memDb = QuizDB.createInstance({ indexedDB: null });
  await memDb.openDB();
  assert.equal(memDb.backend(), 'memory');

  const blockedDb = QuizDB.createInstance({
    indexedDB: { open() { throw new Error('SecurityError: IndexedDB denied'); } }
  });
  await blockedDb.openDB();
  assert.equal(blockedDb.backend(), 'memory');
  await blockedDb.saveStudyCard('q1', { ease: 2.5, reps: 1 });
  assert.equal((await blockedDb.getStudyCard('q1')).ease, 2.5);
});

test('QuizDB creates all 5 stores and round-trips data when IndexedDB is present', async () => {
  const mockIdb = createMockIndexedDB();
  const db = QuizDB.createInstance({ indexedDB: mockIdb });
  await db.openDB();
  assert.equal(db.backend(), 'indexeddb');
  for (const name of QuizDB.STORES) {
    assert.ok(mockIdb.stores.has(name), `expected object store ${name}`);
  }

  await db.cacheImage('https://learning2ne1.com/img/a.png', 'data:image/png;base64,iVBORw0KGgo=', { width: 100 });
  assert.equal(await db.hasImage('https://learning2ne1.com/img/a.png'), true);
  await db.recordAudit('k1', { prev: null, next: { value: { choices: ['A'] }, rev: 1 }, by: 'user' });
  const hist = await db.getHistory('k1');
  assert.equal(hist.length, 1);
  assert.equal(hist[0].action, 'create');

  const snap = await db.saveSnapshot('IDB Backup', { bank: { k1: { q: 'Test' } } });
  const restored = await db.restoreSnapshot(snap.id);
  assert.equal(restored.verified, true);
  assert.equal(restored.payload.bank.k1.q, 'Test');
  assert.equal(await db.deleteSnapshot(snap.id), true);
  assert.equal(await db.deleteSnapshot(snap.id), false);
});

test('computeChecksum matches standard SHA-256 even in minimal VM without crypto.subtle', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'db.js'), 'utf8');
  const sandbox = { console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'db.js' });

  const payload = { b: 2, a: 'Xin chao QuizMaster 2026', arr: [1, 2, 3] };
  const canonical = '{"a":"Xin chao QuizMaster 2026","arr":[1,2,3],"b":2}';
  const expected = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

  const actualVm = await sandbox.QuizDB.computeChecksum(payload);
  const actualNode = await QuizDB.computeChecksum(payload);
  assert.equal(actualVm, expected);
  assert.equal(actualNode, expected);
});

test('(#21) Image Cache API caches, retrieves, reports stats, and fetches remote images to base64', async () => {
  const db = QuizDB.createInstance({ indexedDB: null });
  const url = 'https://learning2ne1.com/uploads/waveform_1.png';
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  let fetchCalls = 0;
  const fakeFetch = async (u, opts) => {
    fetchCalls++;
    assert.equal(u, url);
    assert.equal(opts.credentials, 'include');
    return {
      ok: true,
      status: 200,
      headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/png; charset=binary' : null) },
      arrayBuffer: async () => pngBytes.buffer.slice(0)
    };
  };

  assert.equal(await db.hasImage(url), false);
  const res1 = await db.fetchAndCacheImage(url, fakeFetch);
  assert.equal(res1.cached, true);
  assert.equal(res1.fromCache, false);
  assert.equal(res1.mimeType, 'image/png');
  assert.equal(res1.bytes, pngBytes.byteLength);
  assert.ok(res1.dataUrl.startsWith('data:image/png;base64,'));
  assert.match(res1.hash, /^[0-9a-f]{64}$/);
  assert.equal(fetchCalls, 1);
  assert.equal(await db.hasImage(url), true);

  // Second call hits cache without fetching again
  const res2 = await db.fetchAndCacheImage(url, fakeFetch);
  assert.equal(res2.fromCache, true);
  assert.equal(res2.dataUrl, res1.dataUrl);
  assert.equal(fetchCalls, 1);

  // Force re-fetch bypasses cache
  const res3 = await db.fetchAndCacheImage(url, fakeFetch, { force: true });
  assert.equal(res3.fromCache, false);
  assert.equal(fetchCalls, 2);

  // Stats check
  await db.cacheImage('https://learning2ne1.com/uploads/q2.jpg', 'data:image/jpeg;base64,/9j/4AAQ', { tag: 'mcq' });
  const stats = await db.listImageStats();
  assert.equal(stats.count, 2);
  assert.ok(stats.totalBytes >= pngBytes.byteLength);
  assert.equal(stats.urls.length, 2);

  // Rejects HTML login page masquerading as image
  await assert.rejects(
    () => db.fetchAndCacheImage('https://learning2ne1.com/login.png', async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      arrayBuffer: async () => new Uint8Array([60, 104, 116, 109, 108, 62]).buffer
    })),
    /không phải định dạng ảnh/i
  );
});

test('(#24) Audit Trail API records history, infers actions, orders newest first, and enforces limits', async () => {
  const db = QuizDB.createInstance({ indexedDB: null });
  const d1 = { value: { choices: ['A'] }, by: 'gemini', model: 'gemini-2.5-flash', rev: 1 };
  const d2 = { value: { choices: ['B'] }, by: 'user', locked: true, rev: 2 };
  const d3 = { value: { choices: ['B'] }, by: 'user', locked: false, rev: 3 };
  const d4 = { deleted: true, rev: 4 };

  await db.recordAudit('site:x:id:1', { prev: null, next: d1, at: '2026-01-01T10:00:00.000Z' });
  await db.recordAudit('site:x:id:1', { prev: d1, next: d2, at: '2026-01-01T10:01:00.000Z' });
  await db.recordAudit('site:x:id:2', { prev: null, next: d1, at: '2026-01-01T10:01:30.000Z' });
  await db.recordAudit('site:x:id:1', { prev: d2, next: d3, at: '2026-01-01T10:02:00.000Z' });
  await db.recordAudit('site:x:id:1', { prev: d3, next: d4, at: '2026-01-01T10:03:00.000Z' });

  const h1 = await db.getHistory('site:x:id:1', 10);
  assert.equal(h1.length, 4);
  assert.deepEqual(h1.map(e => e.action), ['delete', 'unlock', 'lock', 'create']);
  assert.deepEqual(h1.map(e => e.rev), [4, 3, 2, 1]);
  assert.equal(h1[3].model, 'gemini-2.5-flash');

  const h1Limited = await db.getHistory('site:x:id:1', 2);
  assert.equal(h1Limited.length, 2);
  assert.deepEqual(h1Limited.map(e => e.rev), [4, 3]);

  const recent = await db.getRecentAudits(3);
  assert.equal(recent.length, 3);
  assert.deepEqual(recent.map(e => e.key), ['site:x:id:1', 'site:x:id:1', 'site:x:id:2']);
});

test('(#30) Rolling Snapshot Backup API keeps 5 newest snapshots and detects checksum corruption', async () => {
  const db = QuizDB.createInstance({ indexedDB: null });
  const ids = [];
  for (let i = 1; i <= 7; i++) {
    const snap = await db.saveSnapshot(`Backup #${i}`, { raw: { [`q${i}`]: { question: `Cau ${i}` } }, answers: {} });
    ids.push(snap.id);
    assert.match(snap.checksum, /^[0-9a-f]{64}$/);
  }

  const list = await db.listSnapshots();
  assert.equal(list.length, 5, 'only the 5 newest snapshots are kept');
  assert.deepEqual(list.map(s => s.label), ['Backup #7', 'Backup #6', 'Backup #5', 'Backup #4', 'Backup #3']);
  assert.equal(list[0].payload, undefined, 'listSnapshots omits large payload');

  // Oldest 2 were pruned
  await assert.rejects(() => db.restoreSnapshot(ids[0]), /Không tìm thấy/);
  await assert.rejects(() => db.restoreSnapshot(ids[1]), /Không tìm thấy/);

  // Newest restores cleanly with verified checksum
  const restored = await db.restoreSnapshot(ids[6]);
  assert.equal(restored.verified, true);
  assert.equal(restored.payload.raw.q7.question, 'Cau 7');

  // Corrupt the stored snapshot payload and confirm checksum mismatch throws
  const rawRec = await db._getRaw('snapshots', ids[6]);
  rawRec.payload.raw.q7.question = 'TAMPERED';
  await db._putRaw('snapshots', rawRec);
  await assert.rejects(() => db.restoreSnapshot(ids[6]), /checksum/i);

  // Delete remaining snapshot
  assert.equal(await db.deleteSnapshot(ids[5]), true);
  assert.equal((await db.listSnapshots()).length, 4);
});

test('(#17 & #23) FSRS Progress API and Outbox FIFO queue work cleanly', async () => {
  const db = QuizDB.createInstance({ indexedDB: null });

  assert.equal(await db.getStudyCard('k1'), null);
  await db.saveStudyCard('k1', { intervalDays: 1, ease: 2.5, reps: 1, lapses: 0, dueAt: '2026-02-01T00:00:00Z' });
  await db.saveStudyCard('k2', { intervalDays: 6, ease: 2.6, reps: 2, lapses: 0, dueAt: '2026-02-06T00:00:00Z' });
  const card1 = await db.getStudyCard('k1');
  assert.equal(card1.key, 'k1');
  assert.equal(card1.reps, 1);

  const allCards = await db.getAllStudyCards();
  assert.deepEqual(Object.keys(allCards).sort(), ['k1', 'k2']);
  assert.equal(allCards.k2.intervalDays, 6);

  await db.clearStudyCards();
  assert.deepEqual(await db.getAllStudyCards(), {});

  // Outbox FIFO
  const o1 = await db.enqueueOutbox({ type: 'draft', key: 'k1', createdAt: '2026-01-01T00:00:01Z' });
  const o2 = await db.enqueueOutbox({ type: 'draft', key: 'k2', createdAt: '2026-01-01T00:00:02Z' });
  const o3 = await db.enqueueOutbox({ type: 'delete', key: 'k3', createdAt: '2026-01-01T00:00:03Z' });
  const queued = await db.listOutbox();
  assert.deepEqual(queued.map(x => x.key), ['k1', 'k2', 'k3']);

  assert.equal(await db.removeOutbox([o1.id, o3.id]), 2);
  const remaining = await db.listOutbox();
  assert.deepEqual(remaining.map(x => x.id), [o2.id]);
});

test('background.js wires QuizDB, audit trail/rollback, image cache, snapshots, health check, and AI getImage hook', async () => {
  const extDir = path.join(__dirname, '..', 'extension');
  const storageData = {
    quizmaster_sync: { enabled: true, url: 'https://abc.supabase.co', anonKey: 'anon', group: 'nhom-test-2026' },
    quizmaster_ai: { provider: 'claude', apiKey: 'sk-test-fake', model: 'claude-opus-5-5', effort: 'low' }
  };
  const listeners = [];
  const fetchedUrls = [];
  const samplePng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ctx = {
    chrome: {
      runtime: { onMessage: { addListener: fn => listeners.push(fn) } },
      commands: { onCommand: { addListener() {} } },
      tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
      alarms: { get: async () => null, create() {}, onAlarm: { addListener() {} } },
      storage: {
        local: {
          get: async keys => {
            if (!keys) return { ...storageData };
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) if (storageData[k] !== undefined) out[k] = storageData[k];
            return out;
          },
          set: async obj => { Object.assign(storageData, obj); },
          remove: async key => { delete storageData[key]; },
          getBytesInUse: async () => 12345
        }
      }
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
    fetch: async (url) => {
      fetchedUrls.push(url);
      if (String(url).includes('/rest/v1/kho_items')) {
        return {
          ok: true,
          status: 200,
          headers: { get: k => (k.toLowerCase() === 'content-range' ? '0-0/17' : null) },
          json: async () => [{ key: 'k1' }]
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => samplePng.buffer.slice(0)
      };
    }
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx.importScripts = (...names) => {
    for (const n of names) {
      vm.runInContext(fs.readFileSync(path.join(extDir, n), 'utf8'), ctx, { filename: n });
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(extDir, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });

  // Override QM_WEB_CONFIG so health check hits our mock URL cleanly
  ctx.QM_WEB_CONFIG = {};

  assert.ok(ctx.QuizDB, 'QuizDB loaded in service worker');
  const send = (message, sender = { url: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8' }) =>
    new Promise(resolve => {
      const handled = listeners[0](message, sender, resolve);
      if (!handled) resolve(undefined);
    });

  // 1) saveDraft records audit history + rollback restores previous answer
  const k = 'site:learning2ne1.com:id:42';
  const s1 = await send({ type: 'quizmaster_ai_save', key: k, draft: { value: { choices: ['A'] }, by: 'user' } });
  assert.equal(s1.ok, true);
  assert.equal(s1.draft.rev, 1);

  const s2 = await send({ type: 'quizmaster_ai_save', key: k, draft: { value: { choices: ['B'] }, by: 'user', locked: true } });
  assert.equal(s2.ok, true);
  assert.equal(s2.draft.rev, 2);

  const histRes = await send({ type: 'quizmaster_audit_history', key: k });
  assert.equal(histRes.ok, true);
  assert.equal(histRes.history.length, 2);
  assert.deepEqual([...histRes.history[0].next.value.choices], ['B']);
  assert.deepEqual([...histRes.history[1].next.value.choices], ['A']);

  const rbRes = await send({ type: 'quizmaster_audit_rollback', key: k, auditId: histRes.history[1].id });
  assert.equal(rbRes.ok, true);
  assert.deepEqual([...rbRes.draft.value.choices], ['A']);
  assert.equal(rbRes.draft.rev, 3);

  const histAfter = await send({ type: 'quizmaster_audit_history', key: k });
  assert.equal(histAfter.history[0].action, 'rollback');

  // 2) quizmaster_fetch_image fetches & caches via QuizDB
  const imgUrl = 'https://learning2ne1.com/img/wave.png';
  const imgRes = await send({ type: 'quizmaster_fetch_image', url: imgUrl });
  assert.equal(imgRes.ok, true);
  assert.equal(imgRes.cached, true);
  assert.ok(imgRes.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(await ctx.QuizDB.hasImage(imgUrl), true);

  // 3) quizmaster_merge_raw pre-caches question images asynchronously
  const imgUrl2 = 'https://learning2ne1.com/img/precached.png';
  const mergeRes = await send({
    type: 'quizmaster_merge_raw',
    items: [{
      type: 'multiplechoice',
      questionId: '99',
      question: 'Xem hinh sau',
      options: ['A', 'B'],
      selectionMode: 'single',
      sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8',
      images: [imgUrl2],
      imageUrl: imgUrl2
    }]
  });
  assert.equal(mergeRes.ok, true);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(await ctx.QuizDB.hasImage(imgUrl2), true, 'merge_raw asynchronously pre-caches question images');

  // 4) quizmaster_ai_ask passes getImage hook to QuizAI.ask
  let receivedOpts = null;
  ctx.QuizAI.ask = async (_settings, _q, opts) => {
    receivedOpts = opts;
    const cachedDataUrl = await opts.getImage(imgUrl);
    return { value: { choices: [cachedDataUrl ? 'IMG_OK' : 'NO_IMG'] }, by: 'claude' };
  };
  const askRes = await send({
    type: 'quizmaster_ai_ask',
    question: { type: 'multiplechoice', questionId: '99', question: 'Xem hinh', options: ['A', 'B'], imageUrl: imgUrl, sourceUrl: 'https://learning2ne1.com/view/luyentap.php' }
  });
  assert.equal(askRes.ok, true);
  assert.equal(typeof receivedOpts?.getImage, 'function');
  assert.deepEqual([...askRes.draft.value.choices], ['IMG_OK']);

  // 5) Snapshot save / list / restore round-trip
  await ctx.QuizDB.saveStudyCard(k, { reps: 3, ease: 2.6, intervalDays: 10 });
  const snapSave = await send({ type: 'quizmaster_snapshot_save', label: 'Truoc khi sua' });
  assert.equal(snapSave.ok, true);
  assert.equal(snapSave.snapshot.label, 'Truoc khi sua');

  const snapList = await send({ type: 'quizmaster_snapshot_list' });
  assert.equal(snapList.ok, true);
  assert.equal(snapList.snapshots.length, 1);

  // Mutate storage and FSRS, then restore snapshot
  storageData.quizmaster_ai_answers = {};
  await ctx.QuizDB.clearStudyCards();
  const snapRestore = await send({ type: 'quizmaster_snapshot_restore', id: snapSave.snapshot.id });
  assert.equal(snapRestore.ok, true);
  assert.equal(snapRestore.snapshot.verified, true);
  assert.deepEqual([...storageData.quizmaster_ai_answers[k].value.choices], ['A']);
  assert.equal((await ctx.QuizDB.getStudyCard(k)).reps, 3);

  // 6) Health check combines QuizSync.healthCheck + image/storage stats
  const healthRes = await send({ type: 'quizmaster_health_check' });
  assert.equal(healthRes.ok, true);
  assert.equal(healthRes.supabaseReachable, true);
  assert.equal(healthRes.tableCount, 17);
  assert.equal(healthRes.images.count, 2);
  assert.equal(healthRes.storage.bytesInUse, 12345);
  assert.equal(healthRes.storage.snapshotCount, 1);

  // Clean up scheduled syncTimer so Node exits promptly
  ctx.clearTimeout(vm.runInContext('syncTimer', ctx));
});

test('(v3.0.0) QuizDB Notes, Tags, Pin, Viewed, Daily Activity Heatmap, Migrate & Telemetry', async () => {
  const db = QuizDB.createInstance({ indexedDB: null });

  const mig1 = await db.migrate();
  assert.equal(mig1.currentVersion, 2);
  assert.equal(mig1.migrated, true);
  assert.equal(mig1.history.length, 1);

  const mig2 = await db.migrate();
  assert.equal(mig2.migrated, false, 'migrate is idempotent');

  // Notes partial merge + tag deduplication + pin/viewed
  assert.equal(await db.getNote('q1'), null);
  const n1 = await db.saveNote('q1', { text: 'Chu y cong thuc Shannon', tags: ['cong-thuc', 'hay-sai', 'cong-thuc'], pinned: true });
  assert.equal(n1.text, 'Chu y cong thuc Shannon');
  assert.deepEqual(n1.tags, ['cong-thuc', 'hay-sai']);
  assert.equal(n1.pinned, true);

  const n1b = await db.saveNote('q1', { viewedAt: '2026-12-05T10:00:00.000Z' });
  assert.equal(n1b.text, 'Chu y cong thuc Shannon', 'partial patch preserves existing text');
  assert.equal(n1b.pinned, true, 'partial patch preserves existing pinned');
  assert.equal(n1b.viewedAt, '2026-12-05T10:00:00.000Z');

  await db.saveNote('q2', { tags: 'bai-tap, huffman', pinned: false });
  const allNotes = await db.getAllNotes();
  assert.deepEqual(Object.keys(allNotes).sort(), ['q1', 'q2']);
  assert.deepEqual(allNotes.q2.tags, ['bai-tap', 'huffman']);

  // Daily study activity heatmap & streak
  const nowMs = Date.UTC(2026, 11, 5, 12, 0, 0);
  await db.recordDailyActivity('2026-12-03', 4);
  await db.recordDailyActivity('2026-12-04', { reviewed: 5, locked: 2 });
  await db.recordDailyActivity('2026-12-05', 3);
  await db.recordDailyActivity('2026-12-05', 2);

  const hm = await db.getActivityHeatmap(7, nowMs);
  assert.equal(hm.days.length, 7);
  assert.equal(hm.map['2026-12-05'], 5);
  assert.equal(hm.map['2026-12-04'], 7);
  assert.equal(hm.map['2026-12-03'], 4);
  assert.equal(hm.total, 16);
  assert.equal(hm.activeDays, 3);
  assert.equal(hm.streak, 3);

  // Telemetry reports all stores + schemaVersion + bytes
  const tel = await db.getTelemetry();
  assert.equal(tel.backend, 'memory');
  assert.equal(tel.schemaVersion, 2);
  assert.equal(tel.stores.notes.count, 2);
  assert.ok(tel.stores.notes.bytes > 0);
  assert.ok(tel.totalBytes > 0);
  assert.equal(tel.migrations.length, 1);
});

test('(v3.0.0) QuizDB.vault encrypts and decrypts secrets with PBKDF2 + AES-GCM and rejects wrong PIN', async () => {
  const secret = 'my-demo-secret-token-2026';
  const encrypted = await QuizDB.vault.encryptSecret(secret, '246810', { iterations: 20000 });
  assert.equal(encrypted.alg, 'AES-GCM');
  assert.equal(encrypted.kdf, 'PBKDF2');
  assert.ok(encrypted.salt && encrypted.iv && encrypted.ct);
  assert.equal(encrypted.ct.includes(secret), false);

  const decrypted = await QuizDB.vault.decryptSecret(encrypted, '246810');
  assert.equal(decrypted, secret);

  // Wrong PIN fails cleanly
  await assert.rejects(() => QuizDB.vault.decryptSecret(encrypted, '999999'), /PIN không đúng/i);

  // Tampered ciphertext fails authentication tag check
  const tampered = { ...encrypted, ct: 'AAAA' + encrypted.ct.slice(4) };
  await assert.rejects(() => QuizDB.vault.decryptSecret(tampered, '246810'), /PIN không đúng|hỏng/i);
});

test('(v3.0.0) QuizDB compressJson / decompressJson round-trips with gzip and raw fallback', async () => {
  const payload = {
    version: 3,
    items: Array.from({ length: 40 }, (_, i) => ({ id: i, text: 'Cau hoi truyen thong da phuong tien ' + i }))
  };

  const gz = await QuizDB.compressJson(payload);
  assert.equal(gz.encoding, 'gzip');
  assert.ok(gz.compressedBytes < gz.rawBytes, 'gzip compresses repetitive JSON');
  assert.deepEqual(await QuizDB.decompressJson(gz), payload);
  // Raw base64 gzip string also decompresses directly
  assert.deepEqual(await QuizDB.decompressJson(gz.data), payload);

  // Fallback when CompressionStream is absent
  const raw = await QuizDB.compressJson(payload, { CompressionStream: null });
  assert.equal(raw.encoding, 'raw');
  assert.equal(raw.ratio, 1);
  assert.deepEqual(await QuizDB.decompressJson(raw), payload);
  assert.deepEqual(await QuizDB.decompressJson(raw.data), payload);
});

test('(v3.0.0) background.js wires SidePanel, ContextMenus, Notifications, Action Badge, Notes, Telemetry & QR SVG', async () => {
  const extDir = path.join(__dirname, '..', 'extension');
  const storageData = {};
  const msgListeners = [];
  const installedListeners = [];
  const menuClickListeners = [];
  const commandListeners = [];
  const createdMenus = [];
  const openedPanels = [];
  const panelOptions = [];
  const notifications = [];
  const badges = [];
  let panelBehavior = null;

  const ctx = {
    chrome: {
      runtime: {
        onMessage: { addListener: fn => msgListeners.push(fn) },
        onInstalled: { addListener: fn => installedListeners.push(fn) },
        getURL: p => 'chrome-extension://fakeid/' + p
      },
      sidePanel: {
        setPanelBehavior: async cfg => { panelBehavior = cfg; },
        setOptions: async cfg => { panelOptions.push(cfg); },
        open: async target => { openedPanels.push(target); }
      },
      contextMenus: {
        removeAll: cb => cb?.(),
        create: (opts, cb) => { createdMenus.push(opts); cb?.(); },
        onClicked: { addListener: fn => menuClickListeners.push(fn) }
      },
      notifications: {
        create: (id, opts, cb) => { notifications.push({ id, opts }); cb?.(id); }
      },
      action: {
        setBadgeText: async v => { badges.push({ type: 'text', ...v }); },
        setBadgeBackgroundColor: async v => { badges.push({ type: 'color', ...v }); }
      },
      commands: { onCommand: { addListener: fn => commandListeners.push(fn) } },
      tabs: {
        query: async () => [{ id: 77, windowId: 9 }],
        create: async () => ({ id: 88 }),
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} }
      },
      alarms: { get: async () => null, create() {}, onAlarm: { addListener() {} } },
      storage: {
        local: {
          get: async keys => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) if (storageData[k] !== undefined) out[k] = storageData[k];
            return out;
          },
          set: async obj => { Object.assign(storageData, obj); },
          remove: async key => { delete storageData[key]; },
          getBytesInUse: async () => 4096
        }
      }
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
    fetch: async () => ({ ok: true, status: 200, json: async () => [] })
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx.importScripts = (...names) => {
    for (const n of names) {
      vm.runInContext(fs.readFileSync(path.join(extDir, n), 'utf8'), ctx, { filename: n });
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(extDir, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });

  const send = (message, sender = {}) => new Promise(resolve => {
    const handled = msgListeners[0](message, sender, resolve);
    if (!handled) resolve(undefined);
  });

  // 1) SidePanel behavior set on startup & message opens Side Panel
  assert.deepEqual(JSON.parse(JSON.stringify(panelBehavior)), { openPanelOnActionClick: false });
  const spRes = await send({ type: 'quizmaster_open_sidepanel', hash: '#q=12' }, { tab: { id: 55, windowId: 3 } });
  assert.equal(spRes.ok, true);
  assert.equal(spRes.mode, 'sidepanel');
  assert.equal(openedPanels[0].tabId, 55);
  assert.equal(panelOptions[0].path, 'practice.html#q=12');

  // 2) onInstalled registers context menu 'quizmaster-lookup' and clicking opens sidepanel with #lookup=
  installedListeners[0]();
  assert.equal(createdMenus.length, 1);
  assert.equal(createdMenus[0].id, 'quizmaster-lookup');
  assert.equal(createdMenus[0].title, 'Tra cứu trong QuizMaster');
  menuClickListeners[0]({ menuItemId: 'quizmaster-lookup', selectionText: 'Ma duong Manchester' }, { id: 66, windowId: 4 });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(panelOptions[1].path, 'practice.html#lookup=Ma%20duong%20Manchester');
  assert.equal(openedPanels[1].tabId, 66);

  // 3) Notification message handler
  const notifRes = await send({ type: 'quizmaster_notify', title: 'Hoan tat', message: 'Da quet 100% cau hoi' });
  assert.equal(notifRes.ok, true);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].opts.message, 'Da quet 100% cau hoi');

  // 4) Dynamic badge updates when bank merges
  await send({
    type: 'quizmaster_merge',
    items: [
      { questionId: '1', type: 'fill', question: 'Q1', answer: 'A1' },
      { questionId: '2', type: 'fill', question: 'Q2', answer: 'A2' }
    ]
  });
  await new Promise(r => setTimeout(r, 20));
  const lastTextBadge = [...badges].reverse().find(b => b.type === 'text');
  assert.equal(lastTextBadge?.text, '2');

  // 5) Notes save & get_all handlers
  const noteSave = await send({ type: 'quizmaster_notes_save', key: 'k1', note: { text: 'Ghi chu rieng', tags: ['v3'], pinned: true } });
  assert.equal(noteSave.ok, true);
  assert.equal(noteSave.note.pinned, true);
  const notesAll = await send({ type: 'quizmaster_notes_get_all' });
  assert.equal(notesAll.ok, true);
  assert.equal(notesAll.notes.k1.text, 'Ghi chu rieng');

  // 6) Telemetry handler
  const telRes = await send({ type: 'quizmaster_telemetry' });
  assert.equal(telRes.ok, true);
  assert.equal(telRes.telemetry.schemaVersion, 2);
  assert.equal(telRes.telemetry.stores.notes.count, 1);
  assert.equal(telRes.storage.bytesInUse, 4096);

  // 7) QR SVG handler
  const qrRes = await send({ type: 'quizmaster_qr_svg', text: 'https://stirring-bunny-ef3ca8.netlify.app/#join=482915' });
  assert.equal(qrRes.ok, true);
  assert.ok(qrRes.svg.startsWith('<svg '));
  assert.ok(qrRes.svg.endsWith('</svg>'));

  // Clean up scheduled timers if any
  ctx.clearTimeout(vm.runInContext('syncTimer', ctx));
});
